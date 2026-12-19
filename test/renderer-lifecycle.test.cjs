const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadRenderer({ setTimer = () => 0 } = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../src/renderer.cjs"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "../src/index.html"), "utf8");
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  const elements = new Map();
  const document = {
    body: { dataset: { windowMode: "compact" } },
    getElementById(id) {
      assert.equal(htmlIds.has(id), true, `Renderer element #${id} is missing from index.html`);
      if (!elements.has(id)) {
        elements.set(id, {
          dataset: {},
          style: {},
          listeners: {},
          value: "",
          get selectedOptions() { return [{ textContent: this.value ? "Display 1" : "Ekran seç" }]; },
          classList: { toggle() {} },
          addEventListener(name, callback) { this.listeners[name] = callback; },
          setAttribute() {},
          removeAttribute() {},
          replaceChildren() {},
          add() {},
          append(...children) { this.children = (this.children || []).concat(children); },
          contains() { return false; },
          focus() {}
        });
      }
      return elements.get(id);
    },
    createElement() {
      return { append(...children) { this.children = children; } };
    }
  };
  const subscriptions = {};
  const pusula = {
    getStatus: async () => ({ hasApiKey: true, encryptionAvailable: true }),
    getPreferences: async () => ({ preferences: { plannerProvider: "none" }, factCount: 0, hasPlannerKey: false }),
    savePreferences: async (patch) => ({ preferences: patch }),
    runLocalCommand: async (text) => ({ ok: true, source: "local_fast", reply: `Yerel: ${text}` }),
    onState() {},
    onUserTranscript(callback) { subscriptions.userTranscript = callback; },
    onAssistantTranscript(callback) { subscriptions.assistantTranscript = callback; },
    onTranscriptTurnComplete(callback) { subscriptions.turnComplete = callback; },
    onStopRequested(callback) { subscriptions.stopRequested = callback; },
    onAudio() {},
    onAudioInterrupt() {},
    onNotice() {},
    onActivityLog(callback) { subscriptions.activityLog = callback; },
    onActionStatus(callback) { subscriptions.actionStatus = callback; },
    stopSession: async () => ({ stopped: true }),
    listScreens: async () => [{ id: "screen:1", name: "Display 1" }],
    lookAtScreen: async () => ({ sent: true }),
    setComputerControl: async (enabled) => ({ enabled }),
    setWindowMode: async (mode) => ({ mode }),
    respondToComputerAction: async () => ({ executed: false }),
    onComputerControlState(callback) { subscriptions.computerControlState = callback; },
    onScreenFeedState(callback) { subscriptions.screenFeedState = callback; },
    onComputerActionProposal(callback) { subscriptions.computerActionProposal = callback; },
    onComputerActionResult(callback) { subscriptions.computerActionResult = callback; },
    onWindowMode(callback) { subscriptions.windowMode = callback; },
    onMetrics(callback) { subscriptions.metrics = callback; }
  };
  const context = vm.createContext({
    document,
    window: { pusula },
    navigator: { mediaDevices: { enumerateDevices: async () => [], addEventListener() {} } },
    Option: function Option(text, value) { return { textContent: text, value }; },
    atob: globalThis.atob,
    setTimeout: setTimer,
    clearTimeout() {}
  });
  vm.runInContext(`${source}\nglobalThis.testHooks = {
    stopConversation,
    appendPcmOutput,
    submitCommand,
    setStopAudioCapture(fn) { stopAudioCapture = fn; },
    state
  };`, context, { filename: "renderer.cjs" });
  return { context, document, pusula, subscriptions };
}

test("manual screen capture stays idle until the user requests an extra look", async () => {
  const { context, pusula } = loadRenderer();
  let looks = 0;
  pusula.lookAtScreen = async () => {
    looks++;
    return { sent: true };
  };
  await new Promise(setImmediate);

  assert.equal(context.testHooks.state.screenLooking, false);
  assert.equal(looks, 0);
});

test("an extra screen capture is sent only through the explicit screen-look control", async () => {
  const { context, document, pusula } = loadRenderer();
  const requestedSources = [];
  pusula.lookAtScreen = async (sourceId) => {
    requestedSources.push(sourceId);
    return { sent: true };
  };
  await new Promise(setImmediate);
  context.testHooks.state.connection = "connected";
  document.getElementById("screen-select").value = "screen:1";

  await document.getElementById("screen-look").listeners.click();

  assert.deepEqual(requestedSources, ["screen:1"]);
  assert.equal(context.testHooks.state.screenLooking, false);
  assert.match(document.getElementById("screen-status").textContent, /tek kare gönderildi/);
});

test("text output is the default and spoken responses can be toggled", async () => {
  const { context, document } = loadRenderer();
  await new Promise(setImmediate);
  assert.equal(context.testHooks.state.voiceOutputEnabled, false);
  assert.match(document.getElementById("voice-output-label").textContent, /kapalı/);

  let audioBuffers = 0;
  context.testHooks.state.connection = "connected";
  context.testHooks.state.audioContext = {
    currentTime: 0,
    createBuffer() {
      audioBuffers++;
      return { duration: 0.1, getChannelData: () => new Float32Array(2) };
    },
    createBufferSource: () => ({ connect() {}, start() {} })
  };
  context.testHooks.appendPcmOutput("AAAA");
  assert.equal(audioBuffers, 0);

  document.getElementById("voice-output-toggle").listeners.click();
  assert.equal(context.testHooks.state.voiceOutputEnabled, true);
  assert.match(document.getElementById("voice-output-label").textContent, /açık/);
  context.testHooks.appendPcmOutput("AAAA");
  assert.equal(audioBuffers, 1);
});

test("notch stays compact during assistant speech and reveals live status only on hover", async () => {
  const { context, document, subscriptions } = loadRenderer();
  await new Promise(setImmediate);
  subscriptions.activityLog({ kind: "cursor_free", summary: "WhatsApp açılıyor" });
  subscriptions.assistantTranscript({ text: "WhatsApp'ı" });
  subscriptions.assistantTranscript({ text: " açıyorum. Sonra sohbeti bulacağım.", finished: true });
  await new Promise(setImmediate);

  assert.equal(context.testHooks.state.windowMode, "compact");
  assert.equal(document.getElementById("peek-activity-text").textContent, "Arka Plan: WhatsApp açılıyor");
  assert.equal(document.getElementById("assistant-response-text").textContent, "WhatsApp'ı açıyorum. Sonra sohbeti bulacağım.");

  document.getElementById("app-shell").listeners.mouseenter();
  await new Promise(setImmediate);
  assert.equal(context.testHooks.state.windowMode, "peek");
});

test("offline commands run immediately without an active Gemini Live session", async () => {
  const { context, document, pusula } = loadRenderer();
  const calls = [];
  pusula.runLocalCommand = async (cmd) => {
    calls.push(cmd);
    return { ok: true, source: "local_fast", reply: "Ses seviyesi %50 olarak ayarlandı." };
  };
  await new Promise(setImmediate);
  assert.equal(context.testHooks.state.connection, "idle");

  await context.testHooks.submitCommand("sesi 50 yap");
  assert.deepEqual(calls, ["sesi 50 yap"]);
  assert.equal(document.getElementById("assistant-response-text").textContent, "Ses seviyesi %50 olarak ayarlandı.");
});

test("streamed transcript fragments form a single readable response", async () => {
  const { document, subscriptions } = loadRenderer();
  await new Promise(setImmediate);
  subscriptions.assistantTranscript({ text: "WhatsApp'ı" });
  subscriptions.assistantTranscript({ text: " açıyorum." });
  assert.equal(document.getElementById("assistant-response-text").textContent, "WhatsApp'ı açıyorum.");
  assert.equal(document.getElementById("transcript-list").children.length, 1);
  subscriptions.turnComplete();
  subscriptions.assistantTranscript({ text: "Hazır." });
  assert.equal(document.getElementById("transcript-list").children.length, 2);
});

test("tool error results do not split or pollute streamed assistant transcript", async () => {
  const { document, subscriptions } = loadRenderer();
  await new Promise(setImmediate);
  subscriptions.assistantTranscript({ text: "Arama sonuçlarından fakülte web" });
  subscriptions.computerActionResult({ success: false, message: "Bu UIA ogesi imlecsiz deseni desteklemiyor." });
  subscriptions.assistantTranscript({ text: " sitesine tıklıyorum." });
  assert.equal(document.getElementById("transcript-list").children.length, 1);
  assert.equal(document.getElementById("assistant-response-text").textContent, "Arama sonuçlarından fakülte web sitesine tıklıyorum.");
});

test("hover opens the preview, mouse leave shrinks back to compact, and clicking opens full view", async () => {
  const timers = [];
  const { context, document } = loadRenderer({
    setTimer: (fn, delay) => {
      timers.push({ fn, delay });
      return timers.length;
    }
  });
  await new Promise(setImmediate);
  document.getElementById("app-shell").listeners.mouseenter();
  await new Promise(setImmediate);
  assert.equal(context.testHooks.state.windowMode, "peek");
  assert.equal(document.body.dataset.notchTransition, "expanding");

  document.getElementById("app-shell").listeners.mouseleave();
  timers.find(({ delay }) => delay === 160).fn();
  assert.equal(document.body.dataset.notchTransition, "collapsing");
  timers.find(({ delay }) => delay === 170).fn();
  await new Promise(setImmediate);
  assert.equal(context.testHooks.state.windowMode, "compact");

  document.getElementById("notch-strip").listeners.click();
  await new Promise(setImmediate);
  assert.equal(context.testHooks.state.windowMode, "expanded");
});

test("screen status reflects whether frames are actually being sent", async () => {
  const { document, subscriptions } = loadRenderer();
  await new Promise(setImmediate);
  subscriptions.computerControlState({ enabled: true });
  assert.match(document.getElementById("computer-control-status").textContent, /bekleniyor/);
  subscriptions.screenFeedState({ active: true });
  assert.match(document.getElementById("computer-control-status").textContent, /Canlı ekran ve bilgisayar kontrolü açık/);
  subscriptions.screenFeedState({ active: false });
  assert.match(document.getElementById("computer-control-status").textContent, /bekleniyor/);
});

test("ending a session sends the stop request before audio cleanup finishes", async () => {
  const { context, pusula } = loadRenderer();
  let release;
  let stopCalled = false;
  context.testHooks.setStopAudioCapture(() => new Promise((resolve) => { release = resolve; }));
  pusula.stopSession = async () => { stopCalled = true; };
  const stopping = context.testHooks.stopConversation();
  assert.equal(stopCalled, true);
  release();
  await stopping;
});

test("stopping the Live session still runs when local audio cleanup fails", async () => {
  const { context, pusula } = loadRenderer();
  const cleanupError = new Error("AudioContext close failed");
  let stopCalled = false;
  pusula.stopSession = async () => {
    stopCalled = true;
    return { stopped: true };
  };
  context.testHooks.setStopAudioCapture(async () => { throw cleanupError; });

  await assert.rejects(context.testHooks.stopConversation(), (error) => error === cleanupError);
  assert.equal(stopCalled, true);
});

test("stopping reports both local cleanup and Live session errors", async () => {
  const { context, pusula } = loadRenderer();
  const cleanupError = new Error("AudioContext close failed");
  const sessionError = new Error("Live close failed");
  pusula.stopSession = async () => { throw sessionError; };
  context.testHooks.setStopAudioCapture(async () => { throw cleanupError; });

  await assert.rejects(context.testHooks.stopConversation(), (error) => {
    assert.equal(error.name, "AggregateError");
    assert.equal(error.errors.length, 2);
    assert.equal(error.errors[0], cleanupError);
    assert.equal(error.errors[1], sessionError);
    return true;
  });
});

test("latency HUD renders TTFA, step, and frame timings from main-process metrics", async () => {
  const { document, subscriptions } = loadRenderer();
  await new Promise(setImmediate);
  subscriptions.metrics({ ttfaMs: 240, lastToolCallMs: 85.6, lastCaptureMs: 1400 });
  assert.equal(document.getElementById("latency-hud").textContent, "İlk ses: 240 ms · Adım: 86 ms · Kare: 1.4 sn");
  subscriptions.metrics({ ttfaMs: 0, lastToolCallMs: 0, lastCaptureMs: 0 });
  assert.equal(document.getElementById("latency-hud").textContent, "İlk ses: — · Adım: — · Kare: —");
});

test("assistant transcript replace overwrites partial stream instead of appending mid-sentence", async () => {
  const { context, subscriptions } = loadRenderer();
  await new Promise(setImmediate);
  subscriptions.assistantTranscript({ text: "Sayfa ilerletilemiyor, muhtemelen modal", finished: false });
  subscriptions.assistantTranscript({
    text: "Bu adımı doğrulayamadım; tekrar deneyeyim.",
    finished: true,
    replace: true
  });
  assert.equal(context.testHooks.state.lastAssistantText, "Bu adımı doğrulayamadım; tekrar deneyeyim.");
  assert.equal(context.testHooks.state.transcriptStream, undefined);
});

test("action status updates live compass emblem and hover activity without showing a separate card, and chunk finished does not split turn", async () => {
  const { document, subscriptions } = loadRenderer();
  await new Promise(setImmediate);
  subscriptions.actionStatus({ phase: "working", label: "Çalışıyor", text: "API keys sekmesini kapatıyorum." });
  assert.equal(document.getElementById("peek-activity-text").textContent, "API keys sekmesini kapatıyorum.");
  assert.equal(document.getElementById("notch-mark").dataset.state, "working");
  assert.equal(document.getElementById("notch-indicator").dataset.state, "working");

  subscriptions.assistantTranscript({ text: "Han Duvarları", finished: true });
  subscriptions.assistantTranscript({ text: "şiirinin tamamını ekliyorum.", finished: false });
  assert.equal(document.getElementById("transcript-list").children.length, 1);
  assert.equal(document.getElementById("assistant-response-text").textContent, "Han Duvarları şiirinin tamamını ekliyorum.");
});
