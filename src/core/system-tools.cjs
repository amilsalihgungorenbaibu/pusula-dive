const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { foldTr, levenshteinSimilarity } = require("./tr-text.cjs");

const execFileAsync = promisify(execFile);

const LIST_WINDOWS_PS = String.raw`
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class PusulaWinList {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public static List<object> Collect(int excludePid) {
    var list = new List<object>();
    var fg = GetForegroundWindow();
    EnumWindows((hwnd, _) => {
      if (!IsWindowVisible(hwnd)) return true;
      int len = GetWindowTextLength(hwnd);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(hwnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (string.IsNullOrEmpty(title)) return true;
      uint pid = 0;
      GetWindowThreadProcessId(hwnd, out pid);
      if ((int)pid == excludePid) return true;
      string procName = "";
      try { using (var p = Process.GetProcessById((int)pid)) procName = p.ProcessName; } catch {}
      RECT r;
      GetWindowRect(hwnd, out r);
      list.Add(new {
        hwnd = hwnd.ToInt64(),
        pid = (int)pid,
        processName = procName,
        title = title,
        isMinimized = IsIconic(hwnd),
        isForeground = hwnd == fg,
        rect = new { x = r.Left, y = r.Top, width = Math.Max(0, r.Right - r.Left), height = Math.Max(0, r.Bottom - r.Top) }
      });
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
"@
[PusulaWinList]::Collect($PID) | ConvertTo-Json -Depth 4 -Compress
`;

const WINDOW_ALIASES = Object.freeze({
  internet: ["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc"],
  tarayici: ["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc"],
  "web tarayici": ["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc"],
  "internet tarayicisi": ["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc"],
  browser: ["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc"],
  edge: ["msedge", "microsoft edge", "edge"],
  "microsoft edge": ["msedge", "microsoft edge", "edge"],
  chrome: ["chrome", "google chrome"],
  "google chrome": ["chrome", "google chrome"],
  firefox: ["firefox", "mozilla firefox"],
  vscode: ["code", "visual studio code"],
  "vs code": ["code", "visual studio code"],
  "visual studio code": ["code", "visual studio code"],
  "not defteri": ["notepad", "not defteri"],
  notepad: ["notepad", "not defteri"],
  "hesap makinesi": ["calculator", "hesap makinesi", "calc", "applicationframehost"],
  calculator: ["calculator", "hesap makinesi", "calc"],
  "dosya gezgini": ["explorer", "dosya gezgini", "file explorer"],
  explorer: ["explorer", "dosya gezgini", "file explorer"],
  whatsapp: ["whatsapp", "whatsapp.root"],
  "geri donusum kutusu": ["geri donusum kutusu", "recycle bin"],
  "cop kutusu": ["geri donusum kutusu", "recycle bin"],
  "recycle bin": ["geri donusum kutusu", "recycle bin"],
  ayarlar: ["ayarlar", "settings"],
  settings: ["ayarlar", "settings"],
  openoffice: ["soffice", "openoffice", "openoffice writer", "openoffice calc"],
  "open office": ["soffice", "openoffice"],
  antigravity: ["antigravity", "agy"],
  gemini: ["gemini"],
  telegram: ["telegram", "telegram desktop"],
  discord: ["discord"],
  spotify: ["spotify"],
  claude: ["claude"],
  cursor: ["cursor"],
  obsidian: ["obsidian"],
  word: ["winword", "word", "microsoft word", ".docx", ".doc"],
  belge: ["winword", "word", ".docx", ".doc", "writer"],
  excel: ["excel", "microsoft excel", ".xlsx", ".xls"],
  powerpoint: ["powerpnt", "powerpoint", ".pptx"],
  fotograflar: ["photos", "fotograflar", "microsoft.photos", ".jpg", ".jpeg", ".png", ".webp"],
  fotograf: ["photos", "fotograflar", ".jpg", ".jpeg", ".png", ".webp"],
  gorsel: ["photos", "fotograflar", ".jpg", ".jpeg", ".png", ".webp"],
  resim: ["photos", "fotograflar", ".jpg", ".jpeg", ".png", ".webp"]
});

const FOREGROUND_TARGET_RE = /^(?:aktif|su anki|su anda acik(?: olan)?|on plandaki|bu|mevcut)(?:\s+(?:pencere(?:yi)?|uygulama(?:yi)?|program(?:i)?))?$|^(?:active|current|foreground)(?:\s+(?:window|app))?$/;

const TASKBAR_TARGET_RE = /\b(?:taskbar|gorev cubugu|alt panel|alt cubuk|sistem tepsisi|bildirim alani)\b/;
const BROWSER_PROCESS_RE = /^(?:chrome|msedge|firefox|brave|opera|vivaldi|arc)$/i;
const SELF_PUSULA_TARGET_RE = /^(?:pusula|pusulayi|pusulanin|pusula\s+dive|pusula\s+divei|pusula\s+diven|centik|centigi)(?:\s+(?:uygulamasi(?:ni)?|penceresi(?:ni)?|paneli(?:ni)?|programi(?:ni)?|ekrani(?:ni)?))?$/;

function isForegroundTarget(value) {
  return FOREGROUND_TARGET_RE.test(foldText(value));
}

function isTaskbarTarget(value) {
  return TASKBAR_TARGET_RE.test(foldText(value));
}

function isBrowserProcess(processName) {
  return BROWSER_PROCESS_RE.test(foldText(processName));
}

function isSelfPusulaTarget(value) {
  const cleaned = stripWindowTargetSuffix(foldText(value));
  if (!cleaned) return false;
  return SELF_PUSULA_TARGET_RE.test(cleaned);
}

function stripWindowTargetSuffix(folded) {
  return folded
    .replace(/['’](?:yi|yı|yu|yü|i|ı|u|ü|ni|nı|nu|nü)$/u, "")
    .replace(/\b(?:isimli|adli)\s+(?:uygulama(?:yi|si)?|pencere(?:yi|si)?|program(?:i)?)$/u, "")
    .replace(/\b(?:uygulamasini|uygulamasi|penceresini|penceresi|programini|programi|klasorunu|klasoru)$/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

function fuzzySimilarity(a, b) {
  return levenshteinSimilarity(
    a.replace(/[^a-z0-9]/g, ""),
    b.replace(/[^a-z0-9]/g, ""),
    { minLength: 4, maxLengthDiffRatio: 0.45 }
  );
}

function bestWindowFuzzyScore(win, needle) {
  const proc = foldText(win.processName);
  const title = foldText(win.title);
  let best = Math.max(fuzzySimilarity(needle, proc), fuzzySimilarity(needle, title));
  for (const part of title.split(/[\s\-—–|·:,/]+/).filter((p) => p.length >= 4)) {
    const score = fuzzySimilarity(needle, part);
    if (score > best) best = score;
  }
  const words = title.split(/\s+/).filter(Boolean);
  for (let i = 0; i < Math.min(words.length, 4); i++) {
    const prefix = words.slice(0, i + 1).join(" ");
    const score = fuzzySimilarity(needle, prefix);
    if (score > best) best = score;
  }
  return best;
}

function foldText(value) {
  return foldTr(value, { trim: true });
}

function expandWindowNeedles(target) {
  const rawFolded = foldText(target);
  if (!rawFolded) return [];
  const cleaned = stripWindowTargetSuffix(rawFolded) || rawFolded;
  const aliases = WINDOW_ALIASES[cleaned] || WINDOW_ALIASES[rawFolded];
  return [...new Set([cleaned, rawFolded, ...(aliases ? aliases.map(foldText) : [])].filter(Boolean))];
}

const HOST_APP_PROCESS_RE = /^(?:antigravity|agy|code|cursor|windsurf|devenv|idea64|pycharm64|webstorm64|chrome|msedge|firefox|brave|opera|vivaldi|arc|electron|explorer)$/i;

function isHostContainerProcess(processName) {
  return HOST_APP_PROCESS_RE.test(foldText(processName));
}

function matchWindow(windows, { hwnd, target, forAppLaunch = false } = {}) {
  if (!Array.isArray(windows) || windows.length === 0) {
    throw new Error("Açık pencere bulunamadı.");
  }
  if (Number.isSafeInteger(hwnd) && hwnd > 0) {
    const exact = windows.find((item) => item.hwnd === hwnd);
    if (!exact) throw new Error(`Belirtilen pencere (${hwnd}) artık açık değil.`);
    return exact;
  }
  const foldedTarget = foldText(target);
  if (foldedTarget && FOREGROUND_TARGET_RE.test(foldedTarget)) {
    return windows.find((w) => w.isForeground) || windows[0];
  }
  const needles = expandWindowNeedles(target);
  if (needles.length === 0) throw new Error("Hedef pencere adı veya kimliği gerekli.");
  const targetIsHostProcess = needles.some((n) => HOST_APP_PROCESS_RE.test(n));

  for (const needle of needles) {
    const exactProc = windows.filter((item) => foldText(item.processName) === needle);
    if (exactProc.length === 1) return exactProc[0];
    if (exactProc.length > 1) return exactProc.find((w) => w.isForeground) || exactProc[0];
  }

  for (const needle of needles) {
    const exactTitle = windows.filter((item) => foldText(item.title) === needle);
    if (exactTitle.length === 1) return exactTitle[0];
    if (exactTitle.length > 1) return exactTitle.find((w) => w.isForeground) || exactTitle[0];
  }

  for (const needle of needles) {
    if (needle.length <= 2 && /^\d+$/.test(needle)) {
      const fileNumRe = new RegExp(`(?:^|[^a-z0-9])${needle}(?:\\.[a-z0-9]{2,5})?(?:$|[^a-z0-9])`, "i");
      const numMatches = windows.filter((item) => fileNumRe.test(foldText(item.title)));
      if (numMatches.length === 1) return numMatches[0];
      if (numMatches.length > 1) {
        const bg = numMatches.find((w) => !w.isForeground);
        return bg || numMatches[0];
      }
      continue;
    }
    const procPartial = windows.filter((item) => foldText(item.processName).includes(needle));
    if (procPartial.length > 0) {
      return procPartial.find((w) => w.isForeground) || procPartial[0];
    }
    const titlePartial = windows.filter((item) => {
      if (!foldText(item.title).includes(needle)) return false;
      if (forAppLaunch && !targetIsHostProcess && isHostContainerProcess(item.processName)) {
        return false;
      }
      return true;
    });
    if (titlePartial.length > 0) {
      const nonHost = !targetIsHostProcess
        ? titlePartial.filter((w) => !isHostContainerProcess(w.processName))
        : titlePartial;
      const pool = nonHost.length > 0 ? nonHost : titlePartial;
      return pool.find((w) => w.isForeground) || pool[0];
    }
  }

  const primaryNeedle = needles[0];
  if (primaryNeedle.length >= 5) {
    const minScore = primaryNeedle.length >= 8 ? 0.64 : 0.68;
    const scored = windows
      .filter((item) => !(forAppLaunch && !targetIsHostProcess && isHostContainerProcess(item.processName)))
      .map((item) => ({ item, score: bestWindowFuzzyScore(item, primaryNeedle) }))
      .filter((entry) => entry.score >= minScore)
      .sort((a, b) => b.score - a.score || (b.item.isForeground ? 1 : 0) - (a.item.isForeground ? 1 : 0));
    if (scored.length === 1 || (scored.length > 1 && (scored[0].score - scored[1].score >= 0.08 || scored[0].item.processName === scored[1].item.processName))) {
      return scored[0].item;
    }
  }
  throw new Error(`"${target}" ile eşleşen açık pencere bulunamadı.`);
}

function matchAllWindows(windows, { target, processName } = {}) {
  if (!Array.isArray(windows) || windows.length === 0) return [];
  if (processName) {
    const proc = foldText(processName);
    if (proc) return windows.filter((w) => foldText(w.processName) === proc);
  }
  const needles = expandWindowNeedles(target);
  if (needles.length === 0) return [];
  const byProc = windows.filter((w) => needles.includes(foldText(w.processName)));
  if (byProc.length > 0) return byProc;
  return windows.filter((w) => {
    const proc = foldText(w.processName);
    const title = foldText(w.title);
    return needles.some((n) => proc.includes(n) || title.includes(n));
  });
}

async function listOpenWindows({ filter, nativeBridge, excludePid = process.pid } = {}) {
  let windows;
  if (nativeBridge && typeof nativeBridge.listWindows === "function") {
    windows = await nativeBridge.listWindows();
  } else {
    const { stdout } = await execFileAsync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command", LIST_WINDOWS_PS
    ], { windowsHide: true, encoding: "utf8", timeout: 10_000, maxBuffer: 4 * 1024 * 1024 });
    const raw = stdout.trim();
    if (!raw) windows = [];
    else {
      const parsed = JSON.parse(raw);
      windows = Array.isArray(parsed) ? parsed : [parsed];
    }
  }
  const cleaned = windows.filter((w) => w && w.pid !== excludePid && w.title);
  if (!filter || !String(filter).trim()) return cleaned.slice(0, 40);
  const needles = expandWindowNeedles(filter);
  return cleaned
    .filter((w) => {
      const title = foldText(w.title);
      const proc = foldText(w.processName);
      return needles.some((needle) => title.includes(needle) || proc.includes(needle));
    })
    .slice(0, 40);
}

async function manageWindow({ action, target, hwnd, nativeBridge } = {}) {
  if (!["focus", "minimize", "maximize", "restore", "close"].includes(action)) {
    throw new Error("Desteklenmeyen pencere işlemi.");
  }
  const windows = await listOpenWindows({ nativeBridge });
  const win = matchWindow(windows, { hwnd, target });

  if (nativeBridge && typeof nativeBridge.manageWindow === "function") {
    const nativeRes = await nativeBridge.manageWindow(win.hwnd, action);
    if (action === "close" && nativeRes && nativeRes.closed === false) {
      const modalPopup = nativeRes.modalPopup === true;
      return {
        hwnd: win.hwnd,
        title: win.title,
        processName: win.processName,
        action,
        ok: false,
        closed: false,
        stillOpen: true,
        modalPopup,
        hint: modalPopup
          ? "Pencere kapatma isteğine onay veya kaydetme iletişim kutusu açtı (örn. Kaydet/Çık/Quit); kapatıldı deme, ekrandaki düğmeyi incele."
          : "Pencere kapatma sinyaliyle kapanmadı ve hâlâ açık; kapatıldı deme, pencere içindeki kapat/çık düğmesini dene veya kullanıcıya bildir."
      };
    }
    return {
      hwnd: win.hwnd,
      title: win.title,
      processName: win.processName,
      action,
      ok: true,
      ...(action === "close" ? { closed: true } : {})
    };
  }

  const swMap = { minimize: 6, maximize: 3, restore: 9, focus: 9 };
  const ps = action === "close"
    ? `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class W { [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l); }'; [void][W]::PostMessage([IntPtr]::new(${win.hwnd}), 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)`
    : `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class W { [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); }'; [void][W]::ShowWindowAsync([IntPtr]::new(${win.hwnd}), ${swMap[action]}); ${action === "focus" ? `[void][W]::SetForegroundWindow([IntPtr]::new(${win.hwnd}));` : ""}`;

  await execFileAsync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command", ps
  ], { windowsHide: true, encoding: "utf8", timeout: 8_000 });

  return { hwnd: win.hwnd, title: win.title, processName: win.processName, action, ok: true };
}

function executeClipboardAction({ action, text }, clipboardApi) {
  if (!clipboardApi || typeof clipboardApi.readText !== "function" || typeof clipboardApi.writeText !== "function") {
    throw new Error("Pano bileşeni kullanılamıyor.");
  }
  if (action === "read") {
    const content = clipboardApi.readText() || "";
    const truncated = content.length > 4000;
    return {
      action: "read",
      text: truncated ? content.slice(0, 4000) : content,
      length: content.length,
      truncated
    };
  }
  if (action === "write") {
    if (typeof text !== "string" || text.length === 0 || text.length > 10_000) {
      throw new Error("Panoya yazılacak metin boş veya fazla uzun.");
    }
    clipboardApi.writeText(text);
    return { action: "write", length: text.length };
  }
  throw new Error("Geçersiz pano işlemi.");
}

async function controlBrightness({ action, value, delta } = {}, { execImpl } = {}) {
  const runner = execImpl || execFileAsync;
  const clampedValue = Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : undefined;
  const clampedDelta = Number.isFinite(delta) ? Math.max(-100, Math.min(100, Math.round(delta))) : 0;
  let script;
  if (action === "brightness_get") {
    script = "$b = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction Stop | Select-Object -First 1; if (-not $b) { throw 'Parlaklık bilgisi okunamadı.' }; Write-Output $b.CurrentBrightness";
  } else if (action === "brightness_set") {
    const target = clampedValue ?? 50;
    script = `$m = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1; if (-not $m) { throw 'Parlaklık ayarı bu ekranda desteklenmiyor.' }; [void](Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{ Brightness = ${target}; Timeout = 1 }); Write-Output ${target}`;
  } else if (action === "brightness_delta") {
    script = `$b = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction Stop | Select-Object -First 1; $m = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1; if (-not $b -or -not $m) { throw 'Parlaklık ayarı bu ekranda desteklenmiyor.' }; $next = [Math]::Max(0, [Math]::Min(100, [int]$b.CurrentBrightness + (${clampedDelta}))); [void](Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{ Brightness = $next; Timeout = 1 }); Write-Output $next`;
  } else {
    throw new Error("Geçersiz parlaklık eylemi.");
  }
  const { stdout } = await runner("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command", script
  ], { windowsHide: true, encoding: "utf8", timeout: 6_000 });
  const parsed = Number.parseInt(String(stdout || "").trim().split(/\r?\n/).pop() || "", 10);
  if (!Number.isFinite(parsed)) {
    throw new Error("Ekran parlaklığı değeri alınamadı (harici monitör DDC/CI desteklemiyor olabilir).");
  }
  return { brightness: Math.max(0, Math.min(100, parsed)), done: true };
}

module.exports = {
  controlBrightness,
  executeClipboardAction,
  isBrowserProcess,
  isForegroundTarget,
  isSelfPusulaTarget,
  isTaskbarTarget,
  listOpenWindows,
  manageWindow,
  matchAllWindows,
  matchWindow
};
