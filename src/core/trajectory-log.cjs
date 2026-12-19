const { redactOutput } = require("./shell-runner.cjs");

const DEFAULT_MAX_ENTRIES = 60;

function createTrajectoryLog({ maxEntries = DEFAULT_MAX_ENTRIES, now = () => Date.now() } = {}) {
  const limit = Math.max(10, Math.min(300, Number(maxEntries) || DEFAULT_MAX_ENTRIES));
  const entries = [];
  let seq = 1;

  function sanitizeText(raw, maxLen = 180) {
    if (raw === null || raw === undefined) return "";
    return redactOutput(String(raw)).replace(/\s+/g, " ").trim().slice(0, maxLen);
  }

  return Object.freeze({
    record({
      source = "byom",
      mode = "auto",
      tool = "",
      summary = "",
      provider = "",
      model = "",
      elapsedMs = 0,
      ok = true,
      verified = true,
      screenChanged,
      risk = "safe",
      note = ""
    } = {}) {
      const entry = {
        id: seq++,
        at: now(),
        source: sanitizeText(source, 24),
        mode: sanitizeText(mode, 20),
        tool: sanitizeText(tool, 40),
        summary: sanitizeText(summary, 180),
        provider: sanitizeText(provider, 32),
        model: sanitizeText(model, 64),
        elapsedMs: Math.max(0, Math.round(Number(elapsedMs) || 0)),
        ok: Boolean(ok),
        verified: Boolean(verified),
        ...(typeof screenChanged === "boolean" ? { screenChanged } : {}),
        risk: sanitizeText(risk, 24),
        note: sanitizeText(note, 140)
      };
      entries.push(entry);
      if (entries.length > limit) entries.shift();
      return entry;
    },
    list(max = limit) {
      const count = Math.max(1, Math.min(limit, Number(max) || limit));
      return entries.slice(-count).reverse();
    },
    clear() {
      entries.length = 0;
    },
    size: () => entries.length,
    formatStatusReport({
      appVersion = "0.2.0",
      platform = `${process.platform} ${process.arch}`,
      executionMode = "auto",
      voiceEngine = "gemini-live",
      provider = "none",
      model = "",
      connectionState = "idle",
      lastHeard = "",
      lastReply = "",
      lastHeardAt = null
    } = {}) {
      const latest = entries.slice(-5).reverse();
      const lines = [
        `Pusula Dive Durum Raporu (${new Date(now()).toISOString()})`,
        `Sürüm: ${appVersion} | Sistem: ${platform}`,
        `Mod: ${executionMode} | Ses: ${voiceEngine} | Sağlayıcı: ${provider}${model ? ` (${model})` : ""}`,
        `Bağlantı: ${connectionState}`
      ];
      if (lastHeard) {
        const ts = lastHeardAt ? ` (${new Date(lastHeardAt).toLocaleTimeString("tr-TR")})` : "";
        lines.push(`Son duyulan${ts}: "${sanitizeText(lastHeard, 160)}"`);
      }
      if (lastReply) {
        lines.push(`Son yanıt: "${sanitizeText(lastReply, 200)}"`);
      }
      if (latest.length > 0) {
        lines.push("Son adımlar:");
        for (const e of latest) {
          const status = !e.ok ? "HATA" : (!e.verified ? "DOĞRULANMADI" : "OK");
          lines.push(`- [${status}] ${e.tool || e.source} (${e.elapsedMs}ms): ${e.summary}`);
        }
      }
      return lines.join("\n");
    }
  });
}

module.exports = { createTrajectoryLog };
