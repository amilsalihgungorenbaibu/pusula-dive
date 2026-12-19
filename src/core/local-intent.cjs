const { DIRECT_LAUNCH_MAP } = require("./windows-apps.cjs");
const { foldTrQuery: foldTr } = require("./tr-text.cjs");

const TR_NUM_ONES = Object.freeze({
  sifir: 0, bir: 1, iki: 2, uc: 3, dort: 4, bes: 5, alti: 6, yedi: 7, sekiz: 8, dokuz: 9
});
const TR_NUM_TENS = Object.freeze({
  on: 10, yirmi: 20, otuz: 30, kirk: 40, elli: 50, altmis: 60, yetmis: 70, seksen: 80, doksan: 90, yuz: 100
});

function normalizeSpokenTurkishNumbers(folded) {
  return folded
    .replace(/\bmasa\s+ustu(nu|nde|ne|nden)?\b/g, "masaustu$1")
    .replace(/\b(on|yirmi|otuz|kirk|elli|eli|altmis|yetmis|seksen|doksan)\s+(bir|iki|uc|dort|bes|alti|yedi|sekiz|dokuz)\b/g, (_m, t, o) => String(TR_NUM_TENS[t === "eli" ? "elli" : t] + TR_NUM_ONES[o]))
    .replace(/\b(sifir|bir|iki|uc|dort|bes|alti|yedi|sekiz|dokuz|on|yirmi|otuz|kirk|elli|eli|altmis|yetmis|seksen|doksan|yuz)\b/g, (w) => {
      const key = w === "eli" ? "elli" : w;
      if (Object.hasOwn(TR_NUM_TENS, key)) return String(TR_NUM_TENS[key]);
      if (Object.hasOwn(TR_NUM_ONES, key)) return String(TR_NUM_ONES[key]);
      return w;
    });
}

function stripTurkishObjectSuffix(raw) {
  return raw
    .trim()
    .replace(/['’](?:yi|yı|yu|yü|i|ı|u|ü|ni|nı|nu|nü|da|de|ta|te|ya|ye|a|e)$/iu, "")
    .replace(/(?:uygulamas[ıi]n[ıi]|program[ıi]n[ıi]|penceresini|sayfas[ıi]n[ıi]|ayarlar[ıi]n[ıi]|klas[öo]r[üu]n[üu])$/iu, (m) =>
      /ayar/i.test(m) ? "ayarları" : ""
    )
    .replace(/\s+/g, " ")
    .trim();
}

function safeEvalArithmetic(expr) {
  const clean = expr
    .replace(/,/g, ".")
    .replace(/[×x]/gi, "*")
    .replace(/[÷]/g, "/")
    .replace(/\s+/g, "");
  if (!/^[0-9+\-*/().]+$/.test(clean) || clean.length > 64) return undefined;
  const tokens = clean.match(/\d+(?:\.\d+)?|[+\-*/()]/g);
  if (!tokens) return undefined;
  let pos = 0;
  function parseExpr() {
    let val = parseTerm();
    while (pos < tokens.length && (tokens[pos] === "+" || tokens[pos] === "-")) {
      const op = tokens[pos++];
      const rhs = parseTerm();
      val = op === "+" ? val + rhs : val - rhs;
    }
    return val;
  }
  function parseTerm() {
    let val = parseFactor();
    while (pos < tokens.length && (tokens[pos] === "*" || tokens[pos] === "/")) {
      const op = tokens[pos++];
      const rhs = parseFactor();
      if (op === "/" && rhs === 0) throw new Error("Sıfıra bölünemez.");
      val = op === "*" ? val * rhs : val / rhs;
    }
    return val;
  }
  function parseFactor() {
    if (tokens[pos] === "-") { pos++; return -parseFactor(); }
    if (tokens[pos] === "+") { pos++; return parseFactor(); }
    if (tokens[pos] === "(") {
      pos++;
      const val = parseExpr();
      if (tokens[pos++] !== ")") throw new Error("Parantez hatası.");
      return val;
    }
    const num = Number(tokens[pos++]);
    if (!Number.isFinite(num)) throw new Error("Geçersiz sayı.");
    return num;
  }
  const result = parseExpr();
  if (pos !== tokens.length || !Number.isFinite(result)) return undefined;
  return Math.round(result * 1e6) / 1e6;
}

const QUICK_WEB_ALIASES = Object.freeze({
  youtube: "https://www.youtube.com",
  google: "https://www.google.com",
  gmail: "https://mail.google.com",
  github: "https://github.com",
  "whatsapp web": "https://web.whatsapp.com",
  wikipedia: "https://tr.wikipedia.org",
  vikipedi: "https://tr.wikipedia.org",
  chatgpt: "https://chatgpt.com",
  gemini: "https://gemini.google.com"
});

const QUICK_OPEN_ALIASES = Object.freeze({
  chrome: "Google Chrome",
  "google chrome": "Google Chrome",
  edge: "Microsoft Edge",
  "microsoft edge": "Microsoft Edge",
  firefox: "Firefox",
  internet: "Tarayıcı",
  interneti: "Tarayıcı",
  tarayici: "Tarayıcı",
  tarayiciyi: "Tarayıcı",
  pusula: "Pusula Dive",
  pusulayi: "Pusula Dive",
  "pusula dive": "Pusula Dive",
  vscode: "Visual Studio Code",
  "vs code": "Visual Studio Code",
  "not defteri": "Not Defteri",
  "not defterini": "Not Defteri",
  notepad: "Not Defteri",
  "hesap makinesi": "Hesap Makinesi",
  "hesap makinesini": "Hesap Makinesi",
  ayarlar: "Ayarlar",
  ayarlari: "Ayarlar",
  "ses ayarlari": "Ses Ayarları",
  "ekran ayarlari": "Ekran Ayarları",
  bluetooth: "Bluetooth Ayarları",
  "bluetooth ayarlari": "Bluetooth Ayarları",
  wifi: "Wi-Fi",
  "wi-fi": "Wi-Fi",
  "ag ayarlari": "Ağ Ayarları",
  "pil ayarlari": "Pil Ayarları",
  "pil tasarrufu": "Pil Tasarrufu",
  "gece isigi": "Gece Işığı",
  "karanlik mod": "Karanlık Mod",
  "tema ayarlari": "Tema Ayarları",
  "bildirim ayarlari": "Bildirim Ayarları",
  "konusma ayarlari": "Konuşma Ayarları",
  "sesle erisim": "Sesle Erişim",
  "windows update": "Windows Update",
  guncellestirmeler: "Windows Update",
  "windows guvenligi": "Windows Güvenliği",
  "gorev yoneticisi": "Görev Yöneticisi",
  "gorev yoneticisini": "Görev Yöneticisi",
  "denetim masasi": "Denetim Masası",
  "denetim masasini": "Denetim Masası",
  "dosya gezgini": "Dosya Gezgini",
  "dosya gezginini": "Dosya Gezgini",
  masaustu: "Masaüstü",
  masaustunu: "Masaüstü",
  indirilenler: "İndirilenler",
  indirilenleri: "İndirilenler",
  belgeler: "Belgeler",
  belgeleri: "Belgeler",
  resimler: "Resimler",
  resimleri: "Resimler",
  "cop kutusu": "Çöp Kutusu",
  "cop kutusunu": "Çöp Kutusu",
  "geri donusum kutusu": "Geri Dönüşüm Kutusu",
  "geri donusum kutusunu": "Geri Dönüşüm Kutusu",
  "ekran alintisi": "Ekran Alıntısı",
  "ekran alintisini": "Ekran Alıntısı",
  saat: "Saat",
  alarm: "Alarm",
  zamanlayici: "Zamanlayıcı",
  paint: "Paint",
  kamera: "Kamera",
  fotograflar: "Fotoğraflar",
  magaza: "Mağaza",
  "microsoft store": "Microsoft Store",
  buyutec: "Büyüteç",
  "ekran klavyesi": "Ekran Klavyesi",
  "aygit yoneticisi": "Aygıt Yöneticisi",
  "disk yonetimi": "Disk Yönetimi",
  hizmetler: "Hizmetler",
  terminal: "Terminal",
  powershell: "PowerShell",
  word: "Word",
  excel: "Excel",
  powerpoint: "PowerPoint",
  outlook: "Outlook",
  teams: "Teams",
  onenote: "OneNote",
  whatsapp: "WhatsApp",
  spotify: "Spotify",
  telegram: "Telegram",
  discord: "Discord",
  openoffice: "OpenOffice",
  antigravity: "Antigravity",
  gemini: "Gemini",
  claude: "Claude",
  cursor: "Cursor",
  obsidian: "Obsidian",
  brave: "Brave",
  vlc: "VLC"
});

const KNOWN_APP_TARGETS = new Set([...Object.values(QUICK_OPEN_ALIASES), ...Object.keys(DIRECT_LAUNCH_MAP)]);

function isKnownAppTarget(target) {
  return typeof target === "string" && KNOWN_APP_TARGETS.has(target);
}

function isContextReferenceTarget(rawTarget) {
  let t = foldTr(String(rawTarget || "")).trim();
  if (!t) return false;
  // "birincisi", "ikincisi", "ucuncusu" gibi si ekli ifadeler
  t = t.replace(/^(ilk|birinci|ikinci|ucuncu|dorduncu|besinci|altinci|yedinci|sekizinci|dokuzuncu|onuncu|sonuncu)(?:si|su|sini|sunu|sina|suna)\b/, "$1");
  if (/^(?:hepsi|hepsini|tumu|tumunu|bunlari|sunlari|onlari|bunu|sunu|onu)$/.test(t)) return true;
  if (/^\d{1,2}\s*numarali\b/.test(t)) return true;
  if (/^(?:ilk|son|birinci|ikinci|ucuncu|dorduncu|besinci|altinci|yedinci|sekizinci|dokuzuncu|onuncu|sonuncu)(?:\s+(?:cikan|gelen|siradaki))?(?:\s+(?:sonuc|sekme|sayfa|oge|satir|madde|etiket|isaret|not|cizim|kalp|ok|kutu|kare|dikdortgen|ucgen|daire|video|link|baglanti))?\s*(?:ya|ye|a|e|u|i|sini|sina|sunu|su|si)?$/.test(t)) return true;
  if (/^(?:ilk|son|birinci|ikinci|ucuncu|dorduncu|besinci|altinci|yedinci|sekizinci|dokuzuncu|onuncu|sonuncu)(?:\s+(?:cikan|gelen|siradaki))?\s+(?:sonuc|sekme|sayfa|oge|satir|madde|etiket|isaret|not|cizim|kalp|ok|kutu|kare|dikdortgen|ucgen|daire|video|link|baglanti)/.test(t)) return true;
  if (/^(?:az onceki|onceki|sonraki|digeri|oburu|digerini|oburunu|oncekini|sonrakini)/.test(t)) return true;
  if (/^sonuc(?:u|a|una)?\b/.test(t)) return true;
  return false;
}

function resolveAppTarget(rawName) {
  const cleaned = stripTurkishObjectSuffix(rawName);
  const folded = foldTr(cleaned);
  if (QUICK_OPEN_ALIASES[folded]) return QUICK_OPEN_ALIASES[folded];
  if (DIRECT_LAUNCH_MAP[cleaned.toLowerCase()] || DIRECT_LAUNCH_MAP[folded]) return cleaned;
  const trimmedAccusative = folded.replace(/(?:yu|yü|yi|yı|u|ü|i|ı)$/, "");
  if (QUICK_OPEN_ALIASES[trimmedAccusative]) return QUICK_OPEN_ALIASES[trimmedAccusative];
  return cleaned;
}

function normalizeSpokenCorrection(raw) {
  let text = String(raw || "").trim();
  if (!text) return "";
  // "sesi 50 değil 30 yap" → "sesi 30 yap"; "2 değil 3 kat" → "3 kat"
  text = text.replace(/\b\d+(?:[.,]\d+)?\s*(?:değil|degil)\s+(?=\d)/giu, "");
  // Leading self-correction phrases: "hayır, ...", "yanlış anladın ...", "pardon ..."
  text = text.replace(
    /^(?:(?:hayır|hayir|yok|yanlış\s+anlad[ıi]n|yanlis\s+anladin|yanlış\s+oldu|yanlis\s+oldu|öyle\s+demedim|oyle\s+demedim|öyle\s+değil|oyle\s+degil|demedim|düzeltiyorum|duzeltiyorum|pardon|afedersin|kusura\s+bakma|şey|yani)\b[\s,;:!-]*)+/iu,
    ""
  );
  return text.trim();
}

function parseRateValue(raw) {
  const num = Number(String(raw || "").replace(",", "."));
  if (!Number.isFinite(num) || num < 0.25 || num > 16) return undefined;
  return Math.round(num * 100) / 100;
}

const BROWSER_PROCESS_RE = /^(?:chrome|msedge|edge|brave|firefox|opera|vivaldi|chromium)(?:\.exe)?$/i;

function resolveContextualIntent(raw, folded, context) {
  if (!context || typeof context.resolveReference !== "function" || typeof context.getState !== "function") return null;
  let ctxState;
  try {
    ctxState = context.getState();
  } catch {
    return null;
  }
  if (!ctxState) return null;
  const ref = context.resolveReference(raw);
  const rawTabs = Array.isArray(ctxState.tabs) && ctxState.tabs.length > 0
    ? ctxState.tabs
    : (Array.isArray(ctxState.searchResults) ? ctxState.searchResults : []);
  const tabs = rawTabs.filter((item) => item && Number.isSafeInteger(item.id));
  const activeTab = ctxState.activeTab || null;
  const activeWindowIsBrowser = BROWSER_PROCESS_RE.test(String(ctxState.activeWindow?.processName || ""));
  const wantsOpen = /\b(?:ac|git|gir|tikla|goster|oynat)\b/.test(folded);
  const wantsClose = /\b(?:kapat|kaldir)\b/.test(folded);
  const wantsRemove = /\b(?:sil|temizle|kaldir)\b/.test(folded);
  const annoWord = /\b(?:isaret|etiket|not|cizim|kalp|kalb|ok|kutu|kare|dikdortgen|ucgen|daire)[a-z]*/.test(folded);

  if (wantsRemove && Array.isArray(ctxState.annotations) && ctxState.annotations.length > 0) {
    const accMap = { biri: 1, birini: 1, ikiyi: 2, ucu: 3, dordu: 4, besi: 5, besini: 5, altiyi: 6, yediyi: 7, sekizi: 8, dokuzu: 9, onu: 10 };
    const accMatch = folded.match(/^(biri|birini|ikiyi|ucu|dordu|besi|besini|altiyi|yediyi|sekizi|dokuzu|onu)\s+(?:de|da)\s+sil$/);
    if (accMatch) {
      const idx = accMap[accMatch[1]];
      if (idx >= 1 && idx <= ctxState.annotations.length) {
        return { kind: "annotate_screen", confidence: 0.95, args: { action: "remove", index: idx }, label: `${idx}. işareti sil` };
      }
      return null;
    }
    const numRemove = normalizeSpokenTurkishNumbers(folded).match(/^(\d{1,2})\s*(?:i|u|si|su)?\s*(?:de|da)\s+sil$/);
    if (numRemove) {
      const idx = Number(numRemove[1]);
      if (idx >= 1 && idx <= ctxState.annotations.length) {
        return { kind: "annotate_screen", confidence: 0.95, args: { action: "remove", index: idx }, label: `${idx}. işareti sil` };
      }
      return null;
    }
  }

  if (ref?.kind === "all") {
    if (/\b(?:sekme|sekme(?:leri|lerini|nin hepsini)?|sekme(?:lerin)? hepsini)\b/.test(folded) || /\bhepsini\b|\btumunu\b/.test(folded)) {
      if (wantsClose && tabs.length > 0 && /\b(?:sekme|hepsini|tumunu|bunlari|sunlari|onlari)/.test(folded)) {
        return {
          kind: "browser_tabs",
          confidence: 0.96,
          args: { action: "close_many", ids: tabs.map((tab) => tab.id) },
          label: `${tabs.length} sekmeyi kapat`
        };
      }
    }
    if (wantsRemove && Array.isArray(ctxState.annotations) && ctxState.annotations.length > 0) {
      return { kind: "clear_annotations", confidence: 0.95, args: {}, label: "Ekran işaretlerini temizle" };
    }
    return null;
  }

  if (ref?.kind === "current") {
    if (activeTab && activeWindowIsBrowser) {
      if (/^(?:bunu|sunu|onu)\s+(?:kapat|kaldir)$/.test(folded)) {
        return { kind: "browser_tabs", confidence: 0.96, args: { action: "close" }, label: "Aktif sekmeyi kapat" };
      }
      if (/^(?:bunu|sunu|onu)\s+(?:yenile|yeniler\s+misin)$/.test(folded)) {
        return { kind: "browser_tabs", confidence: 0.95, args: { action: "reload" }, label: "Sayfayı yenile" };
      }
      if (/^(?:bunu|sunu|onu)\s+(?:ac|goster)$/.test(folded) && /^https:\/\//i.test(activeTab.url || "")) {
        return { kind: "open_url", confidence: 0.95, args: { url: activeTab.url }, label: `Site aç: ${activeTab.url}` };
      }
    }
    return null;
  }

  if (ref?.kind === "result") {
    if (wantsOpen && ref.item?.url && /^https:\/\//i.test(ref.item.url)) {
      return {
        kind: "open_url",
        confidence: 0.96,
        args: { url: ref.item.url },
        label: `Sonucu aç: ${String(ref.item.title || ref.item.url).slice(0, 60)}`
      };
    }
    return null;
  }

  if (ref?.kind === "item" || ref?.kind === "ordinal") {
    const index = ref.kind === "item" ? ref.index : (ref.last ? -1 : ref.index);
    if (!Number.isInteger(index) || index === 0) return null;
    if (/\bsekme(?:yi|ye|sini|sine)?\b/.test(folded)) {
      if (wantsClose) {
        return { kind: "browser_tabs", confidence: 0.96, args: { action: "close", index }, label: index < 0 ? "Son sekmeyi kapat" : `${index}. sekmeyi kapat` };
      }
      if (/\b(?:gec|gece|ac|git)\b/.test(folded)) {
        return { kind: "browser_tabs", confidence: 0.96, args: { action: "activate", index }, label: index < 0 ? "Son sekmeye geç" : `${index}. sekmeye geç` };
      }
    }
    if (annoWord && wantsRemove) {
      if (!Array.isArray(ctxState.annotations) || ctxState.annotations.length === 0) return null;
      if (index > 0 && index <= ctxState.annotations.length) {
        return { kind: "annotate_screen", confidence: 0.95, args: { action: "remove", index }, label: `${index}. işareti sil` };
      }
      if (index > 0) return null;
      return { kind: "clear_annotations", confidence: 0.95, args: {}, label: "Ekran işaretlerini temizle" };
    }
    if (wantsOpen && Array.isArray(ctxState.searchResults) && ctxState.searchResults.length > 0 &&
        /\b(?:video|shorts|link|baglanti|sonuc)\b/.test(folded)) {
      const targetItem = index < 0
        ? ctxState.searchResults[ctxState.searchResults.length - 1]
        : ctxState.searchResults[index - 1];
      if (targetItem?.url && /^https:\/\//i.test(targetItem.url)) {
        return {
          kind: "open_url",
          confidence: 0.95,
          args: { url: targetItem.url },
          label: `Sonucu aç: ${String(targetItem.title || targetItem.url).slice(0, 60)}`
        };
      }
    }
    return null;
  }

  if (ref?.kind === "annotation") {
    if (!wantsRemove) return null;
    if (!Array.isArray(ctxState.annotations) || ctxState.annotations.length === 0) return null;
    if (ref.index >= 1 && ref.index <= ctxState.annotations.length) {
      return { kind: "annotate_screen", confidence: 0.95, args: { action: "remove", index: ref.index }, label: `${ref.index}. isaret sil` };
    }
    return null;
  }

  if (ref?.kind === "time") {
    if (/\b(?:git|sar|gec|gotur|atla|ileri\s+sar|oynat)\b/.test(folded)) {
      return {
        kind: "media_control",
        confidence: 0.96,
        args: { action: "seek", seconds: ref.seconds },
        label: `${Math.floor(ref.seconds / 60)}:${String(ref.seconds % 60).padStart(2, "0")} konumuna sar`
      };
    }
    return null;
  }

  return null;
}

function parseLocalIntent(input, options = {}) {
  if (typeof input !== "string" || !input.trim()) return null;
  const inputRaw = input.trim().replace(/[.!?…]+$/g, "").trim();
  const raw = normalizeSpokenCorrection(inputRaw) || inputRaw;
  const f = foldTr(raw);
  const fn = normalizeSpokenTurkishNumbers(f);
  const context = options?.sessionContext || null;
  const contextual = () => resolveContextualIntent(raw, f, context);

  // 1. Time / date (<1ms)
  if (/^(saat kac|saati soyle|bugun gunlerden ne|tarih ne|bugunun tarihi)\??$/.test(f)) {
    return { kind: "datetime", confidence: 0.99, label: "Saat ve tarih" };
  }

  // 2. Lock workstation & sleep (instant, reversible — no approval required); hibernate requires approval
  if (/^(?:(?:ekrani|bilgisayari|oturumu|sistemi|makinayi|pc yi)\s+)?(?:kilitle|kitle)(?:r\s+misin)?$/.test(f) ||
      /^(?:windows|win)\s*\+?\s*l(?:\s+(?:yap|bas|tusuna\s+bas|uygula))?$/.test(f)) {
    return { kind: "lock_screen", confidence: 0.98, label: "Bilgisayarı kilitle (Win+L)" };
  }
  if (/^(?:(?:bilgisayari|sistemi|makinayi|pc yi)\s+)?(?:uyku(?:ya|yu)?(?:\s+moduna)?\s*(?:al|gonder|sok)(?:ir\s+misin)?|uyut)$/.test(f) ||
      /^bilgisayari\s+uyku\s+moduna\s+al$/.test(f)) {
    return {
      kind: "system_control",
      confidence: 0.96,
      args: { action: "sleep" },
      label: "Bilgisayarı uyku moduna al"
    };
  }
  if (/^(?:(?:bilgisayari|sistemi|makinayi)\s+)?(?:hazirda\s+beklet|hazirda\s+bekletme\s+moduna\s+(?:al|gir)|hibernate)$/.test(f)) {
    return {
      kind: "system_control",
      confidence: 0.96,
      consequential: true,
      args: { action: "hibernate" },
      label: "Bilgisayarı hazırda beklet"
    };
  }

  // Assistant self-close (end conversation + drop into notch) vs full quit (approved)
  if (/^(?:(?:kendini|kendimi|pusulayi|pusula\s+dive(?:i)?|seni)\s+(?:kapat|gizle|kucult|centige\s+indir)|gorusmeyi\s+(?:bitir|kapat|sonlandir)|sohbeti\s+(?:bitir|kapat|sonlandir))$/.test(f)) {
    return { kind: "stop_conversation", confidence: 0.97, args: { compact: true }, label: "Görüşmeyi bitir ve çentiğe in" };
  }
  if (/^(?:(?:pusulayi|pusula\s+dive(?:i)?|uygulamayi|programi)\s+tamamen\s+(?:kapat|cik)|tamamen\s+cik|uygulamadan\s+cik|pusuladan\s+cik|pusula\s+divedan\s+cik)$/.test(f)) {
    return { kind: "quit_app", confidence: 0.96, consequential: true, label: "Pusula Dive'dan tamamen çık" };
  }

  // 5. Volume & Media (native <1ms, supports digits & spoken Turkish numbers like "elli")
  if (/^(ses kac|ses seviyesi kac|ses duzeyi kac)\??$/.test(f)) {
    return { kind: "system_control", confidence: 0.98, args: { action: "volume_get" }, label: "Ses seviyesi" };
  }
  const volNum = fn.match(/^(?:bilgisayar(?:in)?\s+)?(?:sesini|sesi|ses)\s*(?:yuzde\s*)?(\d{1,3})(?:\s*(?:%|yuzde))?\s*(?:yap|ayarla|olsun|getir)?$/);
  if (volNum) {
    const value = Math.max(0, Math.min(100, Number(volNum[1])));
    return { kind: "system_control", confidence: 0.99, args: { action: "volume_set", value }, label: `Sesi %${value} yap` };
  }
  const volDeltaUp = fn.match(/^(?:sesini|sesi|ses)\s*(?:yuzde\s*)?(\d{1,3})\s*(?:ac|artir|yukselt)$/);
  if (volDeltaUp) {
    const delta = Math.max(1, Math.min(100, Number(volDeltaUp[1])));
    return { kind: "system_control", confidence: 0.98, args: { action: "volume_delta", delta }, label: `Sesi +${delta} artır` };
  }
  const volDeltaDown = fn.match(/^(?:sesini|sesi|ses)\s*(?:yuzde\s*)?(\d{1,3})\s*(?:kis|azalt|dusur)$/);
  if (volDeltaDown) {
    const delta = -Math.max(1, Math.min(100, Number(volDeltaDown[1])));
    return { kind: "system_control", confidence: 0.98, args: { action: "volume_delta", delta }, label: `Sesi ${delta} kıs` };
  }
  if (/^(?:(?:sesini|sesi|ses)\s+(?:kapat|sustur)|sessize al|mute)$/.test(f)) {
    return { kind: "system_control", confidence: 0.98, args: { action: "volume_mute", mute: true }, label: "Sessize al" };
  }
  if (/^(sessizden cikar|(?:sesini|sesi)\s+acik yap|sesini ac\s*$|unmute)$/.test(f) && /^(sessizden cikar|sesini acik yap|sesini ac|unmute)$/.test(f)) {
    return { kind: "system_control", confidence: 0.97, args: { action: "volume_mute", mute: false }, label: "Sesi aç" };
  }
  {
    const volAdjust = f.match(/^(?:(?:bilgisayarin|bilgisayarinin)\s+)?(?:sesini|sesi|ses)\s+(.+)$/);
    if (volAdjust) {
      const tokens = volAdjust[1].split(/\s+/).filter(Boolean);
      const qualifiers = new Set([
        "cok", "az", "biraz", "birazcik", "daha", "fazla", "epey", "baya", "bayagi",
        "hayli", "lutfen", "misin", "musun", "bir", "birazcık", "bi"
      ]);
      const upVerbs = new Set(["ac", "acar", "acabilir", "artir", "artirir", "artirabilir", "yukselt", "yukseltir", "yukseltebilir"]);
      const downVerbs = new Set(["kis", "kisar", "kisabilir", "azalt", "azaltir", "azaltabilir", "dusur", "dusurur", "dusurebilir"]);
      let dir = 0;
      let valid = tokens.length > 0;
      for (const token of tokens) {
        if (upVerbs.has(token)) {
          if (dir !== 0) { valid = false; break; }
          dir = 1;
        } else if (downVerbs.has(token)) {
          if (dir !== 0) { valid = false; break; }
          dir = -1;
        } else if (!qualifiers.has(token)) {
          valid = false;
          break;
        }
      }
      if (valid && dir !== 0) {
        const rest = volAdjust[1];
        const magnitude = /\bcok\s+az\b/.test(rest) ? 5
          : /\b(?:az|biraz|birazcik|birazcık|bi)\b/.test(rest) ? 10
            : /\b(?:cok|epey|baya|bayagi|hayli)\b/.test(rest) ? 20
              : 10;
        const delta = dir * magnitude;
        return {
          kind: "system_control",
          confidence: 0.97,
          args: { action: "volume_delta", delta },
          label: delta > 0 ? `Sesi +${delta} artır` : `Sesi ${delta} kıs`
        };
      }
    }
  }
  {
    const mediaMatch = f.match(/^(?:(muzigi|muzik|videoyu|video|sarkiyi|sarki|medyayi|medya|fili|filmi)\s+)?(durdur|duraklat|oynat|devam\s+et|baslat)$/);
    if (mediaMatch && (mediaMatch[1] || ["duraklat", "oynat", "devam et"].includes(mediaMatch[2]))) {
      const verb = mediaMatch[2];
      if (verb === "durdur") {
        return { kind: "system_control", confidence: 0.97, args: { action: "media_stop" }, label: "Medyayı durdur" };
      }
      if (verb === "duraklat") {
        return { kind: "system_control", confidence: 0.97, args: { action: "media_pause" }, label: "Medyayı duraklat" };
      }
      return { kind: "system_control", confidence: 0.97, args: { action: "media_play" }, label: "Medyayı oynat" };
    }
  }
  if (/^(sonraki (?:sarki|parca|video)|siradaki (?:sarki|parca|video)|(?:sarkiyi|videoyu)\s+gec)$/.test(f)) {
    return { kind: "system_control", confidence: 0.97, args: { action: "media_next" }, label: "Sonraki parça" };
  }
  if (/^(onceki (?:sarki|parca|video)|(?:sarkiyi|videoyu)\s+geri sar|geri sar)$/.test(f)) {
    return { kind: "system_control", confidence: 0.97, args: { action: "media_prev" }, label: "Önceki parça" };
  }
  if (/^(?:normal\s+hiz(?:da|a)?\s*(?:oynat|cal|don|gec)|hizi\s*(?:normale|1(?:\.0)?\s*(?:x|kat)?)\s*(?:al|getir|yap|ayarla)?|(?:videoyu|muzigi|sarkiyi)\s+normal\s+hizda\s+oynat)$/.test(f)) {
    return { kind: "media_control", confidence: 0.97, args: { action: "set_rate", rate: 1 }, label: "Normal hızda oynat" };
  }
  {
    const fnRate = fn.replace(/\b(\d+)\s+bucuk\b/g, (_m, n) => `${n}.5`);
    const ratePatterns = [
      fnRate.match(/^(?:(?:videoyu|muzigi|sarkiyi|filmi|medyayi|oynatmayi)\s+)?(?:hizini|hizi)\s*(?:da\s+)?(\d+(?:[.,]\d+)?)\s*(?:x|kat)?\s*(?:yap|ayarla|getir|olsun|ayarlar\s+misin)?$/),
      fnRate.match(/^(\d+(?:[.,]\d+)?)\s*(?:x|kat(?:\s+(?:hizla|hizinda|hizina|hizli))?)\s*(?:oynat|cal|calistir|hizla|yap)?$/),
      fnRate.match(/^(?:videoyu|muzigi|sarkiyi|filmi|medyayi|oynatmayi)\s+(\d+(?:[.,]\d+)?)\s*(?:x|kat)\s*(?:hizla|hizinda|hizina|oynat)?$/)
    ];
    for (const rateMatch of ratePatterns) {
      if (!rateMatch) continue;
      const rate = parseRateValue(rateMatch[1]);
      if (rate === undefined) continue;
      return { kind: "media_control", confidence: 0.97, args: { action: "set_rate", rate }, label: `Oynatma hızı ${rate}x` };
    }
  }
  if (/^(?:video\s+)?(?:hizi|hiz)\s*(?:kac|ne)(?:\s*kat)?\??$/.test(f) ||
      /^(?:kacinci\s+dakika(?:dayiz|dayim)?|video\s+nerede|kalan\s+sure(?:\s+ne\s+kadar)?|sure\s+ne\s+kadar)\??$/.test(f)) {
    return { kind: "media_control", confidence: 0.97, args: { action: "get_time" }, label: "Oynatma konumu" };
  }
  if (/^(?:basa\s+don|(?:videoyu|muzigi|sarkiyi|filmi|medyayi)\s+basa\s+(?:al|sar)|basa\s+sar)$/.test(f)) {
    return { kind: "media_control", confidence: 0.97, args: { action: "seek", seconds: 0 }, label: "Başa sar" };
  }
  {
    const seekMin = fn.match(/^(?:(?:videonun|videoyu|muzigi|sarkiyi|filmi|medyayi)\s+)?(\d{1,3})(?:\.|\s)?\s*(?:dakika(?:si(?:ni|na)?|ya|ye)?|dk)\s*(?:(\d{1,2})(?:\.|\s)?\s*(?:saniye(?:si(?:ni|na)?|ye)?|sn)\s*)?(?:ya|ye|a|e)?\s*(?:git|sar|gec|gotur|ileri\s+sar|atla|ac|oynat)$/);
    if (seekMin) {
      const minutes = Number(seekMin[1]);
      const secondsPart = seekMin[2] ? Number(seekMin[2]) : 0;
      const seconds = minutes * 60 + secondsPart;
      if (seconds <= 86_400) {
        return {
          kind: "media_control",
          confidence: 0.97,
          args: { action: "seek", seconds },
          label: `${minutes}:${String(secondsPart).padStart(2, "0")} konumuna sar`
        };
      }
    }
    const seekClock = fn.match(/^(\d{1,2}):(\d{2})(?:['’]?[aeyu])?\s*(?:git|sar|gec|gotur|ileri\s+sar|atla)$/);
    if (seekClock) {
      const minutes = Number(seekClock[1]);
      const secs = Number(seekClock[2]);
      if (secs < 60 && minutes * 60 + secs <= 86_400) {
        return { kind: "media_control", confidence: 0.97, args: { action: "seek", seconds: minutes * 60 + secs }, label: `${minutes}:${seekClock[2]} konumuna sar` };
      }
    }
    const seekSec = fn.match(/^(\d{1,4})\s*(?:saniye|sn)\s*(?:ya|ye|a|e)?\s*(?:git|sar|gec|gotur|atla)$/);
    if (seekSec) {
      const secs = Number(seekSec[1]);
      if (secs <= 86_400) return { kind: "media_control", confidence: 0.97, args: { action: "seek", seconds: secs }, label: `${secs}. saniyeye sar` };
    }
  }

  // 4. System info (RAM / battery / volume)
  if (/^(pil durumu|pil kac|sarj kac|sarj durumu|ram durumu|bellek durumu|sistem bilgisi|sistem durumu)\??$/.test(f)) {
    return { kind: "system_control", confidence: 0.98, args: { action: "system_info" }, label: "Sistem durumu" };
  }

  // 4b. Screen brightness (WMI) & screenshot / screen recording
  if (/^(?:(?:ekran|goruntu)\s+)?parlakli(?:k|gi)\s+(?:kac|ne|seviyesi\s+kac|durumu)\??$/.test(f)) {
    return { kind: "system_control", confidence: 0.98, args: { action: "brightness_get" }, label: "Ekran parlaklığı" };
  }
  const brSet = fn.match(/^(?:(?:ekran|goruntu)\s+)?parlakli(?:gi|gini|k)\s*(?:yuzde\s*)?(\d{1,3})(?:\s*(?:%|yuzde))?\s*(?:yap|ayarla|olsun|getir)?$/);
  if (brSet) {
    const value = Math.max(0, Math.min(100, Number(brSet[1])));
    return { kind: "system_control", confidence: 0.99, args: { action: "brightness_set", value }, label: `Parlaklığı %${value} yap` };
  }
  const brUp = fn.match(/^(?:(?:ekran|goruntu)\s+)?parlakli(?:gi|gini|k)\s*(?:yuzde\s*)?(\d{1,3})\s*(?:ac|artir|arttir|yukselt)$/);
  if (brUp) {
    const delta = Math.max(1, Math.min(100, Number(brUp[1])));
    return { kind: "system_control", confidence: 0.98, args: { action: "brightness_delta", delta }, label: `Parlaklığı +${delta} artır` };
  }
  const brDown = fn.match(/^(?:(?:ekran|goruntu)\s+)?parlakli(?:gi|gini|k)\s*(?:yuzde\s*)?(\d{1,3})\s*(?:kis|azalt|dusur)$/);
  if (brDown) {
    const delta = -Math.max(1, Math.min(100, Number(brDown[1])));
    return { kind: "system_control", confidence: 0.98, args: { action: "brightness_delta", delta }, label: `Parlaklığı ${delta} azalt` };
  }
  if (/^(?:(?:ekran|goruntu)\s+)?parlakli(?:gi|gini|k)\s+(?:biraz\s+|cok\s+|az\s+)?(?:ac|artir|arttir|yukselt)(?:\s+lutfen)?$/.test(f)) {
    const delta = /\bcok\b/.test(f) ? 20 : /\b(?:az|biraz)\b/.test(f) ? 10 : 15;
    return { kind: "system_control", confidence: 0.97, args: { action: "brightness_delta", delta }, label: `Parlaklığı +${delta} artır` };
  }
  if (/^(?:(?:ekran|goruntu)\s+)?parlakli(?:gi|gini|k)\s+(?:biraz\s+|cok\s+|az\s+)?(?:kis|azalt|dusur)(?:\s+lutfen)?$/.test(f)) {
    const delta = /\bcok\b/.test(f) ? -20 : /\b(?:az|biraz)\b/.test(f) ? -10 : -15;
    return { kind: "system_control", confidence: 0.97, args: { action: "brightness_delta", delta }, label: `Parlaklığı ${delta} azalt` };
  }
  if (/^(?:tam\s+ekran\s+(?:goruntusu|resmi|ss)\s+al|tum\s+ekrani\s+cek)$/.test(f)) {
    return { kind: "system_control", confidence: 0.98, args: { action: "screenshot_fullscreen" }, label: "Tam ekran görüntüsü al (Win+PrtSc)" };
  }
  if (/^(?:ekran\s+(?:goruntusu|resmi|fotografi)\s+(?:al|cek)|ss\s+al|ekran\s+alintisi(?:ni)?\s+ac|ekran\s+cek)$/.test(f)) {
    return { kind: "system_control", confidence: 0.98, args: { action: "screenshot" }, label: "Ekran görüntüsü al (Win+Shift+S)" };
  }
  if (/^(?:ekran\s+kayd(?:i|ini)\s+(?:baslat|ac|durdur|bitir|kapat)|ekrani\s+kaydet|ekran\s+videosu\s+(?:baslat|cek|durdur))$/.test(f)) {
    return { kind: "system_control", confidence: 0.97, args: { action: "screen_record_toggle" }, label: "Ekran kaydını aç/durdur (Win+Alt+R)" };
  }

  // 8. Browser tabs
  if (/^(sekmeleri listele|acik sekmeler|tarayici sekmeleri)$/.test(f)) {
    return { kind: "browser_tabs", confidence: 0.98, args: { action: "list" }, label: "Sekmeleri listele" };
  }
  if (/^(yeni sekme|yeni sekme ac)$/.test(f)) {
    return { kind: "browser_tabs", confidence: 0.98, args: { action: "new_tab" }, label: "Yeni sekme aç" };
  }
  if (/^(?:(?:aktif|bu|acik|su anki|su anda acik(?: olan)?)\s+)?(?:sekmeyi|sayfayi)(?:\s+(?:de|da))?\s+kapat$/.test(f)) {
    return { kind: "browser_tabs", confidence: 0.97, args: { action: "close" }, label: "Aktif sekmeyi kapat" };
  }
  if (/^(?:(?:en\s+)?son\s+)?(?:kapatilan\s+)?sekmeyi\s+geri\s+ac$/.test(f) || /^(?:son\s+kapatilan\s+sekme(?:yi)?\s+ac)$/.test(f)) {
    return { kind: "browser_tabs", confidence: 0.97, args: { action: "reopen_closed" }, label: "Son kapatılan sekmeyi geri aç" };
  }
  if (/^(?:(?:(?:bir|bi|1)\s+(?:tane|sayfa|adim)?\s*)?geri\s+(?:git|gel|don)(?:\s+(?:sadece|bir\s+tane|abi|ya|lutfen))?|geri\s+gel\s+(?:bir\s+tane|1\s+tane|biraz)|(?:bir|1)\s+tane\s+geri\s+(?:git|gel|don)(?:\s+sadece)?|onceki\s+sayfa(?:ya\s+(?:git|don|gel))?)$/.test(fn)) {
    return { kind: "browser_tabs", confidence: 0.97, args: { action: "back" }, label: "Tarayıcıda geri git" };
  }
  if (/^(?:(?:(?:bir|bi|1)\s+(?:tane|sayfa|adim)?\s*)?ileri\s+(?:git|gel|al|don)(?:\s+(?:sadece|bir\s+tane|abi|ya|lutfen))?|(?:bir|1)\s+ileri\s+sayfaya\s+gi(?:t|der\s+misin)|sonraki\s+sayfa(?:ya\s+(?:git|gel))?)$/.test(fn)) {
    return { kind: "browser_tabs", confidence: 0.97, args: { action: "forward" }, label: "Tarayıcıda ileri git" };
  }
  if (/^(sayfayi yenile|yenile)$/.test(f)) {
    return { kind: "browser_tabs", confidence: 0.97, args: { action: "reload" }, label: "Sayfayı yenile" };
  }
  if (/^(ilk sekmeye gec|birinci sekmeye gec)$/.test(f)) {
    return { kind: "browser_tabs", confidence: 0.97, args: { action: "activate", index: 1 }, label: "İlk sekmeye geç" };
  }
  if (/^(son sekmeye gec|en sagdaki sekmeye gec)$/.test(f)) {
    return { kind: "browser_tabs", confidence: 0.97, args: { action: "activate", index: -1 }, label: "Son sekmeye geç" };
  }
  const numTabSwitch = fn.match(/^(\d{1,2})\.?\s*sekmeye\s+(?:gec|ac)$/);
  if (numTabSwitch && Number(numTabSwitch[1]) >= 1) {
    const idx = Number(numTabSwitch[1]);
    return { kind: "browser_tabs", confidence: 0.97, args: { action: "activate", index: idx }, label: `${idx}. sekmeye geç` };
  }
  const numTabClose = fn.match(/^(\d{1,2})\.?\s*sekmeyi\s+kapat$/);
  if (numTabClose && Number(numTabClose[1]) >= 1) {
    const idx = Number(numTabClose[1]);
    return { kind: "browser_tabs", confidence: 0.97, args: { action: "close", index: idx }, label: `${idx}. sekmeyi kapat` };
  }
  const closeMatchTabs = raw.match(/^(.+?)\s+sekmelerinin?\s+(?:tamam[ıi]n[ıi]|hepsini)?\s*kapat$/i) || raw.match(/^(.+?)\s+sekmelerini\s+kapat$/i);
  if (closeMatchTabs) {
    const query = stripTurkishObjectSuffix(closeMatchTabs[1]);
    return { kind: "browser_tabs", confidence: 0.96, args: { action: "close_matching", query }, label: `"${query}" sekmelerini kapat` };
  }
  const closeNamedTab = raw.match(/^(.+?)\s+(?:(?:isimli|adl[ıi])\s+sekme(?:yi|sini)|sekmesini)\s+kapat$/i);
  if (closeNamedTab) {
    const query = stripTurkishObjectSuffix(closeNamedTab[1]);
    if (query && !/^(?:aktif|bu|acik|su anki|su anda acik(?: olan)?|bir|o|su)$/.test(foldTr(query))) {
      return { kind: "browser_tabs", confidence: 0.96, args: { action: "close", query }, label: `"${query}" sekmesini kapat` };
    }
  }
  const switchTab = raw.match(/^(.+?)\s+sekmesine\s+(?:ge[çc]|a[çc])$/i);
  if (switchTab) {
    const query = stripTurkishObjectSuffix(switchTab[1]);
    return { kind: "browser_tabs", confidence: 0.96, args: { action: "activate", query }, label: `"${query}" sekmesine geç` };
  }

  // 9. Scroll (cursor-free)
  if (/^(?:ekrandaki\s+)?(?:isaretleri|notlari|cizimleri|cerceveleri)\s+(?:sil|temizle|kaldir)$/.test(f) ||
      /^(?:ekran\s+isaretlerini\s+(?:sil|temizle|kaldir)|ekrani\s+temizle)$/.test(f)) {
    return { kind: "clear_annotations", confidence: 0.98, args: {}, label: "Ekran işaretlerini temizle" };
  }
  if (/^(?:kaydirmayi\s+durdur|kaydirmayi\s+kes)$/.test(f)) {
    return { kind: "stop_continuous_scroll", confidence: 0.98, args: {}, label: "Sürekli kaydırmayı durdur" };
  }
  if (/^en\s+yukari\s*(?:cik|kaydir|git)$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "up", mode: "large", steps: 12 }, label: "En yukarı çık" };
  }
  if (/^en\s+asagi\s*(?:in|kaydir|git)$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "down", mode: "large", steps: 12 }, label: "En aşağı in" };
  }
  if (/^(hizli\s+)?asagi\s*(in|kaydir)$/.test(f)) {
    const fast = /^hizli/.test(f);
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "down", mode: "large", steps: fast ? 8 : 4 }, label: "Aşağı kaydır" };
  }
  if (/^(hizli\s+)?yukari\s*(cik|in|kaydir)$/.test(f)) {
    const fast = /^hizli/.test(f);
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "up", mode: "large", steps: fast ? 8 : 4 }, label: "Yukarı kaydır" };
  }
  if (/^(?:hizli\s+)?asagi(?:\s+dogru)?\s*kaydir$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "down", mode: "large", steps: 4 }, label: "Aşağı kaydır" };
  }
  if (/^(?:hizli\s+)?yukari(?:\s+dogru)?\s*kaydir$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "up", mode: "large", steps: 4 }, label: "Yukarı kaydır" };
  }
  if (/^(?:cok\s+az|azicik)\s+asagi(?:\s+dogru)?\s*(?:in|indir|kaydir)(?:\s+lutfen)?$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "down", mode: "small", steps: 1 }, label: "Az aşağı kaydır" };
  }
  if (/^(?:cok\s+az|azicik)\s+yukari(?:\s+dogru)?\s*(?:cik|cikar|kaydir)(?:\s+lutfen)?$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "up", mode: "small", steps: 1 }, label: "Az yukarı kaydır" };
  }
  if (/^(?:yavasca\s+asagi(?:\s+dogru)?\s+(?:in|kaydir)|asagi(?:\s+dogru)?\s+(?:in|kaydir)\s+(?:yavasca|biraz)|biraz\s+(?:daha\s+)?(?:asagi(?:\s+dogru)?\s+)?(?:in|kaydir)(?:\s+lutfen)?|biraz\s+in\s+(?:simdi\s+)?asagi)$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.95, args: { direction: "down", mode: "small", steps: 2 }, label: "Aşağı kaydır" };
  }
  if (/^(?:yavasca\s+yukari(?:\s+dogru)?\s+(?:cik|cikar|kaydir)|yukari(?:\s+dogru)?\s+(?:cik|cikar|kaydir)\s+(?:yavasca|biraz)|biraz\s+(?:daha\s+)?yukari(?:\s+dogru)?\s+(?:cik|cikar|kaydir)(?:\s+lutfen)?|biraz\s+cik\s+(?:simdi\s+)?yukari)$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.95, args: { direction: "up", mode: "small", steps: 2 }, label: "Yukarı kaydır" };
  }
  if (/^(?:asagi\s+dogru\s+indirebilir\s+misin(?:\s+biraz)?|biraz\s+(?:daha\s+)?asagi(?:\s+dogru)?\s+indir(?:\s+lutfen)?|asagi(?:\s+dogru)?\s+indir\s+(?:yavasca|biraz))$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.95, args: { direction: "down", mode: "small", steps: 3 }, label: "Aşağı kaydır" };
  }
  if (/^(?:(?:indir[.,\s]+)+)?(?:epey|cok|baya|bayagi|hayli)\s+(?:bir\s+)?asagi(?:\s+dogru)?\s+(?:in|indir|kaydir)$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "down", mode: "large", steps: 10 }, label: "Hızlı aşağı kaydır" };
  }
  if (/^(?:(?:cikar[.,\s]+)+)?(?:epey|cok|baya|bayagi|hayli)\s+(?:bir\s+)?yukari(?:\s+dogru)?\s+(?:cik|cikar|kaydir)$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "up", mode: "large", steps: 10 }, label: "Hızlı yukarı kaydır" };
  }
  if (/^(?:hizli\s+)?asagi(?:\s+dogru)?\s+(?:in|indir)(?:\s+lutfen)?$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "down", mode: "large", steps: /^hizli/.test(f) ? 8 : 4 }, label: "Aşağı kaydır" };
  }
  if (/^(?:hizli\s+)?yukari(?:\s+dogru)?\s+(?:in|cikar)(?:\s+lutfen)?$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "up", mode: "large", steps: /^hizli/.test(f) ? 8 : 4 }, label: "Yukarı kaydır" };
  }

  // 10. Clipboard
  if (/^(panoyu oku|panoda ne var|kopyalanan ne)\??$/.test(f)) {
    return { kind: "clipboard_action", confidence: 0.98, args: { action: "read" }, label: "Panoyu oku" };
  }
  const clipWriteAndPaste = raw.match(/^(?:panoya\s+)?["'“]?(.+?)["'”]?\s+(?:metnini\s+)?kopyala(?:y[ıi]p)?\s+(?:ve\s+|sonra\s+)?(?:buraya\s+|suraya\s+|şuraya\s+)?yap[ıi][şs]t[ıi]r$/i);
  if (clipWriteAndPaste && clipWriteAndPaste[1].trim()) {
    return { kind: "clipboard_paste", confidence: 0.96, args: { text: clipWriteAndPaste[1].trim() }, label: "Metni kopyala ve yapıştır" };
  }
  const clipWritePrefix = raw.match(/^(?:panoya\s+["'“]?(.+?)["'”]?\s+(?:kopyala|yaz)|["'“](.+?)["'”]\s+(?:metnini\s+)?kopyala|(.+?)\s+metnini\s+kopyala)$/i);
  if (clipWritePrefix) {
    const text = (clipWritePrefix[1] || clipWritePrefix[2] || clipWritePrefix[3] || "").trim();
    if (text) return { kind: "clipboard_action", confidence: 0.96, args: { action: "write", text }, label: "Panoya kopyala" };
  }
  if (/^(?:(?:secili\s+(?:metni|alani)|bunu)\s+)?kopyala$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "CTRL+C" }, label: "Kopyala (Ctrl+C)" };
  }
  if (/^(?:(?:secili\s+(?:metni|alani)|bunu)\s+)?kes$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "CTRL+X" }, label: "Kes (Ctrl+X)" };
  }
  if (/^(?:bicimsiz\s+yapistir|duz\s+metin\s+(?:olarak\s+)?yapistir|metin\s+olarak\s+yapistir)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "CTRL+SHIFT+V" }, label: "Biçimsiz yapıştır (Ctrl+Shift+V)" };
  }
  if (/^(?:(?:buraya|suraya|panodakini|kopyalanani)\s+)?yapistir$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "CTRL+V" }, label: "Yapıştır (Ctrl+V)" };
  }

  // 11. Windows list & management + quick shortcuts
  if (/^(acik pencereler|pencereleri listele|acik uygulamalar)\??$/.test(f)) {
    return { kind: "list_windows", confidence: 0.98, args: {}, label: "Açık pencereleri listele" };
  }
  if (/^(?:(?:bu |aktif |su anki )?pencereyi\s+)?(?:asagi indir\s+)?simge (?:durumuna|haline)(?:\s+getir|\s+kucult)?$/.test(f) ||
      /^(?:bu |aktif |su anki )?pencereyi\s+asagi indir$/.test(f)) {
    return { kind: "manage_window", confidence: 0.95, args: { action: "minimize", target: "aktif pencere" }, label: "Aktif pencereyi küçült" };
  }
  if (/^(?:(?:bu |aktif |su anki )?pencereyi\s+)?tam ekran yap$/.test(f)) {
    return { kind: "manage_window", confidence: 0.95, args: { action: "maximize", target: "aktif pencere" }, label: "Tam ekran yap" };
  }
  if (/^(?:alt\s*\+?\s*tab(?:\s+yap)?|uygulamalar arasinda gezin|onceki pencereye gec)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "ALT+TAB" }, label: "Uygulamalar arasında geç" };
  }
  if (/^(?:(?:simdi\s+)?windows\s+tusuna\s+bas(?:\s+sol\s+koseden)?|baslat\s+menusunu\s+ac)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "WIN" }, label: "Başlat menüsünü aç" };
  }
  if (/^(?:ctrl\s*\+?\s*p(?:\s+yap)?(?:\s+ve\s+beni\s+bekle)?|yazdirma\s+(?:ayarlarini|penceresini)\s+ac)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+P" }, label: "Yazdırma penceresini aç" };
  }
  if (/^(?:geri al|islemi geri al|bunu geri al)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+Z" }, label: "Geri al" };
  }
  if (/^(?:yinele|yeniden yap|ileri al|islemi yinele)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+Y" }, label: "Yinele (Ctrl+Y)" };
  }
  if (/^(?:farkli kaydet)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+SHIFT+S" }, label: "Farklı kaydet (Ctrl+Shift+S)" };
  }
  if (/^(?:dosyayi kaydet|belgeyi kaydet|calismayi kaydet|bunu kaydet|kaydet)$/.test(f)) {
    return { kind: "press_key", confidence: 0.95, args: { key: "CTRL+S" }, label: "Kaydet (Ctrl+S)" };
  }
  if (/^(?:sayfada bul|arama kutusunu ac|bul)$/.test(f)) {
    return { kind: "press_key", confidence: 0.95, args: { key: "CTRL+F" }, label: "Bul (Ctrl+F)" };
  }
  if (/^(?:bul ve degistir|degistir penceresini ac)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+H" }, label: "Bul ve değiştir (Ctrl+H)" };
  }
  if (/^(?:yeni klasor(?: olustur)?)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+SHIFT+N" }, label: "Yeni klasör (Ctrl+Shift+N)" };
  }
  if (/^(?:yeni pencere(?: ac)?)$/.test(f)) {
    return { kind: "press_key", confidence: 0.95, args: { key: "CTRL+N" }, label: "Yeni pencere (Ctrl+N)" };
  }
  if (/^(?:kalin yap|bold yap)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+B" }, label: "Kalın (Ctrl+B)" };
  }
  if (/^(?:italik yap|egik yap)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+I" }, label: "İtalik (Ctrl+I)" };
  }
  if (/^(?:altini ciz)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+U" }, label: "Altı çizili (Ctrl+U)" };
  }
  if (/^(?:pano gecmisini ac|pano gecmisi|win\s*\+?\s*v)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+V" }, label: "Pano geçmişi (Win+V)" };
  }
  if (/^(?:emoji panelini ac|emojileri ac|emoji ac|win\s*\+?\s*\.)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+PERIOD" }, label: "Emoji paneli (Win+.)" };
  }
  if (/^(?:sesle yazmayi ac|dikte(?:yi)?\s+(?:kapat|durdur)|dikte\s+tusuna\s+bas|win\s*\+?\s*h)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+H" }, label: "Sesle yazma / Dikte (Win+H)" };
  }
  if (/^(?:bildirimleri ac|bildirim merkezini ac|win\s*\+?\s*n)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+N" }, label: "Bildirim merkezi (Win+N)" };
  }
  if (/^(?:hizli ayarlari ac|islem merkezini ac|win\s*\+?\s*a)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+A" }, label: "Hızlı ayarlar (Win+A)" };
  }
  if (/^(?:oyun cubugunu ac|game bar ac|win\s*\+?\s*g)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+G" }, label: "Oyun çubuğu (Win+G)" };
  }
  if (/^(?:yansitma seceneklerini ac|ekrani yansit|projeksiyon|win\s*\+?\s*p)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+P" }, label: "Yansıtma ayarları (Win+P)" };
  }
  if (/^(?:gorev gorunumunu ac|acik masaustlerini goster|win\s*\+?\s*tab)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+TAB" }, label: "Görev görünümü (Win+Tab)" };
  }
  if (/^(?:masaustunu goster|masaustune (?:git|don|gec)|tum pencereleri gizle|win\s*\+?\s*d)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+D" }, label: "Masaüstünü göster (Win+D)" };
  }
  if (/^(?:tum pencereleri kucult|win\s*\+?\s*m)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+M" }, label: "Tüm pencereleri küçült (Win+M)" };
  }
  if (/^(?:pencereyi sola yasla|sola sabitle|win\s*\+?\s*sol)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+LEFT" }, label: "Pencereyi sola yasla (Win+Sol)" };
  }
  if (/^(?:pencereyi saga yasla|saga sabitle|win\s*\+?\s*sag)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+RIGHT" }, label: "Pencereyi sağa yasla (Win+Sağ)" };
  }
  if (/^(?:yeni sanal masaustu|yeni masaustu olustur|yeni masaustu ac)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+CTRL+D" }, label: "Yeni sanal masaüstü (Win+Ctrl+D)" };
  }
  if (/^(?:sanal masaustunu kapat|bu masaustunu kapat)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+CTRL+F4" }, label: "Sanal masaüstünü kapat (Win+Ctrl+F4)" };
  }
  if (/^(?:sonraki masaustu(?:ne gec)?|sagdaki masaustu(?:ne gec)?)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+CTRL+RIGHT" }, label: "Sonraki sanal masaüstü" };
  }
  if (/^(?:onceki masaustu(?:ne gec)?|soldaki masaustu(?:ne gec)?)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+CTRL+LEFT" }, label: "Önceki sanal masaüstü" };
  }
  if (/^(?:buyuteci ac|ekrani buyut|win\s*\+?\s*\+)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "WIN+PLUS" }, label: "Büyüteci aç (Win++)" };
  }
  if (/^(?:buyuteci kapat)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "WIN+ESC" }, label: "Büyüteci kapat (Win+Esc)" };
  }
  if (/^(?:ekran okuyucuyu ac|ekran okuyucu|narrator)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "WIN+CTRL+ENTER" }, label: "Ekran okuyucu (Win+Ctrl+Enter)" };
  }
  if (/^(?:dosya gezgini(?:ni)?\s+ac|win\s*\+?\s*e)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+E" }, label: "Dosya Gezgini (Win+E)" };
  }
  if (/^(?:win\s*\+?\s*i)$/.test(f)) {
    return { kind: "press_key", confidence: 0.97, args: { key: "WIN+I" }, label: "Windows Ayarları (Win+I)" };
  }
  if (/^(?:gecmisi ac|tarayici gecmisi)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+H" }, label: "Geçmiş (Ctrl+H)" };
  }
  if (/^(?:indirmeleri ac|indirilenler penceresi)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+J" }, label: "İndirmeler (Ctrl+J)" };
  }
  if (/^(?:yer imleri cubugunu (?:ac|gizle|goster))$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+SHIFT+B" }, label: "Yer imleri çubuğu (Ctrl+Shift+B)" };
  }
  if (/^(?:gelistirici araclarini ac|devtools ac|incele)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+SHIFT+I" }, label: "Geliştirici araçları (Ctrl+Shift+I)" };
  }
  if (/^(?:yazdir|bunu yazdir)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+P" }, label: "Yazdır (Ctrl+P)" };
  }
  {
    const explicitCombo = f.match(/^(?:(windows|win|ctrl|alt|shift)\s*\+\s*(?:(windows|win|ctrl|alt|shift)\s*\+\s*)?([a-z0-9]|tab|esc|enter|up|down|left|right|home|end|delete|backspace|plus|minus|period|comma|printscreen|f[1-9]|f1[0-2]))(?:\s+(?:yap|bas|tusuna\s+bas))?$/);
    if (explicitCombo) {
      const m1 = explicitCombo[1] === "windows" ? "WIN" : explicitCombo[1].toUpperCase();
      const m2 = explicitCombo[2] ? (explicitCombo[2] === "windows" ? "WIN" : explicitCombo[2].toUpperCase()) : "";
      const base = explicitCombo[3].toUpperCase();
      const comboKey = [m1, m2, base].filter(Boolean).join("+");
      if (comboKey === "WIN+L") {
        return { kind: "lock_screen", confidence: 0.98, label: "Bilgisayarı kilitle (Win+L)" };
      }
      if (!["ALT+F4", "CTRL+ALT+DELETE", "CTRL+SHIFT+ESC", "WIN+R", "WIN+X", "CTRL+Q", "ALT+SPACE"].includes(comboKey)) {
        return { kind: "press_key", confidence: 0.97, args: { key: comboKey }, label: `${comboKey} kısayolu` };
      }
    }
  }
  if (/^(?:(?:metnin|yazinin)\s+tamamini\s+sec|(?:yazinin|butun\s+yazinin)\s+tumunu\s+sec|hepsini\s+sec|tumunu\s+sec)$/.test(f)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+A" }, label: "Tamamını seç" };
  }
  {
    const activeWin = options?.activeWindow || (typeof context?.getState === "function" ? context.getState()?.activeWindow : context?.activeWindow);
    const activeProc = `${activeWin?.processName || ""} ${activeWin?.title || ""}`;
    if (/\b(?:winword|word|wordpad|soffice|libreoffice|openoffice|writer)\b/iu.test(activeProc)) {
      if (/^(?:(?:metni|yaziyi)\s+)?(?:sola\s+(?:yasla|hizala|al)|sola\s+yasli\s+yap)$/.test(f)) {
        return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+L" }, label: "Sola hizala (Ctrl+L)" };
      }
      if (/^(?:(?:metni|yaziyi)\s+)?(?:ortala|ortaya\s+(?:yasla|hizala|al))$/.test(f)) {
        return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+E" }, label: "Ortala (Ctrl+E)" };
      }
      if (/^(?:(?:metni|yaziyi)\s+)?(?:saga\s+(?:yasla|hizala|al)|saga\s+yasli\s+yap)$/.test(f)) {
        return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+R" }, label: "Sağa hizala (Ctrl+R)" };
      }
      if (/^(?:(?:metni|yaziyi)\s+)?(?:(?:iki\s+yana\s+)?(?:yasla|hizala)|justify(?:\s+yap)?)$/.test(f)) {
        return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+J" }, label: "İki yana yasla (Ctrl+J)" };
      }
    }
  }
  if (/^(?:(?:biraz(?:\s+daha)?\s+)?(?:yakinlastir|boyutu\s+(?:buyut|artir|arttir)))$/.test(f)) {
    return { kind: "press_key", confidence: 0.95, args: { key: "CTRL+PLUS", repeat: 2 }, label: "Yakınlaştır" };
  }
  if (/^(?:(?:biraz(?:\s+daha)?\s+)?(?:uzaklastir|boyutu\s+(?:kucult|azalt)))$/.test(f)) {
    return { kind: "press_key", confidence: 0.95, args: { key: "CTRL+MINUS", repeat: 2 }, label: "Uzaklaştır" };
  }
  if (/^(?:en uzak haline getir|yakinlastirmayi sifirla|orijinal boyuta don|(?:eski|normal|varsayilan)\s+(?:boyut(?:una|a)?|haline)\s+(?:getir|don)|(?:(?:kucult|buyut)[,\s]+)+(?:simdi[,\s]+)?(?:eski|normal|varsayilan)\s+(?:boyut(?:una|a)?|haline)\s+(?:getir|don)|(?:(?:kucult|buyut)[,\s]+)?(?:boyutu\s+)?(?:%|yuzde\s*)?100(?:\s*%)?(?:['’]?[ea])?\s*(?:boyutuna\s+getir|yap|olsun|getir|don))$/.test(fn)) {
    return { kind: "press_key", confidence: 0.96, args: { key: "CTRL+0" }, label: "Yakınlaştırmayı sıfırla" };
  }
  const backToApp = raw.match(/^(.+?)\s+geri\s+(?:d[öo]n|bakal[ıi]m|ge[çc])(?:\s+abi)?$/iu);
  if (backToApp) {
    const target = resolveAppTarget(backToApp[1]);
    if (target && isKnownAppTarget(target)) {
      return { kind: "manage_window", confidence: 0.94, args: { action: "focus", target }, label: `"${target}" penceresine dön` };
    }
  }
  const normalizedWinPrefix = f.replace(/^(?:asagida|altta|simge durumunda(?:ki)?|arkada|arka planda(?:ki)?)\s+(?:acik\s+olan\s+)?/, "");
  const winAct = normalizedWinPrefix.match(/^(.+?)\s+(?:penceresini\s+)?(odakla|one getir|genislet|kucult|simge durumuna(?:\s+getir)?|asagi indir|buyut|tam ekran yap|tamamen kapat|kapat)$/);
  if (winAct && !/sekme/.test(winAct[1]) && !/^(bilgisayari|sistemi|muzigi|videoyu|gorusmeyi|oturumu|canli gorusmeyi)$/.test(winAct[1].trim())) {
    const winActTargetRaw = stripTurkishObjectSuffix(winAct[1].trim());
    const winActFirstWord = winActTargetRaw.split(/\s+/)[0] || "";
    if (!winActTargetRaw || ["bir", "su", "o", "bu", "hangi", "ne", "neden"].includes(winActFirstWord)) return null;
    const target = resolveAppTarget(winAct[1]);
    if (!target || !isKnownAppTarget(target)) return contextual();
    const verb = winAct[2];
    const action = verb.startsWith("kucult") || verb.startsWith("simge") || verb === "asagi indir" ? "minimize"
      : verb.startsWith("buyut") || verb.startsWith("tam ekran") || verb === "genislet" ? "maximize"
      : (verb === "kapat" || verb === "tamamen kapat") ? "close" : "focus";
    return {
      kind: "manage_window",
      confidence: 0.94,
      consequential: action === "close",
      args: { action, target, ...(verb === "tamamen kapat" ? { closeAll: true } : {}) },
      label: `"${target}" penceresi: ${action}`
    };
  }

  // 12. File listing & search
  const fComp = f.replace(/\bmasa\s+ustu(nu|nde|ne)?\b/g, "masaustu$1");
  const folderList = fComp.match(/^(masaustu(?:nu)?|indirilenler(?:i)?|belgeler(?:i)?|resimler(?:i)?)\s*(?:klasorunu\s*)?(?:listele|goster|icindekiler)$/);
  if (folderList) {
    const folder = folderList[1].startsWith("masaustu") ? "Masaüstü"
      : folderList[1].startsWith("indirilenler") ? "İndirilenler"
      : folderList[1].startsWith("belgeler") ? "Belgeler" : "Resimler";
    return { kind: "file_action", confidence: 0.97, args: { action: "list", path: folder }, label: `${folder} listele` };
  }
  const fileSearch = fComp.match(/^(masaustu|indirilenler|belgeler|resimler)(?:['’]?(?:nde|nda|de|da))?\s+(.+?)\s+(?:dosyasini\s+)?ara$/);
  if (fileSearch) {
    const folder = fileSearch[1] === "masaustu" ? "Masaüstü"
      : fileSearch[1] === "indirilenler" ? "İndirilenler"
      : fileSearch[1] === "belgeler" ? "Belgeler" : "Resimler";
    return { kind: "file_action", confidence: 0.94, args: { action: "search", path: folder, query: fileSearch[2].trim() }, label: `${folder} içinde ara` };
  }

  // 13. Web search & URLs
  const googleSearch = raw.match(/^google['’]?(?:da|de)?\s+(.+?)\s+ara$/i);
  if (googleSearch) {
    const q = encodeURIComponent(googleSearch[1].trim());
    return { kind: "open_url", confidence: 0.97, args: { url: `https://www.google.com/search?q=${q}` }, label: `Google'da ara: ${googleSearch[1].trim()}` };
  }
  const ytSearch = raw.match(/^youtube['’]?(?:da|de|ta|te)?\s+(.+?)\s+ara$/i);
  if (ytSearch) {
    const q = encodeURIComponent(ytSearch[1].trim());
    return { kind: "open_url", confidence: 0.97, args: { url: `https://www.youtube.com/results?search_query=${q}` }, label: `YouTube'da ara: ${ytSearch[1].trim()}` };
  }
  const generalSearch = raw.match(/^(.+?)\s+ara$/i);
  if (generalSearch) {
    const query = generalSearch[1].trim();
    if (query.length >= 2 && query.length <= 160 &&
        !/^(?:masaustu|indirilenler|belgeler|resimler)(?:nde|nda|de|da)?\b/i.test(query)) {
      const q = encodeURIComponent(query);
      return { kind: "open_url", confidence: 0.95, args: { url: `https://www.google.com/search?q=${q}` }, label: `Google'da ara: ${query}` };
    }
  }
  const urlMatch = raw.match(/^(https:\/\/\S+)(?:\s+a[çc])?$/i);
  if (urlMatch) {
    return { kind: "open_url", confidence: 0.98, args: { url: urlMatch[1] }, label: `Site aç: ${urlMatch[1]}` };
  }
  const domainOpen = raw.match(/^([a-z0-9-]+(?:\.[a-z]{2,})+)(?:['’]?(?:[ıiuü]))?\s+a[çc]$/i);
  if (domainOpen) {
    return { kind: "open_url", confidence: 0.95, args: { url: `https://${domainOpen[1].toLowerCase()}` }, label: `Site aç: ${domainOpen[1]}` };
  }

  // 14. Memory save / list
  const memPrefix = f.startsWith("hatirla ") || f.startsWith("not al ");
  if (memPrefix) {
    const body = raw.replace(/^\S+(?:\s+al)?\s+/i, "");
    const sepIdx = body.search(/[:=]/);
    if (sepIdx > 0) {
      const k = body.slice(0, sepIdx).trim();
      const v = body.slice(sepIdx + 1).trim();
      if (k && v) {
        return { kind: "remember_context", confidence: 0.96, args: { action: "save", key: k, value: v }, label: `Hafızaya kaydet: ${k}` };
      }
    }
  }
  if (/^(notlarimi goster|hafizayi goster|neleri hatirliyorsun)\??$/.test(f)) {
    return { kind: "remember_context", confidence: 0.96, args: { action: "list" }, label: "Hafızayı listele" };
  }

  // 15. Arithmetic
  const calcMatch = raw.match(/^(?:hesapla\s+)?([0-9][0-9\s.,+\-*/()×÷]{1,48})(?:\s*(?:ka[çc]\s*eder|ka[çc]|=?))?$/i);
  if (calcMatch && /[+\-*/×÷]/.test(calcMatch[1])) {
    try {
      const value = safeEvalArithmetic(calcMatch[1]);
      if (value !== undefined) {
        return { kind: "calculate", confidence: 0.98, expression: calcMatch[1].trim(), value, label: `Hesapla: ${calcMatch[1].trim()}` };
      }
    } catch {}
  }

  // 16. Cursor-free UIA click
  const clickMatch = raw.match(/^["“']?(.+?)[“”']?\s+(?:yazan\s+(?:yere|butona|d[üu]ğmeye|dugmeye|ba[ğg]lant[ıi]ya|linke|se[çc]ene[ğg]e|sohbete|klas[öo]re)|d[üu]ğmesine|dugmesine|butonuna|ba[ğg]lant[ıi]s[ıi]na|linkine|se[çc]ene[ğg]ine|bas|seç|dokun|vur)?\s*(?:t[ıi]kla|bas|seç|dokun|vur)$/iu);
  if (clickMatch && clickMatch[1].trim().length >= 2) {
    const isFolder = /klas[öo]r/iu.test(raw);
    const rawClickTarget = clickMatch[1].replace(/\s+yazan\s+\S+$/iu, "");
    if (isContextReferenceTarget(rawClickTarget)) return contextual();
    const query = stripTurkishObjectSuffix(rawClickTarget);
    return {
      kind: "uia_find_and_act",
      confidence: 0.91,
      args: { query, action: "invoke", ...(isFolder ? { doubleClick: true } : {}) },
      label: `Tıkla (imleçsiz): ${query}`
    };
  }

  const enterMatch = raw.match(/^(.+?)\s+(?:gir|bak)$/iu);
  if (enterMatch) {
    const rawPre = enterMatch[1];
    if (isContextReferenceTarget(rawPre) || isContextReferenceTarget(rawPre.replace(/\s+(?:sohbetine|grubuna|klas[öo]r[üu]ne)$/iu, ""))) return contextual();
    const isFolder = /klas[öo]r/iu.test(rawPre);
    const cleanedPre = rawPre
      .replace(/\s+yazan\s+(?:sohbete|gruba|klas[öo]re|yere|dosyaya)$/iu, "")
      .replace(/\s+(?:sohbetine|grubuna|klas[öo]r[üu]ne)$/iu, "");
    const target = stripTurkishObjectSuffix(cleanedPre);
    const app = QUICK_OPEN_ALIASES[foldTr(target)];
    if (app && !isFolder) {
      return { kind: "open_application", confidence: 0.92, args: { name: app }, label: `Uygulama aç: ${app}` };
    }
    if (target.length >= 2 && target.length <= 120) {
      return {
        kind: "uia_find_and_act",
        confidence: 0.85,
        args: { query: target, action: "invoke", ...(isFolder ? { doubleClick: true } : {}) },
        label: `Öğeyi aç: ${target}`
      };
    }
  }

  // 17. Open application / folder / Windows Settings / popular website
  const openMatch = f.match(/^(.+?)\s+(?:ac|baslat|calistir)$/);
  if (openMatch && openMatch[1].trim().length >= 2 && openMatch[1].trim().length <= 60) {
    const rawTarget = openMatch[1].trim();
    if (/^(ses|sesi(?:ni)?|parlaklik|dikte(?:yi)?|yeni sekme|canli gorusme(?:yi)?|gorusme(?:yi)?|oturum(?:u)?)$/.test(rawTarget) ||
        /\b(?:sesi(?:ni)?|mesaj[iı](?:n[iı])?|sohbeti(?:ni)?|fotografi(?:ni)?|gorseli(?:ni)?|resmi(?:ni)?|videoyu|videosunu|linki(?:ni)?|baglanti(?:yi|sini)?|dosya(?:yi|sini)?|klasor(?:u|unu)?|sekme(?:yi|sini)?|sayfa(?:yi|sini)?)$/.test(rawTarget)) {
      return isContextReferenceTarget(rawTarget) ? contextual() : null;
    }
    const strippedFold = foldTr(stripTurkishObjectSuffix(rawTarget));
    if (QUICK_WEB_ALIASES[strippedFold]) {
      return { kind: "open_url", confidence: 0.95, args: { url: QUICK_WEB_ALIASES[strippedFold] }, label: `Site aç: ${strippedFold}` };
    }
    if (isContextReferenceTarget(rawTarget)) return contextual();
    const name = resolveAppTarget(raw.replace(/\s+\S+$/, ""));
    const explicitApp = /\b(?:uygulamasi(?:ni)?|programi(?:ni)?|uygulama|program)$/.test(rawTarget) ||
      /\b(?:uygulamayi|programi)\s+ac$/.test(rawTarget);
    if (name && !/^(ses|sesi(?:ni)?|parlakl[ıi]k|dikte(?:yi)?|yeni sekme)$/i.test(name)) {
      if (!isKnownAppTarget(name) && !explicitApp) return null;
      return { kind: "open_application", confidence: 0.92, args: { name }, label: `Uygulama aç: ${name}` };
    }
  }

  return contextual();
}

const VOICE_FAST_PATH_MIN_CONFIDENCE = 0.97;
const VOICE_FAST_PATH_SYSTEM_ACTIONS = new Set([
  "volume_set",
  "volume_delta",
  "volume_mute",
  "brightness_get",
  "brightness_set",
  "brightness_delta",
  "screenshot",
  "screenshot_fullscreen",
  "media_play",
  "media_pause",
  "media_play_pause",
  "media_next",
  "media_prev",
  "media_stop"
]);

const VOICE_FAST_PATH_SAFE_KEYS = new Set([
  "CTRL+C", "CTRL+V", "CTRL+X", "CTRL+Z", "CTRL+Y", "CTRL+A", "CTRL+S",
  "CTRL+SHIFT+V", "CTRL+SHIFT+S", "CTRL+B", "CTRL+I", "CTRL+U", "CTRL+F", "CTRL+H",
  "CTRL+PLUS", "CTRL+MINUS", "CTRL+0",
  "WIN+D", "WIN+E", "WIN+I", "WIN+V", "WIN+H", "WIN+N", "WIN+A", "WIN+G", "WIN+M",
  "WIN+PERIOD", "WIN+TAB", "WIN+LEFT", "WIN+RIGHT", "WIN+SHIFT+S", "WIN+PRINTSCREEN",
  "ALT+TAB"
]);

function isVoiceFastPathIntent(intent) {
  if (!intent || intent.consequential === true) return false;
  if (typeof intent.confidence !== "number" || intent.confidence < VOICE_FAST_PATH_MIN_CONFIDENCE) {
    return false;
  }
  if (intent.kind === "stop_continuous_scroll" || intent.kind === "clear_annotations" || intent.kind === "lock_screen") return true;
  if (intent.kind === "system_control" && VOICE_FAST_PATH_SYSTEM_ACTIONS.has(intent.args?.action)) {
    return true;
  }
  if (intent.kind === "press_key" && VOICE_FAST_PATH_SAFE_KEYS.has(intent.args?.key)) {
    return true;
  }
  if (intent.kind === "media_control") {
    return ["set_rate", "seek", "get_state", "get_time"].includes(intent.args?.action);
  }
  if (intent.kind === "browser_tabs") {
    return ["back", "forward", "reload"].includes(intent.args?.action);
  }
  return false;
}

module.exports = {
  VOICE_FAST_PATH_MIN_CONFIDENCE,
  foldTr,
  isVoiceFastPathIntent,
  normalizeSpokenCorrection,
  parseLocalIntent,
  resolveContextualIntent,
  safeEvalArithmetic
};
