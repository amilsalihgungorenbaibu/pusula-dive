class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.carry = new Float32Array(1024);
    this.carryLen = 0;
    this.position = 0;
    this.ratio = sampleRate / 16000;
    this.output = new Float32Array(640);
    this.outputLength = 0;
    this.levelFrames = 0;
    this.sumSquares = 0;
    this.zcrCount = 0;
    this.prevSample = 0;
    this.vadNoise = 0.006;
    this.vadSpeaking = false;
    this.vadActiveRun = 0;
    this.vadSilentRun = 0;
  }

  process(inputs, outputs) {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    if (output) output.fill(0);
    if (!input?.length) return true;

    const totalLen = this.carryLen + input.length;
    if (totalLen > this.carry.length) {
      const grown = new Float32Array(totalLen * 2);
      grown.set(this.carry.subarray(0, this.carryLen));
      this.carry = grown;
    }
    this.carry.set(input, this.carryLen);

    while (this.position + 1 < totalLen) {
      const left = this.position | 0;
      const fraction = this.position - left;
      const a = this.carry[left];
      const sample = a + (this.carry[left + 1] - a) * fraction;
      const clamped = sample > 1 ? 1 : sample < -1 ? -1 : sample;
      this.output[this.outputLength++] = clamped;
      this.sumSquares += clamped * clamped;
      if (this.levelFrames > 0 && ((clamped >= 0 && this.prevSample < 0) || (clamped < 0 && this.prevSample >= 0))) {
        this.zcrCount++;
      }
      this.prevSample = clamped;
      this.levelFrames++;
      this.position += this.ratio;

      if (this.outputLength === this.output.length) {
        const samples = this.output;
        const rms = Math.sqrt(this.sumSquares / Math.max(1, this.levelFrames));
        const zcr = this.zcrCount / Math.max(1, this.levelFrames - 1);
        const threshold = Math.max(0.018, this.vadNoise * 2.6);
        const speechLike = rms >= threshold && (zcr === 0 || (zcr >= 0.008 && zcr <= 0.48));
        if (!this.vadSpeaking) {
          if (rms < threshold * 0.9) {
            this.vadNoise = Math.max(0.002, Math.min(0.06, this.vadNoise * 0.96 + rms * 0.04));
          }
          if (speechLike) {
            this.vadActiveRun++;
            if (this.vadActiveRun >= 2) {
              this.vadSpeaking = true;
              this.vadSilentRun = 0;
              this.port.postMessage({ type: "vad", speaking: true, rms, noiseFloor: this.vadNoise });
            }
          } else {
            this.vadActiveRun = 0;
          }
        } else if (speechLike || rms >= threshold * 0.72) {
          this.vadSilentRun = 0;
        } else {
          this.vadSilentRun++;
          if (this.vadSilentRun >= 14) {
            this.vadSpeaking = false;
            this.vadActiveRun = 0;
            this.vadSilentRun = 0;
            this.port.postMessage({ type: "vad", speaking: false, rms, noiseFloor: this.vadNoise });
          }
        }
        this.port.postMessage({ type: "pcm", samples }, [samples.buffer]);
        this.output = new Float32Array(640);
        this.outputLength = 0;
        this.port.postMessage({
          type: "level",
          value: Math.min(1, rms * 3)
        });
        this.sumSquares = 0;
        this.levelFrames = 0;
        this.zcrCount = 0;
      }
    }

    // Konum blok sonunu aşabilir (oran > 1); fazlası sonraki bloğa ofset olarak kalır.
    const consumed = Math.min(this.position | 0, totalLen);
    this.position -= consumed;
    const remaining = totalLen - consumed;
    if (remaining > 0 && consumed > 0) {
      this.carry.copyWithin(0, consumed, totalLen);
    }
    this.carryLen = remaining;
    return true;
  }
}

registerProcessor("pcm-capture", PcmCaptureProcessor);
