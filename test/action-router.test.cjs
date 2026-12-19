const test = require("node:test");
const assert = require("node:assert/strict");
const {
  isDocumentEditorWindow,
  isNativeWindowsApp,
  selectExecutionStrategy
} = require("../src/core/action-router.cjs");
const {
  normalizeAllowedKey,
  normalizeComputerToolCall
} = require("../src/core/computer-actions.cjs");
const { createApprovalGate } = require("../src/core/execution-guard.cjs");
const { parseLocalIntent } = require("../src/core/local-intent.cjs");

test("action router picks background shortcut, UIA, or cursor automatically", () => {
  const wordWin = { hwnd: 10, pid: 100, processName: "WINWORD", title: "Sunum metni - Word" };
  const photosWin = { hwnd: 20, pid: 200, processName: "Microsoft.Photos", title: "Fotoğraflar" };
  const browserWin = { hwnd: 30, pid: 300, processName: "chrome", title: "Google Chrome" };

  assert.equal(isDocumentEditorWindow(wordWin), true);
  assert.equal(isDocumentEditorWindow(browserWin), false);
  assert.equal(isNativeWindowsApp(photosWin), true);

  const alignRoute = selectExecutionStrategy({
    action: { type: "click", x: 300, y: 120, button: "left", target: "Sola hizala", purpose: "metni sola hizala" },
    activeWindow: wordWin,
    executionMode: "auto",
    hasUiaFindAct: true
  });
  assert.equal(alignRoute.strategy, "background_shortcut");
  assert.equal(alignRoute.preferredAction.key, "CTRL+L");

  // Browser clicks with similar wording must NOT trigger Word Ctrl+L (address bar)
  const browserRoute = selectExecutionStrategy({
    action: { type: "click", x: 300, y: 120, button: "left", target: "Sola hizala", purpose: "sola hizala" },
    activeWindow: browserWin,
    executionMode: "auto",
    hasUiaFindAct: true
  });
  assert.equal(browserRoute.strategy, "background_uia");

  const photosRoute = selectExecutionStrategy({
    action: { type: "click", x: 500, y: 100, button: "left", target: "İyileştir", purpose: "fotoğrafı iyileştir" },
    activeWindow: photosWin,
    executionMode: "auto",
    hasUiaFindAct: true
  });
  assert.equal(photosRoute.strategy, "background_uia");
  assert.equal(photosRoute.allowCursorFallback, true);

  const driveRoute = selectExecutionStrategy({
    action: { type: "click", x: 500, y: 100, button: "left", target: "İyileştir", purpose: "fotoğrafı iyileştir" },
    activeWindow: photosWin,
    executionMode: "drive",
    hasUiaFindAct: true
  });
  assert.equal(driveRoute.strategy, "cursor_direct");

  const rightClickRoute = selectExecutionStrategy({
    action: { type: "click", x: 500, y: 500, button: "right", target: "İyileştir", purpose: "menü aç" },
    activeWindow: photosWin,
    executionMode: "auto",
    hasUiaFindAct: true
  });
  assert.equal(rightClickRoute.strategy, "cursor_direct");

  const cursorRoute = selectExecutionStrategy({
    action: { type: "click", x: 500, y: 500, button: "left", atCursor: true, target: "şurası", purpose: "imleçteki yere tıkla" },
    activeWindow: wordWin,
    executionMode: "auto",
    hasUiaFindAct: true
  });
  assert.equal(cursorRoute.strategy, "cursor_direct");

  const sysRoute = selectExecutionStrategy({
    action: { type: "system_control", action: "lock_screen" },
    activeWindow: wordWin,
    executionMode: "auto"
  });
  assert.equal(sysRoute.strategy, "background_api");
});

test("WIN+L press_key routes to instant lock_screen while raw key stays blocked", () => {
  assert.equal(normalizeAllowedKey("WIN+L"), "");
  assert.equal(normalizeAllowedKey("CTRL+SHIFT+F"), "CTRL+SHIFT+F");
  const normalized = normalizeComputerToolCall({
    name: "press_key",
    args: { key: "WIN+L", target: "Windows", purpose: "ekranı kilitle" }
  });
  assert.equal(normalized.type, "system_control");
  assert.equal(normalized.action, "lock_screen");
});

test("isWindowBoundAction separates window-scoped approvals from global system actions", () => {
  const { isWindowBoundAction } = require("../src/core/execution-guard.cjs");
  assert.equal(isWindowBoundAction({ type: "manage_window", action: "close" }), true);
  assert.equal(isWindowBoundAction({ type: "click", x: 10, y: 10 }), true);
  assert.equal(isWindowBoundAction({ type: "system_control", action: "hibernate" }), false);
  assert.equal(isWindowBoundAction({ type: "run_command", command: "restart-computer" }), false);
  assert.equal(isWindowBoundAction({ type: "quit_app" }), false);
});

test("approval gate preserves pending approval for same-PID dialog and deduplicates close by hwnd", async () => {
  const requests = [];
  const gate = createApprovalGate({ onRequest: (p) => requests.push(p) });
  const p1 = gate.request({
    action: { type: "manage_window", action: "close", target: "Sunum metni" },
    reason: "Kapatma onayı",
    expectedHwnd: 500,
    expectedPid: 42
  });
  const p2 = gate.request({
    action: { type: "manage_window", action: "close", target: "Sunum metni - Word" },
    reason: "Kapatma onayı",
    expectedHwnd: 500,
    expectedPid: 42
  });
  assert.equal(p1, p2);
  assert.equal(requests.length, 1);

  // Word's Save/Don't Save dialog shares PID 42 with a different hwnd
  assert.equal(gate.invalidateIfTargetChanged(600, 999, 42), false);
  // Switching to another app (PID 77) still cancels pending approval
  assert.equal(gate.invalidateIfTargetChanged(700, 999, 77), true);
  assert.equal(await p1, false);
});

test("local-intent handles Word alignment when editor is active and dictation toggle", () => {
  const wordCtx = { activeWindow: { processName: "WINWORD", title: "Sunum metni - Word" } };
  const browserCtx = { activeWindow: { processName: "chrome", title: "Google Chrome" } };

  assert.equal(parseLocalIntent("sola hizala", { sessionContext: wordCtx })?.args?.key, "CTRL+L");
  assert.equal(parseLocalIntent("ortala", { sessionContext: wordCtx })?.args?.key, "CTRL+E");
  assert.equal(parseLocalIntent("sağa yasla", { sessionContext: wordCtx })?.args?.key, "CTRL+R");
  assert.equal(parseLocalIntent("sola hizala", { sessionContext: browserCtx })?.args?.key, undefined);
  assert.equal(parseLocalIntent("dikteyi kapat")?.args?.key, "WIN+H");
  assert.equal(parseLocalIntent("dikte tuşuna bas")?.args?.key, "WIN+H");
  assert.equal(parseLocalIntent("yazının tümünü seç")?.args?.key, "CTRL+A");
});
