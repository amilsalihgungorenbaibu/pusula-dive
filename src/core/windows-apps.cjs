const { execFile, spawn } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { foldTr } = require("./tr-text.cjs");

const execFileAsync = promisify(execFile);
const LIST_APPS = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress";
const CACHE_TTL_MS = 60_000;

const APP_ALIASES = Object.freeze({
  chrome: ["google chrome", "chrome"],
  "google chrome": ["google chrome", "chrome"],
  edge: ["microsoft edge", "edge"],
  "microsoft edge": ["microsoft edge", "edge"],
  firefox: ["firefox", "mozilla firefox"],
  vscode: ["visual studio code", "code"],
  "vs code": ["visual studio code", "code"],
  "visual studio code": ["visual studio code", "code"],
  "not defteri": ["not defteri", "notepad"],
  notepad: ["notepad", "not defteri"],
  "hesap makinesi": ["hesap makinesi", "calculator"],
  calculator: ["calculator", "hesap makinesi"],
  ayarlar: ["ayarlar", "settings"],
  settings: ["settings", "ayarlar"],
  "dosya gezgini": ["dosya gezgini", "file explorer"],
  explorer: ["dosya gezgini", "file explorer"],
  "file explorer": ["file explorer", "dosya gezgini"],
  terminal: ["terminal", "windows terminal"],
  "komut istemi": ["komut istemi", "command prompt"],
  cmd: ["komut istemi", "command prompt"],
  powershell: ["windows powershell", "powershell"],
  word: ["word", "microsoft word"],
  excel: ["excel", "microsoft excel"],
  powerpoint: ["powerpoint", "microsoft powerpoint"],
  outlook: ["outlook", "microsoft outlook", "posta"],
  teams: ["microsoft teams", "teams"],
  onenote: ["onenote", "microsoft onenote"],
  spotify: ["spotify"],
  whatsapp: ["whatsapp", "whatsapp desktop", "whatsapp beta"],
  "whatsapp desktop": ["whatsapp", "whatsapp desktop"],
  "whatsapp masaustu": ["whatsapp", "whatsapp desktop"],
  telegram: ["telegram desktop", "telegram"],
  discord: ["discord"],
  slack: ["slack"],
  paint: ["paint"],
  "fotoğraflar": ["fotoğraflar", "photos"],
  kamera: ["kamera", "camera"],
  saat: ["saat", "clock", "alarmlar ve saat"],
  "yapışkan notlar": ["yapışkan notlar", "sticky notes"],
  "ses kaydedici": ["ses kaydedici", "sound recorder"]
});

let knownFolders = {};

function normalizeKnownFolders(folders) {
  if (!folders || typeof folders !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(folders)) {
    if (typeof v !== "string" || !v.trim()) continue;
    const key = k.toLowerCase();
    if (["desktop", "documents", "downloads", "pictures", "videos", "music"].includes(key)) {
      out[key] = v.trim();
    }
  }
  return out;
}

function setKnownFolders(folders = {}) {
  knownFolders = normalizeKnownFolders(folders);
}

function getKnownFolders() {
  return { ...knownFolders };
}

function resolveDirectArgs(entry, overrideFolders) {
  if (!entry.folderKey) return entry.args;
  const custom = overrideFolders ? normalizeKnownFolders(overrideFolders)[entry.folderKey] : undefined;
  return [custom || knownFolders[entry.folderKey] || path.join(os.homedir(), entry.fallbackSubdir)];
}

const DIRECT_LAUNCH_MAP = Object.freeze({
  ayarlar: { command: "explorer.exe", args: ["ms-settings:"], displayName: "Ayarlar" },
  settings: { command: "explorer.exe", args: ["ms-settings:"], displayName: "Ayarlar" },
  "hesap makinesi": { command: "calc.exe", args: [], displayName: "Hesap Makinesi" },
  calculator: { command: "calc.exe", args: [], displayName: "Hesap Makinesi" },
  "not defteri": { command: "notepad.exe", args: [], displayName: "Not Defteri" },
  notepad: { command: "notepad.exe", args: [], displayName: "Not Defteri" },
  "dosya gezgini": { command: "explorer.exe", args: [], displayName: "Dosya Gezgini" },
  "file explorer": { command: "explorer.exe", args: [], displayName: "Dosya Gezgini" },
  explorer: { command: "explorer.exe", args: [], displayName: "Dosya Gezgini" },
  masaüstü: { command: "explorer.exe", args: [path.join(os.homedir(), "Desktop")], folderKey: "desktop", fallbackSubdir: "Desktop", displayName: "Masaüstü" },
  masaustu: { command: "explorer.exe", args: [path.join(os.homedir(), "Desktop")], folderKey: "desktop", fallbackSubdir: "Desktop", displayName: "Masaüstü" },
  desktop: { command: "explorer.exe", args: [path.join(os.homedir(), "Desktop")], folderKey: "desktop", fallbackSubdir: "Desktop", displayName: "Masaüstü" },
  indirilenler: { command: "explorer.exe", args: [path.join(os.homedir(), "Downloads")], folderKey: "downloads", fallbackSubdir: "Downloads", displayName: "İndirilenler" },
  downloads: { command: "explorer.exe", args: [path.join(os.homedir(), "Downloads")], folderKey: "downloads", fallbackSubdir: "Downloads", displayName: "İndirilenler" },
  belgeler: { command: "explorer.exe", args: [path.join(os.homedir(), "Documents")], folderKey: "documents", fallbackSubdir: "Documents", displayName: "Belgeler" },
  documents: { command: "explorer.exe", args: [path.join(os.homedir(), "Documents")], folderKey: "documents", fallbackSubdir: "Documents", displayName: "Belgeler" },
  resimler: { command: "explorer.exe", args: [path.join(os.homedir(), "Pictures")], folderKey: "pictures", fallbackSubdir: "Pictures", displayName: "Resimler" },
  pictures: { command: "explorer.exe", args: [path.join(os.homedir(), "Pictures")], folderKey: "pictures", fallbackSubdir: "Pictures", displayName: "Resimler" },
  "geri dönüşüm kutusu": { command: "explorer.exe", args: ["shell:RecycleBinFolder"], displayName: "Geri Dönüşüm Kutusu" },
  "geri dönüşüm": { command: "explorer.exe", args: ["shell:RecycleBinFolder"], displayName: "Geri Dönüşüm Kutusu" },
  tarayıcı: { command: "explorer.exe", args: ["https://www.google.com"], displayName: "Tarayıcı" },
  "internet tarayıcısı": { command: "explorer.exe", args: ["https://www.google.com"], displayName: "Tarayıcı" },
  "web tarayıcısı": { command: "explorer.exe", args: ["https://www.google.com"], displayName: "Tarayıcı" },
  browser: { command: "explorer.exe", args: ["https://www.google.com"], displayName: "Tarayıcı" },
  internet: { command: "explorer.exe", args: ["https://www.google.com"], displayName: "Tarayıcı" },
  "geri donusum kutusu": { command: "explorer.exe", args: ["shell:RecycleBinFolder"], displayName: "Geri Dönüşüm Kutusu" },
  "çöp kutusu": { command: "explorer.exe", args: ["shell:RecycleBinFolder"], displayName: "Geri Dönüşüm Kutusu" },
  "cop kutusu": { command: "explorer.exe", args: ["shell:RecycleBinFolder"], displayName: "Geri Dönüşüm Kutusu" },
  "recycle bin": { command: "explorer.exe", args: ["shell:RecycleBinFolder"], displayName: "Geri Dönüşüm Kutusu" },
  "shell:recyclebinfolder": { command: "explorer.exe", args: ["shell:RecycleBinFolder"], displayName: "Geri Dönüşüm Kutusu" },
  "shell:desktop": { command: "explorer.exe", args: ["shell:Desktop"], displayName: "Masaüstü" },
  "shell:downloads": { command: "explorer.exe", args: ["shell:Downloads"], displayName: "İndirilenler" },
  "shell:personal": { command: "explorer.exe", args: ["shell:Personal"], displayName: "Belgeler" },
  "shell:mycomputerfolder": { command: "explorer.exe", args: ["shell:MyComputerFolder"], displayName: "Bu Bilgisayar" },
  "shell:controlpanelfolder": { command: "explorer.exe", args: ["shell:ControlPanelFolder"], displayName: "Denetim Masası" },
  "denetim masası": { command: "control.exe", args: [], displayName: "Denetim Masası" },
  "denetim masasi": { command: "control.exe", args: [], displayName: "Denetim Masası" },
  "control panel": { command: "control.exe", args: [], displayName: "Denetim Masası" },
  "görev yöneticisi": { command: "taskmgr.exe", args: [], displayName: "Görev Yöneticisi" },
  "gorev yoneticisi": { command: "taskmgr.exe", args: [], displayName: "Görev Yöneticisi" },
  "task manager": { command: "taskmgr.exe", args: [], displayName: "Görev Yöneticisi" },
  "ses ayarları": { command: "explorer.exe", args: ["ms-settings:sound"], displayName: "Ses Ayarları" },
  "ses ayarlari": { command: "explorer.exe", args: ["ms-settings:sound"], displayName: "Ses Ayarları" },
  "sound settings": { command: "explorer.exe", args: ["ms-settings:sound"], displayName: "Ses Ayarları" },
  "ekran ayarları": { command: "explorer.exe", args: ["ms-settings:display"], displayName: "Ekran Ayarları" },
  "ekran ayarlari": { command: "explorer.exe", args: ["ms-settings:display"], displayName: "Ekran Ayarları" },
  "display settings": { command: "explorer.exe", args: ["ms-settings:display"], displayName: "Ekran Ayarları" },
  bluetooth: { command: "explorer.exe", args: ["ms-settings:bluetooth"], displayName: "Bluetooth Ayarları" },
  "bluetooth ayarları": { command: "explorer.exe", args: ["ms-settings:bluetooth"], displayName: "Bluetooth Ayarları" },
  wifi: { command: "explorer.exe", args: ["ms-settings:network-wifi"], displayName: "Wi-Fi Ayarları" },
  "wi-fi": { command: "explorer.exe", args: ["ms-settings:network-wifi"], displayName: "Wi-Fi Ayarları" },
  "ağ ayarları": { command: "explorer.exe", args: ["ms-settings:network"], displayName: "Ağ Ayarları" },
  "ag ayarlari": { command: "explorer.exe", args: ["ms-settings:network"], displayName: "Ağ Ayarları" },
  "windows update": { command: "explorer.exe", args: ["ms-settings:windowsupdate"], displayName: "Windows Update" },
  "güncelleştirmeler": { command: "explorer.exe", args: ["ms-settings:windowsupdate"], displayName: "Windows Update" },
  "guncellestirmeler": { command: "explorer.exe", args: ["ms-settings:windowsupdate"], displayName: "Windows Update" },
  "depolama": { command: "explorer.exe", args: ["ms-settings:storagesense"], displayName: "Depolama Ayarları" },
  "pil ayarları": { command: "explorer.exe", args: ["ms-settings:powersleep"], displayName: "Güç ve Pil Ayarları" },
  "uygulama ayarları": { command: "explorer.exe", args: ["ms-settings:appsfeatures"], displayName: "Yüklü Uygulamalar" },
  "varsayılan uygulamalar": { command: "explorer.exe", args: ["ms-settings:defaultapps"], displayName: "Varsayılan Uygulamalar" },
  "gizlilik ayarları": { command: "explorer.exe", args: ["ms-settings:privacy"], displayName: "Gizlilik Ayarları" },
  "ekran alıntısı": { command: "explorer.exe", args: ["ms-screenclip:"], displayName: "Ekran Alıntısı" },
  "ekran alintisi": { command: "explorer.exe", args: ["ms-screenclip:"], displayName: "Ekran Alıntısı" },
  "snipping tool": { command: "explorer.exe", args: ["ms-screenclip:"], displayName: "Ekran Alıntısı" },
  saat: { command: "explorer.exe", args: ["ms-clock:"], displayName: "Saat ve Alarmlar" },
  alarm: { command: "explorer.exe", args: ["ms-clock:"], displayName: "Saat ve Alarmlar" },
  zamanlayıcı: { command: "explorer.exe", args: ["ms-clock:"], displayName: "Saat ve Alarmlar" },
  "gece ışığı": { command: "explorer.exe", args: ["ms-settings:nightlight"], displayName: "Gece Işığı Ayarları" },
  "gece isigi": { command: "explorer.exe", args: ["ms-settings:nightlight"], displayName: "Gece Işığı Ayarları" },
  "tema ayarları": { command: "explorer.exe", args: ["ms-settings:personalization-colors"], displayName: "Tema ve Renk Ayarları" },
  "karanlık mod": { command: "explorer.exe", args: ["ms-settings:personalization-colors"], displayName: "Tema ve Renk Ayarları" },
  "konuşma ayarları": { command: "explorer.exe", args: ["ms-settings:speech"], displayName: "Konuşma Ayarları" },
  "sesle erişim": { command: "explorer.exe", args: ["ms-settings:easeofaccess-speechrecognition"], displayName: "Sesle Erişim Ayarları" },
  "pil tasarrufu": { command: "explorer.exe", args: ["ms-settings:batterysaver"], displayName: "Pil Tasarrufu" },
  "bildirim ayarları": { command: "explorer.exe", args: ["ms-settings:notifications"], displayName: "Bildirim Ayarları" },
  "yazıcılar": { command: "explorer.exe", args: ["ms-settings:printers"], displayName: "Yazıcılar ve Tarayıcılar" },
  "tarih ve saat": { command: "explorer.exe", args: ["ms-settings:dateandtime"], displayName: "Tarih ve Saat Ayarları" },
  "klavye ayarları": { command: "explorer.exe", args: ["ms-settings:keyboard"], displayName: "Klavye Ayarları" },
  "fare ayarları": { command: "explorer.exe", args: ["ms-settings:mousetouchpad"], displayName: "Fare ve Dokunmatik Yüzey" },
  "windows güvenliği": { command: "explorer.exe", args: ["windowsdefender:"], displayName: "Windows Güvenliği" },
  "windows guvenligi": { command: "explorer.exe", args: ["windowsdefender:"], displayName: "Windows Güvenliği" },
  "sistem bilgisi": { command: "explorer.exe", args: ["ms-settings:about"], displayName: "Sistem Bilgisi" },
  "pano ayarları": { command: "explorer.exe", args: ["ms-settings:clipboard"], displayName: "Pano Ayarları" },
  "microsoft store": { command: "explorer.exe", args: ["ms-windows-store:"], displayName: "Microsoft Store" },
  mağaza: { command: "explorer.exe", args: ["ms-windows-store:"], displayName: "Microsoft Store" },
  "fotoğraflar": { command: "explorer.exe", args: ["ms-photos:"], displayName: "Fotoğraflar" },
  kamera: { command: "explorer.exe", args: ["microsoft.windows.camera:"], displayName: "Kamera" },
  büyüteç: { command: "magnify.exe", args: [], displayName: "Büyüteç" },
  "ekran klavyesi": { command: "osk.exe", args: [], displayName: "Ekran Klavyesi" },
  "aygıt yöneticisi": { command: "mmc.exe", args: ["devmgmt.msc"], displayName: "Aygıt Yöneticisi" },
  "disk yönetimi": { command: "mmc.exe", args: ["diskmgmt.msc"], displayName: "Disk Yönetimi" },
  hizmetler: { command: "mmc.exe", args: ["services.msc"], displayName: "Windows Hizmetleri" },
  paint: { command: "mspaint.exe", args: [], displayName: "Paint" }
});

let cachedApps;
let cachedAt = 0;

function normalizeAppName(value) {
  return value.trim().normalize("NFKC").toLocaleLowerCase("tr-TR")
    .replace(/['’]\p{L}{1,4}$/u, "")
    .replace(/\s+/g, " ");
}

function foldAppName(value) {
  return foldTr(normalizeAppName(value));
}

const FOLDED_DIRECT_LAUNCH_MAP = Object.freeze(
  Object.fromEntries(Object.entries(DIRECT_LAUNCH_MAP).map(([k, v]) => [foldAppName(k), v]))
);

function findStartApp(apps, requestedName) {
  if (!Array.isArray(apps) || typeof requestedName !== "string" || !requestedName.trim()) {
    throw new Error("Uygulama adı veya Windows uygulama listesi geçersiz.");
  }
  const validApps = apps.filter((app) =>
    typeof app?.Name === "string" && typeof app.AppID === "string" &&
    app.AppID.length > 0 && !/[\u0000-\u001f]/u.test(app.AppID)
  );
  const normalizedQuery = normalizeAppName(requestedName);
  const foldedQuery = foldAppName(requestedName);
  const aliasCandidates = APP_ALIASES[normalizedQuery] || APP_ALIASES[foldedQuery] || [normalizedQuery];
  const candidates = [...new Set(aliasCandidates.map(foldAppName))];

  for (const candidate of candidates) {
    const exact = validApps.filter((app) => foldAppName(app.Name) === candidate);
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) {
      throw new Error(`"${requestedName}" adıyla birden fazla uygulama bulundu; daha açık bir ad gerekli.`);
    }
  }

  for (const candidate of candidates) {
    const prefix = validApps.filter((app) => foldAppName(app.Name).startsWith(candidate));
    if (prefix.length === 1) return prefix[0];
    if (prefix.length > 1) {
      throw new Error(`"${requestedName}" ile eşleşen birden fazla uygulama bulundu: ${prefix.slice(0, 4).map((a) => a.Name).join(", ")}.`);
    }
  }

  for (const candidate of candidates) {
    if (candidate.length < 3) continue;
    const contains = validApps.filter((app) => foldAppName(app.Name).includes(candidate));
    if (contains.length === 1) return contains[0];
    if (contains.length > 1) {
      throw new Error(`"${requestedName}" ile eşleşen birden fazla uygulama bulundu: ${contains.slice(0, 4).map((a) => a.Name).join(", ")}.`);
    }
  }

  throw new Error(`Başlat menüsünde "${requestedName}" adıyla bir uygulama bulunamadı.`);
}

async function fetchStartApps() {
  if (cachedApps && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cachedApps;
  }
  const { stdout } = await execFileAsync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command", LIST_APPS
  ], { windowsHide: true, encoding: "utf8", timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
  const parsed = JSON.parse(stdout);
  cachedApps = Array.isArray(parsed) ? parsed : [parsed];
  cachedAt = Date.now();
  return cachedApps;
}

function clearStartAppsCache() {
  cachedApps = undefined;
  cachedAt = 0;
}

function warmStartAppsCache() {
  if (process.platform !== "win32") return;
  void fetchStartApps().catch(() => {});
}

async function openWindowsApp(name, { canProceed, listApps, launch, launchDirect, knownFolders: overrideFolders } = {}) {
  if (typeof canProceed !== "function") throw new Error("Oturum durumu doğrulanamadı.");
  if (typeof name !== "string" || !name.trim()) throw new Error("Uygulama adı geçersiz.");

  const normalized = normalizeAppName(name);
  const folded = foldAppName(name);
  const direct = !listApps && !launch ? (DIRECT_LAUNCH_MAP[normalized] || FOLDED_DIRECT_LAUNCH_MAP[folded]) : undefined;
  if (direct) {
    if (!canProceed()) throw new Error("Görüşme kapandığı için uygulama açılmadı.");
    const runner = launchDirect || ((cmd, args) => new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { windowsHide: true, detached: true, stdio: "ignore" });
      child.once("error", reject);
      child.once("spawn", () => { child.unref(); resolve(); });
    }));
    await runner(direct.command, resolveDirectArgs(direct, overrideFolders));
    return { name: direct.displayName, requested: true, method: "direct" };
  }

  const getApps = listApps || fetchStartApps;
  let app;
  try {
    app = findStartApp(await getApps(), name);
  } catch (error) {
    const fallback = DIRECT_LAUNCH_MAP[normalized] || FOLDED_DIRECT_LAUNCH_MAP[folded];
    if (fallback && !listApps) {
      if (!canProceed()) throw new Error("Görüşme kapandığı için uygulama açılmadı.");
      const runner = launchDirect || ((cmd, args) => new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { windowsHide: true, detached: true, stdio: "ignore" });
        child.once("error", reject);
        child.once("spawn", () => { child.unref(); resolve(); });
      }));
      await runner(fallback.command, resolveDirectArgs(fallback, overrideFolders));
      return { name: fallback.displayName, requested: true, method: "direct" };
    }
    throw error;
  }

  if (!canProceed()) throw new Error("Görüşme kapandığı için uygulama açılmadı.");
  const start = launch || ((id) => new Promise((resolve, reject) => {
    const child = spawn("explorer.exe", [`shell:AppsFolder\\${id}`], { windowsHide: true, detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  }));
  await start(app.AppID);
  return { name: app.Name, requested: true };
}

async function listInstalledApps({ listApps } = {}) {
  const getApps = listApps || fetchStartApps;
  let apps;
  try {
    apps = await getApps();
  } catch {
    apps = [];
  }
  const seen = new Set();
  const out = [];
  for (const app of Array.isArray(apps) ? apps : []) {
    const name = typeof app?.Name === "string" ? app.Name.trim() : "";
    const appId = typeof app?.AppID === "string" ? app.AppID.trim() : "";
    if (!name || /[\u0000-\u001f]/u.test(name)) continue;
    const key = foldAppName(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, appId });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, "tr-TR"));
  return out;
}

module.exports = {
  APP_ALIASES,
  DIRECT_LAUNCH_MAP,
  clearStartAppsCache,
  fetchStartApps,
  findStartApp,
  getKnownFolders,
  listInstalledApps,
  normalizeAppName,
  openWindowsApp,
  setKnownFolders,
  warmStartAppsCache
};
