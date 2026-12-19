const test = require("node:test");
const assert = require("node:assert/strict");
const { createConnectionMonitor } = require("../src/core/connection-monitor.cjs");
const { createAxDiffer } = require("../src/core/ax-differ.cjs");
const { createContextCompactor } = require("../src/core/context-compactor.cjs");
const { computeRoiCrop, mapRoiPointToFullNorm, waitForFrameSettle } = require("../src/core/frame-settle.cjs");
const { createTrajectoryLog } = require("../src/core/trajectory-log.cjs");
const { evaluateStructuralRisk, isDraftPrivacyPrompt, normalizeDeclaredRisk } = require("../src/core/risk-policy.cjs");
const { createApprovalGate } = require("../src/core/execution-guard.cjs");
const { LOCAL_MODEL_PRESETS, chatWithProvider } = require("../src/core/planner-provider.cjs");
const { runByomCuaTurn } = require("../src/core/byom-cua.cjs");

test("connectionMonitor transitions connected -> slow -> offline -> connected and reports unverified cancel", () => {
  let t = 0;
  const events = [];
  const mon = createConnectionMonitor({
    slowThresholdMs: 4000,
    stallTimeoutMs: 20000,
    now: () => t,
    onChange: (snap) => events.push(snap.state)
  });

  mon.beginRequest("Adım 1");
  assert.equal(mon.snapshot().state, "connected");
  t = 4500;
  assert.equal(mon.tick().state, "slow");
  t = 21000;
  const offline = mon.tick();
  assert.equal(offline.state, "offline");
  assert.equal(offline.stalled, true);

  const stop = mon.stopLocally();
  assert.equal(stop.stoppedLocally, true);
  assert.equal(stop.remoteCancellationUnverified, true);
  assert.equal(stop.wasOffline, true);
  assert.equal(mon.snapshot().state, "connected");
  assert.ok(events.includes("slow") && events.includes("offline"));
});

test("axDiffer sends compact deltas and forces keyframe on window change or max deltas", () => {
  const differ = createAxDiffer({ maxConsecutiveDeltas: 2 });
  const base = [
    { id: 1, role: "Button", name: "Kaydet", cx: 100, cy: 200 },
    { id: 2, role: "TextBox", name: "Ad", value: "Ali", cx: 200, cy: 200 },
    { id: 3, role: "Button", name: "İptal", cx: 300, cy: 200 }
  ];
  const r1 = differ.render({ elements: base, windowKey: "100|Not" });
  assert.equal(r1.isDelta, false);
  assert.equal(r1.keyframeReason, "initial");

  const next = [
    base[0],
    { ...base[1], value: "Veli" },
    { id: 4, role: "Button", name: "Gönder", cx: 400, cy: 200 }
  ];
  const r2 = differ.render({ elements: next, windowKey: "100|Not" });
  assert.equal(r2.isDelta, true);
  assert.equal(r2.added, 1);
  assert.equal(r2.changed, 1);
  assert.equal(r2.removed, 1);

  const r3 = differ.render({ elements: next, windowKey: "100|Not" });
  assert.equal(r3.isDelta, true);
  assert.match(r3.body, /değişmedi/);

  const r4 = differ.render({ elements: next, windowKey: "100|Not" });
  assert.equal(r4.isDelta, false);
  assert.equal(r4.keyframeReason, "max_deltas");

  const r5 = differ.render({ elements: next, windowKey: "200|Chrome" });
  assert.equal(r5.isDelta, false);
  assert.equal(r5.keyframeReason, "window_changed");
});

test("contextCompactor stays append-only until high watermark then compacts in blocks", () => {
  const compactor = createContextCompactor({ maxVerbatimTurns: 6, keepRecentTurns: 3 });
  const small = Array.from({ length: 6 }, (_, i) => `Adım ${i + 1}`);
  const v1 = compactor.compactIfNeeded(small);
  assert.equal(v1.didCompact, false);
  assert.equal(v1.recentHistory.length, 6);

  const large = Array.from({ length: 7 }, (_, i) => `Adım ${i + 1}`);
  const v2 = compactor.compactIfNeeded(large);
  assert.equal(v2.didCompact, true);
  assert.equal(v2.recentHistory.length, 3);
  assert.equal(v2.compactedCount, 4);
  assert.match(v2.compactedSummary, /Adım 1/);
});

test("waitForFrameSettle exits early when changed frame stabilizes and ROI maps back accurately", async () => {
  const frames = [{ pixelHash: "a" }, { pixelHash: "b" }, { pixelHash: "b" }];
  let idx = 0;
  const settled = await waitForFrameSettle({
    beforeFrame: { pixelHash: "a" },
    captureFrame: async () => frames[Math.min(idx++, frames.length - 1)],
    initialDelayMs: 0,
    pollIntervalMs: 1,
    maxWaitMs: 500,
    settleStableCount: 2,
    sleep: async () => {}
  });
  assert.equal(settled.screenChanged, true);
  assert.equal(settled.settled, true);
  assert.equal(settled.polls, 3);

  const roi = computeRoiCrop({ normX: 500, normY: 500, frameWidth: 1920, frameHeight: 1080 });
  const center = mapRoiPointToFullNorm(500, 500, roi);
  assert.ok(Math.abs(center.x - 500) <= 2);
  assert.ok(Math.abs(center.y - 500) <= 2);
});

test("trajectoryLog redacts secrets and formats Airglide-style status report", () => {
  const log = createTrajectoryLog({ maxEntries: 5 });
  log.record({
    source: "byom",
    tool: "type_text",
    summary: "Anahtar sk-1234567890abcdefghijklmnop yazıldı",
    provider: "llamacpp",
    model: "Swooplet-Omni-2B",
    elapsedMs: 142,
    ok: true,
    verified: true
  });
  const list = log.list();
  assert.equal(list.length, 1);
  assert.doesNotMatch(list[0].summary, /sk-1234567890/);
  const report = log.formatStatusReport({
    appVersion: "0.2.0",
    provider: "llamacpp",
    model: "Swooplet-Omni-2B",
    lastHeard: "hesap makinesini aç",
    lastReply: "Açtım."
  });
  assert.match(report, /Pusula Dive Durum Raporu/);
  assert.match(report, /Swooplet-Omni-2B/);
  assert.match(report, /hesap makinesini aç/);
});

test("riskPolicy enforces one-way latch and detects draft privacy prompts", () => {
  assert.equal(normalizeDeclaredRisk("purchase"), "pay");
  const raised = evaluateStructuralRisk({
    action: { type: "press_key", key: "ENTER", target: "mesaj kutusu" },
    declaredRisk: "send",
    baseRisk: { level: "safe", requiresApproval: false, needsPreflight: false, reason: "" }
  });
  assert.equal(raised.requiresApproval, true);
  assert.equal(raised.riskKind, "send");

  const unsavedClose = evaluateStructuralRisk({
    action: { type: "manage_window", action: "close", target: "Not Defteri" },
    activeWindow: { title: "*Adsız - Not Defteri" },
    baseRisk: { level: "safe", requiresApproval: false, needsPreflight: false, reason: "" }
  });
  assert.equal(unsavedClose.requiresApproval, true);
  assert.equal(unsavedClose.riskKind, "close-unsaved");

  assert.equal(isDraftPrivacyPrompt("Ali'ye cuma toplantısı için kısa bir e-posta taslağı yaz"), true);
  assert.equal(isDraftPrivacyPrompt("Ekrandaki e-postayı oku ve yanıt taslağı yaz"), false);
});

test("approvalGate invalidates stale approval when foreground window HWND changes", async () => {
  let clearedPayload = null;
  const gate = createApprovalGate({
    timeoutMs: 5000,
    onClear: (p) => { clearedPayload = p; }
  });
  const promise = gate.request({
    action: { type: "manage_window", action: "close", target: "Chrome" },
    reason: "Pencere kapatma",
    expectedHwnd: 1001
  });
  assert.equal(gate.invalidateIfTargetChanged(1001, 50, 200), false);
  assert.equal(gate.invalidateIfTargetChanged(9999, 50, 50), false);
  assert.equal(gate.invalidateIfTargetChanged(2002, 50, 200), true);
  const approved = await promise;
  assert.equal(approved, false);
  assert.equal(clearedPayload.targetChanged, true);
});

test("plannerProvider exposes Swooplet-Omni-2B preset and passes disableReasoning for local servers", async () => {
  assert.ok(LOCAL_MODEL_PRESETS.some((p) => p.id === "swooplet-omni-2b" && p.provider === "llamacpp"));
  let sentBody = null;
  const res = await chatWithProvider(
    {
      provider: "llamacpp",
      model: "Swooplet-Omni-2B",
      userPrompt: "Merhaba",
      disableReasoning: true
    },
    {
      fetchImpl: async (_url, opts) => {
        sentBody = JSON.parse(opts.body);
        return {
          ok: true,
          status: 200,
          async json() { return { choices: [{ message: { content: "Tamam." } }] }; }
        };
      }
    }
  );
  assert.equal(res.content, "Tamam.");
  assert.deepEqual(sentBody.chat_template_kwargs, { enable_thinking: false });
});

test("byom-cua skips screenshot for draft privacy prompt, refines ROI, records trajectory & checklist", async () => {
  let captureCount = 0;
  let capturedImageLen = -1;
  const draftRes = await runByomCuaTurn({
    utterance: "Yarınki toplantı için e-posta taslağı yaz",
    preferences: { plannerProvider: "llamacpp", draftPrivacySkipScreen: true },
    captureFrame: async () => { captureCount++; return { jpegBase64: "AAAA".repeat(20) }; },
    executeAction: async () => ({ ok: true }),
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      const userMsg = body.messages[body.messages.length - 1];
      capturedImageLen = Array.isArray(userMsg.content) ? userMsg.content.length : 0;
      return {
        ok: true,
        status: 200,
        async json() { return { choices: [{ message: { content: '{"done":true,"reply":"Taslak hazır."}' } }] }; }
      };
    }
  });
  assert.equal(captureCount, 0);
  assert.equal(capturedImageLen, 0);
  assert.equal(draftRes.reply, "Taslak hazır.");

  const log = createTrajectoryLog();
  let lastChecklist = [];
  let executedAction = null;
  const calls = [
    '{"done":false,"refine":true,"call":{"name":"click_at","args":{"x":500,"y":500,"button":"left","target":"küçük simge","purpose":"Simgeyi aç"}},"note":"Simgeye tıkla"}',
    '{"x":1000,"y":1000}',
    '{"done":true,"reply":"Tıkladım."}'
  ];
  let callIdx = 0;
  const roiRes = await runByomCuaTurn({
    utterance: "Küçük simgeye tıkla",
    preferences: { plannerProvider: "llamacpp", roiRefineEnabled: true },
    trajectoryLog: log,
    onChecklist: (items) => { lastChecklist = items; },
    captureFrame: async () => ({
      jpegBase64: "BBBB".repeat(20),
      screenSize: { width: 1000, height: 1000 },
      activeWindow: { hwnd: 77, processName: "app.exe", title: "App" }
    }),
    captureRegion: async () => ({ jpegBase64: "CCCC".repeat(20) }),
    getUiaTree: async () => ({ elements: [{ id: 1, role: "Button", name: "Simge", cx: 500, cy: 500 }] }),
    executeAction: async (action) => {
      executedAction = action;
      return { ok: true, verified: true, screenChanged: true };
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() { return { choices: [{ message: { content: calls[callIdx++] } }] }; }
    })
  });
  assert.equal(roiRes.ok, true);
  assert.ok(executedAction.x > 500 && executedAction.y > 500);
  assert.equal(lastChecklist.length, 1);
  assert.equal(lastChecklist[0].status, "done");
  assert.equal(log.size(), 1);
});
