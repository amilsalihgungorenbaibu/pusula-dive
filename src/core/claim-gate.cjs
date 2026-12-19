const { foldTrQuery: foldTr } = require("./tr-text.cjs");

const CLAIM_WINDOW_MS = 12_000;

const SUCCESS_CLAIM_FOLDED_RE = new RegExp(
  "(?:^|[^a-z0-9])(?:" + [
    "yaptim", "actim", "acti", "actigim", "sildim", "sildi", "tasidim", "tasindi",
    "kilitledim", "kilitlendi", "kilitledi", "ayarladim", "ayarlandi", "kapattim",
    "kapandi", "kapatti", "gonderdim", "gonderildi", "gectim", "gecildi", "ekledim",
    "eklendi", "duzelttim", "duzeltildi", "basardim", "basariyla", "tamamlandi",
    "hallettim", "koydum", "oynattim", "durdurdum", "durduruldu", "artirdim",
    "artirildi", "azalttim", "kistim", "kisildi", "acildi", "degistirdim",
    "degistirildi", "sectim", "secildi", "tamamladi", "tamamladim", "sessize",
    "uyuttum", "uykuya", "kopyaladim", "kopyalandi", "kaydettim", "kaydedildi",
    "girdim", "girildi", "yazdim", "yazildi", "tikladim", "tamamdir", "hazir",
    "oldu", "oldu bu", "yapildi", "kapatildi", "silindi", "getirdim", "getirildi",
    "sardim", "sarildi", "baslattim", "baslatildi", "duraklattim", "duraklatildi",
    "kaldirdim", "kaldirildi", "temizledim", "temizlendi", "hizlandirdim",
    "yavaslattim", "olusturdum", "olusturuldu", "cizdim", "cizildi"
  ].join("|") + ")(?=$|[^a-z0-9])",
  "u"
);

const FAILURE_DENIAL_FOLDED_RE = new RegExp(
  "(?:^|[^a-z0-9])(?:" + [
    "ilerletemedim", "ilerletilemiyor", "ilerlemiyor", "degismedi", "degismiyor",
    "yapamadim", "acilmadi", "acilamadi", "acilmiyor", "kapanmadi", "kapanmiyor",
    "calismadi", "calismiyor", "bulamadim", "bulunamadi", "goremedim",
    "basarisiz", "hata verdi", "olmadi", "olmuyor", "tiklanmiyor",
    "secilemedi", "girilemedi", "donmedi", "gecilemedi", "etkinlesmedi"
  ].join("|") + ")(?=$|[^a-z0-9])",
  "u"
);

function hasSuccessClaim(text) {
  if (typeof text !== "string" || !text.trim()) return false;
  const folded = foldTr(text);
  if (FAILURE_DENIAL_FOLDED_RE.test(folded)) return false;
  return SUCCESS_CLAIM_FOLDED_RE.test(folded);
}

function isOutcomeUnverified(outcome, now = Date.now()) {
  if (!outcome || typeof outcome !== "object") return false;
  if (outcome.at && now - outcome.at > CLAIM_WINDOW_MS) return false;
  return outcome.ok === false || outcome.verified === false;
}

function verificationClaimGate(text, outcome, now = Date.now()) {
  if (typeof text !== "string" || !text.trim()) return text;
  if (!isOutcomeUnverified(outcome, now)) return text;
  if (!hasSuccessClaim(text)) return text;
  return "Bu adımı doğrulayamadım; ekranda istediğin sonuç henüz görünmüyor olabilir. İstersen tekrar deneyeyim.";
}

module.exports = {
  CLAIM_WINDOW_MS,
  hasSuccessClaim,
  isOutcomeUnverified,
  verificationClaimGate
};
