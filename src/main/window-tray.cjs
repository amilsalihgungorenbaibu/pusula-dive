const path = require("node:path");
const { createHash } = require("node:crypto");

const ALLOWED_NOTCH_POSITIONS = Object.freeze(["top-center", "top-left", "top-right"]);
const NOTCH_BOUNDS = Object.freeze({
  compact: { width: 120, height: 30 },
  notice: { width: 360, height: 102 },
  approval: { width: 436, height: 186 },
  choice: { width: 436, height: 282 },
  peek: { width: 416, height: 196 }
});
const SCREEN_FRAME_MAX_BYTES = 1_000_000;
const SCREEN_CAPTURE_MAX_WIDTH = 1280;
const SCREEN_VERIFY_QUALITY = 78;
const MONITORS_CACHE_TTL_MS = 5_000;

function frameToBase64(frame) {
  if (!frame) return "";
  if (typeof frame.jpegBase64 === "string" && frame.jpegBase64.length > 0) return frame.jpegBase64;
  if (frame.jpeg) return frame.jpeg.toString("base64");
  return "";
}

function framesDiffer(current, previous) {
  const hasImages = (frame) => Boolean(frame?.jpegBase64 || frame?.jpeg?.length);
  if (current?.rawPixelHash && previous?.rawPixelHash) {
    if (current.rawPixelHash !== previous.rawPixelHash) return true;
    if (current.marked || previous.marked) return false;
  }
  if (current?.pixelHash && previous?.pixelHash && current.pixelHash !== previous.pixelHash) return true;
  if (hasImages(current) && hasImages(previous) && current.fingerprint && previous.fingerprint) {
    return current.fingerprint !== previous.fingerprint;
  }
  if (current?.pixelHash && previous?.pixelHash) return false;
  return current?.fingerprint !== previous?.fingerprint;
}

function createWindowTray({
  app,
  BrowserWindow,
  Menu,
  Tray,
  desktopCapturer,
  nativeImage,
  screen,
  baseDir,
  appIconPath,
  trayIconPath,
  runtimeMetrics,
  getMainWindow,
  setMainWindow,
  getTray,
  setTray,
  getWindowMode,
  setWindowModeState,
  getNotchPosition,
  getSelectedMonitorId,
  getConnectionState,
  getNativeBridge,
  getPrivacyShieldEnabled = () => true,
  isTrustedPageUrl,
  broadcast,
  stopSession,
  checkForUpdates,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout
}) {
  let cachedMonitorsInfo;
  let cachedMonitorsAt = 0;
  let peekWatchTimer;
  let peekOutsideTicks = 0;

  function clearMonitorsCache() {
    cachedMonitorsInfo = undefined;
    cachedMonitorsAt = 0;
  }

  async function getMonitorsCached(bridge) {
    if (!bridge || typeof bridge.getMonitors !== "function") return null;
    if (cachedMonitorsInfo && Date.now() - cachedMonitorsAt < MONITORS_CACHE_TTL_MS) {
      return cachedMonitorsInfo;
    }
    const info = await bridge.getMonitors();
    cachedMonitorsInfo = info;
    cachedMonitorsAt = Date.now();
    return info;
  }

  async function getPrimaryScreenSize() {
    const bridge = getNativeBridge();
    if (bridge) {
      try {
        const info = await getMonitorsCached(bridge);
        const primary = info?.monitors?.find((m) => m.primary) || info?.monitors?.[0];
        if (primary) return { width: primary.width, height: primary.height };
      } catch {}
    }
    const display = screen.getPrimaryDisplay?.();
    const bounds = display?.bounds;
    if (bounds && bounds.width > 0 && bounds.height > 0) {
      const scale = Number.isFinite(display?.scaleFactor) && display.scaleFactor > 0 ? display.scaleFactor : 1;
      return {
        width: Math.round(bounds.width * scale),
        height: Math.round(bounds.height * scale)
      };
    }
    throw new Error("Ana ekranın boyutu alınamadı.");
  }

  async function getMonitorBySourceId(sourceId) {
    if (typeof sourceId !== "string" || !sourceId.startsWith("monitor:")) return null;
    const bridge = getNativeBridge();
    if (!bridge) return null;
    const index = Number(sourceId.slice("monitor:".length));
    if (!Number.isInteger(index)) return null;
    try {
      const info = await getMonitorsCached(bridge);
      return Array.isArray(info?.monitors) ? info.monitors.find((monitor) => monitor.index === index) || null : null;
    } catch {
      return null;
    }
  }

  async function getSelectedMonitor() {
    const selectedMonitorId = getSelectedMonitorId();
    if (!selectedMonitorId) return null;
    return getMonitorBySourceId(selectedMonitorId);
  }

  async function getTargetScreenSize() {
    const monitor = await getSelectedMonitor();
    if (monitor && !monitor.primary) {
      return { width: monitor.width, height: monitor.height, x: monitor.x, y: monitor.y };
    }
    return getPrimaryScreenSize();
  }

  async function capturePrimaryScreen({
    skipHash,
    skipRawHash,
    maxWidth = SCREEN_CAPTURE_MAX_WIDTH,
    quality = SCREEN_VERIFY_QUALITY,
    grid = true,
    markX,
    markY
  } = {}) {
    const hasMark = Number.isInteger(markX) && Number.isInteger(markY);
    const bridge = getNativeBridge();
    if (bridge && typeof bridge.capture === "function") {
      const monitor = await getSelectedMonitor();
      const targetMonitor = monitor && !monitor.primary ? monitor : null;
      const shot = await bridge.capture({
        ...(targetMonitor
          ? { mode: "region", x: targetMonitor.x, y: targetMonitor.y, w: targetMonitor.width, h: targetMonitor.height }
          : { mode: "screen" }),
        maxWidth,
        quality,
        grid: grid ? 1 : 0,
        ...(hasMark ? { markX, markY } : {}),
        ...(skipHash ? { skipHash } : {}),
        ...(skipRawHash ? { skipRawHash } : {}),
        ...(getPrivacyShieldEnabled() === false ? { privacyShield: 0 } : {})
      });
      runtimeMetrics.recordCapture(shot.captureMs);
      const originX = Number.isFinite(shot.srcX) ? shot.srcX : 0;
      const originY = Number.isFinite(shot.srcY) ? shot.srcY : 0;
      if (shot.unchanged === true) {
        return {
          unchanged: true,
          screenSize: { width: shot.srcWidth, height: shot.srcHeight },
          pixelHash: shot.pixelHash,
          ...(shot.rawPixelHash ? { rawPixelHash: shot.rawPixelHash } : {}),
          fingerprint: shot.fingerprint || shot.pixelHash,
          activeWindow: shot.activeWindow,
          ...(Number.isInteger(shot.cursorX) ? { cursorX: shot.cursorX } : {}),
          ...(Number.isInteger(shot.cursorY) ? { cursorY: shot.cursorY } : {}),
          originX,
          originY
        };
      }
      const b64 = shot.jpegBase64 || "";
      const approxBytes = Math.floor((b64.length * 3) / 4);
      if (approxBytes > SCREEN_FRAME_MAX_BYTES) {
        throw new Error("Ekran karesi güvenli aktarım sınırını aştı.");
      }
      return {
        unchanged: false,
        jpegBase64: b64,
        screenSize: { width: shot.srcWidth, height: shot.srcHeight },
        pixelHash: shot.pixelHash,
        ...(shot.rawPixelHash ? { rawPixelHash: shot.rawPixelHash } : {}),
        ...(hasMark ? { marked: true } : {}),
        ...(Number.isInteger(shot.privacyMasked) && shot.privacyMasked > 0 ? { privacyMasked: shot.privacyMasked } : {}),
        fingerprint: shot.fingerprint || shot.pixelHash,
        activeWindow: shot.activeWindow,
        ...(Number.isInteger(shot.cursorX) ? { cursorX: shot.cursorX } : {}),
        ...(Number.isInteger(shot.cursorY) ? { cursorY: shot.cursorY } : {}),
        originX,
        originY
      };
    }

    const screenSize = await getPrimaryScreenSize();
    if (!Number.isInteger(screenSize.width) || !Number.isInteger(screenSize.height) ||
        screenSize.width < 1 || screenSize.height < 1) {
      throw new Error("Ana ekranın boyutu alınamadı.");
    }
    const primaryDisplayId = String(screen.getPrimaryDisplay().id);
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: SCREEN_CAPTURE_MAX_WIDTH, height: 640 }
    });
    const source = sources.find((candidate) => candidate.display_id === primaryDisplayId);
    if (!source || source.thumbnail.isEmpty()) {
      throw new Error("Ana ekrandan görüntü alınamadı.");
    }
    const jpeg = source.thumbnail.toJPEG(55);
    if (jpeg.byteLength > SCREEN_FRAME_MAX_BYTES) {
      throw new Error("Ekran karesi güvenli aktarım sınırını aştı.");
    }
    return {
      jpeg,
      screenSize,
      fingerprint: createHash("sha256").update(jpeg).digest("hex")
    };
  }

  async function listScreenSources() {
    const bridge = getNativeBridge();
    if (bridge && typeof bridge.getMonitors === "function") {
      try {
        const info = await bridge.getMonitors();
        const monitors = Array.isArray(info?.monitors) ? info.monitors : [];
        if (monitors.length > 0) {
          return monitors.map((monitor) => ({
            id: `monitor:${monitor.index}`,
            name: `Ekran ${monitor.index + 1}${monitor.primary ? " (Ana)" : ""} · ${monitor.width}×${monitor.height}`,
            primary: Boolean(monitor.primary)
          }));
        }
      } catch {}
    }
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: 0, height: 0 }
    });
    return sources.map(({ id, name }) => ({ id, name }));
  }

  function stopPeekWatch() {
    clearTimeoutFn(peekWatchTimer);
    peekWatchTimer = undefined;
    peekOutsideTicks = 0;
  }

  function startPeekWatch() {
    stopPeekWatch();
    const mainWindow = getMainWindow();
    if (typeof screen?.getCursorScreenPoint !== "function" || typeof mainWindow?.getBounds !== "function") return;
    const poll = () => {
      const win = getMainWindow();
      if (getWindowMode() !== "peek" || !win || win.isDestroyed()) {
        stopPeekWatch();
        return;
      }
      const cursor = screen.getCursorScreenPoint();
      const b = win.getBounds();
      const inside = cursor.x >= b.x - 20 && cursor.x <= b.x + b.width + 20 && cursor.y >= b.y && cursor.y <= b.y + b.height + 20;
      peekOutsideTicks = inside ? 0 : peekOutsideTicks + 1;
      if (peekOutsideTicks >= 5) {
        stopPeekWatch();
        try { setWindowMode("compact"); } catch {}
        return;
      }
      peekWatchTimer = setTimeoutFn(poll, 160);
    };
    peekWatchTimer = setTimeoutFn(poll, 240);
  }

  function computeNotchX(bounds, width) {
    const notchPosition = getNotchPosition();
    if (notchPosition === "top-left") return Math.round(bounds.x + 18);
    if (notchPosition === "top-right") return Math.round(bounds.x + Math.max(0, bounds.width - width - 18));
    return Math.round(bounds.x + (bounds.width - width) / 2);
  }

  function updateTrayMenu() {
    const tray = getTray();
    if (!tray || !Menu) return;
    const mainWindow = getMainWindow();
    const visible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
    const sessionActive = ["connected", "renewing", "reconnecting", "connecting"].includes(getConnectionState());
    const template = [
      {
        label: getWindowMode() === "expanded" ? "Çentiğe Küçült" : "Pencereyi Aç",
        click: () => {
          const win = getMainWindow();
          if (!win || win.isDestroyed()) return;
          if (!win.isVisible()) win.show();
          setWindowMode(getWindowMode() === "expanded" ? "compact" : "expanded");
          if (getWindowMode() === "expanded") win.focus();
        }
      },
      {
        label: visible ? "Çentiği Gizle" : "Çentiği Göster",
        click: () => {
          const win = getMainWindow();
          if (!win || win.isDestroyed()) return;
          if (win.isVisible()) win.hide();
          else win.show();
          updateTrayMenu();
        }
      },
      {
        label: "Güncellemeleri Denetle…",
        enabled: typeof checkForUpdates === "function",
        click: () => {
          const win = getMainWindow();
          if (win && !win.isDestroyed()) {
            if (!win.isVisible()) win.show();
            setWindowMode("expanded");
            win.focus();
          }
          void Promise.resolve(checkForUpdates?.()).catch(() => {});
        }
      },
      { type: "separator" },
      {
        label: "Görüşmeyi Durdur",
        enabled: sessionActive,
        click: () => {
          broadcast("session:stop-requested");
          void stopSession("Sistem tepsisinden oturum kapatıldı.").catch(() => {});
        }
      },
      {
        label: "Pusula Dive'ı Kapat",
        click: () => app.quit()
      }
    ];
    tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  function setWindowMode(mode) {
    if (!["compact", "notice", "approval", "choice", "peek", "expanded"].includes(mode)) {
      throw new Error("Pencere görünümü geçersiz.");
    }
    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error("Pusula Dive penceresi kullanılamıyor.");

    const { bounds, workArea } = screen.getPrimaryDisplay();
    const expanded = mode === "expanded";
    const notchSize = NOTCH_BOUNDS[mode] || NOTCH_BOUNDS.compact;
    const width = expanded ? workArea.width : Math.min(notchSize.width, bounds.width);
    const height = expanded ? workArea.height : Math.min(notchSize.height, bounds.height);
    mainWindow.setMinimumSize(1, 1);
    mainWindow.setResizable(true);
    mainWindow.setAlwaysOnTop(!expanded, "floating");
    mainWindow.setSkipTaskbar?.(!expanded);
    mainWindow.setBounds(expanded ? workArea : {
      x: computeNotchX(bounds, width),
      y: bounds.y,
      width,
      height
    });
    if (expanded) {
      mainWindow.show?.();
      mainWindow.moveTop?.();
      mainWindow.focus?.();
    } else if (typeof setImmediate === "function") {
      setImmediate(() => {
        const win = getMainWindow();
        if (win && !win.isDestroyed() && getWindowMode() !== "expanded") {
          win.setResizable(false);
        }
      });
    }
    setWindowModeState(mode);
    if (mode === "peek") startPeekWatch();
    else stopPeekWatch();
    broadcast("window:mode", mode);
    updateTrayMenu();
    return { mode };
  }

  function createTray() {
    if (!Tray || !nativeImage) return;
    const icon = nativeImage.createFromPath(trayIconPath);
    const trayIcon = icon.isEmpty()
      ? nativeImage.createEmpty()
      : (process.platform === "win32" ? icon : icon.resize({ width: 16, height: 16 }));
    const tray = new Tray(trayIcon);
    setTray(tray);
    tray.setToolTip("Pusula Dive — Gemini Live Masaüstü Yardımcısı");
    tray.on("click", () => {
      const win = getMainWindow();
      if (!win || win.isDestroyed()) return;
      if (!win.isVisible()) {
        win.show();
        updateTrayMenu();
        return;
      }
      setWindowMode(getWindowMode() === "expanded" ? "compact" : "expanded");
      if (getWindowMode() === "expanded") win.focus();
    });
    updateTrayMenu();
  }

  function destroyTray() {
    const tray = getTray();
    if (tray) {
      tray.destroy();
      setTray(undefined);
    }
  }

  function createWindow() {
    const { bounds } = screen.getPrimaryDisplay();
    const width = Math.min(NOTCH_BOUNDS.compact.width, bounds.width);
    const height = Math.min(NOTCH_BOUNDS.compact.height, bounds.height);
    const mainWindow = new BrowserWindow({
      x: computeNotchX(bounds, width),
      y: bounds.y,
      width,
      height,
      minWidth: 1,
      minHeight: 1,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      thickFrame: false,
      roundedCorners: false,
      skipTaskbar: true,
      resizable: false,
      alwaysOnTop: true,
      icon: appIconPath,
      title: "Pusula Dive",
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(baseDir, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    });
    setMainWindow(mainWindow);
    mainWindow.setContentProtection(true);
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    mainWindow.webContents.on("will-navigate", (event, url) => {
      if (!isTrustedPageUrl(url)) event.preventDefault();
    });
    mainWindow.loadFile(path.join(baseDir, "index.html"));
    mainWindow.on("closed", stopPeekWatch);
    mainWindow.once("ready-to-show", () => mainWindow.show());
  }

  return {
    capturePrimaryScreen,
    clearMonitorsCache,
    computeNotchX,
    createTray,
    createWindow,
    destroyTray,
    getMonitorBySourceId,
    getMonitorsCached,
    getPrimaryScreenSize,
    getSelectedMonitor,
    getTargetScreenSize,
    listScreenSources,
    setWindowMode,
    startPeekWatch,
    stopPeekWatch,
    updateTrayMenu
  };
}

module.exports = {
  ALLOWED_NOTCH_POSITIONS,
  MONITORS_CACHE_TTL_MS,
  NOTCH_BOUNDS,
  SCREEN_CAPTURE_MAX_WIDTH,
  SCREEN_FRAME_MAX_BYTES,
  SCREEN_VERIFY_QUALITY,
  createWindowTray,
  frameToBase64,
  framesDiffer
};
