class PcmPlaybackProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const processorOptions = options?.processorOptions || {};
    const sourceRate = Number(processorOptions.sourceRate) > 0 ? Number(processorOptions.sourceRate) : 24000;
    const prebufferMs = Number(processorOptions.prebufferMs) > 0 ? Number(processorOptions.prebufferMs) : 80;
    const capacitySeconds = Number(processorOptions.capacitySeconds) > 0 ? Number(processorOptions.capacitySeconds) : 2;
    this.sourceRate = sourceRate;
    this.step = sourceRate / sampleRate;
    this.capacity = Math.max(2048, Math.ceil(sourceRate * capacitySeconds));
    this.prebufferSamples = Math.max(1, Math.round((sourceRate * prebufferMs) / 1000));
    this.ring = new Float32Array(this.capacity);
    this.readIndex = 0;
    this.writeIndex = 0;
    this.readPosition = 0;
    this.available = 0;
    this.playing = false;
    this.port.onmessage = ({ data }) => {
      if (!data) return;
      if (data.type === "pcm") {
        if (data.buffer && typeof data.buffer.byteLength === "number") {
          this.enqueueInt16(new Int16Array(data.buffer));
        } else if (data.samples && typeof data.samples.length === "number") {
          this.enqueueFloat(data.samples);
        }
      } else if (data.type === "clear") {
        this.clear();
      }
    };
  }

  clear() {
    this.readIndex = 0;
    this.writeIndex = 0;
    this.readPosition = 0;
    this.available = 0;
    this.playing = false;
  }

  dropOldest(count) {
    const removed = Math.min(count, this.available);
    if (removed <= 0) return;
    this.readIndex = (this.readIndex + removed) % this.capacity;
    this.available -= removed;
  }

  prepareSpace(count) {
    if (count > this.capacity) return false;
    if (this.available + count > this.capacity) {
      this.dropOldest(this.available + count - this.capacity);
    }
    return true;
  }

  writeSample(value) {
    this.ring[this.writeIndex] = value > 1 ? 1 : value < -1 ? -1 : value;
    this.writeIndex = (this.writeIndex + 1) % this.capacity;
    this.available++;
  }

  enqueueInt16(pcm) {
    if (!pcm || pcm.length === 0) return;
    const start = pcm.length > this.capacity ? pcm.length - this.capacity : 0;
    if (pcm.length > this.capacity) this.clear();
    else if (!this.prepareSpace(pcm.length)) return;
    for (let index = start; index < pcm.length; index++) {
      const sample = pcm[index];
      this.writeSample(sample < 0 ? sample / 0x8000 : sample / 0x7fff);
    }
  }

  enqueueFloat(samples) {
    if (!samples || samples.length === 0) return;
    const start = samples.length > this.capacity ? samples.length - this.capacity : 0;
    if (samples.length > this.capacity) this.clear();
    else if (!this.prepareSpace(samples.length)) return;
    for (let index = start; index < samples.length; index++) {
      this.writeSample(samples[index]);
    }
  }

  process(_inputs, outputs) {
    const output = outputs[0]?.[0];
    if (!output) return true;
    output.fill(0);

    for (let index = 0; index < output.length; index++) {
      if (!this.playing) {
        if (this.available < this.prebufferSamples) break;
        this.playing = true;
        this.readPosition = 0;
      }
      if (this.available <= 0) {
        this.playing = false;
        this.readPosition = 0;
        break;
      }
      const currentIndex = this.readIndex;
      const nextIndex = (currentIndex + 1) % this.capacity;
      const current = this.ring[currentIndex];
      const next = this.available >= 2 ? this.ring[nextIndex] : current;
      const sample = current + (next - current) * this.readPosition;
      output[index] = sample > 1 ? 1 : sample < -1 ? -1 : sample;
      this.readPosition += this.step;
      while (this.readPosition >= 1 && this.available > 0) {
        this.readPosition -= 1;
        this.readIndex = (this.readIndex + 1) % this.capacity;
        this.available--;
      }
    }

    if (this.playing && this.available <= 0) {
      this.playing = false;
      this.readPosition = 0;
    }
    return true;
  }
}

registerProcessor("pcm-playback", PcmPlaybackProcessor);
