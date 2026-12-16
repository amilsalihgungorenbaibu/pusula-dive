const { randomUUID } = require("node:crypto");

const YES_WORDS = new Set(["evet", "onayla", "onaylıyorum", "onaylarım", "tamam", "olur", "yap", "yapabilirsin", "devam", "kabul"]);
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

module.exports = { createChoiceGate, matchApproval, matchChoice };
