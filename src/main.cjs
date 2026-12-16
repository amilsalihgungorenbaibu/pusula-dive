const { app, BrowserWindow, clipboard, desktopCapturer, globalShortcut, ipcMain, Menu, nativeImage, safeStorage, screen, session, shell, Tray } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL, URL: NodeURL } = require("node:url");
const { createHash, randomUUID } = require("node:crypto");
const { createLiveConfig, normalizeApiKey } = require("./core/session-config.cjs");
const { createLiveScreenFeed } = require("./core/live-screen-feed.cjs");
const { openWindowsApp } = require("./core/windows-apps.cjs");
const { runShellCommand } = require("./core/shell-runner.cjs");
const { executeClipboardAction, listOpenWindows, manageWindow, matchWindow } = require("./core/system-tools.cjs");
const { executeFileAction } = require("./core/file-tools.cjs");
const { createNativeBridge } = require("./core/native-bridge.cjs");
const { createContextMemory } = require("./core/context-memory.cjs");
const { PROVIDER_PRESETS, askPlanner, discoverLocalLlms } = require("./core/planner-provider.cjs");
const { runLocalCommand } = require("./core/local-agent.cjs");
const { findAndAct } = require("./core/uia-find.cjs");
const {
  checkModePolicy,
  createApprovalGate,
  createRepeatGuard,
  normalizeExecutionMode,
  semanticActionKey,
  summarizeAction
} = require("./core/execution-guard.cjs");
const { createChoiceGate, matchApproval, matchChoice } = require("./core/voice-intent.cjs");
const { createRuntimeMetrics } = require("./core/live-metrics.cjs");
const { createLiveToolQueue } = require("./core/live-tool-queue.cjs");
const { createReconnectPolicy, isFatalCloseEvent } = require("./core/live-reconnect.cjs");
const { createSessionStateMachine } = require("./core/live-session-state.cjs");
const { sendComputerControlContextUpdate } = require("./core/live-context.cjs");

const PLANNER_KEY_FILE = "planner-api-key.bin";
const MEMORY_FILE = "context-memory.json";
const {
  executeDesktopAction,
  isConsequentialComputerAction,
  isCursorFreeAction,
  normalizeComputerToolCall
} = require("./core/computer-actions.cjs");

const KEY_FILE = "gemini-api-key.bin";
const MAX_BATCH_CALLS = 6;
const MAX_AUDIO_BYTES = 16_000;
const MAX_AUDIO_QUEUE = 40;
const ALLOWED_LIVE_VOICES = Object.freeze(["Kore", "Puck", "Aoede", "Charon", "Fenrir"]);
const SCREEN_LOOK_INTERVAL_MS = 1000;
const SCREEN_FRAME_MAX_BYTES = 1_000_000;
const SCREEN_CAPTURE_MAX_WIDTH = 1024;
const COMPUTER_FRAME_MAX_AGE_MS = 10_000;
const SCREEN_FEED_INTERVAL_MS = 1000;
const SCREEN_FEED_ACTIVE_INTERVAL_MS = 200;
const SCREEN_FEED_MAX_WIDTH = 768;
const SCREEN_FEED_QUALITY = 48;
const SCREEN_FEED_NOTICE_INTERVAL_MS = 10_000;
const APPROVAL_REPLAY_WINDOW_MS = 5_000;

const runtimeMetrics = createRuntimeMetrics();

function snapshotMetrics() {
  return runtimeMetrics.snapshot();
}
const TRUSTED_PAGE = pathToFileURL(path.join(__dirname, "index.html")).href;
const APP_ICON_PATH = path.join(__dirname, "assets", process.platform === "win32" ? "mursid-icon.ico" : "mursid-icon.png");
const TRAY_ICON_PATH = path.join(__dirname, "assets", process.platform === "win32" ? "mursid-icon.ico" : "mursid-tray.png");

let mainWindow;
let overlayWindow;
let selectedMonitorId = "";
let tray;
let liveSession;
let genAiModulePromise;
let connectionState = "idle";
let audioQueue = [];
let drainingAudio = false;
let apiKeyAvailable = false;
let activeApiKey = "";
let liveClient;
let sessionResumeHandle;
let sessionGeneration = 0;
let reconnectTimer;
let stabilityTimer;
const reconnectPolicy = createReconnectPolicy();
const sessionStateMachine = createSessionStateMachine({ initial: "idle" });
let shouldReconnect = false;
let sessionHasConnected = false;
let lastScreenFrameAt = 0;
let screenLookInFlight = false;
let computerControlEnabled = false;
let lastComputerFrame;
let liveScreenFeed;
let lastScreenFeedNoticeAt = 0;
let computerActionInFlight = false;
let computerActionGeneration = 0;
let currentPreflight;
let activeActionAbortController;
let actionApprovalHandler;
let executionMode = "auto";
const recentApprovalOutcomes = new Map();
const repeatGuard = createRepeatGuard();
const approvalGate = createApprovalGate({
  onRequest: (payload) => {
    beginVoiceDecision();
    broadcast("approval:request", payload);
    if (mainWindow && !mainWindow.isDestroyed() && windowMode !== "expanded") {
      try { setWindowMode("approval"); } catch {}
    }
  },
  onClear: (payload) => {
    endVoiceDecision();
    broadcast("approval:clear", payload);
    if (mainWindow && !mainWindow.isDestroyed() && windowMode === "approval") {
      try { setWindowMode("compact"); } catch {}
    }
  }
});
const choiceGate = createChoiceGate({
  onRequest: (payload) => {
    beginVoiceDecision();
    broadcast("choice:request", payload);
    if (mainWindow && !mainWindow.isDestroyed() && windowMode !== "expanded") {
      try { setWindowMode("choice"); } catch {}
    }
  },
  onClear: (payload) => {
    endVoiceDecision();
    broadcast("choice:clear", payload);
    if (mainWindow && !mainWindow.isDestroyed() && windowMode === "choice") {
      try { setWindowMode("compact"); } catch {}
    }
  }
});
let voiceDecisionBuffer = "";
let voiceDecisionActive = false;

function beginVoiceDecision() {
  voiceDecisionBuffer = "";
  voiceDecisionActive = true;
  const bind = (accelerator, handler) => { try { globalShortcut.register(accelerator, handler); } catch {} };
  bind("Control+Alt+Y", () => resolveVoiceDecision({ approve: true }));
  bind("Control+Alt+N", () => resolveVoiceDecision({ approve: false }));
  for (let i = 1; i <= 4; i++) bind(`Control+Alt+${i}`, () => resolveVoiceDecision({ choice: i - 1 }));
}

function endVoiceDecision() {
  if (approvalGate.hasPending() || choiceGate.hasPending()) return;
  voiceDecisionActive = false;
  voiceDecisionBuffer = "";
  for (const key of ["Y", "N", "1", "2", "3", "4"]) {
    try { globalShortcut.unregister(`Control+Alt+${key}`); } catch {}
  }
}

function resolveVoiceDecision({ approve, choice }) {
  if (choiceGate.hasPending() && Number.isInteger(choice)) {
    choiceGate.respond(choiceGate.pendingId(), choice);
  } else if (approvalGate.hasPending() && typeof approve === "boolean") {
    approvalGate.respond(approvalGate.pendingId(), approve);
  }
}

function handleVoiceDecisionText(text) {
  if (!voiceDecisionActive || !text) return;
  voiceDecisionBuffer = `${voiceDecisionBuffer} ${text}`.slice(-200);
  if (choiceGate.hasPending()) {
    const index = matchChoice(voiceDecisionBuffer, choiceGate.pendingOptions());
    if (index !== undefined) resolveVoiceDecision({ choice: index });
    else if (matchApproval(voiceDecisionBuffer) === false) choiceGate.cancelAll("Kullanıcı vazgeçti.");
  } else if (approvalGate.hasPending()) {
    const verdict = matchApproval(voiceDecisionBuffer);
    if (typeof verdict === "boolean") resolveVoiceDecision({ approve: verdict });
  }
}
let nativeBridge;
let contextMemory;
let desktopRobot;
let sessionRecentActions = [];

function getGenAiModule() {
  if (!genAiModulePromise) {
    genAiModulePromise = import("@google/genai").catch((err) => {
      genAiModulePromise = undefined;
      throw err;
    });
  }
  return genAiModulePromise;
}

function frameToBase64(frame) {
  if (!frame) return "";
  if (typeof frame.jpegBase64 === "string" && frame.jpegBase64.length > 0) return frame.jpegBase64;
  if (frame.jpeg) return frame.jpeg.toString("base64");
  return "";
}

function framesDiffer(current, previous) {
  const hasImages = (frame) => Boolean(frame?.jpegBase64 || frame?.jpeg?.length);
  if (current?.pixelHash && previous?.pixelHash && current.pixelHash !== previous.pixelHash) return true;
  if (hasImages(current) && hasImages(previous) && current.fingerprint && previous.fingerprint) {
    return current.fingerprint !== previous.fingerprint;
  }
  if (current?.pixelHash && previous?.pixelHash) return false;
  return current?.fingerprint !== previous?.fingerprint;
}

function recordSessionAction(tool, summary, ok = true) {
  const entry = { at: Date.now(), tool, summary: String(summary || "").slice(0, 140), ok: Boolean(ok) };
  sessionRecentActions.push(entry);
  if (sessionRecentActions.length > 8) sessionRecentActions = sessionRecentActions.slice(-8);
  const mem = getContextMemory();
  if (mem) void mem.recordRecent({ tool, summary: entry.summary }).catch(() => {});
}

async function getForegroundWindowSummary(bridge) {
  if (!bridge) return undefined;
  if (typeof bridge.getActiveWindow === "function") {
    try {
      const fg = await bridge.getActiveWindow();
      if (!fg) return undefined;
      return { hwnd: fg.hwnd, processName: fg.processName, title: fg.title };
    } catch {
      return undefined;
    }
  }
  if (typeof bridge.listWindows !== "function") return undefined;
  try {
    const windows = await listOpenWindows({ nativeBridge: bridge });
    const fg = windows.find((w) => w.isForeground);
    if (!fg) return undefined;
    return { hwnd: fg.hwnd, processName: fg.processName, title: fg.title };
  } catch {
    return undefined;
  }
}

async function waitForAppWindow(appName, bridge, { canProceed, attempts = 4, delayMs = 90 } = {}) {
  if (!bridge || typeof bridge.listWindows !== "function") return undefined;
  for (let i = 0; i < attempts; i++) {
    if (typeof canProceed === "function" && !canProceed()) return undefined;
    try {
      const windows = await listOpenWindows({ nativeBridge: bridge });
      const win = matchWindow(windows, { target: appName });
      if (win) return win;
    } catch {}
    if (i + 1 < attempts) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return undefined;
}

function needsPostActionVisualVerify(action) {
  if (!action) return false;
  if (action.type === "open_url" || action.type === "open_application") return true;
  if (action.type === "manage_window") return action.action !== "minimize";
  if (action.type === "uia_action" || action.type === "uia_find_and_act") return action.action !== "focus";
  if (action.type === "scroll_window") return true;
  if (action.type === "browser_tabs") return action.action !== "list";
  return false;
}

function getContextMemory() {
  if (!contextMemory && typeof app?.getPath === "function") {
    contextMemory = createContextMemory(path.join(app.getPath("userData"), MEMORY_FILE));
  }
  return contextMemory;
}
let windowMode = "compact";
let computerControlManuallyDisabled = false;

function logActivity(entry) {
  broadcast("activity:log", {
    at: Date.now(),
    ...entry
  });
}

function setExecutionMode(mode, { persist = true } = {}) {
  executionMode = normalizeExecutionMode(mode);
  repeatGuard.reset();
  broadcast("execution:mode", { mode: executionMode });
  updateTrayMenu();
  if (persist) {
    const mem = getContextMemory();
    if (mem) void mem.setPreferences({ executionMode }).catch(() => {});
  }
  return { mode: executionMode };
}

async function requestActionApproval({ sessionId, call, action, reason }) {
  const previous = recentApprovalOutcome(action);
  if (previous?.approved === false) return false;
  if (previous?.approved) return true;
  if (typeof actionApprovalHandler === "function") {
    return actionApprovalHandler({ sessionId, call, action, reason });
  }
  return approvalGate.request({ action, reason });
}

function requiresLocalApproval(action) {
  return Boolean(action && (
    action.requiresConfirmation ||
    (action.type === "manage_window" && action.action === "close") ||
    (action.type === "file_action" && action.action === "trash") ||
    (["uia_action", "uia_find_and_act"].includes(action.type) && isConsequentialComputerAction(action))
  ));
}

function rememberApprovalOutcome(action, outcome) {
  const key = semanticActionKey(action);
  recentApprovalOutcomes.set(key, { ...outcome, at: Date.now() });
  if (recentApprovalOutcomes.size > 32) {
    const oldest = recentApprovalOutcomes.keys().next().value;
    if (oldest !== undefined) recentApprovalOutcomes.delete(oldest);
  }
}

function recentApprovalOutcome(action) {
  const key = semanticActionKey(action);
  const entry = recentApprovalOutcomes.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.at > APPROVAL_REPLAY_WINDOW_MS) {
    recentApprovalOutcomes.delete(key);
    return undefined;
  }
  return entry;
}

function broadcast(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function overlayBoundsFromDisplays() {
  const displays = typeof screen.getAllDisplays === "function" ? screen.getAllDisplays() : [];
  if (!displays.length) return null;
  const left = Math.min(...displays.map((display) => display.bounds.x));
  const top = Math.min(...displays.map((display) => display.bounds.y));
  const right = Math.max(...displays.map((display) => display.bounds.x + display.bounds.width));
  const bottom = Math.max(...displays.map((display) => display.bounds.y + display.bounds.height));
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

function createOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) return overlayWindow;
  const bounds = overlayBoundsFromDisplays();
  if (!bounds || typeof BrowserWindow !== "function") return undefined;
  try {
    overlayWindow = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      enableLargerThanScreen: true,
      fullscreenable: false,
      acceptFirstMouse: false,
      webPreferences: {
        preload: path.join(__dirname, "overlay-preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    });
    overlayWindow.setIgnoreMouseEvents?.(true);
    overlayWindow.setAlwaysOnTop?.(true, "screen-saver");
    overlayWindow.setContentProtection?.(true);
    overlayWindow.loadFile(path.join(__dirname, "overlay.html"));
    overlayWindow.once("ready-to-show", () => { overlayWindow?.showInactive?.(); });
    overlayWindow.on("closed", () => { overlayWindow = undefined; });
  } catch {
    overlayWindow = undefined;
  }
  return overlayWindow;
}

function syncOverlayBounds() {
  if (!overlayWindow || overlayWindow.isDestroyed?.()) return;
  const bounds = overlayBoundsFromDisplays();
  if (!bounds) return;
  try { overlayWindow.setBounds(bounds); } catch {}
}

function showFocusRing({ x, y, width = 72, height = 72, label = "", durationMs = 950 } = {}) {
  if (!overlayWindow || overlayWindow.isDestroyed?.()) return;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  try {
    const bounds = overlayBoundsFromDisplays();
    if (!bounds) return;
    const toDip = (px, py) => {
      if (typeof screen.screenToDipPoint === "function") {
        try { return screen.screenToDipPoint({ x: px, y: py }); } catch {}
      }
      return { x: px, y: py };
    };
    const p1 = toDip(Math.round(x), Math.round(y));
    const p2 = toDip(Math.round(x + width), Math.round(y + height));
    overlayWindow.webContents.send("overlay:focus", {
      x: p1.x - bounds.x,
      y: p1.y - bounds.y,
      width: Math.max(12, p2.x - p1.x),
      height: Math.max(12, p2.y - p1.y),
      label,
      durationMs
    });
  } catch {}
}

function showActionFocus(action, execution, result, screenSize) {
  try {
    if (action?.type === "click" && execution && Number.isFinite(execution.x)) {
      showFocusRing({ x: execution.x - 38, y: execution.y - 38, label: "Tıklama" });
      return;
    }
    if (action?.type === "drag" && execution?.from && execution?.to) {
      const x = Math.min(execution.from.x, execution.to.x);
      const y = Math.min(execution.from.y, execution.to.y);
      showFocusRing({
        x,
        y,
        width: Math.abs(execution.to.x - execution.from.x),
        height: Math.abs(execution.to.y - execution.from.y),
        label: "Sürükleme"
      });
      return;
    }
    if (result && Number.isFinite(result.cx) && Number.isFinite(result.cy) && screenSize) {
      const originX = Number.isFinite(lastComputerFrame?.originX) ? lastComputerFrame.originX : 0;
      const originY = Number.isFinite(lastComputerFrame?.originY) ? lastComputerFrame.originY : 0;
      const px = originX + Math.round((result.cx / 1000) * (screenSize.width - 1));
      const py = originY + Math.round((result.cy / 1000) * (screenSize.height - 1));
      showFocusRing({ x: px - 34, y: py - 34, width: 68, height: 68, label: "UIA hedefi" });
    }
  } catch {}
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

function setConnectionState(state, message = "") {
  sessionStateMachine.transition(state);
  connectionState = state;
  broadcast("session:state", { state, message });
  updateTrayMenu();
}

function getNativeBridge() {
  if (nativeBridge) return nativeBridge;
  const bridge = createNativeBridge();
  if (!bridge.isAvailable()) return undefined;
  bridge.on("emergency_stop", () => {
    if (activeActionAbortController) activeActionAbortController.abort();
    if (liveSession) {
      broadcast("session:stop-requested");
      void stopSession("Acil durdurma (çift Esc) ile oturum kapatıldı.").catch(() => {});
    }
  });
  bridge.on("user_takeover", ({ reason }) => {
    if (activeActionAbortController) activeActionAbortController.abort();
    broadcast("app:notice", {
      message: `Kullanıcı müdahalesi algılandı (${reason === "keyboard" ? "klavye" : "fare"}); fiziksel adım durduruldu.`
    });
  });
  nativeBridge = bridge;
  return nativeBridge;
}

function getDesktopRobot() {
  if (desktopRobot) return desktopRobot;
  if (process.platform !== "win32") {
    throw new Error("Bilgisayar kontrolü şu anda yalnızca Windows'ta kullanılabilir.");
  }
  throw new Error("Fare ve klavye girişi için yerel motor gerekli. 'npm run build:native' çalıştırıp uygulamayı yeniden başlat.");
}

async function getPrimaryScreenSize() {
  if (desktopRobot) {
    return desktopRobot.getScreenSize();
  }
  const bridge = getNativeBridge();
  if (bridge) {
    try {
      const info = await bridge.getMonitors();
      const primary = info.monitors?.find((m) => m.primary) || info.monitors?.[0];
      if (primary) return { width: primary.width, height: primary.height };
    } catch {}
  }
  const bounds = screen.getPrimaryDisplay?.()?.bounds;
  if (bounds && bounds.width > 0 && bounds.height > 0) {
    return { width: bounds.width, height: bounds.height };
  }
  return getDesktopRobot().getScreenSize();
}

async function getTargetScreenSize() {
  if (desktopRobot) return desktopRobot.getScreenSize();
  const monitor = await getSelectedMonitor();
  if (monitor && !monitor.primary) {
    return { width: monitor.width, height: monitor.height, x: monitor.x, y: monitor.y };
  }
  return getPrimaryScreenSize();
}

async function getMonitorBySourceId(sourceId) {
  if (typeof sourceId !== "string" || !sourceId.startsWith("monitor:")) return null;
  const bridge = getNativeBridge();
  if (!bridge) return null;
  const index = Number(sourceId.slice("monitor:".length));
  if (!Number.isInteger(index)) return null;
  try {
    const info = await bridge.getMonitors();
    return Array.isArray(info?.monitors) ? info.monitors.find((monitor) => monitor.index === index) || null : null;
  } catch {
    return null;
  }
}

async function getSelectedMonitor() {
  if (!selectedMonitorId) return null;
  return getMonitorBySourceId(selectedMonitorId);
}

async function capturePrimaryScreen({ skipHash, maxWidth = SCREEN_CAPTURE_MAX_WIDTH, quality = 55 } = {}) {
  if (!desktopRobot) {
    const bridge = getNativeBridge();
    if (bridge) {
      const monitor = await getSelectedMonitor();
      const targetMonitor = monitor && !monitor.primary ? monitor : null;
      const shot = await bridge.capture({
        ...(targetMonitor
          ? { mode: "region", x: targetMonitor.x, y: targetMonitor.y, w: targetMonitor.width, h: targetMonitor.height }
          : { mode: "screen" }),
        maxWidth,
        quality,
        ...(skipHash ? { skipHash } : {})
      });
      runtimeMetrics.recordCapture(shot.captureMs);
      const originX = Number.isFinite(shot.srcX) ? shot.srcX : 0;
      const originY = Number.isFinite(shot.srcY) ? shot.srcY : 0;
      if (shot.unchanged === true) {
        return {
          unchanged: true,
          screenSize: { width: shot.srcWidth, height: shot.srcHeight },
          pixelHash: shot.pixelHash,
          fingerprint: shot.fingerprint || shot.pixelHash,
          activeWindow: shot.activeWindow,
          originX,
          originY
        };
      }
      const b64 = shot.jpegBase64 || "";
      const approxBytes = Math.floor((b64.length * 3) / 4);
      if (approxBytes > SCREEN_FRAME_MAX_BYTES) {
        throw new Error("Ekran karesi güvenli aktarım sınırını aştı.");
      }
      return {
        unchanged: false,
        jpegBase64: b64,
        screenSize: { width: shot.srcWidth, height: shot.srcHeight },
        pixelHash: shot.pixelHash,
        fingerprint: shot.fingerprint || shot.pixelHash,
        activeWindow: shot.activeWindow,
        originX,
        originY
      };
    }
  }
  const screenSize = desktopRobot ? desktopRobot.getScreenSize() : await getPrimaryScreenSize();
  if (!Number.isInteger(screenSize.width) || !Number.isInteger(screenSize.height) ||
      screenSize.width < 1 || screenSize.height < 1) {
    throw new Error("Ana ekranın boyutu alınamadı.");
  }
  const primaryDisplayId = String(screen.getPrimaryDisplay().id);
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: SCREEN_CAPTURE_MAX_WIDTH, height: 640 }
  });
  const source = sources.find((candidate) => candidate.display_id === primaryDisplayId);
  if (!source || source.thumbnail.isEmpty()) {
    throw new Error("Ana ekrandan görüntü alınamadı.");
  }
  const jpeg = source.thumbnail.toJPEG(55);
  if (jpeg.byteLength > SCREEN_FRAME_MAX_BYTES) {
    throw new Error("Ekran karesi güvenli aktarım sınırını aştı.");
  }
  return {
    jpeg,
    screenSize,
    fingerprint: createHash("sha256").update(jpeg).digest("hex")
  };
}

function stopLiveScreenFeed() {
  liveScreenFeed?.stop();
  liveScreenFeed = undefined;
  lastComputerFrame = undefined;
  broadcast("screen:feed-state", { active: false });
}

function beginComputerAction() {
  computerActionGeneration++;
  computerActionInFlight = true;
}

function startLiveScreenFeed(sessionId) {
  stopLiveScreenFeed();
  lastScreenFeedNoticeAt = 0;
  liveScreenFeed = createLiveScreenFeed({
    intervalMs: SCREEN_FEED_INTERVAL_MS,
    activeIntervalMs: SCREEN_FEED_ACTIVE_INTERVAL_MS,
    captureFrame: async () => {
      if (!computerControlEnabled || liveSession?.id !== sessionId) {
        throw new Error("Canlı ekran akışı durduruldu.");
      }
      const generation = computerActionGeneration;
      const frame = await capturePrimaryScreen({
        skipHash: lastComputerFrame?.pixelHash,
        maxWidth: SCREEN_FEED_MAX_WIDTH,
        quality: SCREEN_FEED_QUALITY
      });
      if (generation !== computerActionGeneration ||
          !computerControlEnabled || liveSession?.id !== sessionId) return null;
      return { ...frame, captureGeneration: generation };
    },
    sendFrame: async (frame) => {
      const current = liveSession;
      if (!computerControlEnabled || current?.id !== sessionId || !current.connection) {
        throw new Error("Gemini Live oturumu kapandı; ekran karesi gönderilmedi.");
      }
      if (frame.captureGeneration !== computerActionGeneration) return false;
      const data = frameToBase64(frame);
      if (!data) throw new Error("Ekran karesinde görüntü verisi yok.");
      await current.connection.sendRealtimeInput({
        video: { data, mimeType: "image/jpeg" }
      });
      runtimeMetrics.recordFrameSent();
    },
    onFrame: (frame) => {
      if (!computerControlEnabled || liveSession?.id !== sessionId ||
          frame.captureGeneration !== computerActionGeneration) return;
      if (frame.unchanged === true && lastComputerFrame?.sessionId === sessionId) {
        runtimeMetrics.recordFrameUnchanged();
        lastComputerFrame = {
          ...lastComputerFrame,
          at: Date.now(),
          ...(frame.activeWindow ? { activeWindow: frame.activeWindow } : {})
        };
        broadcast("screen:feed-state", { active: true });
        return;
      }
      lastComputerFrame = {
        ...frame,
        at: Date.now(),
        sessionId
      };
      broadcast("screen:feed-state", { active: true });
    },
    onError: (error) => {
      runtimeMetrics.recordFrameError();
      lastComputerFrame = undefined;
      broadcast("screen:feed-state", { active: false });
      const now = Date.now();
      if (now - lastScreenFeedNoticeAt < SCREEN_FEED_NOTICE_INTERVAL_MS) return;
      lastScreenFeedNoticeAt = now;
      broadcast("app:notice", {
        message: `Canlı ekran Gemini'ye aktarılamadı: ${publicError(error)}`
      });
    }
  });
  liveScreenFeed.start();
}

function sendLiveToolResponse(sessionId, call, response, parts) {
  const current = liveSession;
  if (current?.id !== sessionId || !current.connection || typeof call?.name !== "string") {
    return false;
  }
  const functionResponse = { name: call.name, response, scheduling: "WHEN_IDLE" };
  if (typeof call.id === "string" && call.id) functionResponse.id = call.id;
  if (parts?.length) functionResponse.parts = parts;
  try {
    current.connection.sendToolResponse({ functionResponses: [functionResponse] });
    return true;
  } catch {
    return false;
  }
}

function rejectLiveToolCall(sessionId, call, message) {
  const sent = sendLiveToolResponse(sessionId, call, { error: { message } });
  if (!sent) broadcast("app:notice", { message: `Gemini eylem yanıtını alamadı: ${message}` });
}

function setComputerControlState(enabled, { syncRemote = true } = {}) {
  computerControlEnabled = enabled;
  if (!enabled) {
    if (currentPreflight) currentPreflight.cancelled = true;
    if (activeActionAbortController) activeActionAbortController.abort();
    approvalGate.cancelAll("Bilgisayar kontrolü kapatıldı.");
    choiceGate.cancelAll("Bilgisayar kontrolü kapatıldı.");
    repeatGuard.reset();
    recentApprovalOutcomes.clear();
    stopLiveScreenFeed();
  } else if (liveSession?.connection && ["connected", "renewing"].includes(connectionState)) {
    startLiveScreenFeed(liveSession.id);
  }
  broadcast("computer:control-state", { enabled });
  if (syncRemote && liveSession?.connection) {
    sendComputerControlContextUpdate(liveSession.connection, enabled);
  }
}

async function handleLiveToolCall(sessionId, toolCall) {
  const calls = Array.isArray(toolCall?.functionCalls) ? toolCall.functionCalls : [];
  if (calls.length === 0) return;
  if (calls.length > MAX_BATCH_CALLS) {
    const responses = calls
      .filter((call) => typeof call?.name === "string")
      .map((call) => ({
        ...(typeof call.id === "string" && call.id ? { id: call.id } : {}),
        name: call.name,
        response: { error: { message: `Güvenlik için tek turda en fazla ${MAX_BATCH_CALLS} adım istenebilir.` } }
      }));
    if (responses.length && liveSession?.id === sessionId) {
      liveSession.connection.sendToolResponse({ functionResponses: responses });
    }
    return;
  }

  // DeskDive-inspired atomic batch pre-validation: reject malformed batches without partial side effects
  const normalized = [];
  let hasValidationError = false;
  for (const call of calls) {
    try {
      normalized.push({ call, action: normalizeComputerToolCall(call), error: undefined });
    } catch (error) {
      hasValidationError = true;
      normalized.push({ call, action: undefined, error: publicError(error) });
    }
  }
  if (hasValidationError) {
    const responses = normalized
      .filter(({ call }) => typeof call?.name === "string")
      .map(({ call, error }) => ({
        ...(typeof call.id === "string" && call.id ? { id: call.id } : {}),
        name: call.name,
        response: {
          error: {
            message: error || "Aynı turdaki başka bir araç çağrısı geçersiz olduğu için bu adım atlandı."
          }
        }
      }));
    if (responses.length && liveSession?.id === sessionId) {
      liveSession.connection.sendToolResponse({ functionResponses: responses });
    }
    return;
  }

  for (let i = 0; i < normalized.length; i++) {
    const { call, action } = normalized[i];
    const startedAt = Date.now();
    if (typeof call?.id === "string" && call.id) toolCallQueue.markActive(call.id);
    let ok;
    try {
      ok = await processSingleToolCall(sessionId, call, { isLastInBatch: i === normalized.length - 1, preNormalizedAction: action });
    } finally {
      if (typeof call?.id === "string" && call.id) toolCallQueue.markDone(call.id);
      runtimeMetrics.recordToolCall(Date.now() - startedAt);
      broadcastLatencyMetrics();
    }
    if (!ok && i + 1 < normalized.length) {
      for (let j = i + 1; j < normalized.length; j++) {
        rejectLiveToolCall(sessionId, normalized[j].call, "Önceki adım başarısız olduğu veya durdurulduğu için bu adım atlandı.");
      }
      return;
    }
  }
}

async function waitForVisualChange(prevFrame, { sessionId, maxWaitMs = 90, stepMs = 30, useAdaptive = false } = {}) {
  if (!useAdaptive) {
    if (maxWaitMs > 0) await new Promise((resolve) => setTimeout(resolve, maxWaitMs));
    if (!computerControlEnabled || liveSession?.id !== sessionId) return undefined;
    return capturePrimaryScreen();
  }
  const deadline = Date.now() + maxWaitMs;
  const prevPixelHash = prevFrame?.pixelHash;
  while (computerControlEnabled && liveSession?.id === sessionId) {
    await new Promise((resolve) => setTimeout(resolve, stepMs));
    if (!computerControlEnabled || liveSession?.id !== sessionId) return undefined;
    const shot = await capturePrimaryScreen({ skipHash: prevPixelHash });
    if (!shot.unchanged) return shot;
    if (Date.now() >= deadline) break;
  }
  if (!computerControlEnabled || liveSession?.id !== sessionId) return undefined;
  return capturePrimaryScreen();
}

async function processSingleToolCall(sessionId, call, { isLastInBatch = true, preNormalizedAction } = {}) {
  let action = preNormalizedAction;
  if (!action) {
    try {
      action = normalizeComputerToolCall(call);
    } catch (error) {
      rejectLiveToolCall(sessionId, call, publicError(error));
      return false;
    }
  }
  if (action.type === "stop_conversation") {
    try {
      sendLiveToolResponse(sessionId, call, { output: { stopping: true } });
    } finally {
      broadcast("session:stop-requested");
      await stopSession("Görüşme isteğin üzerine sonlandırıldı.");
    }
    return false;
  }
  if (action.type === "ask_choice") {
    if (!["connected", "renewing"].includes(connectionState)) {
      rejectLiveToolCall(sessionId, call, "Oturum açık değil.");
      return false;
    }
    const index = await choiceGate.request({ question: action.question, options: action.options });
    if (liveSession?.id !== sessionId) return false;
    sendLiveToolResponse(sessionId, call, index >= 0
      ? { output: { chosen: action.options[index], index: index + 1 } }
      : { output: { chosen: null, message: "Kullanıcı seçim yapmadı." } });
    return index >= 0;
  }
  if (!computerControlEnabled || !["connected", "renewing"].includes(connectionState)) {
    rejectLiveToolCall(sessionId, call, "Bilgisayar kontrolü kapalı.");
    return false;
  }
  if (computerActionInFlight) {
    rejectLiveToolCall(sessionId, call, "Önce devam eden bilgisayar eyleminin bitmesini bekle.");
    return false;
  }

  const policy = checkModePolicy(executionMode, action);
  if (!policy.allowed) {
    logActivity({ kind: policy.dryRun ? "guide" : "blocked", summary: summarizeAction(action), detail: policy.message });
    if (policy.dryRun) {
      sendLiveToolResponse(sessionId, call, {
        output: { executed: false, dryRun: true, mode: executionMode, preview: summarizeAction(action), message: policy.message }
      });
      broadcast("app:notice", { message: `Kılavuz önizleme: ${summarizeAction(action)}` });
      return true;
    }
    rejectLiveToolCall(sessionId, call, policy.message);
    return false;
  }

  const repeatCheck = repeatGuard.check(action);
  if (repeatCheck.blocked) {
    logActivity({ kind: "blocked", summary: summarizeAction(action), detail: repeatCheck.message });
    rejectLiveToolCall(sessionId, call, repeatCheck.message);
    return false;
  }

  if (action.type === "observe" || action.type === "wait") {
    let frame;
    beginComputerAction();
    try {
      if (action.type === "wait") {
        await new Promise((resolve) => setTimeout(resolve, action.seconds * 1000));
      }
      if (!computerControlEnabled || liveSession?.id !== sessionId) return false;
      frame = action.type === "observe" && lastComputerFrame?.sessionId === sessionId &&
          Date.now() - lastComputerFrame.at <= COMPUTER_FRAME_MAX_AGE_MS
        ? lastComputerFrame
        : await capturePrimaryScreen();
    } catch (error) {
      const message = publicError(error);
      rejectLiveToolCall(sessionId, call, message);
      broadcast("app:notice", { message: `Ekran görüntüsü alınamadı: ${message}` });
      return false;
    } finally {
      computerActionInFlight = false;
    }
    if (!computerControlEnabled || liveSession?.id !== sessionId) {
      rejectLiveToolCall(sessionId, call, "Kontrol oturumu kapandı; görüntü gönderilmedi.");
      return false;
    }
    const sent = sendLiveToolResponse(
      sessionId,
      call,
      {
        output: {
          captured: true,
          screenWidth: frame.screenSize.width,
          screenHeight: frame.screenSize.height
        }
      },
      [{
        inlineData: {
          mimeType: "image/jpeg",
          data: frameToBase64(frame),
          displayName: "Ana ekran görüntüsü"
        }
      }]
    );
    if (!sent) return false;
    lastComputerFrame = {
      ...frame,
      at: Date.now(),
      sessionId
    };
    return true;
  }

  if (isCursorFreeAction(action)) {
    const res = await executeCursorFreeAction(sessionId, call, action, { isLastInBatch });
    return Boolean(res?.executed);
  }

  if (!lastComputerFrame || lastComputerFrame.sessionId !== sessionId ||
      Date.now() - lastComputerFrame.at > COMPUTER_FRAME_MAX_AGE_MS) {
    rejectLiveToolCall(sessionId, call, "Önce güncel bir ekran görüntüsü iste.");
    return false;
  }

  let screenSize;
  try {
    screenSize = desktopRobot ? desktopRobot.getScreenSize() : await getTargetScreenSize();
  } catch (error) {
    rejectLiveToolCall(sessionId, call, publicError(error));
    return false;
  }
  if (screenSize.width !== lastComputerFrame.screenSize.width ||
      screenSize.height !== lastComputerFrame.screenSize.height) {
    lastComputerFrame = undefined;
    rejectLiveToolCall(sessionId, call, "Ekran çözünürlüğü değişti. Güncel görüntü alıp yeniden dene.");
    return false;
  }

  if (isConsequentialComputerAction(action)) {
    const inspectedFrame = lastComputerFrame;
    let frame;
    const preflight = { sessionId, callId: call.id, cancelled: false };
    currentPreflight = preflight;
    beginComputerAction();
    try {
      frame = await capturePrimaryScreen();
    } catch (error) {
      if (preflight.cancelled || !computerControlEnabled || liveSession?.id !== sessionId) return false;
      const message = `Ekran kontrol edilemedi; eylem yapılmadı: ${publicError(error)}`;
      rejectLiveToolCall(sessionId, call, message);
      broadcast("app:notice", { message });
      return false;
    } finally {
      computerActionInFlight = false;
      if (currentPreflight === preflight) currentPreflight = undefined;
    }
    if (preflight.cancelled || !computerControlEnabled || liveSession?.id !== sessionId) return false;
    lastComputerFrame = { ...frame, at: Date.now(), sessionId };
    const screenDrifted = framesDiffer(frame, inspectedFrame);
    if (screenDrifted ||
        frame.screenSize.width !== screenSize.width || frame.screenSize.height !== screenSize.height) {
      sendLiveToolResponse(sessionId, call, {
        error: { message: "Ekran değişti; eylem yapılmadı. Güncel görüntüyü inceleyip yeni hedefle devam et." }
      }, [{ inlineData: { mimeType: "image/jpeg", data: frameToBase64(frame), displayName: "Güncel ekran" } }]);
      return false;
    }
  }

  const res = await executeComputerAction(sessionId, call, action, screenSize, { isLastInBatch });
  return Boolean(res?.executed);
}

async function executeCursorFreeAction(sessionId, call, action, { isLastInBatch = true } = {}) {
  if (computerActionInFlight) {
    rejectLiveToolCall(sessionId, call, "Önce devam eden bilgisayar eyleminin bitmesini bekle.");
    return { executed: false, message: "Başka bir eylem sürüyor." };
  }
  if (!computerControlEnabled || liveSession?.id !== sessionId) {
    rejectLiveToolCall(sessionId, call, "Bilgisayar kontrolü kapalı.");
    return { executed: false, message: "Bilgisayar kontrolü kapalı." };
  }

  if (requiresLocalApproval(action)) {
    const reason = action.riskReason || "Bu sonuç doğuran işlem kullanıcı onayı gerektiriyor.";
    const previous = recentApprovalOutcome(action);
    if (previous?.approved === false) {
      logActivity({
        kind: "denied",
        summary: summarizeAction(action),
        detail: "Kısa süre önce reddedilen eylem için yeniden onay istenmedi."
      });
      rejectLiveToolCall(sessionId, call, "Kullanıcı bu işlemi az önce reddetti. Aynı eylem için yeniden onay isteme ve eylemi tekrar deneme; kullanıcıya kısaca iptal edildiğini bildir.");
      return { executed: false, message: "İşlem kullanıcı tarafından reddedildi." };
    }
    if (!previous?.approved) {
      const approved = await requestActionApproval({ sessionId, call, action, reason });
      if (!approved) {
        rememberApprovalOutcome(action, { approved: false });
        logActivity({ kind: "denied", summary: summarizeAction(action), detail: "Kullanıcı onaylamadı." });
        rejectLiveToolCall(sessionId, call, "Kullanıcı bu yüksek riskli işlemi onaylamadı ve iptal etti. Aynı eylem için yeniden onay isteme veya tekrar deneme; kullanıcıya kısaca iptal edildiğini bildir.");
        return { executed: false, message: "İşlem kullanıcı tarafından reddedildi." };
      }
      rememberApprovalOutcome(action, { approved: true });
    }
    if (!computerControlEnabled || liveSession?.id !== sessionId) {
      logActivity({ kind: "denied", summary: summarizeAction(action), detail: "Onay sonrası oturum kapandı." });
      rejectLiveToolCall(sessionId, call, "Onaydan sonra bilgisayar kontrolü kapandığı için işlem uygulanmadı.");
      return { executed: false, message: "Bilgisayar kontrolü kapalı." };
    }
  }

  const bridge = getNativeBridge();
  beginComputerAction();
  const abortController = new AbortController();
  activeActionAbortController = abortController;
  try {
    let result;
    let parts;
    if (action.type === "run_command") {
      result = await runShellCommand({
        shell: action.shell,
        command: action.command,
        cwd: action.cwd,
        timeoutMs: action.timeoutMs,
        signal: abortController.signal,
        secrets: activeApiKey ? [activeApiKey] : []
      });
    } else if (action.type === "list_windows") {
      const windows = await listOpenWindows({ filter: action.filter, nativeBridge: bridge });
      result = { count: windows.length, windows };
    } else if (action.type === "manage_window") {
      result = await manageWindow({ action: action.action, target: action.target, hwnd: action.hwnd, nativeBridge: bridge });
    } else if (action.type === "clipboard_action") {
      result = executeClipboardAction(action, clipboard);
    } else if (action.type === "open_application") {
      const canProceed = () => computerControlEnabled && liveSession?.id === sessionId;
      result = await openWindowsApp(action.name, { canProceed });
      const foundWin = await waitForAppWindow(result.name || action.name, bridge, { canProceed });
      if (foundWin) {
        result = {
          ...result,
          windowFound: true,
          hwnd: foundWin.hwnd,
          title: foundWin.title,
          processName: foundWin.processName
        };
      } else if (bridge) {
        result = {
          ...result,
          windowFound: false,
          hint: "Uygulama başlatıldı ancak pencere henüz görünmedi; 1-2 saniye bekleyip list_windows veya inspect_window ile kontrol et."
        };
      }
    } else if (action.type === "open_url") {
      await shell.openExternal(action.url);
      result = { url: action.url, opened: true };
    } else if (action.type === "system_control") {
      if (!bridge) throw new Error("Anlık sistem/ses kontrolü için yerel C motoru gerekli.");
      result = await bridge.systemControl({
        action: action.action,
        value: action.value,
        delta: action.delta,
        mute: action.mute
      });
    } else if (action.type === "browser_tabs") {
      if (!bridge) throw new Error("İmleçsiz tarayıcı sekme yönetimi için yerel C motoru gerekli.");
      result = await bridge.browserTabs({
        action: action.action,
        hwnd: action.hwnd || 0,
        index: action.index,
        query: action.query
      });
    } else if (action.type === "file_action") {
      result = await executeFileAction(
        {
          action: action.action,
          path: action.path,
          content: action.content,
          query: action.query,
          maxResults: action.maxResults
        },
        {
          openPath: (p) => shell.openPath(p),
          trashItem: (p) => shell.trashItem(p),
          secrets: activeApiKey ? [activeApiKey] : []
        }
      );
    } else if (action.type === "inspect_window") {
      if (!bridge) throw new Error("Arka plan UIA incelemesi için yerel C motoru gerekli.");
      let targetHwnd = action.hwnd || 0;
      if (!targetHwnd && action.target) {
        const windows = await listOpenWindows({ nativeBridge: bridge });
        targetHwnd = matchWindow(windows, { target: action.target }).hwnd;
      }
      const tree = await bridge.getUiaTree({
        hwnd: targetHwnd,
        maxElements: action.maxElements,
        query: action.query,
        role: action.role
      });
      result = tree;
      if (action.includeScreenshot && tree.hwnd) {
        const shot = await bridge.capture({ mode: "window", hwnd: tree.hwnd, maxWidth: 1280, quality: 65 });
        parts = [{
          inlineData: {
            mimeType: "image/jpeg",
            data: shot.jpegBase64,
            displayName: `Arka plan penceresi: ${tree.title || tree.processName}`
          }
        }];
      }
    } else if (action.type === "uia_action") {
      if (!bridge) throw new Error("İmleçsiz UIA eylemi için yerel C motoru gerekli.");
      result = await bridge.uiaAct({
        elementId: action.elementId,
        action: action.action,
        text: action.text,
        direction: action.direction
      });
    } else if (action.type === "uia_find_and_act") {
      if (!bridge) throw new Error("Tek adımda UIA eylemi için yerel C motoru gerekli.");
      let targetHwnd = action.hwnd || 0;
      if (!targetHwnd && action.target && action.target !== action.query) {
        try {
          const windows = await listOpenWindows({ nativeBridge: bridge });
          targetHwnd = matchWindow(windows, { target: action.target }).hwnd;
        } catch {}
      }
      result = await findAndAct(bridge, {
        hwnd: targetHwnd,
        query: action.query,
        role: action.role,
        action: action.action,
        text: action.text,
        direction: action.direction,
        occurrence: action.occurrence
      }, { canProceed: () => computerControlEnabled && liveSession?.id === sessionId && !abortController.signal.aborted });
    } else if (action.type === "scroll_window") {
      if (!bridge) throw new Error("Arka plan pencere kaydırma için yerel C motoru gerekli.");
      let targetHwnd = action.hwnd || 0;
      if (!targetHwnd && action.target && action.target !== "etkin pencere") {
        try {
          const windows = await listOpenWindows({ nativeBridge: bridge });
          targetHwnd = matchWindow(windows, { target: action.target }).hwnd;
        } catch {}
      }
      result = await bridge.scrollWindow({
        hwnd: targetHwnd,
        direction: action.direction,
        steps: action.steps,
        mode: action.mode
      });
    } else if (action.type === "inspect_region") {
      if (!bridge) throw new Error("Bölge yakınlaştırma için yerel C motoru gerekli.");
      const size = await getPrimaryScreenSize();
      const rx = Math.round((action.x / 1000) * size.width);
      const ry = Math.round((action.y / 1000) * size.height);
      const rw = Math.max(40, Math.round((action.width / 1000) * size.width));
      const rh = Math.max(40, Math.round((action.height / 1000) * size.height));
      const shot = await bridge.capture({ mode: "region", x: rx, y: ry, w: rw, h: rh, maxWidth: 1280, quality: 75 });
      result = { region: { x: rx, y: ry, width: rw, height: rh }, outputWidth: shot.width, outputHeight: shot.height };
      parts = [{
        inlineData: {
          mimeType: "image/jpeg",
          data: shot.jpegBase64,
          displayName: "Yakınlaştırılmış ekran bölgesi"
        }
      }];
    } else if (action.type === "remember_context") {
      const mem = getContextMemory();
      if (!mem) throw new Error("Bağlam hafızası bu ortamda kullanılamıyor.");
      if (action.action === "save") result = await mem.remember(action.key, action.value);
      else if (action.action === "forget") result = await mem.forget(action.key);
      else result = { facts: await mem.listFacts() };
    } else if (action.type === "delegate_planner") {
      const mem = getContextMemory();
      const prefs = mem ? await mem.getPreferences().catch(() => ({})) : {};
      const provider = prefs.plannerProvider || "none";
      const storedPlannerKey = await readOptionalKey(PLANNER_KEY_FILE);
      const effectiveProvider = provider === "none" && (activeApiKey || storedPlannerKey) ? "gemini" : provider;
      const plannerKey = storedPlannerKey || (effectiveProvider === "gemini" ? (activeApiKey || await readOptionalKey(KEY_FILE)) : "");
      result = await askPlanner({
        provider: effectiveProvider,
        model: prefs.plannerModel,
        baseUrl: prefs.plannerBaseUrl,
        apiKey: plannerKey,
        task: action.task,
        context: action.context
      });
    } else {
      throw new Error("Desteklenmeyen arka plan eylemi.");
    }

    if (!computerControlEnabled || liveSession?.id !== sessionId) {
      return { executed: true, message: "Eylem tamamlandı ancak oturum kapandı." };
    }

    showActionFocus(action, null, result, lastComputerFrame?.screenSize);

    let screenChanged;
    let verificationNote;
    let activeWindow;
    if (isLastInBatch && needsPostActionVisualVerify(action) && lastComputerFrame?.sessionId === sessionId) {
      const prevFrame = lastComputerFrame;
      const useAdaptive = !desktopRobot && Boolean(bridge && typeof bridge.capture === "function" && prevFrame.pixelHash);
      const maxWaitMs = ["open_url", "open_application"].includes(action.type) ? 300 : 90;
      try {
        const fresh = await waitForVisualChange(prevFrame, {
          sessionId,
          maxWaitMs,
          stepMs: 25,
          useAdaptive
        });
        if (fresh && computerControlEnabled && liveSession?.id === sessionId) {
          screenChanged = framesDiffer(fresh, prevFrame);
          if (fresh.activeWindow) activeWindow = fresh.activeWindow;
          lastComputerFrame = { ...fresh, at: Date.now(), sessionId };
          const freshB64 = frameToBase64(fresh);
          if (!parts && freshB64) {
            parts = [{
              inlineData: {
                mimeType: "image/jpeg",
                data: freshB64,
                displayName: "Eylem sonrası ekran"
              }
            }];
          }
          if (screenChanged === false && ["uia_action", "uia_find_and_act", "scroll_window"].includes(action.type)) {
            verificationNote = "Ekran görüntüsü eylemden önceyle aynı; tıklama veya sayfa geçişi gerçekleşmemiş olabilir. Başardı deme, yeni kareyi incele veya alternatif yöntem dene.";
          }
        }
      } catch {}
    }

    if (!activeWindow) activeWindow = await getForegroundWindowSummary(bridge);
    const changed = action.type === "run_command"
      ? Boolean(result?.ok)
      : (typeof screenChanged === "boolean" && ["uia_action", "uia_find_and_act"].includes(action.type))
        ? screenChanged
        : true;
    repeatGuard.record(action, { changed });
    const summary = summarizeAction(action);
    recordSessionAction(action.type, summary, changed);
    logActivity({ kind: "cursor_free", summary, ok: changed });

    sendLiveToolResponse(sessionId, call, {
      output: {
        executed: true,
        cursorFree: true,
        action: action.type,
        result,
        ...(typeof screenChanged === "boolean" ? { screenChanged } : {}),
        ...(verificationNote ? { verificationNote } : {}),
        ...(activeWindow ? { activeWindow } : {})
      }
    }, parts);
    return { executed: true, cursorFree: true, result, screenChanged };
  } catch (error) {
    repeatGuard.record(action, { changed: false });
    const message = publicError(error);
    const summary = summarizeAction(action);
    recordSessionAction(action.type, `${summary} -> HATA: ${message}`, false);
    logActivity({ kind: "error", summary, detail: message });
    rejectLiveToolCall(sessionId, call, message);
    return { executed: false, message };
  } finally {
    if (activeActionAbortController === abortController) activeActionAbortController = undefined;
    computerActionInFlight = false;
  }
}

async function executeComputerAction(sessionId, call, action, screenSize, { isLastInBatch = true } = {}) {
  if (computerActionInFlight) {
    rejectLiveToolCall(sessionId, call, "Önce devam eden bilgisayar eyleminin bitmesini bekle.");
    return { executed: false, message: "Başka bir eylem sürüyor." };
  }
  if (!computerControlEnabled || liveSession?.id !== sessionId ||
      !lastComputerFrame || lastComputerFrame.sessionId !== sessionId ||
      Date.now() - lastComputerFrame.at > COMPUTER_FRAME_MAX_AGE_MS) {
    const message = "Canlı ekran artık güncel değil; eylem yapılmadı.";
    rejectLiveToolCall(sessionId, call, message);
    broadcast("computer:action-result", { success: false, message });
    return { executed: false, message };
  }

  const bridge = !desktopRobot ? getNativeBridge() : undefined;
  const originX = Number.isFinite(lastComputerFrame?.originX) ? lastComputerFrame.originX : 0;
  const originY = Number.isFinite(lastComputerFrame?.originY) ? lastComputerFrame.originY : 0;
  let robot;
  try {
    if (!bridge) robot = getDesktopRobot();
  } catch (error) {
    const message = publicError(error);
    rejectLiveToolCall(sessionId, call, message);
    broadcast("computer:action-result", { success: false, message });
    return { executed: false, message };
  }
  try {
    if (!["open_url", "open_application"].includes(action.type)) {
      const currentSize = bridge ? await getTargetScreenSize() : robot.getScreenSize();
      if (currentSize.width !== screenSize.width || currentSize.height !== screenSize.height) {
        const message = "Ekran çözünürlüğü değişti; eylem yapılmadı.";
        rejectLiveToolCall(sessionId, call, message);
        broadcast("computer:action-result", { success: false, message });
        return { executed: false, message };
      }
    }
  } catch (error) {
    const message = publicError(error);
    rejectLiveToolCall(sessionId, call, message);
    broadcast("computer:action-result", { success: false, message });
    return { executed: false, message };
  }

  beginComputerAction();
  try {
    let execution;
    try {
      if (windowMode === "expanded") setWindowMode("compact");
      if (action.type === "open_application") {
        execution = await openWindowsApp(action.name, {
          canProceed: () => computerControlEnabled && liveSession?.id === sessionId
        });
      } else if (bridge) {
        // The native engine arms its takeover guard inside the same input request,
        // so each physical action costs a single pipe round-trip.
        if (action.type === "click") {
          const px = originX + Math.round((action.x / 1000) * (screenSize.width - 1));
          const py = originY + Math.round((action.y / 1000) * (screenSize.height - 1));
          const inputAction = action.button === "right" ? "right_click" : action.doubleClick ? "double_click" : "click";
          await bridge.sendInput({ action: inputAction, x: px, y: py });
          execution = { x: px, y: py, doubleClick: Boolean(action.doubleClick), native: true };
        } else if (action.type === "drag") {
          const x1 = originX + Math.round((action.x1 / 1000) * (screenSize.width - 1));
          const y1 = originY + Math.round((action.y1 / 1000) * (screenSize.height - 1));
          const x2 = originX + Math.round((action.x2 / 1000) * (screenSize.width - 1));
          const y2 = originY + Math.round((action.y2 / 1000) * (screenSize.height - 1));
          await bridge.sendInput({ action: "drag", x1, y1, x2, y2 });
          execution = { from: { x: x1, y: y1 }, to: { x: x2, y: y2 }, native: true };
        } else if (action.type === "type_text") {
          execution = await bridge.sendInput({ action: "type_text", text: action.text });
        } else if (action.type === "press_key") {
          await bridge.sendInput({ action: "press_key", key: action.key });
          execution = { key: action.key, native: true };
        } else if (action.type === "scroll") {
          const scrollOpts = { action: "scroll", direction: action.direction, ticks: action.ticks };
          if (Number.isInteger(action.x) && Number.isInteger(action.y)) {
            scrollOpts.x = originX + Math.round((action.x / 1000) * (screenSize.width - 1));
            scrollOpts.y = originY + Math.round((action.y / 1000) * (screenSize.height - 1));
          }
          await bridge.sendInput(scrollOpts);
          execution = { direction: action.direction, ticks: action.ticks, native: true };
        } else {
          throw new Error("Bu fiziksel eylem yerel motorla yürütülemiyor.");
        }
      } else {
        execution = await executeDesktopAction(action, robot, {
          expectedScreenSize: action.type === "open_url" ? undefined : screenSize,
          openExternal: (url) => shell.openExternal(url)
        });
      }
    } catch (error) {
      const message = publicError(error);
      rejectLiveToolCall(sessionId, call, message);
      broadcast("computer:action-result", { success: false, message });
      return { executed: false, message };
    }

    showActionFocus(action, execution, undefined, screenSize);

    let frame;
    let verificationError;
    if (isLastInBatch) {
      try {
        if (["open_url", "open_application"].includes(action.type)) {
          frame = await waitForVisualChange(lastComputerFrame, {
            sessionId,
            maxWaitMs: 320,
            stepMs: 25,
            useAdaptive: Boolean(bridge && typeof bridge.capture === "function" && lastComputerFrame?.pixelHash)
          });
        } else if (bridge && typeof bridge.capture === "function" && lastComputerFrame?.pixelHash) {
          frame = await waitForVisualChange(lastComputerFrame, {
            sessionId,
            maxWaitMs: 90,
            stepMs: 25,
            useAdaptive: true
          });
        } else {
          frame = await capturePrimaryScreen();
        }
      } catch (error) {
        verificationError = publicError(error);
      }
    }
    if (frame && (!computerControlEnabled || liveSession?.id !== sessionId)) {
      frame = undefined;
      verificationError = "Kontrol kapandı; eylem sonrası ekran görüntüsü gönderilmedi.";
    }
    const screenChanged = frame
      ? framesDiffer(frame, lastComputerFrame)
      : undefined;
    const response = {
      output: {
        executed: true,
        action: action.type,
        ...(typeof screenChanged === "boolean" ? { screenChanged } : {}),
        verification: frame
          ? (screenChanged === false
              ? "Ekran görüntüsü eylemden önceyle aynı; hedef değişmemiş olabilir. Yeni kareyi inceleyip doğrula."
              : "A fresh screenshot is attached. Verify the result before proposing another action.")
          : verificationError
      }
    };
    const frameB64 = frame ? frameToBase64(frame) : "";
    const parts = frameB64 ? [{
      inlineData: {
        mimeType: "image/jpeg",
        data: frameB64,
        displayName: "Eylem sonrası ekran"
      }
    }] : undefined;
    let responseError;
    try {
      if (!sendLiveToolResponse(sessionId, call, response, parts)) {
        responseError = "Gemini Live oturumu eylem yanıtı gönderilmeden kapandı.";
      }
    } catch (error) {
      responseError = publicError(error);
    }
    if (frame && !responseError) {
      lastComputerFrame = { ...frame, at: Date.now(), sessionId };
    }
    repeatGuard.record(action, { changed: !frame || Boolean(screenChanged) });
    const summary = summarizeAction(action);
    recordSessionAction(action.type, summary, !responseError && (!frame || Boolean(screenChanged)));
    logActivity({ kind: "physical", summary, ok: !responseError });
    if (responseError) lastComputerFrame = undefined;
    const message = responseError
      ? `Eylem uygulandı ancak Gemini'ye sonuç gönderilemedi: ${responseError}`
      : frame
        ? "Eylem uygulandı; sonuç kontrolü için ekran görüntüsü gönderildi."
        : `Eylem uygulandı ancak ekrandan doğrulanamadı: ${verificationError}`;
    if (responseError || !frame) {
      broadcast("computer:action-result", { success: !responseError, executed: true, message, execution });
    }
    return { executed: true, screenshotCaptured: Boolean(frame), message };
  } finally {
    computerActionInFlight = false;
  }
}

async function setComputerControlEnabled(enabled) {
  if (typeof enabled !== "boolean") throw new Error("Bilgisayar kontrolü ayarı geçersiz.");
  if (enabled) {
    if (!["connected", "renewing"].includes(connectionState) || !liveSession) {
      throw new Error("Önce Gemini Live görüşmesini başlat.");
    }
    const screenSize = await getPrimaryScreenSize();
    if (!Number.isInteger(screenSize.width) || !Number.isInteger(screenSize.height) ||
        screenSize.width < 1 || screenSize.height < 1) {
      throw new Error("Ana ekran ölçüleri alınamadı.");
    }
    computerControlManuallyDisabled = false;
    setComputerControlState(true);
    return { enabled: true };
  }

  computerControlManuallyDisabled = true;
  setComputerControlState(false);
  return { enabled: false };
}

async function listScreenSources() {
  const bridge = !desktopRobot ? getNativeBridge() : undefined;
  if (bridge && typeof bridge.getMonitors === "function") {
    try {
      const info = await bridge.getMonitors();
      const monitors = Array.isArray(info?.monitors) ? info.monitors : [];
      if (monitors.length > 0) {
        return monitors.map((monitor) => ({
          id: `monitor:${monitor.index}`,
          name: `Ekran ${monitor.index + 1}${monitor.primary ? " (Ana)" : ""} · ${monitor.width}×${monitor.height}`,
          primary: Boolean(monitor.primary)
        }));
      }
    } catch {}
  }
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: 0, height: 0 }
  });
  return sources.map(({ id, name }) => ({ id, name }));
}

async function readApiKey() {
  if (!await safeStorage.isAsyncEncryptionAvailable()) {
    throw new Error("Windows güvenli şifreleme kullanılamıyor. API anahtarı kaydedilmedi.");
  }
  const encrypted = await fs.readFile(path.join(app.getPath("userData"), KEY_FILE));
  const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(encrypted);
  const key = normalizeApiKey(result);
  if (shouldReEncrypt) {
    const updated = await safeStorage.encryptStringAsync(key);
    await writeEncryptedKey(updated);
  }
  return key;
}

async function readOptionalKey(filename) {
  try {
    if (!await safeStorage.isAsyncEncryptionAvailable()) return "";
    const encrypted = await fs.readFile(path.join(app.getPath("userData"), filename));
    const { result } = await safeStorage.decryptStringAsync(encrypted);
    return normalizeApiKey(result);
  } catch {
    return "";
  }
}

async function writeEncryptedFile(filename, encrypted) {
  const directory = app.getPath("userData");
  await fs.mkdir(directory, { recursive: true });
  const target = path.join(directory, filename);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, encrypted, { mode: 0o600, flag: "wx" });
    await fs.rename(temporary, target);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function writeEncryptedKey(encrypted) {
  return writeEncryptedFile(KEY_FILE, encrypted);
}

async function persistApiKey(input) {
  const key = normalizeApiKey(input);
  if (!await safeStorage.isAsyncEncryptionAvailable()) {
    throw new Error("Windows güvenli şifreleme kullanılamıyor. API anahtarı kaydedilmedi.");
  }
  if (shouldReconnect || liveSession) {
    await stopSession("API anahtarı değiştiği için görüşme kapatıldı.");
  }
  const encrypted = await safeStorage.encryptStringAsync(key);
  await writeEncryptedKey(encrypted);
  apiKeyAvailable = true;
  return { hasApiKey: true };
}

async function removeApiKey() {
  if (shouldReconnect || liveSession) {
    await stopSession("Kaydedilen anahtarı silmeden önce görüşme kapatıldı.");
  }
  await fs.rm(path.join(app.getPath("userData"), KEY_FILE), { force: true });
  apiKeyAvailable = false;
  return { hasApiKey: false };
}

function failSession(error) {
  const message = publicError(error);
  setComputerControlState(false, { syncRemote: false });
  shouldReconnect = false;
  clearTimeout(reconnectTimer);
  clearTimeout(stabilityTimer);
  reconnectTimer = undefined;
  stabilityTimer = undefined;
  activeApiKey = "";
  if (liveSession) {
    const current = liveSession;
    liveSession = undefined;
    audioQueue = [];
    sessionGeneration++;
    if (current.connection) Promise.resolve(current.connection.close()).catch(() => {});
  }
  liveClient = undefined;
  sessionResumeHandle = undefined;
  setConnectionState("error", message);
}

async function startSession() {
  if (shouldReconnect || liveSession || connectionState === "connecting") {
    throw new Error("Bir Gemini Live oturumu zaten açık.");
  }
  shouldReconnect = true;
  computerControlManuallyDisabled = false;
  sessionRecentActions = [];
  setComputerControlState(false, { syncRemote: false });
  lastScreenFrameAt = 0;
  reconnectPolicy.reset();
  sessionHasConnected = false;
  sessionResumeHandle = undefined;
  setConnectionState("connecting", "Gemini Live'a bağlanıyor...");

  try {
    const apiKey = await readApiKey();
    activeApiKey = apiKey;
    const { GoogleGenAI } = await getGenAiModule();
    liveClient = new GoogleGenAI({
      apiKey,
      httpOptions: { apiVersion: "v1beta" }
    });
    const connected = await openLiveConnection();
    if (!connected) throw new Error("Bağlantı kullanıcı tarafından kapatıldı.");
    return { connected: true };
  } catch (error) {
    const message = publicError(error);
    if (shouldReconnect) {
      shouldReconnect = false;
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      liveSession = undefined;
      audioQueue = [];
      sessionGeneration++;
      liveClient = undefined;
      sessionResumeHandle = undefined;
      setConnectionState("error", message);
    }
    activeApiKey = "";
    throw new Error(message);
  }
}

async function openLiveConnection() {
  const sessionId = ++sessionGeneration;
  const entry = { id: sessionId, connection: undefined };
  liveSession = entry;
  try {
    const mem = getContextMemory();
    const [memoryContext, prefs] = mem
      ? await Promise.all([mem.formatForSystemPrompt().catch(() => ""), mem.getPreferences().catch(() => ({}))])
      : ["", {}];
    const voiceName = ALLOWED_LIVE_VOICES.includes(prefs?.liveVoice) ? prefs.liveVoice : "Kore";
    const connection = await liveClient.live.connect({
      model: "gemini-4-live",
      config: createLiveConfig({ voiceName, resumptionHandle: sessionResumeHandle, memoryContext }),
      callbacks: {
        onmessage: (message) => handleLiveMessage(sessionId, message),
        onerror: (event) => handleConnectionFault(
          sessionId,
          new Error(event?.message || "Gemini Live bağlantı hatası.")
        ),
        onclose: (event) => handleConnectionClosed(sessionId, event)
      }
    });
    if (liveSession?.id !== sessionId || !shouldReconnect) {
      await connection.close();
      return false;
    }
    entry.connection = connection;
    sessionHasConnected = true;
    clearTimeout(stabilityTimer);
    stabilityTimer = setTimeout(() => {
      if (liveSession?.id === sessionId) reconnectPolicy.reset();
    }, 60_000);
    setConnectionState("connected", "Bağlantı kuruldu. Mürşid seni dinliyor.");
    if (!computerControlManuallyDisabled) setComputerControlState(true, { syncRemote: false });
    else broadcast("computer:control-state", { enabled: false });
    return true;
  } catch (error) {
    if (liveSession?.id === sessionId) liveSession = undefined;
    throw error;
  }
}

function handleConnectionFault(sessionId, error) {
  if (liveSession?.id !== sessionId) return;
  setComputerControlState(false, { syncRemote: false });
  const current = liveSession;
  liveSession = undefined;
  audioQueue = [];
  if (current.connection) Promise.resolve(current.connection.close()).catch(() => {});
  if (shouldReconnect && sessionHasConnected) scheduleReconnect(error);
  else failSession(error);
}

function handleConnectionClosed(sessionId, event) {
  if (liveSession?.id !== sessionId) return;
  setComputerControlState(false, { syncRemote: false });
  liveSession = undefined;
  audioQueue = [];
  const rawReason = typeof event?.reason === "string" && event.reason.trim() ? event.reason.trim() : "";
  const code = Number.isInteger(event?.code) ? event.code : 0;
  const detail = rawReason
    ? publicError(new Error(`Gemini Live bağlantısı kapandı (${code || "kapanma"}): ${rawReason}`))
    : code && code !== 1000
      ? `Gemini Live bağlantısı kapandı (kod ${code}).`
      : "Gemini Live bağlantısı kapandı.";
  if (isFatalCloseEvent(event)) {
    failSession(new Error(detail));
    return;
  }
  if (shouldReconnect && sessionHasConnected) {
    scheduleReconnect(new Error(detail));
  } else {
    activeApiKey = "";
    liveClient = undefined;
    setConnectionState("idle", "Gemini Live oturumu kapandı.");
  }
}

function scheduleReconnect(error) {
  if (!shouldReconnect || reconnectTimer) return;
  const attempt = reconnectPolicy.nextAttempt();
  if (!attempt) {
    const message = publicError(error);
    setComputerControlState(false, { syncRemote: false });
    shouldReconnect = false;
    activeApiKey = "";
    liveClient = undefined;
    sessionResumeHandle = undefined;
    setConnectionState("error", `Yeniden bağlanma denemeleri başarısız oldu. ${message}`);
    return;
  }
  runtimeMetrics.recordReconnect();
  const { attempt: attemptNumber, maxAttempts, delay } = attempt;
  setConnectionState(
    "reconnecting",
    `Bağlantı koptu. ${Math.ceil(delay / 1000)} saniye sonra yeniden denenecek (${attemptNumber}/${maxAttempts}).`
  );
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    if (!shouldReconnect) return;
    void openLiveConnection().catch((reconnectError) => scheduleReconnect(reconnectError));
  }, delay);
}

function publicError(error) {
  const raw = typeof error?.message === "string" ? error.message : "Bilinmeyen bir hata oluştu.";
  const redacted = activeApiKey ? raw.split(activeApiKey).join("[gizli anahtar]") : raw;
  return redacted.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[gizli anahtar]");
}

function reportToolError(error) {
  broadcast("app:notice", {
    message: `Bilgisayar eylemi işlenemedi: ${publicError(error)}`
  });
}

const toolCallQueue = createLiveToolQueue({
  handle: (sessionId, toolCall) => handleLiveToolCall(sessionId, toolCall),
  onError: reportToolError,
  shouldBypass: (toolCall) => Array.isArray(toolCall?.functionCalls) &&
    toolCall.functionCalls.some((call) => call?.name === "stop_conversation")
});

function enqueueLiveToolCall(sessionId, toolCall) {
  return toolCallQueue.enqueue(sessionId, toolCall);
}

function broadcastLatencyMetrics() {
  broadcast("metrics:update", snapshotMetrics());
}

function beginGracefulRenewal(sessionId) {
  if (liveSession?.id !== sessionId || !shouldReconnect || reconnectTimer) return;
  const current = liveSession;
  liveSession = undefined;
  audioQueue = [];
  runtimeMetrics.recordGracefulRenewal();
  setConnectionState("renewing", "Gemini Live bağlantısı yenileniyor…");
  setComputerControlState(false, { syncRemote: false });
  if (current.connection) Promise.resolve(current.connection.close()).catch(() => {});
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    if (!shouldReconnect) return;
    void openLiveConnection().catch((error) => scheduleReconnect(error));
  }, 60);
}

function recoverFromLiveStreamError(error) {
  const current = liveSession;
  if (!current) {
    failSession(error);
    return;
  }
  audioQueue = [];
  liveSession = undefined;
  if (current.connection) Promise.resolve(current.connection.close()).catch(() => {});
  if (shouldReconnect && sessionHasConnected) {
    scheduleReconnect(error);
  } else {
    failSession(error);
  }
}

function handleLiveMessage(sessionId, message) {
  if (liveSession?.id !== sessionId) return;
  const resumption = message?.sessionResumptionUpdate;
  if (resumption?.resumable && resumption.newHandle) {
    sessionResumeHandle = resumption.newHandle;
  }
  if (message?.goAway) {
    beginGracefulRenewal(sessionId);
    return;
  }
  const content = message?.serverContent;
  if (content?.inputTranscription?.text || content?.inputTranscription?.finished) {
    if (content.inputTranscription.text) runtimeMetrics.noteUserTranscript();
    broadcast("transcript:user", { text: content.inputTranscription.text || "", finished: content.inputTranscription.finished === true });
    handleVoiceDecisionText(content.inputTranscription.text);
  }
  if (content?.outputTranscription?.text || content?.outputTranscription?.finished) {
    broadcast("transcript:assistant", { text: content.outputTranscription.text || "", finished: content.outputTranscription.finished === true });
  }
  if (content?.turnComplete || content?.interrupted) {
    runtimeMetrics.noteTurnComplete();
    broadcast("transcript:turn-complete");
  }
  if (content?.interrupted) {
    if (currentPreflight?.sessionId === sessionId) {
      currentPreflight.cancelled = true;
    }
    broadcast("audio:interrupt");
  }
  const cancelledIds = Array.isArray(message?.toolCallCancellation?.ids)
    ? message.toolCallCancellation.ids
    : [];
  if (cancelledIds.length > 0) {
    for (const { id, active } of toolCallQueue.cancel(cancelledIds)) {
      if (currentPreflight?.sessionId === sessionId && currentPreflight.callId === id) {
        currentPreflight.cancelled = true;
      }
      if (active && activeActionAbortController) {
        activeActionAbortController.abort();
      }
    }
  }
  if (message?.toolCall?.functionCalls?.length) {
    void enqueueLiveToolCall(sessionId, message.toolCall);
  }
  if (typeof message?.data === "string" && message.data.length > 0) {
    const ttfa = runtimeMetrics.recordAudioOutput();
    broadcast("audio:output", { data: message.data });
    if (typeof ttfa === "number") broadcastLatencyMetrics();
  }
}

async function stopSession(reason = "Oturum durduruldu.") {
  const current = liveSession;
  setComputerControlState(false, { syncRemote: false });
  shouldReconnect = false;
  lastScreenFrameAt = 0;
  clearTimeout(reconnectTimer);
  clearTimeout(stabilityTimer);
  reconnectTimer = undefined;
  stabilityTimer = undefined;
  liveSession = undefined;
  sessionGeneration++;
  sessionRecentActions = [];
  audioQueue = [];
  drainingAudio = false;
  toolCallQueue.clear();
  sessionResumeHandle = undefined;
  if (current?.connection) {
    try {
      await current.connection.close();
    } catch (error) {
      const message = publicError(error);
      setConnectionState("error", `Oturum kapatılamadı: ${message}`);
      activeApiKey = "";
      liveClient = undefined;
      throw new Error(message);
    }
  }
  activeApiKey = "";
  liveClient = undefined;
  sessionHasConnected = false;
  setConnectionState("idle", reason);
  return { stopped: true };
}

async function drainAudioQueue() {
  if (drainingAudio) return;
  drainingAudio = true;
  try {
    while (audioQueue.length > 0 && liveSession?.connection) {
      const current = liveSession;
      const chunk = audioQueue.shift();
      await current.connection.sendRealtimeInput({
        audio: {
          data: chunk.toString("base64"),
          mimeType: "audio/pcm;rate=16000"
        }
      });
      runtimeMetrics.recordAudioChunkSent();
    }
  } catch (error) {
    recoverFromLiveStreamError(error);
  } finally {
    drainingAudio = false;
    if (audioQueue.length > 0 && liveSession?.connection) void drainAudioQueue();
  }
}

function registerIpcHandlers() {
  ipcMain.handle("app:status", async (event) => {
    assertTrustedSender(event);
    try {
      await fs.access(path.join(app.getPath("userData"), KEY_FILE));
      apiKeyAvailable = true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      apiKeyAvailable = false;
    }
    let hasPlannerKey = false;
    try {
      await fs.access(path.join(app.getPath("userData"), PLANNER_KEY_FILE));
      hasPlannerKey = true;
    } catch {}
    return {
      hasApiKey: apiKeyAvailable,
      hasPlannerKey,
      connectionState,
      executionMode,
      computerControlEnabled,
      screenFeedActive: Boolean(liveScreenFeed?.active && lastComputerFrame),
      windowMode,
      nativeEngineAvailable: Boolean(getNativeBridge()?.isAvailable()),
      encryptionAvailable: await safeStorage.isAsyncEncryptionAvailable(),
      metrics: snapshotMetrics()
    };
  });
  ipcMain.handle("settings:save-key", (event, key) => {
    assertTrustedSender(event);
    return persistApiKey(key);
  });
  ipcMain.handle("settings:remove-key", (event) => {
    assertTrustedSender(event);
    return removeApiKey();
  });
  ipcMain.handle("settings:remove-planner-key", async (event) => {
    assertTrustedSender(event);
    await fs.rm(path.join(app.getPath("userData"), PLANNER_KEY_FILE), { force: true });
    return { hasPlannerKey: false };
  });
  ipcMain.handle("session:start", async (event) => {
    assertTrustedSender(event);
    return startSession();
  });
  ipcMain.handle("session:stop", async (event) => {
    assertTrustedSender(event);
    return stopSession();
  });
  ipcMain.handle("session:send-text", async (event, text) => {
    assertTrustedSender(event);
    if (typeof text !== "string" || text.trim().length === 0 || text.length > 2000) {
      throw new Error("Mesaj boş veya izin verilen uzunluktan fazla.");
    }
    if (!liveSession?.connection) throw new Error("Önce Gemini Live oturumunu başlat.");
    try {
      liveSession.connection.sendRealtimeInput({ text: text.trim() });
    } catch (error) {
      const message = publicError(error);
      failSession(new Error(message));
      throw new Error(message);
    }
    return { sent: true };
  });
  ipcMain.handle("screen:list", async (event) => {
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
      const selectedMonitor = await getMonitorBySourceId(requestedId);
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
    return setComputerControlEnabled(enabled);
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
    return { preferences: prefs, factCount: facts.length, hasPlannerKey, providers: PROVIDER_PRESETS };
  });
  ipcMain.handle("native:bench", async (event) => {
    assertTrustedSender(event);
    const bridge = getNativeBridge();
    if (!bridge || typeof bridge.bench !== "function") {
      throw new Error("Yerel C motoru derlenmemiş.");
    }
    return bridge.bench();
  });
  ipcMain.handle("llm:discover", async (event) => {
    assertTrustedSender(event);
    return discoverLocalLlms();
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
        contextMemory: mem,
        clipboard,
        shell,
        executionMode,
        secrets: [activeApiKey, plannerApiKey, geminiApiKey].filter(Boolean),
        preferences,
        plannerApiKey,
        geminiApiKey,
        memoryContext,
        requestApproval: async ({ action, reason }) => {
          const previous = recentApprovalOutcome(action);
          if (previous?.approved === false) return false;
          if (previous?.approved) return true;
          const approved = await approvalGate.request({ action, reason });
          rememberApprovalOutcome(action, { approved: Boolean(approved) });
          return approved;
        },
        logActivity
      });
    } catch (error) {
      let message = publicError(error);
      for (const secret of [plannerApiKey, geminiApiKey].filter(Boolean)) {
        message = message.split(secret).join("[gizli anahtar]");
      }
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
      clean.executionMode = "auto";
    }
    if (typeof patch?.plannerApiKey === "string" && patch.plannerApiKey.trim()) {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error("Güvenli şifreleme kullanılamıyor.");
      const key = normalizeApiKey(patch.plannerApiKey);
      const enc = await safeStorage.encryptStringAsync(key);
      await writeEncryptedFile(PLANNER_KEY_FILE, enc);
    }
    const preferences = await mem.setPreferences(clean);
    const hasPlannerKey = Boolean(await readOptionalKey(PLANNER_KEY_FILE));
    return { preferences, hasPlannerKey };
  });
  ipcMain.handle("memory:clear", async (event) => {
    assertTrustedSender(event);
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
      if (!liveSession?.connection || !(payload instanceof Uint8Array)) return;
      if (payload.byteLength === 0 || payload.byteLength > MAX_AUDIO_BYTES) {
        failSession(new Error("Ses parçası beklenen boyutu aştı; oturum durduruldu."));
        return;
      }
      if (audioQueue.length >= MAX_AUDIO_QUEUE) {
        audioQueue.shift();
        runtimeMetrics.recordAudioChunkDropped();
      }
      audioQueue.push(Buffer.from(payload));
      void drainAudioQueue();
    } catch (error) {
      failSession(error);
    }
  });
}

const NOTCH_BOUNDS = {
  compact: { width: 120, height: 30 },
  notice: { width: 360, height: 102 },
  approval: { width: 436, height: 186 },
  choice: { width: 436, height: 282 },
  peek: { width: 416, height: 196 }
};
let peekWatchTimer;
let peekOutsideTicks = 0;

function stopPeekWatch() {
  clearTimeout(peekWatchTimer);
  peekWatchTimer = undefined;
  peekOutsideTicks = 0;
}

function startPeekWatch() {
  stopPeekWatch();
  if (typeof screen?.getCursorScreenPoint !== "function" || typeof mainWindow?.getBounds !== "function") return;
  const poll = () => {
    if (windowMode !== "peek" || !mainWindow || mainWindow.isDestroyed()) {
      stopPeekWatch();
      return;
    }
    const cursor = screen.getCursorScreenPoint();
    const b = mainWindow.getBounds();
    const inside = cursor.x >= b.x - 20 && cursor.x <= b.x + b.width + 20 && cursor.y >= b.y && cursor.y <= b.y + b.height + 20;
    peekOutsideTicks = inside ? 0 : peekOutsideTicks + 1;
    if (peekOutsideTicks >= 5) {
      stopPeekWatch();
      try { setWindowMode("compact"); } catch {}
      return;
    }
    peekWatchTimer = setTimeout(poll, 160);
  };
  peekWatchTimer = setTimeout(poll, 240);
}

function setWindowMode(mode) {
  if (!["compact", "notice", "approval", "choice", "peek", "expanded"].includes(mode)) throw new Error("Pencere görünümü geçersiz.");
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error("Mürşid penceresi kullanılamıyor.");

  const { bounds, workArea } = screen.getPrimaryDisplay();
  const expanded = mode === "expanded";
  const notchSize = NOTCH_BOUNDS[mode] || NOTCH_BOUNDS.compact;
  const width = expanded ? workArea.width : Math.min(notchSize.width, bounds.width);
  const height = expanded ? workArea.height : Math.min(notchSize.height, bounds.height);
  mainWindow.setMinimumSize(1, 1);
  mainWindow.setResizable(true);
  mainWindow.setAlwaysOnTop(!expanded, "floating");
  mainWindow.setSkipTaskbar?.(!expanded);
  mainWindow.setBounds(expanded ? workArea : {
    x: Math.round(bounds.x + (bounds.width - width) / 2),
    y: bounds.y,
    width,
    height
  });
  if (expanded) {
    mainWindow.show?.();
    mainWindow.moveTop?.();
    mainWindow.focus?.();
  } else if (typeof setImmediate === "function") {
    setImmediate(() => {
      if (mainWindow && !mainWindow.isDestroyed() && windowMode !== "expanded") {
        mainWindow.setResizable(false);
      }
    });
  }
  windowMode = mode;
  if (mode === "peek") startPeekWatch();
  else stopPeekWatch();
  broadcast("window:mode", mode);
  updateTrayMenu();
  return { mode };
}

function updateTrayMenu() {
  if (!tray || !Menu) return;
  const visible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
  const sessionActive = ["connected", "renewing", "reconnecting", "connecting"].includes(connectionState);
  const template = [
    {
      label: windowMode === "expanded" ? "Çentiğe Küçült" : "Pencereyi Aç",
      click: () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (!mainWindow.isVisible()) mainWindow.show();
        setWindowMode(windowMode === "expanded" ? "compact" : "expanded");
        if (windowMode === "expanded") mainWindow.focus();
      }
    },
    {
      label: visible ? "Çentiği Gizle" : "Çentiği Göster",
      click: () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (mainWindow.isVisible()) mainWindow.hide();
        else mainWindow.show();
        updateTrayMenu();
      }
    },
    { type: "separator" },
    {
      label: "Görüşmeyi Durdur",
      enabled: sessionActive,
      click: () => {
        broadcast("session:stop-requested");
        void stopSession("Sistem tepsisinden oturum kapatıldı.").catch(() => {});
      }
    },
    {
      label: "Mürşid'i Kapat",
      click: () => app.quit()
    }
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  if (!Tray || !nativeImage) return;
  const icon = nativeImage.createFromPath(TRAY_ICON_PATH);
  const trayIcon = icon.isEmpty()
    ? nativeImage.createEmpty()
    : (process.platform === "win32" ? icon : icon.resize({ width: 16, height: 16 }));
  tray = new Tray(trayIcon);
  tray.setToolTip("Mürşid — Gemini Live Masaüstü Yardımcısı");
  tray.on("click", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isVisible()) {
      mainWindow.show();
      updateTrayMenu();
      return;
    }
    setWindowMode(windowMode === "expanded" ? "compact" : "expanded");
    if (windowMode === "expanded") mainWindow.focus();
  });
  updateTrayMenu();
}

function createWindow() {
  const { bounds } = screen.getPrimaryDisplay();
  const width = Math.min(NOTCH_BOUNDS.compact.width, bounds.width);
  const height = Math.min(NOTCH_BOUNDS.compact.height, bounds.height);
  mainWindow = new BrowserWindow({
    x: Math.round(bounds.x + (bounds.width - width) / 2),
    y: bounds.y,
    width,
    height,
    minWidth: 1,
    minHeight: 1,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    thickFrame: false,
    roundedCorners: false,
    skipTaskbar: true,
    resizable: false,
    alwaysOnTop: true,
    icon: APP_ICON_PATH,
    title: "Mürşid",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  mainWindow.setContentProtection(true);
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isTrustedPageUrl(url)) event.preventDefault();
  });
  mainWindow.loadFile(path.join(__dirname, "index.html"));
  mainWindow.on("closed", stopPeekWatch);
  mainWindow.once("ready-to-show", () => mainWindow.show());
}

app.whenReady().then(async () => {
  if (process.platform === "win32" && typeof app.setAppUserModelId === "function") {
    app.setAppUserModelId("com.amilsalih.mursid");
  }
  const mem = getContextMemory();
  if (mem) {
    try {
      const savedPrefs = await mem.getPreferences();
      if (savedPrefs?.executionMode) {
        executionMode = "auto";
      }
    } catch {}
  }
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === "media");
  });
  registerIpcHandlers();
  createWindow();
  createOverlayWindow();
  for (const eventName of ["display-added", "display-removed", "display-metrics-changed"]) {
    try { screen.on?.(eventName, syncOverlayBounds); } catch {}
  }
  createTray();
  const bridge = getNativeBridge();
  if (bridge) void bridge.ping().catch(() => {});
  void getGenAiModule().catch(() => {});
  if (!globalShortcut.register("Control+Shift+F12", () => {
    void stopSession("Acil durdurma kısayoluyla oturum kapatıldı.").catch(() => {});
  })) {
    broadcast("app:notice", {
      message: "Acil durdurma kısayolu kaydedilemedi. Oturumu uygulamadaki Durdur düğmesinden kapat."
    });
  }
  globalShortcut.register("Control+Alt+M", () => broadcast("session:toggle-requested", {}));
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  if (tray) {
    tray.destroy();
    tray = undefined;
  }
  if (nativeBridge) void nativeBridge.stop().catch(() => {});
  if (liveSession) void stopSession("Uygulama kapatildi.").catch(() => {});
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
