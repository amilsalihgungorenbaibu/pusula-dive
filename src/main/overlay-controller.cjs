const path = require("node:path");
const { mapNormalizedPoint } = require("../core/computer-actions.cjs");

const ALLOWED_CURSOR_STYLES = Object.freeze(["compass", "arrow", "ring", "crosshair", "laser", "hidden"]);
const ALLOWED_CURSOR_COLORS = Object.freeze(["prussian", "amber", "emerald", "cinnabar", "violet", "pearl"]);
const ALLOWED_CURSOR_SIZES = Object.freeze(["small", "medium", "large"]);
const ALLOWED_BORDER_GLOWS = Object.freeze(["off", "subtle", "vivid"]);
const MAX_SCREEN_ANNOTATIONS = 48;

function createDefaultOverlayConfig() {
  return {
    cursorStyle: "compass",
    cursorColor: "prussian",
    cursorSize: "medium",
    showClickRipple: true,
    showActionLabel: true,
    screenBorderGlow: "subtle"
  };
}

function createOverlayController({
  BrowserWindow,
  screen,
  baseDir,
  getOverlayWindow,
  setOverlayWindow,
  getOverlayConfig,
  getScreenAnnotations,
  getContinuousScrollState,
  setContinuousScrollState,
  getComputerControlEnabled,
  getConnectionState,
  getExecutionMode,
  getLastComputerFrame,
  getLiveSession,
  getNativeBridge,
  getTargetScreenSize,
  broadcast,
  clearMonitorsCache = () => {},
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout
}) {
  let annotationSeq = 0;

  function overlayBoundsFromDisplays() {
    const displays = typeof screen.getAllDisplays === "function" ? screen.getAllDisplays() : [];
    if (!displays.length) return null;
    const left = Math.min(...displays.map((display) => display.bounds.x));
    const top = Math.min(...displays.map((display) => display.bounds.y));
    const right = Math.max(...displays.map((display) => display.bounds.x + display.bounds.width));
    const bottom = Math.max(...displays.map((display) => display.bounds.y + display.bounds.height));
    return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
  }

  function sendToOverlay(channel, payload) {
    const overlayWindow = getOverlayWindow();
    if (!overlayWindow || overlayWindow.isDestroyed?.()) return;
    try { overlayWindow.webContents.send(channel, payload); } catch {}
  }

  function syncOverlayConfig() {
    sendToOverlay("overlay:config", { ...getOverlayConfig() });
  }

  function syncOverlayActivity() {
    const watching = Boolean(getComputerControlEnabled() && ["connected", "renewing"].includes(getConnectionState()));
    const continuousScrollState = getContinuousScrollState();
    sendToOverlay("overlay:activity", {
      watching,
      executionMode: getExecutionMode(),
      scrolling: continuousScrollState
        ? { direction: continuousScrollState.direction, speed: continuousScrollState.speed }
        : null
    });
  }

  function mapScreenPointToOverlayDip(px, py) {
    const bounds = overlayBoundsFromDisplays();
    if (!bounds) return null;
    let pt = { x: Math.round(px), y: Math.round(py) };
    if (typeof screen.screenToDipPoint === "function") {
      try { pt = screen.screenToDipPoint(pt); } catch {}
    }
    return { x: pt.x - bounds.x, y: pt.y - bounds.y };
  }

  function normToOverlayDip(nx, ny, screenSize, originX = 0, originY = 0) {
    const w = Math.max(1, screenSize?.width || 1920);
    const h = Math.max(1, screenSize?.height || 1080);
    const { x, y } = mapNormalizedPoint(nx, ny, w, h);
    return mapScreenPointToOverlayDip(originX + x, originY + y);
  }

  function syncOverlayAnnotations(screenSize) {
    const lastComputerFrame = getLastComputerFrame();
    const screenAnnotations = getScreenAnnotations();
    const size = screenSize || lastComputerFrame?.screenSize || (() => {
      const d = screen.getPrimaryDisplay?.();
      return d?.bounds
        ? { width: Math.round(d.bounds.width * (d.scaleFactor || 1)), height: Math.round(d.bounds.height * (d.scaleFactor || 1)) }
        : { width: 1920, height: 1080 };
    })();
    const originX = Number.isFinite(lastComputerFrame?.originX) ? lastComputerFrame.originX : 0;
    const originY = Number.isFinite(lastComputerFrame?.originY) ? lastComputerFrame.originY : 0;
    const rendered = screenAnnotations.map((item, index) => {
      const p1 = normToOverlayDip(item.x, item.y, size, originX, originY) || { x: 0, y: 0 };
      const p2 = Number.isInteger(item.x2) && Number.isInteger(item.y2)
        ? (normToOverlayDip(item.x2, item.y2, size, originX, originY) || p1)
        : undefined;
      return {
        id: item.id,
        number: index + 1,
        kind: item.kind,
        x: p1.x,
        y: p1.y,
        ...(p2 ? { x2: p2.x, y2: p2.y } : {}),
        text: item.text || "",
        color: item.color || "gold"
      };
    });
    sendToOverlay("overlay:annotations", rendered);
    broadcast("annotations:count", { count: screenAnnotations.length });
  }

  function clearAllScreenAnnotations() {
    const screenAnnotations = getScreenAnnotations();
    const clearedCount = screenAnnotations.length;
    screenAnnotations.length = 0;
    syncOverlayAnnotations();
    return { cleared: true, clearedCount };
  }

  function annotationNumberList(screenAnnotations) {
    return screenAnnotations.map((item, index) => ({
      number: index + 1,
      id: item.id,
      kind: item.kind,
      target: item.text || item.kind
    }));
  }

  function resolveAnnotationIndex(screenAnnotations, target) {
    if (!target) return -1;
    if (Number.isInteger(target.index)) {
      const idx = target.index - 1;
      return idx >= 0 && idx < screenAnnotations.length ? idx : -1;
    }
    if (typeof target.id === "string" && target.id.trim()) {
      const targetId = target.id.trim().toLowerCase();
      if (targetId === "last" || targetId === "son") return screenAnnotations.length - 1;
      if (/^\d{1,2}$/.test(targetId)) {
        const idx = Number(targetId) - 1;
        if (idx >= 0 && idx < screenAnnotations.length) return idx;
      }
      return screenAnnotations.findIndex((item) => item.id.toLowerCase() === targetId);
    }
    return -1;
  }

  function clampCoord(value) {
    return Math.max(0, Math.min(1000, Math.round(value)));
  }

  function handleAnnotateAction(action) {
    const screenAnnotations = getScreenAnnotations();
    if (action.action === "clear") {
      if (Array.isArray(action.keepIds)) {
        const keepIndexes = new Set();
        for (const rawId of action.keepIds) {
          const resolved = resolveAnnotationIndex(screenAnnotations, { id: String(rawId) });
          if (resolved >= 0) keepIndexes.add(resolved);
        }
        const before = screenAnnotations.length;
        for (let i = screenAnnotations.length - 1; i >= 0; i--) {
          if (!keepIndexes.has(i)) screenAnnotations.splice(i, 1);
        }
        const clearedCount = before - screenAnnotations.length;
        if (clearedCount > 0) syncOverlayAnnotations();
        return { cleared: clearedCount > 0, clearedCount, remaining: screenAnnotations.length, numbers: annotationNumberList(screenAnnotations) };
      }
      return clearAllScreenAnnotations();
    }
    if (action.action === "list") {
      return {
        count: screenAnnotations.length,
        numbers: annotationNumberList(screenAnnotations),
        annotations: screenAnnotations.map(({ id, kind, x, y, x2, y2, text, color }, index) => ({
          number: index + 1,
          id, kind, x, y, ...(Number.isInteger(x2) ? { x2, y2 } : {}), ...(text ? { text } : {}), color
        }))
      };
    }
    if (action.action === "remove") {
      const indexes = [];
      if (action.id !== undefined) {
        const idx = resolveAnnotationIndex(screenAnnotations, { id: action.id });
        if (idx >= 0) indexes.push(idx);
      }
      if (Number.isInteger(action.index)) {
        const idx = action.index - 1;
        if (idx >= 0 && idx < screenAnnotations.length) indexes.push(idx);
      }
      if (Array.isArray(action.ids)) {
        for (const id of action.ids) {
          const idx = resolveAnnotationIndex(screenAnnotations, { id });
          if (idx >= 0) indexes.push(idx);
        }
      }
      const unique = [...new Set(indexes)].sort((a, b) => b - a);
      if (unique.length === 0) {
        return {
          removed: false,
          id: action.id,
          remaining: screenAnnotations.length,
          error: "Belirtilen işaret bulunamadı.",
          numbers: annotationNumberList(screenAnnotations)
        };
      }
      const removedIds = [];
      for (const idx of unique) {
        const [removed] = screenAnnotations.splice(idx, 1);
        if (removed) removedIds.push(removed.id);
      }
      syncOverlayAnnotations();
      return {
        removed: true,
        removedCount: removedIds.length,
        removedIds,
        remaining: screenAnnotations.length,
        numbers: annotationNumberList(screenAnnotations)
      };
    }
    if (action.action === "move") {
      const idx = resolveAnnotationIndex(screenAnnotations, action);
      if (idx < 0) {
        return { moved: false, error: "Taşınacak işaret bulunamadı.", numbers: annotationNumberList(screenAnnotations) };
      }
      const entry = screenAnnotations[idx];
      if (Number.isInteger(action.x) && Number.isInteger(action.y)) {
        if (Number.isInteger(entry.x2) && Number.isInteger(entry.y2)) {
          const w = entry.x2 - entry.x;
          const h = entry.y2 - entry.y;
          entry.x = clampCoord(action.x);
          entry.y = clampCoord(action.y);
          entry.x2 = clampCoord(entry.x + w);
          entry.y2 = clampCoord(entry.y + h);
        } else {
          entry.x = clampCoord(action.x);
          entry.y = clampCoord(action.y);
        }
      } else {
        const dx = Number.isInteger(action.dx) ? action.dx : 0;
        const dy = Number.isInteger(action.dy) ? action.dy : 0;
        entry.x = clampCoord(entry.x + dx);
        entry.y = clampCoord(entry.y + dy);
        if (Number.isInteger(entry.x2) && Number.isInteger(entry.y2)) {
          entry.x2 = clampCoord(entry.x2 + dx);
          entry.y2 = clampCoord(entry.y2 + dy);
        }
      }
      syncOverlayAnnotations();
      return { moved: true, id: entry.id, number: idx + 1, x: entry.x, y: entry.y, numbers: annotationNumberList(screenAnnotations) };
    }
    if (action.action === "update") {
      const idx = resolveAnnotationIndex(screenAnnotations, action);
      if (idx < 0) {
        return { updated: false, error: "Güncellenecek işaret bulunamadı.", numbers: annotationNumberList(screenAnnotations) };
      }
      const entry = screenAnnotations[idx];
      if (action.kind !== undefined) entry.kind = action.kind;
      if (action.text !== undefined) entry.text = action.text;
      if (action.color !== undefined) entry.color = action.color;
      syncOverlayAnnotations();
      return { updated: true, id: entry.id, number: idx + 1, kind: entry.kind, text: entry.text, color: entry.color, numbers: annotationNumberList(screenAnnotations) };
    }
    if (screenAnnotations.length >= MAX_SCREEN_ANNOTATIONS) {
      return {
        added: false,
        limitReached: true,
        limit: MAX_SCREEN_ANNOTATIONS,
        error: `Ekranda en fazla ${MAX_SCREEN_ANNOTATIONS} işaret tutulabiliyor; yeni işaret eklemek için birkaçını sil.`
      };
    }
    const id = `not-${++annotationSeq}`;
    const entry = {
      id,
      kind: action.kind,
      x: action.x,
      y: action.y,
      ...(Number.isInteger(action.x2) && Number.isInteger(action.y2) ? { x2: action.x2, y2: action.y2 } : {}),
      text: action.text || "",
      color: action.color || "gold",
      createdAt: Date.now()
    };
    screenAnnotations.push(entry);
    syncOverlayAnnotations();
    return {
      added: true,
      id,
      number: screenAnnotations.length,
      kind: entry.kind,
      total: screenAnnotations.length,
      numbers: annotationNumberList(screenAnnotations)
    };
  }

  function createOverlayWindow() {
    const existing = getOverlayWindow();
    if (existing && !existing.isDestroyed()) return existing;
    const bounds = overlayBoundsFromDisplays();
    if (!bounds || typeof BrowserWindow !== "function") return undefined;
    let overlayWindow;
    try {
      overlayWindow = new BrowserWindow({
        ...bounds,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        hasShadow: false,
        resizable: false,
        movable: false,
        focusable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        enableLargerThanScreen: true,
        fullscreenable: false,
        acceptFirstMouse: false,
        webPreferences: {
          preload: path.join(baseDir, "overlay-preload.cjs"),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          backgroundThrottling: false
        }
      });
      setOverlayWindow(overlayWindow);
      overlayWindow.setIgnoreMouseEvents?.(true);
      overlayWindow.setAlwaysOnTop?.(true, "screen-saver");
      overlayWindow.setContentProtection?.(true);
      overlayWindow.webContents?.setWindowOpenHandler?.(() => ({ action: "deny" }));
      overlayWindow.webContents?.on?.("will-navigate", (event) => event.preventDefault());
      overlayWindow.loadFile(path.join(baseDir, "overlay.html"));
      overlayWindow.webContents?.once?.("did-finish-load", () => {
        syncOverlayConfig();
        syncOverlayActivity();
        syncOverlayAnnotations();
      });
      overlayWindow.once("ready-to-show", () => { getOverlayWindow()?.showInactive?.(); });
      overlayWindow.on("closed", () => { setOverlayWindow(undefined); });
    } catch {
      setOverlayWindow(undefined);
      return undefined;
    }
    return overlayWindow;
  }

  function emitCursorEvent({ x, y, kind = "click", label = "", doubleClick = false, x2, y2, durationMs = 1100 } = {}) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const p1 = mapScreenPointToOverlayDip(x, y);
    if (!p1) return;
    const p2 = Number.isFinite(x2) && Number.isFinite(y2) ? mapScreenPointToOverlayDip(x2, y2) : undefined;
    sendToOverlay("overlay:cursor", {
      x: p1.x,
      y: p1.y,
      ...(p2 ? { x2: p2.x, y2: p2.y } : {}),
      kind,
      label,
      doubleClick: Boolean(doubleClick),
      durationMs
    });
  }

  function stopContinuousScroll() {
    const continuousScrollState = getContinuousScrollState();
    if (!continuousScrollState) return false;
    clearIntervalFn(continuousScrollState.timer);
    clearTimeoutFn(continuousScrollState.deadlineTimer);
    setContinuousScrollState(undefined);
    syncOverlayActivity();
    return true;
  }

  async function startContinuousScroll({ direction = "down", speed = "slow", x, y, maxSeconds = 30, sessionId } = {}) {
    stopContinuousScroll();
    const bridge = getNativeBridge();
    if (!bridge || typeof bridge.scrollWindow !== "function") {
      throw new Error("Sürekli kaydırma için yerel C motoru gerekli.");
    }
    const intervalMs = speed === "fast" ? 95 : speed === "medium" ? 160 : 280;
    const mode = speed === "fast" ? "large" : "small";
    const steps = speed === "medium" ? 2 : 1;
    let px;
    let py;
    if (Number.isInteger(x) && Number.isInteger(y)) {
      const lastComputerFrame = getLastComputerFrame();
      const screenSize = lastComputerFrame?.screenSize || await getTargetScreenSize();
      const originX = Number.isFinite(lastComputerFrame?.originX) ? lastComputerFrame.originX : 0;
      const originY = Number.isFinite(lastComputerFrame?.originY) ? lastComputerFrame.originY : 0;
      const pt = mapNormalizedPoint(x, y, screenSize.width, screenSize.height);
      px = originX + pt.x;
      py = originY + pt.y;
    }
    let inTick = false;
    const doTick = () => {
      if (!getContinuousScrollState() || inTick) return;
      if (sessionId && (!getComputerControlEnabled() || getLiveSession()?.id !== sessionId)) {
        stopContinuousScroll();
        return;
      }
      inTick = true;
      void bridge.scrollWindow({
        hwnd: 0,
        direction,
        steps,
        mode,
        ...(Number.isInteger(px) ? { x: px, y: py } : {})
      }).catch(() => {}).finally(() => { inTick = false; });
    };
    const timer = setIntervalFn(doTick, intervalMs);
    const deadlineTimer = setTimeoutFn(() => { stopContinuousScroll(); }, Math.max(3, Math.min(60, maxSeconds)) * 1000);
    setContinuousScrollState({ direction, speed, timer, deadlineTimer, startedAt: Date.now() });
    syncOverlayActivity();
    doTick();
    return { started: true, direction, speed, maxSeconds };
  }

  function syncOverlayBounds() {
    clearMonitorsCache();
    const overlayWindow = getOverlayWindow();
    if (!overlayWindow || overlayWindow.isDestroyed?.()) return;
    const bounds = overlayBoundsFromDisplays();
    if (!bounds) return;
    try { overlayWindow.setBounds(bounds); } catch {}
    syncOverlayAnnotations();
  }

  function showFocusRing({ x, y, width = 72, height = 72, label = "", durationMs = 950 } = {}) {
    const overlayWindow = getOverlayWindow();
    if (!overlayWindow || overlayWindow.isDestroyed?.()) return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    try {
      const bounds = overlayBoundsFromDisplays();
      if (!bounds) return;
      const toDip = (px, py) => {
        if (typeof screen.screenToDipPoint === "function") {
          try { return screen.screenToDipPoint({ x: px, y: py }); } catch {}
        }
        return { x: px, y: py };
      };
      const p1 = toDip(Math.round(x), Math.round(y));
      const p2 = toDip(Math.round(x + width), Math.round(y + height));
      overlayWindow.webContents.send("overlay:focus", {
        x: p1.x - bounds.x,
        y: p1.y - bounds.y,
        width: Math.max(12, p2.x - p1.x),
        height: Math.max(12, p2.y - p1.y),
        label,
        durationMs
      });
    } catch {}
  }

  function showActionFocus(action, execution, result, screenSize, { dryRun = false } = {}) {
    try {
      const lastComputerFrame = getLastComputerFrame();
      const originX = Number.isFinite(lastComputerFrame?.originX) ? lastComputerFrame.originX : 0;
      const originY = Number.isFinite(lastComputerFrame?.originY) ? lastComputerFrame.originY : 0;
      if (dryRun && action?.type === "click" && screenSize && Number.isInteger(action.x) && Number.isInteger(action.y)) {
        const pt = mapNormalizedPoint(action.x, action.y, screenSize.width, screenSize.height);
        const px = originX + pt.x;
        const py = originY + pt.y;
        showFocusRing({ x: px - 38, y: py - 38, label: `Önizleme: ${action.target || "Tıklama"}`, durationMs: 1800 });
        emitCursorEvent({ x: px, y: py, kind: "guide", label: `Önizleme: ${action.target || "Tıklama"}`, durationMs: 1800 });
        return;
      }
      if (action?.type === "click" && execution && Number.isFinite(execution.x)) {
        const lbl = action.doubleClick ? "Çift tıklama" : action.button === "right" ? "Sağ tıklama" : "Tıklama";
        showFocusRing({ x: execution.x - 38, y: execution.y - 38, label: lbl });
        emitCursorEvent({
          x: execution.x,
          y: execution.y,
          kind: action.button === "right" ? "right_click" : "click",
          doubleClick: Boolean(action.doubleClick),
          label: action.target ? `${lbl}: ${String(action.target).slice(0, 28)}` : lbl
        });
        return;
      }
      if (action?.type === "drag" && execution?.from && execution?.to) {
        const x = Math.min(execution.from.x, execution.to.x);
        const y = Math.min(execution.from.y, execution.to.y);
        showFocusRing({
          x,
          y,
          width: Math.abs(execution.to.x - execution.from.x),
          height: Math.abs(execution.to.y - execution.from.y),
          label: "Sürükleme"
        });
        emitCursorEvent({
          x: execution.from.x,
          y: execution.from.y,
          x2: execution.to.x,
          y2: execution.to.y,
          kind: "drag",
          label: "Sürükleme"
        });
        return;
      }
      if (result && Number.isFinite(result.cx) && Number.isFinite(result.cy) && screenSize) {
        const pt = mapNormalizedPoint(result.cx, result.cy, screenSize.width, screenSize.height);
        const px = originX + pt.x;
        const py = originY + pt.y;
        const label = result.name ? `UIA: ${String(result.name).slice(0, 28)}` : "UIA hedefi";
        showFocusRing({ x: px - 34, y: py - 34, width: 68, height: 68, label: "UIA hedefi" });
        emitCursorEvent({ x: px, y: py, kind: "uia", doubleClick: Boolean(action?.doubleClick), label });
      }
    } catch {}
  }

  function previewCursor() {
    const display = screen.getPrimaryDisplay?.();
    const bounds = display?.bounds || { x: 0, y: 0, width: 1280, height: 720 };
    const scale = display?.scaleFactor || 1;
    const cx = Math.round((bounds.x + bounds.width * 0.5) * scale);
    const cy = Math.round((bounds.y + bounds.height * 0.42) * scale);
    emitCursorEvent({ x: cx, y: cy, kind: "click", label: "Pusula Dive İmleci Önizleme", durationMs: 1600 });
    showFocusRing({ x: cx - 36, y: cy - 36, width: 72, height: 72, label: "İmleç Önizleme", durationMs: 1500 });
    return { ok: true };
  }

  return {
    clearAllScreenAnnotations,
    createOverlayWindow,
    emitCursorEvent,
    handleAnnotateAction,
    mapScreenPointToOverlayDip,
    normToOverlayDip,
    overlayBoundsFromDisplays,
    previewCursor,
    sendToOverlay,
    showActionFocus,
    showFocusRing,
    startContinuousScroll,
    stopContinuousScroll,
    syncOverlayActivity,
    syncOverlayAnnotations,
    syncOverlayBounds,
    syncOverlayConfig
  };
}

module.exports = {
  ALLOWED_BORDER_GLOWS,
  ALLOWED_CURSOR_COLORS,
  ALLOWED_CURSOR_SIZES,
  ALLOWED_CURSOR_STYLES,
  MAX_SCREEN_ANNOTATIONS,
  createDefaultOverlayConfig,
  createOverlayController
};
