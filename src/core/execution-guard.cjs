const { randomUUID } = require("node:crypto");
const { foldTr } = require("./local-intent.cjs");
const { classifyActionRisk } = require("./computer-actions.cjs");

const EXECUTION_MODES = Object.freeze(["auto", "background", "drive", "guide"]);

const PHYSICAL_ACTION_TYPES = new Set([
  "click",
  "drag",
  "type_text",
  "press_key",
  "scroll"
]);

const READ_ONLY_ACTION_TYPES = new Set([
  "observe_desktop",
  "observe",
  "wait",
  "list_windows",
  "inspect_window",
  "inspect_region",
  "annotate_screen",
  "mcp_list_tools"
]);

const WINDOW_BOUND_ACTION_TYPES = new Set([
  "manage_window",
  "click",
  "drag",
  "type_text",
  "press_key",
  "uia_action",
  "uia_find_and_act",
  "scroll"
]);

function isWindowBoundAction(action) {
  return Boolean(action && WINDOW_BOUND_ACTION_TYPES.has(action.type));
}

function requiresLocalApproval(action) {
  return classifyActionRisk(action).requiresApproval;
}

function normalizeExecutionMode(mode) {
  if (typeof mode !== "string" || !EXECUTION_MODES.includes(mode)) {
    throw new Error("Çalışma modu geçersiz (auto, background, drive veya guide olmalı).");
  }
  return mode;
}

function checkModePolicy(mode, action) {
  normalizeExecutionMode(mode);
  if (!action || action.type === "stop_conversation") return { allowed: true };

  if (mode === "guide") {
    if (READ_ONLY_ACTION_TYPES.has(action.type)) return { allowed: true };
    if (action.type === "run_command" && action.risk === "safe") return { allowed: true };
    if (action.type === "clipboard_action" && action.action === "read") return { allowed: true };
    if (action.type === "system_control" && ["volume_get", "system_info"].includes(action.action)) return { allowed: true };
    if (action.type === "browser_tabs" && action.action === "list") return { allowed: true };
    if (action.type === "file_action" && ["list", "read", "search", "info"].includes(action.action)) return { allowed: true };
    return {
      allowed: false,
      dryRun: true,
      message: `Kılavuz (Dry-Run) modu açık olduğu için "${action.type}" uygulanmadı; yalnızca önizleme gösterildi.`
    };
  }

  const isPhysical = PHYSICAL_ACTION_TYPES.has(action.type) &&
    !(action.type === "scroll" && action.zoom !== true);
  if (mode === "background" && isPhysical) {
    return {
      allowed: false,
      dryRun: false,
      message: "Arka Plan modu açık: fare ve klavye ele geçirilmez. İşi run_command, inspect_window/uia_action, scroll veya pencere araçlarıyla çöz; fiziksel tıklama şartsa kullanıcıdan Etkileşimli (Drive) moda geçmesini iste."
    };
  }

  return { allowed: true };
}

function actionSignature(action) {
  if (!action) return "";
  switch (action.type) {
    case "click": return `click:${action.button}:${action.doubleClick ? 2 : 1}:${action.x}:${action.y}`;
    case "drag": return `drag:${action.x1},${action.y1}->${action.x2},${action.y2}`;
    case "type_text": return `type:${action.text}:${action.target}`;
    case "press_key": return `key:${action.key}:${action.target}`;
    case "scroll":
      if (action.continuous) return `cscroll:${action.continuous}:${action.direction || ""}:${action.speed || ""}`;
      return `scroll:${action.direction}:${action.steps ?? action.ticks ?? 3}:${action.mode || "large"}:${action.zoom ? "z" : "s"}`;
    case "uia_action": return `uia:${action.elementId}:${action.action}:${action.text || action.direction || ""}`;
    case "uia_find_and_act": return `uia_find:${action.query}:${action.action}:${action.doubleClick ? 2 : 1}:${action.nearX ?? ""},${action.nearY ?? ""}:${action.text || action.direction || ""}`;
    case "browser_tabs": return `tabs:${action.action}:${action.index ?? ""}:${action.query || ""}`;
    case "system_control": return `sys:${action.action}:${action.value ?? action.delta ?? action.mute ?? ""}`;
    case "file_action": return `file:${action.action}:${action.path}`;
    case "scroll_window": return `scrollw:${action.direction}:${action.steps}:${action.mode}`;
    case "continuous_scroll": return `cscroll:${action.action}:${action.direction || ""}:${action.speed || ""}`;
    case "annotate_screen": return `annotate:${action.action}:${action.kind || ""}:${action.id || ""}`;
    case "run_command": return `cmd:${action.shell}:${action.command}`;
    case "manage_window": return `win:${action.action}:${action.hwnd || action.target}`;
    default: return `${action.type}:${action.target || ""}`;
  }
}

function normalizeActionTarget(raw) {
  if (raw === null || raw === undefined) return "";
  return foldTr(String(raw))
    .replace(/[—–]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeFilePath(raw) {
  if (raw === null || raw === undefined) return "";
  let p = String(raw).replace(/\\/g, "/");
  if (/^[a-zA-Z]:/.test(p)) p = p[0].toLowerCase() + p.slice(1);
  return normalizeActionTarget(p);
}

// semanticActionKey: eylemin anlam bazlı anahtarı (tekrar/onay dediğinde kullanılır).
// Aynı eylem farklı hedef metniyle (case, ayırıcı, ek kelime) geliyorsa aynı anahtarı üretir.
function semanticActionKey(action) {
  if (!action || typeof action !== "object") return "";
  switch (action.type) {
    case "manage_window": {
      const target = action.hwnd ? `hwnd:${action.hwnd}` : normalizeActionTarget(action.target);
      return `win:${action.action || ""}:${target}`;
    }
    case "file_action": {
      return `file:${action.action || ""}:${normalizeFilePath(action.path)}`;
    }
    case "uia_find_and_act": {
      return `uia_find:${normalizeActionTarget(action.query)}:${action.action || ""}:${normalizeActionTarget(action.text || action.direction || "")}`;
    }
    case "uia_action": {
      return `uia:${normalizeActionTarget(action.target || action.text || action.direction || "")}:${action.action || ""}`;
    }
    case "run_command": {
      return `cmd:${action.shell || ""}:${normalizeActionTarget(action.command)}`;
    }
    default:
      return actionSignature(action);
  }
}

const REPEAT_CLICK_TOLERANCE = 8;

function isSameFailedAction(prev, next) {
  if (prev.sig === next.sig) return true;
  if (prev.click && next.click &&
      prev.click.button === next.click.button &&
      prev.click.doubleClick === next.click.doubleClick &&
      Math.abs(prev.click.x - next.click.x) <= REPEAT_CLICK_TOLERANCE &&
      Math.abs(prev.click.y - next.click.y) <= REPEAT_CLICK_TOLERANCE) {
    return true;
  }
  return false;
}

const REPEATABLE_KEY_ACTIONS = new Set([
  "BACKSPACE",
  "SPACE",
  "TAB",
  "CTRL+PLUS",
  "CTRL+MINUS",
  "UP",
  "DOWN",
  "LEFT",
  "RIGHT",
  "PAGEUP",
  "PAGEDOWN"
]);

function createRepeatGuard({ maxRepeats = 2, windowMs = 15_000, now = () => Date.now() } = {}) {
  const history = [];

  function prune(ts) {
    while (history.length > 0 && ts - history[0].at > windowMs) {
      history.shift();
    }
  }

  function describe(action) {
    const sig = actionSignature(action);
    const click = action?.type === "click"
      ? { button: action.button, doubleClick: Boolean(action.doubleClick), x: action.x, y: action.y }
      : undefined;
    return { sig, click };
  }

  return Object.freeze({
    check(action) {
      if (!action || READ_ONLY_ACTION_TYPES.has(action.type) ||
          ["stop_conversation", "scroll", "scroll_window", "continuous_scroll", "annotate_screen"].includes(action.type) ||
          (action.type === "press_key" && REPEATABLE_KEY_ACTIONS.has(action.key))) {
        return { blocked: false };
      }
      const ts = now();
      prune(ts);
      const current = describe(action);
      const recent = history.filter((item) => !item.changed && isSameFailedAction(item, current));
      if (recent.length >= maxRepeats) {
        return {
          blocked: true,
          message: `Aynı adım (${action.type}) kısa sürede ${maxRepeats} kez sonuç vermeden tekrarlandı. Durumu yeniden incele veya farklı bir yöntem dene.`
        };
      }
      return { blocked: false };
    },
    record(action, { changed = true } = {}) {
      if (!action || READ_ONLY_ACTION_TYPES.has(action.type)) return;
      const ts = now();
      prune(ts);
      const desc = describe(action);
      history.push({ sig: desc.sig, click: desc.click, at: ts, changed: Boolean(changed) });
      if (history.length > 32) history.shift();
    },
    reset() {
      history.length = 0;
    }
  });
}

function summarizeAction(action) {
  if (!action) return "Bilinmeyen eylem";
  if (action.type === "run_command") return `${action.shell.toUpperCase()}: ${action.command}`;
  if (action.type === "manage_window") return `Pencere (${action.action}): ${action.target}`;
  if (action.type === "uia_action") return `UIA #${action.elementId} (${action.action}): ${action.target}`;
  if (action.type === "uia_find_and_act") return `UIA (${action.action}): ${action.query}`;
  if (action.type === "browser_tabs") return `Sekme (${action.action}): ${action.target}`;
  if (action.type === "system_control") return `Sistem (${action.action})`;
  if (action.type === "file_action") return action.action === "trash_all" ? `Toplu çöpe taşı: ${action.path}` : `Dosya (${action.action}): ${action.path}`;
  if (action.type === "scroll") {
    if (action.continuous === "stop") return "Sürekli kaydırmayı durdur";
    if (action.continuous === "start") return `Sürekli kaydır (${action.direction}, ${action.speed || "slow"})`;
    if (action.zoom) return `Yakınlaştır (${action.direction}): ${action.target}`;
    return `Kaydır (${action.direction}): ${action.target}`;
  }
  if (action.type === "observe_desktop") {
    return action.waitSeconds ? `Masaüstünü gözlemle (${action.waitSeconds} sn)` : "Masaüstünü gözlemle";
  }
  if (action.type === "scroll_window") return `Kaydır (${action.direction}): ${action.target}`;
  if (action.type === "continuous_scroll") return action.action === "stop" ? "Sürekli kaydırmayı durdur" : `Sürekli kaydır (${action.direction}, ${action.speed})`;
  if (action.type === "annotate_screen") return action.action === "clear" ? "Ekran işaretlerini temizle" : action.action === "remove" ? `İşareti sil (${action.id})` : `Ekran işaretle (${action.kind || action.action}): ${action.target}`;
  if (action.type === "click") return `Tıkla (${action.button}): ${action.target}`;
  if (action.type === "drag") return `Sürükle: ${action.target || "ekran"}`;
  if (action.type === "type_text") {
    const preview = String(action.text || "").replace(/\s+/g, " ").trim();
    const short = preview.length > 42 ? `${preview.slice(0, 39).trimEnd()}…` : preview;
    return `Yaz: “${short}”`;
  }
  if (action.type === "media_control") return `Medya (${action.action})`;
  if (action.type === "press_key") return `Tuş (${action.key}): ${action.target}`;
  if (action.type === "open_application") return `Uygulama aç: ${action.name}`;
  if (action.type === "open_url") return `Site aç: ${action.url}`;
  if (action.type === "mcp_list_tools") return `MCP araçları listele${action.server ? `: ${action.server}` : ""}`;
  if (action.type === "mcp_call_tool") return `MCP (${action.server}): ${action.tool}`;
  return `${action.type}: ${action.target || action.purpose || ""}`.trim();
}

function createApprovalGate({ onRequest = () => {}, onClear = () => {}, timeoutMs = 45_000 } = {}) {
  let pending;

  function clearPending(approved, reason, { superseded = false, targetChanged = false } = {}) {
    if (!pending) return false;
    const current = pending;
    pending = undefined;
    clearTimeout(current.timer);
    onClear({ requestId: current.requestId, approved, reason, superseded, targetChanged });
    current.resolve(approved);
    return true;
  }

  return Object.freeze({
    request({ action, reason, expectedHwnd = 0, expectedPid = 0 }) {
      const semanticKey = semanticActionKey(action);
      const safeExpectedHwnd = Number.isSafeInteger(expectedHwnd) && expectedHwnd > 0 ? expectedHwnd : 0;
      const safeExpectedPid = Number.isSafeInteger(expectedPid) && expectedPid > 0 ? expectedPid : 0;
      if (pending && (pending.semanticKey === semanticKey ||
          (pending.action?.type === "manage_window" && action?.type === "manage_window" &&
           pending.action.action === action.action &&
           safeExpectedHwnd > 0 && pending.expectedHwnd === safeExpectedHwnd))) {
        return pending.promise;
      }
      if (pending) {
        clearPending(false, "Yeni onay isteği geldi.", { superseded: true });
      }
      const requestId = randomUUID();
      const summary = summarizeAction(action);
      let resolvePending;
      const promise = new Promise((resolve) => {
        resolvePending = resolve;
      });
      const timer = setTimeout(() => {
        if (pending?.requestId === requestId) {
          clearPending(false, "Onay süresi doldu.");
        }
      }, timeoutMs);
      pending = { requestId, resolve: resolvePending, timer, action, reason, semanticKey, promise, expectedHwnd: safeExpectedHwnd, expectedPid: safeExpectedPid };
      onRequest({
        requestId,
        actionType: action.type,
        summary,
        purpose: action.purpose || "",
        reason: reason || "Bu işlem kullanıcı onayı gerektiriyor."
      });
      return promise;
    },
    respond(requestId, approved) {
      if (!pending || pending.requestId !== requestId) return false;
      return clearPending(Boolean(approved), approved ? "Onaylandı." : "Kullanıcı iptal etti.");
    },
    invalidateIfTargetChanged(currentHwnd, selfPid = 0, currentPid = 0) {
      if (!pending || !pending.expectedHwnd) return false;
      if (selfPid && currentPid && selfPid === currentPid) return false;
      if (pending.expectedPid && currentPid && currentPid === pending.expectedPid) return false;
      if (!Number.isSafeInteger(currentHwnd) || currentHwnd <= 0) return false;
      if (currentHwnd === pending.expectedHwnd) return false;
      return clearPending(false, "Hedef pencere değiştiği için bekleyen onay iptal edildi.", { targetChanged: true });
    },
    cancelAll(reason = "Oturum durduruldu.") {
      return clearPending(false, reason);
    },
    hasPending: () => Boolean(pending),
    pendingId: () => pending?.requestId,
    expectedHwnd: () => pending?.expectedHwnd || 0,
    expectedPid: () => pending?.expectedPid || 0
  });
}

module.exports = {
  EXECUTION_MODES,
  PHYSICAL_ACTION_TYPES,
  READ_ONLY_ACTION_TYPES,
  WINDOW_BOUND_ACTION_TYPES,
  actionSignature,
  checkModePolicy,
  classifyActionRisk,
  createApprovalGate,
  createRepeatGuard,
  isWindowBoundAction,
  normalizeActionTarget,
  normalizeFilePath,
  normalizeExecutionMode,
  requiresLocalApproval,
  semanticActionKey,
  summarizeAction
};
