const { randomUUID } = require("node:crypto");
const { foldTr } = require("./local-intent.cjs");

const EXECUTION_MODES = Object.freeze(["auto", "background", "drive", "guide"]);

const PHYSICAL_ACTION_TYPES = new Set([
  "click",
  "drag",
  "type_text",
  "press_key",
  "scroll"
]);

const READ_ONLY_ACTION_TYPES = new Set([
  "observe",
  "wait",
  "list_windows",
  "inspect_window",
  "inspect_region"
]);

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

  if (mode === "background" && PHYSICAL_ACTION_TYPES.has(action.type)) {
    return {
      allowed: false,
      dryRun: false,
      message: "Arka Plan modu açık: fare ve klavye ele geçirilmez. İşi run_command, inspect_window/uia_action veya pencere araçlarıyla çöz; fiziksel tıklama şartsa kullanıcıdan Etkileşimli (Drive) moda geçmesini iste."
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
    case "scroll": return `scroll:${action.direction}:${action.ticks}`;
    case "uia_action": return `uia:${action.elementId}:${action.action}:${action.text || action.direction || ""}`;
    case "uia_find_and_act": return `uia_find:${action.query}:${action.action}:${action.text || action.direction || ""}`;
    case "browser_tabs": return `tabs:${action.action}:${action.index ?? ""}:${action.query || ""}`;
    case "system_control": return `sys:${action.action}:${action.value ?? action.delta ?? action.mute ?? ""}`;
    case "file_action": return `file:${action.action}:${action.path}`;
    case "scroll_window": return `scrollw:${action.direction}:${action.steps}:${action.mode}`;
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
          ["stop_conversation", "scroll", "scroll_window"].includes(action.type)) {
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
  if (action.type === "file_action") return `Dosya (${action.action}): ${action.path}`;
  if (action.type === "scroll_window") return `Kaydır (${action.direction}): ${action.target}`;
  if (action.type === "click") return `Tıkla (${action.button}): ${action.target}`;
  if (action.type === "press_key") return `Tuş (${action.key}): ${action.target}`;
  if (action.type === "open_application") return `Uygulama aç: ${action.name}`;
  if (action.type === "open_url") return `Site aç: ${action.url}`;
  return `${action.type}: ${action.target || action.purpose || ""}`.trim();
}

function createApprovalGate({ onRequest = () => {}, onClear = () => {}, timeoutMs = 45_000 } = {}) {
  let pending;

  function clearPending(approved, reason) {
    if (!pending) return false;
    const current = pending;
    pending = undefined;
    clearTimeout(current.timer);
    onClear({ requestId: current.requestId, approved, reason });
    current.resolve(approved);
    return true;
  }

  return Object.freeze({
    request({ action, reason }) {
      const semanticKey = semanticActionKey(action);
      if (pending && pending.semanticKey === semanticKey) {
        return pending.promise;
      }
      if (pending) {
        clearPending(false, "Yeni onay isteği geldi.");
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
      pending = { requestId, resolve: resolvePending, timer, action, reason, semanticKey, promise };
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
    cancelAll(reason = "Oturum durduruldu.") {
      return clearPending(false, reason);
    },
    hasPending: () => Boolean(pending),
    pendingId: () => pending?.requestId
  });
}

module.exports = {
  EXECUTION_MODES,
  PHYSICAL_ACTION_TYPES,
  READ_ONLY_ACTION_TYPES,
  actionSignature,
  checkModePolicy,
  createApprovalGate,
  createRepeatGuard,
  normalizeActionTarget,
  normalizeFilePath,
  normalizeExecutionMode,
  semanticActionKey,
  summarizeAction
};
