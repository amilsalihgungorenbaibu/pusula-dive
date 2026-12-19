const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

const DEFAULT_BINARY = path.join(__dirname, "../../native/bin/pusula-native.exe");

function resolveNativeBinary() {
  if (typeof process.resourcesPath === "string" && process.resourcesPath) {
    const packaged = path.join(process.resourcesPath, "native", "pusula-native.exe");
    if (fs.existsSync(packaged)) return packaged;
  }
  return DEFAULT_BINARY;
}

function createNativeBridge({
  binaryPath = resolveNativeBinary(),
  spawnImpl = spawn,
  requestTimeoutMs = 10_000
} = {}) {
  const emitter = new EventEmitter();
  let child;
  let rl;
  let nextId = 1;
  let closed = false;
  const pending = new Map();

  function rejectAll(error) {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
      pending.delete(id);
    }
  }

  function ensureStarted() {
    if (closed) throw new Error("Yerel motor kapatıldı.");
    if (child && !child.killed && child.exitCode === null) return;
    if (process.platform !== "win32") {
      throw new Error("Pusula Dive yerel motoru yalnızca Windows'ta çalışır.");
    }
    if (!fs.existsSync(binaryPath)) {
      throw new Error(`Yerel motor ikilisi bulunamadı (${binaryPath}). 'npm run build:native' çalıştır.`);
    }

    child = spawnImpl(binaryPath, [], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });

    rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (typeof msg.event === "string") {
        emitter.emit(msg.event, msg);
        emitter.emit("event", msg);
        return;
      }
      const entry = pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error || "Yerel motor komutu başarısız."));
    });

    child.once("error", (error) => {
      rejectAll(error);
      child = undefined;
    });

    child.once("exit", (code) => {
      rejectAll(new Error(`Yerel motor beklenmedik şekilde kapandı (kod: ${code ?? "?"}).`));
      rl?.close();
      rl = undefined;
      child = undefined;
    });
  }

  function request(cmd, params = {}, timeoutMs = requestTimeoutMs) {
    ensureStarted();
    const id = nextId++;
    const payload = JSON.stringify({ id, cmd, ...params }) + "\n";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Yerel motor yanıt vermedi (${cmd}).`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(payload, "utf8");
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }

  async function stop() {
    closed = true;
    if (!child) return;
    const proc = child;
    try {
      await request("exit", {}, 1500);
    } catch {}
    try {
      if (!proc.killed) proc.kill();
    } catch {}
    rejectAll(new Error("Yerel motor durduruldu."));
    rl?.close();
    rl = undefined;
    child = undefined;
  }

  return Object.freeze({
    isAvailable: () => process.platform === "win32" && fs.existsSync(binaryPath),
    on: (event, fn) => { emitter.on(event, fn); return () => emitter.off(event, fn); },
    ping: () => request("ping"),
    bench: () => request("bench", {}, 15_000),
    getMonitors: () => request("monitors"),
    getKnownFolders: () => request("known_folders"),
    getActiveWindow: (excludePid = process.pid) => request("active_window", { excludePid }),
    listWindows: (excludePid = process.pid) => request("windows", { excludePid }),
    manageWindow: (hwnd, action) => request("manage_window", { hwnd, action }),
    capture: (opts = {}) => request("capture", {
      ...opts,
      ...(opts.som !== undefined ? { som: typeof opts.som === "boolean" ? (opts.som ? 1 : 0) : opts.som } : {}),
      ...(opts.privacyShield !== undefined ? { privacyShield: typeof opts.privacyShield === "boolean" ? (opts.privacyShield ? 1 : 0) : opts.privacyShield } : {})
    }, 15_000),
    setPrivacy: ({ enabled, blockedApps } = {}) => request("set_privacy", {
      ...(enabled !== undefined ? { enabled: enabled ? 1 : 0 } : {}),
      ...(typeof blockedApps === "string" ? { blockedApps } : {})
    }),
    getUiaTree: ({ hwnd = 0, maxElements = 100, query, role, includeText = false, originX, originY, screenW, screenH, excludePid = process.pid } = {}) => request("uia_tree", {
      hwnd,
      maxElements,
      excludePid,
      ...(query ? { query } : {}),
      ...(role ? { role } : {}),
      ...(includeText ? { includeText: 1 } : {}),
      ...(Number.isFinite(originX) ? { originX: Math.round(originX) } : {}),
      ...(Number.isFinite(originY) ? { originY: Math.round(originY) } : {}),
      ...(Number.isFinite(screenW) && screenW > 1 ? { screenW: Math.round(screenW) } : {}),
      ...(Number.isFinite(screenH) && screenH > 1 ? { screenH: Math.round(screenH) } : {})
    }, 15_000),
    uiaAct: ({ elementId, action, text, direction, treeGen }) => request("uia_act", {
      elementId,
      action,
      ...(text !== undefined ? { text } : {}),
      ...(direction !== undefined ? { direction } : {}),
      ...(Number.isInteger(treeGen) ? { treeGen } : {})
    }),
    uiaFindAct: ({ hwnd = 0, query, role, action = "invoke", text, submit, clearFirst, doubleClick, paceMs, direction, occurrence = 1, allowPhysical, preferUia, nearX, nearY, maxDist, originX, originY, screenW, screenH, excludePid = process.pid }) => request("uia_find_act", {
      hwnd,
      query,
      action,
      occurrence,
      excludePid,
      ...(role ? { role } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(submit ? { submit: 1 } : {}),
      ...(clearFirst ? { clearFirst: 1 } : {}),
      ...(doubleClick ? { doubleClick: 1 } : {}),
      ...(Number.isInteger(paceMs) && paceMs > 0 ? { paceMs } : {}),
      ...(direction !== undefined ? { direction } : {}),
      ...(allowPhysical !== undefined ? { allowPhysical: typeof allowPhysical === "boolean" ? (allowPhysical ? 1 : 0) : allowPhysical } : {}),
      ...(preferUia !== undefined ? { preferUia: typeof preferUia === "boolean" ? (preferUia ? 1 : 0) : preferUia } : {}),
      ...(Number.isInteger(nearX) ? { nearX } : {}),
      ...(Number.isInteger(nearY) ? { nearY } : {}),
      ...(Number.isInteger(maxDist) ? { maxDist } : {}),
      ...(Number.isFinite(originX) ? { originX: Math.round(originX) } : {}),
      ...(Number.isFinite(originY) ? { originY: Math.round(originY) } : {}),
      ...(Number.isFinite(screenW) && screenW > 1 ? { screenW: Math.round(screenW) } : {}),
      ...(Number.isFinite(screenH) && screenH > 1 ? { screenH: Math.round(screenH) } : {})
    }, 15_000),
    uiaLocate: ({ hwnd = 0, query, nearX, nearY, maxDist = 80, originX, originY, screenW, screenH, excludePid = process.pid }) => request("uia_locate", {
      hwnd,
      query,
      maxDist,
      excludePid,
      ...(Number.isInteger(nearX) ? { nearX } : {}),
      ...(Number.isInteger(nearY) ? { nearY } : {}),
      ...(Number.isFinite(originX) ? { originX: Math.round(originX) } : {}),
      ...(Number.isFinite(originY) ? { originY: Math.round(originY) } : {}),
      ...(Number.isFinite(screenW) && screenW > 1 ? { screenW: Math.round(screenW) } : {}),
      ...(Number.isFinite(screenH) && screenH > 1 ? { screenH: Math.round(screenH) } : {})
    }, 3_000),
    systemControl: ({ action, value, delta, mute, excludePid = process.pid }) => request("system", {
      action,
      excludePid,
      ...(value !== undefined ? { value } : {}),
      ...(delta !== undefined ? { delta } : {}),
      ...(mute !== undefined ? { mute: typeof mute === "boolean" ? (mute ? 1 : 0) : mute } : {})
    }),
    browserTabs: ({ action, hwnd = 0, index, query, allowPhysical }) => request("browser_tabs", {
      action,
      hwnd,
      ...(index !== undefined ? { index } : {}),
      ...(query ? { query } : {}),
      ...(allowPhysical !== undefined ? { allowPhysical: typeof allowPhysical === "boolean" ? (allowPhysical ? 1 : 0) : allowPhysical } : {})
    }, 10_000),
    scrollWindow: ({ hwnd = 0, direction = "down", steps = 3, mode = "large", x, y, excludePid = process.pid }) => request("scroll_window", {
      hwnd,
      direction,
      steps,
      mode,
      excludePid,
      ...(Number.isInteger(x) ? { x } : {}),
      ...(Number.isInteger(y) ? { y } : {})
    }),
    sendInput: (opts) => request("input", opts),
    abortInput: () => request("abort_input", {}, 1500),
    getCursor: () => request("cursor"),
    armGuard: () => request("guard_arm"),
    disarmGuard: () => request("guard_disarm"),
    stop
  });
}

module.exports = { DEFAULT_BINARY, resolveNativeBinary, createNativeBridge };
