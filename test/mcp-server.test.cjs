const test = require("node:test");
const assert = require("node:assert/strict");
const { createMcpDispatcher } = require("../src/mcp-server.cjs");

test("MCP server handles initialize, tools/list, safe shell, and blocks destructive shell", async () => {
  const dispatcher = createMcpDispatcher({
    nativeBridge: { isAvailable: () => false, stop: async () => {} }
  });
  try {
    const init = await dispatcher.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    assert.equal(init.result.serverInfo.name, "pusula-mcp");

    const listed = await dispatcher.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    assert.ok(listed.result.tools.some((t) => t.name === "pusula_inspect_window"));
    assert.ok(listed.result.tools.some((t) => t.name === "pusula_scroll"));
    assert.ok(listed.result.tools.some((t) => t.name === "pusula_observe_desktop"));
    assert.ok(listed.result.tools.some((t) => t.name === "pusula_run_command"));

    const safe = await dispatcher.handleMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "pusula_run_command", arguments: { shell: "powershell", command: "Write-Output 'mcp-ok'" } }
    });
    assert.notEqual(safe.result.isError, true);
    assert.match(safe.result.content[0].text, /mcp-ok/);

    const blocked = await dispatcher.handleMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "pusula_run_command", arguments: { shell: "powershell", command: "Remove-Item -Recurse -Force C:\\tmp" } }
    });
    assert.equal(blocked.result.isError, true);
    assert.match(blocked.result.content[0].text, /engellendi/);
  } finally {
    await dispatcher.stop();
  }
});

test("MCP server supports unified pusula_scroll and pusula_observe_desktop tools", async () => {
  const seen = { scroll: [], capture: [] };
  const dispatcher = createMcpDispatcher({
    nativeBridge: {
      isAvailable: () => true,
      scrollWindow: async (args) => { seen.scroll.push(args); return { scrolled: true }; },
      capture: async (args) => {
        seen.capture.push(args);
        return { width: 1280, height: 720, activeWindow: { title: "Desktop" }, jpegBase64: "ZGF0YQ==" };
      },
      stop: async () => {}
    }
  });
  try {
    const sc = await dispatcher.handleMessage({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "pusula_scroll", arguments: { direction: "down", ticks: 5, mode: "small", x: 300, y: 400 } }
    });
    assert.notEqual(sc.result.isError, true);
    assert.equal(seen.scroll[0].direction, "down");
    assert.equal(seen.scroll[0].steps, 5);
    assert.equal(seen.scroll[0].mode, "small");

    const obs = await dispatcher.handleMessage({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "pusula_observe_desktop", arguments: { waitSeconds: 0 } }
    });
    assert.notEqual(obs.result.isError, true);
    assert.equal(obs.result.content[1].type, "image");
    assert.equal(obs.result.content[1].data, "ZGF0YQ==");
  } finally {
    await dispatcher.stop();
  }
});
