const test = require("node:test");
const assert = require("node:assert/strict");
const { createLiveScreenFeed } = require("../src/core/live-screen-feed.cjs");

function createTimerHarness() {
  let tick;
  const delays = [];
  let cleared = false;
  return {
    setTimer(callback, delay) {
      tick = callback;
      delays.push(delay);
      cleared = false;
      return "timer";
    },
    clearTimer(id) {
      assert.equal(id, "timer");
      cleared = true;
    },
    runTick() { tick(); },
    get delays() { return delays; },
    get cleared() { return cleared; }
  };
}

test("live screen feed sends its first frame and skips unchanged frames", async () => {
  const timer = createTimerHarness();
  const sent = [];
  const observed = [];
  const feed = createLiveScreenFeed({
    captureFrame: async () => ({ fingerprint: "same" }),
    sendFrame: async (frame) => sent.push(frame.fingerprint),
    onFrame: (_frame, status) => observed.push(status.sent),
    setTimer: timer.setTimer,
    clearTimer: timer.clearTimer
  });

  feed.start();
  await new Promise(setImmediate);
  timer.runTick();
  await new Promise(setImmediate);

  assert.deepEqual(sent, ["same"]);
  assert.deepEqual(observed, [true, false]);
  assert.equal(feed.active, true);

  feed.stop();
  assert.equal(feed.active, false);
  assert.equal(timer.cleared, true);
});

test("adaptive feed speeds up after a changed frame and falls back to the idle interval", async () => {
  const timer = createTimerHarness();
  const feed = createLiveScreenFeed({
    captureFrame: async () => ({ fingerprint: "f" }),
    sendFrame: async () => true,
    intervalMs: 1000,
    activeIntervalMs: 200,
    setTimer: timer.setTimer,
    clearTimer: timer.clearTimer
  });

  feed.start();
  await new Promise(setImmediate);
  assert.deepEqual(timer.delays, [200]);
  timer.runTick();
  await new Promise(setImmediate);
  assert.deepEqual(timer.delays, [200, 1000]);
  feed.stop();
  assert.ok(timer.delays.every((delay) => delay <= 1000));
});

test("live screen feed forwards changed frames and does not send after stopping", async () => {
  const timer = createTimerHarness();
  const sent = [];
  let fingerprint = "first";
  const feed = createLiveScreenFeed({
    captureFrame: async () => ({ fingerprint }),
    sendFrame: async (frame) => sent.push(frame.fingerprint),
    setTimer: timer.setTimer,
    clearTimer: timer.clearTimer
  });

  feed.start();
  await new Promise(setImmediate);
  fingerprint = "second";
  timer.runTick();
  await new Promise(setImmediate);
  feed.stop();
  fingerprint = "third";
  timer.runTick();
  await new Promise(setImmediate);

  assert.deepEqual(sent, ["first", "second"]);
});

test("live screen feed reports capture failures without stopping the feed", async () => {
  const timer = createTimerHarness();
  const errors = [];
  const feed = createLiveScreenFeed({
    captureFrame: async () => { throw new Error("capture failed"); },
    sendFrame: async () => {},
    onError: (error) => errors.push(error.message),
    setTimer: timer.setTimer,
    clearTimer: timer.clearTimer
  });

  feed.start();
  await new Promise(setImmediate);
  assert.equal(feed.active, true);
  assert.deepEqual(errors, ["capture failed"]);
  feed.stop();
});

test("a discarded frame is retried rather than marked as sent", async () => {
  const timer = createTimerHarness();
  let attempts = 0;
  const observed = [];
  const feed = createLiveScreenFeed({
    captureFrame: async () => ({ fingerprint: "frame" }),
    sendFrame: async () => ++attempts > 1,
    onFrame: (_frame, status) => observed.push(status.sent),
    setTimer: timer.setTimer,
    clearTimer: timer.clearTimer
  });
  feed.start();
  await new Promise(setImmediate);
  timer.runTick();
  await new Promise(setImmediate);
  assert.equal(attempts, 2);
  assert.deepEqual(observed, [true]);
  feed.stop();
});
