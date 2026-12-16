const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadPlaybackProcessor({ sampleRate = 48000, processorOptions = {} } = {}) {
  let Processor;
  const context = {
    sampleRate,
    AudioWorkletProcessor: class {
      constructor() {
        this.port = { onmessage: null };
      }
    },
    registerProcessor(name, ctor) {
      assert.equal(name, "pcm-playback");
      Processor = ctor;
    },
    Float32Array,
    Int16Array,
    Math
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "..", "src", "audio-playback-worklet.js"), "utf8"),
    context
  );
  const processor = new Processor({ processorOptions });
  return {
    processor,
    pushInt16(samples) {
      const pcm = new Int16Array(samples);
      processor.port.onmessage({ data: { type: "pcm", buffer: pcm.buffer } });
    },
    pushFloat(samples) {
      processor.port.onmessage({ data: { type: "pcm", samples: Float32Array.from(samples) } });
    },
    clear() {
      processor.port.onmessage({ data: { type: "clear" } });
    },
    render(blocks = 1) {
      const chunks = [];
      for (let index = 0; index < blocks; index++) {
        const output = [[new Float32Array(128)]];
        assert.equal(processor.process([], output), true);
        chunks.push(output[0][0]);
      }
      return chunks;
    }
  };
}

test("playback worklet waits for the 80 ms prebuffer before emitting audio", () => {
  const harness = loadPlaybackProcessor({ sampleRate: 48000 });
  const half = new Array(1919).fill(16384);
  harness.pushInt16(half);
  assert.deepEqual([...harness.render()[0]], new Array(128).fill(0));

  harness.pushInt16([16384]);
  const [firstBlock] = harness.render();
  assert.ok(firstBlock.every((value) => Math.abs(value - 0.5) < 0.001));
});

test("playback worklet resamples 24 kHz PCM to the context sample rate", () => {
  const harness = loadPlaybackProcessor({ sampleRate: 48000 });
  harness.pushFloat(new Array(2400).fill(0.25));
  const blocks = harness.render(64);
  const flat = blocks.flatMap((block) => [...block]);
  const audibleFrames = flat.filter((value) => value !== 0).length;
  assert.ok(audibleFrames >= 4700 && audibleFrames <= 4900, `beklenen ~4800 örnek, alınan ${audibleFrames}`);
  assert.ok(flat.filter((value) => value !== 0).every((value) => Math.abs(value - 0.25) < 1e-6));
});

test("playback worklet clear discards buffered audio and overflow keeps the newest samples", () => {
  const harness = loadPlaybackProcessor({ sampleRate: 48000 });
  harness.pushFloat(new Array(2400).fill(0.5));
  harness.clear();
  assert.deepEqual([...harness.render()[0]], new Array(128).fill(0));

  harness.pushFloat(new Array(processorCapacity(harness) + 4800).fill(0.125));
  assert.equal(harness.processor.available, harness.processor.capacity);
  const [block] = harness.render();
  assert.ok(block.every((value) => Math.abs(value - 0.125) < 1e-6));
});

test("playback worklet handles 44.1 kHz contexts and silence gaps without dying", () => {
  const harness = loadPlaybackProcessor({ sampleRate: 44100 });
  harness.pushInt16(new Array(2400).fill(-8192));
  const blocks = harness.render(64);
  const flat = blocks.flatMap((block) => [...block]);
  assert.ok(flat.some((value) => value < -0.2));
  assert.ok(flat.every((value) => value === 0 || Math.abs(value + 0.25) < 0.01));
});

function processorCapacity(harness) {
  return harness.processor.capacity;
}
