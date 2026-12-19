const http = require("node:http");
const https = require("node:https");

const KEEP_ALIVE_HTTP_AGENT = new http.Agent({ keepAlive: true, keepAliveMsecs: 15_000, maxSockets: 8 });
const KEEP_ALIVE_HTTPS_AGENT = new https.Agent({ keepAlive: true, keepAliveMsecs: 15_000, maxSockets: 8 });

const LOCAL_MODEL_PRESETS = Object.freeze([
  Object.freeze({
    id: "swooplet-omni-2b",
    label: "Swooplet-Omni-2B (1.4 GB · Hızlı Yerel)",
    provider: "llamacpp",
    baseUrl: "http://127.0.0.1:8080/v1/chat/completions",
    model: "Swooplet-Omni-2B",
    hfRepo: "kareemgameel/Swooplet-Omni-2B"
  }),
  Object.freeze({
    id: "qwen25-vl-7b",
    label: "Qwen2.5-VL 7B (Ollama)",
    provider: "ollama",
    baseUrl: "http://127.0.0.1:11434/v1/chat/completions",
    model: "qwen2.5vl:7b",
    hfRepo: ""
  }),
  Object.freeze({
    id: "qwen35-4b-llamacpp",
    label: "Qwen3.5-4B (llama.cpp)",
    provider: "llamacpp",
    baseUrl: "http://127.0.0.1:8080/v1/chat/completions",
    model: "Qwen3.5-4B",
    hfRepo: "unsloth/Qwen3.5-4B-GGUF"
  })
]);

const PROVIDER_PRESETS = Object.freeze({
  none: Object.freeze({ label: "Varsayılan (Gemini)", group: "cloud", requiresKey: false }),
  gemini: Object.freeze({
    label: "Google Gemini (Flash/Pro)",
    group: "cloud",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    defaultModel: "gemini-2.5-flash",
    requiresKey: true,
    supportsJsonMode: true
  }),
  openai: Object.freeze({
    label: "OpenAI",
    group: "cloud",
    baseUrl: "https://api.openai.com/v1/chat/completions",
    defaultModel: "gpt-4.1-mini",
    requiresKey: true,
    supportsJsonMode: true
  }),
  anthropic: Object.freeze({
    label: "Anthropic (Claude)",
    group: "cloud",
    baseUrl: "https://api.anthropic.com/v1/messages",
    defaultModel: "claude-sonnet-4-20250514",
    requiresKey: true,
    wireFormat: "anthropic"
  }),
  deepseek: Object.freeze({
    label: "DeepSeek",
    group: "cloud",
    baseUrl: "https://api.deepseek.com/v1/chat/completions",
    defaultModel: "deepseek-chat",
    requiresKey: true,
    supportsJsonMode: true
  }),
  openrouter: Object.freeze({
    label: "OpenRouter",
    group: "cloud",
    baseUrl: "https://openrouter.ai/api/v1/chat/completions",
    defaultModel: "google/gemini-2.5-flash",
    requiresKey: true,
    supportsJsonMode: true
  }),
  groq: Object.freeze({
    label: "Groq",
    group: "cloud",
    baseUrl: "https://api.groq.com/openai/v1/chat/completions",
    defaultModel: "llama-3.3-70b-versatile",
    requiresKey: true,
    supportsJsonMode: true
  }),
  mistral: Object.freeze({
    label: "Mistral AI",
    group: "cloud",
    baseUrl: "https://api.mistral.ai/v1/chat/completions",
    defaultModel: "mistral-small-latest",
    requiresKey: true,
    supportsJsonMode: true
  }),
  xai: Object.freeze({
    label: "xAI (Grok)",
    group: "cloud",
    baseUrl: "https://api.x.ai/v1/chat/completions",
    defaultModel: "grok-3-mini",
    requiresKey: true,
    supportsJsonMode: true
  }),
  cohere: Object.freeze({
    label: "Cohere",
    group: "cloud",
    baseUrl: "https://api.cohere.ai/compatibility/v1/chat/completions",
    defaultModel: "command-r-plus-08-2024",
    requiresKey: true
  }),
  ollama: Object.freeze({
    label: "Ollama (Yerel)",
    group: "local",
    baseUrl: "http://127.0.0.1:11434/v1/chat/completions",
    defaultModel: "qwen2.5:7b",
    requiresKey: false,
    isLocal: true,
    supportsJsonMode: true
  }),
  lmstudio: Object.freeze({
    label: "LM Studio (Yerel)",
    group: "local",
    baseUrl: "http://127.0.0.1:1234/v1/chat/completions",
    defaultModel: "local-model",
    requiresKey: false,
    isLocal: true
  }),
  llamacpp: Object.freeze({
    label: "llama.cpp Server (Yerel)",
    group: "local",
    baseUrl: "http://127.0.0.1:8080/v1/chat/completions",
    defaultModel: "local-model",
    requiresKey: false,
    isLocal: true
  }),
  jan: Object.freeze({
    label: "Jan (Yerel)",
    group: "local",
    baseUrl: "http://127.0.0.1:1337/v1/chat/completions",
    defaultModel: "local-model",
    requiresKey: false,
    isLocal: true
  }),
  vllm: Object.freeze({
    label: "vLLM (Yerel)",
    group: "local",
    baseUrl: "http://127.0.0.1:8000/v1/chat/completions",
    defaultModel: "local-model",
    requiresKey: false,
    isLocal: true
  }),
  together: Object.freeze({
    label: "Together AI",
    group: "other",
    baseUrl: "https://api.together.xyz/v1/chat/completions",
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    requiresKey: true,
    supportsJsonMode: true
  }),
  fireworks: Object.freeze({
    label: "Fireworks AI",
    group: "other",
    baseUrl: "https://api.fireworks.ai/inference/v1/chat/completions",
    defaultModel: "accounts/fireworks/models/llama-v3p3-70b-instruct",
    requiresKey: true,
    supportsJsonMode: true
  }),
  perplexity: Object.freeze({
    label: "Perplexity",
    group: "other",
    baseUrl: "https://api.perplexity.ai/chat/completions",
    defaultModel: "sonar",
    requiresKey: true
  }),
  cerebras: Object.freeze({
    label: "Cerebras",
    group: "other",
    baseUrl: "https://api.cerebras.ai/v1/chat/completions",
    defaultModel: "llama-3.3-70b",
    requiresKey: true,
    supportsJsonMode: true
  }),
  github: Object.freeze({
    label: "GitHub Models",
    group: "other",
    baseUrl: "https://models.inference.ai.azure.com/chat/completions",
    defaultModel: "gpt-4o-mini",
    requiresKey: true,
    supportsJsonMode: true
  }),
  custom: Object.freeze({
    label: "Özel OpenAI-Uyumlu API",
    group: "other",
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
    supportsJsonMode: Boolean(preset.supportsJsonMode),
    endpoint: parsed.href,
    model: (typeof model === "string" && model.trim()) ? model.trim() : preset.defaultModel,
    apiKey: apiKey ? String(apiKey).trim() : ""
  };
}

function scanBalancedJsonObject(str) {
  if (typeof str !== "string" || !str) return null;
  for (let i = 0; i < str.length; i++) {
    if (str[i] !== "{") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < str.length; j++) {
      const ch = str[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === "\"") inString = false;
        continue;
      }
      if (ch === "\"") {
        inString = true;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(str.slice(i, j + 1));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              return parsed;
            }
          } catch {}
          break;
        }
      }
    }
  }
  return null;
}

function extractJsonObject(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const direct = JSON.parse(trimmed);
      if (direct && typeof direct === "object" && !Array.isArray(direct)) return direct;
    } catch {}
  }
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match;
  while ((match = fenceRe.exec(trimmed)) !== null) {
    const candidate = scanBalancedJsonObject(match[1].trim());
    if (candidate) return candidate;
  }
  return scanBalancedJsonObject(trimmed);
}

function normalizeChatMessages({ messages, userPrompt, wireFormat }) {
  const out = [];
  if (Array.isArray(messages) && messages.length > 0) {
    for (const item of messages) {
      if (!item || (item.role !== "user" && item.role !== "assistant")) continue;
      if (typeof item.content !== "string") continue;
      const clean = item.content.trim();
      if (!clean) continue;
      if (clean.length > 4000) throw new Error("İstek metni boş veya fazla uzun.");
      out.push({ role: item.role, content: clean });
    }
    if (typeof userPrompt === "string" && userPrompt.trim()) {
      if (userPrompt.length > 4000) throw new Error("İstek metni boş veya fazla uzun.");
      out.push({ role: "user", content: userPrompt.trim() });
    }
  } else {
    if (typeof userPrompt !== "string" || !userPrompt.trim() || userPrompt.length > 4000) {
      throw new Error("İstek metni boş veya fazla uzun.");
    }
    out.push({ role: "user", content: userPrompt.trim() });
  }

  let totalChars = 0;
  for (const m of out) totalChars += m.content.length;
  if (out.length === 0 || totalChars > 16000) {
    throw new Error("İstek metni boş veya fazla uzun.");
  }

  if (wireFormat === "anthropic") {
    const merged = [];
    for (const m of out) {
      if (merged.length === 0 && m.role !== "user") continue;
      if (merged.length > 0 && merged[merged.length - 1].role === m.role) {
        merged[merged.length - 1] = {
          role: m.role,
          content: `${merged[merged.length - 1].content}\n${m.content}`
        };
      } else {
        merged.push(m);
      }
    }
    if (merged.length === 0) throw new Error("İstek metni boş veya fazla uzun.");
    return merged;
  }
  return out;
}

async function postWithKeepAlive(endpoint, headers, bodyStr, signal, { stream = false } = {}) {
  const url = new URL(endpoint);
  const isHttps = url.protocol === "https:";
  const transport = isHttps ? https : http;
  const agent = isHttps ? KEEP_ALIVE_HTTPS_AGENT : KEEP_ALIVE_HTTP_AGENT;

  return new Promise((resolve, reject) => {
    const req = transport.request(
      url,
      {
        method: "POST",
        agent,
        headers: {
          ...headers,
          Connection: "keep-alive",
          "Content-Length": Buffer.byteLength(bodyStr, "utf8")
        },
        signal
      },
      (res) => {
        if (stream) {
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode || 0,
            nodeStream: res,
            async json() {
              const chunks = [];
              for await (const chunk of res) chunks.push(chunk);
              return JSON.parse(Buffer.concat(chunks).toString("utf8"));
            }
          });
          return;
        }
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode || 0,
            async json() { return JSON.parse(text); },
            async text() { return text; }
          });
        });
        res.on("error", reject);
      }
    );
    req.setNoDelay(true);
    req.on("error", reject);
    req.write(bodyStr);
    req.end();
  });
}

function combineSignals(signalA, timeoutMs) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!signalA) return timeoutSignal;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signalA, timeoutSignal]);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signalA.aborted || timeoutSignal.aborted) {
    controller.abort();
    return controller.signal;
  }
  signalA.addEventListener("abort", onAbort, { once: true });
  timeoutSignal.addEventListener("abort", onAbort, { once: true });
  return controller.signal;
}

async function consumeSseStream(res, { wireFormat, onStreamText, onFirstJsonObject }) {
  let fullText = "";
  let lineBuf = "";
  let firedJson = false;

  function handleLine(rawLine) {
    const line = rawLine.trim();
    if (!line || !line.startsWith("data:")) return;
    const dataStr = line.slice(5).trim();
    if (!dataStr || dataStr === "[DONE]") return;
    let payload;
    try { payload = JSON.parse(dataStr); } catch { return; }
    let delta = "";
    if (wireFormat === "anthropic") {
      if (payload?.type === "content_block_delta" && payload?.delta?.type === "text_delta") {
        delta = payload.delta.text || "";
      }
    } else {
      delta = payload?.choices?.[0]?.delta?.content || "";
    }
    if (!delta) return;
    fullText += delta;
    if (typeof onStreamText === "function") onStreamText(delta, fullText);
    if (!firedJson && typeof onFirstJsonObject === "function" && fullText.includes("}")) {
      const candidate = extractJsonObject(fullText);
      if (candidate) {
        firedJson = true;
        onFirstJsonObject(candidate);
      }
    }
  }

  const streamSource = res.nodeStream || res.body;
  if (!streamSource) return "";
  const decoder = new TextDecoder("utf-8");
  for await (const chunk of streamSource) {
    const str = typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    lineBuf += str;
    const lines = lineBuf.split(/\r?\n/);
    lineBuf = lines.pop() || "";
    for (const ln of lines) handleLine(ln);
  }
  if (lineBuf.trim()) handleLine(lineBuf);
  return fullText;
}

async function chatWithProvider(
  {
    provider,
    model,
    baseUrl,
    apiKey,
    systemPrompt,
    userPrompt,
    messages,
    imageBase64,
    imageMimeType = "image/jpeg",
    jsonMode = false,
    temperature = 0.1,
    maxTokens = 900,
    timeoutMs = 25_000,
    signal,
    stream = false,
    disableReasoning = false,
    onStreamText,
    onFirstJsonObject
  },
  { fetchImpl = fetch } = {}
) {
  const cfg = resolveProviderConfig({ provider, model, baseUrl, apiKey });
  if (!cfg.enabled) {
    throw new Error("Harici model sağlayıcısı kapalı. Ayarlar bölümünden bir model seçebilirsin.");
  }
  const chatMessages = normalizeChatMessages({ messages, userPrompt, wireFormat: cfg.wireFormat });
  const hasImage = typeof imageBase64 === "string" && imageBase64.length > 32;
  const finalMessages = chatMessages.map((m, idx) => {
    if (!hasImage || idx !== chatMessages.length - 1 || m.role !== "user") return m;
    if (cfg.wireFormat === "anthropic") {
      return {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: imageMimeType, data: imageBase64 } },
          { type: "text", text: m.content }
        ]
      };
    }
    return {
      role: "user",
      content: [
        { type: "text", text: m.content },
        { type: "image_url", image_url: { url: `data:${imageMimeType};base64,${imageBase64}` } }
      ]
    };
  });

  const headers = { "Content-Type": "application/json" };
  const isLocalPreset = Boolean(PROVIDER_PRESETS[cfg.provider]?.isLocal);
  const useStream = Boolean(stream);
  let body;
  if (cfg.wireFormat === "anthropic") {
    if (cfg.apiKey) headers["x-api-key"] = cfg.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    body = {
      model: cfg.model,
      max_tokens: maxTokens,
      temperature,
      ...(useStream ? { stream: true } : {}),
      ...(systemPrompt ? { system: systemPrompt } : {}),
      messages: finalMessages
    };
  } else {
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    body = {
      model: cfg.model,
      temperature,
      max_tokens: maxTokens,
      ...(useStream ? { stream: true } : {}),
      ...(jsonMode && cfg.supportsJsonMode ? { response_format: { type: "json_object" } } : {}),
      ...(disableReasoning && isLocalPreset ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      messages: [
        ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
        ...finalMessages
      ]
    };
  }

  const reqSignal = combineSignals(signal, timeoutMs);
  const bodyStr = JSON.stringify(body);
  const res = fetchImpl === fetch
    ? await postWithKeepAlive(cfg.endpoint, headers, bodyStr, reqSignal, { stream: useStream })
    : await fetchImpl(cfg.endpoint, { method: "POST", headers, body: bodyStr, signal: reqSignal });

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

  let answer;
  if (useStream && (res.nodeStream || res.body)) {
    answer = await consumeSseStream(res, { wireFormat: cfg.wireFormat, onStreamText, onFirstJsonObject });
  } else {
    const json = await res.json();
    answer = cfg.wireFormat === "anthropic"
      ? (Array.isArray(json?.content) ? json.content.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : "")
      : json?.choices?.[0]?.message?.content;
  }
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
      systemPrompt: "Sen Pusula Dive masaüstü asistanının arka plan teknik planlayıcısısın. Kısa, kesin, hatasız Windows PowerShell/CMD komutları veya adım listesi üret. Türkçe yanıt ver.",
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
    },
    {
      provider: "jan",
      label: "Jan",
      url: "http://127.0.0.1:1337/v1/models",
      parse: (json) => (Array.isArray(json?.data) ? json.data.map((m) => m.id).filter(Boolean) : [])
    },
    {
      provider: "vllm",
      label: "vLLM",
      url: "http://127.0.0.1:8000/v1/models",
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
  LOCAL_MODEL_PRESETS,
  PROVIDER_PRESETS,
  askPlanner,
  chatWithProvider,
  discoverLocalLlms,
  extractJsonObject,
  resolveProviderConfig
};
