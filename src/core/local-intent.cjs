const { DIRECT_LAUNCH_MAP } = require("./windows-apps.cjs");

function foldTr(text) {
  return String(text || "")
    .normalize("NFKC")
    .replace(/İ/g, "i")
    .replace(/I/g, "ı")
    .toLowerCase()
    .replace(/[ç]/g, "c")
    .replace(/[ğ]/g, "g")
    .replace(/[ı]/g, "i")
    .replace(/[ö]/g, "o")
    .replace(/[ş]/g, "s")
    .replace(/[ü]/g, "u")
    .replace(/[.!?…]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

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
  discord: "Discord"
});

const KNOWN_APP_TARGETS = new Set([...Object.values(QUICK_OPEN_ALIASES), ...Object.keys(DIRECT_LAUNCH_MAP)]);

function isKnownAppTarget(target) {
  return typeof target === "string" && KNOWN_APP_TARGETS.has(target);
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

function parseLocalIntent(input) {
  if (typeof input !== "string" || !input.trim()) return null;
  const raw = input.trim().replace(/[.!?…]+$/g, "").trim();
  const f = foldTr(raw);
  const fn = normalizeSpokenTurkishNumbers(f);

  // 1. Time / date (<1ms)
  if (/^(saat kac|saati soyle|bugun gunlerden ne|tarih ne|bugunun tarihi)\??$/.test(f)) {
    return { kind: "datetime", confidence: 0.99, label: "Saat ve tarih" };
  }

  // 2. Lock workstation
  if (/^(ekrani kilitle|bilgisayari kilitle|oturumu kilitle)$/.test(f)) {
    return { kind: "lock_screen", confidence: 0.98, consequential: true, label: "Bilgisayarı kilitle" };
  }

  // 5. Volume & Media (native <1ms, supports digits & spoken Turkish numbers like "elli")
  if (/^(ses kac|ses seviyesi kac|ses duzeyi kac)\??$/.test(f)) {
    return { kind: "system_control", confidence: 0.98, args: { action: "volume_get" }, label: "Ses seviyesi" };
  }
  const volNum = fn.match(/^(?:bilgisayar\s+)?sesi(?:ni)?\s*(?:yuzde\s*)?(\d{1,3})(?:\s*(?:%|yuzde))?\s*(?:yap|ayarla|olsun|getir)?$/);
  if (volNum) {
    const value = Math.max(0, Math.min(100, Number(volNum[1])));
    return { kind: "system_control", confidence: 0.99, args: { action: "volume_set", value }, label: `Sesi %${value} yap` };
  }
  const volDeltaUp = fn.match(/^sesi(?:ni)?\s*(?:yuzde\s*)?(\d{1,3})\s*(?:ac|artir|yukselt)$/);
  if (volDeltaUp) {
    const delta = Math.max(1, Math.min(100, Number(volDeltaUp[1])));
    return { kind: "system_control", confidence: 0.98, args: { action: "volume_delta", delta }, label: `Sesi +${delta} artır` };
  }
  const volDeltaDown = fn.match(/^sesi(?:ni)?\s*(?:yuzde\s*)?(\d{1,3})\s*(?:kis|azalt|dusur)$/);
  if (volDeltaDown) {
    const delta = -Math.max(1, Math.min(100, Number(volDeltaDown[1])));
    return { kind: "system_control", confidence: 0.98, args: { action: "volume_delta", delta }, label: `Sesi ${delta} kıs` };
  }
  if (/^(sesi kapat|sessize al|sesi sustur|mute)$/.test(f)) {
    return { kind: "system_control", confidence: 0.98, args: { action: "volume_mute", mute: true }, label: "Sessize al" };
  }
  if (/^(sessizden cikar|sesi acik yap|unmute)$/.test(f)) {
    return { kind: "system_control", confidence: 0.97, args: { action: "volume_mute", mute: false }, label: "Sesi aç" };
  }
  if (/^(sesi (?:biraz |cok )?(?:ac|artir|yukselt)|ses ac)$/.test(f)) {
    const delta = /cok/.test(f) ? 20 : 10;
    return { kind: "system_control", confidence: 0.97, args: { action: "volume_delta", delta }, label: `Sesi +${delta} artır` };
  }
  if (/^(sesi (?:biraz |cok )?(?:kis|azalt|dusur)|ses kis)$/.test(f)) {
    const delta = /cok/.test(f) ? -20 : -10;
    return { kind: "system_control", confidence: 0.97, args: { action: "volume_delta", delta }, label: `Sesi ${delta} kıs` };
  }
  if (/^(muzigi durdur|muzigi duraklat|videoyu durdur|oynat|devam et|duraklat)$/.test(f)) {
    return { kind: "system_control", confidence: 0.96, args: { action: "media_play_pause" }, label: "Medya oynat/duraklat" };
  }
  if (/^(sonraki sarki|sonraki parca|siradaki sarki|sarkiyi gec)$/.test(f)) {
    return { kind: "system_control", confidence: 0.97, args: { action: "media_next" }, label: "Sonraki parça" };
  }
  if (/^(onceki sarki|onceki parca|geri sar)$/.test(f)) {
    return { kind: "system_control", confidence: 0.97, args: { action: "media_prev" }, label: "Önceki parça" };
  }

  // 4. System info (RAM / battery / volume)
  if (/^(pil durumu|pil kac|sarj kac|sarj durumu|ram durumu|bellek durumu|sistem bilgisi|sistem durumu)\??$/.test(f)) {
    return { kind: "system_control", confidence: 0.98, args: { action: "system_info" }, label: "Sistem durumu" };
  }

  // 8. Browser tabs
  if (/^(sekmeleri listele|acik sekmeler|tarayici sekmeleri)$/.test(f)) {
    return { kind: "browser_tabs", confidence: 0.98, args: { action: "list" }, label: "Sekmeleri listele" };
  }
  if (/^(yeni sekme|yeni sekme ac)$/.test(f)) {
    return { kind: "browser_tabs", confidence: 0.98, args: { action: "new_tab" }, label: "Yeni sekme aç" };
  }
  if (/^(sekmeyi kapat|aktif sekmeyi kapat|bu sekmeyi kapat)$/.test(f)) {
    return { kind: "browser_tabs", confidence: 0.97, args: { action: "close" }, label: "Aktif sekmeyi kapat" };
  }
  if (/^(geri git|onceki sayfa)$/.test(f)) {
    return { kind: "browser_tabs", confidence: 0.95, args: { action: "back" }, label: "Tarayıcıda geri git" };
  }
  if (/^(ileri git|sonraki sayfa)$/.test(f)) {
    return { kind: "browser_tabs", confidence: 0.95, args: { action: "forward" }, label: "Tarayıcıda ileri git" };
  }
  if (/^(sayfayi yenile|yenile)$/.test(f)) {
    return { kind: "browser_tabs", confidence: 0.95, args: { action: "reload" }, label: "Sayfayı yenile" };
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
  const switchTab = raw.match(/^(.+?)\s+sekmesine\s+(?:ge[çc]|a[çc])$/i);
  if (switchTab) {
    const query = stripTurkishObjectSuffix(switchTab[1]);
    return { kind: "browser_tabs", confidence: 0.96, args: { action: "activate", query }, label: `"${query}" sekmesine geç` };
  }

  // 9. Scroll (cursor-free)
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
  if (/^(?:hizli\s+)?asagi(?:\s+dogru)?\s+in$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "down", mode: "large", steps: 4 }, label: "Aşağı kaydır" };
  }
  if (/^(?:hizli\s+)?yukari(?:\s+dogru)?\s+in$/.test(f)) {
    return { kind: "scroll_window", confidence: 0.96, args: { direction: "up", mode: "large", steps: 4 }, label: "Yukarı kaydır" };
  }

  // 10. Clipboard
  if (/^(panoyu oku|panoda ne var|kopyalanan ne)\??$/.test(f)) {
    return { kind: "clipboard_action", confidence: 0.98, args: { action: "read" }, label: "Panoyu oku" };
  }
  const clipWrite = raw.match(/^panoya\s+(.+?)\s+(?:kopyala|yaz)$/i);
  if (clipWrite) {
    return { kind: "clipboard_action", confidence: 0.96, args: { action: "write", text: clipWrite[1].trim() }, label: "Panoya kopyala" };
  }

  // 11. Windows list & management
  if (/^(acik pencereler|pencereleri listele|acik uygulamalar)\??$/.test(f)) {
    return { kind: "list_windows", confidence: 0.98, args: {}, label: "Açık pencereleri listele" };
  }
  const winAct = f.match(/^(.+?)\s+(?:penceresini\s+)?(odakla|one getir|kucult|simge durumuna|buyut|tam ekran yap|kapat)$/);
  if (winAct && !/sekme/.test(winAct[1]) && !/^(bilgisayari|sistemi|muzigi|videoyu|gorusmeyi|oturumu|canli gorusmeyi)$/.test(winAct[1].trim())) {
    const winActTargetRaw = stripTurkishObjectSuffix(winAct[1].trim());
    const winActFirstWord = winActTargetRaw.split(/\s+/)[0] || "";
    if (!winActTargetRaw || ["bir", "su", "o", "bu", "hangi", "ne", "neden"].includes(winActFirstWord)) return null;
    const target = resolveAppTarget(winAct[1]);
    if (!target || !isKnownAppTarget(target)) return null;
    const verb = winAct[2];
    const action = verb.startsWith("kucult") || verb.startsWith("simge") ? "minimize"
      : verb.startsWith("buyut") || verb.startsWith("tam") ? "maximize"
      : verb === "kapat" ? "close" : "focus";
    return {
      kind: "manage_window",
      confidence: 0.94,
      consequential: action === "close",
      args: { action, target },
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
  const clickMatch = raw.match(/^["“']?(.+?)[“”']?\s+(?:d[üu]ğmesine|dugmesine|butonuna|ba[ğg]lant[ıi]s[ıi]na|linkine|se[çc]ene[ğg]ine|bas|seç|dokun|vur)?\s*(?:t[ıi]kla|bas|seç|dokun|vur)$/iu);
  if (clickMatch && clickMatch[1].trim().length >= 2) {
    const query = stripTurkishObjectSuffix(clickMatch[1]);
    return { kind: "uia_find_and_act", confidence: 0.91, args: { query, action: "invoke" }, label: `Tıkla (imleçsiz): ${query}` };
  }

  const enterMatch = raw.match(/^(.+?)\s+gir$/iu);
  if (enterMatch) {
    const target = stripTurkishObjectSuffix(enterMatch[1].replace(/\s+(?:sohbetine|grubuna)$/iu, ""));
    const app = QUICK_OPEN_ALIASES[foldTr(target)];
    if (app) {
      return { kind: "open_application", confidence: 0.92, args: { name: app }, label: `Uygulama aç: ${app}` };
    }
    if (target.length >= 2 && target.length <= 120) {
      return { kind: "uia_find_and_act", confidence: 0.85, args: { query: target, action: "invoke" }, label: `Öğeyi aç: ${target}` };
    }
  }

  // 17. Open application / folder / Windows Settings / popular website
  const openMatch = f.match(/^(.+?)\s+(?:ac|baslat|calistir)$/);
  if (openMatch && openMatch[1].trim().length >= 2 && openMatch[1].trim().length <= 60) {
    const rawTarget = openMatch[1].trim();
    if (/^(ses|parlaklik|dikte(?:yi)?|yeni sekme|canli gorusme(?:yi)?|gorusme(?:yi)?|oturum(?:u)?)$/.test(rawTarget)) {
      return null;
    }
    const strippedFold = foldTr(stripTurkishObjectSuffix(rawTarget));
    if (QUICK_WEB_ALIASES[strippedFold]) {
      return { kind: "open_url", confidence: 0.95, args: { url: QUICK_WEB_ALIASES[strippedFold] }, label: `Site aç: ${strippedFold}` };
    }
    const name = resolveAppTarget(raw.replace(/\s+\S+$/, ""));
    if (name && !/^(ses|parlakl[ıi]k|dikte(?:yi)?|yeni sekme)$/i.test(name)) {
      return { kind: "open_application", confidence: 0.92, args: { name }, label: `Uygulama aç: ${name}` };
    }
  }

  return null;
}

module.exports = {
  foldTr,
  parseLocalIntent,
  safeEvalArithmetic
};
