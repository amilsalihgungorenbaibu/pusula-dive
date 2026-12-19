const { createFunctionDeclarations } = require("./session-config.cjs");

const MAX_LIVE_CONTEXT_CHARS = 800;

function buildComputerControlContextUpdate(enabled) {
  if (typeof enabled !== "boolean") {
    throw new TypeError("Bilgisayar kontrolü durumu mantıksal olmalı.");
  }
  if (!enabled) {
    return { tools: { tools: [] } };
  }
  return {
    tools: {
      tools: [{
        functionDeclarations: createFunctionDeclarations()
      }]
    }
  };
}

function sendComputerControlContextUpdate(connection, enabled) {
  if (!connection || typeof connection.sendContextUpdate !== "function") return false;
  try {
    connection.sendContextUpdate(buildComputerControlContextUpdate(enabled));
    return true;
  } catch {
    return false;
  }
}

function formatMediaClock(seconds) {
  const total = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : null;
  if (total === null) return "?";
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatLiveContextSnapshot({ activeWindow, openWindows, lastAction, memoryNote, windowMode, reason, sessionContext } = {}) {
  const lines = [];
  if (activeWindow && (activeWindow.title || activeWindow.processName)) {
    const title = String(activeWindow.title || "").trim().slice(0, 80);
    const proc = String(activeWindow.processName || "").trim().slice(0, 40);
    const label = title && proc ? `${title} (${proc})` : (title || proc);
    lines.push(`Aktif pencere: ${label}`);
  }
  const ctx = sessionContext && typeof sessionContext === "object" ? sessionContext : undefined;
  if (ctx?.activeTab?.title) {
    const index = Number.isInteger(ctx.activeTab.index) ? ` (#${ctx.activeTab.index + 1})` : "";
    lines.push(`Aktif sekme: ${String(ctx.activeTab.title).trim().slice(0, 60)}${index}`);
  }
  if (ctx?.activeDocument?.title) {
    const pageInfo = Number.isInteger(ctx.activeDocument.page) ? ` s.${ctx.activeDocument.page}` : "";
    lines.push(`Belge: ${String(ctx.activeDocument.title).trim().slice(0, 50)}${pageInfo}`);
  }
  if (ctx?.media) {
    const state = ctx.media.paused ? "duraklatıldı" : "çalıyor";
    const rate = Number.isFinite(ctx.media.playbackRate) ? `${ctx.media.playbackRate}x` : "?x";
    lines.push(`Medya: ${state}, ${formatMediaClock(ctx.media.currentTime)}/${formatMediaClock(ctx.media.duration)}, hız ${rate}`);
  }
  if (Array.isArray(ctx?.searchResults) && ctx.searchResults.length > 0 && ctx.lastQuery) {
    const topTitles = ctx.searchResults.slice(0, 5).map((item, idx) => {
      const title = String(item?.title || "").trim().slice(0, 42);
      const extra = [
        item?.channel ? String(item.channel).trim().slice(0, 20) : "",
        item?.duration ? String(item.duration).trim().slice(0, 10) : "",
        item?.isShort ? "Shorts" : ""
      ].filter(Boolean).join(", ");
      return `${idx + 1}.${title}${extra ? ` [${extra}]` : ""}`;
    }).join(" | ");
    lines.push(`Sonuçlar (${ctx.lastQuery.slice(0, 28)}): ${topTitles}`);
  }
  if (Array.isArray(ctx?.annotations) && ctx.annotations.length > 0) {
    const items = ctx.annotations.slice(0, 6).map((item, index) => {
      if (typeof item === "number") return `#${item}`;
      const num = Number.isInteger(item?.number) ? item.number : index + 1;
      const kind = item?.kind || item?.type || "işaret";
      return `#${num} ${kind}`;
    });
    lines.push(`Ekran işaretleri: ${items.join(", ")}${ctx.annotations.length > 6 ? "…" : ""}`);
  }
  if (windowMode === "compact" || windowMode === "peek") {
    lines.push("Pusula Dive: üst çentikte (küçük)");
  } else if (windowMode === "expanded") {
    lines.push("Pusula Dive: geniş pencere");
  }
  if (Array.isArray(openWindows) && openWindows.length > 0) {
    const names = openWindows
      .slice(0, 6)
      .map((w) => (typeof w === "string" ? w : (w?.title || w?.processName || "")))
      .map((s) => String(s).trim().slice(0, 40))
      .filter(Boolean);
    if (names.length > 0) {
      lines.push(`Açık pencereler: ${names.join(", ")}`);
    }
  }
  if (lastAction) {
    const text = typeof lastAction === "string"
      ? lastAction.trim()
      : String(lastAction.summary || lastAction.tool || "").trim();
    if (text) lines.push(`Son eylem: ${text.slice(0, 100)}`);
  }
  if (memoryNote && typeof memoryNote === "string" && memoryNote.trim()) {
    lines.push(`Hafıza: ${memoryNote.trim().slice(0, 120)}`);
  }
  if (lines.length === 0) return "";
  const header = reason
    ? `[SİSTEM BAĞLAMI — ${String(reason).trim().slice(0, 40)} — YANIT VERME]`
    : "[SİSTEM BAĞLAMI — YANIT VERME]";
  return `${header}\n${lines.join("\n")}`.slice(0, MAX_LIVE_CONTEXT_CHARS);
}

function buildLiveContextSnapshotPayload(snapshot) {
  const text = formatLiveContextSnapshot(snapshot);
  if (!text) return null;
  return {
    turns: [{ role: "user", parts: [{ text }] }],
    turnComplete: false
  };
}

function sendLiveContextSnapshot(connection, snapshot) {
  if (!connection || typeof connection.sendClientContent !== "function") return false;
  const payload = buildLiveContextSnapshotPayload(snapshot);
  if (!payload) return false;
  try {
    connection.sendClientContent(payload);
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  MAX_LIVE_CONTEXT_CHARS,
  buildComputerControlContextUpdate,
  buildLiveContextSnapshotPayload,
  formatLiveContextSnapshot,
  sendComputerControlContextUpdate,
  sendLiveContextSnapshot
};
