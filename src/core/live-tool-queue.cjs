function createLiveToolQueue({
  handle,
  onError,
  onDrop,
  shouldBypass = () => false,
  maxRememberedCancellations = 128
} = {}) {
  if (typeof handle !== "function") throw new TypeError("Araç kuyruğu için handle işlevi gerekli.");
  if (!Number.isInteger(maxRememberedCancellations) || maxRememberedCancellations < 1) {
    throw new TypeError("İptal kaydı sınırı geçersiz.");
  }
  const activeIds = new Set();
  const cancelledIds = new Set();
  let queueGeneration = 0;
  let tail = Promise.resolve();

  function rememberCancellation(id) {
    cancelledIds.add(id);
    if (cancelledIds.size > maxRememberedCancellations) {
      const oldest = cancelledIds.values().next().value;
      if (oldest !== undefined) cancelledIds.delete(oldest);
    }
  }

  function normalizeCall(call) {
    return call && typeof call === "object" ? call : {};
  }

  function enqueue(sessionId, toolCall) {
    const calls = Array.isArray(toolCall?.functionCalls) ? toolCall.functionCalls : [];
    if (shouldBypass(toolCall)) {
      return Promise.resolve()
        .then(() => handle(sessionId, toolCall))
        .catch((error) => {
          if (typeof onError === "function") onError(error);
          return undefined;
        });
    }
    const enqueuedGen = queueGeneration;
    const queued = tail.then(async () => {
      if (enqueuedGen !== queueGeneration) {
        if (typeof onDrop === "function") onDrop(sessionId, toolCall);
        return undefined;
      }
      const alive = [];
      for (const call of calls) {
        const id = typeof call?.id === "string" && call.id ? call.id : undefined;
        const cancelled = Boolean(id && cancelledIds.has(id));
        if (id) cancelledIds.delete(id);
        if (!cancelled) alive.push(call);
      }
      if (alive.length === 0) return undefined;
      try {
        return await handle(sessionId, { ...toolCall, functionCalls: alive });
      } catch (error) {
        if (typeof onError === "function") onError(error);
        return undefined;
      }
    });
    tail = queued.then(() => undefined, () => undefined);
    return queued;
  }

  function cancel(ids) {
    const results = [];
    for (const id of Array.isArray(ids) ? ids : []) {
      if (typeof id !== "string" || !id) continue;
      rememberCancellation(id);
      results.push({ id, active: activeIds.has(id) });
    }
    return results;
  }

  return Object.freeze({
    enqueue,
    cancel,
    normalizeCall,
    markActive(id) {
      if (typeof id === "string" && id) activeIds.add(id);
    },
    markDone(id) {
      if (typeof id === "string" && id) activeIds.delete(id);
    },
    isActive(id) {
      return activeIds.has(id);
    },
    cancelPending() {
      queueGeneration++;
    },
    clear() {
      queueGeneration++;
      activeIds.clear();
      cancelledIds.clear();
      tail = Promise.resolve();
    }
  });
}

module.exports = { createLiveToolQueue };
