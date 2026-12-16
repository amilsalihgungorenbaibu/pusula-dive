function createReconnectPolicy({
  maxAttempts = 5,
  baseDelayMs = 1000,
  maxDelayMs = 15_000
} = {}) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new TypeError("Yeniden bağlanma deneme sayısı geçersiz.");
  }
  if (!Number.isFinite(baseDelayMs) || baseDelayMs < 1 || !Number.isFinite(maxDelayMs) || maxDelayMs < baseDelayMs) {
    throw new TypeError("Yeniden bağlanma gecikmesi geçersiz.");
  }
  let attempts = 0;
  return Object.freeze({
    nextAttempt() {
      if (attempts >= maxAttempts) return null;
      attempts++;
      const delay = Math.min(baseDelayMs * (2 ** (attempts - 1)), maxDelayMs);
      return { attempt: attempts, maxAttempts, delay };
    },
    reset() { attempts = 0; },
    get attempts() { return attempts; },
    get maxAttempts() { return maxAttempts; }
  });
}

function isFatalCloseEvent(event) {
  const code = Number(event?.code);
  const reason = String(event?.reason || "");
  if ([1003, 1007, 1008].includes(code)) return true;
  if (code >= 4000 && code < 5000) return true;
  if (/api.?key|permission|unauthorized|invalid|not.?found|quota|billing/i.test(reason)) return true;
  return false;
}

module.exports = { createReconnectPolicy, isFatalCloseEvent };
