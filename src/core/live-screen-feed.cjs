function createLiveScreenFeed({
  captureFrame,
  sendFrame,
  onFrame = () => {},
  onError = () => {},
  intervalMs = 1000,
  activeIntervalMs = Math.min(200, intervalMs),
  setTimer = setTimeout,
  clearTimer = clearTimeout
}) {
  if (typeof captureFrame !== "function" || typeof sendFrame !== "function" ||
      typeof onFrame !== "function" || typeof onError !== "function" ||
      !Number.isInteger(intervalMs) || intervalMs < 1) {
    throw new TypeError("Canlı ekran akışı için geçerli işlevler ve aralık gerekir.");
  }
  if (!Number.isInteger(activeIntervalMs) || activeIntervalMs < 1) {
    throw new TypeError("Canlı ekran akışı için etkin aralık geçersiz.");
  }
  const activeDelay = Math.min(activeIntervalMs, intervalMs);

  let timer;
  let active = false;
  let inFlight = false;
  let lastFingerprint;
  let lastRunAt = 0;

  function clearScheduled() {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
  }

  function schedule(delay) {
    clearScheduled();
    if (!active) return;
    timer = setTimer(() => {
      timer = undefined;
      void run();
    }, Math.max(1, delay));
  }

  async function run() {
    if (!active || inFlight) return;
    inFlight = true;
    lastRunAt = Date.now();
    let changed = false;
    try {
      const frame = await captureFrame();
      if (!active) return;
      if (!frame) return;
      changed = frame.unchanged === true ? false : frame.fingerprint !== lastFingerprint;
      if (changed) {
        const sent = await sendFrame(frame);
        if (!active) return;
        if (sent === false) {
          changed = false;
          return;
        }
        lastFingerprint = frame.fingerprint;
      }
      onFrame(frame, { sent: changed });
    } catch (error) {
      changed = false;
      if (active) onError(error);
    } finally {
      inFlight = false;
      if (active) schedule(changed ? activeDelay : intervalMs);
    }
  }

  return Object.freeze({
    start() {
      if (active) return;
      active = true;
      lastFingerprint = undefined;
      void run();
    },
    stop() {
      active = false;
      clearScheduled();
      lastFingerprint = undefined;
    },
    nudge(minGapMs = 300) {
      if (!active || inFlight) return;
      if (Date.now() - lastRunAt < minGapMs) return;
      clearScheduled();
      void run();
    },
    get active() {
      return active;
    }
  });
}

module.exports = { createLiveScreenFeed };
