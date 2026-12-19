const MAX_CONSECUTIVE_DELTAS = 8;

function elementKey(el, idx) {
  if (el && (el.id !== undefined && el.id !== null && String(el.id) !== "")) return String(el.id);
  if (el && typeof el.elementId === "number") return String(el.elementId);
  return `i:${idx}:${el?.role || ""}:${el?.name || ""}`;
}

function formatElementCompact(el) {
  const role = String(el?.role || el?.controlType || "").slice(0, 20);
  const name = String(el?.name || el?.label || "").replace(/\s+/g, " ").trim().slice(0, 60);
  const val = el?.value !== undefined && el?.value !== null && String(el.value).trim()
    ? ` val="${String(el.value).slice(0, 32)}"`
    : "";
  const coords = Number.isFinite(el?.cx) && Number.isFinite(el?.cy)
    ? ` @${Math.round(el.cx)},${Math.round(el.cy)}`
    : (Number.isFinite(el?.x) && Number.isFinite(el?.y) ? ` @${Math.round(el.x)},${Math.round(el.y)}` : "");
  const id = el?.id ?? el?.elementId ?? "";
  return `[${id}] ${role} "${name}"${val}${coords}`.trim();
}

function createAxDiffer({ maxConsecutiveDeltas = MAX_CONSECUTIVE_DELTAS, maxElements = 60 } = {}) {
  const limit = Math.max(1, Number(maxConsecutiveDeltas) || MAX_CONSECUTIVE_DELTAS);
  let lastWindowKey = "";
  let lastMap = null;
  let consecutiveDeltas = 0;

  function buildMap(elements) {
    const map = new Map();
    const list = Array.isArray(elements) ? elements.slice(0, maxElements) : [];
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      if (!el || typeof el !== "object") continue;
      map.set(elementKey(el, i), formatElementCompact(el));
    }
    return map;
  }

  return Object.freeze({
    render({ elements, windowKey = "", forceKeyframe = false } = {}) {
      const current = buildMap(elements);
      const winKey = String(windowKey || "");
      const needKeyframe = forceKeyframe || !lastMap || winKey !== lastWindowKey || consecutiveDeltas >= limit;

      if (needKeyframe) {
        const keyframeReason = !lastMap
          ? "initial"
          : (winKey !== lastWindowKey ? "window_changed" : (forceKeyframe ? "forced" : "max_deltas"));
        lastMap = current;
        lastWindowKey = winKey;
        consecutiveDeltas = 0;
        const body = Array.from(current.values()).join("\n");
        return { isDelta: false, keyframeReason, body, count: current.size };
      }

      const added = [];
      const changed = [];
      const removed = [];
      for (const [k, line] of current) {
        const prev = lastMap.get(k);
        if (prev === undefined) added.push(`+ ${line}`);
        else if (prev !== line) changed.push(`~ ${line}`);
      }
      for (const k of lastMap.keys()) {
        if (!current.has(k)) removed.push(`- [${k}]`);
      }

      const deltaLines = [...added, ...changed, ...removed];
      const deltaBody = deltaLines.length > 0 ? deltaLines.join("\n") : "(UIA değişmedi)";
      const fullBody = Array.from(current.values()).join("\n");

      // Send full keyframe if the delta is larger than sending the full tree.
      if (deltaBody.length >= fullBody.length && fullBody.length > 0) {
        lastMap = current;
        lastWindowKey = winKey;
        consecutiveDeltas = 0;
        return { isDelta: false, keyframeReason: "delta_larger", body: fullBody, count: current.size };
      }

      lastMap = current;
      lastWindowKey = winKey;
      consecutiveDeltas++;
      return {
        isDelta: true,
        body: deltaBody,
        added: added.length,
        changed: changed.length,
        removed: removed.length,
        consecutiveDeltas
      };
    },
    reset() {
      lastMap = null;
      lastWindowKey = "";
      consecutiveDeltas = 0;
    }
  });
}

module.exports = {
  MAX_CONSECUTIVE_DELTAS,
  createAxDiffer,
  formatElementCompact
};
