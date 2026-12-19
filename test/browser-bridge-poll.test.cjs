const test = require("node:test");
const assert = require("node:assert/strict");
const { createBrowserBridge } = require("../src/core/browser-bridge.cjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function bridgeFetch(port, path, options) {
  options = options || {};
  const method = options.method || "GET";
  const headers = {};
  if (options.token) headers["x-pusula-token"] = options.token;
  let body;
  if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers["content-type"] = "application/json";
  }
  return fetch("http://127.0.0.1:" + port + path, { method: method, headers: headers, body: body });
}

async function waitForConnected(port, token) {
  for (let i = 0; i < 60; i++) {
    const res = await bridgeFetch(port, "/status", { token: token });
    const status = await res.json();
    if (status.connected) return status;
    await sleep(20);
  }
  throw new Error("poll is connected could not be established");
}

test("browser bridge poll protocol: hello, status, poll command delivery and result", async () => {
  const bridge = createBrowserBridge({ port: 0, token: "test-token", pollWaitMs: 5000 });
  await bridge.start();
  const port = bridge.getPort();
  try {
    const bad = await bridgeFetch(port, "/hello", { token: "wrong" });
    assert.equal(bad.status, 403);

    const helloRes = await bridgeFetch(port, "/hello", { token: "test-token" });
    assert.equal(helloRes.status, 200);
    const hello = await helloRes.json();
    assert.equal(hello.ok, true);
    assert.equal(hello.pollMs, 2000);

    const statusRes = await bridgeFetch(port, "/status", { token: "test-token" });
    const status = await statusRes.json();
    assert.equal(status.ok, true);

    const pollPromise = bridgeFetch(port, "/poll?wait=5000", { token: "test-token" });
    await waitForConnected(port, "test-token");

    const execution = bridge.execute("media", { action: "play" });
    const pollResponse = await pollPromise;
    const pollJson = await pollResponse.json();
    assert.equal(pollJson.ok, true);
    assert.equal(pollJson.command, "media");
    assert.equal(pollJson.args.action, "play");

    const resultRes = await bridgeFetch(port, "/result", {
      method: "POST",
      token: "test-token",
      body: { id: pollJson.id, ok: true, result: { played: true, verified: true } }
    });
    assert.equal(resultRes.status, 200);
    const executionResult = await execution;
    assert.deepEqual(executionResult, { played: true, verified: true });
  } finally {
    await bridge.stop();
  }
});

test("browser bridge execute rejects without extension", async () => {
  const bridge = createBrowserBridge({ port: 0, token: "test-token" });
    await bridge.start();
  try {
    await assert.rejects(() => bridge.execute("media", {}), /eklenti/);
  } finally {
    await bridge.stop();
  }
});
