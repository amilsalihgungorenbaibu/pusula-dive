const { createUtteranceCollector } = require("../core/local-vad.cjs");
const { detectLocalSttBackends, hasReadyLocalSttBackend, transcribeAudioBuffer } = require("../core/local-stt.cjs");
const { resolveByomVisionTarget, runByomCuaTurn } = require("../core/byom-cua.cjs");
const { isVoiceStopCommand } = require("../core/voice-intent.cjs");
const { parseLocalIntent } = require("../core/local-intent.cjs");
const { executeParsedIntent } = require("../core/local-agent.cjs");
const { executeRoutine } = require("../core/routines.cjs");
const { checkModePolicy, classifyActionRisk, isWindowBoundAction, summarizeAction } = require("../core/execution-guard.cjs");
const { mapNormalizedPoint } = require("../core/computer-actions.cjs");
const { waitForFrameSettle } = require("../core/frame-settle.cjs");
const { createConnectionMonitor } = require("../core/connection-monitor.cjs");
const { evaluateStructuralRisk } = require("../core/risk-policy.cjs");
const { executeFileAction } = require("../core/file-tools.cjs");
const { isSelfPusulaTarget, manageWindow } = require("../core/system-tools.cjs");
const { openWindowsApp } = require("../core/windows-apps.cjs");
const { KEY_FILE, PLANNER_KEY_FILE } = require("./key-store.cjs");
const { framesDiffer } = require("./window-tray.cjs");
const { executeSharedToolAction, isSharedActionVerified, syncActionSessionContext } = require("./shared-tool-actions.cjs");

function createLocalVoiceSession({
  state,
  sessionStateMachine,
  clipboard,
  shell,
  approvalGate,
  overlayController,
  keyStore,
  getNativeBridge,
  getBrowserBridge = () => undefined,
  getContextMemory,
  getMcpClient,
  getRoutineStore,
  getTrajectoryLog = () => undefined,
  capturePrimaryScreen,
  getTargetScreenSize,
  setWindowMode,
  stopSession,
  quitApp,
  choiceGate,
  broadcast,
  logActivity,
  recordSessionAction,
  updateTrayMenu
}) {
  let active = false;
  let busy = false;
  let turnSeq = 0;
  let turnAbortController = null;
  let lastSttWarningKey = "";
  let lastSttWarningAt = 0;
  let settleTimer = null;
  const collector = createUtteranceCollector();
  const connectionMonitor = createConnectionMonitor({
    onChange: (snap) => broadcast("connection:health", snap)
  });

  function clearHealthTimer() {
    if (settleTimer) {
      clearInterval(settleTimer);
      settleTimer = null;
    }
  }

  function startHealthTimer() {
    if (settleTimer) return;
    settleTimer = setInterval(() => {
      if (!busy) {
        clearHealthTimer();
        return;
      }
      connectionMonitor.tick();
    }, 1000);
    settleTimer.unref?.();
  }

  function setState(nextState, message) {
    sessionStateMachine?.transition?.(nextState);
    state.connectionState = nextState;
    broadcast("session:state", { state: nextState, message });
    overlayController.syncOverlayActivity();
    updateTrayMenu();
  }

  async function executeByomAction(action, { frame, secrets = [], signal, riskVerdict } = {}) {
    const policy = checkModePolicy(state.executionMode, action);
    if (!policy.allowed) {
      return { ok: false, cancelled: false, message: policy.message };
    }
    const baseRisk = classifyActionRisk(action);
    const risk = riskVerdict || evaluateStructuralRisk({ action, activeWindow: frame?.activeWindow, baseRisk });
    if (risk.requiresApproval) {
      const expectedHwnd = isWindowBoundAction(action) ? (frame?.activeWindow?.hwnd || 0) : 0;
      const approved = await approvalGate.request({ action, reason: risk.reason, expectedHwnd });
      if (!approved) {
        return { ok: false, cancelled: true, message: "Kullanıcı onaylamadı veya hedef pencere değişti." };
      }
    }

    const bridge = getNativeBridge();
    const screenSize = frame?.screenSize || await getTargetScreenSize().catch(() => ({ width: 1920, height: 1080 }));
    const originX = Number.isFinite(frame?.originX) ? frame.originX : 0;
    const originY = Number.isFinite(frame?.originY) ? frame.originY : 0;

    let result;
    const shared = await executeSharedToolAction(action, {
      bridge,
      browserBridge: getBrowserBridge(),
      clipboard,
      shell,
      overlayController,
      contextMemory: getContextMemory(),
      mcpClient: getMcpClient(),
      executionMode: state.executionMode,
      secrets,
      signal: signal || turnAbortController?.signal,
      captureQuality: 65,
      getFrameBounds: () => ({ originX, originY, screenW: screenSize.width, screenH: screenSize.height })
    });
    if (shared.handled) {
      result = shared.result;
    } else if (action.type === "open_application") {
      if (isSelfPusulaTarget(action.name) && typeof setWindowMode === "function") {
        setWindowMode("expanded");
        result = { name: "Pusula Dive", selfWindow: true, windowMode: "expanded", opened: true };
      } else {
        result = await openWindowsApp(action.name);
      }
    } else if (action.type === "manage_window") {
      if (isSelfPusulaTarget(action.target) && typeof setWindowMode === "function") {
        const nextMode = action.action === "minimize" ? "compact" : "expanded";
        if (action.action !== "close") setWindowMode(nextMode);
        result = { selfWindow: true, windowMode: nextMode, ok: action.action !== "close" };
      } else {
        result = await manageWindow({ action: action.action, target: action.target, hwnd: action.hwnd, nativeBridge: bridge });
      }
    } else if (action.type === "file_action") {
      result = await executeFileAction(action, { openPath: (p) => shell.openPath(p), trashItem: (p) => shell.trashItem(p), secrets });
    } else if (action.type === "uia_find_and_act") {
      if (!bridge) return { ok: false, message: "Yerel C motoru gerekli." };
      result = await bridge.uiaFindAct({
        query: action.query, action: action.action, role: action.role, text: action.text,
        submit: action.submit, clearFirst: action.clearFirst, doubleClick: action.doubleClick,
        nearX: action.nearX, nearY: action.nearY, originX, originY, screenW: screenSize.width, screenH: screenSize.height
      });
    } else if (action.type === "click") {
      if (!bridge) return { ok: false, message: "Yerel C motoru gerekli." };
      const pt = mapNormalizedPoint(action.x, action.y, screenSize.width, screenSize.height);
      const inputAction = action.button === "middle" ? "middle_click" : (action.button === "right" ? "right_click" : (action.doubleClick ? "double_click" : "click"));
      result = await bridge.sendInput({ action: inputAction, x: originX + pt.x, y: originY + pt.y, restoreCursor: true });
    } else if (action.type === "drag") {
      if (!bridge) return { ok: false, message: "Yerel C motoru gerekli." };
      const p1 = mapNormalizedPoint(action.x1, action.y1, screenSize.width, screenSize.height);
      const p2 = mapNormalizedPoint(action.x2, action.y2, screenSize.width, screenSize.height);
      result = await bridge.sendInput({
        action: "drag",
        x1: originX + p1.x, y1: originY + p1.y, x2: originX + p2.x, y2: originY + p2.y,
        ...(action.button && action.button !== "left" ? { button: action.button } : {}),
        ...(Array.isArray(action.modifiers) && action.modifiers.length > 0 ? { modifiers: action.modifiers.join(",") } : {})
      });
    } else if (action.type === "type_text") {
      if (!bridge) return { ok: false, message: "Yerel C motoru gerekli." };
      result = await bridge.sendInput({ action: "type_text", text: action.text, ...(action.submit ? { submit: 1 } : {}), ...(action.clearFirst ? { clearFirst: 1 } : {}), ...(action.paceMs > 0 ? { paceMs: action.paceMs } : {}) });
    } else if (action.type === "press_key") {
      if (!bridge) return { ok: false, message: "Yerel C motoru gerekli." };
      result = await bridge.sendInput({ action: "press_key", key: action.key, ...(action.repeat > 1 ? { repeat: action.repeat } : {}) });
    } else if (action.type === "observe_desktop") {
      const waitSeconds = action.waitSeconds || 0;
      if (waitSeconds > 0) await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
      result = { ok: true, waitedSeconds: waitSeconds, freshFrame: true };
    } else if (action.type === "ask_choice") {
      if (!choiceGate || typeof choiceGate.request !== "function") {
        return { ok: false, message: "Bu modda seçim penceresi kullanılamıyor." };
      }
      const index = await choiceGate.request({ question: action.question, options: action.options });
      if (index < 0) return { ok: false, cancelled: true, message: "Kullanıcı seçim yapmadı." };
      result = { ok: true, chosen: action.options[index], index: index + 1, summary: `Seçim: ${action.options[index]}` };
    } else if (action.type === "stop_conversation") {
      if (typeof setWindowMode === "function") {
        try { setWindowMode("compact"); } catch {}
      }
      if (typeof stopSession === "function") {
        await stopSession("Görüşme isteğin üzerine sonlandırıldı.");
      }
      return { ok: true, cancelled: true, message: "Görüşme bitirildi ve çentiğe inildi." };
    } else {
      return { ok: false, message: `Bu adım yerel CUA modunda desteklenmiyor: ${action.type}` };
    }

    syncActionSessionContext(state.sessionContext, { action, result, activeWindow: frame?.activeWindow });
    let screenChanged;
    if (frame && ["click", "drag", "type_text", "press_key", "uia_find_and_act", "uia_action", "scroll", "observe_desktop"].includes(action.type)) {
      const settled = await waitForFrameSettle({
        captureFrame: () => capturePrimaryScreen(),
        beforeFrame: frame,
        framesDiffer,
        signal: signal || turnAbortController?.signal
      });
      screenChanged = settled.screenChanged;
    }
    const verified = isSharedActionVerified(action, result, { screenChanged });
    logActivity({ kind: "action", summary: summarizeAction(action), ok: result?.ok !== false && verified });
    return { ok: result?.ok !== false, verified, aborted: Boolean(result?.aborted), result, screenChanged };
  }

  async function processUtterance(text, { skipUserBroadcast = false, heardMeta } = {}) {
    const clean = String(text || "").trim();
    if (!clean || !active) return;

    if (heardMeta) {
      broadcast("voice:heard", { text: clean, engine: heardMeta.engine || "", elapsedMs: heardMeta.elapsedMs || 0, at: Date.now() });
    }

    if (isVoiceStopCommand(clean)) {
      turnSeq++;
      turnAbortController?.abort();
      connectionMonitor.stopLocally();
      clearHealthTimer();
      const bridge = getNativeBridge();
      if (bridge && typeof bridge.abortInput === "function") void bridge.abortInput().catch(() => {});
      if (!skipUserBroadcast) broadcast("transcript:user", { text: clean, finished: true });
      broadcast("transcript:assistant", { text: "Durdum.", finished: true });
      broadcast("task:steps", { items: [] });
      broadcast("transcript:turn-complete");
      return;
    }

    const mem = getContextMemory();
    const initialPrefs = mem ? await mem.getPreferences().catch(() => ({})) : {};
    const allowPreempt = initialPrefs.preemptionEnabled !== false;

    if (busy) {
      if (!allowPreempt) {
        broadcast("app:notice", { message: "Önceki yerel CUA komutu sürüyor; durdurmak için 'dur' de." });
        return;
      }
      turnAbortController?.abort();
      connectionMonitor.stopLocally();
      const bridge = getNativeBridge();
      if (bridge && typeof bridge.abortInput === "function") void bridge.abortInput().catch(() => {});
      broadcast("app:notice", { message: "Yeni komut algılandı; önceki görev kesildi." });
    }

    const mySeq = ++turnSeq;
    const myAbort = new AbortController();
    busy = true;
    turnAbortController = myAbort;
    broadcast("task:steps", { items: [] });
    if (!skipUserBroadcast) broadcast("transcript:user", { text: clean, finished: true });
    try {
      const routineStore = getRoutineStore();
      if (routineStore) {
        const matched = await routineStore.match(clean);
        if (matched) {
          const startedAt = Date.now();
          const rRes = await executeRoutine(matched, {
            executeParsedIntent,
            nativeBridge: getNativeBridge(),
            contextMemory: getContextMemory(),
            clipboard,
            shell,
            executionMode: state.executionMode,
            mcpClient: getMcpClient(),
            signal: myAbort.signal,
            confirmAction: ({ action, reason }) => approvalGate.request({ action, reason }),
            logActivity
          });
          if (mySeq !== turnSeq) return;
          getTrajectoryLog()?.record({
            source: "routine",
            mode: state.executionMode,
            tool: matched.name || "routine",
            summary: rRes.reply,
            elapsedMs: Date.now() - startedAt,
            ok: rRes.ok !== false,
            verified: rRes.ok !== false
          });
          recordSessionAction("routine", rRes.reply, rRes.ok !== false);
          broadcast("transcript:assistant", { text: rRes.reply, finished: true });
          broadcast("transcript:turn-complete");
          return;
        }
      }

      const fast = parseLocalIntent(clean, { sessionContext: state.sessionContext });
      if (fast) {
        const startedAt = Date.now();
        const fRes = await executeParsedIntent(fast, {
          nativeBridge: getNativeBridge(),
          browserBridge: getBrowserBridge(),
          contextMemory: getContextMemory(),
          sessionContext: state.sessionContext,
          clipboard,
          shell,
          executionMode: state.executionMode,
          clearAnnotations: () => overlayController.clearAllScreenAnnotations(),
          annotateScreen: (action) => overlayController.handleAnnotateAction(action),
          stopContinuousScroll: () => overlayController.stopContinuousScroll(),
          setWindowMode,
          stopSession,
          quitApp,
          requestApproval: ({ action, reason }) => approvalGate.request({ action, reason }),
          logActivity
        });
        if (mySeq !== turnSeq) return;
        getTrajectoryLog()?.record({
          source: "local",
          mode: state.executionMode,
          tool: fast.kind,
          summary: fRes.reply,
          elapsedMs: Date.now() - startedAt,
          ok: fRes.ok !== false,
          verified: fRes.verified !== false
        });
        recordSessionAction(fast.kind, fRes.reply, fRes.ok !== false, { verified: fRes.verified !== false });
        broadcast("transcript:assistant", { text: fRes.reply, finished: true });
        broadcast("transcript:turn-complete");
        return;
      }

      const [preferences, memoryContext, plannerApiKey, geminiApiKey] = await Promise.all([
        mem ? mem.getPreferences().catch(() => ({})) : Promise.resolve({}),
        mem ? mem.formatForSystemPrompt().catch(() => "") : Promise.resolve(""),
        keyStore.readOptionalKey(PLANNER_KEY_FILE).catch(() => ""),
        keyStore.readOptionalKey(KEY_FILE).catch(() => "")
      ]);
      if (mySeq !== turnSeq || myAbort.signal.aborted) return;
      const mcpTools = await getMcpClient()?.listTools().catch(() => []) || [];
      const mcpToolsBrief = mcpTools.slice(0, 12).map((t) => `${t.server}/${t.name}`).join(", ");
      let sessionContextSummary = "";
      try {
        const cs = state.sessionContext?.getState?.();
        const parts = [];
        if (cs?.activeTab?.title) parts.push(`Aktif sekme: ${cs.activeTab.title}`);
        if (cs?.activeDocument?.title) parts.push(`Belge: ${cs.activeDocument.title}`);
        if (cs?.media) parts.push(`Medya: ${cs.media.paused ? "duraklatıldı" : "çalıyor"}, ${Math.floor(cs.media.currentTime || 0)}s, ${cs.media.playbackRate || 1}x`);
        if (Array.isArray(cs?.annotations) && cs.annotations.length > 0) parts.push(`İşaretler: ${cs.annotations.length}`);
        sessionContextSummary = parts.join(" · ");
      } catch {}

      const bridge = getNativeBridge();
      const turnSecrets = [state.activeApiKey, plannerApiKey, geminiApiKey].filter(Boolean);
      startHealthTimer();
      const res = await runByomCuaTurn({
        utterance: clean,
        captureFrame: () => capturePrimaryScreen({ maxWidth: 1024, quality: 65, grid: true }),
        captureRegion: bridge && typeof bridge.capture === "function"
          ? async (roi) => {
            const shot = await bridge.capture({
              mode: "region",
              x: roi.x, y: roi.y, w: roi.width, h: roi.height,
              maxWidth: 768, quality: 78, grid: 1,
              gridX1: 0, gridY1: 0, gridX2: 1000, gridY2: 1000
            });
            return { jpegBase64: shot?.jpegBase64 || shot?.data || "" };
          }
          : undefined,
        getUiaTree: bridge && typeof bridge.getUiaTree === "function"
          ? (opts) => bridge.getUiaTree(opts)
          : undefined,
        executeAction: (action, ctx) => executeByomAction(action, { ...ctx, secrets: turnSecrets, signal: myAbort.signal }),
        preferences,
        plannerApiKey,
        geminiApiKey,
        memoryContext,
        sessionContextSummary,
        mcpToolsBrief,
        connectionMonitor,
        trajectoryLog: getTrajectoryLog(),
        signal: myAbort.signal,
        onChecklist: (items) => {
          if (mySeq === turnSeq) broadcast("task:steps", { items });
        },
        onStep: ({ step, action, provider, model }) => {
          logActivity({ kind: "byom_cua", summary: `Adım ${step} (${provider}/${model}): ${summarizeAction(action)}` });
        }
      });
      if (mySeq !== turnSeq || myAbort.signal.aborted || res?.aborted) return;
      recordSessionAction("byom_cua", res.reply, res.ok !== false, { verified: res.verified !== false });
      broadcast("transcript:assistant", { text: res.reply, finished: true });
      broadcast("transcript:turn-complete");
    } catch (error) {
      if (mySeq !== turnSeq || myAbort.signal.aborted) return;
      const msg = keyStore.publicError(error);
      logActivity({ kind: "error", summary: "Yerel CUA hatası", detail: msg });
      broadcast("transcript:assistant", { text: `Hata: ${msg}`, finished: true });
      broadcast("transcript:turn-complete");
    } finally {
      if (mySeq === turnSeq) {
        clearHealthTimer();
        connectionMonitor.finishRequest();
        busy = false;
        turnAbortController = null;
      }
    }
  }

  return Object.freeze({
    isActive: () => active,
    async start() {
      if (active) return { connected: true, mode: "local-stt-byom" };
      active = true;
      lastSttWarningKey = "";
      lastSttWarningAt = 0;
      collector.reset();
      state.computerControlEnabled = true;
      broadcast("computer:control-state", { enabled: true });

      const mem = getContextMemory();
      const [prefs, plannerApiKey, geminiApiKey] = await Promise.all([
        mem ? mem.getPreferences().catch(() => ({})) : Promise.resolve({}),
        keyStore.readOptionalKey(PLANNER_KEY_FILE).catch(() => ""),
        keyStore.readOptionalKey(KEY_FILE).catch(() => "")
      ]);
      const backends = detectLocalSttBackends({
        binaryOverride: prefs.localSttBinary || "",
        modelOverride: prefs.localSttModel || "",
        endpointOverride: prefs.localSttEndpoint || ""
      });
      const sttReady = hasReadyLocalSttBackend(backends);
      const llmTarget = resolveByomVisionTarget({ preferences: prefs, plannerApiKey, geminiApiKey });

      if (!llmTarget) {
        broadcast("app:notice", {
          message: "Yerel/harici model seçilmemiş. Ayarlar > Sağlayıcılar'dan Ollama, LM Studio, llama.cpp, OpenAI veya Claude seç."
        });
      }
      if (!sttReady) {
        lastSttWarningKey = `${prefs.localSttEngine || "auto"}|${prefs.localSttBinary || ""}|${prefs.localSttModel || ""}|${prefs.localSttEndpoint || ""}`;
        lastSttWarningAt = Date.now();
        broadcast("app:notice", {
          message: "Yerel ses tanıma henüz kurulu değil (Whisper CLI + GGML .bin model veya yerel HTTP STT gerekli). Şimdilik alttaki kutudan yazarak yerel modeli hemen kullanabilirsin."
        });
        setState("connected", "Yerel CUA hazır (sesli giriş için Yerel STT ayarla · yazılı komut aktif).");
      } else {
        setState("connected", "Yerel STT + Model-Bağımsız CUA dinliyor.");
      }
      return { connected: true, mode: "local-stt-byom", sttReady, hasModel: Boolean(llmTarget) };
    },
    async stop(reason = "Yerel sesli oturum durduruldu.") {
      if (!active) return { stopped: true };
      active = false;
      turnSeq++;
      clearHealthTimer();
      connectionMonitor.stopLocally();
      turnAbortController?.abort();
      collector.reset();
      state.computerControlEnabled = false;
      broadcast("computer:control-state", { enabled: false });
      broadcast("task:steps", { items: [] });
      setState("idle", reason);
      return { stopped: true };
    },
    onAudioChunk(payload) {
      if (!active || !(payload instanceof Uint8Array)) return;
      collector.push(payload);
    },
    async onVadEvent({ speaking }) {
      if (!active) return;
      if (speaking) {
        collector.start();
        return;
      }
      const wavBuffer = collector.finish();
      if (!wavBuffer) return;
      const mem = getContextMemory();
      const prefs = mem ? await mem.getPreferences().catch(() => ({})) : {};
      const sttConfigKey = `${prefs.localSttEngine || "auto"}|${prefs.localSttBinary || ""}|${prefs.localSttModel || ""}|${prefs.localSttEndpoint || ""}`;
      try {
        const stt = await transcribeAudioBuffer({
          wavBuffer,
          engine: prefs.localSttEngine || "auto",
          binaryPath: prefs.localSttBinary || "",
          modelPath: prefs.localSttModel || "",
          endpoint: prefs.localSttEndpoint || "",
          language: "tr"
        });
        if (stt.fallbackFrom && lastSttWarningKey !== `fb:${sttConfigKey}`) {
          lastSttWarningKey = `fb:${sttConfigKey}`;
          lastSttWarningAt = Date.now();
          broadcast("app:notice", { message: `${stt.fallbackFrom} hazır değil; yerel STT otomatik olarak ${stt.engine} motoruna geçti.` });
        }
        if (stt.ok && stt.text) {
          logActivity({ kind: "stt", summary: `Yerel STT (${stt.engine}, ${stt.elapsedMs}ms)`, detail: stt.text.slice(0, 120) });
          await processUtterance(stt.text, { heardMeta: { engine: stt.engine, elapsedMs: stt.elapsedMs } });
        }
      } catch (error) {
        const now = Date.now();
        if (lastSttWarningKey !== sttConfigKey || now - lastSttWarningAt > 30_000) {
          lastSttWarningKey = sttConfigKey;
          lastSttWarningAt = now;
          broadcast("app:notice", { message: `Yerel ses tanıma hatası: ${keyStore.publicError(error)}` });
        }
      }
    },
    sendText(text) {
      if (!active) throw new Error("Yerel CUA oturumu açık değil.");
      void processUtterance(text, { skipUserBroadcast: true });
      return { sent: true };
    }
  });
}

module.exports = { createLocalVoiceSession };
