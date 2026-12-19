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

test("compiled pusula-native.exe responds to ping, monitors, windows, capture, and uia_tree", async (t) => {
  const bridge = createNativeBridge();
  if (!bridge.isAvailable()) {
    t.skip("pusula-native.exe is not built");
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

    const known = await bridge.getKnownFolders();
    assert.equal(typeof known.desktop, "string");
    assert.ok(known.desktop.length > 0);
    assert.equal(typeof known.documents, "string");
    assert.equal(typeof known.downloads, "string");
    assert.equal(typeof known.pictures, "string");

    const windows = await bridge.listWindows();
    assert.ok(Array.isArray(windows));

    const shot = await bridge.capture({ mode: "screen", maxWidth: 480, quality: 50 });
    assert.ok(shot.bytes > 1000);
    assert.ok(shot.jpegBase64.startsWith("/9j/"));
    const jpgBuf = Buffer.from(shot.jpegBase64, "base64");
    assert.equal(jpgBuf.length, shot.bytes);
    assert.equal(jpgBuf[0], 0xff);
    assert.equal(jpgBuf[1], 0xd8);
    assert.equal(jpgBuf[jpgBuf.length - 2], 0xff);
    assert.equal(jpgBuf[jpgBuf.length - 1], 0xd9);
    assert.equal(typeof shot.pixelHash, "string");
    assert.equal(shot.pixelHash.length, 16);
    assert.equal(typeof shot.rawPixelHash, "string");
    assert.equal(shot.rawPixelHash.length, 16);

    const regionShot = await bridge.capture({ mode: "region", x: 0, y: 0, w: 160, h: 160, maxWidth: 160, quality: 50 });
    assert.equal(typeof regionShot.rawPixelHash, "string");
    assert.equal(regionShot.rawPixelHash.length, 16);
    assert.equal(typeof regionShot.prevRawPixelHash, "string");
    assert.equal(regionShot.prevRawPixelHash.length, 16);

    const resizedShot = await bridge.capture({ mode: "screen", maxWidth: 640, quality: 50, grid: true });
    assert.ok(resizedShot.bytes > 1000);
    assert.equal(Buffer.from(resizedShot.jpegBase64, "base64").length, resizedShot.bytes);

    const fastCheck = await bridge.capture({ mode: "screen", maxWidth: 480, quality: 50, skipHash: shot.pixelHash, skipRawHash: shot.rawPixelHash });
    assert.equal(typeof fastCheck.unchanged, "boolean");
    assert.equal(typeof fastCheck.rawPixelHash, "string");
    assert.equal(fastCheck.rawPixelHash.length, 16);

    const sysInfo = await bridge.systemControl({ action: "system_info" });
    assert.equal(typeof sysInfo.memoryLoadPercent, "number");
    assert.ok(sysInfo.totalRamMb > 512);

    const vol = await bridge.systemControl({ action: "volume_get" });
    assert.ok(vol.volume >= 0 && vol.volume <= 100);
    assert.equal(typeof vol.muted, "boolean");

    const targetHwnd = active?.hwnd || windows[0]?.hwnd || 0;
    if (targetHwnd) {
      const tree = await bridge.getUiaTree({
        ...(active?.hwnd ? {} : { hwnd: targetHwnd }),
        maxElements: 15,
        includeText: true
      });
      assert.equal(typeof tree.hwnd, "number");
      assert.equal(typeof tree.treeGen, "number");
      assert.ok(Number.isInteger(tree.treeGen) && tree.treeGen >= 1);
      assert.ok(Array.isArray(tree.elements));
      assert.equal(typeof tree.visibleText, "string");
      if (tree.elements.length > 0) {
        assert.equal(typeof tree.elements[0].cx, "number");
        assert.equal(typeof tree.elements[0].cy, "number");
      }

      const somShot = await bridge.capture({ mode: "screen", maxWidth: 640, quality: 55, som: 1 });
      assert.ok(somShot.bytes > 1000);
      assert.ok(somShot.jpegBase64.startsWith("/9j/"));
      assert.equal(typeof somShot.somCount, "number");
      assert.ok(somShot.somCount >= 0 && somShot.somCount <= Math.min(40, tree.elements.length));

      const tree2 = await bridge.getUiaTree({
        ...(active?.hwnd ? {} : { hwnd: targetHwnd }),
        maxElements: 15
      });
      assert.equal(tree2.treeGen, tree.treeGen + 1);

      await assert.rejects(
        bridge.uiaAct({ elementId: 1, action: "focus", treeGen: tree.treeGen }),
        /bayat/i
      );
      await assert.rejects(
        bridge.uiaAct({ elementId: 1, action: "focus", treeGen: 0 }),
        /bayat/i
      );
      await assert.rejects(
        bridge.uiaAct({ elementId: 99999, action: "focus" }),
        /gecersiz|suresi dolmus/i
      );
    }

    const emptyType = await bridge.sendInput({ action: "type_text", text: "" });
    assert.equal(emptyType.characters, 0);
    assert.equal(emptyType.aborted, false);

    const abortRes = await bridge.abortInput();
    assert.equal(abortRes.aborted, true);
  } finally {
    await bridge.stop();
  }
});

test("native-bridge uiaAct forwards optional treeGen while staying backwards compatible", async () => {
  const { EventEmitter } = require("node:events");
  const { PassThrough } = require("node:stream");
  const sent = [];

  const bridge = createNativeBridge({
    binaryPath: __filename,
    spawnImpl: () => {
      const child = new EventEmitter();
      child.killed = false;
      child.exitCode = null;
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = {
        write(chunk) {
          const msg = JSON.parse(String(chunk).trim());
          sent.push(msg);
          if (msg.cmd === "exit") {
            child.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: { exiting: true } }) + "\n");
          } else {
            child.stdout.write(JSON.stringify({ id: msg.id, ok: true, result: { elementId: msg.elementId, patternUsed: "focus", cursorFree: true } }) + "\n");
          }
          return true;
        }
      };
      child.kill = () => { child.killed = true; };
      return child;
    }
  });

  try {
    await bridge.uiaAct({ elementId: 2, action: "focus" });
    await bridge.uiaAct({ elementId: 3, action: "invoke", treeGen: 12 });
    await bridge.getKnownFolders();
    await bridge.uiaFindAct({
      query: "Gönder",
      action: "invoke",
      preferUia: true,
      originX: 1920,
      originY: 0,
      screenW: 1280,
      screenH: 1024
    });
    await bridge.uiaLocate({
      query: "Gönder",
      nearX: 500,
      nearY: 500,
      originX: 1920,
      originY: 0,
      screenW: 1280,
      screenH: 1024
    });
    await bridge.capture({ mode: "window", hwnd: 42, maxWidth: 1280, quality: 65, som: true });
    assert.equal("treeGen" in sent[0], false);
    assert.equal(sent[0].elementId, 2);
    assert.equal(sent[1].treeGen, 12);
    assert.equal(sent[1].elementId, 3);
    assert.equal(sent[2].cmd, "known_folders");
    assert.equal(sent[3].cmd, "uia_find_act");
    assert.equal(sent[3].preferUia, 1);
    assert.equal(sent[3].originX, 1920);
    assert.equal(sent[3].screenW, 1280);
    assert.equal(sent[4].cmd, "uia_locate");
    assert.equal(sent[4].originX, 1920);
    assert.equal(sent[4].screenH, 1024);
    assert.equal(sent[5].cmd, "capture");
    assert.equal(sent[5].som, 1);
  } finally {
    await bridge.stop();
  }
});

test("new fast tools (system_control, browser_tabs, file_action, uia_find_and_act, scroll_window) validate and execute cleanly", async () => {
  const os = require("node:os");
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const { executeFileAction, resolveUserPath } = require("../src/core/file-tools.cjs");
  assert.equal(
    resolveUserPath("Masaüstü/Danışman Değişikliği Formu.pdf"),
    path.join(os.homedir(), "Desktop", "Danışman Değişikliği Formu.pdf")
  );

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

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pusula-ft-"));
  try {
    const filePath = path.join(tmpDir, "not.txt");
    await executeFileAction({ action: "write", path: filePath, content: "Merhaba Pusula Dive" });
    const read = await executeFileAction({ action: "read", path: filePath });
    assert.equal(read.content, "Merhaba Pusula Dive");
    const found = await executeFileAction({ action: "search", path: tmpDir, query: "NOT" });
    assert.equal(found.count, 1);

    const formPath = path.join(tmpDir, "Danışman Değişikliği Talep Formu.pdf");
    await fs.writeFile(formPath, "pdf", "utf8");
    await assert.rejects(
      executeFileAction(
        { action: "trash", path: path.join(tmpDir, "Danışman Değişikliği Formu") },
        { trashItem: async () => {} }
      ),
      /silinemedi/i
    );
    const trashed = await executeFileAction(
      { action: "trash", path: path.join(tmpDir, "Danışman Değişikliği Formu") },
      { trashItem: async (p) => fs.unlink(p) }
    );
    assert.equal(trashed.trashed, true);
    assert.equal(trashed.path, formPath);

    // Known folders injection + read/list ENOENT Turkish fuzzy fallback
    const { setKnownFolders } = require("../src/core/file-tools.cjs");
    const customDesktop = path.join(tmpDir, "OneDriveDesktop");
    const subFolder = path.join(customDesktop, "Ketebe Arşivi");
    await fs.mkdir(subFolder, { recursive: true });
    const turkishNote = path.join(customDesktop, "Danışman Değişikliği Notu.txt");
    await fs.writeFile(turkishNote, "Özel içerik", "utf8");
    try {
      setKnownFolders({ desktop: customDesktop });
      assert.equal(resolveUserPath("Masaüstü/test.txt"), path.join(customDesktop, "test.txt"));

      const fuzzyRead = await executeFileAction({
        action: "read",
        path: "Masaüstü/Danisman Degisikligi Notu"
      });
      assert.equal(fuzzyRead.path, turkishNote);
      assert.equal(fuzzyRead.content, "Özel içerik");

      const fuzzyList = await executeFileAction({
        action: "list",
        path: "Masaüstü/Ketebe Arsivi"
      });
      assert.equal(fuzzyList.path, subFolder);
      assert.equal(fuzzyList.count, 0);
    } finally {
      setKnownFolders({});
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
