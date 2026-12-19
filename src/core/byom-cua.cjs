const { chatWithProvider, extractJsonObject } = require("./planner-provider.cjs");
const { normalizeComputerToolCall, classifyActionRisk } = require("./computer-actions.cjs");
const { createEscalationTracker, escalateStuckAction } = require("./model-escalation.cjs");
const { verificationClaimGate } = require("./claim-gate.cjs");
const { createContextCompactor } = require("./context-compactor.cjs");
const { createAxDiffer } = require("./ax-differ.cjs");
const { computeRoiCrop, mapRoiPointToFullNorm } = require("./frame-settle.cjs");
const { evaluateStructuralRisk, isDraftPrivacyPrompt } = require("./risk-policy.cjs");

const BYOM_CUA_SYSTEM_PROMPT = [
  "Sen Pusula Dive adlı Türkçe Windows masaüstü görsel ajanısın.",
  "Ekrandaki 0..1000 sarı cetveli ve yeşil fare imlecini kullanarak görevi adım adım tamamla.",
  "Her turda SADECE geçerli tek bir JSON nesnesi döndür (ek açıklama yazma):",
  "1) Eylem gerekliyse: {\"done\":false,\"call\":{\"name\":\"<tool>\",\"args\":{...}},\"note\":\"Kısa Türkçe durum\",\"risk\":\"opsiyonel: send|delete|pay|close-unsaved|password|overwrite|install|share\"}",
  "2) Görev tamamlandıysa veya sadece bilgi verilecekse: {\"done\":true,\"reply\":\"Kısa Türkçe yanıt\"}",
  "Kullanılabilir araçlar: uia_find_and_act, uia_action, click_at, drag_mouse, type_text, press_key, scroll, open_application, open_url, manage_window, list_windows, browser_tabs, media_control, system_control, file_action, run_command, annotate_screen, inspect_window, inspect_region, remember_context, observe_desktop, ask_choice, stop_conversation, mcp_list_tools, mcp_call_tool.",
  "Kurallar: media_control verified:false derse hız/süre uygulandı deme; lock_screen ve sleep onaysız çalışır; yalnızca yeniden başlatma, kapatma, hazırda bekletme ve yıkıcı işlemler onay ister; 'kendini kapat' stop_conversation çağırır.",
  "Kurallar: Parola/şifre/ödeme bilgisi yazma; kullanıcı açıkça 'gönder' demedikçe submit:true verme; ekran değişmiyorsa aynı noktaya körü körüne basma, farklı yöntem seç."
].join("\n");

const EXPLICIT_OPEN_RE = /^(?:l[üu]tfen\s+)?(?:[\p{L}0-9 ._-]{1,30}\s+(?:a[çc]|ba[şs]lat|g[öo]ster)|open\s+[\p{L}0-9 ._-]{1,30})$/iu;

function resolveByomVisionTarget({ preferences = {}, plannerApiKey = "", geminiApiKey = "" } = {}) {
  const provider = preferences.plannerProvider && preferences.plannerProvider !== "none"
    ? preferences.plannerProvider
    : (geminiApiKey ? "gemini" : "none");
  if (provider === "none") return null;
  const apiKey = provider === "gemini" ? (plannerApiKey || geminiApiKey) : (plannerApiKey || "");
  return {
    provider,
    model: preferences.plannerProvider && preferences.plannerProvider !== "none" ? preferences.plannerModel : undefined,
    baseUrl: preferences.plannerBaseUrl || "",
    apiKey
  };
}

async function runByomCuaTurn({
  utterance,
  captureFrame,
  captureRegion,
  getUiaTree,
  executeAction,
  preferences = {},
  plannerApiKey = "",
  geminiApiKey = "",
  memoryContext = "",
  sessionContextSummary = "",
  mcpToolsBrief = "",
  connectionMonitor,
  trajectoryLog,
  signal,
  onStep = () => {},
  onChecklist = () => {},
  maxSteps = 8,
  fetchImpl = fetch
} = {}) {
  const cleanUtterance = String(utterance || "").trim();
  if (!cleanUtterance) return { ok: false, reply: "Boş komut." };

  const target = resolveByomVisionTarget({ preferences, plannerApiKey, geminiApiKey });
  if (!target) {
    return {
      ok: false,
      reply: "Model-bağımsız sesli mod için Ayarlar'dan bir sağlayıcı (Claude, OpenAI, Gemini, Ollama veya llama.cpp) seçmelisin."
    };
  }

  const history = [];
  const checklist = [];
  const compactor = createContextCompactor();
  const axDiffer = createAxDiffer();
  const escalationTracker = createEscalationTracker();
  const skipScreenForDraft = preferences.draftPrivacySkipScreen !== false && isDraftPrivacyPrompt(cleanUtterance);
  const useStream = Boolean(preferences.streamingActionsEnabled);
  const disableReasoning = preferences.disableReasoningFast !== false;
  const useRoiRefine = preferences.roiRefineEnabled !== false && typeof captureRegion === "function";
  let extraGuidance = "";
  let lastOutcome = null;

  for (let step = 1; step <= maxSteps; step++) {
    if (signal?.aborted) {
      return { ok: false, aborted: true, steps: step - 1, reply: "Durduruldu.", checklist };
    }
    const stepStartedAt = Date.now();
    const skipStaleOnFirstLaunch = step === 1 && EXPLICIT_OPEN_RE.test(cleanUtterance);
    const frame = (skipScreenForDraft || skipStaleOnFirstLaunch)
      ? null
      : await captureFrame();
    if (signal?.aborted) {
      return { ok: false, aborted: true, steps: step - 1, reply: "Durduruldu.", checklist };
    }
    const activeWin = frame?.activeWindow
      ? `${frame.activeWindow.processName || ""} — ${frame.activeWindow.title || ""}`.trim()
      : "bilinmiyor";

    let axBlock = "";
    if (!skipScreenForDraft && !skipStaleOnFirstLaunch && typeof getUiaTree === "function") {
      try {
        const tree = await getUiaTree({ hwnd: frame?.activeWindow?.hwnd || 0, maxElements: 50 });
        if (Array.isArray(tree?.elements) && tree.elements.length > 0) {
          const diff = axDiffer.render({
            elements: tree.elements,
            windowKey: `${frame?.activeWindow?.hwnd || 0}|${frame?.activeWindow?.title || ""}`
          });
          axBlock = diff.isDelta
            ? `UIA değişimleri:\n${diff.body}`
            : `UIA öğeleri:\n${diff.body}`;
        }
      } catch {}
    }

    const compacted = compactor.formatForPrompt(history);
    const userPrompt = [
      `Kullanıcı isteği: ${cleanUtterance}`,
      skipScreenForDraft ? "Gizlilik modu: Ekran görüntüsü paylaşılmadı; yalnızca kullanıcı metniyle taslak üret." : `Aktif pencere: ${activeWin}`,
      sessionContextSummary ? `Oturum bağlamı: ${sessionContextSummary}` : "",
      axBlock ? axBlock.slice(0, 1400) : "",
      compacted.text,
      mcpToolsBrief ? `Bağlı MCP araçları: ${mcpToolsBrief}` : "",
      extraGuidance ? `Üst model kurtarma önerisi:\n${extraGuidance}` : "",
      `Adım ${step}/${maxSteps}. Sıradaki tek adımı veya tamamlandıysa sonucu JSON döndür.`
    ].filter(Boolean).join("\n");
    extraGuidance = "";

    connectionMonitor?.beginRequest(`Adım ${step}/${maxSteps}`);
    let res;
    try {
      res = await chatWithProvider(
        {
          provider: target.provider,
          model: target.model,
          baseUrl: target.baseUrl,
          apiKey: target.apiKey,
          systemPrompt: memoryContext ? `${BYOM_CUA_SYSTEM_PROMPT}\n\n${memoryContext}` : BYOM_CUA_SYSTEM_PROMPT,
          userPrompt,
          imageBase64: skipScreenForDraft ? "" : (frame?.jpegBase64 || ""),
          jsonMode: true,
          temperature: 0.1,
          maxTokens: 700,
          timeoutMs: 30_000,
          signal,
          stream: useStream,
          disableReasoning
        },
        { fetchImpl }
      );
      connectionMonitor?.heartbeat();
    } catch (error) {
      if (signal?.aborted) {
        connectionMonitor?.stopLocally();
        return { ok: false, aborted: true, steps: step - 1, reply: "Durduruldu.", checklist };
      }
      connectionMonitor?.markOffline(error?.message || "Model yanıt vermedi.");
      throw error;
    }

    let parsed = extractJsonObject(res.content);
    if (!parsed) {
      connectionMonitor?.finishRequest();
      const gated = verificationClaimGate(res.content, lastOutcome);
      const verified = gated === res.content && (lastOutcome ? (lastOutcome.ok !== false && lastOutcome.verified !== false) : true);
      return { ok: verified, verified, steps: step - 1, provider: res.provider, model: res.model, reply: gated, checklist };
    }
    if (parsed.done === true || !parsed.call?.name) {
      connectionMonitor?.finishRequest();
      const rawReply = String(parsed.reply || parsed.note || "Tamamlandı.").trim();
      const gated = verificationClaimGate(rawReply, lastOutcome);
      const verified = gated === rawReply && (lastOutcome ? (lastOutcome.ok !== false && lastOutcome.verified !== false) : true);
      return {
        ok: verified,
        verified,
        steps: step - 1,
        provider: res.provider,
        model: res.model,
        reply: gated,
        checklist
      };
    }

    let action;
    try {
      action = normalizeComputerToolCall({ name: parsed.call.name, args: parsed.call.args || {} });
    } catch (error) {
      history.push({ summary: `Geçersiz araç (${parsed.call.name}): ${error.message}`, app: frame?.activeWindow?.processName || "" });
      continue;
    }

    if (useRoiRefine && frame?.screenSize && action.type === "click" && parsed.refine === true && !signal?.aborted) {
      try {
        const roi = computeRoiCrop({
          normX: action.x,
          normY: action.y,
          frameWidth: frame.screenSize.width,
          frameHeight: frame.screenSize.height
        });
        const roiFrame = await captureRegion(roi);
        if (roiFrame?.jpegBase64 && !signal?.aborted) {
          const roiRes = await chatWithProvider(
            {
              provider: target.provider,
              model: target.model,
              baseUrl: target.baseUrl,
              apiKey: target.apiKey,
              systemPrompt: "Kırpılmış 1:1 bölge görüntüsünde hedef noktanın yerel 0..1000 koordinatını döndür: {\"x\":500,\"y\":500}",
              userPrompt: `Hedef: ${action.target || action.purpose || cleanUtterance}`,
              imageBase64: roiFrame.jpegBase64,
              jsonMode: true,
              temperature: 0,
              maxTokens: 120,
              timeoutMs: 12_000,
              signal,
              disableReasoning
            },
            { fetchImpl }
          );
          const roiPt = extractJsonObject(roiRes.content);
          if (roiPt && Number.isFinite(roiPt.x) && Number.isFinite(roiPt.y)) {
            const refined = mapRoiPointToFullNorm(roiPt.x, roiPt.y, roi);
            action = { ...action, x: refined.x, y: refined.y };
          }
        }
      } catch {}
    }

    const baseRisk = classifyActionRisk(action);
    const riskVerdict = evaluateStructuralRisk({
      action,
      declaredRisk: typeof parsed.risk === "string" ? parsed.risk : "",
      activeWindow: frame?.activeWindow,
      baseRisk
    });

    const checklistItem = {
      step,
      label: String(parsed.note || action.target || action.type).slice(0, 72),
      status: "running"
    };
    checklist.push(checklistItem);
    onChecklist(checklist.map((c) => ({ ...c })));
    onStep({ step, action, note: parsed.note || "", provider: res.provider, model: res.model, risk: riskVerdict.riskKind });

    let execResult;
    try {
      execResult = await executeAction(action, { frame, step, riskVerdict });
    } catch (error) {
      execResult = { ok: false, message: error?.message || "Araç çalıştırılamadı." };
    }
    const elapsedMs = Math.max(0, Date.now() - stepStartedAt);
    if (execResult?.cancelled || execResult?.aborted) {
      connectionMonitor?.stopLocally();
      checklistItem.status = "cancelled";
      onChecklist(checklist.map((c) => ({ ...c })));
      trajectoryLog?.record({
        source: "byom",
        mode: preferences.executionMode || "auto",
        tool: action.type,
        summary: parsed.note || action.target || action.type,
        provider: res.provider,
        model: res.model,
        elapsedMs,
        ok: false,
        verified: false,
        risk: riskVerdict.riskKind,
        note: execResult?.message || "İptal edildi."
      });
      return {
        ok: false,
        aborted: Boolean(execResult?.aborted),
        cancelled: Boolean(execResult?.cancelled),
        steps: step,
        reply: execResult?.message || "İşlem durduruldu.",
        checklist
      };
    }

    const stepOk = execResult?.ok !== false;
    const stepVerified = stepOk && execResult?.verified !== false && execResult?.result?.verified !== false &&
      !(execResult?.screenChanged === false && ["click", "drag", "type_text", "press_key", "uia_find_and_act", "uia_action", "browser_tabs"].includes(action.type));
    lastOutcome = { at: Date.now(), ok: stepOk, verified: stepVerified, tool: action.type };
    checklistItem.status = !stepOk ? "failed" : (stepVerified ? "done" : "warn");
    onChecklist(checklist.map((c) => ({ ...c })));

    const noteText = !stepOk
      ? `HATA: ${execResult.message || execResult?.result?.error || "başarısız"}`
      : (!stepVerified
        ? (execResult?.result?.note || execResult?.result?.error || "doğrulanamadı / ekran değişmedi")
        : (execResult?.result?.summary || execResult?.summary || "uygulandı"));
    const summaryLine = `${action.type} (${action.target || action.purpose || ""}) -> ${noteText}`;
    history.push({ summary: summaryLine, app: frame?.activeWindow?.processName || "" });
    trajectoryLog?.record({
      source: "byom",
      mode: preferences.executionMode || "auto",
      tool: action.type,
      summary: summaryLine,
      provider: res.provider,
      model: res.model,
      elapsedMs,
      ok: stepOk,
      verified: stepVerified,
      screenChanged: execResult?.screenChanged,
      risk: riskVerdict.riskKind,
      note: noteText
    });

    const escState = escalationTracker.recordOutcome({ changed: execResult?.screenChanged, actionType: action.type });
    if (escState.shouldEscalate && preferences.escalationEnabled !== false) {
      try {
        const fresh = skipScreenForDraft ? null : await captureFrame();
        const esc = await escalateStuckAction({
          reason: "Art arda ekran değişmedi",
          failedActionSummary: summaryLine,
          activeWindow: fresh?.activeWindow || frame?.activeWindow,
          recentActions: history.map((h) => h.summary),
          screenshotBase64: fresh?.jpegBase64 || "",
          preferences,
          plannerApiKey,
          geminiApiKey,
          fetchImpl
        });
        if (esc?.guidance) {
          escalationTracker.markEscalated();
          extraGuidance = esc.guidance;
        }
      } catch {}
    }
  }

  connectionMonitor?.finishRequest();
  return {
    ok: false,
    steps: maxSteps,
    reply: `Görev ${maxSteps} adımda tamamlanamadı; son durumu ekrandan kontrol edebilirsin.`,
    checklist
  };
}

module.exports = {
  BYOM_CUA_SYSTEM_PROMPT,
  resolveByomVisionTarget,
  runByomCuaTurn
};
