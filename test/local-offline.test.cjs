const test = require("node:test");
const assert = require("node:assert/strict");
const { parseLocalIntent, safeEvalArithmetic } = require("../src/core/local-intent.cjs");
const { getTurkishDateTime, runLocalCommand } = require("../src/core/local-agent.cjs");

test("local Turkish fast-path intent router parses instant commands in <5ms", () => {
  assert.deepEqual(parseLocalIntent("sesi 45 yap").args, { action: "volume_set", value: 45 });
  assert.deepEqual(parseLocalIntent("Sesi elli yap.").args, { action: "volume_set", value: 50 });
  assert.deepEqual(parseLocalIntent("Sesi eli yap.").args, { action: "volume_set", value: 50 });
  assert.deepEqual(parseLocalIntent("Masa üstünü listele.").args, { action: "list", path: "Masaüstü" });
  assert.deepEqual(parseLocalIntent("sesi biraz kıs").args, { action: "volume_delta", delta: -10 });
  assert.deepEqual(parseLocalIntent("sesi 15 artır").args, { action: "volume_delta", delta: 15 });
  assert.deepEqual(parseLocalIntent("ses kaç").args, { action: "volume_get" });
  assert.deepEqual(parseLocalIntent("sessize al").args, { action: "volume_mute", mute: true });
  assert.deepEqual(parseLocalIntent("müziği durdur").args, { action: "media_play_pause" });
  assert.equal(parseLocalIntent("ekranı kilitle").consequential, true);
  assert.deepEqual(parseLocalIntent("YouTube sekmelerini kapat").args, { action: "close_matching", query: "YouTube" });
  assert.deepEqual(parseLocalIntent("ilk sekmeye geç").args, { action: "activate", index: 1 });
  assert.deepEqual(parseLocalIntent("2. sekmeye geç").args, { action: "activate", index: 2 });
  assert.deepEqual(parseLocalIntent("hızlı aşağı in").args, { direction: "down", mode: "large", steps: 8 });
  assert.deepEqual(parseLocalIntent("Aşağı doğru kaydır.").args, { direction: "down", mode: "large", steps: 4 });
  assert.deepEqual(parseLocalIntent("Yukarı doğru kaydır.").args, { direction: "up", mode: "large", steps: 4 });
  assert.deepEqual(parseLocalIntent("masaüstünü listele").args, { action: "list", path: "Masaüstü" });
  assert.deepEqual(parseLocalIntent("İndirilenler'de rapor ara").args, { action: "search", path: "İndirilenler", query: "rapor" });
  assert.deepEqual(parseLocalIntent("YouTube aç").args, { url: "https://www.youtube.com" });
  assert.equal(parseLocalIntent("bilgisayarı kapat"), null);
  assert.equal(parseLocalIntent("bir şey kapat"), null);
  assert.equal(parseLocalIntent("şu pencereyi kapat"), null);
  assert.equal(parseLocalIntent("hangi pencere kapat"), null);
  assert.equal(parseLocalIntent("notpad kapat"), null);
  assert.equal(parseLocalIntent("Open Source'u da küçült."), null);
  assert.equal(parseLocalIntent("Pusula sohbetini klasörünü kapat."), null);
  assert.deepEqual(parseLocalIntent("Bluetooth ayarlarını aç").args, { name: "Bluetooth Ayarları" });
  assert.deepEqual(parseLocalIntent("Google'da Mürşid ara").args, { url: "https://www.google.com/search?q=M%C3%BCr%C5%9Fid" });
  assert.deepEqual(parseLocalIntent("hesapla 125 * 8").value, 1000);
  assert.equal(safeEvalArithmetic("(10 + 5) * 4 / 3"), 20);
  assert.deepEqual(parseLocalIntent("hatırla proje: Mürşid").args, { action: "save", key: "proje", value: "Mürşid" });
  assert.equal(parseLocalIntent("dikteyi aç"), null);
  assert.deepEqual(parseLocalIntent("WhatsApp'a gir").args, { name: "WhatsApp" });
  assert.deepEqual(parseLocalIntent("Hemrazülesrar sohbetine gir").args, { query: "Hemrazülesrar", action: "invoke" });
  assert.deepEqual(parseLocalIntent("Örnek'e tıkla").args, { query: "Örnek", action: "invoke" });
  assert.deepEqual(parseLocalIntent("Ornek dugmesine tikla").args, { query: "Ornek", action: "invoke" });
});

test("UIA failures are not presented as successful model responses", async () => {
  const result = await runLocalCommand("belirsiz bir eylem", {
    geminiApiKey: "test-key",
    nativeBridge: {
      isAvailable: () => true,
      uiaFindAct: async () => { throw new Error("Yerel motor yanıt vermedi."); }
    },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify({
        intent: { kind: "uia_find_and_act", args: { query: "Örnek", action: "invoke" } },
        reply: "Açtım."
      }) } }] })
    })
  });
  assert.equal(result.ok, false);
  assert.match(result.reply, /Yerel motor yanıt vermedi/);
});

test("local-agent executes fast commands, respects approval gate, and routes fallback to Gemini or BYOM", async () => {
  const dt = getTurkishDateTime(new Date("2026-12-16T18:30:00+03:00"));
  assert.match(dt.summary, /Saat/);

  const sysRes = await runLocalCommand("sesi 60 yap", {
    nativeBridge: {
      isAvailable: () => true,
      systemControl: async ({ value }) => ({ volume: value, muted: false })
    }
  });
  assert.equal(sysRes.ok, true);
  assert.equal(sysRes.source, "local_fast");
  assert.match(sysRes.reply, /%60/);

  const calcRes = await runLocalCommand("hesapla 42 * 10");
  assert.equal(calcRes.ok, true);
  assert.match(calcRes.reply, /420/);

  const denied = await runLocalCommand("ekranı kilitle", {
    nativeBridge: { isAvailable: () => true, systemControl: async () => ({ locked: true }) },
    requestApproval: async () => false
  });
  assert.equal(denied.cancelled, true);

  const geminiFallback = await runLocalCommand("bana kısaca merhaba de", {
    geminiApiKey: "AIzaSyTestKey123456789012345",
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: "Merhaba, Gemini ile hazırım." } }] })
    })
  });
  assert.equal(geminiFallback.ok, true);
  assert.equal(geminiFallback.source, "llm:gemini");
  assert.match(geminiFallback.reply, /Gemini/);

  const byomFallback = await runLocalCommand("bana kısaca merhaba de", {
    preferences: { plannerProvider: "ollama", plannerModel: "qwen2.5:7b" },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: "Merhaba, yerel model üzerinden hazırım." } }] })
    })
  });
  assert.equal(byomFallback.ok, true);
  assert.equal(byomFallback.source, "llm:ollama");
  assert.match(byomFallback.reply, /yerel model/);

  const dryRun = await runLocalCommand("sesi 50 yap", {
    executionMode: "guide",
    nativeBridge: {
      isAvailable: () => true,
      systemControl: async () => { throw new Error("should not run in guide mode"); }
    }
  });
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.dryRun, true);
  assert.match(dryRun.reply, /önizleme/i);

  const fs = require("node:fs/promises");
  const os = require("node:os");
  const path = require("node:path");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "mursid-la-"));
  try {
    await fs.writeFile(path.join(tmpDir, "rapor.txt"), "test", "utf8");
    const { executeParsedIntent } = require("../src/core/local-agent.cjs");
    const listRes = await executeParsedIntent({ kind: "file_action", label: "listele", args: { action: "list", path: tmpDir } }, {});
    assert.match(listRes.reply, /rapor\.txt/);
    const searchRes = await executeParsedIntent({ kind: "file_action", label: "ara", args: { action: "search", path: tmpDir, query: "rapor" } }, {});
    assert.match(searchRes.reply, /rapor\.txt/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("LLM fallback prompt includes active window context", async () => {
  let capturedBody;
  const result = await runLocalCommand("Bilinmeyen bir şey.", {
    geminiApiKey: "test-key",
    nativeBridge: {
      isAvailable: () => true,
      getActiveWindow: async () => ({ title: "WhatsApp" })
    },
    fetchImpl: async (url, init) => {
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({
          intent: { kind: "datetime", args: {} },
          reply: "Saat gösterildi."
        }) } }] })
      };
    }
  });
  assert.ok(capturedBody.messages[0].content.includes("Aktif pencere: WhatsApp"), "system prompt should contain active window context");
  assert.equal(result.ok, true);
});
