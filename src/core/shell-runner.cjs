const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MAX_COMMAND_LENGTH = 4000;
const MAX_OUTPUT_CHARS = 8000;
const DEFAULT_TIMEOUT_MS = 15_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 60_000;

const HIGH_RISK_RULES = Object.freeze([
  {
    pattern: /(?:^|[;&|]\s*)(?:rm|remove-item|ri|del|erase|rd|rmdir)\b[^\n]*(?:-recurse|-r\b|-force|-f\b|\/s\b|\/q\b|\*)/i,
    reason: "Toplu veya zorla dosya/klasör silme komutu onay gerektirir."
  },
  {
    pattern: /(?:^|[;&|]\s*|\bcmd(?:\.exe)?\s+\/[ck]\s+["']?)(?:rm|remove-item|ri|del|erase|rd|rmdir)(?:\.exe)?\b|\[(?:system\.)?io\.(?:file|directory)\]::delete\s*\(/i,
    reason: "Dosya veya klasör silme komutu onay gerektirir."
  },
  {
    pattern: /\b(?:clear-recyclebin|shemptyrecyclebin|emptyrecyclebin)\b/i,
    reason: "Geri dönüşüm kutusunu kalıcı olarak boşaltma onay gerektirir."
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:(?:invoke-webrequest|iwr|invoke-restmethod|irm|wget(?:\.exe)?)\b[^\n]*(?:-outfile\b|-o\b|-output-document\b|>)|(?:curl(?:\.exe)?)\b[^\n]*(?:\s-(?:o|O)\b|--output\b|-outfile\b|>)|(?:start-bitstransfer|bitsadmin(?:\.exe)?\s+\/transfer)\b)|\bdownloadfile\s*\(/i,
    reason: "Uzaktan diske dosya indirme komutu onay gerektirir."
  },
  {
    pattern: /(?:\\currentversion\\(?:run|runonce|runservices|policies\\explorer\\run)\b|\\start menu\\programs\\startup\b|\bshell:startup\b)/i,
    reason: "Windows başlangıç (Startup/Run) kaydı veya klasörü müdahalesi onay gerektirir."
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:format(?:\.com)?|diskpart|clear-disk|initialize-disk|cipher\s+\/w|bcdedit|sfc\b|dism\b)\b/i,
    reason: "Disk veya sistem önyükleme komutu onay gerektirir."
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:shutdown|restart-computer|stop-computer|logoff)\b/i,
    reason: "Bilgisayarı kapatma veya yeniden başlatma komutu onay gerektirir."
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:reg\s+(?:delete|add|import)|remove-itemproperty|set-itemproperty|new-itemproperty)\b[^\n]*(?:hklm|hkcu|hkcr|registry::)/i,
    reason: "Kayıt defteri değişikliği onay gerektirir."
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:reg\s+(?:delete|add|import))\b/i,
    reason: "Kayıt defteri değişikliği onay gerektirir."
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:runas\b|start-process\b[^\n]*-verb\s+runas)/i,
    reason: "Yönetici yetkisi yükseltme onay gerektirir."
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:set-executionpolicy|schtasks\s+\/(?:create|delete|change)|sc(?:\.exe)?\s+(?:delete|config|stop)|net\s+(?:user|localgroup)|new-localuser|remove-localuser|netsh\s+advfirewall|disable-netadapter)\b/i,
    reason: "Sistem güvenliği, görev zamanlayıcı, servis veya ağ değişikliği onay gerektirir."
  },
  {
    pattern: /(?:\|\s*(?:iex|invoke-expression|powershell|pwsh|cmd|sh|bash)\b|(?:\b(?:iex|invoke-expression)\b)|\b-enc(?:odedcommand)?\b|downloadstring\s*\()/i,
    reason: "Dinamik veya uzaktan betik çalıştırma onay gerektirir."
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:taskkill\b[^\n]*\/f\b|stop-process\b[^\n]*-force)/i,
    reason: "Süreci zorla sonlandırma onay gerektirir."
  },
  {
    pattern: /(?:gemini-api-key\.bin|planner-api-key\.bin|browser-bridge-token|\.ssh[/\\]id_|cmdkey\b|vaultcmd\b|mimikatz|lsass)/i,
    reason: "Kimlik bilgisi veya anahtar dosyasına erişim engellendi/onay gerektirir."
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:git\s+(?:reset\s+--hard|clean\s+-[a-z]*f|push\b[^\n]*(?:--force|-f\b)))/i,
    reason: "Geri alınamaz Git komutu onay gerektirir."
  }
]);

const SAFE_READ_ONLY_PATTERN =
  /^\s*(?:dir|ls|gci|get-childitem|get-content|gc|type|cat|pwd|get-location|gl|whoami|hostname|ver|systeminfo|ipconfig|get-process|gps|get-service|gsv|get-date|get-netipaddress|get-item|gi|test-path|where(?:\.exe)?|get-command|gcm|select-string|sls|findstr|get-startapps|get-ciminstance|get-volume|get-disk|get-computerinfo|node\s+-v|npm\s+-v|python\s+--version|zig\s+version|git\s+(?:status|log|diff|branch|show|rev-parse|remote\s+-v))\b/i;

const WRITE_REDIRECT_OR_CHAIN_PATTERN = /(?:>>?|\b(?:tee|out-file|set-content|add-content|move-item|copy-item|new-item|remove-item|del|rm|ren|rename-item|mkdir|md)\b)/i;

function classifyShellCommand(command, shell = "powershell") {
  if (typeof command !== "string" || !command.trim()) {
    throw new Error("Çalıştırılacak komut boş olamaz.");
  }
  const trimmed = command.trim();
  if (trimmed.length > MAX_COMMAND_LENGTH || /\u0000/.test(trimmed)) {
    throw new Error("Komut izin verilen uzunluğu aşıyor veya geçersiz karakter içeriyor.");
  }
  if (!["powershell", "cmd"].includes(shell)) {
    throw new Error("Yalnızca powershell veya cmd kabuğu desteklenir.");
  }

  for (const rule of HIGH_RISK_RULES) {
    if (rule.pattern.test(trimmed)) {
      return { risk: "high", requiresConfirmation: true, reason: rule.reason };
    }
  }

  const hasChaining = /[;&]|(?:\|\s*(?!(?:select-object|select|where-object|where|sort-object|sort|format-table|ft|format-list|fl|measure-object|measure|select-string|sls|findstr|more|head|tail|convertto-json)\b))/i.test(trimmed);
  if (SAFE_READ_ONLY_PATTERN.test(trimmed) && !WRITE_REDIRECT_OR_CHAIN_PATTERN.test(trimmed) && !hasChaining) {
    return { risk: "safe", requiresConfirmation: false, reason: "Salt okunur bilgi komutu." };
  }

  return { risk: "moderate", requiresConfirmation: false, reason: "Standart yerel komut." };
}

function redactOutput(text, secrets = []) {
  let clean = String(text || "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 8) {
      clean = clean.split(secret).join("[gizli]");
    }
  }
  return clean
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[gizli-anahtar]")
    .replace(/\bsk-[A-Za-z0-9_-]{20,}/g, "[gizli-anahtar]");
}

function truncateOutput(text, maxChars = MAX_OUTPUT_CHARS) {
  if (text.length <= maxChars) return { text, truncated: false };
  const head = Math.floor(maxChars * 0.65);
  const tail = maxChars - head - 40;
  return {
    text: `${text.slice(0, head)}\n... [${text.length - maxChars} karakter kısaltıldı] ...\n${text.slice(text.length - tail)}`,
    truncated: true
  };
}

function resolveWorkingDirectory(cwd) {
  if (cwd === undefined || cwd === null || cwd === "") return os.homedir();
  if (typeof cwd !== "string" || /\u0000/.test(cwd)) {
    throw new Error("Çalışma dizini geçersiz.");
  }
  const resolved = path.resolve(cwd.trim());
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(`Çalışma dizini bulunamadı: ${resolved}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Belirtilen yol bir klasör değil: ${resolved}`);
  }
  return resolved;
}

function runShellCommand({
  shell = "powershell",
  command,
  cwd,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal,
  secrets = [],
  spawnImpl = spawn
}) {
  const classification = classifyShellCommand(command, shell);
  const workingDir = resolveWorkingDirectory(cwd);
  const boundedTimeout = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

  const trimmed = command.trim();
  const executable = shell === "cmd" ? "cmd.exe" : "powershell.exe";
  const args = shell === "cmd"
    ? ["/d", "/s", "/c", `chcp 65001 >nul & ${trimmed}`]
    : [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        `[Console]::InputEncoding = [Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $OutputEncoding = [Text.UTF8Encoding]::new($false); ${trimmed}`
      ];

  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    const maxBuffer = MAX_OUTPUT_CHARS * 4;

    let child;
    try {
      child = spawnImpl(executable, args, {
        cwd: workingDir,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      });
    } catch (error) {
      reject(error);
      return;
    }

    const terminate = () => {
      try {
        if (process.platform === "win32" && child.pid) {
          spawn("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
        } else {
          child.kill("SIGKILL");
        }
      } catch {}
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, boundedTimeout);

    const onAbort = () => {
      cancelled = true;
      terminate();
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    };

    child.stdout?.on("data", (chunk) => {
      if (stdout.length < maxBuffer) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < maxBuffer) stderr += chunk.toString("utf8");
    });

    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    });

    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      const cleanOut = truncateOutput(redactOutput(stdout.trimEnd(), secrets));
      const cleanErr = truncateOutput(redactOutput(stderr.trimEnd(), secrets));
      resolve({
        shell,
        cwd: workingDir,
        risk: classification.risk,
        exitCode: typeof code === "number" ? code : -1,
        ok: code === 0 && !timedOut && !cancelled,
        timedOut,
        cancelled,
        stdout: cleanOut.text,
        stderr: cleanErr.text,
        truncated: cleanOut.truncated || cleanErr.truncated
      });
    });
  });
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  MAX_COMMAND_LENGTH,
  MAX_OUTPUT_CHARS,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  classifyShellCommand,
  redactOutput,
  resolveWorkingDirectory,
  runShellCommand
};
