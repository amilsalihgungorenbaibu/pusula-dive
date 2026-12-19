function computeFrameFeatures(samples) {
  const n = samples?.length || 0;
  if (n === 0) return { rms: 0, zcr: 0 };
  let sumSq = 0;
  let crossings = 0;
  let prev = samples[0] || 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    sumSq += v * v;
    if (i > 0 && ((v >= 0 && prev < 0) || (v < 0 && prev >= 0))) crossings++;
    prev = v;
  }
  return {
    rms: Math.sqrt(sumSq / n),
    zcr: crossings / Math.max(1, n - 1)
  };
}

function createLocalVad({
  minRmsThreshold = 0.018,
  noiseMultiplier = 2.6,
  onsetFrames = 2,
  hangoverFrames = 14,
  noiseAlpha = 0.04,
  minZcr = 0.008,
  maxZcr = 0.48
} = {}) {
  let noiseFloor = 0.006;
  let speaking = false;
  let activeRun = 0;
  let silentRun = 0;

  function processFrame(samples) {
    const { rms, zcr } = computeFrameFeatures(samples);
    const dynamicThreshold = Math.max(minRmsThreshold, noiseFloor * noiseMultiplier);
    const speechLike = rms >= dynamicThreshold && (zcr === 0 || (zcr >= minZcr && zcr <= maxZcr));

    if (!speaking) {
      if (rms < dynamicThreshold * 0.9) {
        noiseFloor = noiseFloor * (1 - noiseAlpha) + rms * noiseAlpha;
        if (noiseFloor < 0.002) noiseFloor = 0.002;
        if (noiseFloor > 0.06) noiseFloor = 0.06;
      }
      if (speechLike) {
        activeRun++;
        if (activeRun >= onsetFrames) {
          speaking = true;
          silentRun = 0;
          return { speaking: true, changed: true, event: "start", rms, noiseFloor };
        }
      } else {
        activeRun = 0;
      }
      return { speaking: false, changed: false, rms, noiseFloor };
    }

    if (speechLike || rms >= dynamicThreshold * 0.72) {
      silentRun = 0;
    } else {
      silentRun++;
      if (silentRun >= hangoverFrames) {
        speaking = false;
        activeRun = 0;
        silentRun = 0;
        return { speaking: false, changed: true, event: "end", rms, noiseFloor };
      }
    }
    return { speaking: true, changed: false, rms, noiseFloor };
  }

  function reset() {
    noiseFloor = 0.006;
    speaking = false;
    activeRun = 0;
    silentRun = 0;
  }

  return Object.freeze({
    processFrame,
    reset,
    isSpeaking: () => speaking,
    getNoiseFloor: () => noiseFloor
  });
}

function encodeWav16k(pcm16Buffers) {
  const chunks = Array.isArray(pcm16Buffers) ? pcm16Buffers.filter((b) => b && b.byteLength > 0) : [];
  let dataBytes = 0;
  for (const c of chunks) dataBytes += c.byteLength;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, 4, "ascii");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8, 4, "ascii");
  header.write("fmt ", 12, 4, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, 4, "ascii");
  header.writeUInt32LE(dataBytes, 40);
  return Buffer.concat([header, ...chunks.map((c) => Buffer.isBuffer(c) ? c : Buffer.from(c.buffer, c.byteOffset, c.byteLength))]);
}

function createUtteranceCollector({ maxBytes = 16000 * 2 * 18, preRollChunks = 6 } = {}) {
  const preRoll = [];
  let chunks = [];
  let collecting = false;
  let totalBytes = 0;

  return Object.freeze({
    push(pcmBytes) {
      if (!pcmBytes || pcmBytes.byteLength === 0) return;
      const buf = Buffer.isBuffer(pcmBytes) ? pcmBytes : Buffer.from(pcmBytes);
      if (!collecting) {
        preRoll.push(buf);
        if (preRoll.length > preRollChunks) preRoll.shift();
        return;
      }
      if (totalBytes + buf.byteLength <= maxBytes) {
        chunks.push(buf);
        totalBytes += buf.byteLength;
      }
    },
    start() {
      if (collecting) return;
      collecting = true;
      chunks = preRoll.slice();
      totalBytes = chunks.reduce((acc, b) => acc + b.byteLength, 0);
      preRoll.length = 0;
    },
    finish() {
      if (!collecting) return null;
      collecting = false;
      const out = chunks;
      chunks = [];
      totalBytes = 0;
      if (out.length === 0) return null;
      return encodeWav16k(out);
    },
    reset() {
      collecting = false;
      chunks = [];
      preRoll.length = 0;
      totalBytes = 0;
    },
    isCollecting: () => collecting
  });
}

module.exports = {
  computeFrameFeatures,
  createLocalVad,
  createUtteranceCollector,
  encodeWav16k
};
