const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadProcessor(sampleRate) {
  let Processor;
  const context = {
    sampleRate,
    AudioWorkletProcessor: class { constructor() { this.port = { messages: [], postMessage(message) { this.messages.push(message); } }; } },
    registerProcessor: (_name, ctor) => { Processor = ctor; },
    Float32Array, Math
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "src", "audio-worklet.js"), "utf8"), context);
  return new Processor();
}

for (const rate of [16000, 44100, 48000]) {
  test(`worklet resamples ${rate} Hz input to 16 kHz without dying`, () => {
    const processor = loadProcessor(rate);
    const block = new Float32Array(128).fill(0.25);
    const blocks = Math.ceil((rate * 1) / 128);
    for (let index = 0; index < blocks; index++) {
      assert.equal(processor.process([[block]], [[new Float32Array(128)]]), true);
    }
    const chunks = processor.port.messages.filter((message) => message.type === "pcm");
    const total = chunks.reduce((sum, message) => sum + message.samples.length, 0);
    assert.ok(total >= 15000 && total <= 16000, `beklenen ~16000 örnek, alınan ${total}`);
    assert.ok(chunks.every((message) => message.samples.every((value) => Math.abs(value - 0.25) < 1e-6)));
  });
}
