const test = require("node:test");
const assert = require("node:assert/strict");
const {
  checkModePolicy,
  createApprovalGate,
  createRepeatGuard,
  requiresLocalApproval,
  summarizeAction
} = require("../src/core/execution-guard.cjs");

test("background mode blocks physical cursor actions while allowing terminal, UIA, and cursor-free scroll", () => {
  assert.equal(checkModePolicy("background", { type: "run_command", risk: "moderate" }).allowed, true);
  assert.equal(checkModePolicy("background", { type: "uia_action", action: "invoke" }).allowed, true);
  assert.equal(checkModePolicy("background", { type: "scroll", direction: "down", steps: 3, mode: "large" }).allowed, true);
  assert.equal(checkModePolicy("background", { type: "scroll", continuous: "start", direction: "down", speed: "slow" }).allowed, true);
  assert.equal(checkModePolicy("background", { type: "scroll", direction: "up", ticks: 4, zoom: true }).allowed, false);
  assert.equal(checkModePolicy("guide", { type: "observe_desktop", waitSeconds: 1 }).allowed, true);
  const blocked = checkModePolicy("background", { type: "click", button: "left" });
  assert.equal(blocked.allowed, false);
  assert.match(blocked.message, /Arka Plan modu/);

  assert.equal(checkModePolicy("drive", { type: "click", button: "left" }).allowed, true);

  const guideRead = checkModePolicy("guide", { type: "run_command", risk: "safe" });
  assert.equal(guideRead.allowed, true);
  const guideWrite = checkModePolicy("guide", { type: "run_command", risk: "moderate" });
  assert.equal(guideWrite.allowed, false);
  assert.equal(guideWrite.dryRun, true);
});

test("unified approval matrix enforces approval consistently across UIA, click_at, press_key, and file/window tools", () => {
  assert.equal(requiresLocalApproval({ type: "manage_window", action: "close", target: "Not Defteri" }), true);
  assert.equal(requiresLocalApproval({ type: "file_action", action: "trash", path: "Masaüstü/a.txt" }), true);
  assert.equal(requiresLocalApproval({ type: "run_command", requiresConfirmation: true }), true);
  assert.equal(requiresLocalApproval({ type: "press_key", key: "DELETE", target: "rapor.pdf", purpose: "dosyayı sil" }), true);
  assert.equal(requiresLocalApproval({ type: "press_key", key: "DELETE", target: "Word", purpose: "boş satırı sil" }), false);
  assert.equal(requiresLocalApproval({ type: "click", target: "Satın Al", purpose: "siparişi öde" }), true);
  assert.equal(requiresLocalApproval({ type: "uia_find_and_act", action: "invoke", target: "Satın Al", purpose: "siparişi öde" }), true);
  assert.equal(requiresLocalApproval({ type: "click", target: "Gönder", purpose: "mesajı gönder" }), false);
  assert.equal(requiresLocalApproval({ type: "uia_find_and_act", action: "invoke", target: "Gönder", purpose: "mesajı gönder" }), false);
  assert.equal(requiresLocalApproval({ type: "click", target: "Ara", purpose: "sayfada ara" }), false);
  assert.match(summarizeAction({ type: "scroll", continuous: "start", direction: "down", speed: "slow" }), /Sürekli kaydır/);
  assert.match(summarizeAction({ type: "observe_desktop", waitSeconds: 2 }), /2 sn/);
});

test("repeat guard halts identical failing actions after maxRepeats", () => {
  let t = 1000;
  const guard = createRepeatGuard({ maxRepeats: 2, windowMs: 10_000, now: () => t });
  const action = { type: "click", button: "left", x: 100, y: 200, target: "Gönder" };

  assert.equal(guard.check(action).blocked, false);
  guard.record(action, { changed: false });
  assert.equal(guard.check(action).blocked, false);
  guard.record({ ...action, x: 105, y: 196 }, { changed: false });
  assert.equal(guard.check({ ...action, x: 103, y: 202 }).blocked, true);

  t += 12_000;
  assert.equal(guard.check(action).blocked, false);
});

test("approval gate resolves only via explicit local response and cancels cleanly", async () => {
  const requests = [];
  const cleared = [];
  const gate = createApprovalGate({
    onRequest: (req) => requests.push(req),
    onClear: (ev) => cleared.push(ev),
    timeoutMs: 5000
  });
  const action = { type: "run_command", shell: "powershell", command: "Remove-Item -Recurse -Force tmp", purpose: "klasörü sil" };
  assert.match(summarizeAction(action), /POWERSHELL:/);

  const p0 = gate.request({ action, reason: "Yıkıcı komut" });
  const duplicate = gate.request({ action, reason: "Yıkıcı komut" });
  assert.equal(requests.length, 1);
  assert.equal(duplicate, p0);
  assert.equal(gate.respond("wrong-id", true), false);
  assert.equal(gate.respond(requests[0].requestId, true), true);
  assert.equal(gate.respond(requests[0].requestId, true), false);
  const p1 = p0;
  assert.equal(await p1, true);
  assert.equal(cleared.length, 1);

  const p2 = gate.request({ action, reason: "Yıkıcı komut" });
  gate.cancelAll("Acil durdurma");
  assert.equal(await p2, false);
});
