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
      this.output[this.outputLength++] = sample > 1 ? 1 : sample < -1 ? -1 : sample;
      this.sumSquares += sample * sample;
      this.levelFrames++;
      this.position += this.ratio;

      if (this.outputLength === this.output.length) {
        const samples = this.output;
        this.port.postMessage({ type: "pcm", samples }, [samples.buffer]);
        this.output = new Float32Array(640);
        this.outputLength = 0;
        this.port.postMessage({
          type: "level",
          value: Math.min(1, Math.sqrt(this.sumSquares / Math.max(1, this.levelFrames)) * 3)
        });
        this.sumSquares = 0;
        this.levelFrames = 0;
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
