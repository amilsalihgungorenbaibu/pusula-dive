const { foldTr, foldTrName: normalizeName, levenshteinSimilarity } = require("./tr-text.cjs");

function similarity(a, b) {
  return levenshteinSimilarity(a, b, { minLength: 5, maxLengthDiffRatio: 0.4 });
}

function matchesName(name, query) {
  const wanted = normalizeName(query);
  if (wanted.length < 4) return false;
  if (normalizeName(name) === wanted) return true;
  return name.split(/\s+/u).slice(0, -1).some((_, index, words) =>
    normalizeName(words.slice(0, index + 1).join(" ")) === wanted
  );
}

function tokenizeNormalized(value) {
  return foldTr(value, { stripDiacritics: true })
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/u)
    .filter((t) => t.length >= 3);
}

function fuzzyMatchScore(name, query) {
  const wanted = normalizeName(query);
  if (wanted.length < 5) return 0;
  const full = normalizeName(name);
  let best = similarity(full, wanted);
  const words = name.split(/\s+/u).filter(Boolean);
  const limit = Math.min(words.length, 6);
  for (let i = 0; i < limit; i++) {
    const prefix = normalizeName(words.slice(0, i + 1).join(" "));
    const score = similarity(prefix, wanted);
    if (score > best) best = score;
  }
  const qTokens = tokenizeNormalized(query);
  const nTokens = tokenizeNormalized(name);
  if (qTokens.length > 0 && nTokens.length > 0) {
    let stemHits = 0;
    for (const qt of qTokens) {
      if (nTokens.some((nt) => nt === qt || (qt.length >= 5 && nt.length >= 5 && nt.slice(0, 5) === qt.slice(0, 5)))) {
        stemHits++;
      }
    }
    if (stemHits === qTokens.length && qTokens.length >= 2) {
      best = Math.max(best, 0.84);
    } else if (stemHits >= 1 && nTokens.length === 1 && nTokens[0].length >= 5 &&
        qTokens.some((qt) => qt.length >= 5 && nTokens[0].slice(0, 5) === qt.slice(0, 5))) {
      best = Math.max(best, 0.78);
    }
  }
  return best;
}

const FALLBACK_ACTIONS = new Set(["invoke", "set_value", "toggle", "select", "focus"]);
const EDITABLE_ROLES = new Set(["textbox", "combobox", "document"]);

async function findAndAct(bridge, args, { canProceed = () => true } = {}) {
  try {
    return await bridge.uiaFindAct(args);
  } catch (error) {
    const action = args.action || "invoke";
    const occurrence = Number.isInteger(args.occurrence) ? args.occurrence : 1;
    if (!/Eslestirilen UIA ogesi bulunamadi/i.test(error?.message || "") ||
        occurrence !== 1 || !FALLBACK_ACTIONS.has(action)) throw error;

    const tree = await bridge.getUiaTree({
      hwnd: args.hwnd,
      role: args.role,
      maxElements: 200,
      excludePid: args.excludePid,
      ...(Number.isFinite(args.originX) ? { originX: args.originX } : {}),
      ...(Number.isFinite(args.originY) ? { originY: args.originY } : {}),
      ...(Number.isFinite(args.screenW) ? { screenW: args.screenW } : {}),
      ...(Number.isFinite(args.screenH) ? { screenH: args.screenH } : {})
    });
    const enabledElements = tree.elements.filter((element) => element.enabled && element.name);
    let matches = enabledElements.filter((element) => matchesName(element.name, args.query));
    if (matches.length > 1 && action === "set_value") {
      const editable = matches.filter((element) => EDITABLE_ROLES.has(String(element.role || "").toLowerCase()));
      if (editable.length === 1) matches = editable;
    }
    if (matches.length > 1) {
      throw new Error("Benzer adlı birden fazla öğe bulundu; daha açık bir ad belirtin.");
    }
    let resolved = matches[0];
    if (!resolved) {
      const fuzzy = enabledElements
        .map((element) => ({ element, score: fuzzyMatchScore(element.name, args.query) }))
        .filter((entry) => entry.score >= 0.72)
        .sort((a, b) => b.score - a.score);
      if (fuzzy.length === 1 || (fuzzy.length > 1 && fuzzy[0].score - fuzzy[1].score >= 0.08)) {
        resolved = fuzzy[0].element;
      } else if (fuzzy.length > 1) {
        if (action === "set_value") {
          const editableFuzzy = fuzzy.filter((entry) => EDITABLE_ROLES.has(String(entry.element.role || "").toLowerCase()));
          if (editableFuzzy.length === 1 || (editableFuzzy.length > 1 && editableFuzzy[0].score - editableFuzzy[1].score >= 0.08)) {
            resolved = editableFuzzy[0].element;
          }
        }
        if (!resolved) {
          throw new Error("Benzer adlı birden fazla öğe bulundu; daha açık bir ad belirtin.");
        }
      }
    }
    if (!resolved) {
      if (tree.elements.length >= 200) {
        throw new Error("Pencerede çok fazla öğe var; hedefi daha açık belirtin.");
      }
      throw new Error("Ekranda eşleşen öğe bulunamadı. Görünür olduğundan emin olun veya adını daha açık söyleyin.");
    }
    if (!canProceed()) throw new Error("Bilgisayar kontrolü kapandığı için işlem yapılmadı.");
    return bridge.uiaFindAct({ ...args, hwnd: tree.hwnd, query: resolved.name });
  }
}

module.exports = { findAndAct };
