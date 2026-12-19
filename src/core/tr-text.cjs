function foldTr(text, {
  trim = false,
  collapseWhitespace = false,
  stripTrailingPunct = false,
  stripDiacritics = false,
  alnumOnly = false
} = {}) {
  let s = String(text || "");
  if (stripDiacritics) {
    s = s
      .replace(/[Iıİ]/g, "i")
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLocaleLowerCase("tr-TR");
  } else {
    s = s
      .normalize("NFKC")
      .replace(/İ/g, "i")
      .replace(/I/g, "ı")
      .toLocaleLowerCase("tr-TR")
      .replace(/ı/g, "i")
      .replace(/ö/g, "o")
      .replace(/ü/g, "u")
      .replace(/ş/g, "s")
      .replace(/ç/g, "c")
      .replace(/ğ/g, "g");
  }
  if (alnumOnly) {
    s = s.replace(/[^\p{L}\p{N}]/gu, "");
  }
  if (stripTrailingPunct) {
    s = s.replace(/[.!?…]+$/g, "");
  }
  if (collapseWhitespace) {
    s = s.replace(/\s+/g, " ");
  }
  if (trim) {
    s = s.trim();
  }
  return s;
}

function foldTrQuery(text) {
  return foldTr(text, {
    stripTrailingPunct: true,
    collapseWhitespace: true,
    trim: true
  });
}

function foldTrName(text) {
  return foldTr(text, {
    stripDiacritics: true,
    alnumOnly: true
  });
}

function levenshtein(a, b) {
  const sa = String(a || "");
  const sb = String(b || "");
  const m = sa.length;
  const n = sb.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = sa.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === sb.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function levenshteinSimilarity(a, b, { minLength = 1, maxLengthDiffRatio = 1 } = {}) {
  const sa = String(a || "");
  const sb = String(b || "");
  if (sa.length < minLength || sb.length < minLength) return 0;
  const maxLen = Math.max(sa.length, sb.length);
  if (maxLen === 0) return 1;
  if (maxLengthDiffRatio < 1 && Math.abs(sa.length - sb.length) > Math.ceil(maxLen * maxLengthDiffRatio)) {
    return 0;
  }
  return 1 - levenshtein(sa, sb) / maxLen;
}

module.exports = {
  foldTr,
  foldTrName,
  foldTrQuery,
  levenshtein,
  levenshteinSimilarity
};
