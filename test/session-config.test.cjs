const test = require("node:test");
const assert = require("node:assert/strict");
const { createLiveConfig, normalizeApiKey } = require("../src/core/session-config.cjs");

test("Live API config requests Turkish audio with transcripts", () => {
  const config = createLiveConfig();
  assert.deepEqual(config.responseModalities, ["AUDIO"]);
  assert.equal(config.speechConfig.languageCode, "tr-TR");
  assert.equal(config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
  assert.match(config.systemInstruction, /canlı ekran görüntüsü akışı değişimde hızlanır/);
  assert.match(config.systemInstruction, /yalnızca nasıl yapılacağını anlatma/);
  assert.match(config.systemInstruction, /DOĞRUDAN aracı çağır/);
  assert.match(config.systemInstruction, /system_control/);
  assert.match(config.systemInstruction, /browser_tabs/);
  assert.match(config.systemInstruction, /file_action/);
  assert.match(config.systemInstruction, /run_command/);
  assert.match(config.systemInstruction, /onay penceresinde Onayla ya da İptal dedikten sonra aynı işlem için tekrar onay isteme/i);
  assert.match(config.systemInstruction, /fare imlecini ele geçirmemek/);
  assert.equal(config.realtimeInputConfig.automaticActivityDetection.endOfSpeechSensitivity, "END_SENSITIVITY_HIGH");
  assert.equal(config.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 420);
  const computerTools = config.tools[0].functionDeclarations;
  assert.deepEqual(config.thinkingConfig, { thinkingLevel: "MINIMAL" });
  assert.ok(computerTools.every((declaration) => declaration.behavior === "NON_BLOCKING"));
  assert.deepEqual(computerTools.map(({ name }) => name), [
    "run_command",
    "list_windows",
    "manage_window",
    "clipboard_action",
    "open_application",
    "open_url",
    "system_control",
    "browser_tabs",
    "file_action",
    "inspect_window",
    "uia_action",
    "uia_find_and_act",
    "scroll_window",
    "inspect_region",
    "remember_context",
    "delegate_planner",
    "request_desktop_view",
    "wait_for_desktop",
    "stop_conversation",
    "ask_choice",
    "click_at",
    "drag_mouse",
    "type_text",
    "press_key",
    "scroll"
  ]);
  assert.deepEqual(computerTools.find(({ name }) => name === "click_at").parametersJsonSchema.required, [
    "x",
    "y",
    "button",
    "target",
    "purpose"
  ]);
  assert.deepEqual(computerTools.find(({ name }) => name === "open_url").parametersJsonSchema.required, [
    "url",
    "purpose"
  ]);
  assert.deepEqual(config.inputAudioTranscription, {});
  assert.deepEqual(config.outputAudioTranscription, {});
  assert.deepEqual(config.sessionResumption, {});
  assert.deepEqual(config.contextWindowCompression, { slidingWindow: {} });
});

test("Live API can resume a previous session after reconnecting", () => {
  const config = createLiveConfig({ resumptionHandle: "resume-token" });
  assert.deepEqual(config.sessionResumption, { handle: "resume-token" });
});

test("API keys are trimmed but never accepted when malformed", () => {
  assert.equal(normalizeApiKey(`  ${"a".repeat(32)}  `), "a".repeat(32));
  assert.throws(() => normalizeApiKey("short"));
  assert.throws(() => normalizeApiKey(`key ${"a".repeat(32)}`));
  assert.throws(() => normalizeApiKey("a".repeat(513)));
  assert.throws(() => normalizeApiKey(undefined));
});
