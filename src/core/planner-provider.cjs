const PROVIDER_PRESETS = Object.freeze({
  none: Object.freeze({ label: "Varsayılan (Gemini)", requiresKey: false }),
  gemini: Object.freeze({
    label: "Google Gemini (Flash/Pro)",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    defaultModel: "gemini-2.5-flash",
    requiresKey: true
  }),
  openai: Object.freeze({
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1/chat/completions",
    defaultModel: "gpt-4.1-mini",
    requiresKey: true
  }),
  anthropic: Object.freeze({
    label: "Anthropic (Claude)",
    baseUrl: "https://api.anthropic.com/v1/messages",
    defaultModel: "claude-sonnet-4-20250514",
    requiresKey: true,
    wireFormat: "anthropic"
  }),
  deepseek: Object.freeze({
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1/chat/completions",
    defaultModel: "deepseek-chat",
    requiresKey: true
  }),
  openrouter: Object.freeze({
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1/chat/completions",
    defaultModel: "google/gemini-2.5-flash",
    requiresKey: true
  }),
  ollama: Object.freeze({
    label: "Ollama (Yerel)",
    baseUrl: "http://127.0.0.1:11434/v1/chat/completions",
    defaultModel: "qwen2.5:7b",
    requiresKey: false,
    isLocal: true
  }),
  lmstudio: Object.freeze({
    label: "LM Studio (Yerel)",
    baseUrl: "http://127.0.0.1:1234/v1/chat/completions",
    defaultModel: "local-model",
    requiresKey: false,
    isLocal: true
  }),
  llamacpp: Object.freeze({
    label: "llama.cpp Server (Yerel)",
    baseUrl: "http://127.0.0.1:8080/v1/chat/completions",
    defaultModel: "local-model",
    requiresKey: false,
    isLocal: true
  }),
  custom: Object.freeze({
    label: "Özel OpenAI-Uyumlu API",
    baseUrl: "",
    defaultModel: "gpt-4.1-mini",
    requiresKey: false
  })
});

function resolveProviderConfig({ provider = "none", model, baseUrl, apiKey } = {}) {
  if (!Object.hasOwn(PROVIDER_PRESETS, provider)) {
    throw new Error(`Desteklenmeyen model sağlayıcısı: ${provider}`);
  }
  const preset = PROVIDER_PRESETS[provider];
  if (provider === "none") return { enabled: false, provider };

  const endpoint = (typeof baseUrl === "string" && baseUrl.trim()) ? baseUrl.trim() : preset.baseUrl;
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new Error("Model uç nokta adresi geçersiz.");
  }
  const isLocal = ["127.0.0.1", "localhost"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(isLocal && parsed.protocol === "http:")) {
    throw new Error("Uzak model adresleri HTTPS olmalı (yerel adresler hariç).");
  }
  if (preset.requiresKey && (!apiKey || !String(apiKey).trim())) {
    throw new Error(`${preset.label} için API anahtarı gerekli.`);
  }

  return {
    enabled: true,
    provider,
    wireFormat: preset.wireFormat || "openai",
    endpoint: parsed.href,
    model: (typeof model === "string" && model.trim()) ? model.trim() : preset.defaultModel,
    apiKey: apiKey ? String(apiKey).trim() : ""
  };
}

async function chatWithProvider(
  { provider, model, baseUrl, apiKey, systemPrompt, userPrompt, temperature = 0.1, maxTokens = 900, timeoutMs = 25_000 },
  { fetchImpl = fetch } = {}
) {
  const cfg = resolveProviderConfig({ provider, model, baseUrl, apiKey });
  if (!cfg.enabled) {
    throw new Error("Harici model sağlayıcısı kapalı. Ayarlar bölümünden bir model seçebilirsin.");
  }
  if (typeof userPrompt !== "string" || !userPrompt.trim() || userPrompt.length > 4000) {
    throw new Error("İstek metni boş veya fazla uzun.");
  }

  const headers = { "Content-Type": "application/json" };
  let body;
  if (cfg.wireFormat === "anthropic") {
    if (cfg.apiKey) headers["x-api-key"] = cfg.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    body = {
      model: cfg.model,
      max_tokens: maxTokens,
      temperature,
      ...(systemPrompt ? { system: systemPrompt } : {}),
      messages: [{ role: "user", content: userPrompt.trim() }]
    };
  } else {
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    body = {
      model: cfg.model,
      temperature,
      max_tokens: maxTokens,
      messages: [
        ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
        { role: "user", content: userPrompt.trim() }
      ]
    };
  }

  const res = await fetchImpl(cfg.endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    let detail = "";
    try {
      const errBody = await res.json();
      const msg = errBody?.error?.message || errBody?.message || "";
      if (typeof msg === "string" && msg.trim()) {
        detail = `: ${msg.trim().slice(0, 160).replace(/AIza[0-9A-Za-z_-]{20,}|\bsk-[A-Za-z0-9_-]{20,}/g, "[gizli]")}`;
      }
    } catch {}
    throw new Error(`Model yanıt hatası (${cfg.provider}, HTTP ${res.status})${detail}`);
  }
  const json = await res.json();
  const answer = cfg.wireFormat === "anthropic"
    ? (Array.isArray(json?.content) ? json.content.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : "")
    : json?.choices?.[0]?.message?.content;
  if (typeof answer !== "string" || !answer.trim()) {
    throw new Error("Model boş yanıt döndürdü.");
  }
  return {
    provider: cfg.provider,
    model: cfg.model,
    content: answer.trim().slice(0, 4000)
  };
}

async function askPlanner(
  { provider, model, baseUrl, apiKey, task, context = "", timeoutMs = 25_000 },
  { fetchImpl = fetch } = {}
) {
  if (typeof task !== "string" || !task.trim() || task.length > 4000) {
    throw new Error("Planlayıcı görevi boş veya fazla uzun.");
  }
  const res = await chatWithProvider(
    {
      provider,
      model,
      baseUrl,
      apiKey,
      systemPrompt: "Sen Mürşid masaüstü asistanının arka plan teknik planlayıcısısın. Kısa, kesin, hatasız Windows PowerShell/CMD komutları veya adım listesi üret. Türkçe yanıt ver.",
      userPrompt: context ? `Bağlam:\n${context.slice(0, 2000)}\n\nGörev:\n${task.trim()}` : task.trim(),
      temperature: 0.1,
      maxTokens: 900,
      timeoutMs
    },
    { fetchImpl }
  );
  return {
    provider: res.provider,
    model: res.model,
    plan: res.content
  };
}

async function discoverLocalLlms({ fetchImpl = fetch, timeoutMs = 900 } = {}) {
  const found = [];
  const probes = [
    {
      provider: "ollama",
      label: "Ollama",
      url: "http://127.0.0.1:11434/api/tags",
      parse: (json) => (Array.isArray(json?.models) ? json.models.map((m) => m.name).filter(Boolean) : [])
    },
    {
      provider: "lmstudio",
      label: "LM Studio",
      url: "http://127.0.0.1:1234/v1/models",
      parse: (json) => (Array.isArray(json?.data) ? json.data.map((m) => m.id).filter(Boolean) : [])
    },
    {
      provider: "llamacpp",
      label: "llama.cpp",
      url: "http://127.0.0.1:8080/v1/models",
      parse: (json) => (Array.isArray(json?.data) ? json.data.map((m) => m.id).filter(Boolean) : [])
    }
  ];
  await Promise.all(probes.map(async (p) => {
    try {
      const res = await fetchImpl(p.url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) return;
      const json = await res.json();
      found.push({ provider: p.provider, label: p.label, models: p.parse(json).slice(0, 20) });
    } catch {}
  }));
  return found;
}

module.exports = {
  PROVIDER_PRESETS,
  askPlanner,
  chatWithProvider,
  discoverLocalLlms,
  resolveProviderConfig
};
