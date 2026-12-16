const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createContextMemory } = require("../src/core/context-memory.cjs");
const { askPlanner, chatWithProvider, resolveProviderConfig } = require("../src/core/planner-provider.cjs");
const { normalizeComputerToolCall } = require("../src/core/computer-actions.cjs");

test("context memory persists, redacts secrets, formats prompt, and clears cleanly", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mursid-mem-"));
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

    await mem.clear();
    assert.equal((await mem.listFacts()).length, 0);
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
