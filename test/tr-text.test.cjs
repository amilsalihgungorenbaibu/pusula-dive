const test = require("node:test");
const assert = require("node:assert/strict");
const {
  foldTr,
  foldTrName,
  foldTrQuery,
  levenshtein,
  levenshteinSimilarity
} = require("../src/core/tr-text.cjs");

test("foldTr folds Turkish characters while preserving spacing and punctuation by default", () => {
  assert.equal(foldTr("İSTANBUL IĞDIR ÇĞÖŞÜ"), "istanbul igdir cgosu");
  assert.equal(foldTr("  Rapor_Özeti.docx  "), "  rapor_ozeti.docx  ");
  assert.equal(foldTr("Şişli / Çankaya!"), "sisli / cankaya!");
  assert.equal(foldTr(null), "");
  assert.equal(foldTr(undefined), "");
});

test("foldTr options trim, collapse whitespace, strip trailing punctuation, and fold diacritics", () => {
  assert.equal(foldTr("  Şu  an\tne   var?... ", { trim: true, collapseWhitespace: true }), "su an ne var?...");
  assert.equal(foldTrQuery("  İstanbul'da   hava   nasıl?!…"), "istanbul'da hava nasil");
  assert.equal(foldTrQuery("Sesi  %50   yap."), "sesi %50 yap");
  assert.equal(foldTrName("Örnek Grup — Café #2!"), "ornekgrupcafe2");
  assert.equal(foldTrName("IŞIK İŞARETİ"), "isikisareti");
});

test("levenshtein computes exact edit distance including empty and Turkish strings", () => {
  assert.equal(levenshtein("", ""), 0);
  assert.equal(levenshtein("", "abc"), 3);
  assert.equal(levenshtein("abc", ""), 3);
  assert.equal(levenshtein("ketebe", "ketebe"), 0);
  assert.equal(levenshtein("kitten", "sitting"), 3);
  assert.equal(levenshtein("undergravity", "antigravity"), 4);
});

test("levenshteinSimilarity enforces minLength and maxLengthDiffRatio thresholds", () => {
  assert.equal(levenshteinSimilarity("abc", "abc", { minLength: 4 }), 0);
  assert.equal(levenshteinSimilarity("abcd", "abcdefghij", { minLength: 4, maxLengthDiffRatio: 0.4 }), 0);
  assert.equal(levenshteinSimilarity("ornek", "ornek", { minLength: 5, maxLengthDiffRatio: 0.4 }), 1);
  const score = levenshteinSimilarity("antigravity", "undergravity", { minLength: 4, maxLengthDiffRatio: 0.45 });
  assert.equal(score, 1 - 4 / 12);
});
