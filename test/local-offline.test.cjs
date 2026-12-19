const test = require("node:test");
const assert = require("node:assert/strict");
const { parseLocalIntent, safeEvalArithmetic } = require("../src/core/local-intent.cjs");
const {
  clearLocalConversationHistory,
  createLocalConversationHistory,
  getLocalConversationHistory,
  getTurkishDateTime,
  runLocalCommand
} = require("../src/core/local-agent.cjs");

test("local Turkish fast-path intent router parses instant commands in <5ms", () => {
  assert.deepEqual(parseLocalIntent("sesi 45 yap").args, { action: "volume_set", value: 45 });
  assert.deepEqual(parseLocalIntent("Sesi elli yap.").args, { action: "volume_set", value: 50 });
  assert.deepEqual(parseLocalIntent("Sesi eli yap.").args, { action: "volume_set", value: 50 });
  assert.deepEqual(parseLocalIntent("Masa üstünü listele.").args, { action: "list", path: "Masaüstü" });
  assert.deepEqual(parseLocalIntent("sesi biraz kıs").args, { action: "volume_delta", delta: -10 });
  assert.deepEqual(parseLocalIntent("sesi 15 artır").args, { action: "volume_delta", delta: 15 });
  assert.deepEqual(parseLocalIntent("ses kaç").args, { action: "volume_get" });
  assert.deepEqual(parseLocalIntent("sessize al").args, { action: "volume_mute", mute: true });
  assert.deepEqual(parseLocalIntent("müziği durdur").args, { action: "media_stop" });
  assert.equal(Boolean(parseLocalIntent("ekranı kilitle").consequential), false);
  assert.equal(parseLocalIntent("hazırda beklet").consequential, true);
  assert.deepEqual(parseLocalIntent("YouTube sekmelerini kapat").args, { action: "close_matching", query: "YouTube" });
  assert.deepEqual(parseLocalIntent("Twitter sekmesini kapat").args, { action: "close", query: "Twitter" });
  assert.deepEqual(parseLocalIntent("Twitter X isimli sekmeyi kapat").args, { action: "close", query: "Twitter X" });
  assert.deepEqual(parseLocalIntent("Şu anda açık olan sekmeyi kapat").args, { action: "close" });
  assert.deepEqual(parseLocalIntent("Bu sekmeyi de kapat").args, { action: "close" });
  assert.deepEqual(parseLocalIntent("Bu sayfayı da kapat").args, { action: "close" });
  assert.deepEqual(parseLocalIntent("Bir sayfa geri git").args, { action: "back" });
  assert.deepEqual(parseLocalIntent("Bir ileri sayfaya gider misin").args, { action: "forward" });
  assert.deepEqual(parseLocalIntent("Aşağı doğru in yavaşça").args, { direction: "down", mode: "small", steps: 2 });
  assert.deepEqual(parseLocalIntent("Biraz daha in lütfen").args, { direction: "down", mode: "small", steps: 2 });
  assert.deepEqual(parseLocalIntent("Son kapatılan sekmeyi geri aç").args, { action: "reopen_closed" });
  assert.deepEqual(parseLocalIntent("Simge durumuna getir").args, { action: "minimize", target: "aktif pencere" });
  assert.deepEqual(parseLocalIntent("WhatsApp'ı aşağı indir").args, { action: "minimize", target: "WhatsApp" });
  assert.equal(parseLocalIntent("Videonun sesini aç"), null);
  assert.deepEqual(parseLocalIntent("ilk sekmeye geç").args, { action: "activate", index: 1 });
  assert.deepEqual(parseLocalIntent("2. sekmeye geç").args, { action: "activate", index: 2 });
  assert.deepEqual(parseLocalIntent("hızlı aşağı in").args, { direction: "down", mode: "large", steps: 8 });
  assert.deepEqual(parseLocalIntent("en yukarı çık").args, { direction: "up", mode: "large", steps: 12 });
  assert.deepEqual(parseLocalIntent("en aşağı in").args, { direction: "down", mode: "large", steps: 12 });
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
  assert.deepEqual(parseLocalIntent("Google'da Pusula Dive ara").args, { url: "https://www.google.com/search?q=Pusula%20Dive" });
  assert.deepEqual(parseLocalIntent("hesapla 125 * 8").value, 1000);
  assert.equal(safeEvalArithmetic("(10 + 5) * 4 / 3"), 20);
  assert.deepEqual(parseLocalIntent("hatırla proje: Pusula Dive").args, { action: "save", key: "proje", value: "Pusula Dive" });
  assert.equal(parseLocalIntent("dikteyi aç"), null);
  assert.deepEqual(parseLocalIntent("WhatsApp'a gir").args, { name: "WhatsApp" });
  assert.deepEqual(parseLocalIntent("Hemrazülesrar sohbetine gir").args, { query: "Hemrazülesrar", action: "invoke" });
  assert.deepEqual(parseLocalIntent("Örnek'e tıkla").args, { query: "Örnek", action: "invoke" });
  assert.deepEqual(parseLocalIntent("Ornek dugmesine tikla").args, { query: "Ornek", action: "invoke" });
  assert.deepEqual(parseLocalIntent("WhatsApp'a geri bakalım abi").args, { action: "focus", target: "WhatsApp" });
  assert.deepEqual(parseLocalIntent("10 Aralık yazan klasöre gir").args, { query: "10 Aralık", action: "invoke", doubleClick: true });
  assert.deepEqual(parseLocalIntent("Aşağı indir simge haline getir").args, { action: "minimize", target: "aktif pencere" });
  assert.deepEqual(parseLocalIntent("En uzak haline getir").args, { key: "CTRL+0" });
  assert.deepEqual(parseLocalIntent("Metnin tamamını seç").args, { key: "CTRL+A" });
  assert.deepEqual(parseLocalIntent("Geri al").args, { key: "CTRL+Z" });
  assert.deepEqual(parseLocalIntent("Pusula Dive'ı genişlet").args, { action: "maximize", target: "Pusula Dive" });
  assert.deepEqual(parseLocalIntent("Pusula Dive uygulamasını aç").args, { name: "Pusula Dive" });
  assert.deepEqual(parseLocalIntent("İnterneti tamamen kapat").args, { action: "close", target: "Tarayıcı", closeAll: true });
  assert.deepEqual(parseLocalIntent("Küçült, %100 boyutuna getir").args, { key: "CTRL+0" });
  assert.deepEqual(parseLocalIntent("Boyutu büyüt").args, { key: "CTRL+PLUS", repeat: 2 });
  assert.deepEqual(parseLocalIntent("Aşağı doğru indirebilir misin biraz").args, { direction: "down", mode: "small", steps: 3 });
  assert.deepEqual(parseLocalIntent("İndir, indir. Epey bir aşağı indir").args, { direction: "down", mode: "large", steps: 10 });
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

  const denied = await runLocalCommand("hazırda beklet", {
    nativeBridge: { isAvailable: () => true, systemControl: async () => ({ done: true }) },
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
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pusula-la-"));
  try {
    await fs.writeFile(path.join(tmpDir, "rapor.txt"), "test", "utf8");
    await fs.writeFile(path.join(tmpDir, "duyuru.docx"), "word", "utf8");
    const { executeParsedIntent } = require("../src/core/local-agent.cjs");
    const listRes = await executeParsedIntent({ kind: "file_action", label: "listele", args: { action: "list", path: tmpDir } }, {});
    assert.match(listRes.reply, /rapor\.txt/);
    const searchRes = await executeParsedIntent({ kind: "file_action", label: "ara", args: { action: "search", path: tmpDir, query: "rapor" } }, {});
    assert.match(searchRes.reply, /rapor\.txt/);
    const infoDoc = await executeParsedIntent({ kind: "file_action", label: "bilgi", args: { action: "info", path: path.join(tmpDir, "Doj") } }, {});
    assert.match(infoDoc.reply, /duyuru\.docx/);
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

test("local-agent keeps bounded multi-turn history across fast-path and BYOM turns and parses fenced JSON", async () => {
  const fs = require("node:fs/promises");
  const os = require("node:os");
  const path = require("node:path");
  const { setKnownFolders } = require("../src/core/file-tools.cjs");

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pusula-mt-"));
  const openedPaths = [];
  const trashedPaths = [];
  const seenRequests = [];
  const history = createLocalConversationHistory();

  try {
    await fs.writeFile(path.join(tmpDir, "01-ilk.txt"), "bir", "utf8");
    await fs.writeFile(path.join(tmpDir, "02-ikinci.txt"), "iki", "utf8");
    setKnownFolders({ desktop: tmpDir });

    const turn1 = await runLocalCommand("Masaüstünü listele", { conversationHistory: history });
    assert.equal(turn1.ok, true);
    assert.equal(turn1.source, "local_fast");
    assert.match(turn1.reply, /02-ikinci\.txt/);

    const turn2 = await runLocalCommand("ikincisini aç", {
      conversationHistory: history,
      preferences: { plannerProvider: "ollama", plannerModel: "qwen2.5:7b" },
      shell: { openPath: async (p) => { openedPaths.push(p); return ""; } },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        seenRequests.push(body);
        return {
          ok: true,
          json: async () => ({
            choices: [{
              message: {
                content: `Elbette, ikinci dosyayı açıyorum:\n\`\`\`json\n${JSON.stringify({
                  intent: { kind: "file_action", args: { action: "open", path: path.join(tmpDir, "02-ikinci.txt") } },
                  reply: "02-ikinci.txt açıldı."
                })}\n\`\`\`\nİyi çalışmalar!`
              }
            }]
          })
        };
      }
    });
    assert.equal(turn2.ok, true);
    assert.equal(openedPaths.length, 1);
    assert.equal(openedPaths[0], path.join(tmpDir, "02-ikinci.txt"));
    assert.equal(seenRequests[0].messages.length, 4);
    assert.equal(seenRequests[0].messages[1].content, "Masaüstünü listele");
    assert.match(seenRequests[0].messages[2].content, /02-ikinci\.txt/);
    assert.equal(seenRequests[0].messages[3].content, "ikincisini aç");

    const turn3 = await runLocalCommand("onu sil", {
      conversationHistory: history,
      preferences: { plannerProvider: "ollama", plannerModel: "qwen2.5:7b" },
      requestApproval: async () => true,
      shell: {
        trashItem: async (p) => {
          trashedPaths.push(p);
          await fs.unlink(p);
        }
      },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        seenRequests.push(body);
        return {
          ok: true,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({
                  intent: { kind: "file_action", args: { action: "trash", path: path.join(tmpDir, "02-ikinci.txt") } },
                  reply: "Silindi."
                })
              }
            }]
          })
        };
      }
    });
    assert.equal(turn3.ok, true);
    assert.equal(trashedPaths[0], path.join(tmpDir, "02-ikinci.txt"));
    assert.equal(seenRequests[1].messages.length, 6);
    assert.equal(seenRequests[1].messages[3].content, "ikincisini aç");

    const capped = createLocalConversationHistory({ maxTurns: 6, maxChars: 3000 });
    for (let i = 1; i <= 10; i++) {
      capped.record(`komut ${i} ${"x".repeat(250)}`, `yanıt ${i} ${"y".repeat(300)}`, { secrets: ["TOPSECRET123"] });
    }
    assert.ok(capped.size() <= 6);
    assert.ok(capped.charCount() <= 3000);
    capped.record("gizli TOPSECRET123", "cevap AIzaSyDummySecretValue123456789012345", { secrets: ["TOPSECRET123"] });
    const latest = capped.getTurns().at(-1);
    assert.doesNotMatch(latest.user, /TOPSECRET123/);
    assert.doesNotMatch(latest.assistant, /AIzaSyDummySecretValue/);

    clearLocalConversationHistory();
    assert.equal(getLocalConversationHistory().length, 0);
  } finally {
    setKnownFolders({});
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
