const { foldTr } = require("./tr-text.cjs");

const DOCUMENT_EDITOR_RE = /\b(?:winword|word|wordpad|soffice(?:\.bin)?|libreoffice|openoffice|writer)\b/iu;
const NATIVE_WINDOWS_APP_RE = /\b(?:winword|excel|powerpnt|onenote|outlook|photos|microsoft\.photos|paint|mspaint|notepad|wordpad|explorer|systemsettings|calculator|calc|applicationframehost|snippingtool|screenclippinghost|taskmgr|mmc|regedit|control|windowsterminal|powershell|cmd)\b/iu;

const CURSOR_REQUIRED_HINT_RE = /\b(?:imle[çc](?:le|in|imin)?|fare(?:m|min|mle)?|cursor|se[çc]ti[ğg]i[mn]\s+yer|g[öo]sterdi[ğg]i[mn]\s+yer|(?:kast[ıi]m|bak)\s+(?:[şs]uras[ıi]|buras[ıi]|oras[ıi])|canvas|oyun|game|harita|map|slider|kayd[ıi]r[ıi]c[ıi]|s[üu]r[üu]kle|drag|çizim|cizim|paint\s+tuval)\b/iu;
const POSITIONAL_CLICK_RE = /^(?:ekran|bo[şs]\s+alan|bir\s+alt[ıi]|bir\s+[üu]st|biraz|yukar[ıi]|a[şs]a[ğg][ıi]|sol|sa[ğg]|orta|pencere|alan|nokta|buraya|oraya|[şs]uras[ıi]|[şs]una|buna|ona)$/iu;
const ICON_ONLY_HINT_RE = /\b(?:simge(?:si|sine|ye)?|ikon(?:u|una)?|icon|avatar|profil\s+foto|logo|kapak|yuvarlak|daire)\b/iu;

const DOC_FORMAT_SHORTCUT_RULES = Object.freeze([
  { re: /\b(?:sola\s+(?:yasla|hizala|al)|align\s+left)\b/u, key: "CTRL+L", label: "Sola hizala (Ctrl+L)" },
  { re: /\b(?:ortala|ortaya\s+(?:hizala|al)|align\s+center|center\s+text)\b/u, key: "CTRL+E", label: "Ortala (Ctrl+E)" },
  { re: /\b(?:sa[ğg]a\s+(?:yasla|hizala|al)|align\s+right)\b/u, key: "CTRL+R", label: "Sağa hizala (Ctrl+R)" },
  { re: /\b(?:iki\s+yana\s+(?:yasla|hizala)|justify)\b/u, key: "CTRL+J", label: "İki yana yasla (Ctrl+J)" },
  { re: /\b(?:kal[ıi]n\s*(?:yap|olsun)?|bold)\b/u, key: "CTRL+B", label: "Kalın (Ctrl+B)" },
  { re: /\b(?:italik\s*(?:yap|olsun)?|e[ğg]ik\s*(?:yap|olsun)?|italic)\b/u, key: "CTRL+I", label: "İtalik (Ctrl+I)" },
  { re: /\b(?:alt[ıi]\s*[çc]izili|alt[ıi]n[ıi]\s*[çc]iz|underline)\b/u, key: "CTRL+U", label: "Altı çizili (Ctrl+U)" },
  { re: /\b(?:t[üu]m[üu]n[üu]\s+se[çc]|hepsini\s+se[çc]|select\s+all)\b/u, key: "CTRL+A", label: "Tümünü seç (Ctrl+A)" },
  { re: /\b(?:geri\s+al|undo)\b/u, key: "CTRL+Z", label: "Geri al (Ctrl+Z)" },
  { re: /\b(?:yinele|ileri\s+al|redo)\b/u, key: "CTRL+Y", label: "Yinele (Ctrl+Y)" }
]);

const BACKGROUND_API_TYPES = new Set([
  "run_command",
  "list_windows",
  "manage_window",
  "clipboard_action",
  "open_application",
  "open_url",
  "system_control",
  "browser_tabs",
  "media_control",
  "file_action",
  "inspect_window",
  "inspect_region",
  "annotate_screen",
  "remember_context",
  "delegate_planner",
  "mcp_list_tools",
  "mcp_call_tool",
  "observe_desktop",
  "observe",
  "wait",
  "ask_choice",
  "stop_conversation"
]);

function isDocumentEditorWindow(activeWindow) {
  if (!activeWindow || typeof activeWindow !== "object") return false;
  const hay = `${activeWindow.processName || ""} ${activeWindow.title || ""}`;
  return DOCUMENT_EDITOR_RE.test(hay);
}

function isNativeWindowsApp(activeWindow) {
  if (!activeWindow || typeof activeWindow !== "object") return false;
  const hay = `${activeWindow.processName || ""} ${activeWindow.title || ""}`;
  return NATIVE_WINDOWS_APP_RE.test(hay);
}

function matchDocumentShortcut(text) {
  if (!text || typeof text !== "string") return null;
  const folded = foldTr(text);
  for (const rule of DOC_FORMAT_SHORTCUT_RULES) {
    if (rule.re.test(folded)) {
      return { key: rule.key, label: rule.label };
    }
  }
  return null;
}

function selectExecutionStrategy({
  action,
  activeWindow = null,
  executionMode = "auto",
  hasUiaFindAct = false,
  hasUiaLocate = false,
  needsPreflight = false
} = {}) {
  if (!action || typeof action !== "object") {
    return { strategy: "cursor_direct", reason: "Geçersiz eylem", allowCursorFallback: false, latencyClass: "visual" };
  }

  if (BACKGROUND_API_TYPES.has(action.type) || (action.type === "scroll" && action.zoom !== true)) {
    return { strategy: "background_api", reason: "Doğrudan arka plan aracı", allowCursorFallback: false, latencyClass: "instant" };
  }

  if (action.type === "uia_action" || action.type === "uia_find_and_act") {
    const canFallback = executionMode !== "background" && executionMode !== "guide";
    return {
      strategy: "background_uia",
      reason: isNativeWindowsApp(activeWindow) ? "Yerel Windows UIA deseni öncelikli" : "UIA öğe hedefleme öncelikli",
      allowCursorFallback: canFallback,
      latencyClass: "fast"
    };
  }

  if (action.type === "click") {
    const allowCursorFallback = executionMode !== "background" && executionMode !== "guide";
    const target = String(action.target || "").trim();
    const purpose = String(action.purpose || "").trim();
    const combined = `${target} ${purpose}`;

    if (action.atCursor === true || CURSOR_REQUIRED_HINT_RE.test(combined)) {
      return { strategy: "cursor_direct", reason: "İmleç veya görsel/tuval konumu gerekiyor", allowCursorFallback: true, latencyClass: "visual" };
    }
    if (action.button && action.button !== "left") {
      return { strategy: "cursor_direct", reason: "Sağ/orta tık fiziksel imleç gerektiriyor", allowCursorFallback: true, latencyClass: "visual" };
    }
    if (isDocumentEditorWindow(activeWindow)) {
      const explicitRibbonClick = /\b(?:şerit|serit|men[üu]|ribbon|paragraf|d[üu][ğg]me|buton|se[çc]ili\s+mi|kontrol|yeniden|tekrar)\b/iu.test(combined);
      const shortcut = !explicitRibbonClick ? matchDocumentShortcut(combined) : null;
      if (shortcut) {
        return {
          strategy: "background_shortcut",
          reason: `Belge düzenleyicide kısayol ile hatasız işlem (${shortcut.key})`,
          preferredAction: {
            type: "press_key",
            key: shortcut.key,
            repeat: 1,
            target: target || shortcut.label,
            purpose: purpose || shortcut.label
          },
          allowCursorFallback: false,
          latencyClass: "instant"
        };
      }
    }
    if (executionMode === "drive") {
      return { strategy: "cursor_direct", reason: "Etkileşimli (drive) mod açık", allowCursorFallback: true, latencyClass: "visual" };
    }
    if (needsPreflight) {
      return {
        strategy: hasUiaLocate ? "cursor_snap" : "cursor_direct",
        reason: "Ön doğrulamalı riskli hedef: doğrulanmış koordinata hizalı tıkla",
        allowCursorFallback: true,
        latencyClass: "visual"
      };
    }
    if (POSITIONAL_CLICK_RE.test(target) || ICON_ONLY_HINT_RE.test(combined)) {
      return {
        strategy: hasUiaLocate ? "cursor_snap" : "cursor_direct",
        reason: "Konumsal veya salt simge hedefi",
        allowCursorFallback: true,
        latencyClass: "visual"
      };
    }
    if (hasUiaFindAct && target.length >= 2 && target.length <= 90) {
      return {
        strategy: "background_uia",
        reason: isNativeWindowsApp(activeWindow)
          ? "Windows uygulaması: önce arka plan UIA dene"
          : "Etiketli hedef: önce arka plan UIA dene",
        allowCursorFallback,
        latencyClass: "fast"
      };
    }
    return {
      strategy: hasUiaLocate ? "cursor_snap" : "cursor_direct",
      reason: "UIA hedefleme kullanılamıyor, koordinata hizalı tıkla",
      allowCursorFallback: true,
      latencyClass: "visual"
    };
  }

  if (action.type === "press_key" || action.type === "type_text") {
    return {
      strategy: "background_shortcut",
      reason: "Doğrudan klavye olayı imleçten daha hızlı ve kararlı",
      allowCursorFallback: false,
      latencyClass: "instant"
    };
  }

  return {
    strategy: "cursor_direct",
    reason: "Fiziksel giriş gerekiyor (sürükleme/yakınlaştırma)",
    allowCursorFallback: true,
    latencyClass: "visual"
  };
}

module.exports = {
  isDocumentEditorWindow,
  isNativeWindowsApp,
  matchDocumentShortcut,
  selectExecutionStrategy
};
