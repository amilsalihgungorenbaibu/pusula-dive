const { createLiveConfig } = require("../core/session-config.cjs");
const { createLiveScreenFeed } = require("../core/live-screen-feed.cjs");
const { DEFAULT_DUPLEX_LIVE_MODEL, DEFAULT_LIVE_MODEL } = require("../core/context-memory.cjs");
const { clearLocalConversationHistory } = require("../core/local-agent.cjs");
const { isVoiceFastPathIntent, parseLocalIntent } = require("../core/local-intent.cjs");
const {
  hasLeakedToolSyntax,
  isNearDuplicateAssistantText,
  isVoiceStopCommand,
  sanitizeAssistantTranscript
} = require("../core/voice-intent.cjs");
const { isFatalCloseEvent } = require("../core/live-reconnect.cjs");
const { verificationClaimGate } = require("../core/claim-gate.cjs");
const { sendComputerControlContextUpdate, sendLiveContextSnapshot } = require("../core/live-context.cjs");
const { foldTrQuery } = require("../core/tr-text.cjs");
const { frameToBase64 } = require("./window-tray.cjs");

const ALLOWED_LIVE_VOICES = Object.freeze(["Kore", "Puck", "Aoede", "Charon", "Fenrir"]);
const MAX_AUDIO_BYTES = 16_000;
const MAX_AUDIO_QUEUE = 40;
const SCREEN_FEED_INTERVAL_MS = 1000;
const SCREEN_FEED_ACTIVE_INTERVAL_MS = 400;
const SCREEN_FEED_MAX_WIDTH = 1280;
const SCREEN_FEED_QUALITY = 72;
const TRANSCRIPT_NUDGE_MIN_INTERVAL_MS = 700;
const SCREEN_FEED_NOTICE_INTERVAL_MS = 10_000;
const LIVE_CONTEXT_THROTTLE_MS = 3_000;
const LIVE_CONTEXT_POST_TURN_COOLDOWN_MS = 4_000;
const VOICE_RESUME_RE = /\b(?:ba[şs]la|devam|yaz|a[çc]|t[ıi]kla|gir|kapat|yenile|k[ıi]s|sil|ta[şs][ıi]|git|geri|ileri|d[öo]n|oyna|sar|duraklat|oynat|durdur|kilitle|uyut|listele|g[öo]ster|bul|ara|ge[çc]|se[çc]|yap|ayarla|k[üu][çc][üu]lt|b[üu]y[üu]t)\b/iu;

function resolveLiveModel(prefs) {
  const raw = typeof prefs?.liveModel === "string" ? prefs.liveModel.trim() : "";
  if (!raw || raw.length > 120 || !/^[A-Za-z0-9._:/-]+$/.test(raw)) {
    return DEFAULT_LIVE_MODEL;
  }
  return raw;
}

function activeWindowKey(win) {
  if (!win || (!win.hwnd && !win.title && !win.processName)) return "";
  return `${win.hwnd || 0}|${win.processName || ""}|${String(win.title || "").slice(0, 80)}`;
}

function createLiveSession({
  state,
  runtimeMetrics,
  reconnectPolicy,
  sessionStateMachine,
  approvalGate,
  choiceGate,
  repeatGuard,
  toolCallQueue,
  keyStore,
  getNativeBridge,
  getContextMemory,
  getMcpClient = () => undefined,
  getPrimaryScreenSize,
  capturePrimaryScreen,
  getOpenWindowsBrief,
  stopContinuousScroll,
  syncOverlayActivity,
  updateTrayMenu,
  broadcast,
  tryVoiceFastPath,
  handleVoiceDecisionText,
  clearToolLocks,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout
}) {
  let genAiModulePromise;
  let audioQueue = [];
  let drainingAudio = false;
  let sessionResumeHandle;
  let sessionGeneration = 0;
  let reconnectTimer;
  let stabilityTimer;
  let lastScreenFeedNoticeAt = 0;
  let assistantTurnLeakDetected = false;
  let lastCompletedAssistantTurn = { text: "", at: 0, userSeq: 0 };
  let lastLiveContextSentAt = 0;
  let lastLiveContextWindowKey = "";
  let liveContextInFlight = false;
  let liveContextSeq = 0;
  let pendingLiveContext = null;
  let liveContextFlushTimer;
  let currentUserUtteranceText = "";

  function getGenAiModule() {
    if (!genAiModulePromise) {
      genAiModulePromise = import("@google/genai").catch((err) => {
        genAiModulePromise = undefined;
        throw err;
      });
    }
    return genAiModulePromise;
  }

  function broadcastLatencyMetrics() {
    broadcast("metrics:update", runtimeMetrics.snapshot());
  }

  function setConnectionState(nextState, message = "") {
    sessionStateMachine.transition(nextState);
    state.connectionState = nextState;
    broadcast("session:state", { state: nextState, message });
    if (nextState === "idle") {
      broadcast("action:status", {
        phase: "idle",
        label: "Eylem",
        text: "Hazır · Komut verdiğinde yapacağım işlemi burada göreceksin."
      });
    } else if (nextState === "error" && message) {
      broadcast("action:status", {
        phase: "error",
        label: "Hata",
        text: String(message).slice(0, 150)
      });
    }
    syncOverlayActivity();
    updateTrayMenu();
  }

  function clearPendingLiveContext() {
    pendingLiveContext = null;
    if (liveContextFlushTimer !== undefined) {
      clearTimeoutFn(liveContextFlushTimer);
      liveContextFlushTimer = undefined;
    }
  }

  function scheduleLiveContextFlush(delayMs) {
    if (liveContextFlushTimer !== undefined) clearTimeoutFn(liveContextFlushTimer);
    const wait = Math.max(120, Math.min(Number(delayMs) || 120, 6_000));
    liveContextFlushTimer = setTimeoutFn(() => {
      liveContextFlushTimer = undefined;
      const pending = pendingLiveContext;
      if (!pending) return;
      if (state.liveSession?.id !== pending.sessionId || !state.shouldReconnect) {
        pendingLiveContext = null;
        return;
      }
      void injectLiveContextSnapshot(pending.sessionId, { ...pending.opts, force: false });
    }, wait);
    liveContextFlushTimer?.unref?.();
  }

  function queueLiveContext(sessionId, opts, delayMs) {
    const seq = ++liveContextSeq;
    pendingLiveContext = { sessionId, opts, seq };
    if (delayMs > 0) scheduleLiveContextFlush(delayMs);
  }

  async function injectLiveContextSnapshot(sessionId, { activeWindow, memoryNote, reason, force = false, queued = false } = {}) {
    const current = state.liveSession;
    if (current?.id !== sessionId || !current.connection || !["connected", "renewing"].includes(state.connectionState)) {
      if (pendingLiveContext?.sessionId === sessionId) clearPendingLiveContext();
      return false;
    }
    if (typeof current.connection.sendClientContent !== "function") return false;
    const now = Date.now();
    if (!force) {
      if (liveContextInFlight) {
        queueLiveContext(sessionId, { activeWindow, memoryNote, reason });
        return false;
      }
      if (state.computerActionInFlight || state.userSpeechActive || state.currentAssistantTurnText) {
        if (!queued) queueLiveContext(sessionId, { activeWindow, memoryNote, reason }, 700);
        else scheduleLiveContextFlush(700);
        return false;
      }
      const throttleLeft = LIVE_CONTEXT_THROTTLE_MS - (now - lastLiveContextSentAt);
      if (throttleLeft > 0) {
        if (!queued) queueLiveContext(sessionId, { activeWindow, memoryNote, reason }, throttleLeft + 40);
        else scheduleLiveContextFlush(throttleLeft + 40);
        return false;
      }
      const cooldownLeft = lastCompletedAssistantTurn.at > 0
        ? LIVE_CONTEXT_POST_TURN_COOLDOWN_MS - (now - lastCompletedAssistantTurn.at)
        : 0;
      if (cooldownLeft > 0) {
        if (!queued) queueLiveContext(sessionId, { activeWindow, memoryNote, reason }, cooldownLeft + 40);
        else scheduleLiveContextFlush(cooldownLeft + 40);
        return false;
      }
    }
    const seqAtStart = ++liveContextSeq;
    const winKey = activeWindowKey(activeWindow);
    liveContextInFlight = true;
    try {
      const bridge = getNativeBridge();
      const openWindows = bridge ? await getOpenWindowsBrief(bridge) : undefined;
      if (state.liveSession?.id !== sessionId || !state.liveSession.connection) return false;
      if (!force && (state.computerActionInFlight || state.userSpeechActive || state.currentAssistantTurnText)) {
        if (!queued) queueLiveContext(sessionId, { activeWindow, memoryNote, reason }, 700);
        else scheduleLiveContextFlush(700);
        return false;
      }
      const recent = state.sessionRecentActions;
      const lastAction = recent.length > 0 ? recent[recent.length - 1] : undefined;
      let sessionContext;
      try { sessionContext = state.sessionContext?.getState?.(); } catch {}
      const sent = sendLiveContextSnapshot(state.liveSession.connection, {
        activeWindow,
        openWindows,
        lastAction,
        memoryNote,
        windowMode: state.windowMode,
        reason,
        sessionContext
      });
      if (sent) {
        lastLiveContextSentAt = Date.now();
        if (winKey) lastLiveContextWindowKey = winKey;
        if (pendingLiveContext && pendingLiveContext.seq <= seqAtStart) clearPendingLiveContext();
      }
      return sent;
    } finally {
      liveContextInFlight = false;
      if (pendingLiveContext && pendingLiveContext.sessionId === sessionId && pendingLiveContext.seq > seqAtStart) {
        const throttleLeft = Math.max(0, LIVE_CONTEXT_THROTTLE_MS - (Date.now() - lastLiveContextSentAt));
        scheduleLiveContextFlush(throttleLeft > 0 ? throttleLeft + 40 : 120);
      }
    }
  }

  function stopLiveScreenFeed() {
    state.liveScreenFeed?.stop();
    state.liveScreenFeed = undefined;
    state.lastComputerFrame = undefined;
    state.userSpeechActive = false;
    state.lastTranscriptNudgeAt = 0;
    lastLiveContextSentAt = 0;
    lastLiveContextWindowKey = "";
    clearPendingLiveContext();
    broadcast("screen:feed-state", { active: false });
  }

  function startLiveScreenFeed(sessionId) {
    stopLiveScreenFeed();
    lastScreenFeedNoticeAt = 0;
    state.liveScreenFeed = createLiveScreenFeed({
      intervalMs: SCREEN_FEED_INTERVAL_MS,
      activeIntervalMs: SCREEN_FEED_ACTIVE_INTERVAL_MS,
      captureFrame: async () => {
        if (!state.computerControlEnabled || state.liveSession?.id !== sessionId) {
          throw new Error("Canlı ekran akışı durduruldu.");
        }
        if (state.computerActionInFlight) return null;
        const generation = state.computerActionGeneration;
        const frame = await capturePrimaryScreen({
          skipHash: state.lastComputerFrame?.pixelHash,
          maxWidth: SCREEN_FEED_MAX_WIDTH,
          quality: SCREEN_FEED_QUALITY
        });
        if (generation !== state.computerActionGeneration ||
            !state.computerControlEnabled || state.liveSession?.id !== sessionId) return null;
        return { ...frame, captureGeneration: generation };
      },
      sendFrame: async (frame) => {
        const current = state.liveSession;
        if (!state.computerControlEnabled || current?.id !== sessionId || !current.connection) {
          throw new Error("Gemini Live oturumu kapandı; ekran karesi gönderilmedi.");
        }
        if (frame.captureGeneration !== state.computerActionGeneration) return false;
        const data = frameToBase64(frame);
        if (!data) throw new Error("Ekran karesinde görüntü verisi yok.");
        await current.connection.sendRealtimeInput({
          video: { data, mimeType: "image/jpeg" }
        });
        runtimeMetrics.recordFrameSent();
      },
      onFrame: (frame) => {
        if (!state.computerControlEnabled || state.liveSession?.id !== sessionId ||
            frame.captureGeneration !== state.computerActionGeneration) return;
        const winKey = activeWindowKey(frame.activeWindow);
        if (state.lastActionResult?.tool === "open_application" && state.lastActionResult.verified === false && frame.activeWindow) {
          const wanted = foldTrQuery(state.lastActionResult.target || "");
          const hay = foldTrQuery(`${frame.activeWindow.title || ""} ${frame.activeWindow.processName || ""}`);
          if (wanted && hay && hay.includes(wanted)) {
            state.lastActionResult = { ...state.lastActionResult, ok: true, verified: true };
          }
        }
        if (frame.unchanged === true && state.lastComputerFrame?.sessionId === sessionId) {
          runtimeMetrics.recordFrameUnchanged();
          state.lastComputerFrame = {
            ...state.lastComputerFrame,
            at: Date.now(),
            ...(frame.activeWindow ? { activeWindow: frame.activeWindow } : {})
          };
          broadcast("screen:feed-state", { active: true });
          if (winKey && winKey !== lastLiveContextWindowKey) {
            void injectLiveContextSnapshot(sessionId, { activeWindow: frame.activeWindow, reason: "pencere değişti" });
          }
          return;
        }
        state.lastComputerFrame = {
          ...frame,
          at: Date.now(),
          sessionId
        };
        broadcast("screen:feed-state", { active: true });
        if (winKey && winKey !== lastLiveContextWindowKey) {
          void injectLiveContextSnapshot(sessionId, { activeWindow: frame.activeWindow, reason: "pencere değişti" });
        }
      },
      onError: (error) => {
        runtimeMetrics.recordFrameError();
        state.lastComputerFrame = undefined;
        broadcast("screen:feed-state", { active: false });
        const now = Date.now();
        if (now - lastScreenFeedNoticeAt < SCREEN_FEED_NOTICE_INTERVAL_MS) return;
        lastScreenFeedNoticeAt = now;
        broadcast("app:notice", {
          message: `Canlı ekran Gemini'ye aktarılamadı: ${keyStore.publicError(error)}`
        });
      }
    });
    state.liveScreenFeed.start();
  }

  function sendLiveToolResponse(sessionId, call, response, parts, { scheduling = "WHEN_IDLE" } = {}) {
    const current = state.liveSession;
    if (current?.id !== sessionId || !current.connection || typeof call?.name !== "string") {
      return false;
    }
    const functionResponse = { name: call.name, response, scheduling };
    if (typeof call.id === "string" && call.id) functionResponse.id = call.id;
    if (parts?.length) functionResponse.parts = parts;
    try {
      current.connection.sendToolResponse({ functionResponses: [functionResponse] });
      return true;
    } catch {
      return false;
    }
  }

  function rejectLiveToolCall(sessionId, call, message, options) {
    const sent = sendLiveToolResponse(sessionId, call, { error: { message } }, undefined, options);
    if (!sent) broadcast("app:notice", { message: `Gemini eylem yanıtını alamadı: ${message}` });
  }

  function setComputerControlState(enabled, { syncRemote = true } = {}) {
    state.computerControlEnabled = enabled;
    if (!enabled) {
      stopContinuousScroll();
      if (state.currentPreflight) state.currentPreflight.cancelled = true;
      if (state.activeActionAbortController) state.activeActionAbortController.abort();
      approvalGate.cancelAll("Bilgisayar kontrolü kapatıldı.");
      choiceGate.cancelAll("Bilgisayar kontrolü kapatıldı.");
      repeatGuard.reset();
      clearToolLocks();
      stopLiveScreenFeed();
    } else if (state.liveSession?.connection && ["connected", "renewing"].includes(state.connectionState)) {
      startLiveScreenFeed(state.liveSession.id);
    }
    broadcast("computer:control-state", { enabled });
    syncOverlayActivity();
    if (syncRemote && state.liveSession?.connection) {
      sendComputerControlContextUpdate(state.liveSession.connection, enabled);
    }
  }

  async function setComputerControlEnabled(enabled) {
    if (typeof enabled !== "boolean") throw new Error("Bilgisayar kontrolü ayarı geçersiz.");
    if (enabled) {
      if (!["connected", "renewing"].includes(state.connectionState) || !state.liveSession) {
        throw new Error("Önce Gemini Live görüşmesini başlat.");
      }
      const screenSize = await getPrimaryScreenSize();
      if (!Number.isInteger(screenSize.width) || !Number.isInteger(screenSize.height) ||
          screenSize.width < 1 || screenSize.height < 1) {
        throw new Error("Ana ekran ölçüleri alınamadı.");
      }
      state.computerControlManuallyDisabled = false;
      setComputerControlState(true);
      return { enabled: true };
    }
    state.computerControlManuallyDisabled = true;
    setComputerControlState(false);
    return { enabled: false };
  }

  function resetTurnState() {
    clearLocalConversationHistory();
    state.currentAssistantTurnText = "";
    assistantTurnLeakDetected = false;
    lastCompletedAssistantTurn = { text: "", at: 0, userSeq: 0 };
    state.assistantTurnSeq = 0;
    state.userTranscriptSeq = 0;
    state.lastSingleTabCloseAt = 0;
    state.lastSingleTabCloseTurnSeq = -1;
    state.lastSingleTabCloseUserSeq = -1;
    state.voiceHaltUntil = 0;
    state.voiceHaltSetAt = 0;
    lastLiveContextSentAt = 0;
    lastLiveContextWindowKey = "";
    liveContextInFlight = false;
    clearPendingLiveContext();
    currentUserUtteranceText = "";
    clearToolLocks({ onlyFastPath: true });
  }

  function failSession(error) {
    const message = keyStore.publicError(error);
    setComputerControlState(false, { syncRemote: false });
    state.shouldReconnect = false;
    clearTimeoutFn(reconnectTimer);
    clearTimeoutFn(stabilityTimer);
    reconnectTimer = undefined;
    stabilityTimer = undefined;
    state.activeApiKey = "";
    if (state.liveSession) {
      const current = state.liveSession;
      state.liveSession = undefined;
      audioQueue = [];
      sessionGeneration++;
      if (current.connection) Promise.resolve(current.connection.close()).catch(() => {});
    }
    state.liveClient = undefined;
    sessionResumeHandle = undefined;
    setConnectionState("error", message);
  }

  function scheduleReconnect(error) {
    if (!state.shouldReconnect || reconnectTimer) return;
    const attempt = reconnectPolicy.nextAttempt();
    if (!attempt) {
      const message = keyStore.publicError(error);
      setComputerControlState(false, { syncRemote: false });
      state.shouldReconnect = false;
      state.activeApiKey = "";
      state.liveClient = undefined;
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
    reconnectTimer = setTimeoutFn(() => {
      reconnectTimer = undefined;
      if (!state.shouldReconnect) return;
      void openLiveConnection().catch((reconnectError) => scheduleReconnect(reconnectError));
    }, delay);
  }

  function handleConnectionFault(sessionId, error) {
    if (state.liveSession?.id !== sessionId) return;
    setComputerControlState(false, { syncRemote: false });
    const current = state.liveSession;
    state.liveSession = undefined;
    audioQueue = [];
    if (current.connection) Promise.resolve(current.connection.close()).catch(() => {});
    if (state.shouldReconnect && state.sessionHasConnected) scheduleReconnect(error);
    else failSession(error);
  }

  function handleConnectionClosed(sessionId, event) {
    if (state.liveSession?.id !== sessionId) return;
    setComputerControlState(false, { syncRemote: false });
    state.liveSession = undefined;
    audioQueue = [];
    const rawReason = typeof event?.reason === "string" && event.reason.trim() ? event.reason.trim() : "";
    const code = Number.isInteger(event?.code) ? event.code : 0;
    const detail = rawReason
      ? keyStore.publicError(new Error(`Gemini Live bağlantısı kapandı (${code || "kapanma"}): ${rawReason}`))
      : code && code !== 1000
        ? `Gemini Live bağlantısı kapandı (kod ${code}).`
        : "Gemini Live bağlantısı kapandı.";
    if (isFatalCloseEvent(event)) {
      failSession(new Error(detail));
      return;
    }
    if (state.shouldReconnect && state.sessionHasConnected) {
      scheduleReconnect(new Error(detail));
    } else {
      state.activeApiKey = "";
      state.liveClient = undefined;
      setConnectionState("idle", "Gemini Live oturumu kapandı.");
    }
  }

  function beginGracefulRenewal(sessionId) {
    if (state.liveSession?.id !== sessionId || !state.shouldReconnect || reconnectTimer) return;
    const current = state.liveSession;
    state.liveSession = undefined;
    audioQueue = [];
    runtimeMetrics.recordGracefulRenewal();
    setConnectionState("renewing", "Gemini Live bağlantısı yenileniyor…");
    setComputerControlState(false, { syncRemote: false });
    if (current.connection) Promise.resolve(current.connection.close()).catch(() => {});
    reconnectTimer = setTimeoutFn(() => {
      reconnectTimer = undefined;
      if (!state.shouldReconnect) return;
      void openLiveConnection().catch((error) => scheduleReconnect(error));
    }, 60);
  }

  function recoverFromLiveStreamError(error) {
    const current = state.liveSession;
    if (!current) {
      failSession(error);
      return;
    }
    audioQueue = [];
    state.liveSession = undefined;
    if (current.connection) Promise.resolve(current.connection.close()).catch(() => {});
    if (state.shouldReconnect && state.sessionHasConnected) {
      scheduleReconnect(error);
    } else {
      failSession(error);
    }
  }

  function handleLiveMessage(sessionId, message) {
    if (state.liveSession?.id !== sessionId) return;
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
      const spokenText = (content.inputTranscription.text || "").trim();
      const isFinished = content.inputTranscription.finished === true;
      const now = Date.now();
      const isSpeechStart = Boolean(spokenText) && !state.userSpeechActive;
      if (spokenText) {
        if (isSpeechStart) state.claimGateWarnedTurn = false;
        state.userSpeechActive = true;
        state.lastUserTranscriptAt = now;
        state.userTranscriptSeq++;
        runtimeMetrics.noteUserTranscript();
        currentUserUtteranceText = !currentUserUtteranceText
          ? spokenText
          : spokenText.startsWith(currentUserUtteranceText)
            ? spokenText
            : `${currentUserUtteranceText} ${spokenText}`.trim();
        if (!state.voiceDecisionActive) {
          const stopIntent = parseLocalIntent(currentUserUtteranceText, { sessionContext: state.sessionContext });
          const isScrollStopFast = Boolean(stopIntent?.kind === "stop_continuous_scroll" && isVoiceFastPathIntent(stopIntent));
          if (isScrollStopFast) {
            stopContinuousScroll();
          } else if (isVoiceStopCommand(spokenText) || (now >= state.voiceHaltUntil && isVoiceStopCommand(currentUserUtteranceText))) {
            stopContinuousScroll();
            state.voiceHaltSetAt = now;
            state.voiceHaltUntil = now + 3_500;
            toolCallQueue.cancelPending();
            if (state.currentPreflight?.sessionId === sessionId) state.currentPreflight.cancelled = true;
            if (state.activeActionAbortController) state.activeActionAbortController.abort();
            if (state.nativeBridge && typeof state.nativeBridge.abortInput === "function") {
              void state.nativeBridge.abortInput().catch(() => {});
            }
          } else if (state.voiceHaltUntil > 0 && (VOICE_RESUME_RE.test(spokenText) || now - state.voiceHaltSetAt > 900)) {
            state.voiceHaltUntil = 0;
          }
        }
      }
      if (isFinished) {
        const finalSpokenText = currentUserUtteranceText.trim();
        currentUserUtteranceText = "";
        state.userSpeechActive = false;
        if (!state.voiceDecisionActive && finalSpokenText) {
          state.lastActionResult = undefined;
          state.claimGateWarnedTurn = false;
          const shortReq = finalSpokenText.length > 72 ? `${finalSpokenText.slice(0, 69).trimEnd()}…` : finalSpokenText;
          broadcast("action:status", {
            phase: "working",
            label: "Anlaşıldı",
            text: `İsteğini aldım: “${shortReq}”. Şimdi uygun işlemi hazırlıyorum.`
          });
          const fastHandled = tryVoiceFastPath(sessionId, finalSpokenText);
          if (fastHandled) {
            state.voiceFastPathUserSeq = state.userTranscriptSeq;
            state.voiceFastPathHandledAt = Date.now();
          }
        }
      }
      if ((isSpeechStart || isFinished) && now - state.lastTranscriptNudgeAt >= TRANSCRIPT_NUDGE_MIN_INTERVAL_MS) {
        state.lastTranscriptNudgeAt = now;
        state.liveScreenFeed?.nudge?.(350);
      }
      broadcast("transcript:user", { text: content.inputTranscription.text || "", finished: isFinished });
      handleVoiceDecisionText(content.inputTranscription.text);
    }
    if (content?.outputTranscription?.text || content?.outputTranscription?.finished) {
      const rawOut = content.outputTranscription.text || "";
      const finished = content.outputTranscription.finished === true;
      const combinedProbe = state.currentAssistantTurnText
        ? (rawOut.startsWith(state.currentAssistantTurnText) ? rawOut : `${state.currentAssistantTurnText} ${rawOut}`)
        : rawOut;
      const leakedHere = hasLeakedToolSyntax(rawOut) || hasLeakedToolSyntax(combinedProbe);
      const cleanOut = assistantTurnLeakDetected ? "" : sanitizeAssistantTranscript(rawOut);
      if (leakedHere) assistantTurnLeakDetected = true;
      if (cleanOut) {
        state.currentAssistantTurnText = state.currentAssistantTurnText
          ? (cleanOut.startsWith(state.currentAssistantTurnText) ? cleanOut : `${state.currentAssistantTurnText} ${cleanOut}`)
          : cleanOut;
        const isRecentDup = state.userTranscriptSeq === lastCompletedAssistantTurn.userSeq &&
          Date.now() - lastCompletedAssistantTurn.at < 5_500 &&
          isNearDuplicateAssistantText(lastCompletedAssistantTurn.text, state.currentAssistantTurnText);
        if (!isRecentDup) {
          const gatedCombined = verificationClaimGate(state.currentAssistantTurnText, state.lastActionResult);
          const gateReplaced = gatedCombined !== state.currentAssistantTurnText;
          if (gateReplaced) {
            if (!state.claimGateWarnedTurn) {
              state.claimGateWarnedTurn = true;
              broadcast("transcript:assistant", { text: gatedCombined, finished: true, replace: true });
              broadcast("app:notice", { message: gatedCombined });
            }
          } else if (!state.claimGateWarnedTurn) {
            broadcast("transcript:assistant", { text: cleanOut, finished });
          }
        }
      } else if (finished) {
        broadcast("transcript:assistant", { text: "", finished: true });
      }
    }
    if (content?.turnComplete || content?.interrupted) {
      state.userSpeechActive = false;
      currentUserUtteranceText = "";
      state.assistantTurnSeq++;
      if (state.currentAssistantTurnText) {
        lastCompletedAssistantTurn = { text: state.currentAssistantTurnText, at: Date.now(), userSeq: state.userTranscriptSeq };
        state.currentAssistantTurnText = "";
      }
      assistantTurnLeakDetected = false;
      state.claimGateWarnedTurn = false;
      runtimeMetrics.noteTurnComplete();
      broadcast("transcript:turn-complete");
    }
    if (content?.interrupted) {
      if (state.currentPreflight?.sessionId === sessionId) {
        state.currentPreflight.cancelled = true;
      }
      broadcast("audio:interrupt");
    }
    const cancelledIds = Array.isArray(message?.toolCallCancellation?.ids)
      ? message.toolCallCancellation.ids
      : [];
    if (cancelledIds.length > 0 && !approvalGate.hasPending() && !choiceGate.hasPending()) {
      for (const { id, active } of toolCallQueue.cancel(cancelledIds)) {
        if (state.currentPreflight?.sessionId === sessionId && state.currentPreflight.callId === id) {
          state.currentPreflight.cancelled = true;
        }
        if (active && state.activeActionAbortController) {
          state.activeActionAbortController.abort();
        }
      }
    }
    if (message?.toolCall?.functionCalls?.length) {
      void toolCallQueue.enqueue(sessionId, message.toolCall);
    }
    if (!assistantTurnLeakDetected && typeof message?.data === "string" && message.data.length > 0) {
      const ttfa = runtimeMetrics.recordAudioOutput();
      broadcast("audio:output", { data: message.data });
      if (typeof ttfa === "number") broadcastLatencyMetrics();
    }
  }

  async function openLiveConnection() {
    const sessionId = ++sessionGeneration;
    const entry = { id: sessionId, connection: undefined };
    state.liveSession = entry;
    try {
      const mem = getContextMemory();
      const [memoryContext, prefs] = mem
        ? await Promise.all([mem.formatForSystemPrompt().catch(() => ""), mem.getPreferences().catch(() => ({}))])
        : ["", {}];
      const voiceName = ALLOWED_LIVE_VOICES.includes(prefs?.liveVoice) ? prefs.liveVoice : "Kore";
      const fullDuplex = Boolean(prefs?.liveFullDuplex);
      const baseModel = resolveLiveModel(prefs);
      const primaryModel = fullDuplex && baseModel === DEFAULT_LIVE_MODEL ? DEFAULT_DUPLEX_LIVE_MODEL : baseModel;
      const mcpClient = getMcpClient();
      const includeMcp = Boolean(mcpClient && await mcpClient.hasEnabledServers().catch(() => false));
      const connectWith = async (targetModel, duplexFlag) => state.liveClient.live.connect({
        model: targetModel,
        config: createLiveConfig({
          voiceName,
          resumptionHandle: sessionResumeHandle,
          memoryContext,
          includeMcp,
          fullDuplex: duplexFlag
        }),
        callbacks: {
          onmessage: (message) => handleLiveMessage(sessionId, message),
          onerror: (event) => handleConnectionFault(
            sessionId,
            new Error(event?.message || "Gemini Live bağlantı hatası.")
          ),
          onclose: (event) => handleConnectionClosed(sessionId, event)
        }
      });
      let connection;
      try {
        connection = await connectWith(primaryModel, fullDuplex);
      } catch (duplexErr) {
        if (fullDuplex && primaryModel !== DEFAULT_LIVE_MODEL) {
          broadcast("app:notice", {
            message: `Full-Duplex modeli (${primaryModel}) bağlanamadı; standart canlı modele (${DEFAULT_LIVE_MODEL}) geçildi.`
          });
          connection = await connectWith(DEFAULT_LIVE_MODEL, false);
        } else {
          throw duplexErr;
        }
      }
      if (state.liveSession?.id !== sessionId || !state.shouldReconnect) {
        await connection.close();
        return false;
      }
      entry.connection = connection;
      state.sessionHasConnected = true;
      clearTimeoutFn(stabilityTimer);
      stabilityTimer = setTimeoutFn(() => {
        if (state.liveSession?.id === sessionId) reconnectPolicy.reset();
      }, 60_000);
      setConnectionState("connected", "Bağlantı kuruldu. Pusula Dive seni dinliyor.");
      if (!state.computerControlManuallyDisabled) setComputerControlState(true, { syncRemote: false });
      else broadcast("computer:control-state", { enabled: false });
      return true;
    } catch (error) {
      if (state.liveSession?.id === sessionId) state.liveSession = undefined;
      throw error;
    }
  }

  async function startSession() {
    if (state.shouldReconnect || state.liveSession || state.connectionState === "connecting") {
      throw new Error("Bir Gemini Live oturumu zaten açık.");
    }
    state.shouldReconnect = true;
    state.computerControlManuallyDisabled = false;
    resetTurnState();
    setComputerControlState(false, { syncRemote: false });
    state.lastScreenFrameAt = 0;
    reconnectPolicy.reset();
    state.sessionHasConnected = false;
    sessionResumeHandle = undefined;
    setConnectionState("connecting", "Gemini Live'a bağlanıyor...");

    try {
      const apiKey = await keyStore.readApiKey();
      state.activeApiKey = apiKey;
      const { GoogleGenAI } = await getGenAiModule();
      state.liveClient = new GoogleGenAI({
        apiKey,
        httpOptions: { apiVersion: "v1beta" }
      });
      const connected = await openLiveConnection();
      if (!connected) throw new Error("Bağlantı kullanıcı tarafından kapatıldı.");
      return { connected: true };
    } catch (error) {
      const message = keyStore.publicError(error);
      if (state.shouldReconnect) {
        state.shouldReconnect = false;
        clearTimeoutFn(reconnectTimer);
        reconnectTimer = undefined;
        state.liveSession = undefined;
        audioQueue = [];
        sessionGeneration++;
        state.liveClient = undefined;
        sessionResumeHandle = undefined;
        setConnectionState("error", message);
      }
      state.activeApiKey = "";
      throw new Error(message);
    }
  }

  async function stopSession(reason = "Oturum durduruldu.") {
    const current = state.liveSession;
    setComputerControlState(false, { syncRemote: false });
    state.shouldReconnect = false;
    state.lastScreenFrameAt = 0;
    clearTimeoutFn(reconnectTimer);
    clearTimeoutFn(stabilityTimer);
    reconnectTimer = undefined;
    stabilityTimer = undefined;
    state.liveSession = undefined;
    sessionGeneration++;
    resetTurnState();
    audioQueue = [];
    drainingAudio = false;
    toolCallQueue.clear();
    sessionResumeHandle = undefined;
    if (current?.connection) {
      try {
        await current.connection.close();
      } catch (error) {
        const message = keyStore.publicError(error);
        setConnectionState("error", `Oturum kapatılamadı: ${message}`);
        state.activeApiKey = "";
        state.liveClient = undefined;
        throw new Error(message);
      }
    }
    state.activeApiKey = "";
    state.liveClient = undefined;
    state.sessionHasConnected = false;
    setConnectionState("idle", reason);
    return { stopped: true };
  }

  async function drainAudioQueue() {
    if (drainingAudio) return;
    drainingAudio = true;
    try {
      while (audioQueue.length > 0 && state.liveSession?.connection) {
        const current = state.liveSession;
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
      if (audioQueue.length > 0 && state.liveSession?.connection) void drainAudioQueue();
    }
  }

  function enqueueAudioChunk(payload) {
    if (!state.liveSession?.connection || !(payload instanceof Uint8Array)) return;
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
  }

  function sendText(text) {
    if (typeof text !== "string" || text.trim().length === 0 || text.length > 2000) {
      throw new Error("Mesaj boş veya izin verilen uzunluktan fazla.");
    }
    if (!state.liveSession?.connection) throw new Error("Önce Gemini Live oturumunu başlat.");
    try {
      state.liveSession.connection.sendRealtimeInput({ text: text.trim() });
    } catch (error) {
      const message = keyStore.publicError(error);
      failSession(new Error(message));
      throw new Error(message);
    }
    return { sent: true };
  }

  return {
    beginGracefulRenewal,
    broadcastLatencyMetrics,
    drainAudioQueue,
    enqueueAudioChunk,
    failSession,
    getGenAiModule,
    handleConnectionClosed,
    handleConnectionFault,
    handleLiveMessage,
    injectLiveContextSnapshot,
    openLiveConnection,
    recoverFromLiveStreamError,
    rejectLiveToolCall,
    scheduleReconnect,
    sendLiveToolResponse,
    sendText,
    setComputerControlEnabled,
    setComputerControlState,
    setConnectionState,
    startLiveScreenFeed,
    startSession,
    stopLiveScreenFeed,
    stopSession
  };
}

module.exports = {
  ALLOWED_LIVE_VOICES,
  LIVE_CONTEXT_THROTTLE_MS,
  MAX_AUDIO_BYTES,
  MAX_AUDIO_QUEUE,
  SCREEN_FEED_ACTIVE_INTERVAL_MS,
  SCREEN_FEED_INTERVAL_MS,
  SCREEN_FEED_MAX_WIDTH,
  SCREEN_FEED_NOTICE_INTERVAL_MS,
  SCREEN_FEED_QUALITY,
  TRANSCRIPT_NUDGE_MIN_INTERVAL_MS,
  activeWindowKey,
  createLiveSession,
  resolveLiveModel
};
