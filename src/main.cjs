const { app, BrowserWindow, clipboard, desktopCapturer, globalShortcut, ipcMain, Menu, nativeImage, safeStorage, screen, session, shell, Tray } = require("electron");
const path = require("node:path");
const { pathToFileURL, URL: NodeURL } = require("node:url");
const { listInstalledApps, setKnownFolders: setAppKnownFolders, warmStartAppsCache } = require("./core/windows-apps.cjs");
const { listOpenWindows } = require("./core/system-tools.cjs");
const { setKnownFolders: setFileKnownFolders } = require("./core/file-tools.cjs");
const { createNativeBridge } = require("./core/native-bridge.cjs");
const { createBrowserBridge, resolveExtensionPath } = require("./core/browser-bridge.cjs");
const { createSessionContext } = require("./core/session-context.cjs");
const { createContextMemory } = require("./core/context-memory.cjs");
const { LOCAL_MODEL_PRESETS, PROVIDER_PRESETS, chatWithProvider, discoverLocalLlms } = require("./core/planner-provider.cjs");
const { createTrajectoryLog } = require("./core/trajectory-log.cjs");
const { clearLocalConversationHistory, runLocalCommand } = require("./core/local-agent.cjs");
const { MCP_PRESETS, createMcpClientManager } = require("./core/mcp-client.cjs");
const { createRoutineStore, executeRoutine } = require("./core/routines.cjs");
const { detectLocalSttBackends } = require("./core/local-stt.cjs");
const { formatDoctorReport, runDoctor } = require("./core/doctor.cjs");
const { createUpdater } = require("./core/updater.cjs");
const packageMeta = require("../package.json");
const { executeParsedIntent } = require("./core/local-agent.cjs");
const {
  createApprovalGate,
  createRepeatGuard,
  normalizeExecutionMode
} = require("./core/execution-guard.cjs");
const { createChoiceGate } = require("./core/voice-intent.cjs");
const { createRuntimeMetrics } = require("./core/live-metrics.cjs");
const { createLiveToolQueue } = require("./core/live-tool-queue.cjs");
const { createReconnectPolicy } = require("./core/live-reconnect.cjs");
const { createSessionStateMachine } = require("./core/live-session-state.cjs");

const { KEY_FILE, PLANNER_KEY_FILE, createKeyStore } = require("./main/key-store.cjs");
const {
  ALLOWED_BORDER_GLOWS,
  ALLOWED_CURSOR_COLORS,
  ALLOWED_CURSOR_SIZES,
  ALLOWED_CURSOR_STYLES,
  createDefaultOverlayConfig,
  createOverlayController
} = require("./main/overlay-controller.cjs");
const {
  ALLOWED_NOTCH_POSITIONS,
  SCREEN_FRAME_MAX_BYTES,
  createWindowTray,
  frameToBase64,
  framesDiffer
} = require("./main/window-tray.cjs");
const {
  ALLOWED_LIVE_VOICES,
  SCREEN_FEED_MAX_WIDTH,
  SCREEN_FEED_QUALITY,
  createLiveSession,
  resolveLiveModel
} = require("./main/live-session.cjs");
const { approvalKeysFor, createToolExecutor } = require("./main/tool-executor.cjs");
const { createLocalVoiceSession } = require("./main/local-voice-session.cjs");

const MEMORY_FILE = "context-memory.json";
const MCP_SERVERS_FILE = "mcp-servers.json";
const ROUTINES_FILE = "rutinler.md";
const ALLOWED_UI_THEMES = Object.freeze(["ice", "midnight", "parchment", "obsidian"]);
const ALLOWED_VOICE_ENGINES = Object.freeze(["gemini-live", "local-stt-byom"]);
const ALLOWED_LOCAL_STT_ENGINES = Object.freeze(["auto", "whisper-cli", "http", "windows-speech"]);
const SCREEN_LOOK_INTERVAL_MS = 1000;

const TRUSTED_PAGE = pathToFileURL(path.join(__dirname, "index.html")).href;
const APP_ICON_PATH = path.join(__dirname, "assets", process.platform === "win32" ? "pusula-icon.ico" : "pusula-icon.png");
const TRAY_ICON_PATH = path.join(__dirname, "assets", process.platform === "win32" ? "pusula-icon.ico" : "pusula-tray.png");

const runtimeMetrics = createRuntimeMetrics();
const reconnectPolicy = createReconnectPolicy();
const sessionStateMachine = createSessionStateMachine({ initial: "idle" });
const repeatGuard = createRepeatGuard();
const trajectoryLog = createTrajectoryLog();
let lastApprovalClearTargetChanged = false;
let approvalWatchTimer = null;
let lastHeardText = "";
let lastHeardAt = null;
let lastAssistantReply = "";

let mainWindow;
let overlayWindow;
let selectedMonitorId = "";
let tray;
let liveSession;
let connectionState = "idle";
let apiKeyAvailable = false;
let activeApiKey = "";
let liveClient;
let shouldReconnect = false;
let sessionHasConnected = false;
let lastScreenFrameAt = 0;
let screenLookInFlight = false;
let computerControlEnabled = false;
let lastComputerFrame;
let liveScreenFeed;
let computerActionInFlight = false;
let computerActionGeneration = 0;
let currentPreflight;
let activeActionAbortController;
let actionApprovalHandler = undefined;
let executionMode = "auto";
let notchPosition = "top-center";
let overlayConfig = createDefaultOverlayConfig();
const screenAnnotations = [];
let continuousScrollState;
let lastApprovalClearSuperseded = false;
let currentAssistantTurnText = "";
let lastUserTranscriptAt = 0;
let userTranscriptSeq = 0;
let userSpeechActive = false;
let lastTranscriptNudgeAt = 0;
let knownFoldersSynced = false;
let lastSingleTabCloseAt = 0;
let assistantTurnSeq = 0;
let lastSingleTabCloseTurnSeq = -1;
let lastSingleTabCloseUserSeq = -1;
let voiceHaltUntil = 0;
let voiceHaltSetAt = 0;
let voiceDecisionActive = false;
let nativeBridge;
let browserBridge;
let contextMemory;
let mcpClientManager;
let routineStore;
let privacyShieldEnabled = true;
let localVadHoldEnabled = true;
let localVadSpeaking = false;
let lastInterruptedTyping;
let sessionRecentActions = [];
const sessionContext = createSessionContext();
let windowMode = "compact";
let computerControlManuallyDisabled = false;

const state = {
  get mainWindow() { return mainWindow; },
  set mainWindow(v) { mainWindow = v; },
  get overlayWindow() { return overlayWindow; },
  set overlayWindow(v) { overlayWindow = v; },
  get selectedMonitorId() { return selectedMonitorId; },
  set selectedMonitorId(v) { selectedMonitorId = v; },
  get tray() { return tray; },
  set tray(v) { tray = v; },
  get liveSession() { return liveSession; },
  set liveSession(v) { liveSession = v; },
  get connectionState() { return connectionState; },
  set connectionState(v) { connectionState = v; },
  get activeApiKey() { return activeApiKey; },
  set activeApiKey(v) { activeApiKey = v; },
  get liveClient() { return liveClient; },
  set liveClient(v) { liveClient = v; },
  get shouldReconnect() { return shouldReconnect; },
  set shouldReconnect(v) { shouldReconnect = v; },
  get sessionHasConnected() { return sessionHasConnected; },
  set sessionHasConnected(v) { sessionHasConnected = v; },
  get lastScreenFrameAt() { return lastScreenFrameAt; },
  set lastScreenFrameAt(v) { lastScreenFrameAt = v; },
  get computerControlEnabled() { return computerControlEnabled; },
  set computerControlEnabled(v) { computerControlEnabled = v; },
  get lastComputerFrame() { return lastComputerFrame; },
  set lastComputerFrame(v) { lastComputerFrame = v; },
  get liveScreenFeed() { return liveScreenFeed; },
  set liveScreenFeed(v) { liveScreenFeed = v; },
  get computerActionInFlight() { return computerActionInFlight; },
  set computerActionInFlight(v) { computerActionInFlight = v; },
  get computerActionGeneration() { return computerActionGeneration; },
  set computerActionGeneration(v) { computerActionGeneration = v; },
  get currentPreflight() { return currentPreflight; },
  set currentPreflight(v) { currentPreflight = v; },
  get activeActionAbortController() { return activeActionAbortController; },
  set activeActionAbortController(v) { activeActionAbortController = v; },
  get actionApprovalHandler() { return actionApprovalHandler; },
  set actionApprovalHandler(v) { actionApprovalHandler = v; },
  get executionMode() { return executionMode; },
  set executionMode(v) { executionMode = v; },
  get lastApprovalClearSuperseded() { return lastApprovalClearSuperseded; },
  set lastApprovalClearSuperseded(v) { lastApprovalClearSuperseded = v; },
  get currentAssistantTurnText() { return currentAssistantTurnText; },
  set currentAssistantTurnText(v) { currentAssistantTurnText = v; },
  get lastUserTranscriptAt() { return lastUserTranscriptAt; },
  set lastUserTranscriptAt(v) { lastUserTranscriptAt = v; },
  get userTranscriptSeq() { return userTranscriptSeq; },
  set userTranscriptSeq(v) { userTranscriptSeq = v; },
  get userSpeechActive() { return userSpeechActive; },
  set userSpeechActive(v) { userSpeechActive = v; },
  get lastTranscriptNudgeAt() { return lastTranscriptNudgeAt; },
  set lastTranscriptNudgeAt(v) { lastTranscriptNudgeAt = v; },
  get lastSingleTabCloseAt() { return lastSingleTabCloseAt; },
  set lastSingleTabCloseAt(v) { lastSingleTabCloseAt = v; },
  get assistantTurnSeq() { return assistantTurnSeq; },
  set assistantTurnSeq(v) { assistantTurnSeq = v; },
  get lastSingleTabCloseTurnSeq() { return lastSingleTabCloseTurnSeq; },
  set lastSingleTabCloseTurnSeq(v) { lastSingleTabCloseTurnSeq = v; },
  get lastSingleTabCloseUserSeq() { return lastSingleTabCloseUserSeq; },
  set lastSingleTabCloseUserSeq(v) { lastSingleTabCloseUserSeq = v; },
  get voiceHaltUntil() { return voiceHaltUntil; },
  set voiceHaltUntil(v) { voiceHaltUntil = v; },
  get voiceHaltSetAt() { return voiceHaltSetAt; },
  set voiceHaltSetAt(v) { voiceHaltSetAt = v; },
  get voiceDecisionActive() { return voiceDecisionActive; },
  set voiceDecisionActive(v) { voiceDecisionActive = v; },
  get nativeBridge() { return nativeBridge; },
  set nativeBridge(v) { nativeBridge = v; },
  get sessionRecentActions() { return sessionRecentActions; },
  set sessionRecentActions(v) { sessionRecentActions = v; },
  get windowMode() { return windowMode; },
  set windowMode(v) { windowMode = v; },
  get computerControlManuallyDisabled() { return computerControlManuallyDisabled; },
  set computerControlManuallyDisabled(v) { computerControlManuallyDisabled = v; },
  get privacyShieldEnabled() { return privacyShieldEnabled; },
  set privacyShieldEnabled(v) { privacyShieldEnabled = v; },
  get localVadHoldEnabled() { return localVadHoldEnabled; },
  set localVadHoldEnabled(v) { localVadHoldEnabled = v; },
  get localVadSpeaking() { return localVadSpeaking; },
  set localVadSpeaking(v) { localVadSpeaking = v; },
  get lastInterruptedTyping() { return lastInterruptedTyping; },
  set lastInterruptedTyping(v) { lastInterruptedTyping = v; },
  get lastApprovalClearTargetChanged() { return lastApprovalClearTargetChanged; },
  set lastApprovalClearTargetChanged(v) { lastApprovalClearTargetChanged = v; },
  get sessionContext() { return sessionContext; }
};

function broadcast(channel, payload) {
  if (channel === "voice:heard" && payload?.text) {
    lastHeardText = String(payload.text).slice(0, 200);
    lastHeardAt = payload.at || Date.now();
  } else if (channel === "transcript:user" && payload?.finished && payload?.text) {
    lastHeardText = String(payload.text).slice(0, 200);
    lastHeardAt = Date.now();
  } else if (channel === "transcript:assistant" && payload?.finished && payload?.text) {
    lastAssistantReply = String(payload.text).slice(0, 240);
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function logActivity(entry) {
  broadcast("activity:log", {
    at: Date.now(),
    ...entry
  });
}

function isTrustedPageUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return false;
  try {
    const parsed = new NodeURL(rawUrl);
    if (parsed.protocol !== "file:") return false;
    parsed.hash = "";
    parsed.search = "";
    if (process.platform === "win32") {
      return parsed.href.toLowerCase() === TRUSTED_PAGE.toLowerCase();
    }
    return parsed.href === TRUSTED_PAGE;
  } catch {
    return false;
  }
}

function assertTrustedSender(event) {
  if (!isTrustedPageUrl(event.senderFrame?.url)) {
    throw new Error("Güvenilmeyen pencere isteği reddedildi.");
  }
}

function getContextMemory() {
  if (!contextMemory && typeof app?.getPath === "function") {
    contextMemory = createContextMemory(path.join(app.getPath("userData"), MEMORY_FILE));
  }
  return contextMemory;
}

function getMcpClient() {
  if (!mcpClientManager && typeof app?.getPath === "function") {
    mcpClientManager = createMcpClientManager({
      configPath: path.join(app.getPath("userData"), MCP_SERVERS_FILE)
    });
  }
  return mcpClientManager;
}

function getRoutineStore() {
  if (!routineStore && typeof app?.getPath === "function") {
    routineStore = createRoutineStore(path.join(app.getPath("userData"), ROUTINES_FILE));
  }
  return routineStore;
}

async function syncPrivacyToNative(bridge, prefs) {
  if (!bridge || typeof bridge.setPrivacy !== "function") return;
  try {
    await bridge.setPrivacy({
      enabled: prefs?.privacyShieldEnabled !== false,
      ...(typeof prefs?.privacyBlockedApps === "string" ? { blockedApps: prefs.privacyBlockedApps } : {})
    });
  } catch {}
}

async function syncKnownFoldersFromBridge(bridge) {
  if (!bridge || typeof bridge.getKnownFolders !== "function") return;
  try {
    const folders = await bridge.getKnownFolders();
    if (folders && typeof folders === "object") {
      setFileKnownFolders(folders);
      setAppKnownFolders(folders);
      knownFoldersSynced = true;
    }
  } catch {}
}

function getNativeBridge() {
  if (nativeBridge) return nativeBridge;
  const bridge = createNativeBridge();
  if (!bridge.isAvailable()) return undefined;
  bridge.on("emergency_stop", () => {
    overlayController.stopContinuousScroll();
    if (activeActionAbortController) activeActionAbortController.abort();
    if (liveSession) {
      broadcast("session:stop-requested");
      void stopSession("Acil durdurma (çift Esc) ile oturum kapatıldı.").catch(() => {});
    }
  });
  bridge.on("user_takeover", ({ reason }) => {
    overlayController.stopContinuousScroll();
    if (activeActionAbortController) activeActionAbortController.abort();
    broadcast("app:notice", {
      message: `Kullanıcı müdahalesi algılandı (${reason === "keyboard" ? "klavye" : "fare"}); fiziksel adım durduruldu.`
    });
  });
  nativeBridge = bridge;
  if (!knownFoldersSynced) void syncKnownFoldersFromBridge(bridge);
  return nativeBridge;
}

function getBrowserBridge() {
  if (browserBridge) return browserBridge;
  let tokenFile = "";
  try {
    const userData = typeof app?.getPath === "function" ? app.getPath("userData") : "";
    if (userData) tokenFile = path.join(userData, "browser-bridge-token");
  } catch {}
  const bridge = createBrowserBridge({ tokenFile });
  browserBridge = bridge;
  bridge.on("status", (status) => {
    try { broadcast("browser-bridge:status", status); } catch {}
  });
  return browserBridge;
}

const approvalGate = createApprovalGate({
  onRequest: (payload) => {
    lastApprovalClearSuperseded = false;
    lastApprovalClearTargetChanged = false;
    toolExecutor.beginVoiceDecision();
    broadcast("approval:request", payload);
    if (mainWindow && !mainWindow.isDestroyed() && windowMode !== "expanded") {
      try { setWindowMode("approval"); } catch {}
    }
    if (!approvalWatchTimer && approvalGate.expectedHwnd() > 0) {
      approvalWatchTimer = setInterval(() => {
        if (!approvalGate.hasPending() || !nativeBridge || typeof nativeBridge.getActiveWindow !== "function") {
          clearInterval(approvalWatchTimer);
          approvalWatchTimer = null;
          return;
        }
        void nativeBridge.getActiveWindow(process.pid)
          .then((win) => {
            if (win && Number.isSafeInteger(win.hwnd)) {
              approvalGate.invalidateIfTargetChanged(win.hwnd, process.pid, win.pid || 0);
            }
          })
          .catch(() => {});
      }, 350);
      approvalWatchTimer.unref?.();
    }
  },
  onClear: (payload) => {
    if (approvalWatchTimer) {
      clearInterval(approvalWatchTimer);
      approvalWatchTimer = null;
    }
    lastApprovalClearSuperseded = Boolean(payload?.superseded);
    lastApprovalClearTargetChanged = Boolean(payload?.targetChanged);
    toolExecutor.endVoiceDecision();
    broadcast("approval:clear", payload);
    if (payload?.targetChanged) {
      broadcast("app:notice", { message: payload.reason || "Hedef pencere değiştiği için onay iptal edildi." });
    }
    if (mainWindow && !mainWindow.isDestroyed() && windowMode === "approval") {
      try { setWindowMode("compact"); } catch {}
    }
  }
});

const choiceGate = createChoiceGate({
  onRequest: (payload) => {
    toolExecutor.beginVoiceDecision();
    broadcast("choice:request", payload);
    if (mainWindow && !mainWindow.isDestroyed() && windowMode !== "expanded") {
      try { setWindowMode("choice"); } catch {}
    }
  },
  onClear: (payload) => {
    toolExecutor.endVoiceDecision();
    broadcast("choice:clear", payload);
    if (mainWindow && !mainWindow.isDestroyed() && windowMode === "choice") {
      try { setWindowMode("compact"); } catch {}
    }
  }
});

const keyStore = createKeyStore({
  app,
  safeStorage,
  getActiveApiKey: () => activeApiKey,
  isSessionActive: () => Boolean(shouldReconnect || liveSession),
  stopSession: (reason) => stopSession(reason),
  setApiKeyAvailable: (value) => { apiKeyAvailable = value; }
});

const updater = createUpdater({
  currentVersion: typeof app?.getVersion === "function" ? app.getVersion() : (packageMeta.version || "0.2.0"),
  getRepo: () => process.env.PUSULA_UPDATE_REPO || packageMeta.repository?.url || "",
  tempDir: typeof app?.getPath === "function" ? app.getPath("temp") : "",
  openPath: (filePath) => shell.openPath(filePath),
  openExternal: (url) => shell.openExternal(url),
  quitApp: () => app.quit(),
  onStatus: (status) => {
    broadcast("updater:status", status);
    if (status?.message && (status.status === "available" || status.status === "error" || status.status === "ready")) {
      broadcast("app:notice", { message: status.message });
    }
  }
});

const windowTray = createWindowTray({
  app,
  BrowserWindow,
  Menu,
  Tray,
  desktopCapturer,
  nativeImage,
  screen,
  baseDir: __dirname,
  appIconPath: APP_ICON_PATH,
  trayIconPath: TRAY_ICON_PATH,
  runtimeMetrics,
  getMainWindow: () => mainWindow,
  setMainWindow: (win) => { mainWindow = win; },
  getTray: () => tray,
  setTray: (t) => { tray = t; },
  getWindowMode: () => windowMode,
  setWindowModeState: (mode) => { windowMode = mode; },
  getNotchPosition: () => notchPosition,
  getSelectedMonitorId: () => selectedMonitorId,
  getConnectionState: () => connectionState,
  getNativeBridge: () => getNativeBridge(),
  getPrivacyShieldEnabled: () => privacyShieldEnabled,
  isTrustedPageUrl: (url) => isTrustedPageUrl(url),
  broadcast: (channel, payload) => broadcast(channel, payload),
  stopSession: (reason) => stopSession(reason),
  checkForUpdates: () => updater.check(),
  setTimeoutFn: setTimeout,
  clearTimeoutFn: clearTimeout
});

const overlayController = createOverlayController({
  BrowserWindow,
  screen,
  baseDir: __dirname,
  getOverlayWindow: () => overlayWindow,
  setOverlayWindow: (win) => { overlayWindow = win; },
  getOverlayConfig: () => overlayConfig,
  getScreenAnnotations: () => screenAnnotations,
  getContinuousScrollState: () => continuousScrollState,
  setContinuousScrollState: (next) => { continuousScrollState = next; },
  getComputerControlEnabled: () => computerControlEnabled,
  getConnectionState: () => connectionState,
  getExecutionMode: () => executionMode,
  getLastComputerFrame: () => lastComputerFrame,
  getLiveSession: () => liveSession,
  getNativeBridge: () => getNativeBridge(),
  getTargetScreenSize: () => getTargetScreenSize(),
  broadcast: (channel, payload) => broadcast(channel, payload),
  clearMonitorsCache: () => windowTray.clearMonitorsCache(),
  setIntervalFn: setInterval,
  clearIntervalFn: clearInterval,
  setTimeoutFn: setTimeout,
  clearTimeoutFn: clearTimeout
});

const toolCallQueue = createLiveToolQueue({
  handle: (sessionId, toolCall) => handleLiveToolCall(sessionId, toolCall),
  onError: (error) => {
    broadcast("app:notice", {
      message: `Bilgisayar eylemi işlenemedi: ${keyStore.publicError(error)}`
    });
  },
  onDrop: (sessionId, toolCall) => {
    const calls = Array.isArray(toolCall?.functionCalls) ? toolCall.functionCalls : [];
    for (const call of calls) {
      liveSessionController.rejectLiveToolCall(sessionId, call, "Kullanıcı durdurduğu için bekleyen adım iptal edildi.", { scheduling: "SILENT" });
    }
  },
  shouldBypass: (toolCall) => Array.isArray(toolCall?.functionCalls) &&
    toolCall.functionCalls.some((call) => call?.name === "stop_conversation")
});

const liveSessionController = createLiveSession({
  state,
  runtimeMetrics,
  reconnectPolicy,
  sessionStateMachine,
  approvalGate,
  choiceGate,
  repeatGuard,
  toolCallQueue,
  keyStore,
  getNativeBridge: () => getNativeBridge(),
  getContextMemory: () => getContextMemory(),
  getMcpClient: () => getMcpClient(),
  getPrimaryScreenSize: () => getPrimaryScreenSize(),
  capturePrimaryScreen: (opts) => capturePrimaryScreen(opts),
  getOpenWindowsBrief: (bridge) => toolExecutor.getOpenWindowsBrief(bridge),
  stopContinuousScroll: () => overlayController.stopContinuousScroll(),
  syncOverlayActivity: () => overlayController.syncOverlayActivity(),
  updateTrayMenu: () => windowTray.updateTrayMenu(),
  broadcast: (channel, payload) => broadcast(channel, payload),
  tryVoiceFastPath: (sessionId, text) => toolExecutor.tryVoiceFastPath(sessionId, text),
  handleVoiceDecisionText: (text) => toolExecutor.handleVoiceDecisionText(text),
  clearToolLocks: (opts) => toolExecutor.clearLocks(opts),
  setTimeoutFn: setTimeout,
  clearTimeoutFn: clearTimeout
});

const toolExecutor = createToolExecutor({
  state,
  clipboard,
  shell,
  globalShortcut,
  runtimeMetrics,
  repeatGuard,
  approvalGate,
  choiceGate,
  toolCallQueue,
  overlayController,
  publicError: (error, extraSecrets) => keyStore.publicError(error, extraSecrets),
  readOptionalKey: (filename) => readOptionalKey(filename),
  getNativeBridge: () => getNativeBridge(),
  getBrowserBridge: () => getBrowserBridge(),
  getContextMemory: () => getContextMemory(),
  getMcpClient: () => getMcpClient(),
  getRoutineStore: () => getRoutineStore(),
  getTargetScreenSize: () => getTargetScreenSize(),
  capturePrimaryScreen: (opts) => capturePrimaryScreen(opts),
  sendLiveToolResponse: (...args) => liveSessionController.sendLiveToolResponse(...args),
  rejectLiveToolCall: (...args) => liveSessionController.rejectLiveToolCall(...args),
  injectLiveContextSnapshot: (...args) => injectLiveContextSnapshot(...args),
  broadcastLatencyMetrics: () => liveSessionController.broadcastLatencyMetrics(),
  stopSession: (reason) => stopSession(reason),
  setWindowMode: (mode) => setWindowMode(mode),
  broadcast: (channel, payload) => broadcast(channel, payload),
  logActivity: (entry) => logActivity(entry),
  setTimeoutFn: setTimeout
});

const localVoiceSession = createLocalVoiceSession({
  state,
  sessionStateMachine,
  clipboard,
  shell,
  approvalGate,
  overlayController,
  keyStore,
  getNativeBridge: () => getNativeBridge(),
  getBrowserBridge: () => getBrowserBridge(),
  getContextMemory: () => getContextMemory(),
  getMcpClient: () => getMcpClient(),
  getRoutineStore: () => getRoutineStore(),
  getTrajectoryLog: () => trajectoryLog,
  capturePrimaryScreen: (opts) => capturePrimaryScreen(opts),
  getTargetScreenSize: () => getTargetScreenSize(),
  setWindowMode: (mode) => setWindowMode(mode),
  stopSession: (reason) => stopSession(reason),
  quitApp: () => app.quit(),
  choiceGate,
  broadcast: (channel, payload) => broadcast(channel, payload),
  logActivity: (entry) => logActivity(entry),
  recordSessionAction: (...args) => recordSessionAction(...args),
  updateTrayMenu: () => windowTray.updateTrayMenu()
});

function readOptionalKey(filename) {
  return keyStore.readOptionalKey(filename);
}

function getPrimaryScreenSize() {
  return windowTray.getPrimaryScreenSize();
}

function getTargetScreenSize() {
  return windowTray.getTargetScreenSize();
}

function capturePrimaryScreen(opts) {
  return windowTray.capturePrimaryScreen(opts);
}

function listScreenSources() {
  return windowTray.listScreenSources();
}

function setWindowMode(mode) {
  return windowTray.setWindowMode(mode);
}

function showFocusRing(opts) {
  return overlayController.showFocusRing(opts);
}

function showActionFocus(...args) {
  return overlayController.showActionFocus(...args);
}

function startLiveScreenFeed(sessionId) {
  return liveSessionController.startLiveScreenFeed(sessionId);
}

function stopLiveScreenFeed() {
  return liveSessionController.stopLiveScreenFeed();
}

function setComputerControlState(enabled, opts) {
  return liveSessionController.setComputerControlState(enabled, opts);
}

function openLiveConnection() {
  return liveSessionController.openLiveConnection();
}

function stopSession(reason) {
  try { sessionContext.reset(); } catch {}
  if (localVoiceSession.isActive()) {
    return localVoiceSession.stop(reason);
  }
  return liveSessionController.stopSession(reason);
}

function handleLiveMessage(sessionId, message) {
  return liveSessionController.handleLiveMessage(sessionId, message);
}

function injectLiveContextSnapshot(sessionId, opts) {
  return liveSessionController.injectLiveContextSnapshot(sessionId, opts);
}

function beginComputerAction() {
  return toolExecutor.beginComputerAction();
}

function waitForVisualChange(prevFrame, opts) {
  return toolExecutor.waitForVisualChange(prevFrame, opts);
}

function handleLiveToolCall(sessionId, toolCall) {
  return toolExecutor.handleLiveToolCall(sessionId, toolCall);
}

function recordSessionAction(tool, summary, ok = true, extra = {}) {
  return toolExecutor.recordSessionAction(tool, summary, ok, extra);
}

function setExecutionMode(mode, { persist = true } = {}) {
  executionMode = normalizeExecutionMode(mode);
  repeatGuard.reset();
  broadcast("execution:mode", { mode: executionMode });
  windowTray.updateTrayMenu();
  if (persist) {
    const mem = getContextMemory();
    if (mem) void mem.setPreferences({ executionMode }).catch(() => {});
  }
  return { mode: executionMode };
}

function registerIpcHandlers() {
  ipcMain.handle("app:status", async (event) => {
    assertTrustedSender(event);
    const hasApiKey = await keyStore.hasApiKey();
    const hasPlannerKey = await keyStore.hasPlannerKey();
    const prefs = await getContextMemory()?.getPreferences?.().catch(() => ({})) || {};
    return {
      hasApiKey,
      hasPlannerKey,
      appVersion: typeof app?.getVersion === "function" ? app.getVersion() : (packageMeta.version || "0.2.0"),
      voiceEngine: prefs.voiceEngine || "gemini-live",
      connectionState,
      executionMode,
      computerControlEnabled,
      screenFeedActive: Boolean(liveScreenFeed?.active && lastComputerFrame),
      windowMode,
      annotationsCount: screenAnnotations.length,
      nativeEngineAvailable: Boolean(getNativeBridge()?.isAvailable()),
      browserBridgeConnected: Boolean(browserBridge?.isConnected?.()),
      encryptionAvailable: await keyStore.isEncryptionAvailable(),
      metrics: runtimeMetrics.snapshot()
    };
  });
  ipcMain.handle("settings:save-key", (event, key) => {
    assertTrustedSender(event);
    return keyStore.persistApiKey(key);
  });
  ipcMain.handle("settings:remove-key", (event) => {
    assertTrustedSender(event);
    return keyStore.removeApiKey();
  });
  ipcMain.handle("settings:remove-planner-key", (event) => {
    assertTrustedSender(event);
    return keyStore.removePlannerKey();
  });
  ipcMain.handle("session:start", async (event) => {
    assertTrustedSender(event);
    try { sessionContext.reset(); } catch {}
    const mem = getContextMemory();
    const prefs = mem ? await mem.getPreferences().catch(() => ({})) : {};
    if (prefs?.voiceEngine === "local-stt-byom") {
      return localVoiceSession.start();
    }
    return liveSessionController.startSession();
  });
  ipcMain.handle("session:stop", (event) => {
    assertTrustedSender(event);
    return stopSession();
  });
  ipcMain.handle("session:send-text", (event, text) => {
    assertTrustedSender(event);
    if (localVoiceSession.isActive()) {
      return localVoiceSession.sendText(text);
    }
    return liveSessionController.sendText(text);
  });
  ipcMain.handle("screen:list", (event) => {
    assertTrustedSender(event);
    return listScreenSources();
  });
  ipcMain.handle("screen:select", (event, sourceId) => {
    assertTrustedSender(event);
    const value = typeof sourceId === "string" ? sourceId.trim() : "";
    if (value.length > 256) throw new Error("Geçersiz ekran seçimi.");
    if (value && !/^(monitor:\d+|screen:[A-Za-z0-9:_-]+)$/.test(value)) {
      throw new Error("Geçersiz ekran seçimi.");
    }
    selectedMonitorId = value.startsWith("monitor:") ? value : "";
    lastComputerFrame = undefined;
    if (liveSession?.connection && computerControlEnabled && ["connected", "renewing"].includes(connectionState)) {
      startLiveScreenFeed(liveSession.id);
    }
    return { id: selectedMonitorId };
  });
  ipcMain.handle("screen:look", async (event, sourceId) => {
    assertTrustedSender(event);
    if (!["connected", "renewing"].includes(connectionState) || !liveSession?.connection) {
      throw new Error("Ekrana bakmak için önce Gemini Live görüşmesini başlat.");
    }
    if (sourceId !== undefined && sourceId !== null && (typeof sourceId !== "string" || sourceId.length > 256)) {
      throw new Error("Ayarlar bölümünden geçerli bir ekran seç.");
    }
    if (screenLookInFlight) {
      throw new Error("Önce mevcut ekran görüntüsünün gönderilmesini bekle.");
    }
    const now = Date.now();
    if (now - lastScreenFrameAt < SCREEN_LOOK_INTERVAL_MS) {
      throw new Error("Yeni bir ekran görüntüsü göndermeden önce bir saniye bekle.");
    }
    screenLookInFlight = true;
    try {
      const currentSession = liveSession;
      let frameB64 = "";
      const requestedId = typeof sourceId === "string" ? sourceId.trim() : "";
      const selectedMonitor = await windowTray.getMonitorBySourceId(requestedId);
      if (selectedMonitor) {
        const bridge = getNativeBridge();
        if (!bridge) throw new Error("Seçili monitörü yakalamak için yerel C motoru gerekli.");
        const shot = await bridge.capture({
          ...(selectedMonitor.primary
            ? { mode: "screen" }
            : { mode: "region", x: selectedMonitor.x, y: selectedMonitor.y, w: selectedMonitor.width, h: selectedMonitor.height }),
          maxWidth: 1280,
          quality: 55
        });
        frameB64 = shot.jpegBase64 || "";
        if (!frameB64) throw new Error("Seçilen ekrandan görüntü alınamadı.");
      } else if (!requestedId || requestedId === "primary") {
        const frame = await capturePrimaryScreen();
        frameB64 = frameToBase64(frame);
        if (!frameB64) throw new Error("Ana ekrandan görüntü alınamadı.");
      } else {
        const sources = await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width: 1280, height: 720 }
        });
        const source = sources.find((candidate) => candidate.id === requestedId) || sources[0];
        if (!source || source.thumbnail.isEmpty()) {
          throw new Error("Seçilen ekrandan görüntü alınamadı. Ekran listesini yenile.");
        }
        const jpeg = source.thumbnail.toJPEG(55);
        if (jpeg.byteLength > SCREEN_FRAME_MAX_BYTES) {
          throw new Error("Ekran karesi güvenli aktarım sınırını aştı.");
        }
        frameB64 = jpeg.toString("base64");
      }
      if (liveSession !== currentSession || !currentSession.connection || !["connected", "renewing"].includes(connectionState)) {
        throw new Error("Gemini Live bağlantısı değişti. Yeniden dene.");
      }
      currentSession.connection.sendRealtimeInput({
        video: { data: frameB64, mimeType: "image/jpeg" }
      });
      currentSession.connection.sendRealtimeInput({
        text: "Kullanıcı bu ekran görüntüsüne bakmanı istiyor. Ekranda gördüklerini kısa ve doğru Türkçeyle açıkla. Yalnızca görüntüde seçilebilen bilgilerden söz et; bilgisayarda işlem yapma."
      });
      lastScreenFrameAt = Date.now();
      return { sent: true };
    } finally {
      screenLookInFlight = false;
    }
  });
  ipcMain.handle("computer:set-enabled", (event, enabled) => {
    assertTrustedSender(event);
    return liveSessionController.setComputerControlEnabled(enabled);
  });
  ipcMain.handle("overlay:clear-annotations", (event) => {
    assertTrustedSender(event);
    return overlayController.clearAllScreenAnnotations();
  });
  ipcMain.handle("overlay:preview-cursor", (event) => {
    assertTrustedSender(event);
    return overlayController.previewCursor();
  });
  ipcMain.handle("execution:set-mode", (event, mode) => {
    assertTrustedSender(event);
    return setExecutionMode(mode);
  });
  ipcMain.handle("approval:respond", (event, requestId, approved) => {
    assertTrustedSender(event);
    return { resolved: approvalGate.respond(requestId, approved) };
  });
  ipcMain.handle("choice:respond", (event, requestId, index) => {
    assertTrustedSender(event);
    return { resolved: choiceGate.respond(requestId, index) };
  });
  ipcMain.handle("settings:get-preferences", async (event) => {
    assertTrustedSender(event);
    const mem = getContextMemory();
    const prefs = mem ? await mem.getPreferences() : { plannerProvider: "none", plannerModel: "", plannerBaseUrl: "" };
    const facts = mem ? await mem.listFacts() : [];
    const hasPlannerKey = Boolean(await readOptionalKey(PLANNER_KEY_FILE));
    const bb = getBrowserBridge();
    return {
      preferences: prefs,
      factCount: facts.length,
      hasPlannerKey,
      providers: PROVIDER_PRESETS,
      browserBridge: { ...bb.getStatus(), token: bb.getToken(), extensionPath: resolveExtensionPath() }
    };
  });
  ipcMain.handle("browser:status", async (event) => {
    assertTrustedSender(event);
    const bb = getBrowserBridge();
    return { ...bb.getStatus(), token: bb.getToken(), extensionPath: resolveExtensionPath() };
  });
  ipcMain.handle("browser:rotate-token", async (event) => {
    assertTrustedSender(event);
    const bb = getBrowserBridge();
    const token = bb.rotateToken();
    return { ...bb.getStatus(), token, extensionPath: resolveExtensionPath() };
  });
  ipcMain.handle("browser:open-extension-dir", async (event) => {
    assertTrustedSender(event);
    const extPath = resolveExtensionPath();
    if (extPath && typeof shell?.openPath === "function") {
      await shell.openPath(extPath);
    }
    return { ok: true, extensionPath: extPath };
  });
  ipcMain.handle("native:bench", async (event) => {
    assertTrustedSender(event);
    const bridge = getNativeBridge();
    if (!bridge || typeof bridge.bench !== "function") {
      throw new Error("Yerel C motoru derlenmemiş.");
    }
    return bridge.bench();
  });
  ipcMain.handle("llm:discover", (event) => {
    assertTrustedSender(event);
    return discoverLocalLlms();
  });
  ipcMain.handle("llm:test-provider", async (event, cfg = {}) => {
    assertTrustedSender(event);
    const provider = String(cfg?.provider || "none");
    if (!Object.hasOwn(PROVIDER_PRESETS, provider) || provider === "none") {
      throw new Error("Test edilecek sağlayıcı seçilmedi.");
    }
    let apiKey = typeof cfg?.apiKey === "string" && cfg.apiKey.trim() ? cfg.apiKey.trim() : "";
    if (!apiKey) {
      apiKey = provider === "gemini"
        ? (activeApiKey || await readOptionalKey(KEY_FILE) || "")
        : (await readOptionalKey(PLANNER_KEY_FILE) || "");
    }
    const start = Date.now();
    const res = await chatWithProvider({
      provider,
      model: typeof cfg?.model === "string" ? cfg.model.trim() : "",
      baseUrl: typeof cfg?.baseUrl === "string" ? cfg.baseUrl.trim() : "",
      apiKey,
      messages: [{ role: "user", content: "Sadece 'OK' yaz." }],
      maxTokens: 16,
      timeoutMs: 12_000
    });
    return {
      ok: true,
      provider: res.provider,
      model: res.model,
      elapsedMs: Date.now() - start,
      sample: String(res.content || "").trim().slice(0, 40)
    };
  });
  ipcMain.handle("apps:list-installed", async (event) => {
    assertTrustedSender(event);
    const [installed, openWindows] = await Promise.all([
      listInstalledApps().catch(() => []),
      listOpenWindows({ nativeBridge: getNativeBridge() }).catch(() => [])
    ]);
    const runningMap = new Map();
    for (const w of Array.isArray(openWindows) ? openWindows : []) {
      const proc = String(w?.processName || "").trim();
      const title = String(w?.title || "").trim();
      if (!proc) continue;
      const key = proc.toLowerCase();
      if (!runningMap.has(key)) runningMap.set(key, { processName: proc, title });
    }
    return {
      running: [...runningMap.values()].sort((a, b) => a.processName.localeCompare(b.processName, "tr-TR")),
      installed
    };
  });
  ipcMain.handle("command:run-local", async (event, text) => {
    assertTrustedSender(event);
    if (typeof text !== "string" || text.trim().length === 0 || text.length > 2000) {
      throw new Error("Komut boş veya izin verilen uzunluktan fazla.");
    }
    const mem = getContextMemory();
    const preferences = mem ? await mem.getPreferences() : {};
    const memoryContext = mem ? await mem.formatForSystemPrompt() : "";
    const [plannerApiKey, geminiApiKey] = await Promise.all([
      readOptionalKey(PLANNER_KEY_FILE),
      activeApiKey ? Promise.resolve(activeApiKey) : readOptionalKey(KEY_FILE)
    ]);
    let result;
    try {
      result = await runLocalCommand(text.trim(), {
        nativeBridge: getNativeBridge(),
        browserBridge: getBrowserBridge(),
        contextMemory: mem,
        routineStore: getRoutineStore(),
        mcpClient: getMcpClient(),
        clipboard,
        shell,
        executionMode,
        secrets: [activeApiKey, plannerApiKey, geminiApiKey].filter(Boolean),
        preferences,
        plannerApiKey,
        geminiApiKey,
        memoryContext,
        recentActions: sessionRecentActions,
        sessionContext: sessionContext,
        clearAnnotations: () => overlayController.clearAllScreenAnnotations(),
        annotateScreen: (action) => overlayController.handleAnnotateAction(action),
        stopContinuousScroll: () => overlayController.stopContinuousScroll(),
        setWindowMode: (mode) => setWindowMode(mode),
        stopSession: (reason) => stopSession(reason),
        quitApp: () => app.quit(),
        requestApproval: async ({ action, reason }) => {
          const previous = toolExecutor.recentApprovalOutcome(action);
          if (previous?.approved === false) return false;
          if (previous?.approved) return true;
          const approved = await approvalGate.request({ action, reason });
          toolExecutor.rememberApprovalOutcome(action, { approved: Boolean(approved) });
          return approved;
        },
        logActivity
      });
    } catch (error) {
      const message = keyStore.publicError(error, [plannerApiKey, geminiApiKey]);
      logActivity({ kind: "error", summary: "Komut çalıştırılamadı", detail: message });
      return { ok: false, source: "local_error", reply: message };
    }
    if (result?.reply) {
      recordSessionAction(result.intent || result.source || "local", result.reply, result.ok !== false);
    }
    return result;
  });
  ipcMain.handle("settings:save-preferences", async (event, patch) => {
    assertTrustedSender(event);
    const mem = getContextMemory();
    if (!mem) throw new Error("Ayarlar saklanamıyor.");
    const clean = {};
    if (patch?.plannerProvider && Object.hasOwn(PROVIDER_PRESETS, patch.plannerProvider)) {
      clean.plannerProvider = patch.plannerProvider;
    }
    if (typeof patch?.plannerModel === "string") clean.plannerModel = patch.plannerModel.trim().slice(0, 120);
    if (typeof patch?.plannerBaseUrl === "string") clean.plannerBaseUrl = patch.plannerBaseUrl.trim().slice(0, 300);
    if (typeof patch?.liveModel === "string") {
      clean.liveModel = resolveLiveModel({ liveModel: patch.liveModel });
    }
    if (typeof patch?.liveFullDuplex === "boolean") {
      clean.liveFullDuplex = patch.liveFullDuplex;
    }
    if (typeof patch?.voiceEngine === "string" && ALLOWED_VOICE_ENGINES.includes(patch.voiceEngine)) {
      clean.voiceEngine = patch.voiceEngine;
    }
    if (typeof patch?.localSttEngine === "string" && ALLOWED_LOCAL_STT_ENGINES.includes(patch.localSttEngine)) {
      clean.localSttEngine = patch.localSttEngine;
    }
    if (typeof patch?.localSttBinary === "string") clean.localSttBinary = patch.localSttBinary.trim().slice(0, 300);
    if (typeof patch?.localSttModel === "string") clean.localSttModel = patch.localSttModel.trim().slice(0, 300);
    if (typeof patch?.localSttEndpoint === "string") clean.localSttEndpoint = patch.localSttEndpoint.trim().slice(0, 300);
    if (typeof patch?.escalationEnabled === "boolean") clean.escalationEnabled = patch.escalationEnabled;
    if (typeof patch?.escalationProvider === "string" && (patch.escalationProvider === "" || Object.hasOwn(PROVIDER_PRESETS, patch.escalationProvider))) {
      clean.escalationProvider = patch.escalationProvider;
    }
    if (typeof patch?.escalationModel === "string") clean.escalationModel = patch.escalationModel.trim().slice(0, 120);
    let privacyChanged = false;
    if (typeof patch?.privacyShieldEnabled === "boolean") {
      clean.privacyShieldEnabled = patch.privacyShieldEnabled;
      privacyShieldEnabled = patch.privacyShieldEnabled;
      privacyChanged = true;
    }
    if (typeof patch?.privacyBlockedApps === "string") {
      clean.privacyBlockedApps = patch.privacyBlockedApps.trim().slice(0, 900);
      privacyChanged = true;
    }
    if (typeof patch?.localVadHoldEnabled === "boolean") {
      clean.localVadHoldEnabled = patch.localVadHoldEnabled;
      localVadHoldEnabled = patch.localVadHoldEnabled;
    }
    if (typeof patch?.streamingActionsEnabled === "boolean") clean.streamingActionsEnabled = patch.streamingActionsEnabled;
    if (typeof patch?.draftPrivacySkipScreen === "boolean") clean.draftPrivacySkipScreen = patch.draftPrivacySkipScreen;
    if (typeof patch?.preemptionEnabled === "boolean") clean.preemptionEnabled = patch.preemptionEnabled;
    if (typeof patch?.roiRefineEnabled === "boolean") clean.roiRefineEnabled = patch.roiRefineEnabled;
    if (typeof patch?.disableReasoningFast === "boolean") clean.disableReasoningFast = patch.disableReasoningFast;
    if (typeof patch?.liveVoice === "string" && ALLOWED_LIVE_VOICES.includes(patch.liveVoice)) {
      clean.liveVoice = patch.liveVoice;
    }
    if (typeof patch?.voiceOutputEnabled === "boolean") {
      clean.voiceOutputEnabled = patch.voiceOutputEnabled;
    }
    if (typeof patch?.microphoneId === "string") {
      clean.microphoneId = patch.microphoneId.trim().slice(0, 256);
    }
    if (typeof patch?.screenSourceId === "string") {
      clean.screenSourceId = patch.screenSourceId.trim().slice(0, 256);
    }
    if (typeof patch?.executionMode === "string") {
      clean.executionMode = normalizeExecutionMode(patch.executionMode);
      setExecutionMode(clean.executionMode, { persist: false });
    }
    if (typeof patch?.uiTheme === "string" && ALLOWED_UI_THEMES.includes(patch.uiTheme)) {
      clean.uiTheme = patch.uiTheme;
    }
    if (typeof patch?.notchPosition === "string" && ALLOWED_NOTCH_POSITIONS.includes(patch.notchPosition)) {
      clean.notchPosition = patch.notchPosition;
      notchPosition = patch.notchPosition;
      if (mainWindow && !mainWindow.isDestroyed() && windowMode !== "expanded") {
        try { setWindowMode(windowMode); } catch {}
      }
    }
    let overlayChanged = false;
    if (typeof patch?.cursorStyle === "string" && ALLOWED_CURSOR_STYLES.includes(patch.cursorStyle)) {
      clean.cursorStyle = patch.cursorStyle;
      overlayConfig.cursorStyle = patch.cursorStyle;
      overlayChanged = true;
    }
    if (typeof patch?.cursorColor === "string" && ALLOWED_CURSOR_COLORS.includes(patch.cursorColor)) {
      clean.cursorColor = patch.cursorColor;
      overlayConfig.cursorColor = patch.cursorColor;
      overlayChanged = true;
    }
    if (typeof patch?.cursorSize === "string" && ALLOWED_CURSOR_SIZES.includes(patch.cursorSize)) {
      clean.cursorSize = patch.cursorSize;
      overlayConfig.cursorSize = patch.cursorSize;
      overlayChanged = true;
    }
    if (typeof patch?.showClickRipple === "boolean") {
      clean.showClickRipple = patch.showClickRipple;
      overlayConfig.showClickRipple = patch.showClickRipple;
      overlayChanged = true;
    }
    if (typeof patch?.showActionLabel === "boolean") {
      clean.showActionLabel = patch.showActionLabel;
      overlayConfig.showActionLabel = patch.showActionLabel;
      overlayChanged = true;
    }
    if (typeof patch?.screenBorderGlow === "string" && ALLOWED_BORDER_GLOWS.includes(patch.screenBorderGlow)) {
      clean.screenBorderGlow = patch.screenBorderGlow;
      overlayConfig.screenBorderGlow = patch.screenBorderGlow;
      overlayChanged = true;
    }
    if (overlayChanged) {
      overlayController.syncOverlayConfig();
      overlayController.syncOverlayActivity();
    }
    if (typeof patch?.plannerApiKey === "string" && patch.plannerApiKey.trim()) {
      await keyStore.savePlannerKey(patch.plannerApiKey);
    }
    const preferences = await mem.setPreferences(clean);
    if (privacyChanged) {
      void syncPrivacyToNative(getNativeBridge(), preferences);
    }
    const hasPlannerKey = Boolean(await readOptionalKey(PLANNER_KEY_FILE));
    return { preferences, hasPlannerKey };
  });
  ipcMain.handle("memory:clear", async (event) => {
    assertTrustedSender(event);
    clearLocalConversationHistory();
    const mem = getContextMemory();
    return mem ? mem.clear() : { cleared: false };
  });
  ipcMain.handle("window:set-mode", (event, mode) => {
    assertTrustedSender(event);
    return setWindowMode(mode);
  });
  ipcMain.on("session:audio", (event, payload) => {
    try {
      assertTrustedSender(event);
      if (localVoiceSession.isActive()) {
        localVoiceSession.onAudioChunk(payload);
        return;
      }
      liveSessionController.enqueueAudioChunk(payload);
    } catch (error) {
      liveSessionController.failSession(error);
    }
  });
  ipcMain.on("session:vad", (event, payload) => {
    try {
      assertTrustedSender(event);
      const speaking = Boolean(payload?.speaking);
      localVadSpeaking = speaking;
      if (localVoiceSession.isActive()) {
        void localVoiceSession.onVadEvent({ speaking });
      }
    } catch {}
  });
  ipcMain.handle("mcp:list-servers", async (event) => {
    assertTrustedSender(event);
    const mcp = getMcpClient();
    const servers = mcp ? await mcp.listServers() : [];
    return { servers, presets: MCP_PRESETS };
  });
  ipcMain.handle("mcp:save-servers", async (event, servers) => {
    assertTrustedSender(event);
    const mcp = getMcpClient();
    if (!mcp) throw new Error("MCP istemcisi başlatılamadı.");
    await mcp.saveConfig(servers);
    return { servers: await mcp.listServers() };
  });
  ipcMain.handle("mcp:connect", async (event, id) => {
    assertTrustedSender(event);
    const mcp = getMcpClient();
    if (!mcp) throw new Error("MCP istemcisi başlatılamadı.");
    return mcp.connectServer(String(id || ""));
  });
  ipcMain.handle("mcp:disconnect", async (event, id) => {
    assertTrustedSender(event);
    const mcp = getMcpClient();
    if (!mcp) return { disconnected: false };
    return mcp.disconnectServer(String(id || ""));
  });
  ipcMain.handle("mcp:list-tools", async (event, serverId) => {
    assertTrustedSender(event);
    const mcp = getMcpClient();
    const tools = mcp ? await mcp.listTools(serverId ? String(serverId) : undefined) : [];
    return { tools };
  });
  ipcMain.handle("routines:get", async (event) => {
    assertTrustedSender(event);
    const store = getRoutineStore();
    if (!store) return { markdown: "", routines: [], filePath: "" };
    const loaded = await store.load({ force: true });
    return { ...loaded, filePath: store.getPath() };
  });
  ipcMain.handle("routines:save", async (event, markdown) => {
    assertTrustedSender(event);
    const store = getRoutineStore();
    if (!store) throw new Error("Rutin deposu kullanılamıyor.");
    const saved = await store.save(markdown);
    return { ...saved, filePath: store.getPath() };
  });
  ipcMain.handle("routines:run", async (event, name) => {
    assertTrustedSender(event);
    const store = getRoutineStore();
    if (!store) throw new Error("Rutin deposu kullanılamıyor.");
    const { routines } = await store.load({ force: true });
    const target = routines.find((r) => r.name === name);
    if (!target) throw new Error(`Rutin bulunamadı: ${name}`);
    const [plannerApiKey, geminiApiKey] = await Promise.all([
      readOptionalKey(PLANNER_KEY_FILE),
      activeApiKey ? Promise.resolve(activeApiKey) : readOptionalKey(KEY_FILE)
    ]);
    const res = await executeRoutine(target, {
      executeParsedIntent,
      nativeBridge: getNativeBridge(),
      browserBridge: getBrowserBridge(),
      contextMemory: getContextMemory(),
      clipboard,
      shell,
      executionMode,
      mcpClient: getMcpClient(),
      secrets: [activeApiKey, plannerApiKey, geminiApiKey].filter(Boolean),
      confirmAction: ({ action, reason }) => approvalGate.request({ action, reason }),
      logActivity
    });
    recordSessionAction("routine", res.reply, res.ok !== false);
    return res;
  });
  ipcMain.handle("routines:open-file", async (event) => {
    assertTrustedSender(event);
    const store = getRoutineStore();
    if (!store) throw new Error("Rutin deposu kullanılamıyor.");
    await store.ensureStarterFile();
    await shell.openPath(store.getPath());
    return { opened: true, filePath: store.getPath() };
  });
  ipcMain.handle("stt:detect", async (event) => {
    assertTrustedSender(event);
    const mem = getContextMemory();
    const prefs = mem ? await mem.getPreferences().catch(() => ({})) : {};
    return {
      backends: detectLocalSttBackends({
        binaryOverride: prefs.localSttBinary || "",
        modelOverride: prefs.localSttModel || "",
        endpointOverride: prefs.localSttEndpoint || ""
      })
    };
  });
  ipcMain.handle("doctor:run", async (event) => {
    assertTrustedSender(event);
    const mem = getContextMemory();
    const prefs = mem ? await mem.getPreferences().catch(() => ({})) : {};
    const [hasGeminiKey, hasPlannerKey, mcpServers, routinesData] = await Promise.all([
      keyStore.hasApiKey(),
      keyStore.hasPlannerKey(),
      getMcpClient()?.listServers().catch(() => []) || Promise.resolve([]),
      getRoutineStore()?.load().catch(() => ({ routines: [] })) || Promise.resolve({ routines: [] })
    ]);
    const report = await runDoctor({
      nativeBridge: getNativeBridge(),
      hasGeminiKey,
      hasPlannerKey,
      preferences: prefs,
      mcpServers,
      routinesCount: routinesData.routines.length
    });
    return { ...report, formatted: formatDoctorReport(report) };
  });
  ipcMain.handle("trajectory:get", async (event, max) => {
    assertTrustedSender(event);
    return { entries: trajectoryLog.list(max) };
  });
  ipcMain.handle("trajectory:clear", async (event) => {
    assertTrustedSender(event);
    trajectoryLog.clear();
    return { cleared: true };
  });
  ipcMain.handle("presets:local-models", async (event) => {
    assertTrustedSender(event);
    return { presets: LOCAL_MODEL_PRESETS };
  });
  ipcMain.handle("status:copy-report", async (event) => {
    assertTrustedSender(event);
    const mem = getContextMemory();
    const prefs = mem ? await mem.getPreferences().catch(() => ({})) : {};
    const report = trajectoryLog.formatStatusReport({
      appVersion: typeof app?.getVersion === "function" ? app.getVersion() : "0.2.0",
      executionMode,
      voiceEngine: prefs.voiceEngine || "gemini-live",
      provider: prefs.plannerProvider || "none",
      model: prefs.plannerModel || "",
      connectionState,
      lastHeard: lastHeardText,
      lastHeardAt,
      lastReply: lastAssistantReply
    });
    clipboard.writeText(report);
    return { copied: true, report };
  });
  ipcMain.handle("update:status", (event) => {
    assertTrustedSender(event);
    return updater.getStatus();
  });
  ipcMain.handle("update:check", (event) => {
    assertTrustedSender(event);
    return updater.check();
  });
  ipcMain.handle("update:install", (event) => {
    assertTrustedSender(event);
    return updater.downloadAndInstall();
  });
  ipcMain.handle("update:open-release", (event) => {
    assertTrustedSender(event);
    return updater.openReleasePage();
  });
}

app.whenReady().then(async () => {
  if (process.platform === "win32" && typeof app.setAppUserModelId === "function") {
    app.setAppUserModelId("com.amilsalih.pusuladive");
  }
  const mem = getContextMemory();
  if (mem) {
    try {
      const savedPrefs = await mem.getPreferences();
      if (savedPrefs?.executionMode) {
        try { executionMode = normalizeExecutionMode(savedPrefs.executionMode); } catch {}
      }
      if (ALLOWED_NOTCH_POSITIONS.includes(savedPrefs?.notchPosition)) {
        notchPosition = savedPrefs.notchPosition;
      }
      privacyShieldEnabled = savedPrefs?.privacyShieldEnabled !== false;
      localVadHoldEnabled = savedPrefs?.localVadHoldEnabled !== false;
      overlayConfig = {
        cursorStyle: ALLOWED_CURSOR_STYLES.includes(savedPrefs?.cursorStyle) ? savedPrefs.cursorStyle : "compass",
        cursorColor: ALLOWED_CURSOR_COLORS.includes(savedPrefs?.cursorColor) ? savedPrefs.cursorColor : "prussian",
        cursorSize: ALLOWED_CURSOR_SIZES.includes(savedPrefs?.cursorSize) ? savedPrefs.cursorSize : "medium",
        showClickRipple: typeof savedPrefs?.showClickRipple === "boolean" ? savedPrefs.showClickRipple : true,
        showActionLabel: typeof savedPrefs?.showActionLabel === "boolean" ? savedPrefs.showActionLabel : true,
        screenBorderGlow: ALLOWED_BORDER_GLOWS.includes(savedPrefs?.screenBorderGlow) ? savedPrefs.screenBorderGlow : "subtle"
      };
    } catch {}
  }
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === "media");
  });
  registerIpcHandlers();
  windowTray.createWindow();
  overlayController.createOverlayWindow();
  for (const eventName of ["display-added", "display-removed", "display-metrics-changed"]) {
    try { screen.on?.(eventName, overlayController.syncOverlayBounds); } catch {}
  }
  windowTray.createTray();
  const browserBridgeInstance = getBrowserBridge();
  void browserBridgeInstance.start().catch((error) => {
    broadcast("app:notice", { message: `Tarayıcı köprüsü başlatılamadı: ${keyStore.publicError(error)}` });
  });
  const bridge = getNativeBridge();
  if (bridge) {
    void bridge.ping().catch(() => {});
    void syncKnownFoldersFromBridge(bridge);
    if (mem) {
      void mem.getPreferences().then((p) => syncPrivacyToNative(bridge, p)).catch(() => {});
    }
  }
  void getRoutineStore()?.ensureStarterFile().catch(() => {});
  warmStartAppsCache();
  void liveSessionController.getGenAiModule().catch(() => {});
  if (!globalShortcut.register("Control+Shift+F12", () => {
    void stopSession("Acil durdurma kısayoluyla oturum kapatıldı.").catch(() => {});
  })) {
    broadcast("app:notice", {
      message: "Acil durdurma kısayolu kaydedilemedi. Oturumu uygulamadaki Durdur düğmesinden kapat."
    });
  }
  globalShortcut.register("Control+Alt+M", () => broadcast("session:toggle-requested", {}));
  globalShortcut.register("Control+Alt+X", () => {
    const res = overlayController.clearAllScreenAnnotations();
    if (res.clearedCount > 0) broadcast("app:notice", { message: `${res.clearedCount} ekran işareti temizlendi.` });
  });
});

let quitCleanupDone = false;
app.on("will-quit", (event) => {
  if (quitCleanupDone) return;
  quitCleanupDone = true;
  globalShortcut.unregisterAll();
  windowTray.destroyTray();
  const tasks = [];
  if (contextMemory) tasks.push(contextMemory.flush().catch(() => {}));
  if (mcpClientManager) tasks.push(mcpClientManager.disconnectAll().catch(() => {}));
  if (nativeBridge) tasks.push(nativeBridge.stop().catch(() => {}));
  if (browserBridge) tasks.push(browserBridge.stop().catch(() => {}));
  if (liveSession || localVoiceSession.isActive()) tasks.push(stopSession("Uygulama kapatıldı.").catch(() => {}));
  if (tasks.length > 0 && typeof event?.preventDefault === "function") {
    event.preventDefault();
    const timeout = new Promise((resolve) => setTimeout(resolve, 1200));
    void Promise.race([Promise.allSettled(tasks), timeout]).finally(() => app.quit());
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

if (typeof module === "object" && module) {
  module.exports = {
    SCREEN_FEED_MAX_WIDTH,
    SCREEN_FEED_QUALITY,
    apiKeyAvailable: () => apiKeyAvailable,
    approvalKeysFor,
    beginComputerAction,
    framesDiffer,
    handleLiveMessage,
    handleLiveToolCall,
    openLiveConnection,
    setComputerControlState,
    showActionFocus,
    showFocusRing,
    stopLiveScreenFeed,
    waitForVisualChange
  };
}
