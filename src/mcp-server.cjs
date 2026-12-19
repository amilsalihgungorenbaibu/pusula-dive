#!/usr/bin/env node
const readline = require("node:readline");
const { version: PKG_VERSION } = require("../package.json");
const { createNativeBridge } = require("./core/native-bridge.cjs");
const { listOpenWindows, manageWindow, matchWindow } = require("./core/system-tools.cjs");
const { classifyShellCommand, runShellCommand } = require("./core/shell-runner.cjs");

const SERVER_INFO = Object.freeze({
  name: "pusula-mcp",
  version: PKG_VERSION
});

const MCP_TOOLS = Object.freeze([
  {
    name: "pusula_list_windows",
    description: "List visible Windows desktop windows (hwnd, pid, processName, title, rect) without touching the mouse.",
    inputSchema: {
      type: "object",
      properties: { filter: { type: "string" } },
      additionalProperties: false
    }
  },
  {
    name: "pusula_inspect_window",
    description: "Inspect interactive UI Automation elements (#1..#N) of a target window in the background without stealing focus.",
    inputSchema: {
      type: "object",
      properties: {
        hwnd: { type: "integer", minimum: 1 },
        target: { type: "string" },
        maxElements: { type: "integer", minimum: 10, maximum: 150 },
        includeScreenshot: { type: "boolean" }
      },
      additionalProperties: false
    }
  },
  {
    name: "pusula_uia_action",
    description: "Execute a cursor-free background UIA pattern (invoke, set_value, toggle, select, focus, scroll) on element #N.",
    inputSchema: {
      type: "object",
      properties: {
        elementId: { type: "integer", minimum: 1, maximum: 200 },
        action: { type: "string", enum: ["invoke", "set_value", "toggle", "select", "focus", "scroll"] },
        text: { type: "string" },
        direction: { type: "string", enum: ["up", "down", "left", "right"] }
      },
      required: ["elementId", "action"],
      additionalProperties: false
    }
  },
  {
    name: "pusula_manage_window",
    description: "Focus, minimize, maximize, or restore a window without moving the mouse.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["focus", "minimize", "maximize", "restore"] },
        target: { type: "string" },
        hwnd: { type: "integer", minimum: 1 }
      },
      required: ["action"],
      additionalProperties: false
    }
  },
  {
    name: "pusula_scroll",
    description: "Cursor-free background scrolling for the active or target window (optional normalized x, y 0..1000 for pane scrolling).",
    inputSchema: {
      type: "object",
      properties: {
        direction: { type: "string", enum: ["up", "down", "left", "right"] },
        steps: { type: "integer", minimum: 1, maximum: 24 },
        ticks: { type: "integer", minimum: 1, maximum: 24 },
        mode: { type: "string", enum: ["small", "large"] },
        x: { type: "integer", minimum: 0, maximum: 1000 },
        y: { type: "integer", minimum: 0, maximum: 1000 },
        hwnd: { type: "integer", minimum: 1 },
        target: { type: "string" }
      },
      required: ["direction"],
      additionalProperties: false
    }
  },
  {
    name: "pusula_observe_desktop",
    description: "Capture a fresh desktop screenshot immediately (waitSeconds:0) or after waiting 1..5 seconds.",
    inputSchema: {
      type: "object",
      properties: {
        waitSeconds: { type: "integer", minimum: 0, maximum: 5 }
      },
      additionalProperties: false
    }
  },
  {
    name: "pusula_run_command",
    description: "Run a hidden non-destructive PowerShell or CMD command in the background. High-risk destructive commands are rejected over MCP.",
    inputSchema: {
      type: "object",
      properties: {
        shell: { type: "string", enum: ["powershell", "cmd"] },
        command: { type: "string" },
        cwd: { type: "string" },
        timeoutSeconds: { type: "integer", minimum: 1, maximum: 45 }
      },
      required: ["shell", "command"],
      additionalProperties: false
    }
  }
]);

function createMcpDispatcher({ nativeBridge } = {}) {
  const bridge = nativeBridge || createNativeBridge();

  async function callTool(name, args = {}) {
    if (name === "pusula_list_windows") {
      const windows = await listOpenWindows({ filter: args.filter, nativeBridge: bridge.isAvailable() ? bridge : undefined });
      return { content: [{ type: "text", text: JSON.stringify({ count: windows.length, windows }) }] };
    }
    if (name === "pusula_inspect_window") {
      if (!bridge.isAvailable()) throw new Error("pusula-native.exe bulunamadı. Önce 'npm run build:native' çalıştır.");
      let hwnd = args.hwnd || 0;
      if (!hwnd && args.target) {
        const windows = await listOpenWindows({ nativeBridge: bridge });
        hwnd = matchWindow(windows, { target: args.target }).hwnd;
      }
      const tree = await bridge.getUiaTree({ hwnd, maxElements: args.maxElements || 80 });
      const content = [{ type: "text", text: JSON.stringify(tree) }];
      if (args.includeScreenshot && tree.hwnd) {
        const shot = await bridge.capture({ mode: "window", hwnd: tree.hwnd, maxWidth: 1280, quality: 65 });
        content.push({ type: "image", data: shot.jpegBase64, mimeType: "image/jpeg" });
      }
      return { content };
    }
    if (name === "pusula_uia_action") {
      if (!bridge.isAvailable()) throw new Error("pusula-native.exe bulunamadı.");
      const res = await bridge.uiaAct({
        elementId: args.elementId,
        action: args.action,
        text: args.text,
        direction: args.direction
      });
      return { content: [{ type: "text", text: JSON.stringify(res) }] };
    }
    if (name === "pusula_manage_window") {
      if (!["focus", "minimize", "maximize", "restore"].includes(args.action)) {
        throw new Error("MCP üzerinden pencere kapatma desteklenmez.");
      }
      const res = await manageWindow({
        action: args.action,
        target: args.target,
        hwnd: args.hwnd,
        nativeBridge: bridge.isAvailable() ? bridge : undefined
      });
      return { content: [{ type: "text", text: JSON.stringify(res) }] };
    }
    if (name === "pusula_scroll") {
      if (!bridge.isAvailable()) throw new Error("pusula-native.exe bulunamadı.");
      if (!["up", "down", "left", "right"].includes(args.direction)) {
        throw new Error("Kaydırma yönü geçersiz.");
      }
      let hwnd = args.hwnd || 0;
      if (!hwnd && args.target) {
        const windows = await listOpenWindows({ nativeBridge: bridge });
        hwnd = matchWindow(windows, { target: args.target }).hwnd;
      }
      const steps = Number.isInteger(args.steps) ? args.steps : (Number.isInteger(args.ticks) ? args.ticks : 3);
      const res = await bridge.scrollWindow({
        hwnd,
        direction: args.direction,
        steps: Math.max(1, Math.min(24, steps)),
        mode: args.mode === "small" ? "small" : "large",
        ...(Number.isInteger(args.x) && Number.isInteger(args.y) ? { x: args.x, y: args.y } : {})
      });
      return { content: [{ type: "text", text: JSON.stringify(res) }] };
    }
    if (name === "pusula_observe_desktop") {
      if (!bridge.isAvailable()) throw new Error("pusula-native.exe bulunamadı.");
      const waitSeconds = Number.isInteger(args.waitSeconds) ? Math.max(0, Math.min(5, args.waitSeconds)) : 0;
      if (waitSeconds > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
      }
      const shot = await bridge.capture({ mode: "screen", maxWidth: 1280, quality: 65 });
      return {
        content: [
          { type: "text", text: JSON.stringify({ captured: true, width: shot.width, height: shot.height, activeWindow: shot.activeWindow }) },
          ...(shot.jpegBase64 ? [{ type: "image", data: shot.jpegBase64, mimeType: "image/jpeg" }] : [])
        ]
      };
    }
    if (name === "pusula_run_command") {
      const cls = classifyShellCommand(args.command, args.shell);
      if (cls.requiresConfirmation) {
        throw new Error(`Yüksek riskli komut MCP üzerinden engellendi: ${cls.reason}`);
      }
      const res = await runShellCommand({
        shell: args.shell,
        command: args.command,
        cwd: args.cwd,
        timeoutMs: (args.timeoutSeconds || 15) * 1000
      });
      return { content: [{ type: "text", text: JSON.stringify(res) }] };
    }
    throw new Error(`Bilinmeyen MCP aracı: ${name}`);
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== "object") return null;
    const { id, method, params } = msg;
    if (method === "notifications/initialized") return null;

    try {
      if (method === "initialize") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO
          }
        };
      }
      if (method === "ping") {
        return { jsonrpc: "2.0", id, result: {} };
      }
      if (method === "tools/list") {
        return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
      }
      if (method === "tools/call") {
        const result = await callTool(params?.name, params?.arguments || {});
        return { jsonrpc: "2.0", id, result };
      }
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
    } catch (error) {
      if (id === undefined) return null;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }]
        }
      };
    }
  }

  return Object.freeze({ handleMessage, stop: () => bridge.stop() });
}

if (require.main === module) {
  const dispatcher = createMcpDispatcher();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    const response = await dispatcher.handleMessage(parsed);
    if (response) process.stdout.write(JSON.stringify(response) + "\n");
  });
  rl.on("close", () => {
    void dispatcher.stop().finally(() => process.exit(0));
  });
}

module.exports = { MCP_TOOLS, SERVER_INFO, createMcpDispatcher };
