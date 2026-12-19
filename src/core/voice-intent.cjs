const { randomUUID } = require("node:crypto");

const YES_WORDS = new Set(["evet", "onayla", "onay", "onaylıyorum", "onaylarım", "tamam", "olur", "yap", "yapabilirsin", "devam", "kabul", "aynen", "peki", "pekala", "hadi"]);
const NO_WORDS = new Set(["hayır", "hayir", "iptal", "vazgeç", "vazgec", "yapma", "reddet", "olmaz", "durdur", "dur"]);
const ORDINALS = new Map([
  ["bir", 0], ["birinci", 0], ["ilk", 0], ["1", 0],
  ["iki", 1], ["ikinci", 1], ["2", 1],
  ["üç", 2], ["uç", 2], ["üçüncü", 2], ["3", 2],
  ["dört", 3], ["dördüncü", 3], ["4", 3]
]);

function tokenize(text) {
  return String(text || "")
    .toLocaleLowerCase("tr-TR")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/u)
    .filter(Boolean);
}

// Son söylenen karar kelimesi kazanır; ne evet ne hayır varsa undefined döner.
function matchApproval(text) {
  const words = tokenize(text);
  for (let i = words.length - 1; i >= 0; i--) {
    if (NO_WORDS.has(words[i])) return false;
    if (YES_WORDS.has(words[i])) return true;
  }
  return undefined;
}

function matchChoice(text, options) {
  if (!Array.isArray(options) || options.length === 0) return undefined;
  const words = tokenize(text);
  if (words.length === 0) return undefined;
  const lastWords = words.slice(-4);
  for (let i = lastWords.length - 1; i >= 0; i--) {
    const index = ORDINALS.get(lastWords[i]);
    if (index !== undefined && index < options.length) return index;
  }
  const spoken = ` ${words.join(" ")} `;
  let best;
  options.forEach((option, index) => {
    const label = tokenize(option).join(" ");
    if (label.length >= 3 && spoken.includes(` ${label} `)) {
      if (!best || label.length > best.length) best = { index, length: label.length };
    }
  });
  return best?.index;
}

function createChoiceGate({ onRequest = () => {}, onClear = () => {}, timeoutMs = 60_000 } = {}) {
  let pending;

  function settle(index, reason) {
    if (!pending) return false;
    const current = pending;
    pending = undefined;
    clearTimeout(current.timer);
    onClear({ requestId: current.requestId, index, reason });
    current.resolve(index);
    return true;
  }

  return Object.freeze({
    request({ question, options }) {
      if (pending) settle(-1, "Yeni soru geldi.");
      const requestId = randomUUID();
      return new Promise((resolve) => {
        const timer = setTimeout(() => settle(-1, "Süre doldu."), timeoutMs);
        pending = { requestId, resolve, timer, options };
        onRequest({ requestId, question, options });
      });
    },
    respond(requestId, index) {
      if (!pending || pending.requestId !== requestId) return false;
      if (!Number.isInteger(index) || index < 0 || index >= pending.options.length) return false;
      return settle(index, "Seçildi.");
    },
    cancelAll(reason = "Oturum durduruldu.") {
      return settle(-1, reason);
    },
    pendingOptions: () => pending?.options,
    pendingId: () => pending?.requestId,
    hasPending: () => Boolean(pending)
  });
}

const ENGLISH_META_THOUGHT_RE = /(?:^|[\s.!?]["'”’]?)\s*(?:\d+\.\s+\*\*[A-Z][A-Za-z0-9\s/-]{2,48}:\*\*|[-*]\s+\*\*(?:Synthesize|Actionable|Findings|Evidence|Summary|Response|Next\s+Steps|Reasoning|Analysis)[A-Za-z0-9\s/-]{0,40}:\*\*|Synthesize findings\s*:|Actionable advice\s*:|Thinking [Pp]rocess\s*:|Internal reasoning\s*:|Response strategy\s*:|Note to self\s*:|State whether the user\b|Provide immediate steps\b|Let(?:'s| us) (?:refine|ensure|double[- ]check|review|summarize|provide|make sure|verify|respond|address|craft|structure)\b|The user (?:wants|asked|is asking|said|requested|confirmed|just)\b|The task is (?:complete|done|finished)\b|I (?:have|will|need to|should|am going to) (?:now |already )?(?:initiated?|completed?|clicked?|performed?|executed?|inform|tell|let|respond|confirm|answer|call|use|check|open|close|delete|search|download)\b|I(?:'ll| am) (?:clicking|opening|closing|typing|searching|checking|informing|going to)\b|Let me (?:check|click|open|close|inform|tell|respond|call|try|find|verify)\b|Tell me what\b|What would you like\b|Please tell me\b|Action (?:completed|succeeded|failed)\b|Looking at the (?:screen|screenshot|image)\b|Based on the (?:screen|screenshot|tool)\b|Now I will\b|Next,?\s*I (?:will|should|need to)\b)/i;

const PYTHON_TOOL_CALL_RE = /(?:^|\s)[a-z][a-z0-9]*(?:_[a-z0-9]+)+\s*\(\s*(?:[a-z_][a-z0-9_]*\s*=|['"{[\d-])[\s\S]*$/i;
const PYTHON_TOOL_CALL_TEST_RE = /(?:^|\s)[a-z][a-z0-9]*(?:_[a-z0-9]+)+\s*\(\s*(?:[a-z_][a-z0-9_]*\s*=|['"{[\d-])/i;
const TR_VERB_SUFFIX_RE = /(?:[ıiuü]yorum|yorum|[dt][ıiuü]m|ece[ğg]im|aca[ğg][ıi]m|eyim|ay[ıi]m)$/u;

function stripTrVerbTail(word) {
  const stem = String(word || "").replace(TR_VERB_SUFFIX_RE, "");
  return stem.length >= 2 ? stem : "";
}

function sanitizeAssistantTranscript(text) {
  if (typeof text !== "string") return "";
  const cleaned = text
    .replace(/```(?:json|tool_code|tool_outputs|python)?[\s\S]*?```/gi, " ")
    .replace(/(?:^|\s)-[a-z0-9_-]+\s*\{[\s\S]*$/i, " ")
    .replace(/(?:^|\s)[a-z][a-z0-9]*(?:_[a-z0-9]+)+\s*\{[\s\S]*$/i, " ")
    .replace(PYTHON_TOOL_CALL_RE, " ")
    .replace(/(?:^|\s)Eylem sonrası ekran\s*:?[\s\S]*$/i, " ")
    .replace(/(?:^|\s)\{?\s*"?output"?\s*:\s*\{[\s\S]*$/i, " ")
    .replace(/(?:^|\s)\{[\s\S]*(?:"?(?:executed|cursorFree|activeWindow|screenChanged|hwnd|patternUsed)"?\s*:|Eylem sonrası ekran)[\s\S]*$/i, " ")
    .replace(/(?:^|\s)(?:tool_code|tool_outputs|call:[a-z0-9_.-]+)\b[\s\S]*$/i, " ")
    .replace(new RegExp(`${ENGLISH_META_THOUGHT_RE.source}[\\s\\S]*$`, "i"), (m) => {
      const lead = m.match(/^[\s]*([.!?])/);
      return lead ? lead[1] : " ";
    })
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+[-–—]\s*$/, "")
    .trim();
  if (/^(?:[,;:{}[\]()]+|[-–—]+|output:?|Eylem sonrası ekran:?)$/i.test(cleaned)) return "";
  return cleaned;
}

function hasLeakedToolSyntax(text) {
  if (typeof text !== "string") return false;
  return /(?:^|\s)-[a-z0-9_-]+\s*\{|(?:^|\s)[a-z][a-z0-9]*(?:_[a-z0-9]+)+\s*\{|\{?\s*"?output"?\s*:\s*\{|Eylem sonrası ekran|"?(?:cursorFree|activeWindow|screenChanged|patternUsed)"?\s*:|(?:^|\s)(?:tool_code|tool_outputs|call:[a-z0-9_.-]+)\b/i.test(text) ||
    PYTHON_TOOL_CALL_TEST_RE.test(text) ||
    ENGLISH_META_THOUGHT_RE.test(text);
}

function isNearDuplicateAssistantText(prev, next) {
  const a = tokenize(prev);
  const b = tokenize(next);
  if (a.length === 0 || b.length === 0) return false;
  const sa = a.join(" ");
  const sb = b.join(" ");
  if (sa === sb) return true;
  if ((sa.includes(sb) || sb.includes(sa)) && Math.min(a.length, b.length) >= 1 && Math.max(a.length, b.length) <= 8) {
    return true;
  }
  if (b.length <= 2 && sa.endsWith(sb)) return true;
  if (b.length <= 2) {
    const nextStem = stripTrVerbTail(b[b.length - 1]);
    const prevStem = stripTrVerbTail(a[a.length - 1]);
    if (nextStem && prevStem && nextStem === prevStem) return true;
  }
  const setA = new Set(a);
  const overlap = b.filter((w) => setA.has(w)).length;
  const ratio = overlap / Math.max(a.length, b.length);
  return ratio >= 0.72 && Math.max(a.length, b.length) <= 8;
}

const VOICE_STOP_MEDIA_RE = /\b(?:müziği|muzigi|videoyu|şarkıyı|sarkiyi|sesi)\b/iu;
const VOICE_STOP_RESUME_RE = /\b(?:başla|basla|devam|yazmaya|yazalım|yazalim)\b/iu;
const VOICE_STOP_ACTION_VERB_RE = /^(?:yaz|tıkla|tikla|aç|ac|gir|git|seç|sec|bas|kapat|sil|çiz|ciz|yap|getir|büyüt|buyut|küçült|kucult|dön|don|geç|gec|kaydır|kaydir|in|çık|cik)$/u;
const VOICE_STOP_CONDITIONAL_RE = /\bdur\s+(?:deyince(?:ye)?|diyene|dediğimde|dedigimde|demedikçe|demedikce)\b|\bdurana\s+kadar\b/iu;
const VOICE_LEAVE_NOTE_RE = /\b(?:not|ifade|işaret|isaret|etiket|iz|mesaj|yorum|simge|çerçeve|cerceve|kutu|ok)\s+b[ıi]rak/iu;

function isVoiceStopCommand(text) {
  const words = tokenize(text);
  if (words.length === 0) return false;
  const joined = words.join(" ");
  if (VOICE_STOP_MEDIA_RE.test(joined)) return false;
  if (VOICE_STOP_CONDITIONAL_RE.test(joined)) return false;
  if (VOICE_LEAVE_NOTE_RE.test(joined)) return false;
  if (/\b(?:durma|durmadan|duraklamadan)\b/u.test(joined)) return false;
  const tail = words.slice(-2).join(" ");
  const lastWord = words[words.length - 1];
  if (VOICE_STOP_RESUME_RE.test(tail) || VOICE_STOP_ACTION_VERB_RE.test(lastWord)) return false;
  if (words.includes("dursana")) return true;
  const durCount = words.filter((w) => w === "dur" || w === "durdur").length;
  if (durCount >= 2) return true;
  const hayirCount = words.filter((w) => w === "hayır" || w === "hayir").length;
  if (hayirCount >= 2) return true;
  if (/(?:öyle değil|oyle degil).*(?:öyle değil|oyle degil)|yanl[ıi][şs]\s+(?:abi|yap[ıi]yorsun|siliyorsun|t[ıi]klad[ıi]n|yaz[ıi]yorsun)|metni\s+siliyorsun|\bniye\s+(?:hepsini|bunlar[ıi]|onlar[ıi]|kapat[ıi]yorsun|siliyorsun|artt?[ıi]r[ıi]yorsun|de[ğg]i[şs]tiriyorsun)\b|\bben\s+sana\s+(?:kapat|sil|yap|bas)\s+m[ıi]\s+dedim\b/u.test(joined)) {
    return true;
  }
  if (/^(?:(?:abi|kanka|karde[şs]im|hocam|hay[ıi]r|tamam|l[üu]tfen|ya|ulan|pusula(?:\s+dive)?)\s+){0,2}(?:dur|durdur|dursana|yeter|kapatma|dokunma|elleme)\b/u.test(joined)) {
    return true;
  }
  const last = words[words.length - 1];
  if (last === "dur" || last === "durdur") return true;
  if (words.length <= 5 && (durCount >= 1 || last === "yazma" || last === "kes")) {
    return true;
  }
  if (words.length >= 2 && words.length <= 5 && (last === "bırak" || last === "birak") &&
      /^(?:işlemi|islemi|onu|bunu|tamam|artık|artik|yazmayı|yazmayi|kaydırmayı|kaydirmayi)\b/u.test(joined)) {
    return true;
  }
  return false;
}

module.exports = { createChoiceGate, hasLeakedToolSyntax, isNearDuplicateAssistantText, isVoiceStopCommand, matchApproval, matchChoice, sanitizeAssistantTranscript };
