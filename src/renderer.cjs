const api = window.pusula;

const state = {
  connection: "idle",
  mediaStream: undefined,
  audioContext: undefined,
  source: undefined,
  worklet: undefined,
  playbackWorklet: undefined,
  micToken: 0,
  outputSources: new Set(),
  nextPlaybackTime: 0,
  outputPlaybackEndAt: 0,
  outputPlaybackUntil: 0,
  audioIoState: "idle",
  liveFullDuplex: false,
  browserBridgeToken: "",
  toastTimer: undefined,
  screenLooking: false,
  computerControlEnabled: false,
  executionMode: "background",
  pendingApprovalId: undefined,
  screenFeedActive: false,
  voiceOutputEnabled: false,
  windowMode: "compact",
  activeStreamTab: "transcript",
  activityCount: 0,
  savedMicrophoneId: "",
  savedScreenSourceId: "",
  providerPresets: {},
  notchTimer: undefined,
  collapseTimer: undefined,
  transcriptStream: undefined,
  lastAssistantText: "",
  currentActivity: "Hazır"
};

const elements = Object.fromEntries([
  "connection-pill", "connection-label", "voice-stage", "stage-title", "stage-caption",
  "app-shell", "notch-strip", "notch-mark", "notch-state", "notch-indicator", "notch-notice", "notch-notice-text",
  "peek-activity", "peek-activity-text", "response-source-label", "engine-badge",
  "approval-banner", "approval-summary", "approval-reason", "approval-approve", "approval-deny", "choice-card", "choice-question", "choice-list",
  "privacy-state",
  "session-toggle", "session-button-icon", "session-button-label", "screen-look",
  "screen-status", "screen-select", "refresh-screens", "computer-control-toggle",
  "voice-output-toggle", "voice-output-label", "window-mode-toggle", "assistant-response-text",
  "computer-control-status", "transcript-list", "transcript-pane", "activity-pane", "activity-log-list",
  "empty-activity", "activity-count", "stream-tab-transcript", "stream-tab-activity",
  "empty-transcript", "clear-transcript", "text-form", "text-input", "send-text", "composer-route-badge", "quick-chips",
  "provider-modal", "provider-modal-icon", "provider-modal-title", "provider-modal-group", "provider-modal-help", "provider-modal-close", "modal-gemini", "modal-planner", "use-gemini-planner", "reveal-planner-key", "test-provider-btn",
  "home-update-btn", "home-update-label", "home-update-dot", "update-settings-card",
  "blocked-apps-chips", "open-blocked-apps-modal-btn", "blocked-apps-modal", "blocked-apps-modal-close", "blocked-apps-search", "blocked-apps-refresh", "blocked-apps-manual-input", "blocked-apps-manual-add", "blocked-apps-picker-list", "blocked-apps-selected-count", "blocked-apps-cancel", "blocked-apps-apply",
  "open-mcp-modal-btn", "mcp-modal", "mcp-modal-close", "mcp-modal-done", "mcp-category-tabs", "mcp-presets-panel", "mcp-modal-servers", "mcp-modal-presets", "mcp-custom-form", "mcp-form-id", "mcp-form-name", "mcp-form-category", "mcp-form-command", "mcp-form-args", "mcp-form-desc", "mcp-form-env", "mcp-form-save", "mcp-form-reset", "mcp-form-status", "mcp-modal-status",
  "open-routines-modal-btn", "routines-modal", "routines-modal-close", "routines-cards-list", "routines-modal-editor", "routines-modal-status", "routines-modal-open-file", "routines-modal-save",
  "open-shortcuts-modal-btn", "shortcuts-modal", "shortcuts-modal-close", "shortcuts-modal-done", "shortcuts-list",
  "settings-toggle", "settings-close", "settings-panel", "api-key", "reveal-key",
  "save-key", "remove-key", "key-status", "live-voice", "microphone-select", "refresh-devices",
  "native-engine-status", "run-native-bench", "native-bench-result",
  "connection-health-pill", "heard-line", "task-checklist",
  "memory-summary", "discover-local-llms", "local-llm-discovery",
  "planner-provider", "planner-fields", "planner-model", "planner-base-url", "planner-key-wrap", "planner-key", "remove-planner-key",
  "save-preferences", "clear-memory", "preferences-status", "toast", "latency-hud",
  "execution-mode-select", "clear-annotations-btn", "annotations-pill-label",
  "toggle-click-ripple", "toggle-action-label", "preview-cursor-btn", "settings-clear-annotations",
  "voice-engine-select", "toggle-live-duplex", "toggle-local-vad-hold", "toggle-escalation",
  "toggle-preemption", "toggle-roi-refine", "toggle-disable-reasoning", "toggle-streaming-actions", "preset-swooplet-btn",
  "local-stt-engine", "local-stt-binary", "local-stt-model", "local-stt-endpoint", "detect-local-stt", "save-local-stt", "local-stt-status",
  "mcp-refresh", "mcp-add-blender", "mcp-add-playwright", "mcp-servers-list",
  "routines-editor", "routines-save", "routines-open-file", "routines-status",
  "run-doctor-btn", "copy-doctor-btn", "copy-status-btn", "doctor-result",
  "refresh-trajectory-btn", "clear-trajectory-btn", "trajectory-list",
  "browser-bridge-status", "browser-bridge-token", "copy-browser-token", "open-extension-dir", "rotate-browser-token", "browser-bridge-path",
  "toggle-privacy-shield", "toggle-draft-privacy", "privacy-blocked-apps", "save-privacy-shield",
  "app-version-label", "check-update-btn", "install-update-btn", "open-release-btn", "update-status"
].map((id) => [id.replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase()), document.getElementById(id)]));

const voiceMeterBars = typeof document.querySelectorAll === "function"
  ? Array.from(document.querySelectorAll(".voice-meter span"))
  : [];

const stopIcon = `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="5.5" y="5.5" width="9" height="9" rx="1.5" stroke="currentColor" stroke-width="1.5"/></svg>`;
const startIcon = `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 3.5a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 1 0 5 0V6A2.5 2.5 0 0 0 10 3.5Z" stroke="currentColor" stroke-width="1.5"/><path d="M5.5 9.5v.5a4.5 4.5 0 0 0 9 0v-.5M10 14.5v3M7.5 17.5h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`;
const expandWindowIcon = `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M7 3.8H3.8V7M13 3.8h3.2V7M3.8 13v3.2H7m9.2-3.2v3.2H13" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const collapseWindowIcon = `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4.2 12.2 10 6.8l5.8 5.4M6.5 15.2h7" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function showToast(message) {
  if (state.windowMode !== "expanded") {
    showNotchNotice(message);
    return;
  }
  elements.toast.textContent = message;
  elements.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => { elements.toast.hidden = true; }, 4500);
}

// Notch tek yüzeydir: kompakt modda ekranı kaplamaz; yalnızca üzerine gelince (peek) veya onay/seçimde açılır.
function showNotchNotice(message) {
  const clean = String(message || "").trim();
  if (!clean || state.pendingApprovalId || state.pendingChoiceId) return;
  recordHoverStatus(clean);
  setCurrentActivity(clean.length > 72 ? `${clean.slice(0, 69).trimEnd()}…` : clean);
  if (state.windowMode === "compact" || state.windowMode === "peek") {
    return;
  }
  elements.notchNoticeText.textContent = clean.length > 110 ? `${clean.slice(0, 107).trimEnd()}…` : clean;
  elements.notchNotice.hidden = false;
  clearTimeout(state.noticeTimer);
  state.noticeTimer = setTimeout(hideNotchNotice, 4200);
}

function hideNotchNotice({ keepMode = false } = {}) {
  clearTimeout(state.noticeTimer);
  if (elements.notchNotice) elements.notchNotice.hidden = true;
  if (!keepMode && state.windowMode === "notice") void changeWindowMode("compact").catch(() => {});
}

function setCurrentActivity(text, sourceLabel) {
  if (typeof text === "string" && text.trim()) {
    state.currentActivity = text.trim();
    if (elements.peekActivityText) elements.peekActivityText.textContent = state.currentActivity;
  }
  if (sourceLabel && elements.responseSourceLabel) {
    elements.responseSourceLabel.textContent = sourceLabel;
  }
}

function setNotchEmblemState(visualState) {
  if (elements.notchMark?.dataset) elements.notchMark.dataset.state = visualState;
  if (elements.notchIndicator?.dataset) elements.notchIndicator.dataset.state = visualState;
}

function setActionStatus({ phase = "idle", label = "", text = "" } = {}) {
  const safePhase = ["idle", "working", "done", "warn", "error"].includes(phase) ? phase : "idle";
  if (typeof text === "string" && text.trim()) {
    const clean = text.trim();
    const short = clean.length > 86 ? `${clean.slice(0, 83).trimEnd()}…` : clean;
    setCurrentActivity(short, label || undefined);
  }
  clearTimeout(state.notchEmblemTimer);
  if (safePhase === "working") {
    setNotchEmblemState("working");
  } else if (safePhase === "done" || safePhase === "warn" || safePhase === "error") {
    setNotchEmblemState(safePhase);
    state.notchEmblemTimer = setTimeout(() => {
      setNotchEmblemState(state.connection || "idle");
    }, safePhase === "done" ? 2000 : 3200);
  } else {
    setNotchEmblemState(state.connection || "idle");
  }
}

function updateEngineBadge() {
  if (elements.engineBadge) {
    elements.engineBadge.textContent = state.connection === "connected"
      ? "Gemini Live · Aktif"
      : "Gemini Live";
  }
  if (elements.composerRouteBadge) {
    elements.composerRouteBadge.textContent = state.connection === "connected"
      ? "Canlı oturum"
      : "Yerel / API";
  }
}

function setConnection(next, message = "") {
  state.connection = next;
  if (elements.notchNotice) hideNotchNotice();
  elements.connectionPill.dataset.state = next;
  elements.voiceStage.dataset.state = next;
  const labels = {
    idle: "Hazır",
    connecting: "Bağlanıyor",
    connected: "Dinliyor",
    renewing: "Yenileniyor",
    reconnecting: "Yeniden bağlanıyor",
    stopping: "Durduruluyor",
    error: "Bağlantı hatası"
  };
  const label = labels[next] || "Hazır";
  elements.connectionLabel.textContent = label;
  elements.notchState.textContent = label;
  elements.notchMark.dataset.state = next;
  elements.notchIndicator.dataset.state = next;
  updateEngineBadge();
  updatePrivacyState();
  elements.sessionToggle.disabled = next === "connecting" || next === "stopping";
  const connected = next === "connected";
  const controlAvailable = connected || next === "renewing";
  const stoppingAvailable = connected || next === "renewing" || next === "reconnecting";
  elements.sessionButtonLabel.textContent = stoppingAvailable
    ? (connected ? "Görüşmeyi durdur" : "Bağlantıyı kes")
    : next === "connecting" ? "Bağlanıyor…" : next === "stopping" ? "Durduruluyor…" : "Canlı görüşme";
  elements.sessionButtonIcon.innerHTML = stoppingAvailable ? stopIcon : startIcon;
  elements.sessionToggle.title = elements.sessionButtonLabel.textContent;
  elements.sessionToggle.setAttribute("aria-label", elements.sessionButtonLabel.textContent);
  elements.screenLook.disabled = !connected || state.screenLooking;
  elements.computerControlToggle.disabled = !controlAvailable;
  elements.stageTitle.textContent = connected
    ? "Seni dinliyorum"
    : next === "connecting" ? "Bağlantı kuruluyor"
    : next === "renewing" || next === "reconnecting" ? "Bağlantı yenileniyor"
    : next === "stopping" ? "Görüşme kapatılıyor"
    : next === "error" ? "Bağlantı kurulamadı"
    : "Pusula Dive hazır";
  elements.stageCaption.textContent = message || (
    connected
      ? "Sesli komut verebilir veya aşağıdan yazarak devam edebilirsin."
      : "Konuş ya da komut yaz."
  );
  if (connected) setCurrentActivity("Dinliyor · Komut bekleniyor", "Gemini Live");
  else if (next === "idle") {
    setCurrentActivity("Hazır", "Hazır");
    setActionStatus({ phase: "idle", label: "Eylem", text: "Hazır · Komut verdiğinde yapacağım işlemi burada göreceksin." });
  } else if (next === "error" && message) {
    setActionStatus({ phase: "error", label: "Hata", text: message });
  }
  elements.textInput.disabled = false;
  elements.sendText.disabled = false;
  if (message && next === "error") showToast(message);
}

function updatePrivacyState() {
  const audioActive = state.connection === "connected" || state.connection === "renewing";
  if (state.screenLooking) {
    elements.privacyState.textContent = "Ekran karesi aktarılıyor";
  } else if (audioActive && state.computerControlEnabled) {
    elements.privacyState.textContent = state.screenFeedActive
      ? "Canlı ses ve ekran açık · kontrol etkin"
      : "Mikrofon açık · ekran akışı bekleniyor";
  } else if (audioActive) {
    elements.privacyState.textContent = "Mikrofon açık · ekran akışı kapalı";
  } else if (state.connection === "reconnecting") {
    elements.privacyState.textContent = "Aktarım duraklatıldı · yeniden bağlanıyor";
  } else if (state.connection === "connecting") {
    elements.privacyState.textContent = "Bağlantı kuruluyor…";
  } else if (state.connection === "stopping") {
    elements.privacyState.textContent = "Oturum kapatılıyor…";
  } else {
    elements.privacyState.textContent = "C motoru hazır · mikrofon kapalı";
  }
}

const EXECUTION_MODE_LABELS = Object.freeze({
  auto: "Otomatik",
  background: "Arka Plan",
  drive: "Sürüş",
  guide: "Kılavuz (Önizleme)"
});

function updateExecutionModeUI(mode) {
  state.executionMode = mode || "auto";
  if (elements.executionModeSelect) {
    elements.executionModeSelect.value = state.executionMode;
  }
  updateComputerControlUI();
}

function updateAnnotationsCountUI(count) {
  const n = Math.max(0, Number(count) || 0);
  if (elements.clearAnnotationsBtn) {
    elements.clearAnnotationsBtn.hidden = n === 0;
  }
  if (elements.annotationsPillLabel) {
    elements.annotationsPillLabel.textContent = n > 0 ? `İşaretleri temizle (${n})` : "İşaretleri temizle";
  }
}

function applyAppearancePrefsUI(prefs = {}) {
  const uiTheme = prefs.uiTheme || "ice";
  if (document.body?.dataset) document.body.dataset.uiTheme = uiTheme;
  if (typeof document.querySelectorAll !== "function") return;
  document.querySelectorAll("[data-ui-theme]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.uiTheme === uiTheme);
  });
  const notchPos = prefs.notchPosition || "top-center";
  document.querySelectorAll("[data-notch-pos]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.notchPos === notchPos);
  });
  const cursorStyle = prefs.cursorStyle || "compass";
  document.querySelectorAll("[data-cursor-style]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.cursorStyle === cursorStyle);
  });
  const cursorColor = prefs.cursorColor || "prussian";
  document.querySelectorAll("[data-cursor-color]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.cursorColor === cursorColor);
  });
  const cursorSize = prefs.cursorSize || "medium";
  document.querySelectorAll("[data-cursor-size]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.cursorSize === cursorSize);
  });
  const borderGlow = prefs.screenBorderGlow || "subtle";
  document.querySelectorAll("[data-border-glow]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.borderGlow === borderGlow);
  });
  if (elements.toggleClickRipple && typeof prefs.showClickRipple === "boolean") {
    elements.toggleClickRipple.checked = prefs.showClickRipple;
  }
  if (elements.toggleActionLabel && typeof prefs.showActionLabel === "boolean") {
    elements.toggleActionLabel.checked = prefs.showActionLabel;
  }
}

function showApprovalRequest(payload) {
  state.pendingApprovalId = payload.requestId;
  hideNotchNotice({ keepMode: true });
  elements.approvalSummary.textContent = payload.summary || "";
  elements.approvalReason.textContent = payload.reason || "";
  elements.approvalBanner.hidden = false;
}

function clearApprovalRequest(requestId) {
  if (requestId && state.pendingApprovalId && state.pendingApprovalId !== requestId) return;
  state.pendingApprovalId = undefined;
  elements.approvalBanner.hidden = true;
}

function showChoiceRequest({ requestId, question, options }) {
  state.pendingChoiceId = requestId;
  hideNotchNotice({ keepMode: true });
  elements.choiceQuestion.textContent = question || "";
  elements.choiceList.replaceChildren();
  (options || []).forEach((label, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "choice-option";
    const num = document.createElement("span");
    num.className = "choice-num";
    num.textContent = String(index + 1);
    const text = document.createElement("span");
    text.textContent = label;
    button.append(num, text);
    button.addEventListener("click", () => {
      if (state.pendingChoiceId !== requestId) return;
      clearChoiceRequest();
      void api.respondChoice?.(requestId, index);
    });
    elements.choiceList.append(button);
  });
  elements.choiceCard.hidden = false;
}

function clearChoiceRequest() {
  state.pendingChoiceId = undefined;
  elements.choiceCard.hidden = true;
}

function updateComputerControlUI() {
  const enabled = state.computerControlEnabled;
  const modeLabel = EXECUTION_MODE_LABELS[state.executionMode] || "Otomatik";
  elements.computerControlToggle.textContent = enabled
    ? "Bilgisayar kontrolünü kapat"
    : "Bilgisayar kontrolünü aç";
  elements.computerControlToggle.setAttribute("aria-pressed", String(enabled));
  elements.computerControlStatus.textContent = enabled
    ? state.screenFeedActive
      ? `Canlı ekran ve bilgisayar kontrolü açık · ${modeLabel} · Çift Esc`
      : "Bilgisayar kontrolü açık; ekran akışı bekleniyor."
    : `${modeLabel} etkin · Acil durdurma: Çift Esc`;
  elements.screenStatus.textContent = enabled && state.screenFeedActive
    ? "Canlı ekran akışı açık. İstersen ek kare gönderebilirsin."
    : enabled
      ? "Canlı ekran akışı henüz alınamadı."
      : "Görüşme kapalıyken ekran görüntüsü gönderilmez.";
  updatePrivacyState();
}

function updateVoiceOutputUI() {
  const enabled = state.voiceOutputEnabled;
  elements.voiceOutputToggle.setAttribute("aria-pressed", String(enabled));
  elements.voiceOutputToggle.setAttribute("aria-label", `Sesli yanıtı ${enabled ? "kapat" : "aç"}`);
  elements.voiceOutputLabel.textContent = `Sesli yanıt ${enabled ? "açık" : "kapalı"}`;
  if (!enabled) stopOutputAudio();
}

function hasInteractiveFocus() {
  const active = document.activeElement;
  if (!active || !elements.appShell.contains(active)) return false;
  return active.tagName === "SELECT" || active.tagName === "INPUT" || active.tagName === "TEXTAREA";
}

function cancelNotchTimers() {
  clearTimeout(state.notchTimer);
  clearTimeout(state.collapseTimer);
  delete document.body.dataset.notchTransition;
}

function scheduleNotchCollapse(delay = 160) {
  if (state.windowMode !== "peek") return;
  clearTimeout(state.notchTimer);
  clearTimeout(state.collapseTimer);
  state.notchTimer = setTimeout(() => {
    if (state.windowMode !== "peek" || hasInteractiveFocus()) return;
    if (elements.appShell.contains(document.activeElement)) {
      document.activeElement?.blur?.();
    }
    document.body.dataset.notchTransition = "collapsing";
    state.collapseTimer = setTimeout(() => {
      delete document.body.dataset.notchTransition;
      if (state.windowMode === "peek" && !hasInteractiveFocus()) {
        void changeWindowMode("compact").catch((error) => showToast(`Panel küçültülemedi: ${error.message}`));
      }
    }, 170);
  }, delay);
}

function updateWindowMode(mode) {
  const previous = state.windowMode;
  state.windowMode = mode;
  document.body.dataset.windowMode = mode;
  if (mode === "expanded" || mode === "compact") delete document.body.dataset.notchTransition;
  else if (mode !== "peek") {
    if (previous !== mode) document.body.dataset.notchTransition = "expanding";
  } else if (previous !== "peek") document.body.dataset.notchTransition = "expanding";
  const expanded = mode === "expanded";
  elements.windowModeToggle.setAttribute("aria-expanded", String(expanded));
  elements.windowModeToggle.setAttribute("aria-label", expanded ? "Çentiğe küçült" : "Pencereyi büyüt");
  elements.windowModeToggle.title = expanded ? "Çentiğe küçült" : "Pencereyi büyüt";
  elements.windowModeToggle.innerHTML = expanded ? collapseWindowIcon : expandWindowIcon;
}

async function changeWindowMode(mode) {
  cancelNotchTimers();
  const result = await api.setWindowMode(mode);
  updateWindowMode(result.mode);
}

function recordHoverStatus(text) {
  if (typeof text !== "string" || !text.trim()) return;
  const clean = text.trim();
  elements.assistantResponseText.textContent = clean;
  elements.notchNoticeText.textContent = clean.length > 100 ? `${clean.slice(0, 97).trimEnd()}…` : clean;
}

function updateScreenLookState(message) {
  elements.screenLook.disabled = state.screenLooking || state.connection !== "connected";
  elements.screenLook.setAttribute("aria-busy", String(state.screenLooking));
  elements.screenLook.title = state.screenLooking ? "Alınıyor…" : "Ekrana bak";
  elements.screenSelect.disabled = state.screenLooking;
  elements.refreshScreens.disabled = state.screenLooking;
  if (message) elements.screenStatus.textContent = message;
  updatePrivacyState();
}

function sanitizeAssistantDisplayText(text) {
  if (typeof text !== "string") return "";
  const cleaned = text
    .replace(/```(?:json|tool_code|tool_outputs|python)?[\s\S]*?```/gi, " ")
    .replace(/(?:^|\s)-[a-z0-9_-]+\s*\{[\s\S]*$/i, " ")
    .replace(/(?:^|\s)[a-z][a-z0-9]*(?:_[a-z0-9]+)+\s*\{[\s\S]*$/i, " ")
    .replace(/(?:^|\s)[a-z][a-z0-9]*(?:_[a-z0-9]+)+\s*\(\s*(?:[a-z_][a-z0-9_]*\s*=|['"{[\d-])[\s\S]*$/i, " ")
    .replace(/(?:^|\s)Eylem sonrası ekran\s*:?[\s\S]*$/i, " ")
    .replace(/(?:^|\s)\{?\s*"?output"?\s*:\s*\{[\s\S]*$/i, " ")
    .replace(/(?:^|\s)\{[\s\S]*(?:"?(?:executed|cursorFree|activeWindow|screenChanged|hwnd|patternUsed)"?\s*:|Eylem sonrası ekran)[\s\S]*$/i, " ")
    .replace(/(?:^|\s)(?:tool_code|tool_outputs|call:[a-z0-9_.-]+)\b[\s\S]*$/i, " ")
    .replace(/(?:^|[\s.!?]["'”’]?)\s*(?:The user (?:wants|asked|is asking|said|requested|confirmed|just)\b|The task is (?:complete|done|finished)\b|I (?:have|will|need to|should|am going to) (?:now |already )?(?:initiated?|completed?|clicked?|performed?|executed?|inform|tell|let|respond|confirm|answer|call|use|check|open|close|delete|search|download)\b|I(?:'ll| am) (?:clicking|opening|closing|typing|searching|checking|informing|going to)\b|Let me (?:check|click|open|close|inform|tell|respond|call|try|find|verify)\b|Tell me what\b|What would you like\b|Please tell me\b|Action (?:completed|succeeded|failed)\b|Looking at the (?:screen|screenshot|image)\b|Based on the (?:screen|screenshot|tool)\b|Now I will\b|Next,?\s*I (?:will|should|need to)\b)[\s\S]*$/i, (m) => {
      const lead = m.match(/^[\s]*([.!?])/);
      return lead ? lead[1] : " ";
    })
    .replace(/\s+/g, " ")
    .replace(/\s+[-–—]\s*$/, "")
    .trim();
  if (/^(?:[,;:{}[\]()]+|[-–—]+|output:?|Eylem sonrası ekran:?)$/i.test(cleaned)) return "";
  return cleaned;
}

function appendTranscript(role, text, { stream = false, finished = false, replace = false } = {}) {
  if (typeof text !== "string" || !text.trim()) return;
  const fragment = role === "assistant" ? sanitizeAssistantDisplayText(text) : text.trim();
  if (!fragment) return;
  if (role === "user") {
    state.lastAssistantText = "";
    state.lastAssistantAt = 0;
    state.lastAssistantContentEl = undefined;
  }
  if (role === "assistant" && replace) {
    const targetContent = (state.transcriptStream?.role === "assistant" ? state.transcriptStream.content : undefined) || state.lastAssistantContentEl;
    if (targetContent) {
      targetContent.textContent = fragment;
      state.lastAssistantText = fragment;
      state.lastAssistantAt = Date.now();
      state.lastAssistantContentEl = targetContent;
      recordHoverStatus(fragment);
      if (finished) state.transcriptStream = undefined;
      elements.transcriptList.scrollTop = elements.transcriptList.scrollHeight;
      return;
    }
  }
  if (stream && state.transcriptStream?.role === role) {
    const content = state.transcriptStream.content;
    const previous = content.textContent;
    const merged = fragment.startsWith(previous)
      ? fragment
      : previous + (/^[.,!?;:…]/u.test(fragment) ? "" : " ") + fragment;
    content.textContent = role === "assistant" ? (sanitizeAssistantDisplayText(merged) || previous) : merged;
    if (role === "assistant") {
      state.lastAssistantAt = Date.now();
      state.lastAssistantContentEl = content;
      recordHoverStatus(content.textContent);
    }
    if (finished && (role === "user" || replace)) state.transcriptStream = undefined;
    elements.transcriptList.scrollTop = elements.transcriptList.scrollHeight;
    return;
  }
  if (role === "assistant") {
    const now = Date.now();
    const normPrev = (state.lastAssistantText || "").toLocaleLowerCase("tr-TR").replace(/[^\p{L}\p{N}\s]/gu, "").trim();
    const normNext = fragment.toLocaleLowerCase("tr-TR").replace(/[^\p{L}\p{N}\s]/gu, "").trim();
    const isTailDup = normPrev && normNext && normNext.split(/\s+/).length <= 2 &&
      (normPrev === normNext || normPrev.endsWith(` ${normNext}`));
    if (isTailDup && now - (state.lastAssistantAt || 0) < 5000) {
      return;
    }
    if (stream && state.lastAssistantContentEl && now - (state.lastAssistantAt || 0) < 2000) {
      const prevText = state.lastAssistantContentEl.textContent || "";
      const prevIncomplete = prevText.length > 0 && !/[.!?…]$/u.test(prevText);
      const looksContinuation = /^[%\d\p{Ll},.;:!?…]/u.test(fragment);
      if (prevIncomplete || looksContinuation) {
        const merged = fragment.startsWith(prevText)
          ? fragment
          : prevText + (/^[.,!?;:…]/u.test(fragment) ? "" : " ") + fragment;
        state.lastAssistantContentEl.textContent = sanitizeAssistantDisplayText(merged) || prevText;
        state.lastAssistantAt = now;
        recordHoverStatus(state.lastAssistantContentEl.textContent);
        state.transcriptStream = !finished ? { role, content: state.lastAssistantContentEl } : undefined;
        elements.transcriptList.scrollTop = elements.transcriptList.scrollHeight;
        return;
      }
    }
    state.lastAssistantAt = now;
    recordHoverStatus(fragment);
  }
  elements.emptyTranscript.hidden = true;
  const entry = document.createElement("div");
  entry.className = "transcript-entry";
  const label = document.createElement("span");
  label.className = `transcript-role${role === "assistant" ? " assistant" : ""}`;
  label.textContent = role === "assistant" ? "Pusula Dive" : "Sen";
  const content = document.createElement("span");
  content.className = "transcript-content";
  content.textContent = fragment;
  entry.append(label, content);
  elements.transcriptList.append(entry);
  if (role === "assistant") state.lastAssistantContentEl = content;
  state.transcriptStream = stream && !finished ? { role, content } : undefined;
  elements.transcriptList.scrollTop = elements.transcriptList.scrollHeight;
}

function appendActivityLog(entry, prefix) {
  if (!elements.activityLogList || !entry?.summary) return;
  if (elements.emptyActivity) elements.emptyActivity.hidden = true;
  state.activityCount += 1;
  if (elements.activityCount) elements.activityCount.textContent = String(state.activityCount);

  const row = document.createElement("div");
  row.className = "activity-entry";
  const time = document.createElement("span");
  time.className = "activity-time";
  const dt = new Date(entry.at || Date.now());
  time.textContent = `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}:${String(dt.getSeconds()).padStart(2, "0")}`;

  const tag = document.createElement("span");
  tag.className = "activity-tag";
  if (tag.dataset) tag.dataset.kind = entry.kind || "action";
  tag.textContent = prefix;

  const body = document.createElement("span");
  body.className = "activity-body";
  body.textContent = entry.summary;
  if (entry.detail) {
    const detail = document.createElement("span");
    detail.className = "activity-detail";
    detail.textContent = entry.detail;
    body.append(detail);
  }
  row.append(time, tag, body);
  elements.activityLogList.append(row);
  elements.activityLogList.scrollTop = elements.activityLogList.scrollHeight;
}

function formatLatencyMs(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "—";
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(1)} sn`;
}

function updateLatencyHUD(metrics) {
  if (!elements.latencyHud || !metrics || typeof metrics !== "object") return;
  elements.latencyHud.textContent = [
    `İlk ses: ${formatLatencyMs(metrics.ttfaMs)}`,
    `Adım: ${formatLatencyMs(metrics.lastToolCallMs)}`,
    `Kare: ${formatLatencyMs(metrics.lastCaptureMs)}`
  ].join(" · ");
}

function activateStreamTab(tabName) {
  state.activeStreamTab = tabName === "activity" ? "activity" : "transcript";
  const isActivity = state.activeStreamTab === "activity";
  if (elements.transcriptPane) elements.transcriptPane.hidden = isActivity;
  if (elements.activityPane) elements.activityPane.hidden = !isActivity;
  elements.streamTabTranscript?.classList?.toggle("is-active", !isActivity);
  elements.streamTabActivity?.classList?.toggle("is-active", isActivity);
  elements.streamTabTranscript?.setAttribute?.("aria-selected", String(!isActivity));
  elements.streamTabActivity?.setAttribute?.("aria-selected", String(isActivity));
}

function encodePcm(samples) {
  const pcm = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index++) {
    const sample = Math.max(-1, Math.min(1, samples[index]));
    pcm[index] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return new Uint8Array(pcm.buffer);
}

async function prepareMicrophone() {
  const token = ++state.micToken;
  const selectedId = elements.microphoneSelect.value || state.savedMicrophoneId;
  const baseAudio = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true
  };
  let stream;
  try {
    const audio = selectedId ? { ...baseAudio, deviceId: { exact: selectedId } } : baseAudio;
    stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
  } catch (error) {
    if (selectedId && (error?.name === "OverconstrainedError" || error?.name === "NotFoundError")) {
      showToast("Seçili mikrofon bulunamadı; varsayılan mikrofona geçildi.");
      stream = await navigator.mediaDevices.getUserMedia({ audio: baseAudio, video: false });
    } else {
      throw error;
    }
  }
  if (token !== state.micToken) {
    for (const track of stream.getTracks()) track.stop();
    return;
  }
  state.mediaStream = stream;

  const audioContext = new AudioContext({ latencyHint: "interactive" });
  state.audioContext = audioContext;
  if (audioContext.state === "suspended") {
    await audioContext.resume();
  }
  await audioContext.audioWorklet.addModule("./audio-worklet.js");
  if (token !== state.micToken || state.audioContext !== audioContext) {
    if (audioContext.state !== "closed") await audioContext.close().catch(() => {});
    return;
  }
  try {
    await audioContext.audioWorklet.addModule("./audio-playback-worklet.js");
    if (token !== state.micToken || state.audioContext !== audioContext) {
      if (audioContext.state !== "closed") await audioContext.close().catch(() => {});
      return;
    }
    const playbackWorklet = new AudioWorkletNode(audioContext, "pcm-playback", {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      channelCount: 1,
      outputChannelCount: [1],
      processorOptions: { sourceRate: 24000, prebufferMs: 80 }
    });
    playbackWorklet.connect(audioContext.destination);
    state.playbackWorklet = playbackWorklet;
  } catch {
    // Yedek yol: worklet yüklenemezse appendPcmOutput BufferSource kullanır.
  }
  state.source = audioContext.createMediaStreamSource(stream);
  state.worklet = new AudioWorkletNode(audioContext, "pcm-capture", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: 1,
    outputChannelCount: [1]
  });
  state.worklet.port.onmessage = ({ data }) => {
    if (data.type === "level" && voiceMeterBars.length > 0) {
      if (data.value > 0.02) state.micHeard = true;
      for (let index = 0; index < voiceMeterBars.length; index++) {
        const threshold = (index + 1) / voiceMeterBars.length;
        voiceMeterBars[index].style.height = data.value >= threshold ? `${5 + Math.round(data.value * 11)}px` : "4px";
        voiceMeterBars[index].style.opacity = data.value >= threshold ? "1" : ".35";
      }
      return;
    }
    const now = Date.now();
    const audioConnected = state.connection === "connected" || state.connection === "renewing";
    if (!audioConnected) {
      state.audioIoState = "idle";
      return;
    }
    const inSpeech = now < (state.outputPlaybackEndAt || 0);
    const inTailHold = !inSpeech && now < (state.outputPlaybackUntil || 0);
    state.audioIoState = inSpeech ? "assistant_speaking" : inTailHold ? "post_speech_hold" : "listening";
    const gated = inSpeech || inTailHold;
    const bargeInThreshold = state.liveFullDuplex ? 0.14 : 0.28;

    if (data.type === "pcm") {
      let loudUser = false;
      if (gated && data.samples && data.samples.length > 0) {
        let sum = 0;
        for (let index = 0; index < data.samples.length; index++) sum += data.samples[index] * data.samples[index];
        loudUser = Math.sqrt(sum / data.samples.length) >= bargeInThreshold;
        if (loudUser) state.audioIoState = "interrupted";
      }
      if (!gated || loudUser) {
        api.sendAudio(encodePcm(data.samples));
      }
    } else if (data.type === "vad") {
      const suppressVad = data.speaking && gated && (data.rms || 0) < bargeInThreshold;
      if (!suppressVad) api.sendVad?.({ speaking: Boolean(data.speaking), rms: data.rms });
    }
  };
  state.source.connect(state.worklet);
  state.worklet.connect(audioContext.destination);

  state.micHeard = false;
  clearTimeout(state.micWatchTimer);
  state.micWatchTimer = setTimeout(() => {
    if (token === state.micToken && !state.micHeard) {
      showToast("Mikrofondan ses gelmiyor. Ayarlar'dan mikrofonu değiştir.");
    }
  }, 6000);
  for (const track of stream.getAudioTracks()) {
    track.onended = () => {
      if (token === state.micToken) showToast("Mikrofon bağlantısı koptu.");
    };
  }
}

async function stopAudioCapture() {
  state.micToken++;
  clearTimeout(state.micWatchTimer);
  if (state.worklet) {
    state.worklet.port.onmessage = null;
    state.worklet.disconnect();
    state.worklet = undefined;
  }
  if (state.playbackWorklet) {
    state.playbackWorklet.port.onmessage = null;
    state.playbackWorklet.disconnect();
    state.playbackWorklet = undefined;
  }
  if (state.source) {
    state.source.disconnect();
    state.source = undefined;
  }
  if (state.mediaStream) {
    for (const track of state.mediaStream.getTracks()) track.stop();
    state.mediaStream = undefined;
  }
  stopOutputAudio();
  const audioContext = state.audioContext;
  state.audioContext = undefined;
  if (audioContext && audioContext.state !== "closed") {
    await audioContext.close();
  }
}

function stopOutputAudio() {
  state.outputPlaybackEndAt = 0;
  state.outputPlaybackUntil = 0;
  if (state.audioIoState === "assistant_speaking" || state.audioIoState === "post_speech_hold") {
    state.audioIoState = state.connection === "connected" || state.connection === "renewing" ? "interrupted" : "idle";
  }
  if (state.playbackWorklet) {
    try { state.playbackWorklet.port.postMessage({ type: "clear" }); } catch {}
  }
  for (const source of state.outputSources) {
    try { source.stop(); } catch {}
  }
  state.outputSources.clear();
  if (state.audioContext) state.nextPlaybackTime = state.audioContext.currentTime;
}

async function startConversation() {
  const status = await api.getStatus();
  const isLocalVoice = (elements.voiceEngineSelect?.value || status.voiceEngine) === "local-stt-byom";
  if (!isLocalVoice) {
    if (!status.hasApiKey) {
      if (state.windowMode !== "expanded") await changeWindowMode("expanded");
      elements.settingsPanel.hidden = false;
      activateSettingsTab("engines");
      elements.apiKey.focus();
      showToast("Gemini Live görüşmesi için Ayarlar'dan Gemini API anahtarını gir.");
      return;
    }
    if (!status.encryptionAvailable) {
      throw new Error("Bu Windows oturumunda güvenli anahtar saklama kullanılamıyor.");
    }
  }

  setConnection("connecting", isLocalVoice ? "Yerel CUA oturumu hazırlanıyor…" : "Mikrofon ve Gemini Live hazırlanıyor…");
  try {
    if (isLocalVoice) {
      const sessionRes = await api.startSession();
      if (sessionRes?.sttReady !== false) {
        await prepareMicrophone().catch(() => {});
      }
    } else {
      await Promise.all([prepareMicrophone(), api.startSession()]);
    }
  } catch (error) {
    await Promise.allSettled([stopAudioCapture(), api.stopSession?.()]);
    setConnection("error", error.message);
    throw error;
  }
}

async function stopConversation() {
  setConnection("stopping", "Mikrofon ve canlı oturum kapatılıyor…");
  const [sessionResult, captureResult] = await Promise.allSettled([
    api.stopSession(),
    stopAudioCapture()
  ]);
  const captureError = captureResult.status === "rejected" ? captureResult.reason : undefined;
  const sessionError = sessionResult.status === "rejected" ? sessionResult.reason : undefined;
  if (captureError && sessionError) {
    throw new AggregateError([captureError, sessionError], "Mikrofon ve canlı oturum kapatılırken hata oluştu.");
  }
  if (captureError) throw captureError;
  if (sessionError) throw sessionError;
}

function decodePcm16Base64(base64) {
  const binary = atob(base64);
  const frameCount = Math.floor(binary.length / 2);
  const pcm = new Int16Array(frameCount);
  for (let index = 0; index < frameCount; index++) {
    pcm[index] = binary.charCodeAt(index * 2) | (binary.charCodeAt(index * 2 + 1) << 8);
  }
  return pcm;
}

function appendPcmOutput(base64) {
  if (!state.voiceOutputEnabled || !state.audioContext) return;
  if (state.connection !== "connected" && state.connection !== "renewing") return;
  const binary = atob(base64);
  const frameCount = Math.floor(binary.length / 2);
  if (frameCount > 0) {
    const now = Date.now();
    const chunkMs = Math.max(10, Math.round(frameCount / 24));
    const tailHoldMs = state.liveFullDuplex ? 120 : 220;
    state.outputPlaybackEndAt = Math.max(now, state.outputPlaybackEndAt || 0) + chunkMs;
    state.outputPlaybackUntil = state.outputPlaybackEndAt + tailHoldMs;
    state.audioIoState = "assistant_speaking";
  }
  if (state.playbackWorklet) {
    const pcm = decodePcm16Base64(base64);
    if (pcm.length === 0) return;
    state.playbackWorklet.port.postMessage({ type: "pcm", buffer: pcm.buffer }, [pcm.buffer]);
    return;
  }
  const audioBuffer = state.audioContext.createBuffer(1, frameCount, 24000);
  const channel = audioBuffer.getChannelData(0);
  for (let index = 0; index < frameCount; index++) {
    const sample = (binary.charCodeAt(index * 2) | (binary.charCodeAt(index * 2 + 1) << 8));
    channel[index] = (sample & 0x8000) ? (sample - 0x10000) / 0x8000 : sample / 0x7fff;
  }
  const source = state.audioContext.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(state.audioContext.destination);
  const startAt = Math.max(state.audioContext.currentTime + 0.015, state.nextPlaybackTime);
  source.start(startAt);
  state.nextPlaybackTime = startAt + audioBuffer.duration;
  state.outputSources.add(source);
  source.onended = () => state.outputSources.delete(source);
}

async function refreshMicrophones() {
  const current = elements.microphoneSelect.value || state.savedMicrophoneId;
  const devices = await navigator.mediaDevices.enumerateDevices();
  const microphones = devices.filter((device) => device.kind === "audioinput");
  elements.microphoneSelect.replaceChildren(new Option("Varsayılan mikrofon", ""));
  for (const [index, device] of microphones.entries()) {
    elements.microphoneSelect.add(new Option(device.label || `Mikrofon ${index + 1}`, device.deviceId));
  }
  if (microphones.some((device) => device.deviceId === current)) {
    elements.microphoneSelect.value = current;
  }
}

async function refreshScreenSources() {
  const current = elements.screenSelect.value || state.savedScreenSourceId;
  const sources = await api.listScreens();
  elements.screenSelect.replaceChildren(new Option("Ana ekran (otomatik)", ""));
  for (const source of sources) {
    elements.screenSelect.add(new Option(source.name, source.id));
  }
  if (sources.some((source) => source.id === current)) {
    elements.screenSelect.value = current;
  }
}

async function lookAtScreen() {
  if (state.connection !== "connected") {
    throw new Error("Ekrana bakmak için önce canlı görüşmeyi başlat.");
  }
  const sourceId = elements.screenSelect.value || state.savedScreenSourceId || "";
  const selected = sourceId
    ? (elements.screenSelect.selectedOptions?.[0]?.textContent || "Seçilen ekran")
    : "Ana ekran";
  state.screenLooking = true;
  updateScreenLookState("Ekran görüntüsü alınıyor; tek kare gönderilecek.");
  let statusMessage;
  try {
    const result = await api.lookAtScreen(sourceId);
    if (!result?.sent) throw new Error("Ekran görüntüsü gönderilmedi.");
    appendTranscript("user", `Ekrana bak: ${selected}`);
    statusMessage = `${selected} ekranından tek kare gönderildi. Görüntü kaydedilmedi.`;
  } catch (error) {
    statusMessage = `Ekran görüntüsü gönderilemedi: ${error.message}`;
    throw error;
  } finally {
    state.screenLooking = false;
    updateScreenLookState(statusMessage);
  }
}

async function submitCommand(rawMessage) {
  const message = String(rawMessage || "").trim();
  if (!message) return;
  elements.sendText.disabled = true;
  try {
    appendTranscript("user", message);
    const shortReq = message.length > 72 ? `${message.slice(0, 69).trimEnd()}…` : message;
    setActionStatus({
      phase: "working",
      label: "Anlaşıldı",
      text: `İsteğini aldım: “${shortReq}”. Şimdi uygun işlemi başlatıyorum.`
    });
    if (state.connection === "connected") {
      const isLocal = elements.voiceEngineSelect?.value === "local-stt-byom";
      setCurrentActivity(isLocal ? "Yerel CUA'ya gönderildi…" : "Gemini Live'a gönderildi…", isLocal ? "Yerel CUA" : "Gemini Live");
      await api.sendText(message);
    } else {
      setCurrentActivity(`Çalıştırılıyor: ${message.slice(0, 48)}`, "Hızlı motor");
      const res = await api.runLocalCommand(message);
      const sourceLabel = res?.source === "local_fast"
        ? "Anlık C Motoru"
        : res?.source?.startsWith("llm:")
          ? `Model · ${res.source.slice(4)}`
          : "Yanıt";
      setCurrentActivity(
        res?.dryRun ? "Kılavuz önizleme" : res?.ok === false ? "Eşleşme bulunamadı" : "Tamamlandı",
        sourceLabel
      );
      if (res?.reply) appendTranscript("assistant", res.reply);
    }
  } catch (error) {
    showToast(error.message || "Komut çalıştırılamadı.");
    setCurrentActivity("Hata oluştu", "Uyarı");
  } finally {
    elements.sendText.disabled = false;
  }
}

function activateSettingsTab(tabName) {
  if (typeof document.querySelectorAll !== "function") return;
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".tab-pane").forEach((pane) => {
    pane.hidden = pane.dataset.pane !== tabName;
  });
}

const PROVIDER_META = Object.freeze({
  gemini: { name: "Google Gemini", group: "Bulut", live: true },
  openai: { name: "OpenAI", group: "Bulut" },
  anthropic: { name: "Claude (Anthropic)", group: "Bulut" },
  deepseek: { name: "DeepSeek", group: "Bulut" },
  openrouter: { name: "OpenRouter", group: "Bulut" },
  groq: { name: "Groq", group: "Bulut" },
  mistral: { name: "Mistral AI", group: "Bulut" },
  xai: { name: "xAI (Grok)", group: "Bulut" },
  cohere: { name: "Cohere", group: "Bulut" },
  ollama: { name: "Ollama", group: "Yerel", local: true },
  lmstudio: { name: "LM Studio", group: "Yerel", local: true },
  llamacpp: { name: "llama.cpp", group: "Yerel", local: true },
  jan: { name: "Jan", group: "Yerel", local: true },
  vllm: { name: "vLLM", group: "Yerel", local: true },
  together: { name: "Together AI", group: "Diğer" },
  fireworks: { name: "Fireworks AI", group: "Diğer" },
  perplexity: { name: "Perplexity", group: "Diğer" },
  cerebras: { name: "Cerebras", group: "Diğer" },
  github: { name: "GitHub Models", group: "Diğer" },
  custom: { name: "Özel API", group: "Diğer", local: true }
});

function updateProviderMarks() {
  if (typeof document.querySelectorAll !== "function") return;
  const active = elements.plannerProvider?.value || "none";
  document.querySelectorAll(".provider-btn").forEach((btn) => {
    const id = btn.dataset.provider;
    const isActive = id === active || (id === "gemini" && active === "none" && state.hasApiKey);
    btn.classList.toggle("is-active", isActive);
    btn.classList.toggle("is-ready", id === "gemini" && state.hasApiKey);
  });
}

function updatePlannerFieldsVisibility() {
  const provider = state.modalProvider || elements.plannerProvider?.value || "none";
  const preset = state.providerPresets?.[provider] || {};
  const isLocal = Boolean(preset.isLocal) || Boolean(PROVIDER_META[provider]?.local);
  if (elements.plannerModel) {
    elements.plannerModel.placeholder = preset.defaultModel ? `Model adı (${preset.defaultModel})` : "Model adı";
  }
  if (elements.plannerBaseUrl) {
    elements.plannerBaseUrl.hidden = provider === "none";
    elements.plannerBaseUrl.placeholder = preset.baseUrl
      ? `Adres (varsayılan: ${preset.baseUrl})`
      : "Adres (https://…/v1/chat/completions)";
  }
  if (elements.plannerKeyWrap) {
    elements.plannerKeyWrap.hidden = provider === "none" || (isLocal && provider !== "custom");
  }
  if (elements.discoverLocalLlms) elements.discoverLocalLlms.hidden = !isLocal;
  updateProviderMarks();
}

function openProviderModal(provider) {
  const meta = PROVIDER_META[provider];
  if (!meta || !elements.providerModal) return;
  state.modalProvider = provider;
  elements.providerModalTitle.textContent = meta.name;
  if (elements.providerModalGroup) {
    elements.providerModalGroup.textContent = meta.group || "Sağlayıcı";
    elements.providerModalGroup.hidden = false;
  }
  elements.providerModalIcon.src = `assets/providers/${provider}.svg`;
  elements.modalGemini.hidden = !meta.live;
  elements.modalPlanner.hidden = Boolean(meta.live);
  if (!meta.live) {
    elements.plannerProvider.value = provider;
    const preset = state.providerPresets?.[provider] || {};
    if (provider !== state.savedPlannerProvider) {
      elements.plannerModel.value = "";
      if (elements.plannerBaseUrl) {
        elements.plannerBaseUrl.value = (preset.baseUrl && meta.local && provider !== "custom") ? preset.baseUrl : "";
      }
    }
    if (elements.providerModalHelp) {
      elements.providerModalHelp.textContent = meta.local && provider !== "custom"
        ? "Yerel sunucu çalışırken 'Yerel tara' ile modelleri otomatik algılayabilirsin."
        : "Model adını ve API anahtarını gir; istersen uç nokta adresini de özelleştirebilirsin.";
    }
    if (elements.localLlmDiscovery) {
      elements.localLlmDiscovery.textContent = "";
      elements.localLlmDiscovery.dataset.error = "false";
    }
  }
  elements.providerModal.hidden = false;
  updatePlannerFieldsVisibility();
  (meta.live ? elements.apiKey : elements.plannerKeyWrap.hidden ? elements.plannerModel : elements.plannerKey).focus?.();
}

function closeProviderModal() {
  if (!elements.providerModal || elements.providerModal.hidden) return;
  elements.providerModal.hidden = true;
  state.modalProvider = undefined;
  elements.apiKey.value = "";
  elements.plannerKey.value = "";
  elements.plannerProvider.value = state.savedPlannerProvider || "none";
  updatePlannerFieldsVisibility();
}

async function loadAdvancedPreferences() {
  const info = await api.getPreferences?.();
  if (!info) return;
  if (info.providers) state.providerPresets = info.providers;
  const prefs = info.preferences || {};
  state.savedPlannerProvider = prefs.plannerProvider || "none";
  elements.plannerProvider.value = state.savedPlannerProvider;
  elements.plannerModel.value = prefs.plannerModel || "";
  if (elements.plannerBaseUrl) elements.plannerBaseUrl.value = prefs.plannerBaseUrl || "";
  if (elements.liveVoice && prefs.liveVoice) elements.liveVoice.value = prefs.liveVoice;
  if (typeof prefs.voiceOutputEnabled === "boolean") {
    state.voiceOutputEnabled = prefs.voiceOutputEnabled;
    updateVoiceOutputUI();
  }
  if (typeof prefs.microphoneId === "string") state.savedMicrophoneId = prefs.microphoneId;
  if (typeof prefs.screenSourceId === "string") {
    state.savedScreenSourceId = prefs.screenSourceId;
    void api.selectScreen?.(prefs.screenSourceId).catch(() => {});
  }
  if (prefs.executionMode) updateExecutionModeUI(prefs.executionMode);
  applyAppearancePrefsUI(prefs);
  if (elements.voiceEngineSelect && prefs.voiceEngine) elements.voiceEngineSelect.value = prefs.voiceEngine;
  state.liveFullDuplex = Boolean(prefs.liveFullDuplex);
  if (elements.toggleLiveDuplex) elements.toggleLiveDuplex.checked = state.liveFullDuplex;
  if (info.browserBridge) updateBrowserBridgeUI(info.browserBridge);
  if (elements.toggleLocalVadHold) elements.toggleLocalVadHold.checked = prefs.localVadHoldEnabled !== false;
  if (elements.toggleEscalation) elements.toggleEscalation.checked = prefs.escalationEnabled !== false;
  if (elements.togglePreemption) elements.togglePreemption.checked = prefs.preemptionEnabled !== false;
  if (elements.toggleRoiRefine) elements.toggleRoiRefine.checked = prefs.roiRefineEnabled !== false;
  if (elements.toggleDisableReasoning) elements.toggleDisableReasoning.checked = prefs.disableReasoningFast !== false;
  if (elements.toggleStreamingActions) elements.toggleStreamingActions.checked = Boolean(prefs.streamingActionsEnabled);
  if (elements.toggleDraftPrivacy) elements.toggleDraftPrivacy.checked = prefs.draftPrivacySkipScreen !== false;
  if (elements.localSttEngine && prefs.localSttEngine) elements.localSttEngine.value = prefs.localSttEngine;
  if (elements.localSttBinary) elements.localSttBinary.value = prefs.localSttBinary || "";
  if (elements.localSttModel) elements.localSttModel.value = prefs.localSttModel || "";
  if (elements.localSttEndpoint) elements.localSttEndpoint.value = prefs.localSttEndpoint || "";
  if (elements.togglePrivacyShield) elements.togglePrivacyShield.checked = prefs.privacyShieldEnabled !== false;
  if (elements.privacyBlockedApps) {
    elements.privacyBlockedApps.value = prefs.privacyBlockedApps || "";
    renderBlockedAppsChips();
  }
  if (elements.removePlannerKey) elements.removePlannerKey.hidden = !info.hasPlannerKey;
  updatePlannerFieldsVisibility();
  const noteSummary = `Kayıtlı bağlam notu: ${info.factCount ?? 0}`;
  elements.preferencesStatus.textContent = "";
  elements.preferencesStatus.dataset.error = "false";
  if (elements.memorySummary) elements.memorySummary.textContent = noteSummary;
}

async function saveAllPreferences(statusMessage = "Kaydedildi.") {
  const provider = elements.plannerProvider.value;
  const preset = state.providerPresets?.[provider] || {};
  if (preset.requiresKey && !elements.plannerKey.value.trim() && provider !== state.savedPlannerProvider) {
    throw new Error("Bu sağlayıcı için API anahtarını yapıştır.");
  }
  const patch = {
    plannerProvider: provider,
    plannerModel: elements.plannerModel.value,
    plannerBaseUrl: elements.plannerBaseUrl?.value || "",
    liveVoice: elements.liveVoice?.value || "Kore"
  };
  if (elements.plannerKey.value.trim()) {
    patch.plannerApiKey = elements.plannerKey.value.trim();
  }
  const saved = await api.savePreferences?.(patch);
  elements.plannerKey.value = "";
  state.savedPlannerProvider = provider;
  if (elements.removePlannerKey && typeof saved?.hasPlannerKey === "boolean") {
    elements.removePlannerKey.hidden = !saved.hasPlannerKey;
  }
  updateProviderMarks();
  showToast(statusMessage);
}

/* Event Bindings */
elements.sessionToggle.addEventListener("click", async () => {
  try {
    if (state.connection === "connected" || state.connection === "renewing" || state.connection === "reconnecting") await stopConversation();
    else if (state.connection !== "connecting") await startConversation();
  } catch (error) {
    showToast(error.message || "İşlem tamamlanamadı.");
  }
});

elements.screenLook.addEventListener("click", async () => {
  try {
    await lookAtScreen();
  } catch (error) {
    showToast(error.message || "Ekran görüntüsü gönderilemedi.");
  }
});

elements.computerControlToggle.addEventListener("click", async () => {
  elements.computerControlToggle.disabled = true;
  try {
    const result = await api.setComputerControl(!state.computerControlEnabled);
    state.computerControlEnabled = result.enabled;
    updateComputerControlUI();
  } catch (error) {
    showToast(error.message || "Bilgisayar kontrolü değiştirilemedi.");
  } finally {
    elements.computerControlToggle.disabled = !["connected", "renewing"].includes(state.connection);
  }
});

elements.approvalApprove.addEventListener("click", () => {
  if (!state.pendingApprovalId) return;
  const id = state.pendingApprovalId;
  clearApprovalRequest();
  void api.respondApproval?.(id, true);
});
elements.approvalDeny.addEventListener("click", () => {
  if (!state.pendingApprovalId) return;
  const id = state.pendingApprovalId;
  clearApprovalRequest();
  void api.respondApproval?.(id, false);
});

elements.voiceOutputToggle.addEventListener("click", () => {
  state.voiceOutputEnabled = !state.voiceOutputEnabled;
  updateVoiceOutputUI();
  void api.savePreferences?.({ voiceOutputEnabled: state.voiceOutputEnabled }).catch(() => {});
});
elements.windowModeToggle.addEventListener("click", () => {
  cancelNotchTimers();
  void changeWindowMode(state.windowMode === "expanded" ? "compact" : "expanded")
    .catch((error) => showToast(`Pencere görünümü değiştirilemedi: ${error.message}`));
});
elements.notchStrip.addEventListener("click", () => {
  cancelNotchTimers();
  void changeWindowMode("expanded").catch((error) => showToast(`Pencere açılamadı: ${error.message}`));
});
elements.appShell.addEventListener("click", (event) => {
  if (state.windowMode !== "peek") return;
  if (event?.target?.closest?.("button, select, input, a")) return;
  cancelNotchTimers();
  void changeWindowMode("expanded").catch((error) => showToast(`Pencere açılamadı: ${error.message}`));
});
elements.appShell.addEventListener("mouseenter", () => {
  cancelNotchTimers();
  if (state.windowMode === "compact" || state.windowMode === "notice") {
    void changeWindowMode("peek").catch((error) => showToast(`Panel açılamadı: ${error.message}`));
  }
});
elements.appShell.addEventListener("mouseleave", () => {
  scheduleNotchCollapse(160);
});
window.addEventListener?.("blur", () => {
  if (state.windowMode === "peek" && document.body.dataset.notchTransition !== "expanding") {
    scheduleNotchCollapse(120);
  }
});

if (typeof document.querySelector === "function") {
  document.querySelector(".brand")?.addEventListener("click", (event) => {
    event.preventDefault();
    if (!elements.settingsPanel.hidden) elements.settingsPanel.hidden = true;
  });
}

elements.settingsToggle.addEventListener("click", async () => {
  cancelNotchTimers();
  const wasExpanded = state.windowMode === "expanded";
  if (!wasExpanded) {
    try {
      await changeWindowMode("expanded");
    } catch (error) {
      showToast(`Ayarlar açılamadı: ${error.message}`);
      return;
    }
  }
  elements.settingsPanel.hidden = wasExpanded ? !elements.settingsPanel.hidden : false;
  if (!elements.settingsPanel.hidden) {
    void refreshMicrophones().catch((error) => showToast(error.message));
    void refreshScreenSources().catch((error) => showToast(`Ekranlar listelenemedi: ${error.message}`));
    void loadAdvancedPreferences().catch(() => {});
  }
});

if (typeof document.querySelectorAll === "function") {
  document.querySelectorAll(".provider-btn").forEach((btn) => {
    btn.addEventListener("click", () => openProviderModal(btn.dataset.provider));
  });
}
elements.providerModalClose?.addEventListener("click", closeProviderModal);
elements.providerModal?.addEventListener("click", (event) => {
  if (event.target === elements.providerModal) closeProviderModal();
});
document.addEventListener?.("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (elements.providerModal && !elements.providerModal.hidden) closeProviderModal();
  else if (elements.blockedAppsModal && !elements.blockedAppsModal.hidden) elements.blockedAppsModal.hidden = true;
  else if (elements.mcpModal && !elements.mcpModal.hidden) elements.mcpModal.hidden = true;
  else if (elements.routinesModal && !elements.routinesModal.hidden) elements.routinesModal.hidden = true;
  else if (elements.shortcutsModal && !elements.shortcutsModal.hidden) elements.shortcutsModal.hidden = true;
});
elements.revealPlannerKey?.addEventListener("click", () => {
  if (!elements.plannerKey) return;
  const reveal = elements.plannerKey.type === "password";
  elements.plannerKey.type = reveal ? "text" : "password";
  elements.revealPlannerKey.textContent = reveal ? "Gizle" : "Göster";
});
elements.testProviderBtn?.addEventListener("click", async () => {
  if (!api.testProvider) return;
  const provider = elements.plannerProvider?.value || state.modalProvider || "none";
  elements.testProviderBtn.disabled = true;
  if (elements.localLlmDiscovery) {
    elements.localLlmDiscovery.textContent = "Bağlantı test ediliyor…";
    elements.localLlmDiscovery.dataset.error = "false";
  }
  try {
    const res = await api.testProvider({
      provider,
      model: elements.plannerModel?.value || "",
      baseUrl: elements.plannerBaseUrl?.value || "",
      apiKey: elements.plannerKey?.value || ""
    });
    if (elements.localLlmDiscovery) {
      elements.localLlmDiscovery.textContent = `Bağlantı başarılı (${res.elapsedMs} ms · ${res.model}).`;
      elements.localLlmDiscovery.dataset.error = "false";
    }
  } catch (error) {
    if (elements.localLlmDiscovery) {
      elements.localLlmDiscovery.textContent = `Test başarısız: ${error.message}`;
      elements.localLlmDiscovery.dataset.error = "true";
    }
  } finally {
    elements.testProviderBtn.disabled = false;
  }
});
elements.useGeminiPlanner?.addEventListener("click", async () => {
  try {
    await api.savePreferences?.({ plannerProvider: "none", plannerModel: "", plannerBaseUrl: "" });
    state.savedPlannerProvider = "none";
    elements.plannerProvider.value = "none";
    updateProviderMarks();
    elements.keyStatus.textContent = "Yazılı komutlar Gemini kullanıyor.";
    elements.keyStatus.dataset.error = "false";
  } catch (error) {
    elements.keyStatus.textContent = error.message;
    elements.keyStatus.dataset.error = "true";
  }
});

elements.liveVoice?.addEventListener("change", () => {
  void api.savePreferences?.({ liveVoice: elements.liveVoice.value })
    .then(() => showToast(`Canlı konuşma sesi ${elements.liveVoice.value} olarak ayarlandı.`))
    .catch(() => {});
});

elements.microphoneSelect?.addEventListener("change", () => {
  state.savedMicrophoneId = elements.microphoneSelect.value;
  void api.savePreferences?.({ microphoneId: state.savedMicrophoneId }).catch(() => {});
});

elements.screenSelect?.addEventListener("change", () => {
  state.savedScreenSourceId = elements.screenSelect.value;
  void api.savePreferences?.({ screenSourceId: state.savedScreenSourceId }).catch(() => {});
  void api.selectScreen?.(state.savedScreenSourceId).catch((error) => showToast(`Ekran seçilemedi: ${error.message}`));
});

elements.executionModeSelect?.addEventListener("change", () => {
  const mode = elements.executionModeSelect.value;
  void api.setExecutionMode?.(mode)
    .then(() => {
      updateExecutionModeUI(mode);
      showToast(`Çalışma modu: ${EXECUTION_MODE_LABELS[mode] || mode}`);
    })
    .catch((error) => showToast(error.message || "Çalışma modu değiştirilemedi."));
});

function saveAppearancePatch(patch, toastMsg) {
  void api.savePreferences?.(patch)
    .then((saved) => {
      if (saved?.preferences) applyAppearancePrefsUI(saved.preferences);
      if (toastMsg) showToast(toastMsg);
    })
    .catch((error) => showToast(error.message || "Görünüm ayarı kaydedilemedi."));
}

if (typeof document.querySelectorAll === "function") {
  document.querySelectorAll("[data-ui-theme]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const uiTheme = btn.dataset.uiTheme;
      if (document.body?.dataset) document.body.dataset.uiTheme = uiTheme;
      saveAppearancePatch({ uiTheme });
    });
  });
  document.querySelectorAll("[data-notch-pos]").forEach((btn) => {
    btn.addEventListener("click", () => saveAppearancePatch({ notchPosition: btn.dataset.notchPos }));
  });
  document.querySelectorAll("[data-cursor-style]").forEach((btn) => {
    btn.addEventListener("click", () => saveAppearancePatch({ cursorStyle: btn.dataset.cursorStyle }));
  });
  document.querySelectorAll("[data-cursor-color]").forEach((btn) => {
    btn.addEventListener("click", () => saveAppearancePatch({ cursorColor: btn.dataset.cursorColor }));
  });
  document.querySelectorAll("[data-cursor-size]").forEach((btn) => {
    btn.addEventListener("click", () => saveAppearancePatch({ cursorSize: btn.dataset.cursorSize }));
  });
  document.querySelectorAll("[data-border-glow]").forEach((btn) => {
    btn.addEventListener("click", () => saveAppearancePatch({ screenBorderGlow: btn.dataset.borderGlow }));
  });
}

elements.toggleClickRipple?.addEventListener("change", () => {
  saveAppearancePatch({ showClickRipple: Boolean(elements.toggleClickRipple.checked) });
});
elements.toggleActionLabel?.addEventListener("change", () => {
  saveAppearancePatch({ showActionLabel: Boolean(elements.toggleActionLabel.checked) });
});
elements.previewCursorBtn?.addEventListener("click", () => {
  void api.previewCursor?.().catch((error) => showToast(error.message || "Önizleme gösterilemedi."));
});
const handleClearAnnotations = () => {
  void api.clearAnnotations?.()
    .then((res) => showToast(res?.clearedCount ? `${res.clearedCount} ekran işareti temizlendi.` : "Ekranda temizlenecek işaret yok."))
    .catch((error) => showToast(error.message || "İşaretler temizlenemedi."));
};
elements.clearAnnotationsBtn?.addEventListener("click", handleClearAnnotations);
elements.settingsClearAnnotations?.addEventListener("click", handleClearAnnotations);

elements.removePlannerKey?.addEventListener("click", async () => {
  try {
    await api.removePlannerKey?.();
    elements.removePlannerKey.hidden = true;
    showToast("Anahtar silindi.");
  } catch (error) {
    elements.preferencesStatus.textContent = error.message || "Anahtar silinemedi.";
    elements.preferencesStatus.dataset.error = "true";
  }
});

elements.discoverLocalLlms?.addEventListener("click", async () => {
  try {
    const found = await api.discoverLocalLlms?.() || [];
    if (elements.localLlmDiscovery) {
      elements.localLlmDiscovery.textContent = found.length > 0
        ? found.map((l) => `${l.label}: ${l.models.slice(0, 4).join(", ") || "hazır"}`).join(" · ")
        : "Çalışan yerel sunucu yok.";
    }
    const match = found.find((l) => l.provider === state.modalProvider) || found[0];
    if (match?.models?.[0]) {
      if (match.provider !== state.modalProvider) openProviderModal(match.provider);
      if (!elements.plannerModel.value.trim()) elements.plannerModel.value = match.models[0];
    }
  } catch (error) {
    showToast(error.message || "Yerel modeller taranamadı.");
  }
});

elements.runNativeBench?.addEventListener("click", async () => {
  elements.runNativeBench.disabled = true;
  elements.nativeBenchResult.textContent = "Ölçülüyor…";
  elements.nativeBenchResult.dataset.error = "false";
  try {
    const b = await api.runNativeBench?.();
    elements.nativeBenchResult.textContent =
      `Kare (${b.outWidth}×${b.outHeight}, ${Math.round(b.jpegBytes / 1024)} KB): ${b.dxgiFrameMs >= 0 ? `${b.dxgiFrameMs} ms (DXGI)` : `${b.captureJpegMs} ms (GDI)`} · Pencere sorgusu: ${b.activeWindowUs} µs`;
  } catch (error) {
    elements.nativeBenchResult.textContent = error.message || "Ölçüm yapılamadı.";
    elements.nativeBenchResult.dataset.error = "true";
  } finally {
    elements.runNativeBench.disabled = false;
  }
});

elements.notchStrip?.addEventListener("mousemove", (event) => {
  if (!elements.notchMark?.style || typeof elements.notchMark.getBoundingClientRect !== "function") return;
  const rect = elements.notchMark.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const deg = Math.round((Math.atan2(event.clientY - cy, event.clientX - cx) * 180) / Math.PI + 90);
  elements.notchMark.style.setProperty("--needle-angle", `${deg}deg`);
});
elements.notchStrip?.addEventListener("mouseleave", () => {
  elements.notchMark?.style?.setProperty?.("--needle-angle", "0deg");
});
elements.settingsClose.addEventListener("click", () => { elements.settingsPanel.hidden = true; });
elements.streamTabTranscript?.addEventListener("click", () => activateStreamTab("transcript"));
elements.streamTabActivity?.addEventListener("click", () => activateStreamTab("activity"));

if (typeof document.querySelectorAll === "function") {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => activateSettingsTab(btn.dataset.tab));
  });
  document.querySelectorAll(".chip-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cmd = btn.dataset.command;
      if (cmd) void submitCommand(cmd);
    });
  });
}

elements.refreshDevices.addEventListener("click", () => {
  void refreshMicrophones().then(() => showToast("Mikrofon listesi yenilendi.")).catch((error) => showToast(error.message));
});
elements.refreshScreens.addEventListener("click", () => {
  void refreshScreenSources().then(() => showToast("Ekran listesi yenilendi.")).catch((error) => showToast(error.message));
});
elements.revealKey.addEventListener("click", () => {
  const reveal = elements.apiKey.type === "password";
  elements.apiKey.type = reveal ? "text" : "password";
  elements.revealKey.textContent = reveal ? "Gizle" : "Göster";
  elements.revealKey.setAttribute("aria-label", reveal ? "API anahtarını gizle" : "API anahtarını göster");
});
elements.saveKey.addEventListener("click", async () => {
  const value = elements.apiKey.value.trim();
  if (!value) {
    elements.keyStatus.textContent = "Anahtarı yapıştır.";
    elements.keyStatus.dataset.error = "true";
    return;
  }
  elements.saveKey.disabled = true;
  elements.keyStatus.textContent = "Kaydediliyor…";
  elements.keyStatus.dataset.error = "false";
  try {
    await api.saveApiKey(value);
    elements.apiKey.value = "";
    elements.removeKey.hidden = false;
    state.hasApiKey = true;
    updateProviderMarks();
    elements.keyStatus.textContent = "Kaydedildi.";
  } catch (error) {
    elements.keyStatus.textContent = error.message;
    elements.keyStatus.dataset.error = "true";
  } finally {
    elements.saveKey.disabled = false;
  }
});
elements.removeKey.addEventListener("click", async () => {
  try {
    await api.removeApiKey();
    elements.removeKey.hidden = true;
    state.hasApiKey = false;
    updateProviderMarks();
    elements.keyStatus.textContent = "Silindi.";
    elements.keyStatus.dataset.error = "false";
  } catch (error) {
    elements.keyStatus.textContent = error.message;
    elements.keyStatus.dataset.error = "true";
  }
});

elements.savePreferences.addEventListener("click", async () => {
  elements.savePreferences.disabled = true;
  try {
    await saveAllPreferences("Kaydedildi.");
    closeProviderModal();
  } catch (error) {
    elements.localLlmDiscovery.textContent = error.message || "Kaydedilemedi.";
  } finally {
    elements.savePreferences.disabled = false;
  }
});

elements.clearMemory.addEventListener("click", async () => {
  try {
    await api.clearMemory?.();
    elements.preferencesStatus.textContent = "Bağlam hafızası temizlendi.";
    elements.preferencesStatus.dataset.error = "false";
    if (elements.memorySummary) elements.memorySummary.textContent = "Kayıtlı bağlam notu: 0";
  } catch (error) {
    elements.preferencesStatus.textContent = error.message || "Hafıza temizlenemedi.";
    elements.preferencesStatus.dataset.error = "true";
  }
});

elements.textForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = elements.textInput.value.trim();
  if (!message) return;
  elements.textInput.value = "";
  await submitCommand(message);
});

elements.clearTranscript.addEventListener("click", () => {
  if (state.activeStreamTab === "activity") {
    elements.activityLogList?.querySelectorAll?.(".activity-entry").forEach((entry) => entry.remove());
    if (elements.emptyActivity) elements.emptyActivity.hidden = false;
    state.activityCount = 0;
    if (elements.activityCount) elements.activityCount.textContent = "0";
    return;
  }
  elements.transcriptList.querySelectorAll?.(".transcript-entry").forEach((entry) => entry.remove());
  elements.emptyTranscript.hidden = false;
  state.transcriptStream = undefined;
  state.lastAssistantContentEl = undefined;
});

/* Main Process Event Subscriptions */
api.onState(({ state: next, message }) => {
  setConnection(next, message);
  if (next === "idle" || next === "error") {
    void stopAudioCapture().catch((error) => showToast(`Mikrofon kapatılamadı: ${error.message}`));
  }
});
api.onUserTranscript(({ text, finished }) => {
  if (text) {
    appendTranscript("user", text, { stream: true, finished });
  }
  if (finished) state.transcriptStream = undefined;
});
api.onAssistantTranscript(({ text, finished, replace }) => {
  if (text) {
    appendTranscript("assistant", text, { stream: true, finished, replace: replace === true });
    state.lastAssistantText = state.transcriptStream?.role === "assistant"
      ? state.transcriptStream.content.textContent
      : (replace ? sanitizeAssistantDisplayText(text) : elements.assistantResponseText.textContent);
    recordHoverStatus(state.lastAssistantText);
  }
  if (finished && replace) state.transcriptStream = undefined;
});
api.onTranscriptTurnComplete(() => {
  if (state.transcriptStream?.role === "assistant") {
    recordHoverStatus(state.transcriptStream.content.textContent);
  }
  state.transcriptStream = undefined;
});
api.onStopRequested(() => {
  setConnection("stopping", "Görüşme kapatılıyor…");
  void stopAudioCapture().catch((error) => showToast(`Mikrofon kapatılamadı: ${error.message}`));
});
api.onAudio(({ data }) => {
  try { appendPcmOutput(data); } catch (error) { showToast(`Ses yanıtı çalınamadı: ${error.message}`); }
});
api.onAudioInterrupt(() => stopOutputAudio());
api.onNotice(({ message }) => showToast(message));
api.onToggleSession?.(() => elements.sessionToggle.click());
api.onVoiceHeard?.(({ text, engine, elapsedMs, at }) => {
  if (!elements.heardLine) return;
  if (!text) {
    elements.heardLine.hidden = true;
    return;
  }
  const timeStr = at ? new Date(at).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
  const meta = [engine, elapsedMs ? `${elapsedMs}ms` : "", timeStr].filter(Boolean).join(" · ");
  elements.heardLine.textContent = `Duyulan: “${text}”${meta ? ` (${meta})` : ""}`;
  elements.heardLine.hidden = false;
});
api.onTaskSteps?.(({ items }) => {
  if (!elements.taskChecklist) return;
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) {
    elements.taskChecklist.hidden = true;
    elements.taskChecklist.innerHTML = "";
    return;
  }
  elements.taskChecklist.innerHTML = "";
  for (const item of list) {
    const li = document.createElement("li");
    li.dataset.status = item.status || "running";
    const mark = item.status === "done" ? "✓" : item.status === "failed" ? "✕" : item.status === "warn" ? "!" : item.status === "cancelled" ? "−" : "…";
    li.textContent = `${mark} ${item.label || `Adım ${item.step}`}`;
    elements.taskChecklist.appendChild(li);
  }
  elements.taskChecklist.hidden = false;
});
api.onConnectionHealth?.((snap) => {
  if (!elements.connectionHealthPill) return;
  if (!snap || snap.state === "connected") {
    elements.connectionHealthPill.hidden = true;
    return;
  }
  const secs = Math.max(1, Math.round((snap.elapsedMs || 0) / 1000));
  if (snap.state === "slow") {
    elements.connectionHealthPill.textContent = `Bağlantı yavaş (${secs} sn)${snap.label ? ` · ${snap.label}` : ""}`;
  } else if (snap.state === "reconnecting") {
    elements.connectionHealthPill.textContent = `Yeniden bağlanıyor (#${snap.reconnectAttempt || 1})…`;
  } else {
    elements.connectionHealthPill.textContent = snap.offlineReason || "Bağlantı koptu.";
  }
  elements.connectionHealthPill.dataset.state = snap.state;
  elements.connectionHealthPill.hidden = false;
});
api.onComputerControlState(({ enabled }) => {
  state.computerControlEnabled = enabled === true;
  updateComputerControlUI();
});
api.onExecutionMode?.(({ mode }) => {
  updateExecutionModeUI(mode);
});
api.onApprovalRequest?.((payload) => {
  showApprovalRequest(payload);
});
api.onApprovalClear?.((payload) => {
  clearApprovalRequest(payload?.requestId);
});
api.onChoiceRequest?.((payload) => showChoiceRequest(payload));
api.onChoiceClear?.(() => clearChoiceRequest());
api.onActionStatus?.((payload) => {
  if (payload && typeof payload === "object") {
    setActionStatus(payload);
  }
});
api.onActivityLog?.((entry) => {
  if (entry?.summary) {
    const prefix = entry.kind === "cursor_free" ? "Arka Plan"
      : entry.kind === "guide" ? "Kılavuz"
      : entry.kind === "blocked" ? "Engel"
      : entry.kind === "denied" ? "İptal"
      : entry.kind === "escalation" ? "Yükseltme"
      : entry.kind === "fast_path" ? "Hızlı Yol"
      : entry.kind === "stt" ? "Yerel STT"
      : entry.kind === "byom_cua" ? "BYOM CUA"
      : entry.kind === "error" ? "Uyarı"
      : "Eylem";
    setCurrentActivity(`${prefix}: ${entry.summary}`, prefix);
    setActionStatus({
      phase: entry.kind === "error" || entry.kind === "blocked" ? "error" : entry.ok === false ? "warn" : "done",
      label: prefix,
      text: `${prefix}: ${entry.summary}`
    });
    appendActivityLog(entry, prefix);
    if (state.transcriptStream?.role !== "assistant") {
      elements.assistantResponseText.textContent = `${prefix}: ${entry.summary}`;
    }
    if (entry.kind === "error" && entry.detail) {
      showToast(entry.detail);
    }
  }
});
api.onScreenFeedState(({ active }) => {
  state.screenFeedActive = active === true;
  updateComputerControlUI();
});
api.onComputerActionResult(({ success, message }) => {
  if (typeof message === "string" && message && success === false) {
    showToast(message);
  }
});
api.onWindowMode(updateWindowMode);
api.onMetrics?.((metrics) => updateLatencyHUD(metrics));
api.onAnnotationsCount?.(({ count }) => updateAnnotationsCountUI(count));
navigator.mediaDevices?.addEventListener?.("devicechange", () => {
  void refreshMicrophones().catch((error) => showToast(error.message));
});

/* Instant Boot */
updateVoiceOutputUI();
updateComputerControlUI();
updateEngineBadge();
updatePlannerFieldsVisibility();
updateWindowMode(document.body.dataset.windowMode);
void api.getStatus().then((status) => {
  elements.removeKey.hidden = !status.hasApiKey;
  state.hasApiKey = Boolean(status.hasApiKey);
  updateProviderMarks();
  if (typeof status.computerControlEnabled === "boolean") state.computerControlEnabled = status.computerControlEnabled;
  if (typeof status.screenFeedActive === "boolean") state.screenFeedActive = status.screenFeedActive;
  if (status.executionMode) updateExecutionModeUI(status.executionMode);
  if (typeof status.annotationsCount === "number") updateAnnotationsCountUI(status.annotationsCount);
  if (status.appVersion && elements.appVersionLabel) elements.appVersionLabel.textContent = `v${status.appVersion}`;
  if (status.connectionState && status.connectionState !== "idle") setConnection(status.connectionState);
  elements.nativeEngineStatus.textContent = status.nativeEngineAvailable
    ? "Yerel motor hazır · DXGI ekran kopyası, önbellekli UIA, Çift Esc"
    : "Yerel C motoru derlenmemiş (npm run build:native).";
  if (!status.encryptionAvailable) {
    elements.keyStatus.textContent = "Güvenli anahtar saklama kullanılamıyor.";
    elements.keyStatus.dataset.error = "true";
  }
  return loadAdvancedPreferences().catch(() => {});
}).catch((error) => showToast(`Uygulama başlatılamadı: ${error.message}`));

/* New Features UI Bindings (Privacy Shield, Voice Engine, Full-Duplex, VAD, Escalation, MCP Client, Routines, Doctor) */
let cachedMcpServers = [];
let cachedMcpPresets = [];
let lastDoctorFormatted = "";

async function refreshMcpServersUI() {
  if (!elements.mcpServersList || !api.listMcpServers) return;
  try {
    const data = await api.listMcpServers();
    cachedMcpServers = Array.isArray(data?.servers) ? data.servers : [];
    cachedMcpPresets = Array.isArray(data?.presets) ? data.presets : [];
    if (cachedMcpServers.length === 0) {
      elements.mcpServersList.textContent = "Henüz harici MCP sunucusu eklenmedi.";
      return;
    }
    elements.mcpServersList.innerHTML = "";
    for (const srv of cachedMcpServers) {
      const row = document.createElement("div");
      row.className = "field-row";
      row.style.marginTop = "6px";
      const label = document.createElement("span");
      label.textContent = `${srv.name} (${srv.connected ? `${srv.toolCount} araç · bağlı` : "kapalı"})`;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "text-button compact-btn";
      btn.textContent = srv.connected ? "Kes" : "Bağlan";
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          if (srv.connected) await api.disconnectMcpServer(srv.id);
          else await api.connectMcpServer(srv.id);
          await refreshMcpServersUI();
        } catch (err) {
          showToast(`MCP hatası: ${err.message}`);
        } finally {
          btn.disabled = false;
        }
      });
      row.append(label, btn);
      elements.mcpServersList.append(row);
    }
  } catch {}
}

async function addMcpPreset(presetId) {
  if (!api.saveMcpServers) return;
  const preset = cachedMcpPresets.find((p) => p.id === presetId);
  if (!preset) return;
  if (cachedMcpServers.some((s) => s.id === preset.id)) {
    showToast(`${preset.name} zaten ekli.`);
    return;
  }
  const next = [...cachedMcpServers, { id: preset.id, name: preset.name, command: preset.command, args: preset.args, enabled: true }];
  await api.saveMcpServers(next);
  await refreshMcpServersUI();
  showToast(`${preset.name} eklendi. Bağlan düğmesiyle başlatabilirsin.`);
}

async function refreshRoutinesUI() {
  if (!elements.routinesEditor || !api.getRoutines) return;
  try {
    const data = await api.getRoutines();
    elements.routinesEditor.value = data?.markdown || "";
    if (elements.routinesStatus) {
      elements.routinesStatus.textContent = `${data?.routines?.length ?? 0} aktif rutin yüklü.`;
    }
  } catch {}
}

elements.voiceEngineSelect?.addEventListener("change", () => {
  void api.savePreferences?.({ voiceEngine: elements.voiceEngineSelect.value })
    .then(() => showToast(`Ses motoru: ${elements.voiceEngineSelect.value === "local-stt-byom" ? "Yerel STT + BYOM" : "Gemini Live"}`))
    .catch((e) => showToast(e.message));
});
elements.toggleLiveDuplex?.addEventListener("change", () => {
  state.liveFullDuplex = Boolean(elements.toggleLiveDuplex.checked);
  void api.savePreferences?.({ liveFullDuplex: elements.toggleLiveDuplex.checked })
    .then(() => showToast(elements.toggleLiveDuplex.checked ? "Full-Duplex canlı ses açıldı (yeni oturumda geçerli)." : "Standart canlı sese dönüldü."))
    .catch((e) => showToast(e.message));
});
elements.toggleLocalVadHold?.addEventListener("change", () => {
  void api.savePreferences?.({ localVadHoldEnabled: elements.toggleLocalVadHold.checked }).catch((e) => showToast(e.message));
});
elements.toggleEscalation?.addEventListener("change", () => {
  void api.savePreferences?.({ escalationEnabled: elements.toggleEscalation.checked }).catch((e) => showToast(e.message));
});
elements.togglePreemption?.addEventListener("change", () => {
  void api.savePreferences?.({ preemptionEnabled: elements.togglePreemption.checked }).catch((e) => showToast(e.message));
});
elements.toggleRoiRefine?.addEventListener("change", () => {
  void api.savePreferences?.({ roiRefineEnabled: elements.toggleRoiRefine.checked }).catch((e) => showToast(e.message));
});
elements.toggleDisableReasoning?.addEventListener("change", () => {
  void api.savePreferences?.({ disableReasoningFast: elements.toggleDisableReasoning.checked }).catch((e) => showToast(e.message));
});
elements.toggleStreamingActions?.addEventListener("change", () => {
  void api.savePreferences?.({ streamingActionsEnabled: elements.toggleStreamingActions.checked })
    .then(() => showToast(elements.toggleStreamingActions.checked ? "Akan eylem ayrıştırma açıldı." : "Standart eylem ayrıştırmaya dönüldü."))
    .catch((e) => showToast(e.message));
});
elements.toggleDraftPrivacy?.addEventListener("change", () => {
  void api.savePreferences?.({ draftPrivacySkipScreen: elements.toggleDraftPrivacy.checked }).catch((e) => showToast(e.message));
});
elements.presetSwoopletBtn?.addEventListener("click", async () => {
  try {
    const patch = {
      plannerProvider: "llamacpp",
      plannerBaseUrl: "http://127.0.0.1:8080/v1/chat/completions",
      plannerModel: "Swooplet-Omni-2B",
      voiceEngine: "local-stt-byom"
    };
    await api.savePreferences?.(patch);
    if (elements.plannerProvider) elements.plannerProvider.value = "llamacpp";
    if (elements.plannerBaseUrl) elements.plannerBaseUrl.value = patch.plannerBaseUrl;
    if (elements.plannerModel) elements.plannerModel.value = patch.plannerModel;
    if (elements.voiceEngineSelect) elements.voiceEngineSelect.value = patch.voiceEngine;
    state.savedPlannerProvider = "llamacpp";
    updatePlannerFieldsVisibility();
    updateProviderMarks();
    showToast("Swooplet-Omni-2B (llama.cpp :8080) ön-ayarı uygulandı.");
  } catch (e) {
    showToast(e.message);
  }
});
async function refreshTrajectoryUI() {
  if (!api.getTrajectory || !elements.trajectoryList) return;
  try {
    const res = await api.getTrajectory(25);
    const list = Array.isArray(res?.entries) ? res.entries : [];
    if (list.length === 0) {
      elements.trajectoryList.textContent = "Henüz kayıtlı adım yok.";
    } else {
      elements.trajectoryList.textContent = list.map((e) => {
        const tag = !e.ok ? "HATA" : (!e.verified ? "UYARI" : "OK");
        const modelInfo = e.provider ? ` [${e.provider}${e.model ? `/${e.model}` : ""}]` : "";
        return `[${tag}] ${e.elapsedMs}ms · ${e.tool || e.source}${modelInfo} — ${e.summary}`;
      }).join("\n");
    }
    elements.trajectoryList.hidden = false;
  } catch (e) {
    showToast(e.message);
  }
}
elements.refreshTrajectoryBtn?.addEventListener("click", () => void refreshTrajectoryUI());
elements.clearTrajectoryBtn?.addEventListener("click", async () => {
  try {
    await api.clearTrajectory?.();
    if (elements.trajectoryList) {
      elements.trajectoryList.textContent = "Adım günlüğü temizlendi.";
      elements.trajectoryList.hidden = false;
    }
    showToast("Adım günlüğü temizlendi.");
  } catch (e) {
    showToast(e.message);
  }
});
elements.copyStatusBtn?.addEventListener("click", async () => {
  try {
    await api.copyStatusReport?.();
    showToast("Anahtarsız durum raporu panoya kopyalandı.");
  } catch (e) {
    showToast(e.message);
  }
});
elements.localSttEngine?.addEventListener("change", () => {
  void api.savePreferences?.({
    localSttEngine: elements.localSttEngine?.value || "auto",
    localSttBinary: elements.localSttBinary?.value || "",
    localSttModel: elements.localSttModel?.value || "",
    localSttEndpoint: elements.localSttEndpoint?.value || ""
  }).then(() => showToast(`Yerel STT motoru: ${elements.localSttEngine.value}`)).catch((e) => showToast(e.message));
});
elements.saveLocalStt?.addEventListener("click", () => {
  void api.savePreferences?.({
    localSttEngine: elements.localSttEngine?.value || "auto",
    localSttBinary: elements.localSttBinary?.value || "",
    localSttModel: elements.localSttModel?.value || "",
    localSttEndpoint: elements.localSttEndpoint?.value || ""
  }).then(() => showToast("Yerel STT ayarları kaydedildi.")).catch((e) => showToast(e.message));
});
elements.detectLocalStt?.addEventListener("click", async () => {
  if (!api.detectLocalStt) return;
  try {
    const res = await api.detectLocalStt();
    const list = Array.isArray(res?.backends) ? res.backends : [];
    if (elements.localSttStatus) {
      elements.localSttStatus.textContent = list.length > 0
        ? list.map((b) => `${b.engine} (${b.available && b.ready !== false ? "hazır" : "eksik"}): ${b.detail}`).join(" · ")
        : "Yerel STT motoru bulunamadı.";
    }
  } catch (e) {
    showToast(e.message);
  }
});
elements.savePrivacyShield?.addEventListener("click", () => {
  void api.savePreferences?.({
    privacyShieldEnabled: elements.togglePrivacyShield?.checked !== false,
    privacyBlockedApps: elements.privacyBlockedApps?.value || ""
  }).then(() => showToast("Görsel gizlilik kalkanı güncellendi.")).catch((e) => showToast(e.message));
});
elements.togglePrivacyShield?.addEventListener("change", () => {
  void api.savePreferences?.({ privacyShieldEnabled: elements.togglePrivacyShield.checked }).catch((e) => showToast(e.message));
});
elements.mcpRefresh?.addEventListener("click", () => void refreshMcpServersUI());
elements.mcpAddBlender?.addEventListener("click", () => void addMcpPreset("blender").catch((e) => showToast(e.message)));
elements.mcpAddPlaywright?.addEventListener("click", () => void addMcpPreset("playwright").catch((e) => showToast(e.message)));
elements.routinesSave?.addEventListener("click", async () => {
  if (!api.saveRoutines || !elements.routinesEditor) return;
  try {
    const saved = await api.saveRoutines(elements.routinesEditor.value);
    if (elements.routinesStatus) elements.routinesStatus.textContent = `${saved?.routines?.length ?? 0} aktif rutin kaydedildi.`;
    showToast("Rutinler kaydedildi.");
  } catch (e) {
    showToast(e.message);
  }
});
elements.routinesOpenFile?.addEventListener("click", () => {
  void api.openRoutinesFile?.().catch((e) => showToast(e.message));
});
elements.runDoctorBtn?.addEventListener("click", async () => {
  if (!api.runDoctor || !elements.doctorResult) return;
  elements.runDoctorBtn.disabled = true;
  elements.doctorResult.hidden = false;
  elements.doctorResult.textContent = "Pusula Dive Doctor tanılama çalışıyor…";
  try {
    const report = await api.runDoctor();
    lastDoctorFormatted = report.formatted || "";
    elements.doctorResult.textContent = lastDoctorFormatted;
    if (elements.copyDoctorBtn) elements.copyDoctorBtn.hidden = !lastDoctorFormatted;
  } catch (e) {
    elements.doctorResult.textContent = `Tanı hatası: ${e.message}`;
  } finally {
    elements.runDoctorBtn.disabled = false;
  }
});
elements.copyDoctorBtn?.addEventListener("click", async () => {
  if (!lastDoctorFormatted) return;
  try {
    await navigator.clipboard.writeText(lastDoctorFormatted);
    showToast("Anahtarsız tanı raporu panoya kopyalandı.");
  } catch {
    showToast("Pano erişimi başarısız.");
  }
});

function updateBrowserBridgeUI(info) {
  if (!info || typeof info !== "object") return;
  if (typeof info.token === "string" && info.token) {
    state.browserBridgeToken = info.token;
    if (elements.browserBridgeToken) elements.browserBridgeToken.value = info.token;
  }
  if (elements.browserBridgeStatus) {
    const portLabel = info.port ? ` (port ${info.port})` : "";
    elements.browserBridgeStatus.textContent = info.connected
      ? `Bağlı${portLabel}${info.extensionVersion ? ` · v${info.extensionVersion}` : ""}`
      : `Bağlı değil${portLabel}`;
    elements.browserBridgeStatus.dataset.error = info.connected ? "false" : "true";
  }
  if (elements.browserBridgePath && typeof info.extensionPath === "string" && info.extensionPath) {
    elements.browserBridgePath.textContent = `Eklenti klasörü: ${info.extensionPath}`;
  }
}

elements.copyBrowserToken?.addEventListener("click", async () => {
  const token = elements.browserBridgeToken?.value || state.browserBridgeToken;
  if (!token) return;
  try {
    await navigator.clipboard.writeText(token);
    showToast("Tarayıcı köprü jetonu panoya kopyalandı.");
  } catch {
    showToast("Pano erişimi başarısız.");
  }
});
elements.openExtensionDir?.addEventListener("click", () => {
  void api.openExtensionFolder?.().catch((e) => showToast(e.message));
});
elements.rotateBrowserToken?.addEventListener("click", async () => {
  if (!api.rotateBrowserToken) return;
  try {
    const next = await api.rotateBrowserToken();
    updateBrowserBridgeUI(next);
    showToast("Yeni köprü jetonu üretildi; eklenti ayarlarına yapıştır.");
  } catch (e) {
    showToast(e.message);
  }
});
api.onBrowserBridgeStatus?.((status) => updateBrowserBridgeUI(status));

function updateUpdaterUI(info) {
  if (!info || typeof info !== "object") return;
  if (info.currentVersion && elements.appVersionLabel) {
    elements.appVersionLabel.textContent = `v${info.currentVersion}`;
  }
  if (elements.updateStatus) {
    elements.updateStatus.textContent = info.message || "";
    elements.updateStatus.dataset.error = info.status === "error" ? "true" : "false";
  }
  const hasUpdate = info.status === "available";
  const isBusy = info.status === "checking" || info.status === "downloading";
  if (elements.homeUpdateBtn) {
    elements.homeUpdateBtn.classList.toggle("has-update", hasUpdate);
    elements.homeUpdateBtn.title = hasUpdate
      ? `Yeni güncelleme var: v${info.latestVersion || ""}`
      : `Güncellemeleri denetle${info.currentVersion ? ` (v${info.currentVersion})` : ""}`;
  }
  if (elements.homeUpdateDot) elements.homeUpdateDot.hidden = !hasUpdate;
  if (elements.homeUpdateLabel) {
    elements.homeUpdateLabel.textContent = hasUpdate ? `v${info.latestVersion || "Yeni"}` : "Güncelle";
  }
  if (elements.checkUpdateBtn) elements.checkUpdateBtn.disabled = isBusy;
  if (elements.installUpdateBtn) {
    elements.installUpdateBtn.hidden = !hasUpdate && info.status !== "downloading";
    elements.installUpdateBtn.disabled = isBusy;
    elements.installUpdateBtn.textContent = info.status === "downloading"
      ? `İndiriliyor…${info.percent ? ` %${info.percent}` : ""}`
      : (info.latestVersion ? `v${info.latestVersion}'e güncelle` : "Güncelle");
  }
  if (elements.openReleaseBtn) {
    elements.openReleaseBtn.hidden = !info.releaseUrl;
  }
}

elements.homeUpdateBtn?.addEventListener("click", async () => {
  cancelNotchTimers();
  if (state.windowMode !== "expanded") {
    try { await changeWindowMode("expanded"); } catch (error) {
      showToast(`Ayarlar açılamadı: ${error.message}`);
      return;
    }
  }
  elements.settingsPanel.hidden = false;
  activateSettingsTab("privacy");
  void loadAdvancedPreferences().catch(() => {});
  requestAnimationFrame?.(() => {
    const card = elements.updateSettingsCard;
    if (!card) return;
    card.scrollIntoView?.({ behavior: "smooth", block: "center" });
    card.classList.remove("is-highlighted");
    void card.offsetWidth;
    card.classList.add("is-highlighted");
  });
});

/* Engellenen Uygulamalar Çipleri ve Seçici Modalı */
const SUGGESTED_PRIVATE_APPS = [
  "1password", "bitwarden", "keepass", "keepassxc", "authy", "dashlane", "lastpass", "enpass"
];
let blockedAppsModalSelection = new Set();
let cachedSystemApps = { running: [], installed: [] };

function parseBlockedAppsList(raw) {
  return [...new Set(
    String(raw || "")
      .split(/[,;\n]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  )];
}

function renderBlockedAppsChips() {
  if (!elements.blockedAppsChips) return;
  const list = parseBlockedAppsList(elements.privacyBlockedApps?.value || "");
  elements.blockedAppsChips.innerHTML = "";
  if (list.length === 0) {
    const hint = document.createElement("span");
    hint.className = "field-help";
    hint.textContent = "Engellenen uygulama yok. Aşağıdan bilgisayardaki uygulamalardan seçebilirsin.";
    elements.blockedAppsChips.append(hint);
    return;
  }
  for (const name of list) {
    const chip = document.createElement("span");
    chip.className = "app-chip";
    const text = document.createElement("span");
    text.textContent = name;
    const rm = document.createElement("button");
    rm.type = "button";
    rm.setAttribute("aria-label", `${name} uygulamasını kaldır`);
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      const next = list.filter((item) => item !== name).join(",");
      if (elements.privacyBlockedApps) elements.privacyBlockedApps.value = next;
      renderBlockedAppsChips();
      void api.savePreferences?.({
        privacyShieldEnabled: elements.togglePrivacyShield?.checked !== false,
        privacyBlockedApps: next
      }).then(() => showToast(`${name} engellenen listeden çıkarıldı.`)).catch((e) => showToast(e.message));
    });
    chip.append(text, rm);
    elements.blockedAppsChips.append(chip);
  }
}

function updateBlockedSelectedCount() {
  if (elements.blockedAppsSelectedCount) {
    elements.blockedAppsSelectedCount.textContent = `${blockedAppsModalSelection.size} seçili`;
  }
}

function renderBlockedAppsPickerList() {
  if (!elements.blockedAppsPickerList) return;
  const query = String(elements.blockedAppsSearch?.value || "").trim().toLowerCase();
  const matches = (s) => !query || String(s || "").toLowerCase().includes(query);
  const container = elements.blockedAppsPickerList;
  container.innerHTML = "";

  const appendGroup = (title, items) => {
    const visible = items.filter((item) => matches(item.value) || matches(item.name) || matches(item.sub));
    if (visible.length === 0) return;
    const heading = document.createElement("div");
    heading.className = "picker-group-title";
    heading.textContent = title;
    container.append(heading);
    for (const item of visible) {
      const row = document.createElement("label");
      row.className = "picker-row";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = blockedAppsModalSelection.has(item.value);
      cb.addEventListener("change", () => {
        if (cb.checked) blockedAppsModalSelection.add(item.value);
        else blockedAppsModalSelection.delete(item.value);
        updateBlockedSelectedCount();
      });
      const meta = document.createElement("span");
      meta.className = "picker-row-meta";
      const nm = document.createElement("span");
      nm.className = "picker-row-name";
      nm.textContent = item.name;
      const sub = document.createElement("span");
      sub.className = "picker-row-sub";
      sub.textContent = item.sub || item.value;
      meta.append(nm, sub);
      row.append(cb, meta);
      container.append(row);
    }
  };

  appendGroup("Seçili / Önerilen parola uygulamaları", [...new Set([...blockedAppsModalSelection, ...SUGGESTED_PRIVATE_APPS])].map((val) => ({
    value: val,
    name: val,
    sub: SUGGESTED_PRIVATE_APPS.includes(val) ? "Önerilen özel uygulama" : "Özel eklenen"
  })));
  appendGroup("Açık pencereler (işlem adı)", (cachedSystemApps.running || []).map((w) => ({
    value: w.processName.toLowerCase(),
    name: w.processName,
    sub: w.title || "Açık pencere"
  })));
  appendGroup("Bilgisayarda yüklü uygulamalar", (cachedSystemApps.installed || []).map((a) => ({
    value: a.name.toLowerCase(),
    name: a.name,
    sub: a.appId || "Başlat menüsü uygulaması"
  })));

  if (!container.hasChildNodes()) {
    const empty = document.createElement("p");
    empty.className = "field-help";
    empty.textContent = "Aramayla eşleşen uygulama bulunamadı.";
    container.append(empty);
  }
  updateBlockedSelectedCount();
}

async function loadSystemAppsForPicker() {
  if (!elements.blockedAppsPickerList || !api.listInstalledApps) return;
  elements.blockedAppsPickerList.innerHTML = `<p class="field-help">Bilgisayardaki uygulamalar taranıyor…</p>`;
  try {
    const data = await api.listInstalledApps();
    cachedSystemApps = {
      running: Array.isArray(data?.running) ? data.running : [],
      installed: Array.isArray(data?.installed) ? data.installed : []
    };
  } catch (error) {
    showToast(`Uygulamalar listelenemedi: ${error.message}`);
  }
  renderBlockedAppsPickerList();
}

elements.openBlockedAppsModalBtn?.addEventListener("click", () => {
  if (!elements.blockedAppsModal) return;
  blockedAppsModalSelection = new Set(parseBlockedAppsList(elements.privacyBlockedApps?.value || ""));
  if (elements.blockedAppsSearch) elements.blockedAppsSearch.value = "";
  elements.blockedAppsModal.hidden = false;
  void loadSystemAppsForPicker();
});
elements.blockedAppsModalClose?.addEventListener("click", () => { if (elements.blockedAppsModal) elements.blockedAppsModal.hidden = true; });
elements.blockedAppsCancel?.addEventListener("click", () => { if (elements.blockedAppsModal) elements.blockedAppsModal.hidden = true; });
elements.blockedAppsModal?.addEventListener("click", (e) => { if (e.target === elements.blockedAppsModal) elements.blockedAppsModal.hidden = true; });
elements.blockedAppsSearch?.addEventListener("input", renderBlockedAppsPickerList);
elements.blockedAppsRefresh?.addEventListener("click", () => void loadSystemAppsForPicker());
elements.blockedAppsManualAdd?.addEventListener("click", () => {
  const val = String(elements.blockedAppsManualInput?.value || "").trim().toLowerCase();
  if (!val) return;
  blockedAppsModalSelection.add(val);
  if (elements.blockedAppsManualInput) elements.blockedAppsManualInput.value = "";
  renderBlockedAppsPickerList();
});
elements.blockedAppsApply?.addEventListener("click", async () => {
  const next = [...blockedAppsModalSelection].join(",");
  if (elements.privacyBlockedApps) elements.privacyBlockedApps.value = next;
  renderBlockedAppsChips();
  if (elements.blockedAppsModal) elements.blockedAppsModal.hidden = true;
  try {
    await api.savePreferences?.({
      privacyShieldEnabled: elements.togglePrivacyShield?.checked !== false,
      privacyBlockedApps: next
    });
    showToast(`${blockedAppsModalSelection.size} uygulama gizlilik kalkanına kaydedildi.`);
  } catch (e) {
    showToast(e.message);
  }
});
elements.privacyBlockedApps?.addEventListener("input", renderBlockedAppsChips);

/* Harici MCP Yöneticisi Modalı */
let activeMcpCategory = "all";
const MCP_CATEGORY_LABELS = Object.freeze({
  ofis: "Ofis",
  adobe: "Adobe",
  artcraft: "ArtCraft",
  "3d": "3D",
  tarayici: "Tarayıcı",
  custom: "Özel"
});

function renderMcpModalContent() {
  if (!elements.mcpPresetsPanel || !elements.mcpCustomForm) return;
  const isCustom = activeMcpCategory === "custom";
  elements.mcpPresetsPanel.hidden = isCustom;
  elements.mcpCustomForm.hidden = !isCustom;
  if (isCustom) return;

  if (elements.mcpModalServers) {
    elements.mcpModalServers.innerHTML = "";
    const list = cachedMcpServers.filter((s) => activeMcpCategory === "all" || (s.category || "custom") === activeMcpCategory);
    if (list.length === 0) {
      const p = document.createElement("p");
      p.className = "field-help";
      p.textContent = "Bu kategoride kayıtlı sunucu yok.";
      elements.mcpModalServers.append(p);
    } else {
      for (const srv of list) {
        const card = document.createElement("div");
        card.className = "entity-card";
        const head = document.createElement("div");
        head.className = "entity-card-head";
        const titleWrap = document.createElement("div");
        const title = document.createElement("span");
        title.className = "entity-card-title";
        title.textContent = srv.name;
        const badge = document.createElement("span");
        badge.className = "entity-card-cat";
        badge.textContent = MCP_CATEGORY_LABELS[srv.category] || "MCP";
        titleWrap.append(title, badge);
        const st = document.createElement("span");
        st.className = "inline-status";
        st.dataset.error = srv.connected ? "false" : "true";
        st.textContent = srv.connected ? `${srv.toolCount || 0} araç · bağlı` : "kapalı";
        head.append(titleWrap, st);

        const cmd = document.createElement("code");
        cmd.className = "entity-card-cmd";
        cmd.textContent = [srv.command, ...(srv.args || [])].join(" ");

        const actions = document.createElement("div");
        actions.className = "entity-card-actions";
        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "settings-action-btn compact-btn";
        toggleBtn.textContent = srv.connected ? "Bağlantıyı kes" : "Bağlan";
        toggleBtn.addEventListener("click", async () => {
          toggleBtn.disabled = true;
          try {
            if (srv.connected) await api.disconnectMcpServer(srv.id);
            else await api.connectMcpServer(srv.id);
            await refreshMcpServersUI();
            renderMcpModalContent();
          } catch (err) {
            if (elements.mcpModalStatus) {
              elements.mcpModalStatus.textContent = `Hata: ${err.message}`;
              elements.mcpModalStatus.dataset.error = "true";
            }
          } finally {
            toggleBtn.disabled = false;
          }
        });

        const toolsBox = document.createElement("div");
        toolsBox.className = "mcp-tools-box";
        toolsBox.hidden = true;

        const toolsBtn = document.createElement("button");
        toolsBtn.type = "button";
        toolsBtn.className = "text-button compact-btn";
        toolsBtn.textContent = "Araçlar";
        toolsBtn.disabled = !srv.connected;
        toolsBtn.addEventListener("click", async () => {
          if (!toolsBox.hidden) { toolsBox.hidden = true; return; }
          try {
            const res = await api.listMcpTools(srv.id);
            const tools = Array.isArray(res?.tools) ? res.tools : [];
            toolsBox.textContent = tools.length > 0
              ? tools.map((t) => `${t.name}${t.description ? ` — ${t.description.slice(0, 70)}` : ""}`).join("\n")
              : "Bu sunucuda araç listelenemedi.";
            toolsBox.hidden = false;
          } catch (err) {
            showToast(`Araçlar alınamadı: ${err.message}`);
          }
        });

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "text-button compact-btn";
        editBtn.textContent = "Düzenle";
        editBtn.addEventListener("click", () => {
          if (elements.mcpFormId) elements.mcpFormId.value = srv.id || "";
          if (elements.mcpFormName) elements.mcpFormName.value = srv.name || "";
          if (elements.mcpFormCategory) elements.mcpFormCategory.value = srv.category || "custom";
          if (elements.mcpFormCommand) elements.mcpFormCommand.value = srv.command || "";
          if (elements.mcpFormArgs) elements.mcpFormArgs.value = Array.isArray(srv.args) ? srv.args.join(" ") : "";
          if (elements.mcpFormDesc) elements.mcpFormDesc.value = srv.description || "";
          if (elements.mcpFormEnv) {
            elements.mcpFormEnv.value = srv.env
              ? Object.entries(srv.env).map(([k, v]) => `${k}=${v}`).join("\n")
              : "";
          }
          activeMcpCategory = "custom";
          elements.mcpCategoryTabs?.querySelectorAll?.("[data-mcp-cat]")?.forEach((b) => b.classList.toggle("is-active", b.dataset.mcpCat === "custom"));
          renderMcpModalContent();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "text-button danger-text compact-btn";
        delBtn.textContent = "Sil";
        delBtn.addEventListener("click", async () => {
          try {
            if (srv.connected) await api.disconnectMcpServer(srv.id).catch(() => {});
            const next = cachedMcpServers.filter((s) => s.id !== srv.id);
            await api.saveMcpServers(next);
            await refreshMcpServersUI();
            renderMcpModalContent();
            showToast(`${srv.name} kaldırıldı.`);
          } catch (err) {
            showToast(err.message);
          }
        });

        actions.append(toggleBtn, toolsBtn, editBtn, delBtn);
        card.append(head, cmd, actions, toolsBox);
        elements.mcpModalServers.append(card);
      }
    }
  }

  if (elements.mcpModalPresets) {
    elements.mcpModalPresets.innerHTML = "";
    const presets = cachedMcpPresets.filter((p) => activeMcpCategory === "all" || (p.category || "custom") === activeMcpCategory);
    for (const p of presets) {
      const added = cachedMcpServers.some((s) => s.id === p.id);
      const card = document.createElement("div");
      card.className = "entity-card";
      const head = document.createElement("div");
      head.className = "entity-card-head";
      const titleWrap = document.createElement("div");
      const title = document.createElement("span");
      title.className = "entity-card-title";
      title.textContent = p.name;
      const badge = document.createElement("span");
      badge.className = "entity-card-cat";
      badge.textContent = MCP_CATEGORY_LABELS[p.category] || "MCP";
      titleWrap.append(title, badge);
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = added ? "text-button compact-btn" : "settings-action-btn compact-btn";
      addBtn.textContent = added ? "Eklendi" : "+ Ekle";
      addBtn.disabled = added;
      addBtn.addEventListener("click", async () => {
        try {
          await addMcpPreset(p.id);
          renderMcpModalContent();
        } catch (err) {
          showToast(err.message);
        }
      });
      head.append(titleWrap, addBtn);
      const desc = document.createElement("p");
      desc.className = "entity-card-desc";
      desc.textContent = [p.description, p.setupNote].filter(Boolean).join(" ");
      const cmd = document.createElement("code");
      cmd.className = "entity-card-cmd";
      cmd.textContent = [p.command, ...(p.args || [])].join(" ");
      card.append(head, desc, cmd);
      elements.mcpModalPresets.append(card);
    }
  }
}

elements.openMcpModalBtn?.addEventListener("click", async () => {
  if (!elements.mcpModal) return;
  if (elements.mcpModalStatus) elements.mcpModalStatus.textContent = "";
  elements.mcpModal.hidden = false;
  await refreshMcpServersUI();
  renderMcpModalContent();
});
elements.mcpModalClose?.addEventListener("click", () => { if (elements.mcpModal) elements.mcpModal.hidden = true; });
elements.mcpModalDone?.addEventListener("click", () => { if (elements.mcpModal) elements.mcpModal.hidden = true; });
elements.mcpModal?.addEventListener("click", (e) => { if (e.target === elements.mcpModal) elements.mcpModal.hidden = true; });
elements.mcpCategoryTabs?.querySelectorAll?.("[data-mcp-cat]")?.forEach((btn) => {
  btn.addEventListener("click", () => {
    activeMcpCategory = btn.dataset.mcpCat || "all";
    elements.mcpCategoryTabs.querySelectorAll?.("[data-mcp-cat]")?.forEach((b) => b.classList.toggle("is-active", b === btn));
    renderMcpModalContent();
  });
});
elements.mcpFormReset?.addEventListener("click", () => {
  elements.mcpCustomForm?.reset?.();
  if (elements.mcpFormStatus) elements.mcpFormStatus.textContent = "";
});
elements.mcpCustomForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = String(elements.mcpFormId?.value || "").trim();
  const name = String(elements.mcpFormName?.value || "").trim();
  const category = String(elements.mcpFormCategory?.value || "custom").trim();
  const command = String(elements.mcpFormCommand?.value || "").trim();
  const args = String(elements.mcpFormArgs?.value || "").trim().split(/\s+/).filter(Boolean);
  const description = String(elements.mcpFormDesc?.value || "").trim();
  const env = {};
  for (const line of String(elements.mcpFormEnv?.value || "").split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq > 0) {
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      if (k) env[k] = v;
    }
  }
  const entry = { id, name, category, command, args, description, env, enabled: true };
  const others = cachedMcpServers.filter((s) => s.id !== id);
  try {
    await api.saveMcpServers([...others, entry]);
    await refreshMcpServersUI();
    if (elements.mcpFormStatus) {
      elements.mcpFormStatus.textContent = `"${name}" kaydedildi.`;
      elements.mcpFormStatus.dataset.error = "false";
    }
    activeMcpCategory = "all";
    elements.mcpCategoryTabs?.querySelectorAll?.("[data-mcp-cat]")?.forEach((b) => b.classList.toggle("is-active", b.dataset.mcpCat === "all"));
    renderMcpModalContent();
  } catch (err) {
    if (elements.mcpFormStatus) {
      elements.mcpFormStatus.textContent = err.message;
      elements.mcpFormStatus.dataset.error = "true";
    }
  }
});

/* Sesli Rutinler Yöneticisi Modalı */
const ROUTINE_TEMPLATES = Object.freeze({
  office: [
    "",
    "## Ofis Çalışma Modu",
    "tetikleyiciler: ofis modunu aç, belge çalışma düzeni",
    "- open_application: Word",
    "- open_application: Excel",
    "- system_control: volume_set 25"
  ].join("\n"),
  adobe: [
    "",
    "## Adobe Tasarım Modu",
    "tetikleyiciler: tasarım modunu aç, adobe düzenini aç",
    "- open_application: Adobe Photoshop",
    "- system_control: volume_set 30",
    "- wait: 400"
  ].join("\n"),
  artcraft: [
    "",
    "## ArtCraft Çizim Modu",
    "tetikleyiciler: artcraft modunu aç, vektör çalışma düzeni",
    "- open_application: VectorCraft",
    "- system_control: brightness_set 85",
    "- wait: 400"
  ].join("\n")
});

async function refreshRoutinesModal() {
  if (!api.getRoutines) return;
  try {
    const data = await api.getRoutines();
    const md = data?.markdown || "";
    if (elements.routinesEditor) elements.routinesEditor.value = md;
    if (elements.routinesModalEditor) elements.routinesModalEditor.value = md;
    const list = Array.isArray(data?.routines) ? data.routines : [];
    if (elements.routinesStatus) elements.routinesStatus.textContent = `${list.length} aktif rutin yüklü.`;
    if (elements.routinesModalStatus) elements.routinesModalStatus.textContent = `${list.length} aktif rutin.`;
    if (elements.routinesCardsList) {
      elements.routinesCardsList.innerHTML = "";
      if (list.length === 0) {
        const p = document.createElement("p");
        p.className = "field-help";
        p.textContent = "Henüz tanımlı rutin yok. Aşağıdan şablon ekleyip kaydedebilirsin.";
        elements.routinesCardsList.append(p);
      } else {
        for (const r of list) {
          const card = document.createElement("div");
          card.className = "entity-card";
          const head = document.createElement("div");
          head.className = "entity-card-head";
          const title = document.createElement("span");
          title.className = "entity-card-title";
          title.textContent = r.name;
          const runBtn = document.createElement("button");
          runBtn.type = "button";
          runBtn.className = "settings-action-btn compact-btn";
          runBtn.textContent = "Çalıştır";
          runBtn.addEventListener("click", async () => {
            runBtn.disabled = true;
            try {
              const res = await api.runRoutine(r.name);
              showToast(res?.reply || `"${r.name}" çalıştırıldı.`);
            } catch (err) {
              showToast(`Rutin hatası: ${err.message}`);
            } finally {
              runBtn.disabled = false;
            }
          });
          head.append(title, runBtn);
          const desc = document.createElement("p");
          desc.className = "entity-card-desc";
          desc.textContent = `Tetikleyiciler: ${(r.triggers || []).join(", ")} · ${(r.steps || []).length} adım`;
          card.append(head, desc);
          elements.routinesCardsList.append(card);
        }
      }
    }
  } catch {}
}

elements.openRoutinesModalBtn?.addEventListener("click", async () => {
  if (!elements.routinesModal) return;
  elements.routinesModal.hidden = false;
  await refreshRoutinesModal();
});
elements.routinesModalClose?.addEventListener("click", () => { if (elements.routinesModal) elements.routinesModal.hidden = true; });
elements.routinesModal?.addEventListener("click", (e) => { if (e.target === elements.routinesModal) elements.routinesModal.hidden = true; });
elements.routinesModalOpenFile?.addEventListener("click", () => void api.openRoutinesFile?.().catch((e) => showToast(e.message)));
elements.routinesModalSave?.addEventListener("click", async () => {
  if (!api.saveRoutines || !elements.routinesModalEditor) return;
  try {
    await api.saveRoutines(elements.routinesModalEditor.value);
    await refreshRoutinesModal();
    showToast("Rutinler kaydedildi.");
  } catch (e) {
    showToast(e.message);
  }
});
document.querySelectorAll?.("[data-routine-template]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tpl = ROUTINE_TEMPLATES[btn.dataset.routineTemplate];
    if (!tpl || !elements.routinesModalEditor) return;
    elements.routinesModalEditor.value = `${elements.routinesModalEditor.value.trimEnd()}\n${tpl}\n`;
    showToast("Şablon düzenleyiciye eklendi; kaydet düğmesiyle etkinleştir.");
  });
});

/* Windows Kısayolları Rehberi Modalı */
const WINDOWS_SHORTCUT_GROUPS = [
  {
    title: "Sistem ve Güvenlik",
    items: [
      { key: "Win + L", say: "“windows + l yap” / “bilgisayarı kilitle” (onay ister)", cmd: "bilgisayarı kilitle" },
      { key: "Win + I", say: "“win+i” / “ayarları aç”", cmd: "win+i" },
      { key: "Win + E", say: "“dosya gezginini aç” / “win+e”", cmd: "win+e" },
      { key: "Win + A", say: "“hızlı ayarları aç”", cmd: "win+a" },
      { key: "Win + N", say: "“bildirimleri aç”", cmd: "win+n" },
      { key: "Win + P", say: "“ekranı yansıt”", cmd: "win+p" }
    ]
  },
  {
    title: "Ekran Görüntüsü, Kayıt, Ses ve Parlaklık",
    items: [
      { key: "Win + Shift + S", say: "“ekran görüntüsü al” / “ss al”", cmd: "ekran görüntüsü al" },
      { key: "Win + PrtSc", say: "“tam ekran görüntüsü al”", cmd: "tam ekran görüntüsü al" },
      { key: "Win + Alt + R", say: "“ekran kaydını başlat” / “durdur”", cmd: "ekran kaydını başlat" },
      { key: "Ses", say: "“sesi artır”, “sesi 40 yap”, “sessize al”", cmd: "ses seviyesi kaç" },
      { key: "Parlaklık", say: "“parlaklığı artır”, “parlaklığı azalt”, “parlaklığı 70 yap”", cmd: "parlaklık kaç" }
    ]
  },
  {
    title: "Pano, Düzenleme ve Metin",
    items: [
      { key: "Ctrl + C", say: "“kopyala” / “panoya … kopyala”", cmd: "kopyala" },
      { key: "Ctrl + V", say: "“yapıştır” / “… kopyala ve yapıştır”", cmd: "yapıştır" },
      { key: "Ctrl + Shift + V", say: "“biçimsiz yapıştır”", cmd: "biçimsiz yapıştır" },
      { key: "Ctrl + X / Z / Y", say: "“kes”, “geri al”, “yinele”", cmd: "geri al" },
      { key: "Win + V", say: "“pano geçmişini aç”", cmd: "win+v" },
      { key: "Win + .", say: "“emoji panelini aç”", cmd: "emoji panelini aç" },
      { key: "Win + H", say: "“sesle yazmayı aç”", cmd: "win+h" }
    ]
  },
  {
    title: "Pencere ve Sanal Masaüstleri",
    items: [
      { key: "Win + D / M", say: "“masaüstünü göster” / “tüm pencereleri küçült”", cmd: "win+d" },
      { key: "Win + Sol / Sağ", say: "“pencereyi sola yasla” / “sağa yasla”", cmd: "pencereyi sola yasla" },
      { key: "Win + Tab", say: "“görev görünümünü aç”", cmd: "win+tab" },
      { key: "Win + Ctrl + D", say: "“yeni sanal masaüstü”", cmd: "yeni sanal masaüstü" },
      { key: "Win + Ctrl + Sol/Sağ", say: "“önceki / sonraki masaüstü”", cmd: "sonraki masaüstü" }
    ]
  }
];

function renderShortcutsModal() {
  if (!elements.shortcutsList) return;
  elements.shortcutsList.innerHTML = "";
  for (const grp of WINDOWS_SHORTCUT_GROUPS) {
    const h = document.createElement("div");
    h.className = "picker-group-title";
    h.textContent = grp.title;
    const grid = document.createElement("div");
    grid.className = "shortcut-grid";
    for (const item of grp.items) {
      const row = document.createElement("div");
      row.className = "shortcut-row";
      const left = document.createElement("div");
      left.className = "shortcut-row-left";
      const k = document.createElement("kbd");
      k.textContent = item.key;
      const say = document.createElement("span");
      say.className = "shortcut-row-say";
      say.textContent = item.say;
      left.append(k, say);
      const tryBtn = document.createElement("button");
      tryBtn.type = "button";
      tryBtn.className = "text-button compact-btn";
      tryBtn.textContent = "Dene";
      tryBtn.addEventListener("click", () => {
        if (elements.shortcutsModal) elements.shortcutsModal.hidden = true;
        void submitCommand(item.cmd);
      });
      row.append(left, tryBtn);
      grid.append(row);
    }
    elements.shortcutsList.append(h, grid);
  }
}

elements.openShortcutsModalBtn?.addEventListener("click", () => {
  if (!elements.shortcutsModal) return;
  renderShortcutsModal();
  elements.shortcutsModal.hidden = false;
});
elements.shortcutsModalClose?.addEventListener("click", () => { if (elements.shortcutsModal) elements.shortcutsModal.hidden = true; });
elements.shortcutsModalDone?.addEventListener("click", () => { if (elements.shortcutsModal) elements.shortcutsModal.hidden = true; });
elements.shortcutsModal?.addEventListener("click", (e) => { if (e.target === elements.shortcutsModal) elements.shortcutsModal.hidden = true; });

elements.checkUpdateBtn?.addEventListener("click", async () => {
  if (!api.checkForUpdates) return;
  try {
    const res = await api.checkForUpdates();
    updateUpdaterUI(res);
  } catch (e) {
    showToast(e.message);
  }
});
elements.installUpdateBtn?.addEventListener("click", async () => {
  if (!api.installUpdate) return;
  try {
    const res = await api.installUpdate();
    updateUpdaterUI(res);
  } catch (e) {
    showToast(e.message);
  }
});
elements.openReleaseBtn?.addEventListener("click", () => {
  void api.openUpdateRelease?.().catch((e) => showToast(e.message));
});
api.onUpdaterStatus?.((status) => updateUpdaterUI(status));
void api.getUpdateStatus?.().then((status) => updateUpdaterUI(status)).catch(() => {});

void refreshMcpServersUI();
void refreshRoutinesUI();
