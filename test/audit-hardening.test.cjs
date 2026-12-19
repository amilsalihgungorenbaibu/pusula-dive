const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { runDoctor } = require("../src/core/doctor.cjs");
const { detectLocalSttBackends } = require("../src/core/local-stt.cjs");
const { classifyShellCommand } = require("../src/core/shell-runner.cjs");
const { resolveUserPath } = require("../src/core/file-tools.cjs");
const { createContextMemory } = require("../src/core/context-memory.cjs");
const { createBrowserBridge } = require("../src/core/browser-bridge.cjs");

const LOOPBACK_HOST = "127.0.0.1";

test("doctor reads real native bench fields and marks unready STT as warn", async () => {
  const report = await runDoctor({
    nativeBridge: {
      isAvailable: () => true,
      ping: async () => ({ version: "2.2.0", privacyShield: true }),
      bench: async () => ({ captureHashMs: 4.2, captureJpegMs: 11.6, activeWindowUs: 185.4 }),
      getMonitors: async () => ({ monitors: [{ width: 1920, height: 1080, primary: true }] }),
      stop: async () => {}
    },
    hasGeminiKey: true,
    discoverLocalLlmsFn: async () => [],
    detectSttFn: () => [{ engine: "windows-speech", available: false, ready: false, detail: "kurulu değil" }]
  });

  const nativeCheck = report.checks.find((c) => c.id === "native");
  assert.equal(nativeCheck.status, "ok");
  assert.match(nativeCheck.detail, /yakalama 12ms/);
  assert.match(nativeCheck.detail, /pencere 185µs/);

  const sttCheck = report.checks.find((c) => c.id === "local_stt");
  assert.equal(sttCheck.status, "warn");
});

test("local-stt accepts localhost HTTP endpoint without trailing slash", () => {
  const backends = detectLocalSttBackends({
    endpointOverride: `http://${LOOPBACK_HOST}:8000`,
    existsSync: () => false,
    readdirSync: () => [],
    probeWindowsSpeech: () => ({ available: false, cultures: [] })
  });
  const httpBackend = backends.find((b) => b.engine === "http");
  assert.ok(httpBackend);
  assert.equal(httpBackend.ready, true);
});

test("sensitive credential files are blocked by shell-runner and file-tools", () => {
  assert.equal(classifyShellCommand("Get-Content C:\\Users\\x\\AppData\\Roaming\\Pusula Dive\\planner-api-key.bin").requiresConfirmation, true);
  assert.equal(classifyShellCommand("Get-Content C:\\Users\\x\\AppData\\Roaming\\Pusula Dive\\browser-bridge-token").requiresConfirmation, true);
  assert.throws(() => resolveUserPath("C:\\Users\\x\\AppData\\Roaming\\Pusula Dive\\browser-bridge-token"), /engellendi/);
});

test("browser bridge rejects query-string token and omits wildcard CORS header", async () => {
  const bridge = createBrowserBridge({ port: 0, token: "secret-bridge-token-123456" });
  await bridge.start();
  const port = bridge.getPort();
  const base = `http://${LOOPBACK_HOST}:${port}`;
  try {
    const queryAuth = await fetch(`${base}/status?token=secret-bridge-token-123456`);
    assert.equal(queryAuth.status, 403);
    assert.equal(queryAuth.headers.get("access-control-allow-origin"), null);

    const headerAuth = await fetch(`${base}/status`, {
      headers: { "x-pusula-token": "secret-bridge-token-123456" }
    });
    assert.equal(headerAuth.status, 200);
    assert.equal(headerAuth.headers.get("access-control-allow-origin"), null);
  } finally {
    await bridge.stop();
  }
});

test("context-memory flush persists pending debounced recent entries immediately", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pusula-mem-"));
  const file = path.join(dir, "memory.json");
  try {
    const mem = createContextMemory(file);
    await mem.recordRecent({ tool: "open_application", summary: "Chrome açıldı" });
    await mem.flush();
    const raw = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(raw.recent.length, 1);
    assert.equal(raw.recent[0].tool, "open_application");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
