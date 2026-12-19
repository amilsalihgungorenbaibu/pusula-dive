const { parseLocalIntent } = require("./local-intent.cjs");
const { executeRoutine } = require("./routines.cjs");
const { chatWithProvider, extractJsonObject } = require("./planner-provider.cjs");
const { openWindowsApp } = require("./windows-apps.cjs");
const { controlBrightness, executeClipboardAction, isSelfPusulaTarget, listOpenWindows, manageWindow, matchAllWindows } = require("./system-tools.cjs");
const { executeFileAction } = require("./file-tools.cjs");
const { checkModePolicy } = require("./execution-guard.cjs");
const { findAndAct } = require("./uia-find.cjs");

const MAX_HISTORY_TURNS = 6;
const MAX_HISTORY_CHARS = 3000;
const MAX_TURN_USER_CHARS = 400;
const MAX_TURN_ASSISTANT_CHARS = 600;

function redactHistoryText(value, secrets = []) {
  let text = String(value || "").trim();
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join("[gizli anahtar]");
  }
  return text.replace(/AIza[0-9A-Za-z_-]{20,}|\bsk-[A-Za-z0-9_-]{20,}/g, "[gizli anahtar]");
}

function createLocalConversationHistory({ maxTurns = MAX_HISTORY_TURNS, maxChars = MAX_HISTORY_CHARS } = {}) {
  let turns = [];

  function totalChars() {
    return turns.reduce((sum, t) => sum + t.user.length + t.assistant.length, 0);
  }

  function trim() {
    if (turns.length > maxTurns) turns = turns.slice(-maxTurns);
    while (turns.length > 1 && totalChars() > maxChars) {
      turns.shift();
    }
    if (turns.length === 1 && totalChars() > maxChars) {
      const t = turns[0];
      const userBudget = Math.min(t.user.length, Math.floor(maxChars * 0.4));
      const assistantBudget = Math.max(0, maxChars - userBudget);
      turns[0] = {
        user: t.user.slice(0, userBudget),
        assistant: t.assistant.slice(0, assistantBudget)
      };
    }
  }

  return Object.freeze({
    record(userText, assistantText, { secrets = [] } = {}) {
      const user = redactHistoryText(userText, secrets).slice(0, MAX_TURN_USER_CHARS);
      const assistant = redactHistoryText(assistantText, secrets).slice(0, MAX_TURN_ASSISTANT_CHARS);
      if (!user || !assistant) return;
      turns.push({ user, assistant });
      trim();
    },
    toMessages() {
      const out = [];
      for (const t of turns) {
        out.push({ role: "user", content: t.user });
        out.push({ role: "assistant", content: t.assistant });
      }
      return out;
    },
    getTurns() {
      return turns.map((t) => ({ ...t }));
    },
    clear() {
      turns = [];
    },
    size() {
      return turns.length;
    },
    charCount() {
      return totalChars();
    }
  });
}

const defaultConversationHistory = createLocalConversationHistory();

function clearLocalConversationHistory() {
  defaultConversationHistory.clear();
}

function getLocalConversationHistory() {
  return defaultConversationHistory.getTurns();
}

async function collectLocalCommandContext(deps) {
  const parts = [];
  try {
    if (deps?.nativeBridge?.getActiveWindow) {
      const win = await deps.nativeBridge.getActiveWindow();
      if (win?.title) parts.push(`Aktif pencere: ${win.title}`);
    }
  } catch {}
  try {
    if (deps?.nativeBridge?.listWindows) {
      const wins = await listOpenWindows({ nativeBridge: deps.nativeBridge });
      if (wins.length > 0) {
        parts.push(`Açık pencereler: ${wins.slice(0, 8).map((w) => w.title).filter(Boolean).join(", ")}`);
      }
    }
  } catch {}
  try {
    const recent = Array.isArray(deps?.recentActions)
      ? deps.recentActions.slice(-4)
      : (deps?.contextMemory?.getRecent ? await deps.contextMemory.getRecent(4) : []);
    if (recent.length > 0) {
      parts.push(`Son eylemler: ${recent.map((r) => r.summary || r.tool).filter(Boolean).join(" -> ")}`);
    }
  } catch {}
  try {
    const ctxState = deps?.sessionContext?.getState?.();
    if (ctxState?.activeTab?.title) parts.push(`Aktif sekme: ${ctxState.activeTab.title}`);
    if (ctxState?.activeDocument?.title) parts.push(`Belge: ${ctxState.activeDocument.title}`);
    if (ctxState?.media) {
      parts.push(`Medya: ${ctxState.media.paused ? "duraklatıldı" : "çalıyor"} ${formatMediaClock(ctxState.media.currentTime)} ${ctxState.media.playbackRate || 1}x`);
    }
    if (Array.isArray(ctxState?.annotations) && ctxState.annotations.length > 0) {
      parts.push(`İşaretler: ${ctxState.annotations.length}`);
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

function formatMediaClock(seconds) {
  const total = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : 0;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function isReadOnlyIntent(intent) {
  if (!intent) return true;
  if (["datetime", "calculate", "list_windows", "clear_annotations", "stop_continuous_scroll"].includes(intent.kind)) return true;
  if (intent.kind === "system_control" && ["volume_get", "brightness_get", "system_info"].includes(intent.args?.action)) return true;
  if (intent.kind === "media_control" && ["get_state", "get_time"].includes(intent.args?.action)) return true;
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

  const getBrowserBridge = () => deps.browserBridge || (typeof deps.getBrowserBridge === "function" ? deps.getBrowserBridge() : undefined);

  switch (intent.kind) {
    case "media_control": {
      const action = intent.args?.action;
      const browserBridge = getBrowserBridge();
      if (browserBridge?.isConnected?.()) {
        const res = await browserBridge.execute("media", {
          action,
          ...(intent.args.rate !== undefined ? { rate: intent.args.rate } : {}),
          ...(intent.args.seconds !== undefined ? { seconds: intent.args.seconds } : {})
        });
        const ok = res?.ok !== false;
        const verified = ok && res?.verified !== false;
        let reply;
        if (!ok) {
          reply = `Medya işlemi yapılamadı: ${res?.error || "bilinmeyen hata"}`;
        } else if (action === "set_rate") {
          const applied = Number(res?.appliedRate ?? res?.playbackRate);
          reply = verified && Number.isFinite(applied)
            ? `Oynatma hızı ${applied}x yapıldı.`
            : `Oynatıcı istenen ${intent.args.rate}x hızını uygulamadı; raporlanan hız ${Number.isFinite(applied) ? applied : "?"}x.`;
        } else if (action === "seek") {
          reply = verified
            ? `${formatMediaClock(res?.currentTime)} konumuna sarıldı.`
            : "Oynatıcı istenen konuma sarılmadı; konum doğrulanamadı.";
        } else if (action === "get_state" || action === "get_time") {
          const rate = Number.isFinite(res?.playbackRate) ? `${res.playbackRate}x` : "?x";
          reply = `${res?.paused ? "Duraklatıldı" : "Çalıyor"}, ${formatMediaClock(res?.currentTime)}/${formatMediaClock(res?.duration ?? 0)}, hız ${rate}.`;
        } else if (action === "play") {
          reply = res?.paused === false ? "Oynatıldı." : "Oynatma komutu gönderildi; durum doğrulanamadı.";
        } else if (action === "pause" || action === "stop") {
          reply = res?.paused === true ? (action === "stop" ? "Durduruldu." : "Duraklatıldı.") : "Komut gönderildi; durum doğrulanamadı.";
        } else {
          reply = `${intent.label} uygulandı.`;
        }
        return { ok, verified, data: res, reply };
      }
      if (["play", "pause", "stop"].includes(action) && nativeBridge?.isAvailable?.()) {
        const map = { play: "media_play", pause: "media_pause", stop: "media_stop" };
        const res = await nativeBridge.systemControl({ action: map[action] });
        return {
          ok: true,
          verified: false,
          data: { ...res, verified: false },
          reply: "Tarayıcı eklentisi bağlı değil; yalnızca sistem medya tuşu gönderildi, oynatıcı durumu doğrulanamadı."
        };
      }
      return {
        ok: false,
        verified: false,
        reply: "Tarayıcı eklentisi bağlı değil; oynatıcı hızı/süresi bu yüzden doğrulanamadı. Pusula Dive Tarayıcı Eklentisi'ni kurup jetonla eşleştir."
      };
    }
    case "clear_annotations": {
      if (typeof deps.clearAnnotations === "function") {
        const res = deps.clearAnnotations();
        deps.sessionContext?.setAnnotations?.([]);
        return { ok: true, data: res, reply: res?.clearedCount ? `${res.clearedCount} ekran işareti temizlendi.` : "Ekranda silinecek işaret yoktu." };
      }
      return { ok: true, reply: "Ekran işaretleri temizlendi." };
    }
    case "annotate_screen": {
      if (typeof deps.annotateScreen !== "function") {
        return { ok: false, reply: "Ekran işaretleme katmanı şu an kullanılamıyor." };
      }
      const res = deps.annotateScreen(intent.args || {});
      if (Array.isArray(res?.numbers)) deps.sessionContext?.setAnnotations?.(res.numbers);
      else if (intent.args?.action === "clear") deps.sessionContext?.setAnnotations?.([]);
      const ok = res?.removed !== false && res?.moved !== false && res?.updated !== false && res?.added !== false && !res?.error;
      if (!ok) return { ok: false, verified: false, data: res, reply: res?.error || "İşaret güncellenemedi." };
      if (intent.args?.action === "remove") {
        return { ok: true, data: res, reply: res.removedCount > 1 ? `${res.removedCount} ekran işareti silindi.` : "Ekran işareti silindi." };
      }
      if (intent.args?.action === "move") return { ok: true, data: res, reply: `${res.number || ""}. işaret taşındı.`.trim() };
      if (intent.args?.action === "update") return { ok: true, data: res, reply: `${res.number || ""}. işaret güncellendi.`.trim() };
      return { ok: true, data: res, reply: `${intent.label} tamamlandı.` };
    }
    case "stop_continuous_scroll": {
      if (typeof deps.stopContinuousScroll === "function") {
        const stopped = deps.stopContinuousScroll();
        return { ok: true, data: { stopped }, reply: stopped ? "Sürekli kaydırma durduruldu." : "Aktif kaydırma yoktu." };
      }
      return { ok: true, reply: "Kaydırma durduruldu." };
    }
    case "datetime": {
      const dt = getTurkishDateTime();
      return { ok: true, data: dt, reply: dt.summary };
    }
    case "calculate":
      return { ok: true, data: { value: intent.value }, reply: `${intent.expression} = ${intent.value}` };

    case "stop_conversation": {
      if (typeof deps.setWindowMode === "function") {
        try { deps.setWindowMode("compact"); } catch {}
      }
      if (typeof deps.stopSession === "function") {
        await deps.stopSession("Görüşme isteğin üzerine sonlandırıldı.");
      }
      return { ok: true, data: { compact: true }, reply: "Görüşme bitirildi ve çentiğe indim." };
    }

    case "quit_app": {
      if (typeof deps.quitApp === "function") {
        setTimeout(() => { try { deps.quitApp(); } catch {} }, 120).unref?.();
        return { ok: true, data: { quitting: true }, reply: "Pusula Dive kapatılıyor." };
      }
      return { ok: false, reply: "Pusula Dive'ı tamamen kapatmak için uygulama menüsündeki Çıkış'ı kullan." };
    }

    case "lock_screen":
    case "sleep":
    case "hibernate": {
      if (!nativeBridge?.isAvailable()) return { ok: false, verified: false, reply: "Yerel C motoru hazır değil." };
      const action = intent.kind === "lock_screen" ? "lock_screen" : intent.args?.action || intent.kind;
      const res = await nativeBridge.systemControl({ action });
      if (action === "lock_screen") {
        if (res?.locked === false || res?.ok === false) {
          return { ok: false, verified: false, data: res, reply: "Oturum kilitlenemedi." };
        }
        return { ok: true, data: res, reply: "Kilit komutu gönderildi, oturum kilitleniyor." };
      }
      if (res?.done === false || res?.ok === false) {
        return { ok: false, verified: false, data: res, reply: action === "sleep" ? "Bilgisayar uyku moduna alınamadı." : "Hazırda bekletme başlatılamadı." };
      }
      return { ok: true, data: res, reply: action === "sleep" ? "Bilgisayar uyku moduna alınıyor." : "Bilgisayar hazırda bekletiliyor." };
    }

    case "system_control": {
      const normalizedArgs = { ...intent.args };
      if (normalizedArgs.action === "volume_change") normalizedArgs.action = "volume_delta";
      if (["brightness_get", "brightness_set", "brightness_delta"].includes(normalizedArgs.action)) {
        const res = await controlBrightness(normalizedArgs);
        if (normalizedArgs.action === "brightness_get") {
          return { ok: true, data: res, reply: `Ekran parlaklığı %${res.brightness}.` };
        }
        return { ok: true, data: res, reply: `Ekran parlaklığı %${res.brightness} olarak ayarlandı.` };
      }
      if (!nativeBridge?.isAvailable()) return { ok: false, reply: "Ses ve sistem kontrolü için yerel C motoru gerekli." };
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
      if (normalizedArgs.action === "screenshot") {
        return { ok: true, data: res, reply: "Ekran alıntısı aracı açıldı (Win+Shift+S)." };
      }
      if (normalizedArgs.action === "screenshot_fullscreen") {
        return { ok: true, data: res, reply: "Tam ekran görüntüsü alındı ve Resimler/Ekran Görüntüleri klasörüne kaydedildi." };
      }
      if (normalizedArgs.action === "screen_record_toggle") {
        return { ok: true, data: res, reply: "Ekran kaydı komutu gönderildi (Win+Alt+R)." };
      }
      if (["media_play", "media_pause"].includes(normalizedArgs.action)) {
        return {
          ok: true,
          verified: res?.verified === true,
          data: res,
          reply: `${normalizedArgs.action === "media_play" ? "Oynat" : "Duraklat"} komutu gönderildi; oynatıcı durumu doğrulanamadı.`
        };
      }
      return { ok: true, data: res, reply: `${intent.label} uygulandı.` };
    }

    case "browser_tabs": {
      const browserBridge = getBrowserBridge();
      let res;
      let extensionHandled = false;
      if (browserBridge?.isConnected?.()) {
        try {
          res = await browserBridge.execute("tabs", {
            action: intent.args.action,
            ...(intent.args.index !== undefined ? { index: intent.args.index } : {}),
            ...(intent.args.query !== undefined ? { query: intent.args.query } : {}),
            ...(intent.args.ids !== undefined ? { ids: intent.args.ids } : {})
          });
          extensionHandled = true;
        } catch (err) {
          if (intent.args.action === "close_many") throw err;
        }
      }
      if (!extensionHandled) {
        if (!nativeBridge?.isAvailable()) return { ok: false, reply: "Sekme kontrolü için yerel C motoru gerekli." };
        try {
          if (intent.args?.action === "close_many" && !intent.args.query) {
            const listed = await nativeBridge.browserTabs({ action: "list", allowPhysical: executionMode !== "background" });
            const wantedIds = new Set(intent.args.ids || []);
            const titles = (listed.tabs || []).filter((t) => wantedIds.has(t.id) || wantedIds.has(t.tabId));
            if (titles.length === 0) {
              return { ok: false, reply: "Tarayıcı eklentisi bağlı değilken sekmeler tek tek kapatılamadı; jeton için Ayarlar'ı kontrol et." };
            }
            let closedCount = 0;
            for (const tab of titles) {
              const r = await nativeBridge.browserTabs({ action: "close", hwnd: tab.hwnd || 0, index: tab.index, allowPhysical: executionMode !== "background" });
              if (r?.closed !== false) closedCount++;
            }
            return { ok: closedCount > 0, data: { closedCount }, reply: closedCount ? `${closedCount} sekme kapatıldı.` : "Hiçbir sekme kapatılamadı." };
          }
          res = await nativeBridge.browserTabs({
            ...intent.args,
            ...(intent.args?.action === "close_many" ? { action: "close_matching" } : {}),
            allowPhysical: executionMode !== "background"
          });
        } catch (err) {
          if (/taray[ıi]c[ıi]/i.test(err?.message || "")) {
            return { ok: true, data: { tabs: [] }, reply: "Açık tarayıcı penceresi bulunamadı." };
          }
          throw err;
        }
      }
      if (intent.args.action === "list") {
        const tabs = res.tabs || [];
        const titles = tabs.slice(0, 8).map((t, i) => `${i + 1}. ${t.title}`).join(" · ");
        return { ok: true, data: res, reply: titles ? `Açık sekmeler (${tabs.length}): ${titles}` : "Açık tarayıcı sekmesi bulunamadı." };
      }
      if (intent.args.action === "close_matching" || intent.args.action === "close_many") {
        const count = res.closedCount ?? res.count ?? 0;
        return { ok: true, data: res, reply: count ? `${count} sekme kapatıldı.` : "Eşleşen sekme bulunamadı." };
      }
      return { ok: true, data: res, reply: `${intent.label} tamamlandı.` };
    }

    case "scroll":
    case "scroll_window": {
      if (intent.args?.continuous === "stop") {
        if (typeof deps.stopContinuousScroll === "function") {
          const stopped = deps.stopContinuousScroll();
          return { ok: true, data: { stopped }, reply: stopped ? "Sürekli kaydırma durduruldu." : "Aktif kaydırma yoktu." };
        }
        return { ok: true, reply: "Kaydırma durduruldu." };
      }
      if (!nativeBridge?.isAvailable()) return { ok: false, reply: "İmleçsiz kaydırma için yerel C motoru gerekli." };
      const res = await nativeBridge.scrollWindow({
        ...intent.args,
        steps: intent.args?.steps ?? intent.args?.ticks ?? 4
      });
      return { ok: true, data: res, reply: intent.args?.direction === "up" ? "Yukarı kaydırıldı." : "Aşağı kaydırıldı." };
    }

    case "uia_find_and_act": {
      if (!nativeBridge?.isAvailable()) return { ok: false, reply: "İmleçsiz tıklama için yerel C motoru gerekli." };
      const res = await findAndAct(nativeBridge, {
        ...intent.args,
        allowPhysical: executionMode !== "background"
      });
      return { ok: true, data: res, reply: `"${res.name || intent.args.query}" öğesi çalıştırıldı.` };
    }

    case "list_windows": {
      const windows = await listOpenWindows({ nativeBridge: nativeBridge?.isAvailable() ? nativeBridge : undefined });
      const top = windows.slice(0, 8).map((w) => w.title || w.processName).join(" · ");
      return { ok: true, data: windows, reply: top ? `Açık pencereler (${windows.length}): ${top}` : "Açık pencere bulunamadı." };
    }

    case "manage_window": {
      if (isSelfPusulaTarget(intent.args?.target) && typeof deps.setWindowMode === "function") {
        if (intent.args.action === "close") {
          return { ok: false, reply: "Pusula Dive'ı çentiğe küçültmek için küçült deyin." };
        }
        const nextMode = intent.args.action === "minimize" ? "compact" : "expanded";
        deps.setWindowMode(nextMode);
        return { ok: true, data: { selfWindow: true, windowMode: nextMode }, reply: nextMode === "expanded" ? "Pusula Dive genişletildi." : "Pusula Dive çentiğe küçültüldü." };
      }
      try {
        const res = await manageWindow({
          ...intent.args,
          nativeBridge: nativeBridge?.isAvailable() ? nativeBridge : undefined
        });
        if (intent.args.action === "close" && intent.args.closeAll && res?.processName && nativeBridge?.isAvailable()) {
          try {
            const siblings = matchAllWindows(await listOpenWindows({ nativeBridge }), { processName: res.processName });
            for (const s of siblings) {
              if (s.hwnd && s.hwnd !== res.hwnd) await nativeBridge.manageWindow(s.hwnd, "close").catch(() => {});
            }
          } catch {}
        }
        if (intent.args.action === "close" && res.closed === false) {
          return {
            ok: false,
            data: res,
            reply: res.modalPopup
              ? `"${res.title || intent.args.target}" kapatılmadan önce onay/kaydetme penceresi açtı.`
              : `"${res.title || intent.args.target}" penceresi kapanmadı; hâlâ açık görünüyor.`
          };
        }
        return {
          ok: true,
          data: res,
          reply: intent.args.action === "close"
            ? `"${res.title || intent.args.target}" kapatıldı.`
            : `"${res.title || intent.args.target}" penceresi güncellendi.`
        };
      } catch (err) {
        if (intent.args.action === "focus" && intent.args.target && /bulunamad[ıi]/i.test(err?.message || "")) {
          const opened = await openWindowsApp(intent.args.target, { canProceed: () => true });
          return { ok: true, data: opened, reply: `${opened.name} açıldı.` };
        }
        throw err;
      }
    }

    case "press_key": {
      if (!nativeBridge?.isAvailable() || typeof nativeBridge.sendInput !== "function") {
        return { ok: false, reply: "Klavye kısayolu için yerel C motoru gerekli." };
      }
      if (executionMode === "background") {
        return { ok: false, reply: "Arka Plan modunda fiziksel tuş gönderilmez." };
      }
      const res = await nativeBridge.sendInput({
        action: "press_key",
        key: intent.args.key,
        ...(intent.args.repeat > 1 ? { repeat: intent.args.repeat } : {})
      });
      return { ok: true, data: res, reply: `${intent.label} uygulandı.` };
    }

    case "clipboard_action": {
      const res = executeClipboardAction(intent.args, clipboard);
      if (intent.args.action === "read") {
        return { ok: true, data: res, reply: res.text ? `Pano: ${res.text.slice(0, 300)}` : "Pano şu an boş." };
      }
      return { ok: true, data: res, reply: "Metin panoya kopyalandı." };
    }

    case "clipboard_paste": {
      const writeRes = executeClipboardAction({ action: "write", text: intent.args.text }, clipboard);
      if (!nativeBridge?.isAvailable() || typeof nativeBridge.sendInput !== "function") {
        return { ok: true, verified: false, data: writeRes, reply: "Metin panoya kopyalandı ancak yapıştırma için yerel C motoru gerekli." };
      }
      if (executionMode === "background") {
        return { ok: true, verified: false, data: writeRes, reply: "Metin panoya kopyalandı (Arka Plan modunda Ctrl+V gönderilmedi)." };
      }
      await nativeBridge.sendInput({ action: "press_key", key: "CTRL+V" });
      return { ok: true, data: writeRes, reply: "Metin panoya kopyalandı ve yapıştırıldı." };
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
      if (isSelfPusulaTarget(intent.args?.name) && typeof deps.setWindowMode === "function") {
        deps.setWindowMode("expanded");
        return { ok: true, data: { name: "Pusula Dive", selfWindow: true, windowMode: "expanded" }, reply: "Pusula Dive penceresi açıldı." };
      }
      if (nativeBridge?.isAvailable() && typeof nativeBridge.listWindows === "function" && typeof nativeBridge.manageWindow === "function") {
        try {
          const existing = await manageWindow({ action: "focus", target: intent.args.name, nativeBridge });
          if (existing?.ok) {
            return { ok: true, data: { ...existing, reusedExistingWindow: true }, reply: `${existing.title || intent.args.name} öne getirildi.` };
          }
        } catch {}
      }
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

async function runWithConfiguredLlm(text, { preferences, plannerApiKey, geminiApiKey, memoryContext = "", contextSummary = "", historyMessages = [], jsonMode = false, fetchImpl = fetch } = {}) {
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
    "Sen Pusula Dive adlı Windows masaüstü yardımcısın.",
    "Doğal, net ve kısa Türkçe yanıt ver.",
    "Kullanıcının cümlesindeki bağlamı (önceki konuşma turları, aktif pencere, son eylemler, hafıza) dikkate al; 'ikincisini aç', 'onu sil' gibi göndermelerde hedefi önceki sonuçtan doğru seç.",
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
    "- scroll: {\"direction\":\"up|down\",\"steps\":4,\"mode\":\"large\"}",
    "- uia_find_and_act: {\"query\":\"...\",\"action\":\"invoke|set_value|focus\",\"text\":\"...\",\"doubleClick\":true}",
    "- press_key: {\"key\":\"CTRL+Z|CTRL+A|CTRL+PLUS|CTRL+MINUS|CTRL+0|ALT+TAB|DELETE|BACKSPACE\",\"repeat\":1}",
    "- remember_context: {\"action\":\"save|list\",\"key\":\"...\",\"value\":\"...\"}",
    "Doğrudan yanıtlanabilecek bilgi/sohbet sorularında düz Türkçe metin dön.",
    memoryContext,
    contextSummary
  ].filter(Boolean).join("\n");

  const messages = Array.isArray(historyMessages) && historyMessages.length > 0
    ? [...historyMessages, { role: "user", content: text }]
    : undefined;

  return chatWithProvider(
    {
      provider,
      model,
      baseUrl,
      apiKey,
      systemPrompt,
      ...(messages ? { messages } : { userPrompt: text }),
      jsonMode,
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

  const history = deps.conversationHistory === null ? null : (deps.conversationHistory || defaultConversationHistory);

  // User-defined voice/text routines (rutinler.md — zero-LLM)
  if (deps.routineStore && typeof deps.routineStore.match === "function") {
    try {
      const matched = await deps.routineStore.match(clean);
      if (matched) {
        const res = await executeRoutine(matched, {
          executeParsedIntent,
          nativeBridge: deps.nativeBridge,
          contextMemory: deps.contextMemory,
          clipboard: deps.clipboard,
          shell: deps.shell,
          executionMode: deps.executionMode,
          mcpClient: deps.mcpClient,
          secrets: deps.secrets,
          confirmAction: deps.requestApproval,
          logActivity: deps.logActivity
        });
        if (history && res?.reply && (res.ok !== false || res.cancelled)) {
          history.record(clean, res.reply, { secrets: deps.secrets });
        }
        return { source: "routine", intent: "routine", ...res };
      }
    } catch {}
  }

  // Instant <1ms fast-path (DeskDive-inspired zero-LLM direct commands)
  const fastIntent = parseLocalIntent(clean, { sessionContext: deps.sessionContext || null });
  if (fastIntent) {
    const result = await executeParsedIntent(fastIntent, deps);
    if (history && result?.reply && (result.ok !== false || result.cancelled)) {
      history.record(clean, result.reply, { secrets: deps.secrets });
    }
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
        historyMessages: history ? history.toMessages() : [],
        jsonMode: deps.jsonMode === true,
        fetchImpl: deps.fetchImpl
      });
      if (llm) {
        const parsed = extractJsonObject(llm.content);
        if (parsed && typeof parsed.intent === "object" && parsed.intent !== null) {
          if (parsed.intent.kind) {
            const execRes = await executeParsedIntent({
              kind: parsed.intent.kind,
              args: parsed.intent.args || {},
              label: parsed.reply || parsed.intent.kind,
              confidence: 0.85
            }, deps);
            if (history && execRes?.reply && (execRes.ok !== false || execRes.cancelled)) {
              history.record(clean, execRes.reply, { secrets: deps.secrets });
            }
            return { source: `llm:${llm.provider}`, ...execRes };
          }
          throw new Error("Model geçerli bir işlem belirtmedi.");
        }
        if (/"intent"\s*:\s*\{/.test(llm.content)) {
          throw new SyntaxError("Modelin JSON yanıtı ayrıştırılamadı.");
        }
        if (history) history.record(clean, llm.content, { secrets: deps.secrets });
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
  clearLocalConversationHistory,
  createLocalConversationHistory,
  executeParsedIntent,
  formatSystemInfo,
  getLocalConversationHistory,
  getTurkishDateTime,
  runLocalCommand
};
