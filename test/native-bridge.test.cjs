const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeBridge } = require("../src/core/native-bridge.cjs");
const { isCursorFreeAction, normalizeComputerToolCall } = require("../src/core/computer-actions.cjs");

test("Phase 2 UIA and region tools validate inputs and classify as cursor-free", () => {
  const inspect = normalizeComputerToolCall({
    name: "inspect_window",
    args: { target: "Chrome", maxElements: 60, includeScreenshot: true }
  });
  assert.equal(inspect.type, "inspect_window");
  assert.equal(isCursorFreeAction(inspect), true);

  const act = normalizeComputerToolCall({
    name: "uia_action",
    args: { elementId: 4, action: "set_value", text: "Merhaba dünya", target: "Arama kutusu", purpose: "arama metnini yaz" }
  });
  assert.equal(act.type, "uia_action");
  assert.equal(isCursorFreeAction(act), true);

  assert.throws(() => normalizeComputerToolCall({
    name: "uia_action",
    args: { elementId: 4, action: "set_value", text: "secret", target: "Parola alanı", purpose: "şifre yaz" }
  }), /Parola/);

  const zoom = normalizeComputerToolCall({
    name: "inspect_region",
    args: { x: 100, y: 100, width: 300, height: 200 }
  });
  assert.equal(zoom.type, "inspect_region");
  assert.equal(isCursorFreeAction(zoom), true);
});

test("compiled mursid-native.exe responds to ping, monitors, windows, capture, and uia_tree", async (t) => {
  const bridge = createNativeBridge();
  if (!bridge.isAvailable()) {
    t.skip("mursid-native.exe is not built");
    return;
  }
  try {
    const ping = await bridge.ping();
    assert.equal(ping.uia, true);
    assert.equal(ping.wic, true);

    const active = await bridge.getActiveWindow();
    assert.ok(active === null || typeof active.hwnd === "number");

    const bench = await bridge.bench();
    assert.ok(bench.screenWidth >= 640);
    assert.ok(bench.captureHashMs >= 0);
    assert.ok(bench.captureJpegMs >= 0);

    const monitors = await bridge.getMonitors();
    assert.ok(Array.isArray(monitors.monitors) && monitors.monitors.length >= 1);
    assert.ok(monitors.monitors[0].width >= 640);

    const windows = await bridge.listWindows();
    assert.ok(Array.isArray(windows));

    const shot = await bridge.capture({ mode: "screen", maxWidth: 480, quality: 50 });
    assert.ok(shot.bytes > 1000);
    assert.ok(shot.jpegBase64.startsWith("/9j/"));
    assert.equal(typeof shot.pixelHash, "string");
    assert.equal(shot.pixelHash.length, 16);

    const fastCheck = await bridge.capture({ mode: "screen", maxWidth: 480, quality: 50, skipHash: shot.pixelHash });
    assert.equal(typeof fastCheck.unchanged, "boolean");

    const sysInfo = await bridge.systemControl({ action: "system_info" });
    assert.equal(typeof sysInfo.memoryLoadPercent, "number");
    assert.ok(sysInfo.totalRamMb > 512);

    const vol = await bridge.systemControl({ action: "volume_get" });
    assert.ok(vol.volume >= 0 && vol.volume <= 100);
    assert.equal(typeof vol.muted, "boolean");

    const tree = await bridge.getUiaTree({ maxElements: 15 });
    assert.equal(typeof tree.hwnd, "number");
    assert.ok(Array.isArray(tree.elements));
    if (tree.elements.length > 0) {
      assert.equal(typeof tree.elements[0].cx, "number");
      assert.equal(typeof tree.elements[0].cy, "number");
    }
  } finally {
    await bridge.stop();
  }
});

test("new fast tools (system_control, browser_tabs, file_action, uia_find_and_act, scroll_window) validate and execute cleanly", async () => {
  const os = require("node:os");
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const { executeFileAction } = require("../src/core/file-tools.cjs");

  const sys = normalizeComputerToolCall({
    name: "system_control",
    args: { action: "volume_set", value: 50, purpose: "sesi yüzde 50 yap" }
  });
  assert.equal(isCursorFreeAction(sys), true);

  const tabs = normalizeComputerToolCall({
    name: "browser_tabs",
    args: { action: "close_matching", query: "YouTube", purpose: "tüm YouTube sekmelerini kapat" }
  });
  assert.equal(isCursorFreeAction(tabs), true);

  const findAct = normalizeComputerToolCall({
    name: "uia_find_and_act",
    args: { query: "Yusuf İpek", action: "invoke", purpose: "kanala tıkla" }
  });
  assert.equal(isCursorFreeAction(findAct), true);

  const scrollW = normalizeComputerToolCall({
    name: "scroll_window",
    args: { direction: "down", steps: 8, mode: "large", purpose: "sayfayı hızlı kaydır" }
  });
  assert.equal(isCursorFreeAction(scrollW), true);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "mursid-ft-"));
  try {
    const filePath = path.join(tmpDir, "not.txt");
    await executeFileAction({ action: "write", path: filePath, content: "Merhaba Mürşid" });
    const read = await executeFileAction({ action: "read", path: filePath });
    assert.equal(read.content, "Merhaba Mürşid");
    const found = await executeFileAction({ action: "search", path: tmpDir, query: "NOT" });
    assert.equal(found.count, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
