const test = require("node:test");
const assert = require("node:assert/strict");

const { parseLocalIntent, isVoiceFastPathIntent } = require("../src/core/local-intent.cjs");
const { normalizeAllowedKey, normalizeComputerToolCall, classifyActionRisk } = require("../src/core/computer-actions.cjs");
const { PROVIDER_PRESETS, resolveProviderConfig } = require("../src/core/planner-provider.cjs");
const { MCP_PRESETS, validateServerConfig } = require("../src/core/mcp-client.cjs");
const { listInstalledApps } = require("../src/core/windows-apps.cjs");

test("Windows shortcuts, Win+L lock, brightness, screenshot, record, and copy-paste intents parse properly", () => {
  const winL = parseLocalIntent("Windows + L yap");
  assert.equal(winL.kind, "lock_screen");
  assert.equal(Boolean(winL.consequential), false);
  assert.equal(isVoiceFastPathIntent(winL), true);

  assert.equal(normalizeAllowedKey("WIN+L"), "");
  assert.equal(normalizeAllowedKey("WIN+V"), "WIN+V");
  assert.equal(normalizeAllowedKey("WIN+SHIFT+S"), "WIN+SHIFT+S");
  assert.equal(normalizeAllowedKey("WIN+ALT+R"), "WIN+ALT+R");
  assert.equal(normalizeAllowedKey("WIN+CTRL+D"), "WIN+CTRL+D");

  const ss = parseLocalIntent("ekran görüntüsü al");
  assert.equal(ss.kind, "system_control");
  assert.equal(ss.args.action, "screenshot");

  const rec = parseLocalIntent("ekran kaydını başlat");
  assert.equal(rec.kind, "system_control");
  assert.equal(rec.args.action, "screen_record_toggle");

  const brDown = parseLocalIntent("görüntü parlaklığını azalt");
  assert.equal(brDown.kind, "system_control");
  assert.equal(brDown.args.action, "brightness_delta");
  assert.ok(brDown.args.delta < 0);

  const brSet = parseLocalIntent("parlaklığı 70 yap");
  assert.equal(brSet.args.action, "brightness_set");
  assert.equal(brSet.args.value, 70);

  const clipPaste = parseLocalIntent("merhaba dünya metnini kopyala ve yapıştır");
  assert.equal(clipPaste.kind, "clipboard_paste");
  assert.equal(clipPaste.args.text, "merhaba dünya");

  const brTool = normalizeComputerToolCall({
    name: "system_control",
    args: { action: "brightness_set", value: 60, purpose: "parlaklığı ayarla" }
  });
  assert.equal(brTool.action, "brightness_set");
  assert.equal(classifyActionRisk(brTool).requiresApproval, false);
});

test("Expanded provider groups, Office/Adobe/ArtCraft MCP presets, and installed app listing work", async () => {
  const groups = new Set(Object.values(PROVIDER_PRESETS).map((p) => p.group));
  assert.ok(groups.has("cloud"));
  assert.ok(groups.has("local"));
  assert.ok(groups.has("other"));
  assert.equal(resolveProviderConfig({ provider: "groq", apiKey: "gsk_test" }).endpoint, PROVIDER_PRESETS.groq.baseUrl);
  assert.equal(resolveProviderConfig({ provider: "jan" }).enabled, true);
  assert.equal(resolveProviderConfig({ provider: "together", apiKey: "tog_test" }).model, PROVIDER_PRESETS.together.defaultModel);

  const categories = new Set(MCP_PRESETS.map((p) => p.category));
  assert.ok(categories.has("ofis"));
  assert.ok(categories.has("adobe"));
  assert.ok(categories.has("artcraft"));
  const validated = validateServerConfig({
    id: "vectorcraft",
    name: "VectorCraft",
    category: "artcraft",
    command: "vectorcraft-cli",
    args: ["mcp", "--connect", "127.0.0.1:7979"],
    description: "Vektör köprüsü"
  });
  assert.equal(validated.category, "artcraft");
  assert.equal(validated.description, "Vektör köprüsü");

  const apps = await listInstalledApps({
    listApps: async () => [
      { Name: "Word", AppID: "word.id" },
      { Name: "word", AppID: "word.dup" },
      { Name: "Adobe Photoshop", AppID: "ps.id" }
    ]
  });
  assert.equal(apps.length, 2);
});
