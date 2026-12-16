const api = window.mursid;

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
  "provider-modal", "provider-modal-icon", "provider-modal-title", "provider-modal-close", "modal-gemini", "modal-planner", "use-gemini-planner",
  "settings-toggle", "settings-close", "settings-panel", "api-key", "reveal-key",
  "save-key", "remove-key", "key-status", "live-voice", "microphone-select", "refresh-devices",
  "native-engine-status", "run-native-bench", "native-bench-result",
  "memory-summary", "discover-local-llms", "local-llm-discovery",
  "planner-provider", "planner-fields", "planner-model", "planner-base-url", "planner-key-wrap", "planner-key", "remove-planner-key",
  "save-preferences", "clear-memory", "preferences-status", "toast", "latency-hud"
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

// Notch tek yüzeydir: onay veya seçim açıkken bildirim bastırılır, aksi halde tek bildirim gösterilir.
function showNotchNotice(message) {
  const clean = String(message || "").trim();
  if (!clean || state.pendingApprovalId || state.pendingChoiceId) return;
  if (state.windowMode === "peek") {
    recordHoverStatus(clean);
    return;
  }
  elements.notchNoticeText.textContent = clean.length > 110 ? `${clean.slice(0, 107).trimEnd()}…` : clean;
  elements.notchNotice.hidden = false;
  clearTimeout(state.noticeTimer);
  state.noticeTimer = setTimeout(hideNotchNotice, 4200);
  if (state.windowMode === "compact") {
    void changeWindowMode("notice").catch(() => {});
  }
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
    : "Mürşid hazır";
  elements.stageCaption.textContent = message || (
    connected
      ? "Sesli komut verebilir veya aşağıdan yazarak devam edebilirsin."
      : "Konuş ya da komut yaz."
  );
  if (connected) setCurrentActivity("Dinliyor · Komut bekleniyor", "Gemini Live");
  else if (next === "idle") setCurrentActivity("Hazır", "Hazır");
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

function updateExecutionModeUI(mode) {
  state.executionMode = mode || "auto";
  updateComputerControlUI();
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
  const modeLabel = "Otomatik";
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

function appendTranscript(role, text, { stream = false, finished = false } = {}) {
  if (typeof text !== "string" || !text.trim()) return;
  const fragment = text.trim();
  if (stream && state.transcriptStream?.role === role) {
    const content = state.transcriptStream.content;
    const previous = content.textContent;
    content.textContent = fragment.startsWith(previous)
      ? fragment
      : previous + (/^[.,!?;:…]/u.test(fragment) ? "" : " ") + fragment;
    if (role === "assistant") recordHoverStatus(content.textContent);
    if (finished) state.transcriptStream = undefined;
    elements.transcriptList.scrollTop = elements.transcriptList.scrollHeight;
    return;
  }
  if (role === "assistant") recordHoverStatus(fragment);
  elements.emptyTranscript.hidden = true;
  const entry = document.createElement("div");
  entry.className = "transcript-entry";
  const label = document.createElement("span");
  label.className = `transcript-role${role === "assistant" ? " assistant" : ""}`;
  label.textContent = role === "assistant" ? "Mürşid" : "Sen";
  const content = document.createElement("span");
  content.className = "transcript-content";
  content.textContent = fragment;
  entry.append(label, content);
  elements.transcriptList.append(entry);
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
    if (data.type === "pcm") {
      if (state.connection === "connected" || state.connection === "renewing") {
        api.sendAudio(encodePcm(data.samples));
      }
    } else if (data.type === "level" && voiceMeterBars.length > 0) {
      if (data.value > 0.02) state.micHeard = true;
      for (let index = 0; index < voiceMeterBars.length; index++) {
        const threshold = (index + 1) / voiceMeterBars.length;
        voiceMeterBars[index].style.height = data.value >= threshold ? `${5 + Math.round(data.value * 11)}px` : "4px";
        voiceMeterBars[index].style.opacity = data.value >= threshold ? "1" : ".35";
      }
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

  setConnection("connecting", "Mikrofon ve Gemini Live hazırlanıyor…");
  try {
    await Promise.all([prepareMicrophone(), api.startSession()]);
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
  if (!state.voiceOutputEnabled || !state.audioContext || state.connection !== "connected") return;
  if (state.playbackWorklet) {
    const pcm = decodePcm16Base64(base64);
    if (pcm.length === 0) return;
    state.playbackWorklet.port.postMessage({ type: "pcm", buffer: pcm.buffer }, [pcm.buffer]);
    return;
  }
  const binary = atob(base64);
  const frameCount = Math.floor(binary.length / 2);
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
    if (state.connection === "connected") {
      setCurrentActivity("Gemini Live'a gönderildi…", "Gemini Live");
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
  gemini: { name: "Google Gemini", live: true },
  openai: { name: "OpenAI" },
  anthropic: { name: "Claude" },
  deepseek: { name: "DeepSeek" },
  openrouter: { name: "OpenRouter" },
  ollama: { name: "Ollama", local: true },
  lmstudio: { name: "LM Studio", local: true },
  llamacpp: { name: "llama.cpp", local: true },
  custom: { name: "Özel API", local: true }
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
    elements.plannerBaseUrl.hidden = !(provider === "custom" || isLocal);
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
  elements.providerModalIcon.src = `assets/providers/${provider}.svg`;
  elements.modalGemini.hidden = !meta.live;
  elements.modalPlanner.hidden = Boolean(meta.live);
  if (!meta.live) {
    elements.plannerProvider.value = provider;
    if (provider !== state.savedPlannerProvider) {
      elements.plannerModel.value = "";
      if (elements.plannerBaseUrl) elements.plannerBaseUrl.value = state.providerPresets?.[provider]?.baseUrl && meta.local && provider !== "custom"
        ? state.providerPresets[provider].baseUrl
        : "";
    }
    elements.localLlmDiscovery.textContent = "";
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
  if (event.key === "Escape" && elements.providerModal && !elements.providerModal.hidden) closeProviderModal();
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
api.onAssistantTranscript(({ text, finished }) => {
  if (text) {
    appendTranscript("assistant", text, { stream: true, finished });
    state.lastAssistantText = state.transcriptStream?.role === "assistant"
      ? state.transcriptStream.content.textContent
      : elements.assistantResponseText.textContent;
    recordHoverStatus(state.lastAssistantText);
  }
  if (finished) state.transcriptStream = undefined;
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
api.onActivityLog?.((entry) => {
  if (entry?.summary) {
    const prefix = entry.kind === "cursor_free" ? "Arka Plan"
      : entry.kind === "guide" ? "Kılavuz"
      : entry.kind === "blocked" ? "Engel"
      : entry.kind === "denied" ? "İptal"
      : entry.kind === "error" ? "Uyarı"
      : "Eylem";
    setCurrentActivity(`${prefix}: ${entry.summary}`, prefix);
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
