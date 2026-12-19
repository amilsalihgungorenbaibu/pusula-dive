const { chatWithProvider } = require("./planner-provider.cjs");

const DEFAULT_ESCALATION_MODELS = Object.freeze({
  gemini: "gemini-2.5-pro",
  anthropic: "claude-sonnet-4-20250514",
  openai: "gpt-4.1",
  deepseek: "deepseek-reasoner",
  openrouter: "anthropic/claude-sonnet-4"
});

function resolveEscalationTarget({ preferences = {}, plannerApiKey = "", geminiApiKey = "" } = {}) {
  if (preferences.escalationEnabled === false) return null;

  const explicitProvider = typeof preferences.escalationProvider === "string" ? preferences.escalationProvider.trim() : "";
  const explicitModel = typeof preferences.escalationModel === "string" ? preferences.escalationModel.trim() : "";
  if (explicitProvider && explicitProvider !== "none") {
    const apiKey = explicitProvider === "gemini" ? (plannerApiKey || geminiApiKey) : plannerApiKey;
    return {
      provider: explicitProvider,
      model: explicitModel || DEFAULT_ESCALATION_MODELS[explicitProvider] || undefined,
      baseUrl: preferences.plannerBaseUrl || "",
      apiKey
    };
  }

  const plannerProvider = typeof preferences.plannerProvider === "string" ? preferences.plannerProvider.trim() : "none";
  if (plannerProvider && plannerProvider !== "none") {
    const apiKey = plannerProvider === "gemini" ? (plannerApiKey || geminiApiKey) : plannerApiKey;
    return {
      provider: plannerProvider,
      model: explicitModel || preferences.plannerModel || DEFAULT_ESCALATION_MODELS[plannerProvider] || undefined,
      baseUrl: preferences.plannerBaseUrl || "",
      apiKey
    };
  }

  if (geminiApiKey) {
    return {
      provider: "gemini",
      model: explicitModel || DEFAULT_ESCALATION_MODELS.gemini,
      baseUrl: "",
      apiKey: geminiApiKey
    };
  }
  return null;
}

function createEscalationTracker({ consecutiveNoChangeThreshold = 2, cooldownMs = 15_000, now = () => Date.now() } = {}) {
  let noChangeStreak = 0;
  let lastEscalatedAt = 0;

  return Object.freeze({
    recordOutcome({ changed, actionType }) {
      if (["observe_desktop", "inspect_window", "inspect_region", "list_windows", "annotate_screen", "mcp_list_tools"].includes(actionType)) {
        return { shouldEscalate: false, streak: noChangeStreak };
      }
      if (changed === false) {
        noChangeStreak++;
      } else {
        noChangeStreak = 0;
      }
      const ts = now();
      const ready = noChangeStreak >= consecutiveNoChangeThreshold && (ts - lastEscalatedAt >= cooldownMs);
      return { shouldEscalate: ready, streak: noChangeStreak };
    },
    canEscalateNow() {
      return now() - lastEscalatedAt >= cooldownMs;
    },
    markEscalated() {
      lastEscalatedAt = now();
      noChangeStreak = 0;
    },
    reset() {
      noChangeStreak = 0;
      lastEscalatedAt = 0;
    },
    getStreak: () => noChangeStreak
  });
}

async function escalateStuckAction({
  reason,
  failedActionSummary,
  activeWindow,
  recentActions = [],
  screenshotBase64 = "",
  preferences = {},
  plannerApiKey = "",
  geminiApiKey = "",
  fetchImpl = fetch,
  timeoutMs = 18_000
} = {}) {
  const target = resolveEscalationTarget({ preferences, plannerApiKey, geminiApiKey });
  if (!target) return null;

  const winText = activeWindow
    ? `${activeWindow.processName || ""} — ${activeWindow.title || ""}`.trim()
    : "bilinmiyor";
  const recentText = recentActions.slice(-4).map((a) => `- ${a}`).join("\n");
  const prompt = [
    `Durum: Pusula Dive hızlı modeli bir adımda takıldı (${reason || "ekran değişmedi"}).`,
    `Başarısız adım: ${failedActionSummary || "bilinmiyor"}`,
    `Aktif pencere: ${winText}`,
    recentText ? `Son adımlar:\n${recentText}` : "",
    "Ekran görüntüsüne (varsa) ve bağlama bakarak en fazla 3 kısa maddeyle somut kurtarma önerisi ver: hangi alternatif araç (uia_find_and_act, inspect_window, inspect_region, press_key, run_command veya düzeltilmiş 0..1000 koordinat) kullanılmalı?"
  ].filter(Boolean).join("\n");

  const res = await chatWithProvider(
    {
      provider: target.provider,
      model: target.model,
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      systemPrompt: "Sen Pusula Dive masaüstü ajanının üst seviye görsel kurtarma danışmanısın (Deep Model Escalation). Çok kısa, net, uygulanabilir Türkçe yönlendirme ver.",
      userPrompt: prompt,
      ...(screenshotBase64 ? { imageBase64: screenshotBase64 } : {}),
      temperature: 0.1,
      maxTokens: 320,
      timeoutMs
    },
    { fetchImpl }
  );
  return {
    provider: res.provider,
    model: res.model,
    guidance: res.content
  };
}

module.exports = {
  DEFAULT_ESCALATION_MODELS,
  createEscalationTracker,
  escalateStuckAction,
  resolveEscalationTarget
};
