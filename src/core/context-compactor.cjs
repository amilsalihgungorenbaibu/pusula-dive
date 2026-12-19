const DEFAULT_MAX_VERBATIM_TURNS = 12;
const DEFAULT_KEEP_RECENT_TURNS = 6;
const DEFAULT_CHAR_BUDGET = 12_000;
const DEFAULT_WATERMARK_RATIO = 0.85;

function createContextCompactor({
  maxVerbatimTurns = DEFAULT_MAX_VERBATIM_TURNS,
  keepRecentTurns = DEFAULT_KEEP_RECENT_TURNS,
  charBudget = DEFAULT_CHAR_BUDGET,
  watermarkRatio = DEFAULT_WATERMARK_RATIO
} = {}) {
  const maxTurns = Math.max(2, Number(maxVerbatimTurns) || DEFAULT_MAX_VERBATIM_TURNS);
  const keepRecent = Math.max(1, Math.min(maxTurns - 1, Number(keepRecentTurns) || DEFAULT_KEEP_RECENT_TURNS));
  const budget = Math.max(800, Number(charBudget) || DEFAULT_CHAR_BUDGET);
  const ratio = Math.max(0.5, Math.min(0.95, Number(watermarkRatio) || DEFAULT_WATERMARK_RATIO));
  const charWatermark = Math.round(budget * ratio);

  let windowIndex = 1;
  let compactedSummary = "";
  let compactedCount = 0;
  const seenApps = new Set();
  const resolvedErrors = [];

  function entryText(entry) {
    return typeof entry === "string" ? entry : String(entry?.summary || "");
  }

  function compactEntries(entries) {
    const lines = [];
    for (const item of entries) {
      const text = entryText(item).trim();
      if (!text) continue;
      if (item && typeof item === "object" && item.app) seenApps.add(String(item.app).slice(0, 40));
      if (/HATA|başarısız|doğrulanamadı/i.test(text) && resolvedErrors.length < 6) {
        resolvedErrors.push(text.slice(0, 90));
      }
      lines.push(text.slice(0, 100));
    }
    compactedCount += entries.length;
    const parts = [];
    if (compactedSummary) parts.push(compactedSummary);
    const tail = lines.slice(-6).join(" | ");
    if (tail) parts.push(tail);
    let summary = parts.join(" · ");
    if (summary.length > 900) summary = `…${summary.slice(-899)}`;
    compactedSummary = summary;
  }

  return Object.freeze({
    compactIfNeeded(history) {
      const list = Array.isArray(history) ? history : [];
      const totalChars = list.reduce((acc, item) => acc + entryText(item).length, compactedSummary.length);
      if (list.length <= maxTurns && totalChars < charWatermark) {
        return {
          windowIndex,
          compactedSummary,
          compactedCount,
          recentHistory: list,
          didCompact: false,
          seenApps: Array.from(seenApps)
        };
      }
      const evictCount = Math.max(1, list.length - keepRecent);
      const evicted = list.slice(0, evictCount);
      const kept = list.slice(evictCount);
      compactEntries(evicted);
      windowIndex++;
      return {
        windowIndex,
        compactedSummary,
        compactedCount,
        recentHistory: kept,
        didCompact: true,
        seenApps: Array.from(seenApps),
        resolvedErrors: resolvedErrors.slice()
      };
    },
    formatForPrompt(history) {
      const view = this.compactIfNeeded(history);
      const lines = [];
      if (view.compactedSummary) {
        lines.push(`Önceki özet (${view.compactedCount} adım): ${view.compactedSummary}`);
      }
      if (view.recentHistory.length > 0) {
        lines.push("Son adımlar:");
        for (const item of view.recentHistory) {
          lines.push(`- ${entryText(item)}`);
        }
      }
      return { text: lines.join("\n"), ...view };
    },
    reset() {
      windowIndex = 1;
      compactedSummary = "";
      compactedCount = 0;
      seenApps.clear();
      resolvedErrors.length = 0;
    },
    getWindowIndex: () => windowIndex
  });
}

module.exports = {
  DEFAULT_CHAR_BUDGET,
  DEFAULT_KEEP_RECENT_TURNS,
  DEFAULT_MAX_VERBATIM_TURNS,
  createContextCompactor
};
