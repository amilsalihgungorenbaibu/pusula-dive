const { foldTrQuery } = require("./tr-text.cjs");

const STRUCTURED_RISK_KINDS = Object.freeze([
  "send",
  "delete",
  "pay",
  "close-unsaved",
  "password",
  "overwrite",
  "install",
  "share"
]);

const RISK_LABELS_TR = Object.freeze({
  send: "Dışarıya mesaj/e-posta gönderimi",
  delete: "Kalıcı silme işlemi",
  pay: "Ödeme veya satın alma işlemi",
  "close-unsaved": "Kaydedilmemiş değişikliği olan pencereyi kapatma",
  password: "Parola/gizli alan işlemi",
  overwrite: "Mevcut verinin üzerine yazma",
  install: "Kurulum veya sistem değişikliği",
  share: "Yayınlama veya dosya paylaşma"
});

const UNSAVED_TITLE_RE = /(?:^\*|•|\*$|\(\s*değiştirildi\s*\)|\(\s*modified\s*\)|unsaved|kaydedilmemiş)/iu;
const CARD_NUMBER_RE = /(?:\b\d{4}[\s-]?){3}\d{3,4}\b/;
const COMPOSER_TARGET_RE = /\b(?:mesaj|sohbet|yanit|yorum|e-?posta|mail|composer|input|gonder|send|reply|chat)\b/u;
const DRAFT_PRIVACY_RE = /\b(?:e-?posta|mail|mektup|dilekce|mesaj)\b[\s\S]{0,40}\b(?:tasla[gk]\w*|yaz\w*|hazirla\w*|olustur\w*|duzenle\w*)|\b(?:taslak|taslag\w*|draft)\b/u;

function normalizeDeclaredRisk(rawRisk) {
  if (!rawRisk || typeof rawRisk !== "string") return "";
  const clean = rawRisk.trim().toLowerCase().replace(/_/g, "-");
  if (clean === "purchase" || clean === "buy") return "pay";
  if (clean === "upload" || clean === "publish") return "share";
  if (clean === "replace") return "overwrite";
  if (clean === "close" || clean === "close-unsaved") return "close-unsaved";
  return STRUCTURED_RISK_KINDS.includes(clean) ? clean : "";
}

function evaluateStructuralRisk({ action, declaredRisk = "", activeWindow = null, baseRisk = null } = {}) {
  const base = baseRisk || { level: "safe", requiresApproval: false, needsPreflight: false, reason: "" };
  const reasons = [];
  let raisedRisk = "";

  const normalized = normalizeDeclaredRisk(declaredRisk);
  if (normalized) {
    raisedRisk = normalized;
    reasons.push(RISK_LABELS_TR[normalized] || `Riskli işlem (${normalized})`);
  }

  if (action?.type === "manage_window" && action.action === "close") {
    const title = String(activeWindow?.title || "");
    if (title && UNSAVED_TITLE_RE.test(title)) {
      raisedRisk = "close-unsaved";
      reasons.push(RISK_LABELS_TR["close-unsaved"]);
    }
  }

  if (action?.type === "type_text" && typeof action.text === "string" && CARD_NUMBER_RE.test(action.text)) {
    raisedRisk = "password";
    reasons.push("Kart numarası benzeri hassas veri yazımı engellendi / onay gerektiriyor");
  }

  if (action?.type === "press_key" && action.key === "ENTER") {
    const targetFolded = foldTrQuery(`${action.target || ""} ${action.purpose || ""}`);
    if (COMPOSER_TARGET_RE.test(targetFolded) && !/\b(?:ara|arama|search|url|adres)\b/u.test(targetFolded)) {
      if (!raisedRisk) raisedRisk = "send";
      reasons.push("Dolu mesaj kutusunda Enter gönderim riski taşıyor");
    }
  }

  // One-way latch: structural risk can only raise the gate, never lower it.
  if (raisedRisk) {
    return {
      level: "approval",
      requiresApproval: true,
      needsPreflight: true,
      riskKind: raisedRisk,
      reason: reasons.join(" · ")
    };
  }
  return { ...base, riskKind: base.requiresApproval ? "approval" : "safe" };
}

function isDraftPrivacyPrompt(utterance) {
  if (typeof utterance !== "string") return false;
  const folded = foldTrQuery(utterance);
  if (!folded) return false;
  // Exclude explicit screen-reading requests.
  if (/\b(?:ekran|ekrandaki|bunu|sunu|su\s+mail|okudugum|gorunen)\b/u.test(folded)) return false;
  return DRAFT_PRIVACY_RE.test(folded);
}

module.exports = {
  STRUCTURED_RISK_KINDS,
  evaluateStructuralRisk,
  isDraftPrivacyPrompt,
  normalizeDeclaredRisk
};
