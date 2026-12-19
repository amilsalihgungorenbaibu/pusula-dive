const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const DEFAULT_WHISPER_CANDIDATES = Object.freeze(["whisper-cli.exe", "whisper.exe", "whisper-cli", "whisper"]);
let cachedWinSpeechProbe = null;

function defaultWhisperDirs() {
  const dirs = [];
  const cwd = process.cwd();
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || "";
  dirs.push(path.join(cwd, "native", "bin"));
  dirs.push(path.join(cwd, "whisper"));
  if (home) {
    dirs.push(path.join(home, ".pusula", "whisper"));
    dirs.push(path.join(home, "whisper"));
  }
  if (localAppData) {
    dirs.push(path.join(localAppData, "whisper"));
    dirs.push(path.join(localAppData, "Programs", "whisper"));
  }
  return dirs;
}

function defaultModelDirs(binaryPath = "") {
  const dirs = [];
  if (binaryPath) {
    const binDir = path.dirname(binaryPath);
    dirs.push(binDir, path.join(binDir, "models"));
  }
  const cwd = process.cwd();
  const home = os.homedir();
  dirs.push(path.join(cwd, "models"), path.join(cwd, "native", "models"), path.join(cwd, "native", "bin"));
  if (home) {
    dirs.push(path.join(home, ".pusula", "models"), path.join(home, ".pusula", "whisper"));
  }
  return [...new Set(dirs)];
}

function findExecutableInPath(names, existsSync = fs.existsSync, spawnSyncImpl = spawnSync) {
  for (const name of names) {
    if (path.isAbsolute(name) && existsSync(name)) return name;
  }
  for (const dir of defaultWhisperDirs()) {
    for (const name of names) {
      if (path.isAbsolute(name)) continue;
      const candidate = path.join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  for (const name of names) {
    if (path.isAbsolute(name)) continue;
    if (process.platform === "win32") {
      const res = spawnSyncImpl("where.exe", [name], { encoding: "utf8", windowsHide: true, timeout: 1500 });
      if (res.status === 0 && res.stdout) {
        const first = res.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
        if (first && existsSync(first)) return first;
      }
    }
  }
  return "";
}

function findWhisperModel(modelOverride = "", binaryPath = "", existsSync = fs.existsSync, readdirSync = fs.readdirSync) {
  if (modelOverride && existsSync(modelOverride)) return modelOverride;
  for (const dir of defaultModelDirs(binaryPath)) {
    try {
      const entries = readdirSync(dir);
      const match = entries.find((f) => /^ggml-.*\.bin$/i.test(f));
      if (match) {
        const full = path.join(dir, match);
        if (existsSync(full)) return full;
      }
    } catch {}
  }
  return "";
}

function probeWindowsSpeechRecognizer(spawnSyncImpl = spawnSync) {
  if (process.platform !== "win32") return { available: false, cultures: [] };
  const useCache = spawnSyncImpl === spawnSync;
  if (useCache && cachedWinSpeechProbe) return cachedWinSpeechProbe;
  try {
    const res = spawnSyncImpl(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Add-Type -AssemblyName System.Speech; [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | ForEach-Object { $_.Culture.Name }"
      ],
      { encoding: "utf8", windowsHide: true, timeout: 4000 }
    );
    const cultures = res.status === 0 && res.stdout
      ? res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      : [];
    const probe = { available: cultures.length > 0, cultures };
    if (useCache) cachedWinSpeechProbe = probe;
    return probe;
  } catch {
    const probe = { available: false, cultures: [] };
    if (useCache) cachedWinSpeechProbe = probe;
    return probe;
  }
}

function detectLocalSttBackends({
  binaryOverride = "",
  modelOverride = "",
  endpointOverride = "",
  existsSync = fs.existsSync,
  spawnSyncImpl = spawnSync,
  readdirSync = fs.readdirSync,
  probeWindowsSpeech
} = {}) {
  const backends = [];
  const whisperBin = binaryOverride && existsSync(binaryOverride)
    ? binaryOverride
    : findExecutableInPath(DEFAULT_WHISPER_CANDIDATES, existsSync, spawnSyncImpl);
  const whisperModel = findWhisperModel(modelOverride, whisperBin, existsSync, readdirSync);
  if (whisperBin) {
    backends.push({
      engine: "whisper-cli",
      available: true,
      ready: Boolean(whisperModel),
      binary: whisperBin,
      ...(whisperModel ? { model: whisperModel } : {}),
      modelReady: Boolean(whisperModel),
      detail: whisperModel ? path.basename(whisperModel) : "Model dosyası seçilmeli (.bin)"
    });
  }
  if (endpointOverride && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(endpointOverride)) {
    backends.push({
      engine: "http",
      available: true,
      ready: true,
      endpoint: endpointOverride,
      detail: "Yerel OpenAI-uyumlu STT sunucusu"
    });
  }
  if (process.platform === "win32") {
    const winSpeech = typeof probeWindowsSpeech === "function"
      ? probeWindowsSpeech()
      : probeWindowsSpeechRecognizer(spawnSyncImpl);
    backends.push({
      engine: "windows-speech",
      available: Boolean(winSpeech?.available),
      ready: Boolean(winSpeech?.available),
      detail: winSpeech?.available
        ? `Windows System.Speech (${(winSpeech.cultures || []).slice(0, 2).join(", ") || "hazır"})`
        : "Windows konuşma paketi kurulu değil"
    });
  }
  return backends;
}

function hasReadyLocalSttBackend(backends) {
  return Array.isArray(backends) && backends.some((b) => b && b.available === true && b.ready !== false && b.modelReady !== false);
}

async function transcribeWithWhisperCli({ wavPath, binaryPath, modelPath, language = "tr", timeoutMs = 20_000, spawnImpl = spawn }) {
  if (!binaryPath || !modelPath) {
    throw new Error("Whisper CLI için ikili dosya ve GGML model yolu gerekli.");
  }
  const args = ["-m", modelPath, "-f", wavPath, "-l", language, "-nt", "-np"];
  return new Promise((resolve, reject) => {
    const child = spawnImpl(binaryPath, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error("Yerel Whisper STT zaman aşımına uğradı."));
    }, timeoutMs);
    child.stdout?.on("data", (d) => { stdout += String(d); });
    child.stderr?.on("data", (d) => { stderr += String(d); });
    child.once("error", (err) => { clearTimeout(timer); reject(err); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`Whisper CLI hatası (kod ${code}): ${stderr.trim().slice(0, 160)}`));
        return;
      }
      const clean = stdout.replace(/\[[^\]]*-->[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
      resolve(clean);
    });
  });
}

async function transcribeWithLocalHttp({ wavBuffer, endpoint, language = "tr", timeoutMs = 15_000, fetchImpl = fetch }) {
  const parsed = new URL(endpoint);
  const isLocal = ["127.0.0.1", "localhost"].includes(parsed.hostname);
  if (!isLocal && parsed.protocol !== "https:") {
    throw new Error("Uzak STT uç noktası HTTPS olmalı.");
  }
  const form = new FormData();
  form.append("file", new Blob([wavBuffer], { type: "audio/wav" }), "utterance.wav");
  form.append("model", "whisper-1");
  form.append("language", language);
  const res = await fetchImpl(parsed.href, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`Yerel STT HTTP hatası (${res.status}).`);
  const json = await res.json();
  return String(json?.text || "").trim();
}

async function transcribeWithWindowsSpeech({ wavPath, timeoutMs = 15_000, spawnImpl = spawn }) {
  if (process.platform !== "win32") throw new Error("Windows Speech yalnızca Windows'ta çalışır.");
  const psScript = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Speech",
    "$recs = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()",
    "if (-not $recs -or $recs.Count -eq 0) { throw 'NO_RECOGNIZER' }",
    "$picked = ($recs | Where-Object { $_.Culture.Name -like 'tr*' } | Select-Object -First 1)",
    "if (-not $picked) { $picked = $recs[0] }",
    "$r = New-Object System.Speech.Recognition.SpeechRecognitionEngine($picked)",
    "$r.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))",
    `$r.SetInputToWaveFile('${wavPath.replace(/'/g, "''")}')`,
    "$parts = @()",
    "while ($true) { $res = $r.Recognize(); if ($null -eq $res) { break }; if ($res.Text) { $parts += $res.Text } }",
    "$r.Dispose()",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "Write-Output ($parts -join ' ')"
  ].join("; ");

  return new Promise((resolve, reject) => {
    const child = spawnImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", psScript], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error("Windows konuşma tanıma zaman aşımına uğradı."));
    }, timeoutMs);
    child.stdout?.on("data", (d) => { stdout += String(d); });
    child.stderr?.on("data", (d) => { stderr += String(d); });
    child.once("error", (err) => { clearTimeout(timer); reject(err); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        if (/NO_RECOGNIZER/i.test(stderr)) {
          reject(new Error("Windows konuşma tanıma paketi kurulu değil. Ayarlar > Yerel STT'den Whisper CLI + GGML model (.bin) ya da yerel HTTP STT ekle, şimdilik alttaki kutudan yazarak kullanabilirsin."));
          return;
        }
        reject(new Error(`Windows Speech kullanılamıyor: ${stderr.trim().slice(0, 140)}`));
        return;
      }
      resolve(stdout.replace(/\s+/g, " ").trim());
    });
  });
}

async function transcribeAudioBuffer({
  wavBuffer,
  engine = "auto",
  binaryPath = "",
  modelPath = "",
  endpoint = "",
  language = "tr",
  timeoutMs = 20_000,
  fetchImpl = fetch,
  spawnImpl = spawn,
  existsSync = fs.existsSync,
  spawnSyncImpl = spawnSync,
  readdirSync = fs.readdirSync,
  probeWindowsSpeech
} = {}) {
  if (!wavBuffer || wavBuffer.byteLength < 64) {
    return { ok: false, text: "", engine: "none", elapsedMs: 0 };
  }
  const t0 = Date.now();
  const resolvedBinary = (binaryPath && existsSync(binaryPath))
    ? binaryPath
    : findExecutableInPath(DEFAULT_WHISPER_CANDIDATES, existsSync, spawnSyncImpl);
  const resolvedModel = findWhisperModel(modelPath, resolvedBinary, existsSync, readdirSync);
  const whisperReady = Boolean(resolvedBinary && resolvedModel);
  const httpReady = Boolean(endpoint && /^https?:\/\//i.test(endpoint.trim()));
  const checkWinSpeech = () => {
    if (process.platform !== "win32") return false;
    const probe = typeof probeWindowsSpeech === "function"
      ? probeWindowsSpeech()
      : probeWindowsSpeechRecognizer(spawnSyncImpl);
    return Boolean(probe?.available);
  };

  let chosen = engine;
  let fallbackFrom = "";
  if (engine === "auto") {
    if (whisperReady) chosen = "whisper-cli";
    else if (httpReady) chosen = "http";
    else if (checkWinSpeech()) chosen = "windows-speech";
    else {
      throw new Error("Yerel ses tanıma motoru kurulu değil (Whisper CLI + GGML model, yerel HTTP STT veya Windows konuşma paketi bulunamadı). Ayarlar > Yerel STT'den yol ekle ya da şimdilik alttaki metin kutusundan yazarak devam et.");
    }
  } else if (engine === "whisper-cli" && !whisperReady) {
    if (httpReady) {
      chosen = "http";
      fallbackFrom = "whisper-cli";
    } else if (checkWinSpeech()) {
      chosen = "windows-speech";
      fallbackFrom = "whisper-cli";
    } else {
      throw new Error("Whisper CLI hazır değil: whisper-cli.exe ve GGML model (.bin) yolu Ayarlar > Yerel STT'den seçilmeli (şimdilik alttaki metin kutusundan yerel modelle yazışabilirsin).");
    }
  } else if (engine === "http" && !httpReady) {
    if (whisperReady) {
      chosen = "whisper-cli";
      fallbackFrom = "http";
    } else if (checkWinSpeech()) {
      chosen = "windows-speech";
      fallbackFrom = "http";
    } else {
      throw new Error("Yerel HTTP STT uç noktası ayarlı değil. Ayarlar > Yerel STT'den sunucu adresini gir ya da şimdilik alttaki metin kutusundan yaz.");
    }
  } else if (engine === "windows-speech" && !checkWinSpeech()) {
    if (whisperReady) {
      chosen = "whisper-cli";
      fallbackFrom = "windows-speech";
    } else if (httpReady) {
      chosen = "http";
      fallbackFrom = "windows-speech";
    } else {
      throw new Error("Windows konuşma tanıma paketi kurulu değil. Ayarlar > Yerel STT'den Whisper CLI + GGML model (.bin) ya da yerel HTTP STT ekle, şimdilik alttaki kutudan yazabilirsin.");
    }
  }

  if (chosen === "http") {
    const text = await transcribeWithLocalHttp({ wavBuffer, endpoint: endpoint.trim(), language, timeoutMs, fetchImpl });
    return { ok: Boolean(text), text, engine: "http", ...(fallbackFrom ? { fallbackFrom } : {}), elapsedMs: Date.now() - t0 };
  }

  const tmpPath = path.join(os.tmpdir(), `pusula-stt-${randomUUID()}.wav`);
  await fsp.writeFile(tmpPath, wavBuffer, { mode: 0o600 });
  try {
    const text = chosen === "whisper-cli"
      ? await transcribeWithWhisperCli({ wavPath: tmpPath, binaryPath: resolvedBinary, modelPath: resolvedModel, language, timeoutMs, spawnImpl })
      : await transcribeWithWindowsSpeech({ wavPath: tmpPath, timeoutMs, spawnImpl });
    return { ok: Boolean(text), text, engine: chosen, ...(fallbackFrom ? { fallbackFrom } : {}), elapsedMs: Date.now() - t0 };
  } finally {
    await fsp.unlink(tmpPath).catch(() => {});
  }
}

module.exports = {
  detectLocalSttBackends,
  hasReadyLocalSttBackend,
  transcribeAudioBuffer
};
