const test = require("node:test");
const assert = require("node:assert/strict");
const { createChoiceGate, matchApproval, matchChoice } = require("../src/core/voice-intent.cjs");
const { normalizeComputerToolCall } = require("../src/core/computer-actions.cjs");

test("sesli onay son karar kelimesine bakar", () => {
  assert.equal(matchApproval("evet onayla"), true);
  assert.equal(matchApproval("Hayır, vazgeç!"), false);
  assert.equal(matchApproval("tamam ama yapma"), false);
  assert.equal(matchApproval("bir dakika düşüneyim"), undefined);
});

test("sesli seçim numara ya da seçenek adıyla eşleşir", () => {
  const options = ["Chrome", "Edge sekmesi", "Firefox"];
  assert.equal(matchChoice("ikinci", options), 1);
  assert.equal(matchChoice("üç", options), 2);
  assert.equal(matchChoice("firefox olsun", options), 2);
  assert.equal(matchChoice("edge sekmesi", options), 1);
  assert.equal(matchChoice("belki", options), undefined);
  assert.equal(matchChoice("dört", options), undefined);
});

test("seçim kapısı geçerli indeksi çözer, süreyi ve iptali -1 yapar", async () => {
  const gate = createChoiceGate({ timeoutMs: 20 });
  const first = gate.request({ question: "Hangisi?", options: ["a", "b"] });
  assert.equal(gate.respond(gate.pendingId(), 5), false);
  assert.equal(gate.respond(gate.pendingId(), 1), true);
  assert.equal(await first, 1);
  assert.equal(await gate.request({ question: "Hangisi?", options: ["a", "b"] }), -1);
  const third = gate.request({ question: "Hangisi?", options: ["a", "b"] });
  gate.cancelAll();
  assert.equal(await third, -1);
});

test("ask_choice çağrısı doğrulanır", () => {
  const ok = normalizeComputerToolCall({ name: "ask_choice", args: { question: "Hangisi?", options: ["a", "b"] } });
  assert.deepEqual(ok, { type: "ask_choice", question: "Hangisi?", options: ["a", "b"] });
  assert.throws(() => normalizeComputerToolCall({ name: "ask_choice", args: { question: "x", options: ["a"] } }));
});
