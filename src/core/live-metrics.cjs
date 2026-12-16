function createRuntimeMetrics({ now = Date.now } = {}) {
  if (typeof now !== "function") throw new TypeError("now işlevi gerekli.");
  const counters = {
    startedAt: Math.trunc(now()),
    liveFramesSent: 0,
    liveFrameErrors: 0,
    framesUnchanged: 0,
    lastCaptureMs: 0,
    lastToolCallMs: 0,
    maxToolCallMs: 0
  };
  const totals = {
    toolCalls: 0,
    toolCallMsTotal: 0,
    audioChunksSent: 0,
    audioChunksDropped: 0,
    reconnects: 0,
    gracefulRenewals: 0,
    audioOutputChunks: 0
  };
  let turnActive = false;
  let turnStartedAt = 0;
  let ttfaReported = false;
  let lastTtfaMs = 0;

  function finiteNonNegative(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
  }

  return Object.freeze({
    snapshot() {
      return {
        ...counters,
        ...totals,
        uptimeMs: Math.max(0, Math.trunc(now() - counters.startedAt)),
        ttfaMs: lastTtfaMs,
        avgToolCallMs: totals.toolCalls > 0
          ? Math.round(totals.toolCallMsTotal / totals.toolCalls)
          : 0
      };
    },
    recordCapture(ms) {
      if (finiteNonNegative(ms)) counters.lastCaptureMs = Math.round(ms * 100) / 100;
    },
    recordFrameSent() { counters.liveFramesSent++; },
    recordFrameUnchanged() { counters.framesUnchanged++; },
    recordFrameError() { counters.liveFrameErrors++; },
    recordToolCall(ms) {
      const duration = finiteNonNegative(ms) ? ms : 0;
      totals.toolCalls++;
      totals.toolCallMsTotal += duration;
      counters.lastToolCallMs = Math.round(duration * 100) / 100;
      if (duration > counters.maxToolCallMs) counters.maxToolCallMs = Math.round(duration * 100) / 100;
    },
    recordAudioChunkSent() { totals.audioChunksSent++; },
    recordAudioChunkDropped() { totals.audioChunksDropped++; },
    recordAudioOutput(arrivedAt = now()) {
      totals.audioOutputChunks++;
      let ttfa;
      if (turnActive && !ttfaReported) {
        ttfa = Math.max(0, Math.round(arrivedAt - turnStartedAt));
        lastTtfaMs = ttfa;
        ttfaReported = true;
      }
      return ttfa;
    },
    noteUserTranscript(at = now()) {
      if (!turnActive) {
        turnActive = true;
        turnStartedAt = at;
        ttfaReported = false;
      }
    },
    noteTurnComplete() {
      turnActive = false;
      turnStartedAt = 0;
      ttfaReported = false;
    },
    recordReconnect() { totals.reconnects++; },
    recordGracefulRenewal() { totals.gracefulRenewals++; }
  });
}

module.exports = { createRuntimeMetrics };
