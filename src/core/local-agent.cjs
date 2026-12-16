const { parseLocalIntent } = require("./local-intent.cjs");
const { chatWithProvider } = require("./planner-provider.cjs");
const { openWindowsApp } = require("./windows-apps.cjs");
const { executeClipboardAction, listOpenWindows, manageWindow } = require("./system-tools.cjs");
const { executeFileAction } = require("./file-tools.cjs");
const { checkModePolicy } = require("./execution-guard.cjs");
const { findAndAct } = require("./uia-find.cjs");

async function collectLocalCommandContext(deps) {
  const parts = [];
  try {
    if (deps?.nativeBridge?.getActiveWindow) {
      const win = await deps.nativeBridge.getActiveWindow();
      if (win?.title) parts.push(`Aktif pencere: ${win.title}`);
    }
  } catch {}
  try {
    if (deps?.contextMemory?.listFacts) {
      const facts = await deps.contextMemory.listFacts();
      for (const fact of facts.slice(-5)) {
        parts.push(`${fact.key}: ${fact.value}`);
      }
    }
  } catch {}
  return parts.join(" · ");
}

function isReadOnlyIntent(intent) {
  if (!intent) return true;
  if (["datetime", "calculate", "list_windows"].includes(intent.kind)) return true;
  if (intent.kind === "system_control" && ["volume_get", "system_info"].includes(intent.args?.action)) return true;
  if (intent.kind === "browser_tabs" && intent.args?.action === "list") return true;
  if (intent.kind === "clipboard_action" && intent.args?.action === "read") return true;
  if (intent.kind === "file_action" && ["list", "read", "search", "info"].includes(intent.args?.action)) return true;
  if (intent.kind === "remember_context" && intent.args?.action === "list") return true;
  return false;
}

function getTurkishDateTime(now = new Date()) {
  const time = new Intl.DateTimeFormat("tr-TR", { hour: "2-digit", minute: "2-digit" }).format(now);
  const date = new Intl.DateTimeFormat("tr-TR", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now);
  return { time, date, summary: `Saat ${time}, ${date}.` };
}

function formatSystemInfo(info) {
  const parts = [];
  if (typeof info.volume === "number" && info.volume >= 0) {
    parts.push(info.muted ? `Ses kapalı (%${info.volume})` : `Ses %${info.volume}`);
  }
  if (typeof info.batteryPercent === "number" && info.batteryPercent >= 0) {
    parts.push(`Pil %${info.batteryPercent}${info.acOnline ? " (şarjda)" : ""}`);
  }
  if (typeof info.memoryLoadPercent === "number") {
    const usedGb = info.totalRamMb && info.availRamMb
      ? `${((info.totalRamMb - info.availRamMb) / 1024).toFixed(1)}/${(info.totalRamMb / 1024).toFixed(1)} GB`
      : `%${info.memoryLoadPercent}`;
    parts.push(`RAM ${usedGb} (%${info.memoryLoadPercent})`);
  }
  if (info.activeWindow?.title) {
    parts.push(`Aktif pencere: ${info.activeWindow.title}`);
  }
  return parts.join(" · ") || "Sistem bilgisi alındı.";
}

async function executeParsedIntent(intent, deps) {
  const {
    nativeBridge,
    contextMemory,
    clipboard,
    shell,
    executionMode = "background",
    secrets = [],
    requestApproval,
    logActivity
  } = deps;

  if (executionMode === "guide" && !isReadOnlyIntent(intent)) {
    const policy = checkModePolicy("guide", { type: intent.kind, ...(intent.args || {}) });
    if (!policy.allowed) {
      logActivity?.({ kind: "guide", tool: intent.kind, summary: intent.label, detail: policy.message });
      return { ok: true, dryRun: true, reply: `Kılavuz önizleme (uygulanmadı): ${intent.label}` };
    }
  }

  logActivity?.({ kind: "cursor_free", tool: intent.kind, summary: intent.label });

  const needsApproval = Boolean(
    intent.consequential ||
    (intent.kind === "manage_window" && intent.args?.action === "close") ||
    (intent.kind === "file_action" && intent.args?.action === "trash")
  );
  if (needsApproval && typeof requestApproval === "function") {
    const action = { type: intent.kind, ...(intent.args || {}) };
    if (action.target === undefined && intent.label) action.target = intent.label;
    const approved = await requestApproval({
      action,
      reason: `Güvenlik onayı: ${intent.label}`
    });
    if (!approved) {
      logActivity?.({ kind: "denied", tool: intent.kind, summary: intent.label, detail: "Kullanıcı onaylamadı." });
      return { ok: false, cancelled: true, reply: `İşlem iptal edildi: ${intent.label}.` };
    }
  }

  switch (intent.kind) {
    case "datetime": {
      const dt = getTurkishDateTime();
      return { ok: true, data: dt, reply: dt.summary };
    }
    case "calculate":
      return { ok: true, data: { value: intent.value }, reply: `${intent.expression} = ${intent.value}` };

    case "lock_screen": {
      if (!nativeBridge?.isAvailable()) return { ok: false, reply: "Yerel C motoru hazır değil." };
      await nativeBridge.systemControl({ action: "lock_screen" });
      return { ok: true, reply: "Oturum kilitlendi." };
    }

    case "system_control": {
      if (!nativeBridge?.isAvailable()) return { ok: false, reply: "Ses ve sistem kontrolü için yerel C motoru gerekli." };
      const normalizedArgs = { ...intent.args };
      if (normalizedArgs.action === "volume_change") normalizedArgs.action = "volume_delta";
      const res = await nativeBridge.systemControl(normalizedArgs);
      if (normalizedArgs.action === "system_info") {
        return { ok: true, data: res, reply: formatSystemInfo(res) };
      }
      if (normalizedArgs.action === "volume_get") {
        return { ok: true, data: res, reply: res.muted ? `Ses kapalı (%${res.volume}).` : `Ses seviyesi %${res.volume}.` };
      }
      if (normalizedArgs.action === "volume_set" || normalizedArgs.action === "volume_delta") {
        return { ok: true, data: res, reply: `Ses seviyesi %${res.volume} olarak ayarlandı.` };
      }
      if (normalizedArgs.action === "volume_mute") {
        return { ok: true, data: res, reply: res.muted ? "Ses kapatıldı." : "Ses yeniden açıldı." };
      }
      return { ok: true, data: res, reply: `${intent.label} uygulandı.` };
    }

    case "browser_tabs": {
      if (!nativeBridge?.isAvailable()) return { ok: false, reply: "Sekme kontrolü için yerel C motoru gerekli." };
      let res;
      try {
        res = await nativeBridge.browserTabs(intent.args);
      } catch (err) {
        if (/taray[ıi]c[ıi]/i.test(err?.message || "")) {
          return { ok: true, data: { tabs: [] }, reply: "Açık tarayıcı penceresi bulunamadı." };
        }
        throw err;
      }
      if (intent.args.action === "list") {
        const titles = (res.tabs || []).slice(0, 8).map((t, i) => `${i + 1}. ${t.title}`).join(" · ");
        return { ok: true, data: res, reply: titles ? `Açık sekmeler (${res.tabs.length}): ${titles}` : "Açık tarayıcı sekmesi bulunamadı." };
      }
      if (intent.args.action === "close_matching") {
        return { ok: true, data: res, reply: res.closedCount ? `${res.closedCount} sekme kapatıldı.` : "Eşleşen sekme bulunamadı." };
      }
      return { ok: true, data: res, reply: `${intent.label} tamamlandı.` };
    }

    case "scroll_window": {
      if (!nativeBridge?.isAvailable()) return { ok: false, reply: "İmleçsiz kaydırma için yerel C motoru gerekli." };
      const res = await nativeBridge.scrollWindow(intent.args);
      return { ok: true, data: res, reply: intent.args.direction === "up" ? "Yukarı kaydırıldı." : "Aşağı kaydırıldı." };
    }

    case "uia_find_and_act": {
      if (!nativeBridge?.isAvailable()) return { ok: false, reply: "İmleçsiz tıklama için yerel C motoru gerekli." };
      const res = await findAndAct(nativeBridge, intent.args);
      return { ok: true, data: res, reply: `"${res.name || intent.args.query}" öğesi çalıştırıldı.` };
    }

    case "list_windows": {
      const windows = await listOpenWindows({ nativeBridge: nativeBridge?.isAvailable() ? nativeBridge : undefined });
      const top = windows.slice(0, 8).map((w) => w.title || w.processName).join(" · ");
      return { ok: true, data: windows, reply: top ? `Açık pencereler (${windows.length}): ${top}` : "Açık pencere bulunamadı." };
    }

    case "manage_window": {
      const res = await manageWindow({
        ...intent.args,
        nativeBridge: nativeBridge?.isAvailable() ? nativeBridge : undefined
      });
      return { ok: true, data: res, reply: `"${res.title || intent.args.target}" penceresi güncellendi.` };
    }

    case "clipboard_action": {
      const res = executeClipboardAction(intent.args, clipboard);
      if (intent.args.action === "read") {
        return { ok: true, data: res, reply: res.text ? `Pano: ${res.text.slice(0, 300)}` : "Pano şu an boş." };
      }
      return { ok: true, data: res, reply: "Metin panoya kopyalandı." };
    }

    case "file_action": {
      const res = await executeFileAction(intent.args, {
        openPath: shell?.openPath ? (p) => shell.openPath(p) : undefined,
        trashItem: shell?.trashItem ? (p) => shell.trashItem(p) : undefined,
        secrets
      });
      if (intent.args.action === "list") {
        const list = res.items || [];
        const items = list.slice(0, 12).map((e) => (e.type === "dir" ? `${e.name}/` : e.name)).join(", ");
        const extra = (res.total || list.length) > 12 ? ` (+${(res.total || list.length) - 12})` : "";
        return { ok: true, data: res, reply: items ? `${res.path} (${res.total ?? list.length} öğe): ${items}${extra}` : `${res.path} klasörü boş.` };
      }
      if (intent.args.action === "search") {
        const list = res.results || [];
        const matches = list.slice(0, 10).map((m) => m.name).join(", ");
        return { ok: true, data: res, reply: matches ? `Bulunanlar (${list.length}): ${matches}` : "Eşleşen dosya bulunamadı." };
      }
      if (intent.args.action === "read") {
        const preview = (res.content || "").slice(0, 500);
        return { ok: true, data: res, reply: preview ? `${res.path}:\n${preview}${res.content.length > 500 ? "…" : ""}` : `${res.path} dosyası boş.` };
      }
      if (intent.args.action === "info") {
        return { ok: true, data: res, reply: `${res.path} (${res.type === "dir" ? "klasör" : `${res.size} bayt`})` };
      }
      if (intent.args.action === "open") {
        return { ok: true, data: res, reply: `${res.path} açıldı.` };
      }
      if (intent.args.action === "trash") {
        return { ok: true, data: res, reply: `${res.path} Geri Dönüşüm Kutusu'na taşındı.` };
      }
      if (intent.args.action === "write" || intent.args.action === "append") {
        return { ok: true, data: res, reply: `${res.path} güncellendi (${res.bytes} bayt).` };
      }
      return { ok: true, data: res, reply: "Dosya işlemi tamamlandı." };
    }

    case "open_url": {
      const url = intent.args.url;
      if (!/^https:\/\//i.test(url)) return { ok: false, reply: "Yalnızca HTTPS adresleri açılabilir." };
      if (!shell?.openExternal) return { ok: false, reply: "Tarayıcı açıcı kullanılamıyor." };
      await shell.openExternal(url);
      return { ok: true, data: { url }, reply: `${url} tarayıcıda açıldı.` };
    }

    case "open_application": {
      const res = await openWindowsApp(intent.args.name, { canProceed: () => true });
      return { ok: true, data: res, reply: `${res.name} açıldı.` };
    }

    case "remember_context": {
      if (!contextMemory) return { ok: false, reply: "Hafıza modülü hazır değil." };
      if (intent.args.action === "save") {
        const res = await contextMemory.remember(intent.args.key, intent.args.value);
        return { ok: true, data: res, reply: `Kaydedildi: ${res.key} → ${res.value}` };
      }
      const facts = await contextMemory.listFacts();
      const summary = facts.slice(-8).map((f) => `${f.key}: ${f.value}`).join(" · ");
      return { ok: true, data: facts, reply: summary || "Kayıtlı bağlam notu bulunmuyor." };
    }

    default:
      return { ok: false, reply: "Bu hızlı eylem desteklenmiyor." };
  }
}

async function runWithConfiguredLlm(text, { preferences, plannerApiKey, geminiApiKey, memoryContext = "", contextSummary = "", fetchImpl = fetch } = {}) {
  let provider = preferences?.plannerProvider || "none";
  let apiKey = plannerApiKey || "";
  let model = preferences?.plannerModel;
  let baseUrl = preferences?.plannerBaseUrl;

  if (provider === "none") {
    if (!geminiApiKey) return null;
    provider = "gemini";
    apiKey = geminiApiKey;
    model = undefined;
    baseUrl = undefined;
  } else if (provider === "gemini" && !apiKey && geminiApiKey) {
    apiKey = geminiApiKey;
  }

  const systemPrompt = [
    "Sen Mürşid adlı Windows masaüstü yardımcısın.",
    "Doğal, net ve kısa Türkçe yanıt ver.",
    "Kullanıcının cümlesindeki bağlamı (aktif pencere, son eylemler, hafıza) dikkate al; hedefi doğru seç.",
    "Belirsiz istekte ikinci en güvenilir yolu seç; yanlış eylem yerine iptal et ve sor.",
    "Aynı eylem tekrar geldiyse ilk kararı uygula; yeni onay isteme.",
    "Kullanıcı bir Windows işlemi istiyorsa yalnızca geçerli tek bir JSON nesnesi döndür (ek metin yazma):",
    "{\"intent\":{\"kind\":\"...\",\"args\":{...}},\"reply\":\"Kısa açıklama\"}",
    "Desteklenen kind ve args biçimleri:",
    "- open_application: {\"name\":\"Chrome|Ayarlar|...\"}",
    "- open_url: {\"url\":\"https://...\"}",
    "- system_control: {\"action\":\"volume_get|volume_set|volume_delta|volume_mute|media_play_pause|media_next|media_prev|system_info\",\"value\":0-100,\"delta\":-100..100,\"mute\":true|false}",
    "- browser_tabs: {\"action\":\"list|activate|close|close_matching|back|forward|reload|new_tab\",\"index\":1,\"query\":\"...\"}",
    "- file_action: {\"action\":\"list|read|write|append|search|info|open|trash\",\"path\":\"Masaüstü|İndirilenler|Belgeler|...\",\"content\":\"...\",\"query\":\"...\"}",
    "- manage_window: {\"action\":\"focus|minimize|maximize|restore|close\",\"target\":\"...\"}",
    "- list_windows: {}",
    "- clipboard_action: {\"action\":\"read|write\",\"text\":\"...\"}",
    "- scroll_window: {\"direction\":\"up|down\",\"steps\":4,\"mode\":\"large\"}",
    "- uia_find_and_act: {\"query\":\"...\",\"action\":\"invoke|set_value|focus\",\"text\":\"...\"}",
    "- remember_context: {\"action\":\"save|list\",\"key\":\"...\",\"value\":\"...\"}",
    "Doğrudan yanıtlanabilecek bilgi/sohbet sorularında düz Türkçe metin dön.",
    memoryContext,
    contextSummary
  ].filter(Boolean).join("\n");

  return chatWithProvider(
    {
      provider,
      model,
      baseUrl,
      apiKey,
      systemPrompt,
      userPrompt: text,
      temperature: 0.15,
      maxTokens: 600,
      timeoutMs: 15_000
    },
    { fetchImpl }
  );
}

async function runLocalCommand(text, deps = {}) {
  const clean = String(text || "").trim();
  if (!clean) throw new Error("Komut boş olamaz.");

  // Instant <1ms fast-path (DeskDive-inspired zero-LLM direct commands)
  const fastIntent = parseLocalIntent(clean);
  if (fastIntent) {
    const result = await executeParsedIntent(fastIntent, deps);
    return {
      source: "local_fast",
      intent: fastIntent.kind,
      ...result
    };
  }

  // Fallback to configured BYOM API or primary Gemini API key
  const prefs = deps.preferences || {};
  const hasProvider = (prefs.plannerProvider && prefs.plannerProvider !== "none") || Boolean(deps.geminiApiKey);
  if (hasProvider) {
    try {
      const llm = await runWithConfiguredLlm(clean, {
        preferences: prefs,
        plannerApiKey: deps.plannerApiKey,
        geminiApiKey: deps.geminiApiKey,
        memoryContext: deps.memoryContext || "",
        contextSummary: await collectLocalCommandContext(deps),
        fetchImpl: deps.fetchImpl
      });
      if (llm) {
        if (/"intent"\s*:\s*\{/.test(llm.content)) {
          const start = llm.content.indexOf("{");
          const end = llm.content.lastIndexOf("}");
          const parsed = JSON.parse(llm.content.slice(start, end + 1));
          if (parsed?.intent?.kind) {
            const execRes = await executeParsedIntent({
              kind: parsed.intent.kind,
              args: parsed.intent.args || {},
              label: parsed.reply || parsed.intent.kind,
              confidence: 0.85
            }, deps);
            return { source: `llm:${llm.provider}`, ...execRes };
          }
          throw new Error("Model geçerli bir işlem belirtmedi.");
        }
        return { ok: true, source: `llm:${llm.provider}`, reply: llm.content };
      }
    } catch (error) {
      let message = error instanceof SyntaxError ? "Modelin yanıtı işlenemedi." : error.message;
      for (const secret of deps.secrets || []) {
        if (secret) message = message.split(secret).join("[gizli anahtar]");
      }
      deps.logActivity?.({ kind: "error", summary: "Komut çalıştırılamadı", detail: message });
      return {
        ok: false,
        source: "llm_error",
        reply: message
      };
    }
  }

  return {
    ok: false,
    source: "local_unmatched",
    reply: "Bu istek için Gemini Live görüşmesini başlat veya Ayarlar'dan bir API anahtarı ekle."
  };
}

module.exports = {
  executeParsedIntent,
  formatSystemInfo,
  getTurkishDateTime,
  runLocalCommand
};
