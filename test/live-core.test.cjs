const test = require("node:test");
const assert = require("node:assert/strict");
const { createRuntimeMetrics } = require("../src/core/live-metrics.cjs");
const { createLiveToolQueue } = require("../src/core/live-tool-queue.cjs");
const { createReconnectPolicy, isFatalCloseEvent } = require("../src/core/live-reconnect.cjs");
const { createSessionStateMachine, canTransition, SESSION_STATES } = require("../src/core/live-session-state.cjs");
const {
  MAX_LIVE_CONTEXT_CHARS,
  buildComputerControlContextUpdate,
  buildLiveContextSnapshotPayload,
  formatLiveContextSnapshot,
  sendComputerControlContextUpdate,
  sendLiveContextSnapshot
} = require("../src/core/live-context.cjs");

test("runtime metrics track TTFA, tool call latency, and reconnect counters", () => {
  let clock = 1000;
  const metrics = createRuntimeMetrics({ now: () => clock });
  assert.equal(metrics.snapshot().ttfaMs, 0);
  metrics.recordAudioOutput();
  assert.equal(metrics.snapshot().ttfaMs, 0, "audio outside a turn does not set TTFA");

  metrics.noteUserTranscript();
  clock += 120;
  const ttfa = metrics.recordAudioOutput();
  assert.equal(ttfa, 120);
  assert.equal(metrics.snapshot().ttfaMs, 120);
  clock += 80;
  assert.equal(metrics.recordAudioOutput(), undefined, "TTFA is recorded once per turn");

  metrics.recordToolCall(40);
  metrics.recordToolCall(60);
  metrics.recordCapture(12.345);
  metrics.recordFrameSent();
  metrics.recordFrameUnchanged();
  metrics.recordFrameError();
  metrics.recordAudioChunkSent();
  metrics.recordAudioChunkDropped();
  metrics.recordReconnect();
  metrics.recordGracefulRenewal();
  metrics.noteTurnComplete();

  const snap = metrics.snapshot();
  assert.equal(snap.ttfaMs, 120);
  assert.equal(snap.toolCalls, 2);
  assert.equal(snap.lastToolCallMs, 60);
  assert.equal(snap.maxToolCallMs, 60);
  assert.equal(snap.avgToolCallMs, 50);
  assert.equal(snap.lastCaptureMs, 12.35);
  assert.equal(snap.liveFramesSent, 1);
  assert.equal(snap.framesUnchanged, 1);
  assert.equal(snap.liveFrameErrors, 1);
  assert.equal(snap.audioChunksSent, 1);
  assert.equal(snap.audioChunksDropped, 1);
  assert.equal(snap.reconnects, 1);
  assert.equal(snap.gracefulRenewals, 1);
  assert.equal(snap.audioOutputChunks, 3);
  assert.equal(snap.uptimeMs, 200);
});

test("tool queue serializes calls, bypasses for stop_conversation, and honors cancellation", async () => {
  const order = [];
  const errors = [];
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  const queue = createLiveToolQueue({
    shouldBypass: (toolCall) => toolCall.functionCalls.some((call) => call.name === "stop_conversation"),
    handle: async (_sessionId, toolCall) => {
      const names = toolCall.functionCalls.map((call) => call.name);
      order.push(`start:${names.join(",")}`);
      if (names.includes("slow")) await gate;
      order.push(`end:${names.join(",")}`);
    },
    onError: (error) => errors.push(error)
  });

  const first = queue.enqueue(1, { functionCalls: [{ id: "a", name: "slow" }] });
  const second = queue.enqueue(1, { functionCalls: [{ id: "b", name: "click" }] });
  const cancelled = queue.cancel(["b"]);
  assert.deepEqual(cancelled, [{ id: "b", active: false }]);
  await queue.enqueue(1, { functionCalls: [{ id: "stop", name: "stop_conversation" }] });
  assert.equal(order.includes("start:stop_conversation"), true, "stop_conversation bypasses the tail");

  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(order, ["start:slow", "start:stop_conversation", "end:stop_conversation", "end:slow"]);
  assert.equal(errors.length, 0);
});

test("tool queue reports active state and catches handler errors", async () => {
  const errors = [];
  const queue = createLiveToolQueue({
    handle: async () => { throw new Error("bozuk"); },
    onError: (error) => errors.push(error.message)
  });
  queue.markActive("x");
  assert.equal(queue.isActive("x"), true);
  queue.markDone("x");
  assert.equal(queue.isActive("x"), false);
  await queue.enqueue(1, { functionCalls: [{ id: "x", name: "click" }] });
  assert.deepEqual(errors, ["bozuk"]);
});

test("reconnect policy backs off exponentially and resets", () => {
  const policy = createReconnectPolicy({ maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 3000 });
  assert.deepEqual(policy.nextAttempt(), { attempt: 1, maxAttempts: 3, delay: 1000 });
  assert.deepEqual(policy.nextAttempt(), { attempt: 2, maxAttempts: 3, delay: 2000 });
  assert.deepEqual(policy.nextAttempt(), { attempt: 3, maxAttempts: 3, delay: 3000 });
  assert.equal(policy.nextAttempt(), null);
  policy.reset();
  assert.deepEqual(policy.nextAttempt(), { attempt: 1, maxAttempts: 3, delay: 1000 });

  assert.equal(isFatalCloseEvent({ code: 1008, reason: "policy" }), true);
  assert.equal(isFatalCloseEvent({ code: 4003, reason: "invalid" }), true);
  assert.equal(isFatalCloseEvent({ code: 1000, reason: "normal" }), false);
  assert.equal(isFatalCloseEvent({ code: 1006, reason: "network drop" }), false);
});

test("session state machine tracks allowed transitions", () => {
  assert.equal(SESSION_STATES.includes("reconnecting"), true);
  const seen = [];
  const machine = createSessionStateMachine({ onChange: (change) => seen.push(change) });
  assert.equal(machine.transition("connecting"), true);
  assert.equal(machine.transition("connected"), true);
  assert.equal(machine.transition("reconnecting"), true);
  assert.equal(machine.transition("connected"), true);
  assert.equal(machine.canTransition("idle"), true);
  assert.equal(canTransition("blocked", "connected"), false);
  assert.throws(() => machine.transition("blocked"), /Geçersiz oturum durumu/);
  assert.equal(machine.state, "connected");
  assert.equal(seen.length, 4);
  assert.equal(seen[1].from, "connecting");
});

test("computer control context update sends function declarations or clears tools", () => {
  const enabled = buildComputerControlContextUpdate(true);
  const declarations = enabled.tools.tools[0].functionDeclarations;
  assert.ok(declarations.length > 0);
  assert.ok(declarations.every((declaration) => declaration.behavior === "NON_BLOCKING"));
  assert.deepEqual(buildComputerControlContextUpdate(false), { tools: { tools: [] } });
  assert.throws(() => buildComputerControlContextUpdate("yes"), /mantıksal/);

  const sent = [];
  const connection = { sendContextUpdate: (params) => sent.push(params) };
  assert.equal(sendComputerControlContextUpdate(connection, false), true);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { tools: { tools: [] } });
  assert.equal(sendComputerControlContextUpdate({}, true), false);
  assert.equal(sendComputerControlContextUpdate({
    sendContextUpdate: () => { throw new Error("kapalı"); }
  }, true), false);
});

test("live context snapshot builds non-completing system update and sends safely", () => {
  const text = formatLiveContextSnapshot({
    activeWindow: { title: "Rapor.docx - Word", processName: "WINWORD" },
    openWindows: [{ title: "Rapor.docx - Word" }, { title: "Chrome" }],
    lastAction: { tool: "open_application", summary: "Uygulama aç: Word" },
    memoryNote: "proje: pusula",
    reason: "pencere değişti"
  });
  assert.match(text, /^\[SİSTEM BAĞLAMI — pencere değişti — YANIT VERME\]/);
  assert.match(text, /Aktif pencere: Rapor\.docx - Word \(WINWORD\)/);
  assert.match(text, /Açık pencereler: Rapor\.docx - Word, Chrome/);
  assert.match(text, /Son eylem: Uygulama aç: Word/);
  assert.match(text, /Hafıza: proje: pusula/);
  assert.ok(text.length <= MAX_LIVE_CONTEXT_CHARS);

  assert.equal(formatLiveContextSnapshot({}), "");
  assert.equal(buildLiveContextSnapshotPayload({}), null);

  const sent = [];
  const conn = { sendClientContent: (payload) => sent.push(payload) };
  assert.equal(sendLiveContextSnapshot(conn, { activeWindow: { title: "Not Defteri" } }), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].turnComplete, false);
  assert.equal(sent[0].turns[0].role, "user");
  assert.match(sent[0].turns[0].parts[0].text, /Aktif pencere: Not Defteri/);

  assert.equal(sendLiveContextSnapshot({}, { activeWindow: { title: "X" } }), false);
  assert.equal(sendLiveContextSnapshot({
    sendClientContent: () => { throw new Error("kapalı"); }
  }, { activeWindow: { title: "X" } }), false);
});
