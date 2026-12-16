const test = require("node:test");
const assert = require("node:assert/strict");
const {
  checkModePolicy,
  createApprovalGate,
  createRepeatGuard,
  summarizeAction
} = require("../src/core/execution-guard.cjs");

test("background mode blocks physical cursor actions while allowing terminal and UIA", () => {
  assert.equal(checkModePolicy("background", { type: "run_command", risk: "moderate" }).allowed, true);
  assert.equal(checkModePolicy("background", { type: "uia_action", action: "invoke" }).allowed, true);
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
