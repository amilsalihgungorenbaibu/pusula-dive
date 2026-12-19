const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createChoiceGate,
  hasLeakedToolSyntax,
  isNearDuplicateAssistantText,
  isVoiceStopCommand,
  matchApproval,
  matchChoice,
  sanitizeAssistantTranscript
} = require("../src/core/voice-intent.cjs");
const { normalizeComputerToolCall } = require("../src/core/computer-actions.cjs");

test("sesli onay son karar kelimesine bakar", () => {
  assert.equal(matchApproval("evet onayla"), true);
  assert.equal(matchApproval("Hayır, vazgeç!"), false);
  assert.equal(matchApproval("tamam ama yapma"), false);
  assert.equal(matchApproval("bir dakika düşüneyim"), undefined);
});

test("sesli seçim numara ya da seçenek adıyla eşleşir", () => {
  const options = ["Chrome", "Edge sekmesi", "Firefox"];
  assert.equal(matchChoice("ikinci", options), 1);
  assert.equal(matchChoice("üç", options), 2);
  assert.equal(matchChoice("firefox olsun", options), 2);
  assert.equal(matchChoice("edge sekmesi", options), 1);
  assert.equal(matchChoice("belki", options), undefined);
  assert.equal(matchChoice("dört", options), undefined);
});

test("seçim kapısı geçerli indeksi çözer, süreyi ve iptali -1 yapar", async () => {
  const gate = createChoiceGate({ timeoutMs: 20 });
  const first = gate.request({ question: "Hangisi?", options: ["a", "b"] });
  assert.equal(gate.respond(gate.pendingId(), 5), false);
  assert.equal(gate.respond(gate.pendingId(), 1), true);
  assert.equal(await first, 1);
  assert.equal(await gate.request({ question: "Hangisi?", options: ["a", "b"] }), -1);
  const third = gate.request({ question: "Hangisi?", options: ["a", "b"] });
  gate.cancelAll();
  assert.equal(await third, -1);
});

test("ask_choice çağrısı doğrulanır", () => {
  const ok = normalizeComputerToolCall({ name: "ask_choice", args: { question: "Hangisi?", options: ["a", "b"] } });
  assert.deepEqual(ok, { type: "ask_choice", question: "Hangisi?", options: ["a", "b"] });
  assert.throws(() => normalizeComputerToolCall({ name: "ask_choice", args: { question: "x", options: ["a"] } }));
});

test("asistan çıktısındaki sızan araç JSON'u temizlenir ve tekrarlayan kısa onaylar yakalanır", () => {
  const leaked = "Gemini penceresini kapattım. -window{Eylem sonrası ekran:\n,output:{action:manage_window,activeWindow:{hwnd:65766,processName:explorer,title:},cursorFree:true,executed:true,result:{action:close,hwnd:1117326,ok:true,processName:Gemini,title:Gemini},screenChanged:true}}";
  assert.equal(sanitizeAssistantTranscript(leaked), "Gemini penceresini kapattım.");
  assert.equal(sanitizeAssistantTranscript("{output:{executed:true,cursorFree:true}}"), "");
  assert.equal(sanitizeAssistantTranscript("Eylem sonrası ekran:"), "");
  assert.equal(sanitizeAssistantTranscript("system_control{action:volume_set,purpose:Sesi daha da yükselt,value:80}"), "");
  assert.equal(sanitizeAssistantTranscript("Sesini açtım. system_control{action:volume_set,value:80}"), "Sesini açtım.");
  const englishLeak = 'İndirdim. The user wants to download the file". The task is complete.. I have initiated the download by clicking the "Dosyayı indir" button. I will now inform the user.';
  assert.equal(sanitizeAssistantTranscript(englishLeak), "İndirdim.");
  assert.equal(hasLeakedToolSyntax(englishLeak), true);
  assert.equal(sanitizeAssistantTranscript("Ne yazmamı istersiniz? Tell me what"), "Ne yazmamı istersiniz?");
  assert.equal(hasLeakedToolSyntax("Ne yazmamı istersiniz? Tell me what"), true);
  assert.equal(sanitizeAssistantTranscript("Google AI Studio sayfasını açtım."), "Google AI Studio sayfasını açtım.");
  assert.equal(hasLeakedToolSyntax("Google AI Studio sayfasını açtım."), false);
  assert.equal(isNearDuplicateAssistantText("Kapattım.", "Onayınızla Kapattım."), true);
  assert.equal(isNearDuplicateAssistantText("Kapattım.", "Açtım."), false);

  assert.equal(isVoiceStopCommand("Dur, dur, dur, dur."), true);
  assert.equal(isVoiceStopCommand("Alo, dursana kanka."), true);
  assert.equal(isVoiceStopCommand("Hatalı yazıyorsun ama kanka, dur."), true);
  assert.equal(isVoiceStopCommand("Müziği durdur."), false);
  assert.equal(isVoiceStopCommand("Devam et, hiç durma, devam et."), false);
  assert.equal(isVoiceStopCommand("Dur, dur, dur. Şimdi doğru yaz."), false);
  assert.equal(isVoiceStopCommand("Durum"), false);
  assert.equal(isVoiceStopCommand("Hayır, hayır, hayır. Yanlış abi. Boşluğu sil diyorum, sen metni siliyorsun."), true);
  assert.equal(isVoiceStopCommand("Yok, öyle değil, öyle değil."), true);

  const pythonLeak = "drag_mouse(purpose='Kişinin yüzünü seçmek için ekran görüntüsü aracını sürükle', target='Ekran görüntüsü alanı', x1=350,x2=550,y1=200,y2=700)";
  assert.equal(sanitizeAssistantTranscript(pythonLeak), "");
  assert.equal(hasLeakedToolSyntax(pythonLeak), true);
  assert.equal(isNearDuplicateAssistantText("Belgeyi açtım.", "açtım."), true);
  assert.equal(isNearDuplicateAssistantText("Özür dilerim, hemen geri alıyorum.", "aldım."), true);

  // Koşullu 'dur' ve not/ifade bırakma komutları yanlışlıkla durdurma tetiklememeli
  assert.equal(isVoiceStopCommand("Ben dur deyinceye kadar aşağı inmeye devam et."), false);
  assert.equal(isVoiceStopCommand("Oraya sabit bir ifade bırak."), false);
  assert.equal(isVoiceStopCommand("Bırak."), false);
  assert.equal(isVoiceStopCommand("İşlemi bırak."), true);
  assert.equal(isVoiceStopCommand("Abi dur, niye hepsini kapatıyorsun? Ben sana kapat mı dedim onları?"), true);
  assert.equal(isVoiceStopCommand("Kapatma onları."), true);
  assert.equal(isVoiceStopCommand("Yanlış abi, yanlış. Ben boyutu arttırıyorum, sen sayfayı arttırıyorsun."), true);
});
