const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { createHash } = require("node:crypto");

function createHarness({ setTimer = setTimeout, getSources } = {}) {
  const mainPath = path.join(__dirname, "../src/main.cjs");
  const projectRequire = createRequire(mainPath);
  const responses = [];
  const clicks = [];
  const messages = [];
  const defaultBridge = {
    isAvailable: () => true,
    getMonitors: async () => ({
      monitors: [{ index: 0, primary: true, x: 0, y: 0, width: 1920, height: 1080 }]
    }),
    sendInput: async (args) => {
      if (args.action === "click" || args.action === "double_click" || args.action === "right_click") {
        clicks.push([args.x, args.y]);
      }
      return { done: true };
    }
  };
  const electron = {
    app: { whenReady: () => new Promise(() => {}), on() {} },
    screen: { getPrimaryDisplay: () => ({
      id: 1,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 }
    }) },
    desktopCapturer: {
      getSources: getSources || (async () => [{ display_id: "1", thumbnail: {
        isEmpty: () => false,
        toJPEG: () => Buffer.from("screen")
      } }])
    },
    session: {}, shell: {}, ipcMain: {}, globalShortcut: {}, safeStorage: {}
  };
  const context = vm.createContext({
    require: (name) => {
      if (name === "electron") return electron;
      return projectRequire(name);
    },
    __dirname: path.dirname(mainPath),
    process, Buffer, AbortController, setTimeout: setTimer, clearTimeout, setInterval, clearInterval, console
  });
  vm.runInContext(fs.readFileSync(mainPath, "utf8"), context, { filename: mainPath });
  context.testDefaultBridge = defaultBridge;
  context.testFingerprint = createHash("sha256").update("screen").digest("hex");
  context.testConnection = {
    sendToolResponse: (response) => responses.push(response),
    close: async () => {}
  };
  context.testBroadcast = (channel, payload) => messages.push({ channel, payload });
  vm.runInContext(`
    nativeBridge = testDefaultBridge;
    executionMode = "drive";
    liveSession = { id: 1, connection: testConnection };
    connectionState = "connected";
    computerControlEnabled = true;
    shouldReconnect = true;
    lastComputerFrame = { sessionId: 1, at: Date.now(), screenSize: { width: 1920, height: 1080 }, jpeg: Buffer.from("screen"), fingerprint: testFingerprint };
    broadcast = testBroadcast;
  `, context);
  return { context, responses, clicks, messages };
}

test("mouse movement does not disable control between desktop actions", async () => {
  const { context, responses, clicks, messages } = createHarness();
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "1", name: "click_at", args: { x: 100, y: 200, button: "left", target: "arama alanı", purpose: "aramayı aç" }
  }] })`, context);
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "2", name: "click_at", args: { x: 200, y: 300, button: "left", target: "uygulama", purpose: "uygulamayı aç" }
  }] })`, context);
  assert.equal(clicks.length, 2);
  assert.equal(responses.length, 2);
  assert.equal(vm.runInContext("computerControlEnabled", context), true);
  assert.equal(messages.some(({ channel }) => channel === "computer:control-state"), false);
});

test("live UIA actions retry a uniquely normalized accessible name", async () => {
  const { context, responses } = createHarness();
  const requests = [];
  context.testNativeBridge = {
    isAvailable: () => true,
    uiaFindAct: async (args) => {
      requests.push(args);
      if (requests.length === 1) throw new Error("Eslestirilen UIA ogesi bulunamadi.");
      return { matched: true, name: args.query };
    },
    getUiaTree: async () => ({ hwnd: 123, elements: [{ name: "Örnek Grup", enabled: true }] }),
    getActiveWindow: async () => null
  };
  vm.runInContext("getNativeBridge = () => testNativeBridge", context);
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "uia", name: "uia_find_and_act",
    args: { query: "ornekgrup", action: "invoke", purpose: "sohbeti aç" }
  }] })`, context);
  assert.equal(requests[1].query, "Örnek Grup");
  assert.equal(responses[0].functionResponses[0].response.output.executed, true);
});

test("local IPC returns an actionable UIA failure without a remote method exception", async () => {
  const { context } = createHarness();
  const handlers = {};
  context.testHandlers = handlers;
  context.testNativeBridge = {
    isAvailable: () => true,
    uiaFindAct: async () => { throw new Error("Eslestirilen UIA ogesi bulunamadi."); },
    getUiaTree: async () => ({ hwnd: 123, elements: [] })
  };
  vm.runInContext(`
    ipcMain.handle = (name, handler) => { testHandlers[name] = handler; };
    ipcMain.on = () => {};
    assertTrustedSender = () => {};
    getContextMemory = () => null;
    getNativeBridge = () => testNativeBridge;
    readOptionalKey = async () => "";
    registerIpcHandlers();
  `, context);
  const result = await handlers["command:run-local"]({}, "Örnek'e tıkla");
  assert.equal(result.ok, false);
  assert.equal(result.source, "local_error");
  assert.match(result.reply, /Ekranda eşleşen öğe bulunamadı/);
});

test("an old screen capture cannot overwrite an action's newer state", async () => {
  const { context } = createHarness();
  const sent = [];
  let finishCapture;
  context.testCapture = () => new Promise((resolve) => { finishCapture = resolve; });
  context.testConnection.sendRealtimeInput = (frame) => sent.push(frame);
  vm.runInContext(`
    capturePrimaryScreen = testCapture;
    startLiveScreenFeed(1);
    beginComputerAction();
    computerActionInFlight = false;
  `, context);
  finishCapture({ fingerprint: "old", jpeg: Buffer.from("old"), screenSize: { width: 1920, height: 1080 } });
  await new Promise(setImmediate);
  assert.equal(sent.length, 0);
  assert.equal(vm.runInContext("lastComputerFrame", context), undefined);
  vm.runInContext("stopLiveScreenFeed()", context);
});

test("visual verification captures a fresh image even when sampled pixels match", async () => {
  const { context } = createHarness();
  let captures = 0;
  context.testCapture = async (options) => {
    captures++;
    if (options?.skipHash) return { unchanged: true, screenSize: { width: 1920, height: 1080 } };
    return { jpegBase64: "ZnJlc2g=", pixelHash: "hash", fingerprint: "new", screenSize: { width: 1920, height: 1080 } };
  };
  vm.runInContext("capturePrimaryScreen = testCapture", context);
  const frame = await vm.runInContext(`waitForVisualChange({
    pixelHash: "hash", fingerprint: "old", jpegBase64: "b2xk", screenSize: { width: 1920, height: 1080 }
  }, { sessionId: 1, useAdaptive: true, maxWaitMs: 0, stepMs: 0 })`, context);
  assert.equal(captures, 2);
  assert.equal(frame.jpegBase64, "ZnJlc2g=");
  context.testFrame = frame;
  assert.equal(vm.runInContext(`framesDiffer(testFrame, { pixelHash: "hash", fingerprint: "old", jpegBase64: "b2xk" })`, context), true);
});

test("stop-conversation tool closes the session and prevents later computer actions", async () => {
  const { context, responses, clicks, messages } = createHarness();
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{ id: "stop", name: "stop_conversation", args: {} }] })`, context);
  assert.equal(vm.runInContext("computerControlEnabled", context), false);
  assert.equal(vm.runInContext("connectionState", context), "idle");
  assert.equal(messages.some(({ channel }) => channel === "session:stop-requested"), true);
  assert.equal(responses[0].functionResponses[0].response.output.stopping, true);
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    name: "click_at", args: { x: 100, y: 200, button: "left", target: "arama", purpose: "ara" }
  }] })`, context);
  assert.equal(clicks.length, 0);
});

test("waiting for an app returns a fresh frame, but does not continue after stopping", async () => {
  const timers = [];
  const { context, responses } = createHarness({ setTimer: (callback) => { timers.push(callback); return 1; } });
  const waiting = vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "wait", name: "wait_for_desktop", args: { seconds: 1 }
  }] })`, context);
  assert.equal(vm.runInContext("computerActionInFlight", context), true);
  timers.shift()();
  await waiting;
  assert.equal(responses[0].functionResponses[0].name, "wait_for_desktop");
  assert.equal(responses[0].functionResponses[0].parts[0].inlineData.mimeType, "image/jpeg");

  const interrupted = vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "wait2", name: "wait_for_desktop", args: { seconds: 1 }
  }] })`, context);
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{ id: "stop", name: "stop_conversation", args: {} }] })`, context);
  timers.shift()();
  await interrupted;
  assert.equal(responses.length, 2);
  assert.equal(responses[1].functionResponses[0].name, "stop_conversation");
});

test("a requested consequential action executes without a confirmation when the screen is unchanged", async () => {
  const { context, responses, clicks, messages } = createHarness({ setTimer: () => 1 });
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "send", name: "click_at", args: { x: 800, y: 800, button: "left", target: "Gönder", purpose: "mesajı gönder" }
  }] })`, context);
  assert.equal(clicks.length, 1);
  assert.equal(responses.length, 1);
  assert.equal(responses[0].functionResponses[0].response.output.executed, true);
  assert.equal(messages.some(({ channel }) => channel === "computer:action-proposal"), false);
});

test("a changed screen prevents the action and returns a fresh frame to the model", async () => {
  const { context, responses, clicks } = createHarness({
    getSources: async () => [{ display_id: "1", thumbnail: { isEmpty: () => false, toJPEG: () => Buffer.from("changed") } }]
  });
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "send", name: "click_at", args: { x: 800, y: 800, button: "left", target: "Gönder", purpose: "mesajı gönder" }
  }] })`, context);
  assert.equal(clicks.length, 0);
  assert.equal(responses.length, 1);
  assert.match(responses[0].functionResponses[0].response.error.message, /Ekran değişti/);
  assert.equal(responses[0].functionResponses[0].parts[0].inlineData.data, Buffer.from("changed").toString("base64"));
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "retry", name: "click_at", args: { x: 800, y: 800, button: "left", target: "Gönder", purpose: "mesajı gönder" }
  }] })`, context);
  assert.equal(clicks.length, 1);
  assert.equal(responses[1].functionResponses[0].response.output.executed, true);
});

test("preflight rejects changed images even when sampled pixel hashes match", async () => {
  const { context, responses, clicks } = createHarness();
  context.testCapture = async () => ({
    jpeg: Buffer.from("changed"), fingerprint: "new", pixelHash: "same",
    screenSize: { width: 1920, height: 1080 }
  });
  vm.runInContext(`
    capturePrimaryScreen = testCapture;
    lastComputerFrame.pixelHash = "same";
    lastComputerFrame.fingerprint = "old";
  `, context);
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "send", name: "click_at", args: { x: 800, y: 800, button: "left", target: "Gönder", purpose: "mesajı gönder" }
  }] })`, context);
  assert.equal(clicks.length, 0);
  assert.match(responses[0].functionResponses[0].response.error.message, /Ekran değişti/);
});

test("stopping the session during preflight capture prevents the action", async () => {
  let finishCapture;
  const { context, clicks } = createHarness({
    setTimer: () => 1,
    getSources: () => new Promise((resolve) => { finishCapture = resolve; })
  });
  const action = vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "send", name: "click_at", args: { x: 800, y: 800, button: "left", target: "Gönder", purpose: "mesajı gönder" }
  }] })`, context);
  await new Promise(setImmediate);
  await vm.runInContext("stopSession()", context);
  finishCapture([{ display_id: "1", thumbnail: { isEmpty: () => false, toJPEG: () => Buffer.from("screen") } }]);
  await action;
  assert.equal(clicks.length, 0);
});

test("a model-cancelled preflight does not execute its action", async () => {
  let finishCapture;
  const { context, clicks } = createHarness({
    getSources: () => new Promise((resolve) => { finishCapture = resolve; })
  });
  const action = vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "send", name: "click_at", args: { x: 800, y: 800, button: "left", target: "Gönder", purpose: "mesajı gönder" }
  }] })`, context);
  await new Promise(setImmediate);
  vm.runInContext('handleLiveMessage(1, { toolCallCancellation: { ids: ["send"] } })', context);
  finishCapture([{ display_id: "1", thumbnail: { isEmpty: () => false, toJPEG: () => Buffer.from("screen") } }]);
  await action;
  assert.equal(clicks.length, 0);
});

test("disabling and quickly re-enabling control does not revive an old action", async () => {
  let finishCapture;
  const { context, clicks } = createHarness({
    getSources: () => new Promise((resolve) => { finishCapture = resolve; })
  });
  const action = vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "send", name: "click_at", args: { x: 800, y: 800, button: "left", target: "Gönder", purpose: "mesajı gönder" }
  }] })`, context);
  await new Promise(setImmediate);
  vm.runInContext("setComputerControlState(false); computerControlEnabled = true", context);
  finishCapture([{ display_id: "1", thumbnail: { isEmpty: () => false, toJPEG: () => Buffer.from("screen") } }]);
  await action;
  assert.equal(clicks.length, 0);
});

test("preflight capture failures surface without executing", async () => {
  const { context, clicks, responses, messages } = createHarness({
    setTimer: () => 1,
    getSources: async () => { throw new Error("Ekran görüntüsü alınamadı"); }
  });
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "send", name: "click_at", args: { x: 800, y: 800, button: "left", target: "Gönder", purpose: "mesajı gönder" }
  }] })`, context);
  assert.equal(clicks.length, 0);
  assert.match(responses[0].functionResponses[0].response.error.message, /Ekran kontrol edilemedi/);
  assert.equal(messages.some(({ channel }) => channel === "app:notice"), true);
});

test("a denied approval is not shown again when the model replays the same action", async () => {
  const { context, responses, messages } = createHarness();
  vm.runInContext("mainWindow = undefined", context);
  const callExpr = (id) => `handleLiveToolCall(1, { functionCalls: [{
    id: "${id}", name: "manage_window", args: { action: "close", target: "Belge.txt — Not Defteri", purpose: "belgeyi kapat" }
  }] })`;
  const first = vm.runInContext(callExpr("close-1"), context);
  await new Promise(setImmediate);
  const requests = messages.filter(({ channel }) => channel === "approval:request");
  assert.equal(requests.length, 1);
  assert.equal(vm.runInContext(`approvalGate.respond(${JSON.stringify(requests[0].payload.requestId)}, false)`, context), true);
  await first;
  assert.match(responses[0].functionResponses[0].response.error.message, /onaylamadı.*iptal etti/i);
  assert.equal(messages.some(({ channel }) => channel === "approval:clear"), true);

  await vm.runInContext(callExpr("close-2"), context);
  assert.equal(messages.filter(({ channel }) => channel === "approval:request").length, 1);
  assert.equal(responses.length, 2);
  assert.match(responses[1].functionResponses[0].response.error.message, /az önce reddetti.*yeniden onay isteme/i);
});

test("an approved action replays without another approval prompt inside the replay window", async () => {
  const { context, responses, messages } = createHarness();
  vm.runInContext("mainWindow = undefined", context);
  let closes = 0;
  context.testBridge = {
    isAvailable: () => true,
    listWindows: async () => [{ hwnd: 55, pid: 12, processName: "notepad", title: "Belge.txt — Not Defteri", isForeground: true }],
    manageWindow: async () => { closes++; return { ok: true }; },
    getActiveWindow: async () => null
  };
  vm.runInContext("nativeBridge = testBridge", context);
  const callExpr = (id) => `handleLiveToolCall(1, { functionCalls: [{
    id: "${id}", name: "manage_window", args: { action: "close", target: "Belge.txt — Not Defteri", purpose: "belgeyi kapat" }
  }] })`;
  const first = vm.runInContext(callExpr("close-ok-1"), context);
  await new Promise(setImmediate);
  const requests = messages.filter(({ channel }) => channel === "approval:request");
  assert.equal(requests.length, 1);
  assert.equal(vm.runInContext(`approvalGate.respond(${JSON.stringify(requests[0].payload.requestId)}, true)`, context), true);
  await first;
  assert.equal(closes, 1);
  assert.equal(responses[0].functionResponses[0].response.output.executed, true);

  await vm.runInContext(callExpr("close-ok-2"), context);
  assert.equal(messages.filter(({ channel }) => channel === "approval:request").length, 1);
  assert.equal(closes, 2);
  assert.equal(responses.length, 2);
});

test("notch modes use the top screen edge and the full desktop work area", () => {
  const { context } = createHarness();
  const states = [];
  context.testWindow = {
    isDestroyed: () => false,
    setMinimumSize() {},
    setResizable: (value) => states.push({ resizable: value }),
    setAlwaysOnTop: (value) => states.push({ alwaysOnTop: value }),
    setSkipTaskbar: (value) => states.push({ skipTaskbar: value }),
    setBounds: (value) => states.push({ bounds: value })
  };
  vm.runInContext("mainWindow = testWindow", context);
  vm.runInContext('setWindowMode("compact")', context);
  assert.deepEqual({ ...states.at(-1).bounds }, { x: 900, y: 0, width: 120, height: 30 });
  assert.deepEqual(states.at(-2), { skipTaskbar: true });
  vm.runInContext('setWindowMode("notice")', context);
  assert.deepEqual({ ...states.at(-1).bounds }, { x: 780, y: 0, width: 360, height: 102 });
  vm.runInContext('setWindowMode("peek")', context);
  assert.deepEqual({ ...states.at(-1).bounds }, { x: 752, y: 0, width: 416, height: 196 });
  vm.runInContext('setWindowMode("approval")', context);
  assert.deepEqual({ ...states.at(-1).bounds }, { x: 742, y: 0, width: 436, height: 186 });
  vm.runInContext('setWindowMode("choice")', context);
  assert.deepEqual({ ...states.at(-1).bounds }, { x: 742, y: 0, width: 436, height: 282 });
  vm.runInContext('setWindowMode("expanded")', context);
  assert.deepEqual({ ...states.at(-1).bounds }, { x: 0, y: 0, width: 1920, height: 1040 });
  assert.deepEqual(states.at(-2), { skipTaskbar: false });
  assert.deepEqual(states.at(-3), { alwaysOnTop: false });
});

test("cursor-free UIA action reports unchanged screen and repeat guard stops repeated no-op clicks", async () => {
  const { context, responses } = createHarness({ setTimer: (fn) => { fn(); return 1; } });
  context.fakeBridge = {
    isAvailable: () => true,
    uiaAct: async () => ({ elementId: 7, patternUsed: "legacy_default_action", cursorFree: true }),
    listWindows: async () => [{ hwnd: 55, pid: 12, processName: "msedge", title: "Hukuk Fakültesi", isForeground: true }]
  };
  vm.runInContext("nativeBridge = fakeBridge; executionMode = 'background';", context);
  const callExpr = `handleLiveToolCall(1, { functionCalls: [{
    id: "u1", name: "uia_action", args: { elementId: 7, action: "invoke", target: "Son Duyuru", purpose: "duyuruyu aç" }
  }] })`;
  await vm.runInContext(callExpr, context);
  assert.equal(responses[0].functionResponses[0].response.output.screenChanged, false);
  assert.equal(responses[0].functionResponses[0].response.output.activeWindow.title, "Hukuk Fakültesi");
  assert.match(responses[0].functionResponses[0].response.output.verificationNote, /Ekran görüntüsü eylemden önceyle aynı/);

  await vm.runInContext(callExpr, context);
  await vm.runInContext(callExpr, context);
  assert.match(responses[2].functionResponses[0].response.error.message, /tekrarlandı/);
});

test("isTrustedPageUrl accepts hash fragments and Windows drive-letter casing while rejecting untrusted URLs", () => {
  const { context } = createHarness();
  const trusted = vm.runInContext("TRUSTED_PAGE", context);
  assert.equal(vm.runInContext(`isTrustedPageUrl(${JSON.stringify(trusted)})`, context), true);
  assert.equal(vm.runInContext(`isTrustedPageUrl(${JSON.stringify(trusted + "#")})`, context), true);
  if (process.platform === "win32") {
    const flipped = trusted.replace(/^file:\/\/\/([a-zA-Z]):/, (_m, d) => `file:///${d === d.toLowerCase() ? d.toUpperCase() : d.toLowerCase()}:`);
    assert.equal(vm.runInContext(`isTrustedPageUrl(${JSON.stringify(flipped)})`, context), true);
  }
  assert.equal(vm.runInContext(`isTrustedPageUrl("https://example.com")`, context), false);
  assert.equal(vm.runInContext(`isTrustedPageUrl("file:///C:/Windows/win.ini")`, context), false);
});

test("computer control toggle syncs the remote tool set through contextUpdate", () => {
  const { context } = createHarness();
  const sent = [];
  context.testConnection.sendContextUpdate = (params) => sent.push(params);
  vm.runInContext("liveSession.connection = testConnection; connectionState = 'error'; setComputerControlState(false);", context);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { tools: { tools: [] } });
  vm.runInContext("setComputerControlState(true);", context);
  assert.equal(sent.length, 2);
  assert.ok(sent[1].tools.tools[0].functionDeclarations.every((item) => item.behavior === "NON_BLOCKING"));
});

test("atomic batch validation rejects malformed batch before executing earlier calls", async () => {
  const { context, responses, clicks } = createHarness();
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "c1", name: "click_at", args: { x: 100, y: 200, button: "left", target: "arama", purpose: "ara" } },
    { id: "c2", name: "unknown_tool", args: {} }
  ] })`, context);
  assert.equal(clicks.length, 0);
  assert.equal(responses.length, 1);
  assert.equal(responses[0].functionResponses.length, 2);
  assert.ok(responses[0].functionResponses[0].response.error.message);
  assert.ok(responses[0].functionResponses[1].response.error.message);
});

test("multi-monitor sources and captures use native monitor bounds", async () => {
  const { context } = createHarness();
  const captureOpts = [];
  context.fakeBridge = {
    isAvailable: () => true,
    getMonitors: async () => ({
      virtual: { x: 0, y: 0, width: 3200, height: 1080 },
      monitors: [
        { index: 0, primary: true, x: 0, y: 0, width: 1920, height: 1080 },
        { index: 1, primary: false, x: 1920, y: 0, width: 1280, height: 1024 }
      ]
    }),
    capture: async (opts) => {
      captureOpts.push(opts);
      const region = opts.mode === "region";
      return {
        jpegBase64: "AAAA",
        captureMs: 4,
        srcWidth: region ? 1280 : 1920,
        srcHeight: region ? 1024 : 1080,
        srcX: region ? 1920 : 0,
        srcY: 0,
        pixelHash: "ph",
        fingerprint: "fp"
      };
    }
  };
  vm.runInContext("nativeBridge = fakeBridge; selectedMonitorId = 'monitor:1';", context);
  const sources = await vm.runInContext("listScreenSources()", context);
  assert.deepEqual(JSON.parse(JSON.stringify(sources.map((source) => source.id))), ["monitor:0", "monitor:1"]);
  assert.match(sources[1].name, /Ekran 2/);
  const frame = await vm.runInContext("capturePrimaryScreen({ skipHash: 'previous' })", context);
  assert.equal(captureOpts[0].mode, "region");
  assert.equal(captureOpts[0].x, 1920);
  assert.equal(captureOpts[0].w, 1280);
  assert.equal(frame.originX, 1920);
  const size = await vm.runInContext("getTargetScreenSize()", context);
  assert.deepEqual(JSON.parse(JSON.stringify(size)), { width: 1280, height: 1024, x: 1920, y: 0 });
});

test("focus ring overlay receives DIP-adjusted click and UIA target highlights", () => {
  const { context } = createHarness();
  const overlayMessages = [];
  vm.runInContext(`
    screen.getAllDisplays = () => [{ bounds: { x: 0, y: 0, width: 3000, height: 2000 } }];
    screen.screenToDipPoint = (point) => point;
    overlayWindow = {
      isDestroyed: () => false,
      webContents: { send: (channel, payload) => globalThis.__overlayMessages.push({ channel, payload }) }
    };
  `, context);
  context.__overlayMessages = overlayMessages;
  vm.runInContext("showFocusRing({ x: 200, y: 100, width: 80, height: 60, label: 'Tıklama', durationMs: 500 })", context);
  assert.deepEqual(JSON.parse(JSON.stringify(overlayMessages[0])), {
    channel: "overlay:focus",
    payload: { x: 200, y: 100, width: 80, height: 60, label: "Tıklama", durationMs: 500 }
  });
  vm.runInContext("lastComputerFrame = { originX: 100, originY: 20 }; showActionFocus({ type: 'uia_find_and_act' }, null, { cx: 500, cy: 500 }, { width: 1920, height: 1080 })", context);
  const uiaPayload = overlayMessages[1].payload;
  assert.equal(uiaPayload.label, "UIA hedefi");
  assert.equal(uiaPayload.x, 100 + Math.round(0.5 * 1919) - 34);
  assert.equal(uiaPayload.y, 20 + Math.round(0.5 * 1079) - 34);
});

test("fake Live connection runs audio, tool call, metrics, and reconnect end to end", async () => {
  const timers = [];
  const { context, responses, messages } = createHarness({
    setTimer: (fn, delay) => {
      timers.push({ fn, delay });
      return timers.length;
    }
  });
  const sent = [];
  const configs = [];
  let callbacks;
  let connectCount = 0;
  const connection = {
    sendRealtimeInput: async (payload) => { sent.push(payload); },
    sendToolResponse: (response) => { responses.push(response); },
    sendContextUpdate: () => {},
    close: async () => {}
  };
  context.fakeLive = {
    live: {
      connect: async (options) => {
        connectCount++;
        configs.push(options.config);
        callbacks = options.callbacks;
        return connection;
      }
    }
  };
  context.fakeBridge = {
    isAvailable: () => true,
    systemControl: async () => ({ volume: 40, muted: false }),
    getActiveWindow: async () => null
  };
  vm.runInContext(`
    liveClient = fakeLive;
    nativeBridge = fakeBridge;
    shouldReconnect = true;
    sessionHasConnected = false;
    computerControlManuallyDisabled = true;
    connectionState = 'idle';
    sessionStateMachine.reset();
  `, context);
  await vm.runInContext("openLiveConnection()", context);
  assert.equal(connectCount, 1);
  assert.equal(vm.runInContext("connectionState", context), "connected");
  assert.equal(configs[0].tools[0].functionDeclarations.every((item) => item.behavior === "NON_BLOCKING"), true);

  callbacks.onmessage({ serverContent: { inputTranscription: { text: "ses seviyesi kaç" } } });
  callbacks.onmessage({ data: "AAAA" });
  assert.ok(messages.some(({ channel }) => channel === "audio:output"));
  assert.ok(messages.some(({ channel, payload }) => channel === "metrics:update" && payload.ttfaMs >= 0 && payload.audioOutputChunks === 1));

  callbacks.onmessage({
    toolCall: {
      functionCalls: [{
        id: "smoke-tool",
        name: "system_control",
        args: { action: "volume_get", purpose: "ses seviyesini öğren" }
      }]
    }
  });
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  const toolResponse = responses.find((item) => item.functionResponses?.some((entry) => entry.id === "smoke-tool"));
  assert.ok(toolResponse);
  const entry = toolResponse.functionResponses[0];
  assert.equal(entry.scheduling, "WHEN_IDLE");
  assert.equal(entry.response.output.executed, true);
  assert.equal(entry.response.output.result.volume, 40);

  callbacks.onerror({ message: "ağ koptu" });
  assert.equal(vm.runInContext("connectionState", context), "reconnecting");
  const reconnectTimer = timers.find((timer) => timer.delay === 1000);
  assert.ok(reconnectTimer);
  reconnectTimer.fn();
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.equal(connectCount, 2);
  assert.equal(vm.runInContext("connectionState", context), "connected");
});

const { semanticActionKey, createApprovalGate } = require("../src/core/execution-guard.cjs");

test("semantic action keys treat equivalent target and path wording as the same action", () => {
  const a = { type: "manage_window", action: "close", target: "Belge.txt — Not Defteri" };
  const b = { type: "manage_window", action: "close", target: "Belge.txt - Not Defteri" };
  assert.equal(semanticActionKey(a), semanticActionKey(b));
  const c = { type: "file_action", action: "trash", path: "C:\\Users\\salih\\a.txt" };
  const d = { type: "file_action", action: "trash", path: "c:/Users/salih/a.txt" };
  assert.equal(semanticActionKey(c), semanticActionKey(d));
  const e = { type: "uia_find_and_act", query: "Örnek", action: "invoke" };
  const f = { type: "uia_find_and_act", query: "ornek", action: "invoke" };
  assert.equal(semanticActionKey(e), semanticActionKey(f));
  assert.notEqual(semanticActionKey(a), semanticActionKey({ type: "manage_window", action: "close", target: "Notepad" }));
  assert.notEqual(semanticActionKey(c), semanticActionKey({ type: "file_action", action: "trash", path: "C:\\Users\\salih\\b.txt" }));
});

test("approval gate joins pending for semantically equal actions", async () => {
  const requests = [];
  const gate = createApprovalGate({ onRequest: (payload) => requests.push(payload) });
  const actionA = { type: "manage_window", action: "close", target: "Belge.txt — Not Defteri" };
  const actionB = { type: "manage_window", action: "close", target: "Belge.txt - Not Defteri" };
  const p1 = gate.request({ action: actionA });
  const p2 = gate.request({ action: actionB });
  assert.equal(p1, p2);
  assert.equal(requests.length, 1);
  gate.respond(requests[0].requestId, true);
  assert.equal(await p1, true);
  assert.equal(await p2, true);
});

test("a denied approval is not re-prompted when the model replays the same action with different wording", async () => {
  const { context, responses, messages } = createHarness();
  vm.runInContext("mainWindow = undefined", context);
  const callExpr = (id, target) => `handleLiveToolCall(1, { functionCalls: [{
    id: "${id}", name: "manage_window", args: { action: "close", target: ${JSON.stringify(target)}, purpose: "belgeyi kapat" }
  }] })`;
  const first = vm.runInContext(callExpr("close-1", "Belge.txt — Not Defteri"), context);
  await new Promise(setImmediate);
  const requests = messages.filter(({ channel }) => channel === "approval:request");
  assert.equal(requests.length, 1);
  assert.equal(vm.runInContext(`approvalGate.respond(${JSON.stringify(requests[0].payload.requestId)}, false)`, context), true);
  await first;
  assert.match(responses[0].functionResponses[0].response.error.message, /onaylamadı.*iptal etti/i);
  await vm.runInContext(callExpr("close-2", "Belge.txt - Not Defteri"), context);
  await new Promise(setImmediate);
  assert.equal(messages.filter(({ channel }) => channel === "approval:request").length, 1);
  assert.equal(responses.length, 2);
  assert.match(responses[1].functionResponses[0].response.error.message, /az önce reddetti/);
});

test("an approved action replays without another approval prompt even with different wording", async () => {
  const { context, messages } = createHarness();
  vm.runInContext("mainWindow = undefined", context);
  let closes = 0;
  context.testBridge = {
    isAvailable: () => true,
    listWindows: async () => [
      { hwnd: 55, pid: 12, processName: "notepad", title: "Belge.txt — Not Defteri", isForeground: true },
      { hwnd: 56, pid: 13, processName: "notepad", title: "Belge.txt - Not Defteri", isForeground: true }
    ],
    manageWindow: async () => { closes++; return { ok: true }; },
    getActiveWindow: async () => null
  };
  vm.runInContext("nativeBridge = testBridge", context);
  const callExpr = (id, target) => `handleLiveToolCall(1, { functionCalls: [{
    id: "${id}", name: "manage_window", args: { action: "close", target: ${JSON.stringify(target)}, purpose: "belgeyi kapat" }
  }] })`;
  const first = vm.runInContext(callExpr("close-1", "Belge.txt — Not Defteri"), context);
  await new Promise(setImmediate);
  const requests = messages.filter(({ channel }) => channel === "approval:request");
  assert.equal(requests.length, 1);
  assert.equal(vm.runInContext(`approvalGate.respond(${JSON.stringify(requests[0].payload.requestId)}, true)`, context), true);
  await first;
  assert.equal(closes, 1);
  await vm.runInContext(callExpr("close-2", "Belge.txt - Not Defteri"), context);
  await new Promise(setImmediate);
  assert.equal(messages.filter(({ channel }) => channel === "approval:request").length, 1);
  assert.equal(closes, 2);
});

const { matchWindow } = require("../src/core/system-tools.cjs");

test("matchWindow resolves foreground phrases and ASR-misspelled app names", () => {
  const windows = [
    { hwnd: 10, pid: 1, processName: "Antigravity", title: "pusula — Antigravity", isForeground: false },
    { hwnd: 20, pid: 2, processName: "soffice.bin", title: "Adsız 1 - OpenOffice Writer", isForeground: true }
  ];
  assert.equal(matchWindow(windows, { target: "şu anda açık olan uygulama" }).hwnd, 20);
  assert.equal(matchWindow(windows, { target: "aktif pencere" }).hwnd, 20);
  assert.equal(matchWindow(windows, { target: "UnderGravity'yi" }).hwnd, 10);
  assert.equal(matchWindow(windows, { target: "OpenOffice" }).hwnd, 20);
});

test("multi-step batch uses SILENT scheduling for intermediate calls and returns click point", async () => {
  const { context, responses } = createHarness();
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "b1", name: "click_at", args: { x: 200, y: 300, button: "left", target: "mesaj kutusu", purpose: "kutuya odaklan" } },
    { id: "b2", name: "click_at", args: { x: 250, y: 350, button: "left", target: "sohbet", purpose: "sohbeti aç" } }
  ] })`, context);
  assert.equal(responses.length, 2);
  assert.equal(responses[0].functionResponses[0].scheduling, "SILENT");
  assert.deepEqual(JSON.parse(JSON.stringify(responses[0].functionResponses[0].response.output.point)), { x: 200, y: 300 });
  assert.equal(responses[1].functionResponses[0].scheduling, "WHEN_IDLE");
});

test("replayed close after window already closed returns SILENT alreadyClosed; unclosed modal reports closed:false", async () => {
  const { context, responses, messages } = createHarness();
  vm.runInContext("mainWindow = undefined", context);
  let openWindows = [{ hwnd: 77, pid: 9, processName: "explorer", title: "pusula", isForeground: true }];
  context.testBridge = {
    isAvailable: () => true,
    listWindows: async () => openWindows,
    manageWindow: async () => { openWindows = []; return { done: true, closed: true, stillOpen: false, modalPopup: false }; },
    getActiveWindow: async () => null
  };
  vm.runInContext("nativeBridge = testBridge", context);
  const first = vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "c1", name: "manage_window", args: { action: "close", target: "pusula", purpose: "klasörü kapat" }
  }] })`, context);
  await new Promise(setImmediate);
  const req = messages.find(({ channel }) => channel === "approval:request");
  vm.runInContext(`approvalGate.respond(${JSON.stringify(req.payload.requestId)}, true)`, context);
  await first;
  assert.equal(responses[0].functionResponses[0].response.output.result.closed, true);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "c2", name: "manage_window", args: { action: "close", target: "pusula", purpose: "klasörü kapat" }
  }] })`, context);
  assert.equal(responses[1].functionResponses[0].scheduling, "SILENT");
  assert.equal(responses[1].functionResponses[0].response.output.alreadyClosed, true);

  openWindows = [{ hwnd: 88, pid: 10, processName: "soffice", title: "OpenOffice", isForeground: true }];
  context.testBridge.manageWindow = async () => ({ done: true, closed: false, stillOpen: true, modalPopup: true });
  const third = vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "c3", name: "manage_window", args: { action: "close", target: "OpenOffice", purpose: "uygulamayı kapat" }
  }] })`, context);
  await new Promise(setImmediate);
  const req2 = messages.filter(({ channel }) => channel === "approval:request").at(-1);
  vm.runInContext(`approvalGate.respond(${JSON.stringify(req2.payload.requestId)}, true)`, context);
  await third;
  assert.equal(responses[2].functionResponses[0].response.output.result.closed, false);
  assert.equal(responses[2].functionResponses[0].response.output.result.modalPopup, true);
});

test("taskbar UIA routing, pane-aware scroll_window, and auto UIA-to-click fallback work in auto mode", async () => {
  const { context, responses } = createHarness();
  const seen = { uiaTree: [], scroll: [], input: [] };
  context.testBridge = {
    isAvailable: () => true,
    getUiaTree: async (args) => { seen.uiaTree.push(args); return { hwnd: args.hwnd, elements: [] }; },
    scrollWindow: async (args) => { seen.scroll.push(args); return { scrolled: true }; },
    uiaFindAct: async () => { throw new Error("Oge bulundu (cx:500, cy:500) ancak UIA imlecsiz deseni desteklemiyor; Drive modunda click_at(500,500) deneyebilirsin."); },
    sendInput: async (args) => { seen.input.push(args); return { done: true }; },
    getActiveWindow: async () => null
  };
  vm.runInContext("nativeBridge = testBridge; executionMode = 'auto';", context);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "tb", name: "inspect_window", args: { target: "alt panel" }
  }] })`, context);
  assert.equal(seen.uiaTree[0].hwnd, -1);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "sw", name: "scroll_window", args: { direction: "down", steps: 4, x: 200, y: 500, purpose: "sohbet listesini kaydır" }
  }] })`, context);
  assert.equal(seen.scroll[0].x, Math.round(0.2 * 1919));
  assert.equal(seen.scroll[0].y, Math.round(0.5 * 1079));

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "fb", name: "uia_find_and_act", args: { query: "Ayna Y", action: "invoke", purpose: "sohbeti aç" }
  }] })`, context);
  assert.equal(seen.input.length, 1);
  assert.equal(seen.input[0].action, "click");
  assert.equal(responses[2].functionResponses[0].response.output.result.patternUsed, "click_fallback");
});

test("handleLiveMessage strips leaked tool output chunks and suppresses duplicate assistant turns", () => {
  const { context, messages } = createHarness();
  vm.runInContext(`
    handleLiveMessage(1, { serverContent: { outputTranscription: { text: "Gemini penceresini kapattım. -window{Eylem sonrası ekran:" } } });
    handleLiveMessage(1, { serverContent: { outputTranscription: { text: ",output:{executed:true}}", finished: true } } });
    handleLiveMessage(1, { serverContent: { turnComplete: true } });
    handleLiveMessage(1, { serverContent: { outputTranscription: { text: "Gemini penceresini kapattım.", finished: true } } });
    handleLiveMessage(1, { serverContent: { turnComplete: true } });
  `, context);
  const assistantTexts = messages
    .filter(({ channel, payload }) => channel === "transcript:assistant" && payload.text)
    .map(({ payload }) => payload.text);
  assert.deepEqual(assistantTexts, ["Gemini penceresini kapattım."]);
});

test("click_at snaps to nearby UIA element center and marks clicked point in verification capture", async () => {
  const { context, responses } = createHarness();
  const seen = { input: [], locate: [], capture: [] };
  context.testBridge = {
    isAvailable: () => true,
    getMonitors: async () => ({ monitors: [{ index: 0, primary: true, x: 0, y: 0, width: 2880, height: 1800 }] }),
    uiaLocate: async (args) => {
      seen.locate.push(args);
      return { found: true, name: "Start typing a prompt", role: "textbox", cx: 500, cy: 630, px: 1440, py: 1134, score: 110 };
    },
    sendInput: async (args) => { seen.input.push(args); return { done: true, cursorRestored: true }; },
    capture: async (args) => {
      seen.capture.push(args);
      return { unchanged: false, srcWidth: 2880, srcHeight: 1800, pixelHash: "after", jpegBase64: "ZGF0YQ==" };
    }
  };
  vm.runInContext(`
    nativeBridge = testBridge;
    executionMode = "auto";
    lastComputerFrame = {
      sessionId: 1,
      at: Date.now(),
      screenSize: { width: 2880, height: 1800 },
      originX: 0,
      originY: 0,
      pixelHash: "before",
      fingerprint: "before",
      jpegBase64: "YmVmb3Jl"
    };
  `, context);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "snap1",
    name: "click_at",
    args: { x: 495, y: 560, button: "left", target: "Start typing a prompt", purpose: "prompt kutusuna odaklan" }
  }] })`, context);

  assert.equal(seen.locate.length, 1);
  assert.equal(seen.input[0].x, 1440);
  assert.equal(seen.input[0].y, 1134);
  assert.equal(seen.capture[0].grid, 1);
  assert.equal(seen.capture[0].markX, 500);
  assert.equal(seen.capture[0].markY, 630);
  assert.equal(responses[0].functionResponses[0].response.output.point.x, 500);
  assert.equal(responses[0].functionResponses[0].response.output.point.y, 630);
  assert.equal(responses[0].functionResponses[0].response.output.snappedTo, "Start typing a prompt");
});

test("duplicate single-tab close in the same turn closes only one tab", async () => {
  const { context, responses } = createHarness();
  let closeCalls = 0;
  context.testBridge = {
    isAvailable: () => true,
    browserTabs: async (args) => {
      if (args.action === "close") closeCalls++;
      return { action: args.action, done: true, method: "ctrl_w", cursorFree: true };
    }
  };
  vm.runInContext("nativeBridge = testBridge; executionMode = 'auto';", context);
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "t1", name: "browser_tabs", args: { action: "close", purpose: "aktif sekmeyi kapat" } },
    { id: "t2", name: "browser_tabs", args: { action: "close", purpose: "sekmeyi kapat" } }
  ] })`, context);
  assert.equal(closeCalls, 1);
  assert.equal(responses[1].functionResponses[0].response.output.skippedDuplicate, true);

  vm.runInContext("handleLiveMessage(1, { serverContent: { turnComplete: true } })", context);
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "t3", name: "browser_tabs", args: { action: "close", purpose: "bu sayfayı da kapat" } }
  ] })`, context);
  assert.equal(closeCalls, 2);
});

test("handleLiveMessage allows identical short assistant reply after a new user turn and forwards typing options", async () => {
  const { context, messages } = createHarness();
  const seenInputs = [];
  context.testBridge = {
    isAvailable: () => true,
    getMonitors: async () => ({ monitors: [{ index: 0, primary: true, x: 0, y: 0, width: 1920, height: 1080 }] }),
    sendInput: async (args) => { seenInputs.push(args); return { done: true, characters: 5 }; },
    capture: async () => ({ unchanged: false, srcWidth: 1920, srcHeight: 1080, pixelHash: "after", jpegBase64: "ZGF0YQ==" })
  };
  vm.runInContext(`
    nativeBridge = testBridge;
    executionMode = "auto";
    lastComputerFrame = { sessionId: 1, at: Date.now(), screenSize: { width: 1920, height: 1080 }, originX: 0, originY: 0, pixelHash: "before", fingerprint: "before", jpegBase64: "YmVmb3Jl" };
    handleLiveMessage(1, { serverContent: { outputTranscription: { text: "Kapattım.", finished: true } } });
    handleLiveMessage(1, { serverContent: { turnComplete: true } });
    handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Bu sayfayı da kapat.", finished: true } } });
    handleLiveMessage(1, { serverContent: { outputTranscription: { text: "Kapattım.", finished: true } } });
    handleLiveMessage(1, { serverContent: { turnComplete: true } });
  `, context);
  const replies = messages.filter(({ channel, payload }) => channel === "transcript:assistant" && payload.text).map(({ payload }) => payload.text);
  assert.deepEqual(replies, ["Kapattım.", "Kapattım."]);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "ty1", name: "type_text", args: { text: "süre ", clearFirst: true, paceMs: 25, target: "hız testi", purpose: "kelimeyi yaz" } },
    { id: "pk1", name: "press_key", args: { key: "BACKSPACE", repeat: 3, target: "kutu", purpose: "üç harf sil" } }
  ] })`, context);
  assert.equal(seenInputs[0].clearFirst, 1);
  assert.equal(seenInputs[0].paceMs, 25);
  assert.equal(seenInputs[1].repeat, 3);
});

test("voice stop command immediately aborts native input, blocks late tool calls, and resumes on new command", async () => {
  const { context, responses } = createHarness();
  let aborted = 0;
  let typed = 0;
  context.testBridge = {
    isAvailable: () => true,
    abortInput: async () => { aborted++; return { aborted: true }; },
    getMonitors: async () => ({ monitors: [{ index: 0, primary: true, x: 0, y: 0, width: 1920, height: 1080 }] }),
    sendInput: async () => { typed++; return { characters: 4, submitted: false, aborted: false }; },
    capture: async () => ({ unchanged: false, srcWidth: 1920, srcHeight: 1080, pixelHash: "after", jpegBase64: "ZGF0YQ==" })
  };
  vm.runInContext(`
    nativeBridge = testBridge;
    executionMode = "auto";
    lastComputerFrame = { sessionId: 1, at: Date.now(), screenSize: { width: 1920, height: 1080 }, originX: 0, originY: 0, pixelHash: "before", fingerprint: "before", jpegBase64: "YmVmb3Jl" };
    handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Dur, dur, dur!" } } });
    handleLiveMessage(1, { serverContent: { inputTranscription: { text: "abi" } } });
  `, context);
  assert.equal(aborted, 1);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "late1", name: "type_text", args: { text: "yanlış ", target: "kutu", purpose: "yaz" } }
  ] })`, context);
  assert.equal(typed, 0);
  assert.match(responses[0].functionResponses[0].response.error.message, /dur/i);

  vm.runInContext(`handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Tamam şimdi başla." } } })`, context);
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "ok1", name: "type_text", args: { text: "doğru ", target: "kutu", purpose: "yaz" } }
  ] })`, context);
  assert.equal(typed, 1);
});

test("click_at skips UIA snap on icon targets and supports atCursor exact physical clicks", async () => {
  const { context } = createHarness();
  const seen = { input: [], locate: [], cursorCalls: 0 };
  context.testBridge = {
    isAvailable: () => true,
    getMonitors: async () => ({ monitors: [{ index: 0, primary: true, x: 0, y: 0, width: 2880, height: 1800 }] }),
    getCursor: async () => {
      seen.cursorCalls++;
      return { x: 144, y: 540 };
    },
    uiaLocate: async (args) => {
      seen.locate.push(args);
      return { found: true, name: "PDF merkezi", role: "text", cx: 320, cy: 400, px: 921, py: 720, score: 100 };
    },
    sendInput: async (args) => { seen.input.push(args); return { done: true, cursorRestored: true }; },
    capture: async () => ({ unchanged: false, srcWidth: 2880, srcHeight: 1800, pixelHash: "after", jpegBase64: "ZGF0YQ==" })
  };
  vm.runInContext(`
    nativeBridge = testBridge;
    executionMode = "auto";
    lastComputerFrame = {
      sessionId: 1,
      at: Date.now(),
      screenSize: { width: 2880, height: 1800 },
      originX: 0,
      originY: 0,
      pixelHash: "before",
      fingerprint: "before",
      jpegBase64: "YmVmb3Jl"
    };
  `, context);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "icon1",
    name: "click_at",
    args: { x: 320, y: 340, button: "left", target: "PDF merkezi yuvarlak simgesi", purpose: "klasörü aç" }
  }] })`, context);
  assert.equal(seen.locate.length, 0);
  assert.equal(seen.input[0].y, Math.round((340 / 1000) * 1799));
  assert.equal(seen.input[0].restoreCursor, true);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "cur1",
    name: "click_at",
    args: { x: 50, y: 300, button: "left", atCursor: true, target: "Durum", purpose: "imleçle seçtiğim yere tıkla" }
  }] })`, context);
  assert.equal(seen.cursorCalls, 1);
  assert.equal(seen.locate.length, 0);
  assert.equal(seen.input[1].x, 144);
  assert.equal(seen.input[1].y, 540);
  assert.equal(seen.input[1].restoreCursor, false);
});

test("rawPixelHash prevents false screenChanged on marked no-op clicks, reuses open windows, scopes active-window approval by hwnd, and mutes leaked tool audio", async () => {
  const { context, responses, messages } = createHarness({ setTimer: (fn) => { fn(); return 1; } });
  const focused = [];
  const openWindows = [
    { hwnd: 101, pid: 11, processName: "WhatsApp", title: "WhatsApp", isForeground: false },
    { hwnd: 202, pid: 22, processName: "Photos", title: "4.jpeg - Fotoğraflar", isForeground: false },
    { hwnd: 303, pid: 33, processName: "Photos", title: "3.jpeg - Fotoğraflar", isForeground: true }
  ];
  context.testBridge = {
    isAvailable: () => true,
    getMonitors: async () => ({ monitors: [{ index: 0, primary: true, x: 0, y: 0, width: 1920, height: 1080 }] }),
    listWindows: async () => openWindows,
    manageWindow: async (hwnd, action) => {
      focused.push({ hwnd, action });
      return { done: true, closed: action === "close" };
    },
    getActiveWindow: async () => ({ hwnd: 303, processName: "Photos", title: "3.jpeg - Fotoğraflar" }),
    sendInput: async () => ({ done: true, cursorRestored: true }),
    capture: async (opts) => ({
      unchanged: false,
      srcWidth: 1920,
      srcHeight: 1080,
      pixelHash: opts?.markX ? "px-moved" : "px-same",
      rawPixelHash: "raw-unchanged",
      fingerprint: opts?.markX ? "fp-with-crosshair" : "fp-before",
      cursorX: 250,
      cursorY: 400,
      activeWindow: { hwnd: 303, processName: "Photos", title: "3.jpeg - Fotoğraflar" },
      jpegBase64: "ZGF0YQ=="
    })
  };
  vm.runInContext(`
    nativeBridge = testBridge;
    executionMode = "auto";
    lastComputerFrame = {
      sessionId: 1,
      at: Date.now(),
      screenSize: { width: 1920, height: 1080 },
      originX: 0,
      originY: 0,
      pixelHash: "px-same",
      rawPixelHash: "raw-unchanged",
      fingerprint: "fp-before",
      jpegBase64: "YmVmb3Jl"
    };
  `, context);

  // 1) Crosshair mark + cursor drift with identical rawPixelHash must report screenChanged: false
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "noop1",
    name: "click_at",
    args: { x: 180, y: 190, button: "left", target: "simge", purpose: "gezinti bölmesini kapat" }
  }] })`, context);
  const noopOut = responses[0].functionResponses[0].response.output;
  assert.equal(noopOut.screenChanged, false);
  assert.equal(noopOut.activeWindow.title, "3.jpeg - Fotoğraflar");
  assert.deepEqual(JSON.parse(JSON.stringify(noopOut.cursor)), { x: 250, y: 400 });

  // 2) open_application and file_action(open) reuse already open windows instead of relaunching
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "reuse-app",
    name: "open_application",
    args: { name: "WhatsApp", purpose: "WhatsApp'a geri dön" }
  }] })`, context);
  assert.equal(responses[1].functionResponses[0].response.output.result.reusedExistingWindow, true);
  assert.equal(focused[0].hwnd, 101);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "reuse-file",
    name: "file_action",
    args: { action: "open", path: "Masaüstü/4.jpeg", purpose: "4.jpeg görselini aç" }
  }] })`, context);
  assert.equal(responses[2].functionResponses[0].response.output.result.reusedExistingWindow, true);
  assert.equal(focused[1].hwnd, 202);

  // 3) Foreground target approval key uses hwnd only so closing another active window still asks
  const keysA = vm.runInContext(`approvalKeysFor({ type: "manage_window", action: "close", target: "aktif pencere" }, 303)`, context);
  const keysB = vm.runInContext(`approvalKeysFor({ type: "manage_window", action: "close", target: "aktif pencere" }, 202)`, context);
  assert.deepEqual(JSON.parse(JSON.stringify(keysA)), ["win:close:hwnd:303"]);
  assert.deepEqual(JSON.parse(JSON.stringify(keysB)), ["win:close:hwnd:202"]);

  // 4) Python-style leaked tool call mutes remaining audio chunks in that turn
  vm.runInContext(`
    handleLiveMessage(1, { serverContent: { outputTranscription: { text: "drag_mouse(purpose='seç', x1=100, y1=100, x2=200, y2=200)" } } });
    handleLiveMessage(1, { data: "AUDIO_SHOULD_BE_MUTED" });
    handleLiveMessage(1, { serverContent: { turnComplete: true } });
    handleLiveMessage(1, { data: "AUDIO_AFTER_RESET" });
  `, context);
  const audioPayloads = messages.filter(({ channel }) => channel === "audio:output").map(({ payload }) => payload.data);
  assert.deepEqual(audioPayloads, ["AUDIO_AFTER_RESET"]);
});

test("forAppLaunch rejects IDE/browser titles, file_action resolves KTB->Ketebe, and continuous_scroll + annotate_screen + inspect_region grid work", async () => {
  const os = require("node:os");
  const fsSync = require("node:fs");
  const path = require("node:path");
  const { matchWindow } = require("../src/core/system-tools.cjs");
  const { executeFileAction } = require("../src/core/file-tools.cjs");

  // 1) Antigravity titled with 'WhatsApp' must NOT be matched when launching WhatsApp
  const mixedWins = [
    { hwnd: 901, processName: "Antigravity", title: "WhatsApp incelemesi - Antigravity", isForeground: true },
    { hwnd: 902, processName: "chrome", title: "WhatsApp Web - Google Chrome", isForeground: false }
  ];
  assert.throws(() => matchWindow(mixedWins, { target: "WhatsApp", forAppLaunch: true }));
  const withRealApp = [...mixedWins, { hwnd: 903, processName: "WhatsApp.Root", title: "WhatsApp", isForeground: false }];
  assert.equal(matchWindow(withRealApp, { target: "WhatsApp", forAppLaunch: true }).hwnd, 903);

  // 2) Consonant skeleton 'KTB' matches 'Ketebe' inside baseDirs
  const tmpDir = fsSync.mkdtempSync(path.join(os.tmpdir(), "pusula-ktb-"));
  const ketebeDir = path.join(tmpDir, "Ketebe");
  fsSync.mkdirSync(ketebeDir);
  try {
    let openedPath = "";
    const res = await executeFileAction(
      { action: "open", path: "KTB" },
      { openPath: async (p) => { openedPath = p; return ""; }, baseDirs: [tmpDir] }
    );
    assert.equal(res.opened, true);
    assert.equal(res.isDirectory, true);
    assert.equal(path.basename(openedPath), "Ketebe");
  } finally {
    fsSync.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3) annotate_screen, continuous_scroll (voice stop), and inspect_region global grid in main.cjs
  const { context, responses, messages } = createHarness();
  const overlayEvents = [];
  let scrollTicks = 0;
  let lastCaptureOpts;
  context.testOverlay = {
    isDestroyed: () => false,
    webContents: { send: (channel, payload) => overlayEvents.push({ channel, payload }) }
  };
  context.testBridge = {
    isAvailable: () => true,
    scrollWindow: async () => { scrollTicks++; return { scrolled: true }; },
    capture: async (opts) => {
      lastCaptureOpts = opts;
      return {
        unchanged: false,
        width: 800,
        height: 450,
        srcWidth: 1920,
        srcHeight: 1080,
        pixelHash: "h1",
        fingerprint: "f1",
        jpegBase64: "ZGF0YQ=="
      };
    }
  };
  vm.runInContext(`
    nativeBridge = testBridge;
    overlayWindow = testOverlay;
    executionMode = "auto";
    lastComputerFrame = {
      sessionId: 1,
      at: Date.now(),
      screenSize: { width: 1920, height: 1080 },
      originX: 0,
      originY: 0,
      pixelHash: "h0",
      fingerprint: "f0",
      jpegBase64: "YmVmb3Jl"
    };
  `, context);

  // Persistent screen annotation add -> list -> clear
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "anno-1",
    name: "annotate_screen",
    args: { action: "add", kind: "box", x: 300, y: 400, x2: 450, y2: 460, text: "N harfi", color: "gold", purpose: "çerçeve içine al" }
  }] })`, context);
  assert.equal(responses[0].functionResponses[0].response.output.result.added, true);
  assert.equal(overlayEvents.some((e) => e.channel === "overlay:annotations" && e.payload.length === 1), true);
  assert.equal(messages.some((m) => m.channel === "annotations:count" && m.payload.count === 1), true);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "anno-clear",
    name: "annotate_screen",
    args: { action: "clear", purpose: "işaretleri sil" }
  }] })`, context);
  assert.equal(responses[1].functionResponses[0].response.output.result.clearedCount, 1);

  // inspect_region passes global 0..1000 grid range
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "zoom-1",
    name: "inspect_region",
    args: { x: 750, y: 0, width: 250, height: 200 }
  }] })`, context);
  assert.equal(lastCaptureOpts.grid, 1);
  assert.equal(lastCaptureOpts.gridX1, 750);
  assert.equal(lastCaptureOpts.gridX2, 1000);

  // continuous_scroll starts ticking and stops immediately when user says 'Dur.'
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "cscroll-1",
    name: "continuous_scroll",
    args: { action: "start", direction: "down", speed: "slow", maxSeconds: 10, purpose: "dur deyinceye kadar in" }
  }] })`, context);
  assert.equal(responses[3].functionResponses[0].response.output.result.started, true);
  assert.ok(scrollTicks >= 1);
  vm.runInContext(`handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Dur." } } });`, context);
  assert.equal(vm.runInContext(`Boolean(continuousScrollState)`, context), false);
});

test("DPI screen size scaling, live feed action skip/defaults, throttled transcript nudge, multi-monitor UIA bounds, and regional preflight drift work", async () => {
  const { context, responses } = createHarness();
  const seen = { capture: [], uiaFind: [], uiaLocate: [], input: [], nudges: 0 };
  context.testBridge = {
    isAvailable: () => true,
    getMonitors: async () => ({
      monitors: [
        { index: 0, primary: true, x: 0, y: 0, width: 1920, height: 1080 },
        { index: 1, primary: false, x: 1920, y: 0, width: 1280, height: 1024 }
      ]
    }),
    capture: async (opts) => {
      seen.capture.push(opts);
      if (opts.mode === "region" && opts.w === 160 && opts.h === 160) {
        return {
          unchanged: false,
          srcX: opts.x,
          srcY: opts.y,
          srcWidth: 160,
          srcHeight: 160,
          rawPixelHash: context.testRegionDrifted ? "region-new" : "region-same",
          prevRawPixelHash: "region-same",
          pixelHash: context.testRegionDrifted ? "region-new" : "region-same",
          activeWindow: { hwnd: 500, processName: "WhatsApp", title: "WhatsApp" },
          jpegBase64: "UkVH"
        };
      }
      return {
        unchanged: false,
        srcX: 1920,
        srcY: 0,
        srcWidth: 1280,
        srcHeight: 1024,
        rawPixelHash: "full-after",
        pixelHash: "full-after",
        activeWindow: { hwnd: 500, processName: "WhatsApp", title: "WhatsApp" },
        jpegBase64: "RlVMTA=="
      };
    },
    uiaFindAct: async (opts) => {
      seen.uiaFind.push(opts);
      return { matched: true, name: opts.query, patternUsed: "invoke", cx: 500, cy: 500, cursorFree: true };
    },
    uiaLocate: async (opts) => {
      seen.uiaLocate.push(opts);
      return { found: false };
    },
    sendInput: async (opts) => {
      seen.input.push(opts);
      return { done: true, cursorRestored: true };
    },
    getActiveWindow: async () => ({ hwnd: 500, processName: "WhatsApp", title: "WhatsApp" })
  };

  // 1) DPI fallback scales logical bounds by scaleFactor
  const scaled = await vm.runInContext(`(async () => {
    nativeBridge = undefined;
    const origGetBridge = getNativeBridge;
    const origGetPrimary = screen.getPrimaryDisplay;
    getNativeBridge = () => undefined;
    screen.getPrimaryDisplay = () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1200 }, scaleFactor: 1.5 });
    try {
      return await getPrimaryScreenSize();
    } finally {
      getNativeBridge = origGetBridge;
      screen.getPrimaryDisplay = origGetPrimary;
    }
  })()`, context);
  assert.deepEqual(JSON.parse(JSON.stringify(scaled)), { width: 2880, height: 1800 });

  // 2) Live screen feed defaults (1280 / 72) and computerActionInFlight skip
  assert.equal(vm.runInContext("SCREEN_FEED_MAX_WIDTH", context), 1280);
  assert.equal(vm.runInContext("SCREEN_FEED_QUALITY", context), 72);
  const skippedCaptures = await vm.runInContext(`(async () => {
    let calls = 0;
    const origCap = capturePrimaryScreen;
    capturePrimaryScreen = async () => { calls++; return { jpegBase64: "AA==", fingerprint: "f", screenSize: { width: 1920, height: 1080 } }; };
    computerActionInFlight = true;
    try {
      startLiveScreenFeed(1);
      await new Promise((r) => setTimeout(r, 20));
      stopLiveScreenFeed();
      return calls;
    } finally {
      computerActionInFlight = false;
      capturePrimaryScreen = origCap;
    }
  })()`, context);
  assert.equal(skippedCaptures, 0);

  // 3) Throttled inputTranscription nudge: only speech start or finished with >=700ms gap
  context.countNudge = () => { seen.nudges++; };
  vm.runInContext(`
    liveScreenFeed = { nudge: countNudge, stop: () => {} };
    userSpeechActive = false;
    lastTranscriptNudgeAt = 0;
    handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Merhaba" } } });
    handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Merhaba dünya" } } });
    handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Merhaba dünya nasılsın" } } });
    handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Merhaba dünya nasılsın", finished: true } } });
  `, context);
  assert.equal(seen.nudges, 1);

  vm.runInContext(`
    lastTranscriptNudgeAt = Date.now() - 800;
    handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Tamam", finished: true } } });
  `, context);
  assert.equal(seen.nudges, 2);

  // 4) Multi-monitor UIA bounds + preferUia in auto mode + regional preflight drift
  vm.runInContext(`
    nativeBridge = testBridge;
    selectedMonitorId = "monitor:1";
    executionMode = "auto";
    testRegionDrifted = false;
    lastComputerFrame = {
      sessionId: 1,
      at: Date.now(),
      screenSize: { width: 1280, height: 1024 },
      originX: 1920,
      originY: 0,
      rawPixelHash: "full-before",
      pixelHash: "full-before",
      activeWindow: { hwnd: 500, processName: "WhatsApp", title: "WhatsApp" },
      jpegBase64: "QkVGT1JF"
    };
  `, context);

  // 4a) uia_find_and_act passes monitor bounds and preferUia: true
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "uia1", name: "uia_find_and_act", args: { query: "Ayarlar", action: "invoke", purpose: "ayarları aç" }
  }] })`, context);
  assert.equal(seen.uiaFind[0].originX, 1920);
  assert.equal(seen.uiaFind[0].screenW, 1280);
  assert.equal(seen.uiaFind[0].screenH, 1024);
  assert.equal(seen.uiaFind[0].preferUia, true);

  // 4b) Consequential click uses 160x160 regional preflight; unchanged region executes even if full screen differs
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "send-ok", name: "click_at", args: { x: 500, y: 500, button: "left", target: "Gönder", purpose: "mesajı gönder" }
  }] })`, context);
  assert.equal(seen.capture.some((c) => c.mode === "region" && c.w === 160 && c.h === 160), true);
  assert.equal(seen.uiaLocate[0].originX, 1920);
  assert.equal(seen.uiaLocate[0].screenW, 1280);
  assert.equal(seen.input.length, 1);
  assert.equal(responses[1].functionResponses[0].response.output.executed, true);

  // 4c) Regional drift rejects consequential click with fresh screen
  vm.runInContext(`testRegionDrifted = true;`, context);
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "send-drift", name: "click_at", args: { x: 500, y: 500, button: "left", target: "Gönder", purpose: "mesajı gönder" }
  }] })`, context);
  assert.equal(seen.input.length, 1);
  assert.match(responses[2].functionResponses[0].response.error.message, /Ekran değişti/);
});

test("unified approval matrix gates physical destructive clicks and file DELETE while avoiding send friction", async () => {
  const { context, responses, clicks, messages } = createHarness();
  vm.runInContext("mainWindow = undefined", context);

  // 1) Physical click on Satın Al requires approval
  const buyCall = vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "buy1", name: "click_at", args: { x: 500, y: 500, button: "left", target: "Satın Al", purpose: "siparişi öde" }
  }] })`, context);
  await new Promise(setImmediate);
  const buyReq = messages.find(({ channel }) => channel === "approval:request");
  assert.ok(buyReq, "physical purchase click must request local approval");
  vm.runInContext(`approvalGate.respond(${JSON.stringify(buyReq.payload.requestId)}, false)`, context);
  await buyCall;
  assert.equal(clicks.length, 0);
  assert.match(responses[0].functionResponses[0].response.error.message, /onaylamadı/i);

  // 2) Physical DELETE on a file requires approval
  const delCall = vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "del1", name: "press_key", args: { key: "DELETE", target: "rapor.pdf", purpose: "dosyayı sil" }
  }] })`, context);
  await new Promise(setImmediate);
  const delReq = messages.filter(({ channel }) => channel === "approval:request").at(-1);
  assert.ok(delReq && delReq.payload.requestId !== buyReq.payload.requestId, "file DELETE must request local approval");
  vm.runInContext(`approvalGate.respond(${JSON.stringify(delReq.payload.requestId)}, false)`, context);
  await delCall;

  // 3) UIA click on Gönder executes without approval popup
  context.testBridge = {
    isAvailable: () => true,
    uiaFindAct: async () => ({ matched: true, name: "Gönder", patternUsed: "invoke", cx: 800, cy: 800, cursorFree: true }),
    getActiveWindow: async () => null
  };
  vm.runInContext("nativeBridge = testBridge; executionMode = 'auto';", context);
  const approvalCountBefore = messages.filter(({ channel }) => channel === "approval:request").length;
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "uia-send", name: "uia_find_and_act", args: { query: "Gönder", action: "invoke", purpose: "mesajı gönder" }
  }] })`, context);
  assert.equal(messages.filter(({ channel }) => channel === "approval:request").length, approvalCountBefore);
  assert.equal(responses.at(-1).functionResponses[0].response.output.executed, true);
});

test("live structured context injects on activeWindow change (throttled) and remember_context save", async () => {
  const { context, responses } = createHarness();
  const clientContents = [];
  context.testConnection.sendClientContent = (payload) => clientContents.push(payload);
  context.testBridge = {
    isAvailable: () => true,
    listWindows: async () => [
      { hwnd: 10, pid: 1, processName: "WINWORD", title: "Belge.docx - Word", isForeground: true },
      { hwnd: 20, pid: 2, processName: "chrome", title: "Google Chrome", isForeground: false }
    ],
    getActiveWindow: async () => ({ hwnd: 10, processName: "WINWORD", title: "Belge.docx - Word" })
  };
  const savedFacts = {};
  context.testMemory = {
    remember: async (k, v) => { savedFacts[k] = v; return { saved: true, key: k, value: v }; },
    forget: async () => ({ forgotten: false }),
    listFacts: async () => [],
    recordRecent: async () => {}
  };
  vm.runInContext(`
    nativeBridge = testBridge;
    getContextMemory = () => testMemory;
    recordSessionAction("open_application", "Uygulama aç: Word", true);
  `, context);

  // First window change injects immediately
  await vm.runInContext(`injectLiveContextSnapshot(1, { activeWindow: { hwnd: 10, processName: "WINWORD", title: "Belge.docx - Word" }, reason: "pencere değişti" })`, context);
  assert.equal(clientContents.length, 1);
  assert.equal(clientContents[0].turnComplete, false);
  assert.match(clientContents[0].turns[0].parts[0].text, /\[SİSTEM BAĞLAMI/);
  assert.match(clientContents[0].turns[0].parts[0].text, /Belge\.docx - Word/);
  assert.match(clientContents[0].turns[0].parts[0].text, /Uygulama aç: Word/);

  // Second immediate window change is throttled within 3s
  const throttled = await vm.runInContext(`injectLiveContextSnapshot(1, { activeWindow: { hwnd: 20, processName: "chrome", title: "Google Chrome" }, reason: "pencere değişti" })`, context);
  assert.equal(throttled, false);
  assert.equal(clientContents.length, 1);

  // remember_context(save) forces an immediate context snapshot update
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "mem-1", name: "remember_context", args: { action: "save", key: "klasör", value: "Belgeler" }
  }] })`, context);
  assert.equal(responses[0].functionResponses[0].response.output.executed, true);
  assert.equal(clientContents.length, 2);
  assert.match(clientContents[1].turns[0].parts[0].text, /klasör: Belgeler/);
});

test("voice deterministic fast path runs zero-risk commands immediately and deduplicates late model tool calls", async () => {
  const { context, responses } = createHarness();
  const sysCalls = [];
  context.testBridge = {
    isAvailable: () => true,
    systemControl: async (args) => { sysCalls.push(args); return { volume: args.value ?? 50, muted: Boolean(args.mute) }; },
    getActiveWindow: async () => null
  };
  vm.runInContext(`
    nativeBridge = testBridge;
    executionMode = "auto";
    screenAnnotations.push({ id: "not-1", kind: "box", x: 10, y: 10, x2: 50, y2: 50, text: "", color: "gold" });
  `, context);

  // 1) Finished voice command executes locally in <10ms
  vm.runInContext(`handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Sesi elli yap.", finished: true } } })`, context);
  await new Promise(setImmediate);
  assert.equal(sysCalls.length, 1);
  assert.equal(sysCalls[0].action, "volume_set");
  assert.equal(sysCalls[0].value, 50);

  // 2) Duplicate model tool call within 2500ms returns SILENT alreadyExecuted without double execution
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "dup-vol", name: "system_control", args: { action: "volume_set", value: 50, purpose: "sesi %50 yap" }
  }] })`, context);
  assert.equal(sysCalls.length, 1);
  assert.equal(responses[0].functionResponses[0].scheduling, "SILENT");
  assert.equal(responses[0].functionResponses[0].response.output.alreadyExecuted, true);

  // 3) Clear annotations fast path + deduplication
  vm.runInContext(`handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Ekran işaretlerini temizle.", finished: true } } })`, context);
  assert.equal(vm.runInContext("screenAnnotations.length", context), 0);
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "dup-anno", name: "annotate_screen", args: { action: "clear", purpose: "işaretleri sil" }
  }] })`, context);
  assert.equal(responses[1].functionResponses[0].scheduling, "SILENT");
  assert.equal(responses[1].functionResponses[0].response.output.alreadyExecuted, true);

  // 4) Does NOT run when voiceDecisionActive === true
  vm.runInContext(`
    voiceDecisionActive = true;
    handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Sessize al.", finished: true } } });
    voiceDecisionActive = false;
  `, context);
  await new Promise(setImmediate);
  assert.equal(sysCalls.length, 1);
});

test("openLiveConnection reads liveModel from context-memory preferences with gemini-4-live fallback", async () => {
  const { context } = createHarness({ setTimer: () => 1 });
  const seenModels = [];
  context.fakeLive = {
    live: {
      connect: async (opts) => {
        seenModels.push(opts.model);
        return { sendRealtimeInput: async () => {}, sendToolResponse: () => {}, sendContextUpdate: () => {}, close: async () => {} };
      }
    }
  };
  context.testPrefs = { liveModel: "gemini-live-custom-preview", liveVoice: "Kore" };
  vm.runInContext(`
    liveClient = fakeLive;
    shouldReconnect = true;
    computerControlManuallyDisabled = true;
    connectionState = "idle";
    sessionStateMachine.reset();
    getContextMemory = () => ({
      formatForSystemPrompt: async () => "",
      getPreferences: async () => testPrefs
    });
  `, context);

  await vm.runInContext("openLiveConnection()", context);
  assert.equal(seenModels[0], "gemini-live-custom-preview");

  vm.runInContext(`testPrefs = { liveModel: "" }; connectionState = "idle"; sessionStateMachine.reset();`, context);
  await vm.runInContext("openLiveConnection()", context);
  assert.equal(seenModels[1], "gemini-4-live");
  await vm.runInContext("stopSession()", context);
});

test("inspect_window(includeScreenshot:true) requests SoM capture and annotates elementId note; session/memory reset clears local history", async () => {
  const { context, responses } = createHarness();
  const captureCalls = [];
  const { getLocalConversationHistory, runLocalCommand } = require("../src/core/local-agent.cjs");

  context.testBridge = {
    isAvailable: () => true,
    getUiaTree: async () => ({
      hwnd: 777,
      title: "Örnek Pencere",
      processName: "app.exe",
      elements: [{ id: 1, role: "button", name: "Kaydet" }]
    }),
    capture: async (opts) => {
      captureCalls.push(opts);
      return { jpegBase64: "/9j/fake", width: 800, height: 600, somCount: 1 };
    },
    getActiveWindow: async () => null
  };
  vm.runInContext("nativeBridge = testBridge;", context);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "som1", name: "inspect_window", args: { hwnd: 777, includeScreenshot: true }
  }] })`, context);

  assert.equal(captureCalls.length, 1);
  assert.equal(captureCalls[0].som, 1);
  const out = responses[0].functionResponses[0].response.output.result;
  assert.equal(out.somCount, 1);
  assert.match(out.somNote, /elementId/);
  assert.match(out.somNote, /uia_action/);

  await runLocalCommand("hesapla 6 * 7");
  assert.ok(getLocalConversationHistory().length >= 1);
  await vm.runInContext("stopSession()", context);
  assert.equal(getLocalConversationHistory().length, 0);
});

test("clicks stop without executing when native screen resolution no longer matches the inspected frame", async () => {
  const { context, responses, clicks } = createHarness();
  vm.runInContext(`
    lastComputerFrame = {
      sessionId: 1,
      at: Date.now(),
      screenSize: { width: 1280, height: 720 },
      jpeg: Buffer.from("screen"),
      fingerprint: testFingerprint
    };
  `, context);
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [{
    id: "res-mismatch",
    name: "click_at",
    args: { x: 500, y: 500, button: "left", target: "arama alanı", purpose: "aramayı aç" }
  }] })`, context);
  assert.equal(clicks.length, 0);
  assert.match(responses[0].functionResponses[0].response.error.message, /Ekran çözünürlüğü değişti/);
});

test("Pusula Dive self-window commands expand and minimize the app instead of claiming already active", async () => {
  const { context, responses } = createHarness();
  context.testWindow = {
    isDestroyed: () => false,
    setMinimumSize() {},
    setResizable() {},
    setAlwaysOnTop() {},
    setSkipTaskbar() {},
    setBounds() {},
    show() {},
    moveTop() {},
    focus() {},
    webContents: { send() {} }
  };
  vm.runInContext("mainWindow = testWindow; windowMode = 'compact';", context);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "self1", name: "open_application", args: { name: "Pusula Dive", purpose: "Pusula Dive'ı aç" } }
  ] })`, context);
  assert.equal(vm.runInContext("windowMode", context), "expanded");
  assert.equal(responses[0].functionResponses[0].response.output.result.selfWindow, true);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "self2", name: "manage_window", args: { action: "minimize", target: "Pusula Dive", purpose: "çentiğe küçült" } }
  ] })`, context);
  assert.equal(vm.runInContext("windowMode", context), "compact");

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "self3", name: "manage_window", args: { action: "maximize", target: "Pusula Dive uygulaması", purpose: "genişlet" } }
  ] })`, context);
  assert.equal(vm.runInContext("windowMode", context), "expanded");
});

test("manage_window(close) blocks accidental browser kill on PDF/tab and app kill on in-app status overlay", async () => {
  const { context, responses } = createHarness();
  let approvalAsked = 0;
  let closeCalls = 0;
  context.testBridge = {
    isAvailable: () => true,
    listWindows: async () => ([
      { hwnd: 101, pid: 500, processName: "chrome", title: "ilide.info.pdf - Google Chrome", isForeground: true, isMinimized: false },
      { hwnd: 102, pid: 600, processName: "WhatsApp.Root", title: "WhatsApp", isForeground: false, isMinimized: false }
    ]),
    manageWindow: async () => { closeCalls++; return { done: true, closed: true }; }
  };
  context.incApproval = () => { approvalAsked++; return true; };
  vm.runInContext("nativeBridge = testBridge; actionApprovalHandler = async () => incApproval();", context);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "pdf-close", name: "manage_window", args: { action: "close", target: "ilide.info.pdf", purpose: "PDF'i kapat" } }
  ] })`, context);
  assert.equal(approvalAsked, 0);
  assert.equal(closeCalls, 0);
  assert.match(responses[0].functionResponses[0].response.error.message, /browser_tabs/);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "status-close", name: "manage_window", args: { action: "close", target: "Hüseyin Hoca durumu", purpose: "durumu kapat" } }
  ] })`, context);
  assert.equal(approvalAsked, 0);
  assert.equal(closeCalls, 0);
  assert.match(responses[1].functionResponses[0].response.error.message, /ESC/);
});

test("full browser close closes sibling browser windows and reports remaining windows honestly", async () => {
  const { context, responses } = createHarness();
  const closedHwnds = [];
  let remaining = [
    { hwnd: 201, pid: 700, processName: "chrome", title: "Kontrol Paneli - Google Chrome", isForeground: true, isMinimized: false },
    { hwnd: 202, pid: 700, processName: "chrome", title: "İkinci Pencere - Google Chrome", isForeground: false, isMinimized: false }
  ];
  context.testBridge = {
    isAvailable: () => true,
    listWindows: async () => remaining.slice(),
    browserTabs: async () => ({ count: 3, tabs: [] }),
    manageWindow: async (hwnd, action) => {
      if (action === "close") {
        closedHwnds.push(hwnd);
        if (hwnd === 201) remaining = remaining.filter((w) => w.hwnd !== 201);
        return { done: true, closed: hwnd === 201, stillOpen: hwnd !== 201 };
      }
      return { done: true };
    }
  };
  vm.runInContext("nativeBridge = testBridge; actionApprovalHandler = async () => true;", context);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "close-all-browser", name: "manage_window", args: { action: "close", target: "internet", purpose: "interneti tamamen kapat" } }
  ] })`, context);
  assert.deepEqual(closedHwnds, [201, 202]);
  const res = responses[0].functionResponses[0].response.output.result;
  assert.equal(res.closed, false);
  assert.equal(res.stillOpen, true);
  assert.equal(res.remainingProcessWindows, 1);
});

test("runaway single-tab closes are blocked across turns until a new user utterance arrives", async () => {
  const { context, responses } = createHarness();
  let closeCalls = 0;
  context.testBridge = {
    isAvailable: () => true,
    browserTabs: async (args) => {
      if (args.action === "close") closeCalls++;
      return { action: args.action, done: true, method: "ctrl_w", cursorFree: true };
    }
  };
  vm.runInContext(`
    nativeBridge = testBridge;
    executionMode = "auto";
    handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Bunu da kapat.", finished: true } } });
  `, context);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "r1", name: "browser_tabs", args: { action: "close", purpose: "aktif sekmeyi kapat" } }
  ] })`, context);
  assert.equal(closeCalls, 1);

  vm.runInContext("handleLiveMessage(1, { serverContent: { turnComplete: true } })", context);
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "r2", name: "browser_tabs", args: { action: "close", purpose: "sonraki sekmeyi kapat" } }
  ] })`, context);
  assert.equal(closeCalls, 1);
  assert.equal(responses[1].functionResponses[0].response.output.skippedDuplicate, true);

  vm.runInContext(`handleLiveMessage(1, { serverContent: { inputTranscription: { text: "Bunu da kapat.", finished: true } } });`, context);
  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "r3", name: "browser_tabs", args: { action: "close", purpose: "aktif sekmeyi kapat" } }
  ] })`, context);
  assert.equal(closeCalls, 2);
});

test("click_at does not snap a PDF zoom click onto an adjacent page-number box", async () => {
  const { context, clicks } = createHarness();
  context.testBridge = {
    isAvailable: () => true,
    getMonitors: async () => ({ monitors: [{ index: 0, primary: true, x: 0, y: 0, width: 1920, height: 1080 }] }),
    uiaLocate: async () => ({ found: true, role: "textbox", name: "Sayfa numarası", px: 900, py: 90, cx: 469, cy: 83 }),
    sendInput: async (opts) => { clicks.push(opts); return { done: true }; },
    capture: async () => ({ unchanged: false, srcWidth: 1920, srcHeight: 1080, pixelHash: "after", jpegBase64: "ZGF0YQ==" })
  };
  vm.runInContext(`
    nativeBridge = testBridge;
    executionMode = "auto";
    lastComputerFrame = { sessionId: 1, at: Date.now(), screenSize: { width: 1920, height: 1080 }, originX: 0, originY: 0, pixelHash: "before", fingerprint: "before", jpegBase64: "YmVmb3Jl" };
  `, context);

  await vm.runInContext(`handleLiveToolCall(1, { functionCalls: [
    { id: "z1", name: "click_at", args: { x: 540, y: 83, button: "left", target: "PDF yakınlaştırma kutusu", purpose: "boyutu %100 yap" } }
  ] })`, context);
  assert.equal(clicks.length, 1);
  assert.notEqual(clicks[0].x, 900);
});
