const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { DEFAULT_LIVE_MODEL, DEFAULT_PREFERENCES, createContextMemory } = require("../src/core/context-memory.cjs");
const { askPlanner, chatWithProvider, extractJsonObject, resolveProviderConfig } = require("../src/core/planner-provider.cjs");
const { normalizeComputerToolCall } = require("../src/core/computer-actions.cjs");

test("context memory persists, redacts secrets, formats prompt, and clears cleanly", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pusula-mem-"));
  const file = path.join(dir, "memory.json");
  try {
    const mem = createContextMemory(file);
    await mem.remember("projeler", "C:\\Users\\salih\\Desktop\\kodlama");
    await mem.remember("not", "key AIzaSyDummySecretValue123456789012345");
    const facts = await mem.listFacts();
    assert.equal(facts.length, 2);
    assert.match(facts[1].value, /\[gizli-anahtar\]/);

    const prompt = await mem.formatForSystemPrompt();
    assert.match(prompt, /KULLANICI BAĞLAM HAFIZASI/);
    assert.match(prompt, /projeler/);

    await mem.recordRecent({ tool: "open_application", summary: "Uygulama aç: Chrome" });
    await mem.recordRecent({ tool: "browser_tabs", summary: "Sekme (list): tarayıcı" });
    await mem.recordRecent({ tool: "scroll", summary: "Kaydır (down): etkin pencere" });
    const promptWithRecent = await mem.formatForSystemPrompt();
    assert.match(promptWithRecent, /KULLANICI BAĞLAM HAFIZASI/);
    assert.match(promptWithRecent, /SON İŞLEMLER/);
    assert.match(promptWithRecent, /Uygulama aç: Chrome/);
    assert.ok(promptWithRecent.length <= 1100);

    const prefs = await mem.getPreferences();
    assert.equal(prefs.liveModel, DEFAULT_LIVE_MODEL);
    assert.equal(DEFAULT_PREFERENCES.liveModel, "gemini-4-live");
    await mem.setPreferences({ liveModel: "gemini-4-live-custom" });
    assert.equal((await mem.getPreferences()).liveModel, "gemini-4-live-custom");

    await mem.clear();
    assert.equal((await mem.listFacts()).length, 0);
    assert.equal(await mem.formatForSystemPrompt(), "");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("multi-provider BYOM supports OpenAI-compatible, Anthropic, Ollama, and custom endpoints", async () => {
  const ollama = resolveProviderConfig({ provider: "ollama" });
  assert.equal(ollama.enabled, true);
  assert.match(ollama.endpoint, /127\.0\.0\.1:11434/);

  assert.throws(() => resolveProviderConfig({ provider: "deepseek" }), /API anahtarı/);
  assert.throws(() => resolveProviderConfig({ provider: "openai", apiKey: "k", baseUrl: "http://evil.example/v1" }), /HTTPS/);

  const res = await askPlanner(
    { provider: "ollama", task: "Masaüstündeki pdf dosyalarını listele" },
    {
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ choices: [{ message: { content: "Get-ChildItem ~/Desktop -Filter *.pdf" } }] })
      })
    }
  );
  assert.match(res.plan, /Get-ChildItem/);

  let seenHeaders;
  const claude = await chatWithProvider(
    { provider: "anthropic", apiKey: "sk-ant-test", userPrompt: "Selam" },
    {
      fetchImpl: async (_url, init) => {
        seenHeaders = init.headers;
        return {
          ok: true,
          json: async () => ({ content: [{ type: "text", text: "Merhaba Claude!" }] })
        };
      }
    }
  );
  assert.equal(seenHeaders["x-api-key"], "sk-ant-test");
  assert.equal(claude.content, "Merhaba Claude!");

  const customCfg = resolveProviderConfig({
    provider: "custom",
    baseUrl: "https://llm.example.com/v1/chat/completions",
    model: "my-fast-model"
  });
  assert.equal(customCfg.model, "my-fast-model");

  assert.throws(() => normalizeComputerToolCall({
    name: "remember_context",
    args: { action: "save", key: "banka şifre", value: "1234" }
  }), /Parola|gizli/);
});

test("chatWithProvider supports multi-turn messages, jsonMode on supported providers, and extractJsonObject", async () => {
  assert.deepEqual(
    extractJsonObject('Tabii, açıyorum:\n```json\n{"intent":{"kind":"file_action","args":{"action":"open","path":"a}b.txt"}},"reply":"Açtım"}\n```\nNot: {ek bilgi}'),
    { intent: { kind: "file_action", args: { action: "open", path: "a}b.txt" } }, reply: "Açtım" }
  );
  assert.deepEqual(
    extractJsonObject('Not: {bozuk} sonra {"intent":{"kind":"datetime","args":{}},"reply":"Saat"} bitti.'),
    { intent: { kind: "datetime", args: {} }, reply: "Saat" }
  );
  assert.equal(extractJsonObject("Sadece düz Türkçe yanıt."), null);

  const bodies = {};
  for (const [provider, apiKey] of [
    ["openai", "sk-test"],
    ["gemini", "AIzaSyTest"],
    ["deepseek", "sk-ds"],
    ["openrouter", "sk-or"],
    ["ollama", ""],
    ["anthropic", "sk-ant"]
  ]) {
    await chatWithProvider(
      {
        provider,
        apiKey,
        systemPrompt: "Kısa yanıt ver.",
        messages: [
          { role: "user", content: "Masaüstünü listele" },
          { role: "assistant", content: "1. a.txt, 2. b.pdf" },
          { role: "user", content: "ikincisini aç" }
        ],
        jsonMode: true
      },
      {
        fetchImpl: async (_url, init) => {
          bodies[provider] = JSON.parse(init.body);
          return {
            ok: true,
            json: async () => provider === "anthropic"
              ? { content: [{ type: "text", text: "Tamam" }] }
              : { choices: [{ message: { content: '{"ok":true}' } }] }
          };
        }
      }
    );
  }

  for (const provider of ["openai", "gemini", "deepseek", "openrouter", "ollama"]) {
    assert.deepEqual(bodies[provider].response_format, { type: "json_object" });
    assert.equal(bodies[provider].messages.length, 4);
    assert.equal(bodies[provider].messages[0].role, "system");
    assert.equal(bodies[provider].messages[1].content, "Masaüstünü listele");
    assert.equal(bodies[provider].messages[3].content, "ikincisini aç");
  }
  assert.equal("response_format" in bodies.anthropic, false);
  assert.equal(bodies.anthropic.messages.length, 3);
  assert.equal(bodies.anthropic.system, "Kısa yanıt ver.");
});
