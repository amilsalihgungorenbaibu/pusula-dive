const test = require("node:test");
const assert = require("node:assert/strict");
const { createSessionContext } = require("../src/core/session-context.cjs");
const { parseLocalIntent } = require("../src/core/local-intent.cjs");
const {
  hasSuccessClaim,
  isOutcomeUnverified,
  verificationClaimGate
} = require("../src/core/claim-gate.cjs");

function buildContext() {
  const ctx = createSessionContext();
  ctx.setSearchResults([
    { id: 1, index: 0, title: "Google", url: "https://google.com" },
    { id: 2, index: 1, title: "YouTube", url: "https://youtube.com" }
  ]);
  ctx.setAnnotations([
    { id: "a1", x: 1, y: 2, w: 3, h: 4 },
    { id: "a2", x: 5, y: 6, w: 7, h: 8 }
  ]);
  ctx.setActiveWindow({ hwnd: 1, title: "Chrome", processName: "chrome.exe" });
  ctx.setActiveTab({ id: 10, index: 0, title: "Aktif Sayfa", url: "https://example.com" });
  return ctx;
}

test("session context: parseLocalIntent resolves current tab references (bunu/onu/kapat)", () => {
  const ctx = buildContext();
  for (const phrase of ["bunu kapat", "onu kapat", "bunu kaldir", "sunu kapat"]) {
    const intent = parseLocalIntent(phrase, { sessionContext: ctx });
    assert.equal(intent?.kind, "browser_tabs", phrase);
    assert.equal(intent?.args?.action, "close", phrase);
  }
  const reload = parseLocalIntent("bunu yenile", { sessionContext: ctx });
  assert.equal(reload?.kind, "browser_tabs");
  assert.equal(reload?.args?.action, "reload");
});

test("session context: parseLocalIntent resolves ordinal result references (birincisi sonucu ac)", () => {
  const ctx = buildContext();
  const first = parseLocalIntent("birincisi sonucu ac", { sessionContext: ctx });
  assert.equal(first?.kind, "open_url");
  assert.equal(first?.args?.url, "https://google.com");
  const last = parseLocalIntent("sonucu ac", { sessionContext: ctx });
  assert.equal(last?.kind, "open_url");
  assert.equal(last?.args?.url, "https://youtube.com");
  const second = parseLocalIntent("ikincisi sonucu aç", { sessionContext: ctx });
  assert.equal(second?.kind, "open_url");
  assert.equal(second?.args?.url, "https://youtube.com");
});

test("session context: parseLocalIntent resolves ordinal tab references", () => {
  const ctx = buildContext();
  const firstClose = parseLocalIntent("birinci sekme kapat", { sessionContext: ctx });
  assert.equal(firstClose?.kind, "browser_tabs");
  assert.deepEqual(firstClose?.args, { action: "close", index: 1 });
  const secondActivate = parseLocalIntent("ikinci sekme gece", { sessionContext: ctx });
  assert.equal(secondActivate?.kind, "browser_tabs");
  assert.deepEqual(secondActivate?.args, { action: "activate", index: 2 });
  const fourthClose = parseLocalIntent("4 numarali sekmeyi kapat", { sessionContext: ctx });
  assert.equal(fourthClose?.kind, "browser_tabs");
  assert.deepEqual(fourthClose?.args, { action: "close", index: 4 });
  const lastClose = parseLocalIntent("son sekmeyi kapat", { sessionContext: ctx });
  assert.equal(lastClose?.kind, "browser_tabs");
  assert.equal(lastClose?.args?.index, -1);
});

test("session context: parseLocalIntent resolves annotation removal by number or all", () => {
  const ctx = buildContext();
  const one = parseLocalIntent("1. isaret sil", { sessionContext: ctx });
  assert.equal(one?.kind, "annotate_screen");
  assert.deepEqual(one?.args, { action: "remove", index: 1 });
  const two = parseLocalIntent("2 isaret sil", { sessionContext: ctx });
  assert.equal(two?.kind, "annotate_screen");
  assert.deepEqual(two?.args, { action: "remove", index: 2 });
  const num = parseLocalIntent("1 numarali isaret sil", { sessionContext: ctx });
  assert.equal(num?.kind, "annotate_screen");
  assert.deepEqual(num?.args, { action: "remove", index: 1 });
  const all = parseLocalIntent("isaret hepsi sil", { sessionContext: ctx });
  assert.equal(all?.kind, "clear_annotations");
  assert.deepEqual(all?.args, {});
  const missing = parseLocalIntent("3 numarali isaret sil", { sessionContext: ctx });
  assert.equal(missing, null);
});

test("session context: parseLocalIntent resolves seek and close_many intents", () => {
  const ctx = buildContext();
  const seek = parseLocalIntent("5 dakika git", { sessionContext: ctx });
  assert.equal(seek?.kind, "media_control");
  assert.deepEqual(seek?.args, { action: "seek", seconds: 300 });
  const combined = parseLocalIntent("5 dakika 30 saniye git", { sessionContext: ctx });
  assert.deepEqual(combined?.args, { action: "seek", seconds: 330 });
  const allClose = parseLocalIntent("hepsini kapat", { sessionContext: ctx });
  assert.equal(allClose?.kind, "browser_tabs");
  assert.deepEqual(allClose?.args, { action: "close_many", ids: [1, 2] });
});

test("session context: contextual intents stay inactive without session context", () => {
  assert.equal(parseLocalIntent("bunu kapat"), null);
  assert.equal(parseLocalIntent("birincisi sonucu ac"), null);
  assert.equal(parseLocalIntent("1. isaret sil"), null);
});

test("session context: contextual browser intents require a browser active window", () => {
  const ctx = createSessionContext();
  ctx.setActiveTab({ id: 10, index: 0, title: "Aktif Sayfa", url: "https://example.com" });
  assert.equal(parseLocalIntent("bunu kapat", { sessionContext: ctx }), null);
});

test("claim gate: success claims and unverified outcomes", () => {
  assert.equal(hasSuccessClaim("Yaptım."), true);
  assert.equal(hasSuccessClaim("bunu kapatıyorum"), false);
  assert.equal(hasSuccessClaim("bunu kapatttım"), false);
  assert.equal(hasSuccessClaim("bunu kapattım"), true);
  assert.equal(hasSuccessClaim("bilmiyorum"), false);
  assert.equal(hasSuccessClaim("yapmadım"), false);
  const now = Date.now();
  assert.equal(isOutcomeUnverified({ ok: false, at: now }), true);
  assert.equal(isOutcomeUnverified({ ok: false, at: now - 20_000 }), false);
  assert.equal(isOutcomeUnverified({ ok: true, at: now }), false);
  assert.equal(isOutcomeUnverified(null), false);
  const outcome = { ok: false, at: now };
  const text = verificationClaimGate("Yaptım.", outcome);
  assert.match(text, /doğrulayamadım/);
  assert.equal(verificationClaimGate("Yaptım.", { ok: true, at: now }), "Yaptım.");
  assert.equal(verificationClaimGate("Bilmiyorum.", { ok: false, at: now }), "Bilmiyorum.");
});

test("system control intents run lock/sleep immediately while hibernate requires approval", () => {
  const sleep = parseLocalIntent("uyku moduna al");
  assert.equal(sleep?.args?.action, "sleep");
  assert.equal(Boolean(sleep?.consequential), false);
  const hibernate = parseLocalIntent("hibernate");
  assert.equal(hibernate?.args?.action, "hibernate");
  assert.equal(hibernate?.consequential, true);
  const lock = parseLocalIntent("bilgisayarı kilitle");
  assert.equal(lock?.kind, "lock_screen");
  assert.equal(Boolean(lock?.consequential), false);
  const { classifyActionRisk } = require("../src/core/computer-actions.cjs");
  assert.equal(classifyActionRisk({ type: "system_control", action: "hibernate" }).requiresApproval, true);
  for (const action of [
    { type: "system_control", action: "lock_screen" },
    { type: "system_control", action: "sleep" },
    { type: "system_control", action: "volume_set", value: 50 },
    { type: "media_control", action: "play" },
    { type: "media_control", action: "set_rate", rate: 1.5 },
    { type: "browser_tabs", action: "close" },
    { type: "annotate_screen", action: "remove", index: 1 }
  ]) {
    assert.equal(classifyActionRisk(action).requiresApproval, false, JSON.stringify(action));
  }
});

test("sanitizeAssistantTranscript strips English numbered markdown reasoning leaks", () => {
  const { hasLeakedToolSyntax, sanitizeAssistantTranscript } = require("../src/core/voice-intent.cjs");
  const leaked = "Yazdım. 3. **Synthesize findings:** State whether the user is at risk. Let's refine the response.";
  assert.equal(hasLeakedToolSyntax(leaked), true);
  assert.equal(sanitizeAssistantTranscript(leaked), "Yazdım.");
});

test("voice fast path supports media_control set_rate and media play/pause", () => {
  const { isVoiceFastPathIntent } = require("../src/core/local-intent.cjs");
  for (const phrase of ["müziği oynat", "müziği duraklat", "müziği durdur"]) {
    const intent = parseLocalIntent(phrase);
    assert.ok(intent, phrase);
    assert.equal(isVoiceFastPathIntent(intent), true, phrase);
  }
});

test("stop conversation and full quit are distinct", () => {
  const stop = parseLocalIntent("kendini kapat");
  assert.equal(stop?.kind, "stop_conversation");
  assert.equal(stop?.args?.compact, true);
  const stopSelf = parseLocalIntent("kendimi kapat");
  assert.equal(stopSelf?.kind, "stop_conversation");
  const quit = parseLocalIntent("pusulayı tamamen kapat");
  assert.equal(quit?.kind, "quit_app");
  assert.equal(quit?.consequential, true);
});

test("conversation regressions: volume, media seek/rate, ordinal results, and inflected annotation removal", () => {
  const { isVoiceFastPathIntent } = require("../src/core/local-intent.cjs");
  const volTiny = parseLocalIntent("sesini çok az aç");
  assert.equal(volTiny?.kind, "system_control");
  assert.deepEqual(volTiny?.args, { action: "volume_delta", delta: 5 });
  const volBit = parseLocalIntent("sesini biraz aç");
  assert.equal(volBit?.kind, "system_control");
  assert.deepEqual(volBit?.args, { action: "volume_delta", delta: 10 });

  const seekPhrase = parseLocalIntent("Videonun 5. dakikasını aç");
  assert.equal(seekPhrase?.kind, "media_control");
  assert.deepEqual(seekPhrase?.args, { action: "seek", seconds: 300 });
  assert.equal(isVoiceFastPathIntent(seekPhrase), true);

  const halfRate = parseLocalIntent("1 buçuk kat oynat");
  assert.equal(halfRate?.kind, "media_control");
  assert.deepEqual(halfRate?.args, { action: "set_rate", rate: 1.5 });
  assert.equal(isVoiceFastPathIntent(halfRate), true);

  const correctedRate = parseLocalIntent("2 değil 3 kat");
  assert.equal(correctedRate?.kind, "media_control");
  assert.deepEqual(correctedRate?.args, { action: "set_rate", rate: 3 });

  // Without context, ordinal result phrases must NOT turn into uia_find_and_act
  assert.equal(parseLocalIntent("ilk çıkan sonuca tıkla"), null);
  assert.equal(parseLocalIntent("birinci sonuca gir"), null);

  // With context, ordinal results and inflected annotation removals resolve cleanly
  const ctx = buildContext();
  ctx.setAnnotations([
    { id: "not-1" }, { id: "not-2" }, { id: "not-3" }, { id: "not-4" }, { id: "not-5" }
  ]);
  const firstClick = parseLocalIntent("ilk çıkan sonuca tıkla", { sessionContext: ctx });
  assert.equal(firstClick?.kind, "open_url");
  assert.equal(firstClick?.args?.url, "https://google.com");

  const label4 = parseLocalIntent("4 numaralı etiketi sil", { sessionContext: ctx });
  assert.equal(label4?.kind, "annotate_screen");
  assert.deepEqual(label4?.args, { action: "remove", index: 4 });

  const label5 = parseLocalIntent("beşi de sil", { sessionContext: ctx });
  assert.equal(label5?.kind, "annotate_screen");
  assert.deepEqual(label5?.args, { action: "remove", index: 5 });
});

test("overlay controller: heart, move, update return canonical numbers and clear keepIds supports numbers", () => {
  const { createOverlayController } = require("../src/main/overlay-controller.cjs");
  const annotations = [];
  const sent = [];
  const ctrl = createOverlayController({
    BrowserWindow: undefined,
    screen: { getAllDisplays: () => [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }] },
    baseDir: __dirname,
    getOverlayWindow: () => ({ isDestroyed: () => false, webContents: { send: (ch, payload) => sent.push({ ch, payload }) } }),
    setOverlayWindow: () => {},
    getOverlayConfig: () => ({}),
    getScreenAnnotations: () => annotations,
    getContinuousScrollState: () => undefined,
    setContinuousScrollState: () => {},
    getComputerControlEnabled: () => true,
    getConnectionState: () => "connected",
    getExecutionMode: () => "auto",
    getLastComputerFrame: () => ({ screenSize: { width: 1920, height: 1080 }, originX: 0, originY: 0 }),
    getLiveSession: () => undefined,
    getNativeBridge: () => undefined,
    getTargetScreenSize: async () => ({ width: 1920, height: 1080 }),
    broadcast: () => {}
  });
  const a1 = ctrl.handleAnnotateAction({ action: "add", kind: "heart", x: 500, y: 500, text: "♥", color: "red" });
  const a2 = ctrl.handleAnnotateAction({ action: "add", kind: "note", x: 200, y: 200, text: "Not" });
  assert.equal(a1.added, true);
  assert.equal(a2.number, 2);

  const moved = ctrl.handleAnnotateAction({ action: "move", index: 1, dx: -100, dy: -80 });
  assert.equal(moved.moved, true);
  assert.equal(moved.x, 400);
  assert.equal(moved.y, 420);
  assert.equal(moved.numbers.length, 2);

  const updated = ctrl.handleAnnotateAction({ action: "update", index: 1, text: "Kalp" });
  assert.equal(updated.updated, true);
  assert.equal(updated.numbers[0].target, "Kalp");

  const kept = ctrl.handleAnnotateAction({ action: "clear", keepIds: ["1"] });
  assert.equal(kept.clearedCount, 1);
  assert.equal(kept.remaining, 1);
  assert.equal(kept.numbers[0].id, a1.id);
});

test("local-agent executeParsedIntent handles annotate_screen remove and quit_app cleanly", async () => {
  const { executeParsedIntent } = require("../src/core/local-agent.cjs");
  const ctx = buildContext();
  let removedIdx = 0;
  const res = await executeParsedIntent(
    { kind: "annotate_screen", args: { action: "remove", index: 2 }, label: "2. işareti sil" },
    {
      sessionContext: ctx,
      annotateScreen: (a) => {
        removedIdx = a.index;
        return { removed: true, removedCount: 1, numbers: [{ number: 1, id: "a1", kind: "heart" }] };
      }
    }
  );
  assert.equal(res.ok, true);
  assert.equal(removedIdx, 2);
  assert.equal(ctx.getState().annotations.length, 1);

  let quitCalled = false;
  const quitRes = await executeParsedIntent(
    { kind: "quit_app", consequential: true, label: "Pusula Dive'dan tamamen çık" },
    { requestApproval: async () => true, quitApp: () => { quitCalled = true; } }
  );
  assert.equal(quitRes.ok, true);
  await new Promise((r) => setTimeout(r, 160));
  assert.equal(quitCalled, true);
});

test("byom-cua blocks false success claim when last step failed or was unverified", async () => {
  const { runByomCuaTurn } = require("../src/core/byom-cua.cjs");
  let callCount = 0;
  const fakeFetch = async () => {
    callCount++;
    const content = callCount === 1
      ? JSON.stringify({ done: false, call: { name: "media_control", args: { action: "set_rate", rate: 3, purpose: "hızı 3x yap" } } })
      : JSON.stringify({ done: true, reply: "Hızı 3x olarak ayarladım." });
    const payload = { choices: [{ message: { content } }] };
    return {
      ok: true,
      status: 200,
      json: async () => payload,
      text: async () => JSON.stringify(payload)
    };
  };
  const out = await runByomCuaTurn({
    utterance: "hızı 3x yap",
    captureFrame: async () => ({ jpegBase64: "AAAA", activeWindow: { title: "YouTube", processName: "chrome.exe" } }),
    executeAction: async () => ({ ok: true, verified: false, result: { ok: true, verified: false, appliedRate: 2, note: "En fazla 2x" } }),
    preferences: { plannerProvider: "gemini" },
    geminiApiKey: "AIzaFakeKey12345678901234567890",
    fetchImpl: fakeFetch
  });
  assert.equal(out.ok, false);
  assert.equal(out.verified, false);
  assert.match(out.reply, /doğrulayamadım/);
});

test("browser bridge persists and rotates token file", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { createBrowserBridge } = require("../src/core/browser-bridge.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pusula-bb-"));
  const tokenFile = path.join(dir, "token");
  try {
    const b1 = createBrowserBridge({ tokenFile });
    const t1 = b1.getToken();
    const b2 = createBrowserBridge({ tokenFile });
    assert.equal(b2.getToken(), t1);
    const t2 = b2.rotateToken();
    assert.notEqual(t2, t1);
    const b3 = createBrowserBridge({ tokenFile });
    assert.equal(b3.getToken(), t2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("regressions: local STT fallback, triangle annotation, WIN/CTRL+P keys, numeric clearFirst, and corrective voice commands", async () => {
  const { detectLocalSttBackends, hasReadyLocalSttBackend, transcribeAudioBuffer } = require("../src/core/local-stt.cjs");
  const { normalizeAllowedKey, normalizeComputerToolCall } = require("../src/core/computer-actions.cjs");
  const { isVoiceStopCommand, sanitizeAssistantTranscript } = require("../src/core/voice-intent.cjs");

  const noneReady = detectLocalSttBackends({
    existsSync: () => false,
    spawnSyncImpl: () => ({ status: 1, stdout: "" }),
    readdirSync: () => [],
    probeWindowsSpeech: () => ({ available: false, cultures: [] })
  });
  assert.equal(hasReadyLocalSttBackend(noneReady), false);

  const fallbackRes = await transcribeAudioBuffer({
    wavBuffer: Buffer.alloc(128, 1),
    engine: "whisper-cli",
    endpoint: "http://127.0.0.1:8000/v1/audio/transcriptions",
    existsSync: () => false,
    spawnSyncImpl: () => ({ status: 1, stdout: "" }),
    readdirSync: () => [],
    probeWindowsSpeech: () => ({ available: false, cultures: [] }),
    fetchImpl: async () => ({ ok: true, json: async () => ({ text: "üçgen çiz" }) })
  });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.engine, "http");
  assert.equal(fallbackRes.fallbackFrom, "whisper-cli");

  const tri = normalizeComputerToolCall({
    name: "annotate_screen",
    args: { action: "add", kind: "triangle", x: 500, y: 500, purpose: "üçgen çiz" }
  });
  assert.equal(tri.kind, "triangle");

  assert.equal(normalizeAllowedKey("WIN"), "WIN");
  assert.equal(normalizeAllowedKey("LWIN"), "WIN");
  assert.equal(normalizeAllowedKey("Windows"), "WIN");
  assert.equal(normalizeAllowedKey("CTRL+P"), "CTRL+P");
  assert.equal(normalizeAllowedKey("WIN+L"), "");
  assert.equal(normalizeAllowedKey("WIN+R"), "");

  const numericSet = normalizeComputerToolCall({
    name: "uia_find_and_act",
    args: { query: "Yakınlaştırma", action: "set_value", text: "50", purpose: "yakınlaştırmayı 50 yap" }
  });
  assert.equal(numericSet.clearFirst, true);
  const explicitAppend = normalizeComputerToolCall({
    name: "uia_find_and_act",
    args: { query: "Not", action: "set_value", text: "50", clearFirst: false, purpose: "ekle" }
  });
  assert.equal(explicitAppend.clearFirst, false);

  assert.equal(isVoiceStopCommand("Yanlış yere tıklıyorsun, read copy yazan yerin üstündeki simgeye tıkla."), false);
  assert.equal(isVoiceStopCommand("Hayır, bu değil. Geri git."), false);
  assert.equal(sanitizeAssistantTranscript("Açtım. -"), "Açtım.");

  const winIntent = parseLocalIntent("Windows tuşuna bas");
  assert.equal(winIntent?.kind, "press_key");
  assert.equal(winIntent?.args?.key, "WIN");
  const printIntent = parseLocalIntent("Ctrl+P yap ve beni bekle");
  assert.equal(printIntent?.kind, "press_key");
  assert.equal(printIntent?.args?.key, "CTRL+P");
  const ctx = buildContext();
  const rmTri = parseLocalIntent("1. üçgeni sil", { sessionContext: ctx });
  assert.equal(rmTri?.kind, "annotate_screen");
  assert.deepEqual(rmTri?.args, { action: "remove", index: 1 });
});

test("navigation phrases, ordinal video references, and rich YouTube context resolve cleanly", () => {
  const { isVoiceFastPathIntent } = require("../src/core/local-intent.cjs");
  const { formatLiveContextSnapshot } = require("../src/core/live-context.cjs");
  for (const phrase of ["geri gel", "bir tane geri gel", "bir tane geri git sadece", "geri dön"]) {
    const intent = parseLocalIntent(phrase);
    assert.equal(intent?.kind, "browser_tabs", phrase);
    assert.deepEqual(intent?.args, { action: "back" }, phrase);
    assert.equal(isVoiceFastPathIntent(intent), true, phrase);
  }
  for (const phrase of ["ileri al", "bir tane ileri git", "ileri gel"]) {
    const intent = parseLocalIntent(phrase);
    assert.equal(intent?.kind, "browser_tabs", phrase);
    assert.deepEqual(intent?.args, { action: "forward" }, phrase);
    assert.equal(isVoiceFastPathIntent(intent), true, phrase);
  }
  assert.deepEqual(parseLocalIntent("geri al")?.args, { key: "CTRL+Z" });

  const ctx = createSessionContext();
  ctx.setLastQuery("Sordum Sarı Çiçeğe");
  ctx.setSearchResults([
    { index: 1, title: "Sordum Sarı Çiçeğe - İlahi", url: "https://www.youtube.com/watch?v=1", channel: "Kanal A", duration: "4:12" },
    { index: 2, title: "Sordum Sarı Çiçeğe", url: "https://www.youtube.com/watch?v=2", channel: "Çikolog", duration: "3:06" }
  ]);
  const secondVideo = parseLocalIntent("ikinci videoyu aç", { sessionContext: ctx });
  assert.equal(secondVideo?.kind, "open_url");
  assert.equal(secondVideo?.args?.url, "https://www.youtube.com/watch?v=2");

  const snap = formatLiveContextSnapshot({ sessionContext: ctx.getState() });
  assert.match(snap, /Çikolog/);
  assert.match(snap, /3:06/);
});

test("modal close guard, subtle scroll phrasing, and click snap alias expansion", () => {
  const { isModalCloseTargetText, getClickSnapCandidates } = require("../src/main/tool-executor.cjs");
  assert.equal(isModalCloseTargetText("açılır pencereyi", "kapat şimdi bu açılır pencereyi"), true);
  assert.equal(isModalCloseTargetText("Twitter", "açılır pencereyi kapat"), true);
  assert.equal(isModalCloseTargetText("Takipçi istekleri", "açılır pencereyi kapat"), true);
  assert.equal(isModalCloseTargetText("fotoğrafı", "resmi kapat"), true);
  assert.equal(isModalCloseTargetText("Chrome", "tarayıcıyı tamamen kapat"), false);
  assert.equal(isModalCloseTargetText("WhatsApp", "WhatsApp'ı kapat"), false);

  const dots = getClickSnapCandidates("sağdaki üç nokta", "gönderi menüsünü aç");
  assert.equal(dots?.interactiveOnly, true);
  assert.ok(dots?.queries.includes("Daha fazla"));
  assert.equal(getClickSnapCandidates("PDF merkezi yuvarlak simgesi", "klasörü aç"), null);

  assert.deepEqual(parseLocalIntent("Biraz aşağı doğru in.")?.args, { direction: "down", mode: "small", steps: 2 });
  assert.deepEqual(parseLocalIntent("Biraz çık şimdi yukarı")?.args, { direction: "up", mode: "small", steps: 2 });
  assert.deepEqual(parseLocalIntent("çok az aşağı in")?.args, { direction: "down", mode: "small", steps: 1 });
});

test("session 99 regressions: claim gate denial, zoom reset, maximize phrasing, arrow snap", () => {
  const { getClickSnapCandidates } = require("../src/main/tool-executor.cjs");
  assert.equal(hasSuccessClaim("Sayfayı ilerletemedim, sağ oka tıkladım ama değişmedi."), false);
  assert.equal(hasSuccessClaim("Tıkladım ancak açılmadı."), false);
  assert.equal(hasSuccessClaim("Açtım."), true);

  for (const phrase of ["eski boyutuna getir", "küçült, eski boyutuna getir", "%100'e getir", "normal boyuta dön"]) {
    assert.deepEqual(parseLocalIntent(phrase)?.args, { key: "CTRL+0" }, phrase);
  }
  assert.deepEqual(parseLocalIntent("Aşağıda açık olan Microsoft Edge'i genişlet.")?.args, {
    action: "maximize",
    target: "Microsoft Edge"
  });
  const rightArrow = getClickSnapCandidates("sağ ok", "sonraki sayfaya geç");
  assert.equal(rightArrow?.interactiveOnly, true);
  assert.ok(rightArrow?.queries.includes("Sonraki"));
});

test("release regressions: Turkish API tab matching, safe close without fallback, long text paste limit, justify ribbon safety", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const vm = require("node:vm");
  const { normalizeComputerToolCall } = require("../src/core/computer-actions.cjs");
  const { selectExecutionStrategy } = require("../src/core/action-router.cjs");

  // 1) Extension background.js: Turkish I/i folding + cross-window lookup + no active-tab fallback on close query
  const bgSource = fs.readFileSync(path.join(__dirname, "../extensions/pusula-browser/background.js"), "utf8");
  const removed = [];
  const allTabs = [
    { id: 1, index: 0, windowId: 10, title: "Ana Sayfa / X", url: "https://x.com/home", active: true },
    { id: 2, index: 0, windowId: 20, title: "API keys | Google AI Studio", url: "https://aistudio.google.com/apikey", active: false }
  ];
  const chromeMock = {
    storage: { local: { get: async () => ({}) } },
    runtime: { getManifest: () => ({ version: "0.2.0" }), onInstalled: { addListener() {} }, onStartup: { addListener() {} }, onMessage: { addListener() {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    action: { onClicked: { addListener() {} } },
    windows: { getLastFocused: async () => ({ id: 10 }), update: async () => ({}) },
    tabs: {
      query: async (q) => q?.windowId === 10 ? [allTabs[0]] : allTabs.filter((t) => !removed.includes(t.id)),
      update: async () => ({}),
      remove: async (ids) => {
        for (const id of (Array.isArray(ids) ? ids : [ids])) removed.push(id);
      }
    }
  };
  const ctx = vm.createContext({ chrome: chromeMock, fetch: async () => ({ ok: false, text: async () => "{}" }), Date, Math, Set, Array, Number, String, Boolean, JSON, Promise, Object, Error, RegExp, setTimeout, clearTimeout });
  vm.runInContext(bgSource, ctx);

  const closedTarget = await vm.runInContext(`handleTabs({ action: "close", query: "API keys" })`, ctx);
  assert.equal(closedTarget.closedId, 2);
  assert.deepEqual(removed, [2]);

  await assert.rejects(
    vm.runInContext(`handleTabs({ action: "close", query: "olmayan-sekme" })`, ctx),
    /eşleşen sekme bulunamadı.*Açık sekmeler:.*Ana Sayfa \/ X/i
  );
  assert.deepEqual(removed, [2]);

  // 2) file_action trash_all validates cleanly and requires approval
  const trashAll = normalizeComputerToolCall({ name: "file_action", args: { action: "trash_all", path: "Resimler/Ekran Görüntüleri", purpose: "tüm ekran görüntülerini çöpe taşı" } });
  assert.equal(trashAll.action, "trash_all");
  const { classifyActionRisk } = require("../src/core/computer-actions.cjs");
  assert.equal(classifyActionRisk(trashAll).requiresApproval, true);

  // 3) Long poem text (>400 chars) passes type_text validation
  const longPoem = "Yağız atlar kişnedi, meşin kırbaç şakladı.\n".repeat(25);
  assert.ok(longPoem.length > 900);
  const typed = normalizeComputerToolCall({ name: "type_text", args: { text: longPoem, target: "belge", purpose: "şiiri yaz" } });
  assert.equal(typed.type, "type_text");
  assert.equal(typed.text.length, longPoem.length);

  // 3) Word justify phrasing + explicit ribbon click must not be hijacked into toggle shortcut CTRL+J
  const wordWin = { hwnd: 5, processName: "WINWORD", title: "SUNUM.docx - Word" };
  assert.deepEqual(parseLocalIntent("justify yap", { activeWindow: wordWin })?.args, { key: "CTRL+J" });
  const ribbonStrategy = selectExecutionStrategy({
    action: { type: "click", x: 300, y: 120, button: "left", target: "İki yana yasla", purpose: "Paragraf menüsünden yaslama düğmesini kontrol et" },
    activeWindow: wordWin,
    hasUiaFindAct: true
  });
  assert.notEqual(ribbonStrategy.strategy, "background_shortcut");
});
