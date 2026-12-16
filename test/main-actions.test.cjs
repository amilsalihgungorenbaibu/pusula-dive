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
  const robot = {
    getScreenSize: () => ({ width: 1920, height: 1080 }),
    getMousePos: () => ({ x: 900, y: 700 }),
    moveMouse: (x, y) => clicks.push([x, y]),
    mouseClick: () => {}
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
    process, Buffer, AbortController, setTimeout: setTimer, clearTimeout, console
  });
  vm.runInContext(fs.readFileSync(mainPath, "utf8"), context, { filename: mainPath });
  context.testRobot = robot;
  context.testFingerprint = createHash("sha256").update("screen").digest("hex");
  context.testConnection = {
    sendToolResponse: (response) => responses.push(response),
    close: async () => {}
  };
  context.testBroadcast = (channel, payload) => messages.push({ channel, payload });
  vm.runInContext(`
    desktopRobot = testRobot;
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
  vm.runInContext("nativeBridge = fakeBridge; desktopRobot = undefined; selectedMonitorId = 'monitor:1';", context);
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
    desktopRobot = undefined;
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
