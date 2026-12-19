function defaultFramesDiffer(a, b) {
  if (!a || !b) return true;
  if (a.pixelHash && b.pixelHash) return a.pixelHash !== b.pixelHash;
  if (a.fingerprint && b.fingerprint) return a.fingerprint !== b.fingerprint;
  if (a.jpegBase64 && b.jpegBase64) return a.jpegBase64 !== b.jpegBase64;
  return true;
}

async function waitForFrameSettle({
  captureFrame,
  beforeFrame,
  framesDiffer = defaultFramesDiffer,
  initialDelayMs = 80,
  pollIntervalMs = 95,
  maxWaitMs = 650,
  settleStableCount = 2,
  signal,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now()
} = {}) {
  const start = now();
  let lastFrame = beforeFrame || null;
  let screenChanged = false;
  let stableStreak = 0;
  let polls = 0;

  if (initialDelayMs > 0) {
    if (signal?.aborted) return { frame: lastFrame, screenChanged: false, settled: false, waitedMs: 0, polls: 0, aborted: true };
    await sleep(initialDelayMs);
  }

  while (true) {
    if (signal?.aborted) {
      return { frame: lastFrame, screenChanged, settled: false, waitedMs: Math.max(0, now() - start), polls, aborted: true };
    }
    let next;
    try {
      next = await captureFrame();
    } catch {
      return { frame: lastFrame, screenChanged, settled: false, waitedMs: Math.max(0, now() - start), polls };
    }
    polls++;
    if (next) {
      const changedFromBefore = framesDiffer(beforeFrame, next);
      const changedFromPrev = polls > 1 ? framesDiffer(lastFrame, next) : changedFromBefore;
      if (changedFromBefore) screenChanged = true;
      lastFrame = next;
      if (screenChanged) {
        if (!changedFromPrev) stableStreak++;
        else stableStreak = 0;
        if (stableStreak >= settleStableCount - 1) {
          return { frame: lastFrame, screenChanged: true, settled: true, waitedMs: Math.max(0, now() - start), polls };
        }
      }
    }
    if (now() - start >= maxWaitMs) {
      return { frame: lastFrame, screenChanged, settled: !screenChanged ? false : stableStreak > 0, waitedMs: Math.max(0, now() - start), polls };
    }
    await sleep(pollIntervalMs);
  }
}

function computeRoiCrop({
  normX,
  normY,
  frameWidth = 1920,
  frameHeight = 1080,
  cropSize,
  minCropSize = 384,
  maxCropSize = 768
} = {}) {
  const w = Math.max(1, Math.round(frameWidth));
  const h = Math.max(1, Math.round(frameHeight));
  const shortEdge = Math.min(w, h);
  const target = Math.max(
    minCropSize,
    Math.min(maxCropSize, Math.round(cropSize || shortEdge * 0.35), shortEdge)
  );
  const cx = Math.max(0, Math.min(w - 1, Math.round((Math.max(0, Math.min(1000, Number(normX) || 500)) / 1000) * w)));
  const cy = Math.max(0, Math.min(h - 1, Math.round((Math.max(0, Math.min(1000, Number(normY) || 500)) / 1000) * h)));
  const cropW = Math.min(w, target);
  const cropH = Math.min(h, target);
  const x = Math.max(0, Math.min(w - cropW, Math.round(cx - cropW / 2)));
  const y = Math.max(0, Math.min(h - cropH, Math.round(cy - cropH / 2)));
  return {
    x,
    y,
    width: cropW,
    height: cropH,
    normX1: Math.round((x / w) * 1000),
    normY1: Math.round((y / h) * 1000),
    normX2: Math.round(((x + cropW) / w) * 1000),
    normY2: Math.round(((y + cropH) / h) * 1000)
  };
}

function mapRoiPointToFullNorm(roiNormX, roiNormY, roi) {
  const rx = Math.max(0, Math.min(1000, Number(roiNormX) || 0)) / 1000;
  const ry = Math.max(0, Math.min(1000, Number(roiNormY) || 0)) / 1000;
  const x = Math.round(roi.normX1 + rx * (roi.normX2 - roi.normX1));
  const y = Math.round(roi.normY1 + ry * (roi.normY2 - roi.normY1));
  return {
    x: Math.max(0, Math.min(1000, x)),
    y: Math.max(0, Math.min(1000, y))
  };
}

module.exports = {
  computeRoiCrop,
  mapRoiPointToFullNorm,
  waitForFrameSettle
};
