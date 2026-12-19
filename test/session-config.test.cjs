const test = require("node:test");
const assert = require("node:assert/strict");
const { createLiveConfig, normalizeApiKey } = require("../src/core/session-config.cjs");

test("Live API config requests Turkish audio with transcripts and concise structured instruction", () => {
  const config = createLiveConfig();
  assert.deepEqual(config.responseModalities, ["AUDIO"]);
  assert.equal(config.speechConfig.languageCode, "tr-TR");
  assert.equal(config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
  assert.ok(config.systemInstruction.length >= 5000 && config.systemInstruction.length <= 7000, `unexpected prompt length: ${config.systemInstruction.length}`);
  assert.doesNotMatch(config.systemInstruction, /10FastFingers|M5 Bilişim|Ketebe|Antigravity|LinkedIn/i);
  assert.match(config.systemInstruction, /canlı ekran görüntüsü akışı değişimde hızlanır/i);
  assert.match(config.systemInstruction, /\[SİSTEM BAĞLAMI\]/);
  assert.match(config.systemInstruction, /doğrudan ilk aracı çağır/i);
  assert.match(config.systemInstruction, /kâmilen/i);
  assert.match(config.systemInstruction, /system_control/);
  assert.match(config.systemInstruction, /browser_tabs/);
  assert.match(config.systemInstruction, /file_action/);
  assert.match(config.systemInstruction, /run_command/);
  assert.match(config.systemInstruction, /annotate_screen/);
  assert.match(config.systemInstruction, /observe_desktop/);
  assert.match(config.systemInstruction, /onay\/iptal sonrası aynı işlem için tekrar onay isteme/i);
  assert.match(config.systemInstruction, /YAZMA vs GÖNDERME/);
  assert.match(config.systemInstruction, /paceMs:25/);
  assert.match(config.systemInstruction, /modalPopup:true/);
  assert.match(config.systemInstruction, /screenChanged:false/);
  assert.match(config.systemInstruction, /Parola/);
  assert.equal(config.realtimeInputConfig.automaticActivityDetection.endOfSpeechSensitivity, "END_SENSITIVITY_HIGH");
  assert.equal(config.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 650);
  assert.match(config.systemInstruction, /zoom:true/);
  assert.match(config.systemInstruction, /doubleClick:true/);
  assert.match(config.systemInstruction, /nearX\/nearY/);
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
    "media_control",
    "browser_tabs",
    "file_action",
    "inspect_window",
    "uia_action",
    "uia_find_and_act",
    "scroll",
    "annotate_screen",
    "inspect_region",
    "remember_context",
    "delegate_planner",
    "observe_desktop",
    "stop_conversation",
    "ask_choice",
    "click_at",
    "drag_mouse",
    "type_text",
    "press_key"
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
