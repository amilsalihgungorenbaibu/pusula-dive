const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

const LIST_WINDOWS_PS = String.raw`
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class MursidWinList {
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
[MursidWinList]::Collect($PID) | ConvertTo-Json -Depth 4 -Compress
`;

const WINDOW_ALIASES = Object.freeze({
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
  settings: ["ayarlar", "settings"]
});

function normalizeText(value) {
  return String(value || "").trim().normalize("NFKC").toLocaleLowerCase("tr-TR");
}

function foldText(value) {
  return normalizeText(value)
    .replace(/ı/g, "i")
    .replace(/ö/g, "o")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ç/g, "c")
    .replace(/ğ/g, "g");
}

function expandWindowNeedles(target) {
  const folded = foldText(target);
  if (!folded) return [];
  const aliases = WINDOW_ALIASES[folded];
  return aliases ? [...new Set([folded, ...aliases.map(foldText)])] : [folded];
}

function matchWindow(windows, { hwnd, target } = {}) {
  if (!Array.isArray(windows) || windows.length === 0) {
    throw new Error("Açık pencere bulunamadı.");
  }
  if (Number.isSafeInteger(hwnd) && hwnd > 0) {
    const exact = windows.find((item) => item.hwnd === hwnd);
    if (!exact) throw new Error(`Belirtilen pencere (${hwnd}) artık açık değil.`);
    return exact;
  }
  const needles = expandWindowNeedles(target);
  if (needles.length === 0) throw new Error("Hedef pencere adı veya kimliği gerekli.");

  for (const needle of needles) {
    const exactMatches = windows.filter((item) =>
      foldText(item.title) === needle || foldText(item.processName) === needle
    );
    if (exactMatches.length === 1) return exactMatches[0];
    if (exactMatches.length > 1) return exactMatches.find((w) => w.isForeground) || exactMatches[0];
  }

  for (const needle of needles) {
    const partialMatches = windows.filter((item) =>
      foldText(item.title).includes(needle) || foldText(item.processName).includes(needle)
    );
    if (partialMatches.length > 0) {
      return partialMatches.find((w) => w.isForeground) || partialMatches[0];
    }
  }
  throw new Error(`"${target}" ile eşleşen açık pencere bulunamadı.`);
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
    await nativeBridge.manageWindow(win.hwnd, action);
    return { hwnd: win.hwnd, title: win.title, processName: win.processName, action, ok: true };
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

module.exports = {
  executeClipboardAction,
  listOpenWindows,
  manageWindow,
  matchWindow
};
