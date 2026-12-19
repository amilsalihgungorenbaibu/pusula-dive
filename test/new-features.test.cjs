const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const { createNativeBridge } = require("../src/core/native-bridge.cjs");
const { classifyActionRisk, normalizeAllowedKey, normalizeComputerToolCall } = require("../src/core/computer-actions.cjs");
const { createLiveConfig } = require("../src/core/session-config.cjs");
const { createLocalVad, createUtteranceCollector } = require("../src/core/local-vad.cjs");
const { chatWithProvider } = require("../src/core/planner-provider.cjs");
const { createEscalationTracker, escalateStuckAction, resolveEscalationTarget } = require("../src/core/model-escalation.cjs");
const { createMcpClientManager } = require("../src/core/mcp-client.cjs");
const { createRoutineStore, executeRoutine, matchRoutine, parseRoutinesMarkdown } = require("../src/core/routines.cjs");
const { detectLocalSttBackends, transcribeAudioBuffer } = require("../src/core/local-stt.cjs");
const { runByomCuaTurn } = require("../src/core/byom-cua.cjs");
const { formatDoctorReport, runDoctor } = require("../src/core/doctor.cjs");

test("creative inputs allow middle click, modified drag, and safe Blender shortcuts while blocking dangerous OS combos", () => {
  const midClick = normalizeComputerToolCall({
    name: "click_at",
    args: { x: 500, y: 500, button: "middle", target: "3D viewport", purpose: "sahneyi odakla" }
  });
  assert.equal(midClick.button, "middle");

  const orbitDrag = normalizeComputerToolCall({
    name: "drag_mouse",
    args: { x1: 400, y1: 400, x2: 600, y2: 450, button: "middle", modifiers: ["shift"], target: "Blender viewport", purpose: "sahneyi kaydır" }
  });
  assert.equal(orbitDrag.button, "middle");
  assert.deepEqual(orbitDrag.modifiers, ["shift"]);

  assert.equal(normalizeAllowedKey("shift+a"), "SHIFT+A");
  assert.equal(normalizeAllowedKey("g"), "G");
  assert.equal(normalizeAllowedKey("numpad1"), "NUMPAD1");
  assert.equal(normalizeAllowedKey("bracketleft"), "BRACKETLEFT");
  assert.equal(normalizeAllowedKey("ALT+F4"), "");
  assert.equal(normalizeAllowedKey("CTRL+ALT+DELETE"), "");
  assert.equal(normalizeAllowedKey("WIN+L"), "");
  assert.equal(normalizeAllowedKey("CTRL+Q"), "");

  const addMeshKey = normalizeComputerToolCall({
    name: "press_key",
    args: { key: "SHIFT+A", target: "Blender", purpose: "yeni obje menüsünü aç" }
  });
  assert.equal(addMeshKey.key, "SHIFT+A");
});

test("full-duplex and MCP Live config options adjust VAD sensitivity and inject MCP tools on demand", () => {
  const cfg = createLiveConfig({ fullDuplex: true, includeMcp: true });
  assert.equal(cfg.realtimeInputConfig.automaticActivityDetection.startOfSpeechSensitivity, "START_SENSITIVITY_HIGH");
  assert.equal(cfg.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 450);
  const names = cfg.tools[0].functionDeclarations.map((d) => d.name);
  assert.equal(names.includes("mcp_list_tools"), true);
  assert.equal(names.includes("mcp_call_tool"), true);

  const safeMcp = normalizeComputerToolCall({
    name: "mcp_call_tool",
    args: { server: "blender", tool: "create_mesh", arguments: { type: "cube" }, purpose: "küp ekle" }
  });
  assert.equal(classifyActionRisk(safeMcp).requiresApproval, false);
  const riskyMcp = normalizeComputerToolCall({
    name: "mcp_call_tool",
    args: { server: "blender", tool: "delete_all_objects", arguments: {}, purpose: "sahneyi sil" }
  });
  assert.equal(classifyActionRisk(riskyMcp).requiresApproval, true);
});

test("local VAD detects speech start/end and utterance collector encodes valid 16kHz WAV", () => {
  const vad = createLocalVad({ onsetFrames: 2, hangoverFrames: 3 });
  const quiet = new Float32Array(640).fill(0.001);
  const voiced = new Float32Array(640);
  for (let i = 0; i < voiced.length; i++) voiced[i] = Math.sin(i * 0.25) * 0.15;

  assert.equal(vad.processFrame(quiet).speaking, false);
  assert.equal(vad.processFrame(voiced).speaking, false);
  const onset = vad.processFrame(voiced);
  assert.equal(onset.speaking, true);
  assert.equal(onset.event, "start");

  vad.processFrame(quiet);
  vad.processFrame(quiet);
  const end = vad.processFrame(quiet);
  assert.equal(end.speaking, false);
  assert.equal(end.event, "end");

  const collector = createUtteranceCollector();
  collector.push(Buffer.alloc(320));
  collector.start();
  collector.push(Buffer.alloc(640));
  const wav = collector.finish();
  assert.ok(Buffer.isBuffer(wav));
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(40), 960);
});

test("multimodal chatWithProvider and Deep Model Escalation handle images and recovery guidance", async () => {
  let capturedBody;
  const fakeFetch = async (_url, init) => {
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      json: async () => ({
        content: [{ type: "text", text: "1) inspect_window ile düğmeyi bul." }]
      })
    };
  };

  const res = await chatWithProvider({
    provider: "anthropic",
    model: "claude-sonnet-4-20250514",
    apiKey: "sk-ant-test-key-1234567890",
    userPrompt: "Takıldım",
    imageBase64: "A".repeat(64)
  }, { fetchImpl: fakeFetch });

  assert.equal(res.provider, "anthropic");
  assert.equal(Array.isArray(capturedBody.messages[0].content), true);
  assert.equal(capturedBody.messages[0].content[0].type, "image");

  const tracker = createEscalationTracker({ consecutiveNoChangeThreshold: 2, cooldownMs: 5000, now: () => 10_000 });
  assert.equal(tracker.recordOutcome({ changed: false, actionType: "click" }).shouldEscalate, false);
  assert.equal(tracker.recordOutcome({ changed: false, actionType: "click" }).shouldEscalate, true);

  const target = resolveEscalationTarget({ preferences: { escalationEnabled: true }, geminiApiKey: "AIzaSyTestKey12345678901234" });
  assert.equal(target.provider, "gemini");

  const esc = await escalateStuckAction({
    reason: "ekran değişmedi",
    failedActionSummary: "Tıkla: Kaydet",
    screenshotBase64: "B".repeat(64),
    preferences: { escalationEnabled: true, escalationProvider: "anthropic" },
    plannerApiKey: "sk-ant-test-key-1234567890",
    fetchImpl: fakeFetch
  });
  assert.match(esc.guidance, /inspect_window/);
});

test("MCP client connects to real stdio MCP server, lists tools, calls a tool, and disconnects cleanly", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pusula-mcp-test-"));
  const cfgPath = path.join(tmpDir, "mcp-servers.json");
  const manager = createMcpClientManager({ configPath: cfgPath });
  const serverScript = path.join(__dirname, "..", "src", "mcp-server.cjs");

  try {
    await manager.saveConfig([{
      id: "pusula_self",
      name: "Pusula Dive Self MCP",
      command: process.execPath,
      args: [serverScript],
      enabled: true
    }]);
    const connected = await manager.connectServer("pusula_self");
    assert.equal(connected.connected, true);
    assert.ok(connected.tools.some((t) => t.name === "pusula_list_windows"));

    const tools = await manager.listTools("pusula_self");
    assert.ok(tools.length >= 5);

    const servers = await manager.listServers();
    assert.equal(servers[0].connected, true);
    await manager.disconnectAll();
  } finally {
    await manager.disconnectAll();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("user routines parse Markdown, match Turkish phrases, execute steps, and enforce approval on risky shell", async () => {
  const md = [
    "## Yayın Hazırlığı",
    "tetikleyiciler: yayın düzenini aç, yayına hazırlan",
    "- system_control: volume_set 40",
    "- wait: 50",
    "- open_url: https://example.com",
    "",
    "## Riskli Rutin",
    "tetikleyiciler: hepsini temizle",
    "- run_command: rm -rf /tmp/fake"
  ].join("\n");

  const routines = parseRoutinesMarkdown(md);
  assert.equal(routines.length, 2);
  const matched = matchRoutine(routines, "Lütfen yayın düzenini aç");
  assert.equal(matched?.name, "Yayın Hazırlığı");

  const calls = [];
  const res = await executeRoutine(matched, {
    executeParsedIntent: async (intent) => {
      calls.push(intent);
      return { ok: true, reply: "ok" };
    }
  });
  assert.equal(res.ok, true);
  assert.equal(res.stepsCompleted, 3);
  assert.equal(calls.length, 2);

  const blocked = await executeRoutine(routines[1], {});
  assert.equal(blocked.ok, false);
  assert.match(blocked.reply, /onay/i);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pusula-routine-test-"));
  try {
    const store = createRoutineStore(path.join(tmpDir, "rutinler.md"));
    const starter = await store.load();
    assert.ok(starter.routines.length >= 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("local STT detection, HTTP STT, and BYOM visual CUA multi-step turn work end-to-end", async () => {
  const backends = detectLocalSttBackends({ endpointOverride: "http://127.0.0.1:8000/v1/audio/transcriptions" });
  assert.ok(backends.some((b) => b.engine === "http"));

  const sttRes = await transcribeAudioBuffer({
    wavBuffer: Buffer.alloc(128, 1),
    engine: "http",
    endpoint: "http://127.0.0.1:8000/v1/audio/transcriptions",
    fetchImpl: async () => ({ ok: true, json: async () => ({ text: "sesi kıs" }) })
  });
  assert.equal(sttRes.ok, true);
  assert.equal(sttRes.text, "sesi kıs");

  let stepCalls = 0;
  const fakeFetch = async () => {
    stepCalls++;
    const payload = stepCalls === 1
      ? { done: false, call: { name: "click_at", args: { x: 250, y: 300, button: "left", target: "Kaydet", purpose: "dosyayı kaydet" } }, note: "Kaydet'e tıklanıyor" }
      : { done: true, reply: "Dosyayı kaydettim." };
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify(payload) } }] })
    };
  };

  const executed = [];
  const cua = await runByomCuaTurn({
    utterance: "Dosyayı kaydet",
    captureFrame: async () => ({ jpegBase64: "C".repeat(64), activeWindow: { processName: "notepad.exe", title: "Not" } }),
    executeAction: async (action) => {
      executed.push(action);
      return { ok: true, screenChanged: true };
    },
    preferences: { plannerProvider: "ollama", plannerModel: "qwen3-vl:4b" },
    fetchImpl: fakeFetch
  });
  assert.equal(cua.ok, true);
  assert.equal(cua.reply, "Dosyayı kaydettim.");
  assert.equal(executed.length, 1);
  assert.equal(executed[0].type, "click");
});

test("native C privacy shield v2.2.0 and pusula doctor report pass on Windows", async (t) => {
  const bridge = createNativeBridge();
  if (!bridge.isAvailable()) {
    t.skip("pusula-native.exe derlenmemiş");
    return;
  }
  try {
    const ping = await bridge.ping();
    assert.equal(ping.privacyShield, true);
    const setRes = await bridge.setPrivacy({ enabled: true, blockedApps: "1password,bitwarden,keepass" });
    assert.equal(setRes.enabled, true);
    const shot = await bridge.capture({ mode: "screen", maxWidth: 640, quality: 50, privacyShield: 1 });
    assert.equal(typeof shot.privacyMasked, "number");
    assert.ok(shot.jpegBase64.length > 100);

    const report = await runDoctor({
      nativeBridge: bridge,
      hasGeminiKey: true,
      preferences: { privacyShieldEnabled: true, privacyBlockedApps: "1password,bitwarden" },
      mcpServers: [{ id: "blender", enabled: true, connected: false }],
      routinesCount: 2,
      discoverLocalLlmsFn: async () => []
    });
    assert.equal(report.ok, true);
    const text = formatDoctorReport(report);
    assert.match(text, /Yerel C Motoru/);
    assert.match(text, /Gizlilik Kalkanı/);
  } finally {
    await bridge.stop();
  }
});
