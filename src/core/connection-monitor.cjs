const DEFAULT_SLOW_THRESHOLD_MS = 4_000;
const DEFAULT_STALL_TIMEOUT_MS = 20_000;

function createConnectionMonitor({
  slowThresholdMs = DEFAULT_SLOW_THRESHOLD_MS,
  stallTimeoutMs = DEFAULT_STALL_TIMEOUT_MS,
  now = () => Date.now(),
  onChange = () => {}
} = {}) {
  const slowMs = Math.max(200, Number(slowThresholdMs) || DEFAULT_SLOW_THRESHOLD_MS);
  const stallMs = Math.max(slowMs, Number(stallTimeoutMs) || DEFAULT_STALL_TIMEOUT_MS);

  let state = "connected";
  let activeLabel = "";
  let requestStartedAt = null;
  let lastActivityAt = null;
  let reconnectAttempt = 0;
  let offlineReason = "";

  function snapshot(ts = now()) {
    const elapsedMs = lastActivityAt === null ? 0 : Math.max(0, Math.round(ts - lastActivityAt));
    const totalElapsedMs = requestStartedAt === null ? 0 : Math.max(0, Math.round(ts - requestStartedAt));
    return {
      state,
      label: activeLabel,
      elapsedMs,
      totalElapsedMs,
      reconnectAttempt,
      offlineReason,
      stalled: state === "offline" || (state === "slow" && elapsedMs >= stallMs),
      requiresHostInspection: state === "offline"
    };
  }

  function emit(ts = now()) {
    const snap = snapshot(ts);
    try { onChange(snap); } catch {}
    return snap;
  }

  return Object.freeze({
    beginRequest(label = "") {
      const ts = now();
      activeLabel = String(label || "").trim().slice(0, 80);
      requestStartedAt = ts;
      lastActivityAt = ts;
      reconnectAttempt = 0;
      offlineReason = "";
      state = "connected";
      return emit(ts);
    },
    heartbeat() {
      const ts = now();
      lastActivityAt = ts;
      if (state !== "connected") {
        state = "connected";
        reconnectAttempt = 0;
        offlineReason = "";
        return emit(ts);
      }
      return snapshot(ts);
    },
    tick() {
      const ts = now();
      if (lastActivityAt === null) return snapshot(ts);
      const elapsed = Math.max(0, ts - lastActivityAt);
      if (state === "connected" && elapsed >= stallMs) {
        state = "offline";
        offlineReason = "Model yanıtı zaman aşımına uğradı.";
        return emit(ts);
      }
      if (state === "connected" && elapsed >= slowMs) {
        state = "slow";
        return emit(ts);
      }
      if (state === "slow" && elapsed >= stallMs) {
        state = "offline";
        offlineReason = "Bağlantı takıldı (yanıt yok).";
        return emit(ts);
      }
      return snapshot(ts);
    },
    markReconnecting(attempt = 1) {
      const ts = now();
      state = "reconnecting";
      reconnectAttempt = Math.max(1, Number(attempt) || 1);
      lastActivityAt = ts;
      return emit(ts);
    },
    markOffline(reason = "Bağlantı koptu.") {
      const ts = now();
      state = "offline";
      offlineReason = String(reason || "Bağlantı koptu.").slice(0, 140);
      return emit(ts);
    },
    finishRequest() {
      const ts = now();
      requestStartedAt = null;
      lastActivityAt = null;
      activeLabel = "";
      reconnectAttempt = 0;
      offlineReason = "";
      state = "connected";
      return emit(ts);
    },
    stopLocally() {
      const ts = now();
      const wasInFlight = requestStartedAt !== null;
      const wasOffline = state === "offline";
      const label = activeLabel;
      requestStartedAt = null;
      lastActivityAt = null;
      activeLabel = "";
      reconnectAttempt = 0;
      offlineReason = "";
      state = "connected";
      emit(ts);
      return {
        stoppedLocally: true,
        wasOffline,
        remoteCancellationUnverified: wasInFlight,
        label
      };
    },
    snapshot
  });
}

module.exports = {
  DEFAULT_SLOW_THRESHOLD_MS,
  DEFAULT_STALL_TIMEOUT_MS,
  createConnectionMonitor
};
