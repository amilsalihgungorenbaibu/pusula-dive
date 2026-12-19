const path = require("node:path");
const { openWindowsApp } = require("../core/windows-apps.cjs");
const {
  isBrowserProcess,
  isForegroundTarget,
  isSelfPusulaTarget,
  isTaskbarTarget,
  listOpenWindows,
  manageWindow,
  matchAllWindows,
  matchWindow
} = require("../core/system-tools.cjs");
const { executeSharedToolAction, isSharedActionVerified, syncActionSessionContext } = require("./shared-tool-actions.cjs");
const { executeFileAction } = require("../core/file-tools.cjs");
const { askPlanner } = require("../core/planner-provider.cjs");
const { createEscalationTracker, escalateStuckAction } = require("../core/model-escalation.cjs");
const { executeRoutine } = require("../core/routines.cjs");
const { executeParsedIntent } = require("../core/local-agent.cjs");
const { isVoiceFastPathIntent, parseLocalIntent } = require("../core/local-intent.cjs");
const { findAndAct } = require("../core/uia-find.cjs");
const {
  checkModePolicy,
  classifyActionRisk,
  isWindowBoundAction,
  requiresLocalApproval,
  semanticActionKey,
  summarizeAction
} = require("../core/execution-guard.cjs");
const { matchApproval, matchChoice } = require("../core/voice-intent.cjs");
const { foldTr } = require("../core/tr-text.cjs");
const STANDALONE_PHOTO_PROCESS_RE = /^(?:photos|microsoft\.photos|applicationframehost|mspaint|paint|irfanview|i_view64|nomacs|honeyview|xnview|imageglass)(?:\.exe)?$/i;
const PHOTO_BRUSH_HINT_RE = /\b(?:f[ıi]r[çc]a|boya|nesne(?:leri|yi)?\s+kald[ıi]r|onar|inpaint|retouch|brush|erase|sil|temizle|remove)\b/iu;
const CLIPBOARD_PASTE_THRESHOLD = 250;
const { selectExecutionStrategy } = require("../core/action-router.cjs");
const {
  isCursorFreeAction,
  mapNormalizedPoint,
  normalizeComputerToolCall
} = require("../core/computer-actions.cjs");
const { KEY_FILE, PLANNER_KEY_FILE } = require("./key-store.cjs");
const { SCREEN_VERIFY_QUALITY, frameToBase64, framesDiffer } = require("./window-tray.cjs");

const MAX_BATCH_CALLS = 6;
const COMPUTER_FRAME_MAX_AGE_MS = 10_000;
const PREFLIGHT_REGION_SIZE = 160;
const APPROVAL_REPLAY_WINDOW_MS = 20_000;
const VOICE_FAST_PATH_LOCK_MS = 2_500;

const MULTI_INSTANCE_APP_RE = /^(?:dosya gezgini|file explorer|explorer|masaustu|masaüstü|desktop|indirilenler|belgeler|resimler|tarayici|tarayıcı|chrome|google chrome|edge|microsoft edge|firefox|terminal|powershell|cmd|komut istemi)$/i;
const GENERIC_CLICK_TARGET_RE = /^(?:ekran|bos alan|boş alan|bir alt[ıi]|bir [üu]st|biraz|yukar[ıi]|a[şs]a[ğg][ıi]|sol|sa[ğg]|orta|pencere|alan|nokta|buraya|oraya|[şs]uras[ıi]|[şs]una|buna|ona|\d+\.?\s*(?:sohbet|mesaj|foto|resim|sat[ıi]r|[öo][ğg]e|s[ıi]ra))/iu;
const NON_SNAPPABLE_CLICK_HINT_RE = /\b(?:simge(?:si|sine|ye)?|ikon(?:u|una)?|icon|yuvarlak|daire|kutu(?:cu[ğg]u)?|avatar|profil|logo|kapak|[üu]st[üu]n(?:de|e|deki)|alt[ıi]n(?:da|a|daki)|solun(?:da|a)|sa[ğg][ıi]n(?:da|a)|yan[ıi]n(?:da|a)|imle[çc]|fare[mn]?|cursor|se[çc]ti[ğg]i[mn]|i[şs]aretledi[ğg]i[mn]|g[öo]sterdi[ğg]i[mn]|slider|kayd[ıi]r|s[üu]r[üu]kle|[çc]arp[ıi]|close|modal|oyun|canvas|hassas|biraz\s+(?:yukar|a[şs]a[ğg]|sol|sa[ğg])|tam\s+[üu]zerin|yak[ıi]nla[şs]t[ıi]r|uzakla[şs]t[ıi]r|zoom|boyut|y[üu]zde|sayfa\s+numara|page\s+number|ara[çc]\s+[çc]ubu[ğg]u|toolbar)\b/iu;
const CURSOR_CLICK_HINT_RE = /\b(?:imle[çc](?:le|in|imin)?|fare(?:m|min|mle)?|cursor|se[çc]ti[ğg]i[mn]\s+yer|g[öo]sterdi[ğg]i[mn]\s+yer|(?:kast[ıi]m|bak)\s+(?:[şs]uras[ıi]|buras[ıi]|oras[ıi]))\b/iu;
const IN_APP_OVERLAY_CLOSE_RE = /(?:^|[^\p{L}\p{N}_])(?:durum(?:u|unu)?|status|hikaye(?:yi|sini)?|story|sohbet\s+(?:paneli|[çc]ekmece)|yan\s+panel|panel(?:i|ini)?|[çc]ekmece|a[çc][ıi]l[ıi]r(?:\s+pencere\w*)?|pop-?up(?:\s+pencere\w*)?|modal(?:\s+pencere\w*)?|diyalog(?:\s+pencere\w*)?|dialog|pencereci[kğ]\w*|lightbox|men[üu](?:y[üu]|s[üu]n[üu])?|kart(?:[ıi]|ını)?|takip[çc]i(?:\s+istek\w*)?|istekler\w*|bildirim\s+panel\w*|repost\w*|be[ğg]eni\w*|etkinlik\w*|yorum\s+panel\w*|[öo]nizleme|g[öo]rsel(?:i|ini)?|foto(?:[ğg]raf(?:[ıi]|[ıi]n[ıi])?)?|resim|resmi(?:ni)?|video\s+[öo]nizleme)(?=$|[^\p{L}\p{N}_])/iu;
const MODAL_PHRASE_STRIP_RE = /(?:^|[^\p{L}\p{N}_])(?:a[çc][ıi]l[ıi]r|pop-?up|modal|diyalog|dialog|k[üu][çc][üu]k|i[çc]|alt)\s+pencere(?:y[ia]|sini|leri|ni|ye|si|de|i)?(?=$|[^\p{L}\p{N}_])/giu;
const EXPLICIT_APP_CLOSE_RE = /(?:^|[^\p{L}\p{N}_])(?:uygulama(?:y[ıi]|s[ıi]n[ıi])?|pencere(?:yi|sini)?|taray[ıi]c[ıi](?:y[ıi])?|internet(?:i)?|chrome|edge|firefox|brave|opera|vivaldi|whatsapp|tamamen|hepsini|t[üu]m[üu]n[üu]|b[üu]t[üu]n)(?=$|[^\p{L}\p{N}_])/iu;
const TAB_OR_PDF_CLOSE_RE = /(?:\.pdf\b|\bpdf(?:['’]?[ıi]|i|yi)?\b|\bsekme(?:yi|sini)?\b|\bsayfa(?:y[ıi]|s[ıi]n[ıi])?\b|\bbelge(?:yi|sini)?\b|\bweb\s+sayfa)/iu;
const EXPLICIT_FULL_CLOSE_RE = /\b(?:tamamen|t[üu]m|hepsini|tamam[ıi]n[ıi]|b[üu]t[üu]n|t[üu]m\s+pencere|taray[ıi]c[ıi]y[ıi]\s+kapat|interneti\s+kapat)\b/iu;
const ZOOM_SEMANTIC_RE = /\b(?:zoom|yak[ıi]nla[şs]|uzakla[şs]|boyut|y[üu]zde)\b|%/iu;
const PAGE_SEMANTIC_RE = /\b(?:page|sayfa)\b/iu;
const INTERACTIVE_UIA_ROLES = new Set(["button", "menuitem", "link", "tabitem", "listitem", "checkbox", "radio", "combobox", "splitbutton", "hyperlink"]);
const CLICK_SNAP_ALIAS_RULES = Object.freeze([
  {
    re: /(?:^|[^\p{L}\p{N}_])(?:[üu][çc]\s*nokta|3\s*nokta|daha\s+fazla|di[ğg]er\s+se[çc]enekler|se[çc]enekler|more\s+options|more\s+actions|kebab|ellipsis)(?=$|[^\p{L}\p{N}_])/iu,
    queries: ["Daha fazla", "More", "Diğer", "Seçenekler", "Options", "Daha fazlası", "More actions"],
    interactiveOnly: true
  },
  {
    re: /(?:^|[^\p{L}\p{N}_])(?:[çc]arp[ıi](?:\s+i[şs]areti|\s+buton\w*|\s+d[üu][ğg]me\w*)?|close\s*(?:button|icon)?|kapat(?:ma)?\s+(?:buton\w*|d[üu][ğg]me\w*|simgesi|ikonu|x))(?=$|[^\p{L}\p{N}_])/iu,
    queries: ["Kapat", "Close", "Dismiss", "İptal"],
    interactiveOnly: true
  },
  {
    re: /(?:^|[^\p{L}\p{N}_])(?:sa[ğg]\s+ok(?:[çc]uk)?|sonraki\s+(?:sayfa|g[öo]rsel|resim|slayt)|next\s*(?:page|slide|image)?)(?=$|[^\p{L}\p{N}_])/iu,
    queries: ["Sonraki", "Next", "İleri", "›", ">"],
    interactiveOnly: true
  },
  {
    re: /(?:^|[^\p{L}\p{N}_])(?:sol\s+ok(?:[çc]uk)?|[öo]nceki\s+(?:sayfa|g[öo]rsel|resim|slayt)|prev(?:ious)?\s*(?:page|slide|image)?)(?=$|[^\p{L}\p{N}_])/iu,
    queries: ["Önceki", "Previous", "Prev", "Geri", "‹", "<"],
    interactiveOnly: true
  }
]);

function getClickSnapCandidates(target, purpose = "") {
  const combined = `${target || ""} ${purpose || ""}`;
  for (const rule of CLICK_SNAP_ALIAS_RULES) {
    if (rule.re.test(target || "") || rule.re.test(combined)) {
      return { queries: rule.queries, interactiveOnly: rule.interactiveOnly };
    }
  }
  if (!isSnappableClickTarget(target, purpose)) return null;
  return { queries: [String(target || "").trim()], interactiveOnly: false };
}

function isModalCloseTargetText(target, purpose = "") {
  const combined = `${target || ""} ${purpose || ""}`;
  if (!IN_APP_OVERLAY_CLOSE_RE.test(combined)) return false;
  const targetNoModal = String(target || "").replace(MODAL_PHRASE_STRIP_RE, " ");
  const purposeNoModal = String(purpose || "").replace(MODAL_PHRASE_STRIP_RE, " ");
  if (EXPLICIT_APP_CLOSE_RE.test(targetNoModal)) return false;
  if (/\b(?:tamamen|uygulamay[ıi]\s+kapat|taray[ıi]c[ıi]y[ıi]\s+kapat|pencereyi\s+kapat|hepsini\s+kapat|t[üu]m[üu]n[üu]\s+kapat)\b/iu.test(purposeNoModal)) return false;
  return true;
}

function isConflictingSnapTarget(target, purpose, snappedName) {
  if (!snappedName) return false;
  const intent = `${target || ""} ${purpose || ""}`;
  const wantsZoom = ZOOM_SEMANTIC_RE.test(intent) && !PAGE_SEMANTIC_RE.test(intent);
  const wantsPage = PAGE_SEMANTIC_RE.test(intent) && !ZOOM_SEMANTIC_RE.test(intent);
  if (wantsZoom && PAGE_SEMANTIC_RE.test(snappedName) && !ZOOM_SEMANTIC_RE.test(snappedName)) return true;
  if (wantsPage && ZOOM_SEMANTIC_RE.test(snappedName) && !PAGE_SEMANTIC_RE.test(snappedName)) return true;
  return false;
}

function isSnappableClickTarget(target, purpose = "") {
  if (typeof target !== "string") return false;
  const trimmed = target.trim();
  if (trimmed.length < 3 || trimmed.length > 90) return false;
  if (GENERIC_CLICK_TARGET_RE.test(trimmed)) return false;
  if (NON_SNAPPABLE_CLICK_HINT_RE.test(`${trimmed} ${purpose || ""}`)) return false;
  return true;
}

function shouldClickAtUserCursor(action) {
  if (!action || action.type !== "click") return false;
  if (action.atCursor === true) return true;
  return CURSOR_CLICK_HINT_RE.test(`${action.target || ""} ${action.purpose || ""}`);
}

function extractPreflightPoint(action) {
  if (!action || typeof action !== "object") return null;
  if (action.type === "click" && Number.isInteger(action.x) && Number.isInteger(action.y)) {
    return { x: action.x, y: action.y };
  }
  if (action.type === "drag" && Number.isInteger(action.x1) && Number.isInteger(action.y1)) {
    return { x: action.x1, y: action.y1 };
  }
  if (Number.isInteger(action.nearX) && Number.isInteger(action.nearY)) {
    return { x: action.nearX, y: action.nearY };
  }
  return null;
}

function needsPostActionVisualVerify(action) {
  if (!action) return false;
  if (action.type === "open_url" || action.type === "open_application") return true;
  if (action.type === "file_action") return action.action === "open" || action.action === "trash";
  if (action.type === "manage_window") return action.action !== "minimize";
  if (action.type === "uia_action" || action.type === "uia_find_and_act") return true;
  if (action.type === "scroll" && !action.continuous) return true;
  if (action.type === "browser_tabs") return action.action !== "list";
  return false;
}

function isSingleTabCloseAction(action) {
  return Boolean(
    (action?.type === "browser_tabs" && action.action === "close") ||
    (action?.type === "press_key" && action.key === "CTRL+W")
  );
}

function voiceFastPathKeyForIntent(intent) {
  if (!intent) return "";
  if (intent.kind === "stop_continuous_scroll") return "fast:scroll:stop";
  if (intent.kind === "clear_annotations") return "fast:annotate:clear";
  if (intent.kind === "lock_screen") return "fast:sys:lock_screen";
  if (intent.kind === "system_control") {
    const act = intent.args?.action;
    if (act === "volume_set") return `fast:sys:volume_set:${intent.args.value}`;
    if (act === "volume_delta") return `fast:sys:volume_delta:${intent.args.delta >= 0 ? "up" : "down"}`;
    if (act === "volume_mute") return "fast:sys:volume_mute";
    if (act) return `fast:sys:${act}`;
  }
  if (intent.kind === "media_control") {
    const act = intent.args?.action;
    if (act === "set_rate") return `fast:media:set_rate:${intent.args.rate}`;
    if (act === "seek") return `fast:media:seek:${intent.args.seconds}`;
    if (act) return `fast:media:${act}`;
  }
  if (intent.kind === "browser_tabs" && ["back", "forward", "reload"].includes(intent.args?.action)) {
    return `fast:browser_tabs:${intent.args.action}`;
  }
  return "";
}

function voiceFastPathKeyForAction(action) {
  if (!action) return "";
  if (action.type === "scroll" && action.continuous === "stop") return "fast:scroll:stop";
  if (action.type === "annotate_screen" && action.action === "clear") return "fast:annotate:clear";
  if (action.type === "system_control") {
    const act = action.action;
    if (act === "volume_set") return `fast:sys:volume_set:${action.value}`;
    if (act === "volume_delta") return `fast:sys:volume_delta:${action.delta >= 0 ? "up" : "down"}`;
    if (act === "volume_mute") return "fast:sys:volume_mute";
    if (act) return `fast:sys:${act}`;
  }
  if (action.type === "media_control") {
    const act = action.action;
    if (act === "set_rate") return `fast:media:set_rate:${action.rate}`;
    if (act === "seek") return `fast:media:seek:${action.seconds}`;
    if (act) return `fast:media:${act}`;
  }
  if (action.type === "browser_tabs" && ["back", "forward", "reload"].includes(action.action)) {
    return `fast:browser_tabs:${action.action}`;
  }
  return "";
}

function approvalKeysFor(action, resolvedHwnd) {
  if (action?.type === "manage_window" && Number.isSafeInteger(resolvedHwnd) && resolvedHwnd > 0 && isForegroundTarget(action.target)) {
    return [`win:${action.action || ""}:hwnd:${resolvedHwnd}`];
  }
  const keys = [semanticActionKey(action)];
  if (action?.type === "manage_window" && Number.isSafeInteger(resolvedHwnd) && resolvedHwnd > 0) {
    const hwndKey = `win:${action.action || ""}:hwnd:${resolvedHwnd}`;
    if (!keys.includes(hwndKey)) keys.push(hwndKey);
  }
  return keys;
}

function createToolExecutor({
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
  publicError,
  readOptionalKey,
  getNativeBridge,
  getBrowserBridge = () => undefined,
  getContextMemory,
  getMcpClient = () => undefined,
  getRoutineStore = () => undefined,
  getTargetScreenSize,
  capturePrimaryScreen,
  sendLiveToolResponse,
  rejectLiveToolCall,
  injectLiveContextSnapshot,
  broadcastLatencyMetrics,
  stopSession,
  setWindowMode,
  broadcast,
  logActivity,
  setTimeoutFn = setTimeout
}) {
  let lastOpenedFolderPath = "";
  const recentApprovalOutcomes = new Map();
  const recentVoiceFastPathLocks = new Map();
  let voiceDecisionBuffer = "";
  const escalationTracker = createEscalationTracker();

  async function waitForLocalVadHold() {
    if (state.localVadHoldEnabled === false) return { held: false, halted: false };
    const started = Date.now();
    let held = false;
    while (state.localVadSpeaking && Date.now() - started < 900) {
      if (Date.now() < state.voiceHaltUntil) return { held, halted: true };
      held = true;
      await new Promise((resolve) => setTimeoutFn(resolve, 40));
    }
    return { held, halted: Date.now() < state.voiceHaltUntil };
  }

  async function runAutoEscalation({ reason, action, frame, activeWindow }) {
    try {
      const mem = getContextMemory();
      const prefs = mem ? await mem.getPreferences().catch(() => ({})) : {};
      if (prefs.escalationEnabled === false) return null;
      if (!escalationTracker.canEscalateNow()) return null;
      const [plannerApiKey, geminiApiKey] = await Promise.all([
        readOptionalKey(PLANNER_KEY_FILE).catch(() => ""),
        state.activeApiKey ? Promise.resolve(state.activeApiKey) : readOptionalKey(KEY_FILE).catch(() => "")
      ]);
      const esc = await escalateStuckAction({
        reason,
        failedActionSummary: summarizeAction(action),
        activeWindow: activeWindow || frame?.activeWindow,
        recentActions: (state.sessionRecentActions || []).map((a) => `${a.tool}: ${a.summary}`),
        screenshotBase64: frame ? frameToBase64(frame) : "",
        preferences: prefs,
        plannerApiKey,
        geminiApiKey
      });
      if (esc?.guidance) {
        escalationTracker.markEscalated();
        logActivity({
          kind: "escalation",
          summary: `Üst model kurtarma (${esc.provider}/${esc.model})`,
          detail: esc.guidance.slice(0, 180)
        });
        return esc;
      }
    } catch {}
    return null;
  }

  function clearLocks({ onlyFastPath = false } = {}) {
    recentVoiceFastPathLocks.clear();
    if (!onlyFastPath) {
      recentApprovalOutcomes.clear();
      escalationTracker.reset();
    }
  }

  function rememberApprovalOutcome(action, outcome, resolvedHwnd) {
    const entry = { ...outcome, at: Date.now() };
    for (const key of approvalKeysFor(action, resolvedHwnd)) {
      recentApprovalOutcomes.set(key, entry);
    }
    while (recentApprovalOutcomes.size > 48) {
      const oldest = recentApprovalOutcomes.keys().next().value;
      if (oldest !== undefined) recentApprovalOutcomes.delete(oldest);
      else break;
    }
  }

  function recentApprovalOutcome(action, resolvedHwnd) {
    const now = Date.now();
    for (const key of approvalKeysFor(action, resolvedHwnd)) {
      const entry = recentApprovalOutcomes.get(key);
      if (!entry) continue;
      if (now - entry.at > APPROVAL_REPLAY_WINDOW_MS) {
        recentApprovalOutcomes.delete(key);
        continue;
      }
      return entry;
    }
    return undefined;
  }

  function beginVoiceDecision() {
    voiceDecisionBuffer = "";
    state.voiceDecisionActive = true;
    const bind = (accelerator, handler) => { try { globalShortcut.register(accelerator, handler); } catch {} };
    bind("Control+Alt+Y", () => resolveVoiceDecision({ approve: true }));
    bind("Control+Alt+N", () => resolveVoiceDecision({ approve: false }));
    for (let i = 1; i <= 4; i++) bind(`Control+Alt+${i}`, () => resolveVoiceDecision({ choice: i - 1 }));
  }

  function endVoiceDecision() {
    if (approvalGate.hasPending() || choiceGate.hasPending()) return;
    state.voiceDecisionActive = false;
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
    if (!state.voiceDecisionActive || !text) return;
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

  function emitActionStatus(phase, text, label = "Eylem") {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean) return;
    broadcast("action:status", {
      phase,
      label,
      text: clean.length > 160 ? `${clean.slice(0, 157).trimEnd()}…` : clean
    });
  }

  function recordSessionAction(tool, summary, ok = true, extra = {}) {
    const entry = { at: Date.now(), tool, summary: String(summary || "").slice(0, 140), ok: Boolean(ok) };
    if (extra && extra.verified === false) entry.verified = false;
    state.sessionRecentActions.push(entry);
    if (state.sessionRecentActions.length > 8) {
      state.sessionRecentActions = state.sessionRecentActions.slice(-8);
    }
    state.lastActionResult = {
      at: entry.at,
      tool: entry.tool,
      action: extra?.action || "",
      summary: entry.summary,
      target: extra?.target || "",
      ok: entry.ok,
      verified: extra?.verified !== false
    };
    try {
      state.sessionContext?.pushAction({
        tool: entry.tool,
        target: extra?.target || entry.summary,
        ok: entry.ok,
        verified: extra?.verified !== false
      });
    } catch {}
    const mem = getContextMemory();
    if (mem) void mem.recordRecent({ tool, summary: entry.summary }).catch(() => {});
  }

  async function getOpenWindowsBrief(bridge) {
    if (!bridge || typeof bridge.listWindows !== "function") return undefined;
    try {
      const wins = await listOpenWindows({ nativeBridge: bridge });
      if (!Array.isArray(wins) || wins.length === 0) return undefined;
      return wins.slice(0, 8).map((w) => ({
        hwnd: w.hwnd,
        title: String(w.title || "").slice(0, 80),
        processName: w.processName,
        ...(w.isForeground ? { active: true } : {}),
        ...(w.isMinimized ? { minimized: true } : {})
      }));
    } catch {
      return undefined;
    }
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

  async function waitForAppWindow(appName, bridge, { canProceed, attempts = 12, delayMs = 150 } = {}) {
    if (!bridge || typeof bridge.listWindows !== "function") return undefined;
    for (let i = 0; i < attempts; i++) {
      if (typeof canProceed === "function" && !canProceed()) return undefined;
      try {
        const windows = await listOpenWindows({ nativeBridge: bridge });
        const win = matchWindow(windows, { target: appName, forAppLaunch: true });
        if (win) return win;
      } catch {}
      if (i + 1 < attempts) {
        await new Promise((resolve) => setTimeoutFn(resolve, delayMs));
      }
    }
    return undefined;
  }

  function getRecentVoiceFastPathLock(action) {
    const key = voiceFastPathKeyForAction(action);
    if (!key) return undefined;
    const entry = recentVoiceFastPathLocks.get(key);
    if (!entry) return undefined;
    if (Date.now() - entry.at > VOICE_FAST_PATH_LOCK_MS) {
      recentVoiceFastPathLocks.delete(key);
      return undefined;
    }
    return entry;
  }

  function tryVoiceFastPath(sessionId, spokenText) {
    if (!spokenText || state.voiceDecisionActive || !state.computerControlEnabled || state.executionMode === "guide") {
      return false;
    }
    if (state.liveSession?.id !== sessionId) return false;
    const routineStore = getRoutineStore();
    if (routineStore && Date.now() >= state.voiceHaltUntil) {
      void routineStore.match(spokenText).then((matchedRoutine) => {
        if (!matchedRoutine) return;
        const rKey = `fast:routine:${matchedRoutine.name}`;
        const prev = recentVoiceFastPathLocks.get(rKey);
        if (prev && Date.now() - prev.at < 4000) return;
        const rLock = { at: Date.now(), label: `Rutin: ${matchedRoutine.name}`, kind: "routine", result: undefined };
        recentVoiceFastPathLocks.set(rKey, rLock);
        void executeRoutine(matchedRoutine, {
          executeParsedIntent,
          nativeBridge: getNativeBridge(),
          contextMemory: getContextMemory(),
          clipboard,
          shell,
          executionMode: state.executionMode,
          mcpClient: getMcpClient(),
          secrets: [state.activeApiKey].filter(Boolean),
          confirmAction: ({ action, reason }) => approvalGate.request({ action, reason }),
          logActivity
        }).then((res) => {
          rLock.result = res;
          recordSessionAction("routine", res.reply, res.ok !== false);
          logActivity({ kind: "fast_path", summary: `Rutin: ${matchedRoutine.name}`, detail: res.reply, ok: res.ok !== false });
          broadcast("app:notice", { message: res.reply });
        }).catch(() => {});
      }).catch(() => {});
    }
    const intent = parseLocalIntent(spokenText, { sessionContext: state.sessionContext });
    if (!isVoiceFastPathIntent(intent)) return false;
    const key = voiceFastPathKeyForIntent(intent);
    if (!key) return false;
    if (Date.now() < state.voiceHaltUntil && intent.kind !== "stop_continuous_scroll") return false;

    const lockEntry = { at: Date.now(), label: intent.label, kind: intent.kind, result: undefined };
    if (intent.kind === "stop_continuous_scroll") {
      const stopped = overlayController.stopContinuousScroll();
      lockEntry.result = { stopped, active: false };
      recentVoiceFastPathLocks.set(key, lockEntry);
      recordSessionAction("scroll", intent.label, true);
      logActivity({ kind: "fast_path", summary: intent.label, ok: true });
      return true;
    }
    if (intent.kind === "clear_annotations") {
      const res = overlayController.clearAllScreenAnnotations();
      lockEntry.result = res;
      recentVoiceFastPathLocks.set(key, lockEntry);
      recordSessionAction("annotate_screen", intent.label, true);
      logActivity({ kind: "fast_path", summary: intent.label, ok: true });
      return true;
    }
    if (intent.kind === "system_control" || intent.kind === "lock_screen") {
      const bridge = getNativeBridge();
      if (!bridge || typeof bridge.systemControl !== "function") return false;
      recentVoiceFastPathLocks.set(key, lockEntry);
      const actionName = intent.kind === "lock_screen" ? "lock_screen" : intent.args.action;
      const payload = intent.kind === "lock_screen"
        ? { action: "lock_screen" }
        : {
            action: intent.args.action,
            value: intent.args.value,
            delta: intent.args.delta,
            mute: intent.args.mute === undefined ? undefined : (intent.args.mute ? 1 : 0)
          };
      lockEntry.promise = Promise.resolve(bridge.systemControl(payload))
        .then((res) => {
          lockEntry.result = res;
          const failed = res?.ok === false || res?.error || (actionName === "lock_screen" && res?.locked === false);
          recordSessionAction("system_control", failed ? `${intent.label} -> doğrulanamadı` : intent.label, !failed, { action: actionName, verified: res?.verified !== false });
          logActivity({ kind: "fast_path", summary: intent.label, ok: !failed, detail: failed ? String(res?.error || "Doğrulanamadı") : undefined });
          return res;
        })
        .catch((error) => {
          recordSessionAction("system_control", `${intent.label} -> HATA: ${error?.message || "bilinmeyen hata"}`, false, { action: actionName, verified: false });
          logActivity({ kind: "error", summary: intent.label, detail: error?.message || "Sistem komutu uygulanamadı.", ok: false });
          if (recentVoiceFastPathLocks.get(key) === lockEntry) {
            recentVoiceFastPathLocks.delete(key);
          }
          return null;
        });
      return true;
    }
    if (intent.kind === "media_control") {
      const browserBridge = getBrowserBridge();
      if (!browserBridge?.isConnected?.()) return false;
      recentVoiceFastPathLocks.set(key, lockEntry);
      const payload = {
        action: intent.args.action,
        ...(intent.args.rate !== undefined ? { rate: intent.args.rate } : {}),
        ...(intent.args.seconds !== undefined ? { seconds: intent.args.seconds } : {})
      };
      lockEntry.promise = Promise.resolve(browserBridge.execute("media", payload))
        .then((res) => {
          lockEntry.result = res;
          const ok = res?.ok !== false;
          const verified = ok && res?.verified !== false;
          if (res && typeof res === "object" && res.found) {
            state.sessionContext?.setMedia({
              paused: res.paused,
              currentTime: res.currentTime,
              duration: res.duration,
              playbackRate: res.playbackRate
            });
          }
          recordSessionAction("media_control", verified ? intent.label : `${intent.label} -> doğrulanamadı`, ok, { verified });
          logActivity({ kind: "fast_path", summary: intent.label, ok: verified, detail: verified ? undefined : String(res?.note || res?.error || "Doğrulanamadı") });
          return res;
        })
        .catch((error) => {
          recordSessionAction("media_control", `${intent.label} -> HATA: ${error?.message || "bilinmeyen hata"}`, false, { verified: false });
          logActivity({ kind: "error", summary: intent.label, detail: error?.message || "Medya komutu uygulanamadı.", ok: false });
          if (recentVoiceFastPathLocks.get(key) === lockEntry) {
            recentVoiceFastPathLocks.delete(key);
          }
          return null;
        });
      return true;
    }
    if (intent.kind === "browser_tabs" && ["back", "forward", "reload"].includes(intent.args?.action)) {
      const browserBridge = getBrowserBridge();
      const bridge = getNativeBridge();
      if (!browserBridge?.isConnected?.() && (!bridge || typeof bridge.browserTabs !== "function")) return false;
      recentVoiceFastPathLocks.set(key, lockEntry);
      const tabAction = intent.args.action;
      const runTab = async () => {
        if (browserBridge?.isConnected?.()) {
          try {
            return await browserBridge.execute("tabs", { action: tabAction });
          } catch {}
        }
        if (bridge && typeof bridge.browserTabs === "function") {
          return bridge.browserTabs({ action: tabAction, hwnd: 0, allowPhysical: state.executionMode !== "background" });
        }
        throw new Error("Tarayıcı sekme eylemi çalıştırılamadı.");
      };
      lockEntry.promise = runTab()
        .then((res) => {
          lockEntry.result = res;
          const ok = res?.ok !== false;
          recordSessionAction("browser_tabs", ok ? intent.label : `${intent.label} -> HATA`, ok, { action: tabAction, verified: ok });
          logActivity({ kind: "fast_path", summary: intent.label, ok });
          state.liveScreenFeed?.nudge?.(150);
          return res;
        })
        .catch((error) => {
          recordSessionAction("browser_tabs", `${intent.label} -> HATA: ${error?.message || "bilinmeyen hata"}`, false, { action: tabAction, verified: false });
          logActivity({ kind: "error", summary: intent.label, detail: error?.message || "Tarayıcı komutu uygulanamadı.", ok: false });
          if (recentVoiceFastPathLocks.get(key) === lockEntry) {
            recentVoiceFastPathLocks.delete(key);
          }
          return null;
        });
      return true;
    }
    return false;
  }

  async function requestActionApproval({ sessionId, call, action, reason, expectedHwnd = 0, expectedPid = 0 }) {
    const previous = recentApprovalOutcome(action, expectedHwnd);
    if (previous?.approved === false) return false;
    if (previous?.approved) return true;
    if (typeof state.actionApprovalHandler === "function") {
      return state.actionApprovalHandler({ sessionId, call, action, reason, expectedHwnd, expectedPid });
    }
    return approvalGate.request({ action, reason, expectedHwnd, expectedPid });
  }

  async function ensureLocalApproval(sessionId, call, action, { resolvedHwnd, resolvedWindow, reasonOverride } = {}) {
    const risk = classifyActionRisk(action);
    if (!risk.requiresApproval) return { ok: true };
    const reason = reasonOverride || action.riskReason || risk.reason || "Bu sonuç doğuran işlem kullanıcı onayı gerektiriyor.";
    const previous = recentApprovalOutcome(action, resolvedHwnd);
    if (previous?.approved === false) {
      logActivity({
        kind: "denied",
        summary: summarizeAction(action),
        detail: "Kısa süre önce reddedilen eylem için yeniden onay istenmedi."
      });
      rejectLiveToolCall(sessionId, call, "Kullanıcı bu işlemi az önce reddetti. Aynı eylem için yeniden onay isteme ve eylemi tekrar deneme; kullanıcıya kısaca iptal edildiğini bildir.");
      return { ok: false, message: "İşlem kullanıcı tarafından reddedildi." };
    }
    if (previous?.approved && previous?.executed && action.type === "manage_window" && action.action === "close" && !resolvedWindow && state.nativeBridge && typeof state.nativeBridge.listWindows === "function") {
      sendLiveToolResponse(sessionId, call, {
        output: { executed: true, alreadyClosed: true, cursorFree: true, action: action.type }
      }, undefined, { scheduling: "SILENT" });
      return { ok: false, alreadyClosed: true };
    }
    if (!previous?.approved) {
      const approvalTargetAction = resolvedHwnd && !action.hwnd ? { ...action, hwnd: resolvedHwnd } : action;
      const bindToWindow = isWindowBoundAction(action);
      const expectedHwnd = bindToWindow ? (resolvedHwnd || state.lastComputerFrame?.activeWindow?.hwnd || 0) : 0;
      const expectedPid = bindToWindow ? (resolvedWindow?.pid || state.lastComputerFrame?.activeWindow?.pid || 0) : 0;
      const approved = await requestActionApproval({ sessionId, call, action: approvalTargetAction, reason, expectedHwnd, expectedPid });
      if (!approved) {
        if (state.lastApprovalClearSuperseded) {
          rejectLiveToolCall(sessionId, call, "Bu onay isteği daha yeni bir istekle değiştirildi; bu adım atlandı.", { scheduling: "SILENT" });
          return { ok: false, message: "Onay isteği güncellendi." };
        }
        if (state.lastApprovalClearTargetChanged) {
          rejectLiveToolCall(sessionId, call, "Onay beklerken aktif pencere değiştiği için bu işlem güvenlik nedeniyle iptal edildi. Önce ekranı ve aktif pencereyi yeniden kontrol et.");
          return { ok: false, message: "Hedef pencere değiştiği için onay iptal edildi." };
        }
        rememberApprovalOutcome(action, { approved: false }, resolvedHwnd);
        logActivity({ kind: "denied", summary: summarizeAction(action), detail: "Kullanıcı onaylamadı." });
        rejectLiveToolCall(sessionId, call, "Kullanıcı bu yüksek riskli işlemi onaylamadı ve iptal etti. Aynı eylem için yeniden onay isteme veya tekrar deneme; kullanıcıya kısaca iptal edildiğini bildir.");
        return { ok: false, message: "İşlem kullanıcı tarafından reddedildi." };
      }
      rememberApprovalOutcome(action, { approved: true, executed: false }, resolvedHwnd);
    }
    if (!state.computerControlEnabled || state.liveSession?.id !== sessionId) {
      logActivity({ kind: "denied", summary: summarizeAction(action), detail: "Onay sonrası oturum kapandı." });
      rejectLiveToolCall(sessionId, call, "Onaydan sonra bilgisayar kontrolü kapandığı için işlem uygulanmadı.");
      return { ok: false, message: "Bilgisayar kontrolü kapalı." };
    }
    return { ok: true };
  }

  function beginComputerAction() {
    state.computerActionGeneration++;
    state.computerActionInFlight = true;
  }

  function getFrameUiaBounds() {
    const lastComputerFrame = state.lastComputerFrame;
    const bounds = {};
    if (Number.isFinite(lastComputerFrame?.originX)) bounds.originX = lastComputerFrame.originX;
    if (Number.isFinite(lastComputerFrame?.originY)) bounds.originY = lastComputerFrame.originY;
    if (lastComputerFrame?.screenSize?.width > 1 && lastComputerFrame?.screenSize?.height > 1) {
      bounds.screenW = lastComputerFrame.screenSize.width;
      bounds.screenH = lastComputerFrame.screenSize.height;
    }
    return bounds;
  }

  async function waitForVisualChange(prevFrame, { sessionId, maxWaitMs = 90, stepMs = 30, useAdaptive = false, markX, markY } = {}) {
    const markOpts = Number.isInteger(markX) && Number.isInteger(markY) ? { markX, markY } : {};
    if (!useAdaptive) {
      if (maxWaitMs > 0) await new Promise((resolve) => setTimeoutFn(resolve, maxWaitMs));
      if (!state.computerControlEnabled || state.liveSession?.id !== sessionId) return undefined;
      return capturePrimaryScreen(markOpts);
    }
    const deadline = Date.now() + maxWaitMs;
    const skipOpts = prevFrame?.rawPixelHash
      ? { skipRawHash: prevFrame.rawPixelHash }
      : (prevFrame?.pixelHash ? { skipHash: prevFrame.pixelHash } : {});
    while (state.computerControlEnabled && state.liveSession?.id === sessionId) {
      await new Promise((resolve) => setTimeoutFn(resolve, stepMs));
      if (!state.computerControlEnabled || state.liveSession?.id !== sessionId) return undefined;
      const shot = await capturePrimaryScreen({ ...skipOpts, ...markOpts });
      if (!shot.unchanged) return shot;
      if (Date.now() >= deadline) break;
    }
    if (!state.computerControlEnabled || state.liveSession?.id !== sessionId) return undefined;
    return capturePrimaryScreen(markOpts);
  }

  async function executeCursorFreeAction(sessionId, call, action, { isLastInBatch = true } = {}) {
    if (state.computerActionInFlight) {
      rejectLiveToolCall(sessionId, call, "Önce devam eden bilgisayar eyleminin bitmesini bekle.");
      return { executed: false, message: "Başka bir eylem sürüyor." };
    }
    if (!state.computerControlEnabled || state.liveSession?.id !== sessionId) {
      rejectLiveToolCall(sessionId, call, "Bilgisayar kontrolü kapalı.");
      return { executed: false, message: "Bilgisayar kontrolü kapalı." };
    }

    if (action.type === "manage_window" && isSelfPusulaTarget(action.target) && !/klas[öo]r|explorer/i.test(action.purpose || "")) {
      if (action.action === "close") {
        rejectLiveToolCall(sessionId, call, "Pusula Dive'ı çentiğe küçültmek için manage_window(minimize, target:'Pusula Dive'), görüşmeyi bitirmek için stop_conversation kullan.");
        return { executed: false, message: "Pusula Dive penceresi doğrudan kapatılmadı." };
      }
      const nextMode = action.action === "minimize" ? "compact" : "expanded";
      setWindowMode(nextMode);
      const selfResult = { selfWindow: true, action: action.action, title: "Pusula Dive", windowMode: nextMode, ok: true };
      const summary = summarizeAction(action);
      recordSessionAction(action.type, summary, true);
      logActivity({ kind: "cursor_free", summary, ok: true });
      sendLiveToolResponse(sessionId, call, {
        output: { executed: true, cursorFree: true, action: action.type, result: selfResult }
      }, undefined, { scheduling: isLastInBatch ? "WHEN_IDLE" : "SILENT" });
      return { executed: true, cursorFree: true, result: selfResult };
    }

    if (action.type === "open_application" && isSelfPusulaTarget(action.name)) {
      setWindowMode("expanded");
      const selfResult = { name: "Pusula Dive", selfWindow: true, windowMode: "expanded", opened: true, ok: true };
      const summary = summarizeAction(action);
      recordSessionAction(action.type, summary, true);
      logActivity({ kind: "cursor_free", summary, ok: true });
      sendLiveToolResponse(sessionId, call, {
        output: { executed: true, cursorFree: true, action: action.type, result: selfResult }
      }, undefined, { scheduling: isLastInBatch ? "WHEN_IDLE" : "SILENT" });
      return { executed: true, cursorFree: true, result: selfResult };
    }

    let resolvedWindow;
    if (action.type === "manage_window" && state.nativeBridge && typeof state.nativeBridge.listWindows === "function") {
      try {
        const windows = await listOpenWindows({ nativeBridge: state.nativeBridge });
        resolvedWindow = matchWindow(windows, { hwnd: action.hwnd, target: action.target });
      } catch {}
    }
    const resolvedHwnd = resolvedWindow?.hwnd || action.hwnd;

    if (action.type === "manage_window" && action.action === "close") {
      const combinedCloseText = `${action.target || ""} ${action.purpose || ""}`;
      const isStandalonePhotoWindow = Boolean(
        resolvedWindow && STANDALONE_PHOTO_PROCESS_RE.test(resolvedWindow.processName || "")
      );
      if (isModalCloseTargetText(action.target, action.purpose) && !isStandalonePhotoWindow) {
        const msg = "Uygulama içi açılır pencere, durum, panel, fotoğraf veya önizlemeyi kapatmak için manage_window(close) çağırma (tüm uygulamayı/tarayıcıyı kapatır). press_key('ESC') bas veya kutunun kendi Kapat/X düğmesine tıkla.";
        rejectLiveToolCall(sessionId, call, msg);
        return { executed: false, message: msg };
      }
      if (resolvedWindow && isBrowserProcess(resolvedWindow.processName) &&
          TAB_OR_PDF_CLOSE_RE.test(combinedCloseText) &&
          !EXPLICIT_FULL_CLOSE_RE.test(combinedCloseText)) {
        const msg = "Bu hedef tarayıcıdaki bir PDF veya sekme görünüyor; manage_window(close) tüm tarayıcıyı kapatır. Sadece bu sekmeyi kapatmak için browser_tabs(action:'close') çağır.";
        rejectLiveToolCall(sessionId, call, msg);
        return { executed: false, message: msg };
      }
    }

    let approvalReasonOverride;
    if (action.type === "file_action" && action.action === "trash_all") {
      try {
        const preview = await executeFileAction(
          { action: "list", path: action.path },
          { baseDirs: lastOpenedFolderPath ? [lastOpenedFolderPath] : [] }
        );
        const fileCount = Array.isArray(preview?.items) ? preview.items.filter((i) => i.type === "file").length : 0;
        const folderLabel = path.basename(preview?.path || action.path);
        approvalReasonOverride = fileCount > 0
          ? `"${folderLabel}" klasöründeki ${fileCount} dosya geri dönüşüm kutusuna taşınacak (alt klasörlere dokunulmaz).`
          : `"${folderLabel}" klasöründeki eşleşen dosyalar geri dönüşüm kutusuna taşınacak.`;
      } catch {}
    }
    if (action.type === "manage_window" && action.action === "close" &&
        resolvedWindow && isBrowserProcess(resolvedWindow.processName)) {
      let tabSuffix = "";
      if (state.nativeBridge && typeof state.nativeBridge.browserTabs === "function") {
        try {
          const tabInfo = await state.nativeBridge.browserTabs({ action: "list", hwnd: resolvedWindow.hwnd });
          if (Number.isInteger(tabInfo?.count) && tabInfo.count > 1) {
            tabSuffix = ` (${tabInfo.count} sekme)`;
          }
        } catch {}
      }
      approvalReasonOverride = `Tüm ${resolvedWindow.processName} tarayıcı penceresi${tabSuffix} kapatılacak; yalnızca bir sekme kapatmak istiyorsan iptal et.`;
    }

    if (requiresLocalApproval(action)) {
      const approval = await ensureLocalApproval(sessionId, call, action, { resolvedHwnd, resolvedWindow, reasonOverride: approvalReasonOverride });
      if (approval.alreadyClosed) return { executed: true, cursorFree: true, alreadyClosed: true };
      if (!approval.ok) return { executed: false, message: approval.message || "İşlem kullanıcı tarafından reddedildi." };
    }

    const bridge = getNativeBridge();
    beginComputerAction();
    emitActionStatus("working", `Şu an yapıyorum: ${summarizeAction(action)}`, "Çalışıyor");
    const abortController = new AbortController();
    state.activeActionAbortController = abortController;
    try {
      let result;
      let parts;
      const shared = await executeSharedToolAction(action, {
        bridge,
        browserBridge: getBrowserBridge(),
        clipboard,
        shell,
        overlayController,
        contextMemory: getContextMemory(),
        mcpClient: getMcpClient(),
        executionMode: state.executionMode,
        secrets: state.activeApiKey ? [state.activeApiKey] : [],
        signal: abortController.signal,
        sessionId,
        captureQuality: SCREEN_VERIFY_QUALITY,
        getFrameBounds: async () => {
          const b = getFrameUiaBounds();
          if (b.screenW) return b;
          const size = state.lastComputerFrame?.screenSize || await getTargetScreenSize();
          return {
            originX: Number.isFinite(state.lastComputerFrame?.originX) ? state.lastComputerFrame.originX : 0,
            originY: Number.isFinite(state.lastComputerFrame?.originY) ? state.lastComputerFrame.originY : 0,
            screenW: size.width,
            screenH: size.height
          };
        },
        onRemembered: async (saved) => {
          await injectLiveContextSnapshot(sessionId, {
            activeWindow: state.lastComputerFrame?.activeWindow,
            memoryNote: `${saved.key}: ${saved.value}`,
            reason: "hafıza güncellendi",
            force: true
          });
        }
      });
      if (shared.handled) {
        result = shared.result;
        parts = shared.parts;
      } else if (action.type === "manage_window") {
        const combinedCloseText = `${action.target || ""} ${action.purpose || ""}`;
        const wantsCloseAll = action.action === "close" &&
          (action.closeAll === true || EXPLICIT_FULL_CLOSE_RE.test(combinedCloseText));
        result = await manageWindow({
          action: action.action,
          target: action.target,
          hwnd: resolvedHwnd || action.hwnd,
          nativeBridge: bridge
        });
        if (action.action === "close" && bridge && typeof bridge.listWindows === "function") {
          const targetProc = resolvedWindow?.processName || result?.processName;
          if (wantsCloseAll && targetProc && typeof bridge.manageWindow === "function") {
            try {
              const siblingWindows = matchAllWindows(await listOpenWindows({ nativeBridge: bridge }), { processName: targetProc });
              for (const sibling of siblingWindows) {
                if (sibling.hwnd && sibling.hwnd !== result?.hwnd) {
                  await bridge.manageWindow(sibling.hwnd, "close").catch(() => {});
                }
              }
            } catch {}
          }
          if (targetProc) {
            try {
              const afterWins = matchAllWindows(await listOpenWindows({ nativeBridge: bridge }), { processName: targetProc });
              if (afterWins.length > 0) {
                result = {
                  ...result,
                  remainingProcessWindows: afterWins.length,
                  remainingTitles: afterWins.slice(0, 4).map((w) => String(w.title || "").slice(0, 60)),
                  ...(wantsCloseAll ? {
                    ok: false,
                    closed: false,
                    stillOpen: true,
                    hint: `UYARI: ${targetProc} uygulamasının hâlâ ${afterWins.length} açık penceresi var; 'tamamen kapattım' DEME, kalan pencereleri de kapat veya kullanıcıya bildir.`
                  } : {})
                };
              } else if (wantsCloseAll) {
                result = { ...result, remainingProcessWindows: 0 };
              }
            } catch {}
          }
        }
        if (action.action === "close" && result?.closed !== false) {
          rememberApprovalOutcome(action, { approved: true, executed: true }, resolvedHwnd || result?.hwnd);
        }
      } else if (action.type === "open_application") {
        const canProceed = () => state.computerControlEnabled && state.liveSession?.id === sessionId;
        const wantsNewInstance = /\byeni\b/i.test(action.purpose || "");
        let existingWin;
        if (!wantsNewInstance && !MULTI_INSTANCE_APP_RE.test(action.name) &&
            bridge && typeof bridge.listWindows === "function" && typeof bridge.manageWindow === "function") {
          try {
            const wins = await listOpenWindows({ nativeBridge: bridge });
            existingWin = matchWindow(wins, { target: action.name, forAppLaunch: true });
          } catch {}
        }
        if (existingWin) {
          await bridge.manageWindow(existingWin.hwnd, "focus").catch(() => {});
          result = {
            name: action.name,
            reusedExistingWindow: true,
            windowFound: true,
            hwnd: existingWin.hwnd,
            title: existingWin.title,
            processName: existingWin.processName
          };
        } else {
          result = await openWindowsApp(action.name, { canProceed });
          const foundWin = await waitForAppWindow(result.name || action.name, bridge, { canProceed });
          if (foundWin) {
            if (!foundWin.isForeground && bridge && typeof bridge.manageWindow === "function") {
              await bridge.manageWindow(foundWin.hwnd, "focus").catch(() => {});
            }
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
        }
      } else if (action.type === "file_action") {
        let beforeHwnds;
        let existingFileWin;
        if (action.action === "open" && bridge && typeof bridge.listWindows === "function") {
          try {
            const wins = await listOpenWindows({ nativeBridge: bridge });
            beforeHwnds = new Set(wins.map((w) => w.hwnd));
            if (!/\byeni\b/i.test(action.purpose || "") && typeof bridge.manageWindow === "function") {
              const reqBase = path.basename(action.path || "");
              const reqExt = path.extname(reqBase);
              const reqStem = reqExt ? reqBase.slice(0, -reqExt.length) : reqBase;
              for (const candidate of [reqBase, reqStem].filter((s) => s && s.length >= 2)) {
                try {
                  const matched = matchWindow(wins, { target: candidate });
                  const isExplorerForFile = Boolean(reqExt) && /^explorer(?:\.exe)?$/i.test(matched?.processName || "");
                  if (matched && !isExplorerForFile) {
                    const winTitleFold = foldTr(matched.title || "");
                    const baseFold = foldTr(reqBase);
                    const stemFold = foldTr(reqStem);
                    if (winTitleFold.includes(baseFold) || (stemFold.length >= 2 && winTitleFold.includes(stemFold))) {
                      existingFileWin = matched;
                      break;
                    }
                  }
                } catch {}
              }
            }
          } catch {}
        }
        if (existingFileWin && action.action === "open") {
          await bridge.manageWindow(existingFileWin.hwnd, "focus").catch(() => {});
          result = {
            path: action.path,
            opened: true,
            reusedExistingWindow: true,
            windowFound: true,
            hwnd: existingFileWin.hwnd,
            title: existingFileWin.title,
            processName: existingFileWin.processName
          };
        } else {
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
              secrets: state.activeApiKey ? [state.activeApiKey] : [],
              baseDirs: lastOpenedFolderPath ? [lastOpenedFolderPath] : []
            }
          );
          if (action.action === "open" && result?.isDirectory && result?.path) {
            lastOpenedFolderPath = result.path;
          }
          if (action.action === "open" && bridge && typeof bridge.listWindows === "function" && typeof bridge.manageWindow === "function") {
            const baseName = path.basename(result.path || action.path || "");
            const stem = baseName.replace(/\.[^.]+$/, "");
            let openedWin;
            for (let attempt = 0; attempt < 4; attempt++) {
              if (!state.computerControlEnabled || state.liveSession?.id !== sessionId) break;
              await new Promise((resolve) => setTimeoutFn(resolve, attempt === 0 ? 120 : 90));
              try {
                const wins = await listOpenWindows({ nativeBridge: bridge });
                openedWin = (beforeHwnds && wins.find((w) => !beforeHwnds.has(w.hwnd))) || undefined;
                if (!openedWin && stem) {
                  try { openedWin = matchWindow(wins, { target: stem }); } catch {}
                }
                if (openedWin) break;
              } catch {}
            }
            if (openedWin) {
              await bridge.manageWindow(openedWin.hwnd, "focus").catch(() => {});
              result = {
                ...result,
                windowFound: true,
                hwnd: openedWin.hwnd,
                title: openedWin.title,
                processName: openedWin.processName
              };
            }
          }
        }
      } else if (action.type === "uia_find_and_act") {
        if (!bridge) throw new Error("Tek adımda UIA eylemi için yerel C motoru gerekli.");
        let targetHwnd = action.hwnd || 0;
        if (!targetHwnd && action.target && action.target !== action.query) {
          if (isTaskbarTarget(action.target)) {
            targetHwnd = -1;
          } else {
            try {
              const windows = await listOpenWindows({ nativeBridge: bridge });
              targetHwnd = matchWindow(windows, { target: action.target }).hwnd;
            } catch {}
          }
        }
        try {
          result = await findAndAct(bridge, {
            hwnd: targetHwnd,
            query: action.query,
            role: action.role,
            action: action.action,
            text: action.text,
            submit: action.submit === true,
            clearFirst: action.clearFirst === true,
            doubleClick: action.doubleClick === true,
            paceMs: action.paceMs || 0,
            direction: action.direction,
            occurrence: action.occurrence,
            ...(Number.isInteger(action.nearX) && Number.isInteger(action.nearY) ? { nearX: action.nearX, nearY: action.nearY } : {}),
            ...getFrameUiaBounds(),
            allowPhysical: state.executionMode !== "background",
            preferUia: state.executionMode === "auto"
          }, { canProceed: () => state.computerControlEnabled && state.liveSession?.id === sessionId && !abortController.signal.aborted });
        } catch (err) {
          const fallbackMatch = ["invoke", "toggle", "select"].includes(action.action) &&
            state.executionMode !== "background" && state.executionMode !== "guide" &&
            typeof bridge.sendInput === "function" &&
            /cx:(\d+),\s*cy:(\d+)/i.exec(err?.message || "");
          if (!fallbackMatch) throw err;
          const cx = Number(fallbackMatch[1]);
          const cy = Number(fallbackMatch[2]);
          const screenSize = state.lastComputerFrame?.screenSize || await getTargetScreenSize();
          const originX = Number.isFinite(state.lastComputerFrame?.originX) ? state.lastComputerFrame.originX : 0;
          const originY = Number.isFinite(state.lastComputerFrame?.originY) ? state.lastComputerFrame.originY : 0;
          const pt = mapNormalizedPoint(cx, cy, screenSize.width, screenSize.height);
          await bridge.sendInput({ action: action.doubleClick ? "double_click" : "click", x: originX + pt.x, y: originY + pt.y });
          result = { matched: true, name: action.query, patternUsed: "click_fallback", cx, cy, cursorFree: false };
        }
      } else if (action.type === "delegate_planner") {
        const mem = getContextMemory();
        const prefs = mem ? await mem.getPreferences().catch(() => ({})) : {};
        const provider = prefs.plannerProvider || "none";
        const storedPlannerKey = await readOptionalKey(PLANNER_KEY_FILE);
        const effectiveProvider = provider === "none" && (state.activeApiKey || storedPlannerKey) ? "gemini" : provider;
        const plannerKey = storedPlannerKey || (effectiveProvider === "gemini" ? (state.activeApiKey || await readOptionalKey(KEY_FILE)) : "");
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

      if (!state.computerControlEnabled || state.liveSession?.id !== sessionId) {
        return { executed: true, message: "Eylem tamamlandı ancak oturum kapandı." };
      }

      overlayController.showActionFocus(action, null, result, state.lastComputerFrame?.screenSize);

      let screenChanged;
      let verificationNote;
      let activeWindow;
      if (isLastInBatch && needsPostActionVisualVerify(action) && state.lastComputerFrame?.sessionId === sessionId) {
        const prevFrame = state.lastComputerFrame;
        const useAdaptive = Boolean(bridge && typeof bridge.capture === "function" && prevFrame.pixelHash);
        const maxWaitMs = action.type === "open_application" && result?.windowFound === false
          ? 550
          : ["open_url", "open_application", "browser_tabs"].includes(action.type)
            ? 340
            : (action.submit ? 240 : 220);
        try {
          const markOpts = (action.type === "uia_find_and_act" && Number.isInteger(result?.cx) && Number.isInteger(result?.cy))
            ? { markX: result.cx, markY: result.cy }
            : {};
          let fresh = await waitForVisualChange(prevFrame, {
            sessionId,
            maxWaitMs,
            stepMs: 35,
            useAdaptive,
            ...markOpts
          });
          if (fresh && state.computerControlEnabled && state.liveSession?.id === sessionId) {
            screenChanged = framesDiffer(fresh, prevFrame);
            if (screenChanged === false &&
                action.type === "uia_find_and_act" &&
                ["invoke", "toggle", "select"].includes(action.action) &&
                result?.patternUsed !== "click_fallback" &&
                Number.isFinite(result?.cx) && Number.isFinite(result?.cy) &&
                state.executionMode !== "background" && state.executionMode !== "guide" &&
                bridge && typeof bridge.sendInput === "function") {
              const screenSize = prevFrame.screenSize || await getTargetScreenSize();
              const originX = Number.isFinite(prevFrame.originX) ? prevFrame.originX : 0;
              const originY = Number.isFinite(prevFrame.originY) ? prevFrame.originY : 0;
              const pt = mapNormalizedPoint(result.cx, result.cy, screenSize.width, screenSize.height);
              const retryDouble = Boolean(action.doubleClick || result?.role === "listitem" && /explorer/i.test(prevFrame?.activeWindow?.processName || ""));
              await bridge.sendInput({ action: retryDouble ? "double_click" : "click", x: originX + pt.x, y: originY + pt.y });
              result = { ...result, patternUsed: `${result.patternUsed || "uia"}+${retryDouble ? "double_click_fallback" : "click_fallback"}`, cursorFree: false };
              const retryFresh = await waitForVisualChange(prevFrame, {
                sessionId,
                maxWaitMs: 140,
                stepMs: 25,
                useAdaptive,
                ...markOpts
              });
              if (retryFresh) {
                fresh = retryFresh;
                screenChanged = framesDiffer(fresh, prevFrame);
              }
            }
            if (fresh.activeWindow) activeWindow = fresh.activeWindow;
            state.lastComputerFrame = { ...fresh, at: Date.now(), sessionId };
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
            if (screenChanged === false && (["uia_action", "uia_find_and_act", "browser_tabs"].includes(action.type) || (action.type === "scroll" && !action.continuous))) {
              verificationNote = "UYARI: Ekran görüntüsü eylemden önceyle aynı; işlem gerçekleşmemiş olabilir. ASLA 'yaptım/gittim/gönderdim' deme, kırmızı '+' nişangâhını kontrol et veya alternatif yöntem dene.";
            } else if (action.type === "browser_tabs" && action.action === "close") {
              verificationNote = "1 sekme kapatıldı. Kullanıcı yeni bir kapatma komutu vermedikçe başka sekme kapatma; kısaca bildir ve bekle.";
            } else if (["uia_action", "uia_find_and_act", "browser_tabs"].includes(action.type)) {
              verificationNote = "Güncel ekran eklendi. Kullanıcının ASIL görevi ekranda eksiksiz tamamlandıysa kısa bildir; hâlâ kalan adım varsa konuşmadan doğrudan sonraki aracı çağır.";
            }
          }
        } catch {}
      }

      if (!activeWindow) activeWindow = await getForegroundWindowSummary(bridge);
      if (action.type === "open_application" && result?.windowFound === false && bridge && typeof bridge.listWindows === "function") {
        try {
          const canProceed = () => state.computerControlEnabled && state.liveSession?.id === sessionId;
          const lateWin = await waitForAppWindow(result.name || action.name, bridge, { canProceed, attempts: 3, delayMs: 120 });
          if (lateWin) {
            if (!lateWin.isForeground && typeof bridge.manageWindow === "function") {
              await bridge.manageWindow(lateWin.hwnd, "focus").catch(() => {});
            }
            const { hint: _ignoredHint, ...restResult } = result;
            result = {
              ...restResult,
              windowFound: true,
              hwnd: lateWin.hwnd,
              title: lateWin.title,
              processName: lateWin.processName
            };
          }
        } catch {}
      }
      syncActionSessionContext(state.sessionContext, { action, result, activeWindow });
      const verified = isSharedActionVerified(action, result, { screenChanged });
      if (verified === false && !verificationNote) {
        verificationNote = action.type === "media_control"
          ? `UYARI: ${result?.note || result?.error || "Medya işlemi doğrulanamadı."} Başarılı olduğunu iddia etme.`
          : "UYARI: Bu eylem ekrandan doğrulanamadı; başarılı olduğunu iddia etme, gerekirse alternatif yöntem dene.";
      }
      if (action.type === "media_control" && result && typeof result === "object") {
        if (action.action === "set_rate" && typeof result.appliedRate === "number" && typeof action.rate === "number" && Math.abs(result.appliedRate - action.rate) > 0.01) {
          verificationNote = `Oynatıcı istenen ${action.rate}x hızı uygulamadı; raporlanan hız ${result.appliedRate}x. Daha yüksek bir hızı uygulandı diye bildirme.`;
        }
      }
      const changed = action.type === "run_command"
        ? Boolean(result?.ok)
        : action.type === "manage_window" && action.action === "close"
          ? result?.closed !== false
          : (typeof screenChanged === "boolean" && ["uia_action", "uia_find_and_act", "browser_tabs"].includes(action.type))
            ? screenChanged
            : verified;
      repeatGuard.record(action, { changed });
      const summary = summarizeAction(action);
      recordSessionAction(action.type, summary, changed, { verified, target: action.target || action.name || "", action: action.action || "" });
      logActivity({ kind: "cursor_free", summary, ok: changed && verified });
      emitActionStatus(changed && verified ? "done" : "warn", changed && verified ? `Tamamlandı: ${summary}` : `Doğrulanamadı: ${summary}`, changed && verified ? "Tamamlandı" : "Kontrol");

      const point = result && Number.isFinite(result.cx) && Number.isFinite(result.cy)
        ? { x: result.cx, y: result.cy }
        : undefined;
      const cursor = Number.isInteger(state.lastComputerFrame?.cursorX) && Number.isInteger(state.lastComputerFrame?.cursorY)
        ? { x: state.lastComputerFrame.cursorX, y: state.lastComputerFrame.cursorY }
        : undefined;
      const openWindows = isLastInBatch && ["manage_window", "open_application"].includes(action.type)
        ? await getOpenWindowsBrief(bridge)
        : undefined;

      sendLiveToolResponse(sessionId, call, {
        output: {
          executed: true,
          cursorFree: result?.cursorFree !== false,
          action: action.type,
          verified,
          result,
          ...(point ? { point } : {}),
          ...(cursor ? { cursor } : {}),
          ...(typeof screenChanged === "boolean" ? { screenChanged } : {}),
          ...(verificationNote ? { verificationNote } : {}),
          ...(activeWindow ? { activeWindow } : {}),
          ...(openWindows ? { openWindows } : {})
        }
      }, parts, { scheduling: isLastInBatch ? "WHEN_IDLE" : "SILENT" });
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
      if (state.activeActionAbortController === abortController) state.activeActionAbortController = undefined;
      state.computerActionInFlight = false;
    }
  }

  async function executeComputerAction(sessionId, call, action, screenSize, { isLastInBatch = true } = {}) {
    if (state.computerActionInFlight) {
      rejectLiveToolCall(sessionId, call, "Önce devam eden bilgisayar eyleminin bitmesini bekle.");
      return { executed: false, message: "Başka bir eylem sürüyor." };
    }
    if (!state.computerControlEnabled || state.liveSession?.id !== sessionId ||
        !state.lastComputerFrame || state.lastComputerFrame.sessionId !== sessionId ||
        Date.now() - state.lastComputerFrame.at > COMPUTER_FRAME_MAX_AGE_MS) {
      const message = "Canlı ekran artık güncel değil; eylem yapılmadı.";
      rejectLiveToolCall(sessionId, call, message);
      broadcast("computer:action-result", { success: false, message });
      return { executed: false, message };
    }

    const bridge = getNativeBridge();
    const originX = Number.isFinite(state.lastComputerFrame?.originX) ? state.lastComputerFrame.originX : 0;
    const originY = Number.isFinite(state.lastComputerFrame?.originY) ? state.lastComputerFrame.originY : 0;
    if (!bridge && action.type !== "open_application") {
      const message = process.platform !== "win32"
        ? "Bilgisayar kontrolü şu anda yalnızca Windows'ta kullanılabilir."
        : "Fare ve klavye girişi için yerel motor gerekli. 'npm run build:native' çalıştırıp uygulamayı yeniden başlat.";
      rejectLiveToolCall(sessionId, call, message);
      broadcast("computer:action-result", { success: false, message });
      return { executed: false, message };
    }
    try {
      if (!["open_url", "open_application"].includes(action.type)) {
        const currentSize = await getTargetScreenSize();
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
      const vadHold = await waitForLocalVadHold();
      if (vadHold.halted || !state.computerControlEnabled || state.liveSession?.id !== sessionId) {
        const msg = "Konuşma algılandığı için fiziksel adım bekletilip durduruldu.";
        rejectLiveToolCall(sessionId, call, msg, { scheduling: "SILENT" });
        return { executed: false, message: msg };
      }
      let execution;
      try {
        if (state.windowMode === "expanded") setWindowMode("compact");
        if (action.type === "open_application") {
          execution = await openWindowsApp(action.name, {
            canProceed: () => state.computerControlEnabled && state.liveSession?.id === sessionId
          });
        } else if (action.type === "click") {
          const activeWin = state.lastComputerFrame?.activeWindow || null;
          const route = selectExecutionStrategy({
            action,
            activeWindow: activeWin,
            executionMode: state.executionMode,
            hasUiaFindAct: typeof bridge.uiaFindAct === "function",
            hasUiaLocate: typeof bridge.uiaLocate === "function",
            needsPreflight: classifyActionRisk(action).needsPreflight
          });
          if (route.strategy === "background_shortcut" && route.preferredAction) {
            await bridge.sendInput({ action: "press_key", key: route.preferredAction.key, repeat: 1 });
            execution = {
              key: route.preferredAction.key,
              routingStrategy: route.strategy,
              routingReason: route.reason,
              cursorFree: true,
              native: true
            };
          } else {
            let uiaExecuted;
            if (route.strategy === "background_uia" && typeof bridge.uiaFindAct === "function") {
              try {
                const uiaRes = await bridge.uiaFindAct({
                  query: action.target,
                  action: "invoke",
                  doubleClick: Boolean(action.doubleClick),
                  nearX: action.x,
                  nearY: action.y,
                  maxDist: 80,
                  allowPhysical: false,
                  preferUia: true,
                  ...getFrameUiaBounds()
                });
                if (uiaRes?.matched && uiaRes?.cursorFree !== false) {
                  uiaExecuted = {
                    x: Number.isFinite(uiaRes.px) ? uiaRes.px : 0,
                    y: Number.isFinite(uiaRes.py) ? uiaRes.py : 0,
                    normX: Number.isInteger(uiaRes.cx) ? uiaRes.cx : action.x,
                    normY: Number.isInteger(uiaRes.cy) ? uiaRes.cy : action.y,
                    snappedTo: uiaRes.name || action.target,
                    patternUsed: uiaRes.patternUsed || "uia",
                    routingStrategy: "background_uia",
                    routingReason: route.reason,
                    cursorFree: true,
                    button: action.button,
                    doubleClick: Boolean(action.doubleClick),
                    native: true
                  };
                }
              } catch {}
            }
            if (uiaExecuted) {
              execution = uiaExecuted;
            } else {
              const initialPt = mapNormalizedPoint(action.x, action.y, screenSize.width, screenSize.height);
              let px = originX + initialPt.x;
              let py = originY + initialPt.y;
              let snappedX = action.x;
              let snappedY = action.y;
              let snappedTo;
              let clickedAtCursor = false;
              if (shouldClickAtUserCursor(action) && typeof bridge.getCursor === "function") {
                try {
                  const cur = await bridge.getCursor();
                  if (Number.isFinite(cur?.x) && Number.isFinite(cur?.y)) {
                    px = Math.round(cur.x);
                    py = Math.round(cur.y);
                    snappedX = Math.max(0, Math.min(1000, Math.round(((px - originX) * 1000) / Math.max(1, screenSize.width - 1))));
                    snappedY = Math.max(0, Math.min(1000, Math.round(((py - originY) * 1000) / Math.max(1, screenSize.height - 1))));
                    clickedAtCursor = true;
                  }
                } catch {}
              }
              const snapCandidates = !clickedAtCursor && typeof bridge.uiaLocate === "function"
                ? getClickSnapCandidates(action.target, action.purpose)
                : null;
              if (snapCandidates) {
                for (const snapQuery of snapCandidates.queries) {
                  try {
                    const loc = await bridge.uiaLocate({
                      query: snapQuery,
                      nearX: action.x,
                      nearY: action.y,
                      maxDist: snapCandidates.interactiveOnly ? 55 : 48,
                      originX,
                      originY,
                      screenW: screenSize.width,
                      screenH: screenSize.height
                    });
                    const roleLower = String(loc?.role || "").toLowerCase();
                    const nonInteractive = ["text", "image", "pane", "group"].includes(roleLower);
                    if (snapCandidates.interactiveOnly && !INTERACTIVE_UIA_ROLES.has(roleLower)) continue;
                    const pullingDownOntoCaption = nonInteractive && Number.isInteger(loc?.cy) && action.y < loc.cy - 18;
                    const weakMatch = Number.isFinite(loc?.matchScore) && loc.matchScore < 55;
                    const semanticConflict = isConflictingSnapTarget(action.target, action.purpose, loc?.name);
                    if (loc?.found && !pullingDownOntoCaption && !weakMatch && !semanticConflict && Number.isFinite(loc.px) && Number.isFinite(loc.py)) {
                      px = loc.px;
                      py = loc.py;
                      if (Number.isInteger(loc.cx)) snappedX = loc.cx;
                      if (Number.isInteger(loc.cy)) snappedY = loc.cy;
                      snappedTo = loc.name || snapQuery;
                      break;
                    }
                  } catch {}
                }
              }
              const inputAction = action.button === "middle"
                ? "middle_click"
                : (action.button === "right" ? "right_click" : (action.doubleClick ? "double_click" : "click"));
              await bridge.sendInput({ action: inputAction, x: px, y: py, restoreCursor: !clickedAtCursor });
              execution = {
                x: px,
                y: py,
                normX: snappedX,
                normY: snappedY,
                ...(snappedTo ? { snappedTo } : {}),
                ...(clickedAtCursor ? { atCursor: true } : {}),
                routingStrategy: snappedTo ? "cursor_snap" : "cursor_direct",
                cursorFree: false,
                button: action.button,
                doubleClick: Boolean(action.doubleClick),
                native: true
              };
            }
          }
        } else if (action.type === "drag") {
          const fromPt = mapNormalizedPoint(action.x1, action.y1, screenSize.width, screenSize.height);
          const toPt = mapNormalizedPoint(action.x2, action.y2, screenSize.width, screenSize.height);
          const x1 = originX + fromPt.x;
          const y1 = originY + fromPt.y;
          const x2 = originX + toPt.x;
          const y2 = originY + toPt.y;
          await bridge.sendInput({
            action: "drag",
            x1,
            y1,
            x2,
            y2,
            ...(action.button && action.button !== "left" ? { button: action.button } : {}),
            ...(Array.isArray(action.modifiers) && action.modifiers.length > 0 ? { modifiers: action.modifiers.join(",") } : {})
          });
          execution = {
            from: { x: x1, y: y1 },
            to: { x: x2, y: y2 },
            ...(action.button ? { button: action.button } : {}),
            ...(action.modifiers ? { modifiers: action.modifiers } : {}),
            native: true
          };
        } else if (action.type === "type_text") {
          const hasNewline = /[\r\n]/.test(action.text);
          const useClipboardPaste =
            (hasNewline || (action.text.length > CLIPBOARD_PASTE_THRESHOLD && !(action.paceMs > 0))) &&
            clipboard &&
            typeof clipboard.readText === "function" &&
            typeof clipboard.writeText === "function";
          if (hasNewline && !useClipboardPaste) {
            throw new Error("Çok satırlı metni yapıştırmak için pano erişimi gerekli.");
          }
          if (useClipboardPaste) {
            let previousClipboard = "";
            try { previousClipboard = clipboard.readText(); } catch {}
            clipboard.writeText(action.text);
            if (action.clearFirst) {
              await bridge.sendInput({ action: "press_key", key: "CTRL+A" });
              await new Promise((resolve) => setTimeoutFn(resolve, 25));
            }
            await bridge.sendInput({ action: "press_key", key: "CTRL+V" });
            if (action.submit) {
              await new Promise((resolve) => setTimeoutFn(resolve, 40));
              await bridge.sendInput({ action: "press_key", key: "ENTER" });
            }
            if (previousClipboard && previousClipboard !== action.text) {
              const restoreTimer = setTimeoutFn(() => {
                try {
                  if (clipboard.readText() === action.text) clipboard.writeText(previousClipboard);
                } catch {}
              }, 350);
              restoreTimer?.unref?.();
            }
            execution = {
              characters: Array.from(action.text).length,
              totalChars: Array.from(action.text).length,
              submitted: Boolean(action.submit),
              pastedViaClipboard: true,
              aborted: false
            };
          } else {
            execution = await bridge.sendInput({
              action: "type_text",
              text: action.text,
              ...(action.submit ? { submit: 1 } : {}),
              ...(action.clearFirst ? { clearFirst: 1 } : {}),
              ...(action.paceMs > 0 ? { paceMs: action.paceMs } : {})
            });
          }
          if (execution?.aborted) {
            const chars = Array.from(action.text);
            const typedCount = Number.isInteger(execution.characters) ? Math.max(0, Math.min(chars.length, execution.characters)) : 0;
            const typedPrefix = chars.slice(0, typedCount).join("");
            const remainingText = chars.slice(typedCount).join("");
            execution = { ...execution, typedCount, totalChars: chars.length, typedPrefix, remainingText };
            state.lastInterruptedTyping = {
              typedCount,
              totalChars: chars.length,
              typedPrefix,
              remainingText,
              target: action.target,
              at: Date.now()
            };
          } else {
            state.lastInterruptedTyping = undefined;
          }
        } else if (action.type === "press_key") {
          await bridge.sendInput({
            action: "press_key",
            key: action.key,
            ...(action.repeat > 1 ? { repeat: action.repeat } : {})
          });
          execution = { key: action.key, ...(action.repeat > 1 ? { repeat: action.repeat } : {}), native: true };
        } else if (action.type === "scroll") {
          const scrollOpts = {
            action: "scroll",
            direction: action.direction,
            ticks: action.ticks,
            ...(action.zoom ? { zoom: 1 } : {})
          };
          if (Number.isInteger(action.x) && Number.isInteger(action.y)) {
            const pt = mapNormalizedPoint(action.x, action.y, screenSize.width, screenSize.height);
            scrollOpts.x = originX + pt.x;
            scrollOpts.y = originY + pt.y;
          }
          await bridge.sendInput(scrollOpts);
          execution = { direction: action.direction, ticks: action.ticks, ...(action.zoom ? { zoom: true } : {}), native: true };
        } else {
          throw new Error("Bu fiziksel eylem yerel motorla yürütülemiyor.");
        }
      } catch (error) {
        const message = publicError(error);
        rejectLiveToolCall(sessionId, call, message);
        broadcast("computer:action-result", { success: false, message });
        return { executed: false, message };
      }

      overlayController.showActionFocus(action, execution, undefined, screenSize);

      let frame;
      let verificationError;
      if (isLastInBatch) {
        try {
          if (["open_url", "open_application"].includes(action.type)) {
            frame = await waitForVisualChange(state.lastComputerFrame, {
              sessionId,
              maxWaitMs: 280,
              stepMs: 35,
              useAdaptive: Boolean(bridge && typeof bridge.capture === "function" && state.lastComputerFrame?.pixelHash)
            });
          } else if (bridge && typeof bridge.capture === "function" && state.lastComputerFrame?.pixelHash) {
            const markOpts = (action.type === "click" && Number.isInteger(execution?.normX) && Number.isInteger(execution?.normY))
              ? { markX: execution.normX, markY: execution.normY }
              : {};
            const isFastGameKey = action.type === "press_key" && ["UP", "DOWN", "LEFT", "RIGHT", "W", "A", "S", "D"].includes(action.key);
            frame = await waitForVisualChange(state.lastComputerFrame, {
              sessionId,
              maxWaitMs: (action.submit || (action.type === "press_key" && ["ENTER", "ALT+TAB", "WIN+TAB", "WIN+SHIFT+S"].includes(action.key)))
                ? 220
                : (isFastGameKey ? 100 : (action.type === "type_text" ? 130 : (action.type === "drag" || action.zoom ? 190 : 160))),
              stepMs: isFastGameKey ? 25 : 35,
              useAdaptive: true,
              ...markOpts
            });
          } else {
            frame = await capturePrimaryScreen();
          }
        } catch (error) {
          verificationError = publicError(error);
        }
      }
      if (frame && (!state.computerControlEnabled || state.liveSession?.id !== sessionId)) {
        frame = undefined;
        verificationError = "Kontrol kapandı; eylem sonrası ekran görüntüsü gönderilmedi.";
      }
      const screenChanged = frame
        ? framesDiffer(frame, state.lastComputerFrame)
        : undefined;
      const activeWindow = frame?.activeWindow || await getForegroundWindowSummary(bridge);
      const cursor = Number.isInteger(frame?.cursorX) && Number.isInteger(frame?.cursorY)
        ? { x: frame.cursorX, y: frame.cursorY }
        : (Number.isInteger(state.lastComputerFrame?.cursorX) && Number.isInteger(state.lastComputerFrame?.cursorY)
            ? { x: state.lastComputerFrame.cursorX, y: state.lastComputerFrame.cursorY }
            : undefined);
      const openWindows = isLastInBatch && action.type === "press_key" && ["ALT+TAB", "WIN+TAB"].includes(action.key)
        ? await getOpenWindowsBrief(bridge)
        : undefined;
      const escCheck = escalationTracker.recordOutcome({ changed: screenChanged, actionType: action.type });
      const escalationAdvice = escCheck.shouldEscalate && !execution?.aborted
        ? await runAutoEscalation({ reason: "Art arda ekran değişmedi", action, frame: frame || state.lastComputerFrame, activeWindow })
        : null;
      const isPhotoBrushAction = Boolean(
        (action.type === "drag" || action.type === "click") &&
        activeWindow &&
        STANDALONE_PHOTO_PROCESS_RE.test(activeWindow.processName || "") &&
        PHOTO_BRUSH_HINT_RE.test(`${action.target || ""} ${action.purpose || ""}`)
      );
      const response = {
        output: {
          executed: !execution?.aborted,
          ...(execution?.aborted ? { aborted: true } : {}),
          ...(execution?.aborted && action.type === "type_text" ? {
            typedCount: execution.typedCount,
            totalChars: execution.totalChars,
            typedPrefix: execution.typedPrefix,
            remainingText: execution.remainingText
          } : {}),
          action: action.type,
          ...(action.type === "click" ? {
            point: { x: execution?.normX ?? action.x, y: execution?.normY ?? action.y },
            ...(execution?.snappedTo ? { snappedTo: execution.snappedTo } : {}),
            ...(execution?.routingStrategy ? { routingStrategy: execution.routingStrategy } : {}),
            ...(typeof execution?.cursorFree === "boolean" ? { cursorFree: execution.cursorFree } : {})
          } : {}),
          ...(cursor ? { cursor } : {}),
          ...(activeWindow ? { activeWindow } : {}),
          ...(openWindows ? { openWindows } : {}),
          ...(typeof screenChanged === "boolean" ? { screenChanged } : {}),
          ...(isPhotoBrushAction ? { verified: false, photoBrushEdit: true } : {}),
          ...(escalationAdvice ? { escalationGuidance: escalationAdvice.guidance, escalationModel: `${escalationAdvice.provider}/${escalationAdvice.model}` } : {}),
          verification: execution?.aborted
            ? (action.type === "type_text"
                ? `Yazım kullanıcı tarafından yarıda kesildi (${execution.typedCount}/${execution.totalChars} karakter yazıldı: "${execution.typedPrefix}", kalan: "${execution.remainingText}"). Yeni yönergeye göre devam et veya düzelt.`
                : "Kullanıcı durdurduğu için giriş eylemi yarıda kesildi; yeni komut gelmeden devam etme.")
            : isPhotoBrushAction
              ? "UYARI: Fotoğraf düzenleyicide fırça/nesne kaldırma adımı uygulandı ancak görsel sonuç otomatik doğrulanamaz. Ekranda hedefin gerçekten temizlendiğini görmeden ASLA 'kaldırdım/temizledim/sildim' deme; kullanıcıya sonucu kontrol ettir veya gerekirse tekrar dene."
            : frame
            ? (screenChanged === false
                ? (escalationAdvice
                    ? `UYARI: Ekran değişmedi. Üst model (${escalationAdvice.provider}/${escalationAdvice.model}) kurtarma önerisi: ${escalationAdvice.guidance}`
                    : "UYARI: Ekran görüntüsü eylemden önceyle aynı; hedef değişmemiş olabilir. ASLA başardım deme, kırmızı '+' nişangâhını kontrol edip düzeltilmiş koordinat veya alternatif yöntem dene.")
                : "Güncel ekran eklendi. Kullanıcının ASIL görevi ekranda eksiksiz tamamlandıysa kısa bildir; hâlâ kalan adım varsa (kullanıcı açıkça istemedikçe gönderme/Enter yapma) konuşmadan doğrudan sonraki aracı çağır.")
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
        if (!sendLiveToolResponse(sessionId, call, response, parts, { scheduling: isLastInBatch ? "WHEN_IDLE" : "SILENT" })) {
          responseError = "Gemini Live oturumu eylem yanıtı gönderilmeden kapandı.";
        }
      } catch (error) {
        responseError = publicError(error);
      }
      if (frame && !responseError) {
        state.lastComputerFrame = { ...frame, at: Date.now(), sessionId };
      }
      repeatGuard.record(action, { changed: !frame || Boolean(screenChanged) });
      const summary = summarizeAction(action);
      const verified = !isPhotoBrushAction && !responseError && (!frame || screenChanged !== false);
      recordSessionAction(action.type, summary, !responseError && (!frame || Boolean(screenChanged)), { verified, target: action.target || "" });
      logActivity({ kind: "physical", summary, ok: !responseError && verified });
      emitActionStatus(
        responseError ? "error" : (verified ? "done" : "warn"),
        responseError
          ? `Hata: ${summary}`
          : isPhotoBrushAction
            ? `Kontrol et: ${summary}`
            : (!frame || screenChanged !== false ? `Tamamlandı: ${summary}` : `Değişiklik doğrulanamadı: ${summary}`),
        responseError ? "Hata" : (verified ? "Tamamlandı" : "Kontrol")
      );
      if (responseError) state.lastComputerFrame = undefined;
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
      state.computerActionInFlight = false;
    }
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
        sendLiveToolResponse(sessionId, call, { output: { stopping: true, compact: true } });
      } finally {
        broadcast("session:stop-requested");
        await stopSession("Görüşme isteğin üzerine sonlandırıldı.");
        if (typeof setWindowMode === "function") {
          try { setWindowMode("compact"); } catch {}
        }
      }
      return false;
    }
    if (action.type === "ask_choice") {
      if (!["connected", "renewing"].includes(state.connectionState)) {
        rejectLiveToolCall(sessionId, call, "Oturum açık değil.");
        return false;
      }
      const index = await choiceGate.request({ question: action.question, options: action.options });
      if (state.liveSession?.id !== sessionId) return false;
      sendLiveToolResponse(sessionId, call, index >= 0
        ? { output: { chosen: action.options[index], index: index + 1 } }
        : { output: { chosen: null, message: "Kullanıcı seçim yapmadı." } });
      return index >= 0;
    }
    if (!state.computerControlEnabled || !["connected", "renewing"].includes(state.connectionState)) {
      rejectLiveToolCall(sessionId, call, "Bilgisayar kontrolü kapalı.");
      return false;
    }
    if (state.computerActionInFlight) {
      rejectLiveToolCall(sessionId, call, "Önce devam eden bilgisayar eyleminin bitmesini bekle.");
      return false;
    }

    const policy = checkModePolicy(state.executionMode, action);
    if (!policy.allowed) {
      logActivity({ kind: policy.dryRun ? "guide" : "blocked", summary: summarizeAction(action), detail: policy.message });
      if (policy.dryRun) {
        overlayController.showActionFocus(action, null, null, state.lastComputerFrame?.screenSize, { dryRun: true });
        sendLiveToolResponse(sessionId, call, {
          output: { executed: false, dryRun: true, mode: state.executionMode, preview: summarizeAction(action), message: policy.message }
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
      const esc = await runAutoEscalation({ reason: "Tekrarlayan başarısız adım", action, frame: state.lastComputerFrame });
      const rejectMsg = esc?.guidance
        ? `${repeatCheck.message} Üst model önerisi (${esc.provider}/${esc.model}): ${esc.guidance}`
        : repeatCheck.message;
      rejectLiveToolCall(sessionId, call, rejectMsg);
      return false;
    }

    if (action.type === "observe_desktop" || action.type === "observe" || action.type === "wait") {
      const waitSeconds = action.type === "wait" ? action.seconds : (action.waitSeconds || 0);
      let frame;
      beginComputerAction();
      try {
        if (waitSeconds > 0) {
          await new Promise((resolve) => setTimeoutFn(resolve, waitSeconds * 1000));
        }
        if (!state.computerControlEnabled || state.liveSession?.id !== sessionId) return false;
        frame = waitSeconds === 0 && state.lastComputerFrame?.sessionId === sessionId &&
            Date.now() - state.lastComputerFrame.at <= COMPUTER_FRAME_MAX_AGE_MS
          ? state.lastComputerFrame
          : await capturePrimaryScreen();
      } catch (error) {
        const message = publicError(error);
        rejectLiveToolCall(sessionId, call, message);
        broadcast("app:notice", { message: `Ekran görüntüsü alınamadı: ${message}` });
        return false;
      } finally {
        state.computerActionInFlight = false;
      }
      if (!state.computerControlEnabled || state.liveSession?.id !== sessionId) {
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
      state.lastComputerFrame = {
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

    if (!state.lastComputerFrame || state.lastComputerFrame.sessionId !== sessionId ||
        Date.now() - state.lastComputerFrame.at > COMPUTER_FRAME_MAX_AGE_MS) {
      rejectLiveToolCall(sessionId, call, "Önce güncel bir ekran görüntüsü iste.");
      return false;
    }

    let screenSize;
    try {
      screenSize = await getTargetScreenSize();
    } catch (error) {
      rejectLiveToolCall(sessionId, call, publicError(error));
      return false;
    }
    if (!state.computerControlEnabled || state.liveSession?.id !== sessionId || !state.lastComputerFrame) {
      return false;
    }
    if (screenSize.width !== state.lastComputerFrame.screenSize.width ||
        screenSize.height !== state.lastComputerFrame.screenSize.height) {
      state.lastComputerFrame = undefined;
      rejectLiveToolCall(sessionId, call, "Ekran çözünürlüğü değişti. Güncel görüntü alıp yeniden dene.");
      return false;
    }

    if (requiresLocalApproval(action)) {
      const approval = await ensureLocalApproval(sessionId, call, action);
      if (!approval.ok) return false;
    }

    if (classifyActionRisk(action).needsPreflight) {
      const inspectedFrame = state.lastComputerFrame;
      const preflightBridge = getNativeBridge();
      const targetPoint = extractPreflightPoint(action);
      const useRegionalPreflight = Boolean(targetPoint && preflightBridge && typeof preflightBridge.capture === "function");
      let frame;
      let regionShot;
      let regionKey = "";
      const preflight = { sessionId, callId: call.id, cancelled: false };
      state.currentPreflight = preflight;
      beginComputerAction();
      try {
        if (useRegionalPreflight) {
          const originX = Number.isFinite(inspectedFrame?.originX) ? inspectedFrame.originX : 0;
          const originY = Number.isFinite(inspectedFrame?.originY) ? inspectedFrame.originY : 0;
          const pt = mapNormalizedPoint(targetPoint.x, targetPoint.y, screenSize.width, screenSize.height);
          const px = originX + pt.x;
          const py = originY + pt.y;
          const rw = Math.min(PREFLIGHT_REGION_SIZE, screenSize.width);
          const rh = Math.min(PREFLIGHT_REGION_SIZE, screenSize.height);
          const rx = Math.max(originX, Math.min(originX + screenSize.width - rw, px - Math.floor(rw / 2)));
          const ry = Math.max(originY, Math.min(originY + screenSize.height - rh, py - Math.floor(rh / 2)));
          regionKey = `${rx},${ry},${rw},${rh}`;
          regionShot = await preflightBridge.capture({
            mode: "region",
            x: rx,
            y: ry,
            w: rw,
            h: rh,
            maxWidth: PREFLIGHT_REGION_SIZE,
            quality: 50,
            grid: 0
          });
        } else {
          frame = await capturePrimaryScreen();
        }
      } catch (error) {
        if (preflight.cancelled || !state.computerControlEnabled || state.liveSession?.id !== sessionId) return false;
        const message = `Ekran kontrol edilemedi; eylem yapılmadı: ${publicError(error)}`;
        rejectLiveToolCall(sessionId, call, message);
        broadcast("app:notice", { message });
        return false;
      } finally {
        state.computerActionInFlight = false;
        if (state.currentPreflight === preflight) state.currentPreflight = undefined;
      }
      if (preflight.cancelled || !state.computerControlEnabled || state.liveSession?.id !== sessionId) return false;
      if (useRegionalPreflight) {
        const windowChanged = Boolean(
          inspectedFrame?.activeWindow?.hwnd &&
          regionShot?.activeWindow?.hwnd &&
          inspectedFrame.activeWindow.hwnd !== regionShot.activeWindow.hwnd
        );
        const regionHash = regionShot?.rawPixelHash || regionShot?.pixelHash || "";
        let regionDrifted = false;
        if (regionShot?.prevRawPixelHash && regionShot?.rawPixelHash) {
          regionDrifted = regionShot.rawPixelHash !== regionShot.prevRawPixelHash;
        } else if (regionShot?.unchanged === true) {
          regionDrifted = false;
        } else if (inspectedFrame?.regionHashes?.[regionKey] && regionHash) {
          regionDrifted = regionHash !== inspectedFrame.regionHashes[regionKey];
        }
        if (windowChanged || regionDrifted) {
          let freshFrame;
          try {
            freshFrame = await capturePrimaryScreen();
          } catch {}
          if (!state.computerControlEnabled || state.liveSession?.id !== sessionId) return false;
          if (freshFrame) {
            state.lastComputerFrame = { ...freshFrame, at: Date.now(), sessionId };
          }
          const imgB64 = frameToBase64(freshFrame || regionShot);
          const parts = imgB64
            ? [{ inlineData: { mimeType: "image/jpeg", data: imgB64, displayName: "Güncel ekran" } }]
            : undefined;
          sendLiveToolResponse(sessionId, call, {
            error: { message: "Ekran değişti; eylem yapılmadı. Güncel görüntüyü inceleyip yeni hedefle devam et." }
          }, parts);
          return false;
        }
        state.lastComputerFrame = {
          ...inspectedFrame,
          at: Date.now(),
          ...(regionShot?.activeWindow ? { activeWindow: regionShot.activeWindow } : {}),
          ...(regionHash ? { regionHashes: { ...(inspectedFrame.regionHashes || {}), [regionKey]: regionHash } } : {})
        };
      } else {
        state.lastComputerFrame = { ...frame, at: Date.now(), sessionId };
        const windowChanged = Boolean(
          inspectedFrame?.activeWindow?.hwnd &&
          frame?.activeWindow?.hwnd &&
          inspectedFrame.activeWindow.hwnd !== frame.activeWindow.hwnd
        );
        const screenDrifted = windowChanged || framesDiffer(frame, inspectedFrame);
        if (screenDrifted ||
            frame.screenSize.width !== screenSize.width || frame.screenSize.height !== screenSize.height) {
          sendLiveToolResponse(sessionId, call, {
            error: { message: "Ekran değişti; eylem yapılmadı. Güncel görüntüyü inceleyip yeni hedefle devam et." }
          }, [{ inlineData: { mimeType: "image/jpeg", data: frameToBase64(frame), displayName: "Güncel ekran" } }]);
          return false;
        }
      }
    }

    const res = await executeComputerAction(sessionId, call, action, screenSize, { isLastInBatch });
    return Boolean(res?.executed);
  }

  async function handleLiveToolCall(sessionId, toolCall) {
    const calls = Array.isArray(toolCall?.functionCalls) ? toolCall.functionCalls : [];
    if (calls.length === 0) return;
    if (Date.now() < state.voiceHaltUntil && !calls.some((call) => call?.name === "stop_conversation")) {
      const responses = calls
        .filter((call) => typeof call?.name === "string")
        .map((call) => ({
          ...(typeof call.id === "string" && call.id ? { id: call.id } : {}),
          name: call.name,
          response: { error: { message: "Kullanıcı az önce 'dur' dedi; şu an yazma/eylem yapma ve yeni komut bekle." } }
        }));
      if (responses.length && state.liveSession?.id === sessionId) {
        state.liveSession.connection.sendToolResponse({ functionResponses: responses });
      }
      return;
    }
    if (calls.length > MAX_BATCH_CALLS) {
      const responses = calls
        .filter((call) => typeof call?.name === "string")
        .map((call) => ({
          ...(typeof call.id === "string" && call.id ? { id: call.id } : {}),
          name: call.name,
          response: { error: { message: `Güvenlik için tek turda en fazla ${MAX_BATCH_CALLS} adım istenebilir.` } }
        }));
      if (responses.length && state.liveSession?.id === sessionId) {
        state.liveSession.connection.sendToolResponse({ functionResponses: responses });
      }
      return;
    }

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
      if (responses.length && state.liveSession?.id === sessionId) {
        state.liveSession.connection.sendToolResponse({ functionResponses: responses });
      }
      return;
    }

    let closedTabInBatch = false;
    for (let i = 0; i < normalized.length; i++) {
      const { call, action } = normalized[i];
      const fastLock = getRecentVoiceFastPathLock(action);
      if (fastLock) {
        if (fastLock.promise && fastLock.result === undefined) {
          try { await fastLock.promise; } catch {}
        }
        const fastResult = fastLock.result;
        const fastVerified = fastResult ? (fastResult.ok !== false && fastResult.verified !== false) : true;
        sendLiveToolResponse(sessionId, call, {
          output: {
            executed: true,
            alreadyExecuted: true,
            fastPath: true,
            verified: fastVerified,
            ...(fastResult ? { result: fastResult } : {})
          }
        }, undefined, { scheduling: "SILENT" });
        continue;
      }
      const sameTurnDuplicateClose =
        state.lastSingleTabCloseTurnSeq === state.assistantTurnSeq &&
        state.lastUserTranscriptAt <= state.lastSingleTabCloseAt;
      const sameUserUtteranceDuplicateClose =
        state.userTranscriptSeq > 0 &&
        state.lastSingleTabCloseUserSeq === state.userTranscriptSeq;
      if (isSingleTabCloseAction(action) &&
          (closedTabInBatch || sameTurnDuplicateClose || sameUserUtteranceDuplicateClose)) {
        sendLiveToolResponse(sessionId, call, {
          output: {
            executed: false,
            alreadyClosed: true,
            skippedDuplicate: true,
            warning: "Bu kullanıcı komutunda zaten 1 sekme kapatıldı. Kullanıcı yeni komut vermeden başka sekme kapatma!"
          }
        }, undefined, { scheduling: "SILENT" });
        continue;
      }
      const startedAt = Date.now();
      if (typeof call?.id === "string" && call.id) toolCallQueue.markActive(call.id);
      let ok;
      try {
        ok = await processSingleToolCall(sessionId, call, { isLastInBatch: i === normalized.length - 1, preNormalizedAction: action });
        if (ok && isSingleTabCloseAction(action)) {
          closedTabInBatch = true;
          state.lastSingleTabCloseAt = Date.now();
          state.lastSingleTabCloseTurnSeq = state.assistantTurnSeq;
          state.lastSingleTabCloseUserSeq = state.userTranscriptSeq;
        }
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

  return {
    approvalKeysFor,
    beginComputerAction,
    beginVoiceDecision,
    clearLocks,
    endVoiceDecision,
    ensureLocalApproval,
    executeComputerAction,
    executeCursorFreeAction,
    getForegroundWindowSummary,
    getFrameUiaBounds,
    getOpenWindowsBrief,
    getRecentVoiceFastPathLock,
    handleLiveToolCall,
    handleVoiceDecisionText,
    processSingleToolCall,
    recentApprovalOutcome,
    recordSessionAction,
    rememberApprovalOutcome,
    requestActionApproval,
    resolveVoiceDecision,
    tryVoiceFastPath,
    waitForAppWindow,
    waitForVisualChange
  };
}

module.exports = {
  APPROVAL_REPLAY_WINDOW_MS,
  COMPUTER_FRAME_MAX_AGE_MS,
  MAX_BATCH_CALLS,
  PREFLIGHT_REGION_SIZE,
  VOICE_FAST_PATH_LOCK_MS,
  approvalKeysFor,
  createToolExecutor,
  extractPreflightPoint,
  getClickSnapCandidates,
  isModalCloseTargetText,
  isSingleTabCloseAction,
  isSnappableClickTarget,
  needsPostActionVisualVerify,
  shouldClickAtUserCursor,
  voiceFastPathKeyForAction,
  voiceFastPathKeyForIntent
};
