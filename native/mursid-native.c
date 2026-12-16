#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <ole2.h>
#include <oleauto.h>
#include <uiautomation.h>
#include <mmdeviceapi.h>
#include <endpointvolume.h>
#include <shellscalingapi.h>
#include <wincodec.h>
#include <d3d11.h>
#include <dxgi1_2.h>
#include <psapi.h>
#include <io.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <ctype.h>
#include <stdarg.h>

#define MURSID_INPUT_TAG ((ULONG_PTR)0x4D555253u)
#define MAX_UIA_ELEMENTS 200
#define MAX_LINE_BYTES (1024 * 1024)
#ifndef PW_RENDERFULLCONTENT
#define PW_RENDERFULLCONTENT 0x00000002
#endif
#ifndef DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
#define DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 ((HANDLE)-4)
#endif

static CRITICAL_SECTION g_out_lock;
static volatile LONG g_guard_armed = 0;
static volatile LONG g_guard_triggered = 0;
static volatile LONG g_guard_anchor_set = 0;
static POINT g_guard_anchor = {0, 0};
static volatile LONG g_esc_down = 0;
static DWORD g_last_esc_tick = 0;
static DWORD g_hook_thread_id = 0;
static HANDLE g_hook_thread = NULL;

static IUIAutomation *g_uia = NULL;
static IWICImagingFactory *g_wic = NULL;
static IUIAutomationCondition *g_interactive_cond = NULL;
static IUIAutomationCondition *g_tab_cond = NULL;
static IUIAutomationCondition *g_tab_container_cond = NULL;
static IUIAutomationCondition *g_scroll_cond = NULL;
static IUIAutomationCacheRequest *g_uia_tree_cache = NULL;
static IUIAutomationCacheRequest *g_uia_find_cache = NULL;
static IUIAutomationCacheRequest *g_uia_tab_cache = NULL;
static IUIAutomationCacheRequest *g_uia_scroll_cache = NULL;

static HDC g_cap_dc = NULL;
static HBITMAP g_cap_hbm = NULL;
static HGDIOBJ g_cap_old = NULL;
static void *g_cap_bits = NULL;
static int g_cap_w = 0;
static int g_cap_h = 0;

static const GUID MURSID_CLSID_MMDeviceEnumerator =
  {0xBCDE0395, 0xE52F, 0x467C, {0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E}};
static const GUID MURSID_IID_IMMDeviceEnumerator =
  {0xA95664D2, 0x9614, 0x4F35, {0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6}};
static const GUID MURSID_IID_IAudioEndpointVolume =
  {0x5CDF2C82, 0x841E, 0x4546, {0x97, 0x22, 0x0C, 0xF7, 0x40, 0x78, 0x22, 0x9A}};

static wchar_t fold_tr_wchar(wchar_t c) {
  switch (c) {
    case L'\u0130': case L'\u0131': case L'I': case L'i': return L'i';
    case L'\u015E': case L'\u015F': return L's';
    case L'\u011E': case L'\u011F': return L'g';
    case L'\u00DC': case L'\u00FC': return L'u';
    case L'\u00D6': case L'\u00F6': return L'o';
    case L'\u00C7': case L'\u00E7': return L'c';
    default:
      if (c >= L'A' && c <= L'Z') return (wchar_t)(c + (L'a' - L'A'));
      return c;
  }
}

static void fold_wstr_buf(const wchar_t *src, wchar_t *dst, size_t cap) {
  size_t i = 0;
  if (src) {
    for (; src[i] && i + 1 < cap; ++i) dst[i] = fold_tr_wchar(src[i]);
  }
  dst[i] = L'\0';
}

static int wstr_match_score(const wchar_t *haystack, const wchar_t *folded_needle) {
  if (!folded_needle || !folded_needle[0]) return 1;
  if (!haystack || !haystack[0]) return 0;
  wchar_t fh[512];
  fold_wstr_buf(haystack, fh, 512);
  if (wcscmp(fh, folded_needle) == 0) return 100;
  size_t nlen = wcslen(folded_needle);
  if (wcsncmp(fh, folded_needle, nlen) == 0) return 70;
  if (wcsstr(fh, folded_needle) != NULL) return 40;
  return 0;
}

typedef struct {
  int id;
  IUIAutomationElement *elem;
  int is_password;
} UiaEntry;

static UiaEntry g_uia_table[MAX_UIA_ELEMENTS];
static int g_uia_count = 0;

/* --- Dynamic string buffer for JSON responses --- */
typedef struct {
  char *data;
  size_t len;
  size_t cap;
} StrBuf;

static void sb_init(StrBuf *sb, size_t cap) {
  sb->cap = cap < 256 ? 256 : cap;
  sb->data = (char *)malloc(sb->cap);
  sb->len = 0;
  if (sb->data) sb->data[0] = '\0';
}

static void sb_free(StrBuf *sb) {
  free(sb->data);
  sb->data = NULL;
  sb->len = sb->cap = 0;
}

static void sb_reserve(StrBuf *sb, size_t extra) {
  if (sb->len + extra + 1 <= sb->cap) return;
  size_t next = sb->cap * 2;
  while (next < sb->len + extra + 1) next *= 2;
  char *p = (char *)realloc(sb->data, next);
  if (!p) return;
  sb->data = p;
  sb->cap = next;
}

static void sb_append_n(StrBuf *sb, const char *s, size_t n) {
  sb_reserve(sb, n);
  if (!sb->data) return;
  memcpy(sb->data + sb->len, s, n);
  sb->len += n;
  sb->data[sb->len] = '\0';
}

static void sb_append(StrBuf *sb, const char *s) {
  sb_append_n(sb, s, strlen(s));
}

static void sb_printf(StrBuf *sb, const char *fmt, ...) {
  char tmp[1024];
  va_list ap;
  va_start(ap, fmt);
  int n = vsnprintf(tmp, sizeof(tmp), fmt, ap);
  va_end(ap);
  if (n > 0) sb_append_n(sb, tmp, (size_t)(n < (int)sizeof(tmp) ? n : (int)sizeof(tmp) - 1));
}

static void sb_json_str_utf8(StrBuf *sb, const char *s) {
  sb_append_n(sb, "\"", 1);
  if (s) {
    for (const unsigned char *p = (const unsigned char *)s; *p; ++p) {
      unsigned char c = *p;
      if (c == '"') sb_append_n(sb, "\\\"", 2);
      else if (c == '\\') sb_append_n(sb, "\\\\", 2);
      else if (c == '\b') sb_append_n(sb, "\\b", 2);
      else if (c == '\f') sb_append_n(sb, "\\f", 2);
      else if (c == '\n') sb_append_n(sb, "\\n", 2);
      else if (c == '\r') sb_append_n(sb, "\\r", 2);
      else if (c == '\t') sb_append_n(sb, "\\t", 2);
      else if (c < 0x20) sb_printf(sb, "\\u%04x", (unsigned)c);
      else sb_append_n(sb, (const char *)p, 1);
    }
  }
  sb_append_n(sb, "\"", 1);
}

static char *wide_to_utf8(const wchar_t *ws) {
  if (!ws || !ws[0]) {
    char *empty = (char *)malloc(1);
    if (empty) empty[0] = '\0';
    return empty;
  }
  int need = WideCharToMultiByte(CP_UTF8, 0, ws, -1, NULL, 0, NULL, NULL);
  if (need <= 0) {
    char *empty = (char *)malloc(1);
    if (empty) empty[0] = '\0';
    return empty;
  }
  char *out = (char *)malloc((size_t)need);
  if (!out) return NULL;
  WideCharToMultiByte(CP_UTF8, 0, ws, -1, out, need, NULL, NULL);
  return out;
}

static wchar_t *utf8_to_wide(const char *s) {
  if (!s || !s[0]) {
    wchar_t *empty = (wchar_t *)malloc(sizeof(wchar_t));
    if (empty) empty[0] = L'\0';
    return empty;
  }
  int need = MultiByteToWideChar(CP_UTF8, 0, s, -1, NULL, 0);
  if (need <= 0) {
    wchar_t *empty = (wchar_t *)malloc(sizeof(wchar_t));
    if (empty) empty[0] = L'\0';
    return empty;
  }
  wchar_t *out = (wchar_t *)malloc((size_t)need * sizeof(wchar_t));
  if (!out) return NULL;
  MultiByteToWideChar(CP_UTF8, 0, s, -1, out, need);
  return out;
}

static void sb_json_wstr(StrBuf *sb, const wchar_t *ws, size_t max_chars) {
  char *u = wide_to_utf8(ws);
  if (!u) {
    sb_append(sb, "\"\"");
    return;
  }
  if (max_chars > 0 && strlen(u) > max_chars) {
    size_t cut = max_chars;
    while (cut > 0 && (((unsigned char)u[cut]) & 0xC0) == 0x80) cut--;
    u[cut] = '\0';
  }
  sb_json_str_utf8(sb, u);
  free(u);
}

static void emit_line(const char *line) {
  EnterCriticalSection(&g_out_lock);
  fwrite(line, 1, strlen(line), stdout);
  fputc('\n', stdout);
  fflush(stdout);
  LeaveCriticalSection(&g_out_lock);
}

static void emit_error(long long id, const char *msg) {
  StrBuf sb;
  sb_init(&sb, 256);
  sb_printf(&sb, "{\"id\":%lld,\"ok\":false,\"error\":", id);
  sb_json_str_utf8(&sb, msg);
  sb_append(&sb, "}");
  emit_line(sb.data);
  sb_free(&sb);
}

static void emit_ok(long long id, const char *result_json) {
  StrBuf sb;
  sb_init(&sb, strlen(result_json) + 64);
  sb_printf(&sb, "{\"id\":%lld,\"ok\":true,\"result\":", id);
  sb_append(&sb, result_json);
  sb_append(&sb, "}");
  emit_line(sb.data);
  sb_free(&sb);
}

/* --- Minimal safe flat JSON field extractor for NDJSON requests --- */
static const char *find_json_key(const char *json, const char *key) {
  size_t klen = strlen(key);
  const char *p = json;
  int in_str = 0;
  int depth = 0;
  while (*p) {
    if (!in_str) {
      if (*p == '{') depth++;
      else if (*p == '}') depth--;
      else if (*p == '"') {
        if (depth == 1 && strncmp(p + 1, key, klen) == 0 && p[1 + klen] == '"') {
          const char *q = p + 2 + klen;
          while (*q && isspace((unsigned char)*q)) q++;
          if (*q == ':') {
            q++;
            while (*q && isspace((unsigned char)*q)) q++;
            return q;
          }
        }
        in_str = 1;
      }
    } else {
      if (*p == '\\' && p[1]) p++;
      else if (*p == '"') in_str = 0;
    }
    p++;
  }
  return NULL;
}

static int json_get_i64(const char *json, const char *key, long long *out) {
  const char *v = find_json_key(json, key);
  if (!v) return 0;
  if (*v != '-' && !isdigit((unsigned char)*v)) return 0;
  char *end = NULL;
  *out = strtoll(v, &end, 10);
  return end != v;
}

static int json_get_bool_or_i64(const char *json, const char *key, long long *out) {
  const char *v = find_json_key(json, key);
  if (!v) return 0;
  if (strncmp(v, "true", 4) == 0) { *out = 1; return 1; }
  if (strncmp(v, "false", 5) == 0) { *out = 0; return 1; }
  if (*v != '-' && !isdigit((unsigned char)*v)) return 0;
  char *end = NULL;
  *out = strtoll(v, &end, 10);
  return end != v;
}

static int hex_val(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
  if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
  return -1;
}

static void sb_append_utf8_cp(StrBuf *sb, uint32_t cp) {
  char buf[4];
  if (cp <= 0x7F) {
    buf[0] = (char)cp;
    sb_append_n(sb, buf, 1);
  } else if (cp <= 0x7FF) {
    buf[0] = (char)(0xC0 | (cp >> 6));
    buf[1] = (char)(0x80 | (cp & 0x3F));
    sb_append_n(sb, buf, 2);
  } else if (cp <= 0xFFFF) {
    buf[0] = (char)(0xE0 | (cp >> 12));
    buf[1] = (char)(0x80 | ((cp >> 6) & 0x3F));
    buf[2] = (char)(0x80 | (cp & 0x3F));
    sb_append_n(sb, buf, 3);
  } else if (cp <= 0x10FFFF) {
    buf[0] = (char)(0xF0 | (cp >> 18));
    buf[1] = (char)(0x80 | ((cp >> 12) & 0x3F));
    buf[2] = (char)(0x80 | ((cp >> 6) & 0x3F));
    buf[3] = (char)(0x80 | (cp & 0x3F));
    sb_append_n(sb, buf, 4);
  }
}

static char *json_get_str(const char *json, const char *key) {
  const char *v = find_json_key(json, key);
  if (!v || *v != '"') return NULL;
  v++;
  StrBuf sb;
  sb_init(&sb, 128);
  while (*v && *v != '"') {
    if (*v == '\\' && v[1]) {
      v++;
      switch (*v) {
        case '"': sb_append_n(&sb, "\"", 1); break;
        case '\\': sb_append_n(&sb, "\\", 1); break;
        case '/': sb_append_n(&sb, "/", 1); break;
        case 'b': sb_append_n(&sb, "\b", 1); break;
        case 'f': sb_append_n(&sb, "\f", 1); break;
        case 'n': sb_append_n(&sb, "\n", 1); break;
        case 'r': sb_append_n(&sb, "\r", 1); break;
        case 't': sb_append_n(&sb, "\t", 1); break;
        case 'u': {
          int h1 = hex_val(v[1]), h2 = hex_val(v[2]), h3 = hex_val(v[3]), h4 = hex_val(v[4]);
          if (h1 >= 0 && h2 >= 0 && h3 >= 0 && h4 >= 0) {
            uint32_t cp = (uint32_t)((h1 << 12) | (h2 << 8) | (h3 << 4) | h4);
            v += 4;
            if (cp >= 0xD800 && cp <= 0xDBFF && v[1] == '\\' && v[2] == 'u') {
              int l1 = hex_val(v[3]), l2 = hex_val(v[4]), l3 = hex_val(v[5]), l4 = hex_val(v[6]);
              if (l1 >= 0 && l2 >= 0 && l3 >= 0 && l4 >= 0) {
                uint32_t low = (uint32_t)((l1 << 12) | (l2 << 8) | (l3 << 4) | l4);
                if (low >= 0xDC00 && low <= 0xDFFF) {
                  cp = 0x10000 + (((cp - 0xD800) << 10) | (low - 0xDC00));
                  v += 6;
                }
              }
            }
            sb_append_utf8_cp(&sb, cp);
          }
          break;
        }
        default: sb_append_n(&sb, v, 1); break;
      }
      v++;
    } else {
      sb_append_n(&sb, v, 1);
      v++;
    }
  }
  return sb.data;
}

/* --- DPI awareness --- */
static void enable_dpi_awareness(void) {
  HMODULE u32 = GetModuleHandleW(L"user32.dll");
  if (u32) {
    typedef HANDLE (WINAPI *SetCtxFn)(HANDLE);
    SetCtxFn fn = (SetCtxFn)GetProcAddress(u32, "SetProcessDpiAwarenessContext");
    if (fn && fn(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) return;
  }
  SetProcessDpiAwareness(PROCESS_PER_MONITOR_DPI_AWARE);
}

/* --- Low-level input hooks (Takeover guard + Double-ESC emergency stop) --- */
static LRESULT CALLBACK mouse_hook_proc(int code, WPARAM wParam, LPARAM lParam) {
  if (code == HC_ACTION && InterlockedCompareExchange(&g_guard_armed, 0, 0) == 1) {
    MSLLHOOKSTRUCT *ms = (MSLLHOOKSTRUCT *)lParam;
    if (ms && ms->dwExtraInfo != MURSID_INPUT_TAG && !(ms->flags & LLMHF_INJECTED)) {
      int trigger = 0;
      if (wParam == WM_LBUTTONDOWN || wParam == WM_RBUTTONDOWN || wParam == WM_MBUTTONDOWN || wParam == WM_MOUSEWHEEL) {
        trigger = 1;
      } else if (wParam == WM_MOUSEMOVE) {
        if (InterlockedCompareExchange(&g_guard_anchor_set, 1, 0) == 0) {
          g_guard_anchor = ms->pt;
        } else {
          long dx = ms->pt.x - g_guard_anchor.x;
          long dy = ms->pt.y - g_guard_anchor.y;
          if (dx * dx + dy * dy >= 144) trigger = 1;
        }
      }
      if (trigger && InterlockedCompareExchange(&g_guard_triggered, 1, 0) == 0) {
        InterlockedExchange(&g_guard_armed, 0);
        emit_line("{\"event\":\"user_takeover\",\"reason\":\"mouse\"}");
      }
    }
  }
  return CallNextHookEx(NULL, code, wParam, lParam);
}

static LRESULT CALLBACK kbd_hook_proc(int code, WPARAM wParam, LPARAM lParam) {
  if (code == HC_ACTION) {
    KBDLLHOOKSTRUCT *kb = (KBDLLHOOKSTRUCT *)lParam;
    if (kb && kb->dwExtraInfo != MURSID_INPUT_TAG && !(kb->flags & LLKHF_INJECTED)) {
      if (wParam == WM_KEYUP || wParam == WM_SYSKEYUP) {
        if (kb->vkCode == VK_ESCAPE) InterlockedExchange(&g_esc_down, 0);
      } else if (wParam == WM_KEYDOWN || wParam == WM_SYSKEYDOWN) {
        if (kb->vkCode == VK_ESCAPE) {
          if (InterlockedExchange(&g_esc_down, 1) == 0) {
            DWORD now = GetTickCount();
            if (g_last_esc_tick != 0 && (now - g_last_esc_tick) <= 450) {
              g_last_esc_tick = 0;
              InterlockedExchange(&g_guard_armed, 0);
              emit_line("{\"event\":\"emergency_stop\",\"reason\":\"double_escape\"}");
            } else {
              g_last_esc_tick = now;
            }
          }
        } else if (InterlockedCompareExchange(&g_guard_armed, 0, 0) == 1) {
          if (InterlockedCompareExchange(&g_guard_triggered, 1, 0) == 0) {
            InterlockedExchange(&g_guard_armed, 0);
            emit_line("{\"event\":\"user_takeover\",\"reason\":\"keyboard\"}");
          }
        }
      }
    }
  }
  return CallNextHookEx(NULL, code, wParam, lParam);
}

static DWORD WINAPI hook_thread_main(LPVOID param) {
  (void)param;
  HHOOK mh = SetWindowsHookExW(WH_MOUSE_LL, mouse_hook_proc, NULL, 0);
  HHOOK kh = SetWindowsHookExW(WH_KEYBOARD_LL, kbd_hook_proc, NULL, 0);
  MSG msg;
  while (GetMessageW(&msg, NULL, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }
  if (mh) UnhookWindowsHookEx(mh);
  if (kh) UnhookWindowsHookEx(kh);
  return 0;
}

/* --- Monitors --- */
typedef struct {
  StrBuf *sb;
  int count;
} MonCtx;

static BOOL CALLBACK enum_monitor_cb(HMONITOR hmon, HDC hdc, LPRECT lprc, LPARAM data) {
  (void)hdc; (void)lprc;
  MonCtx *ctx = (MonCtx *)data;
  MONITORINFOEXW mi;
  ZeroMemory(&mi, sizeof(mi));
  mi.cbSize = sizeof(mi);
  if (!GetMonitorInfoW(hmon, (MONITORINFO *)&mi)) return TRUE;
  UINT dpiX = 96, dpiY = 96;
  GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &dpiX, &dpiY);
  if (ctx->count > 0) sb_append(ctx->sb, ",");
  sb_printf(ctx->sb,
    "{\"index\":%d,\"primary\":%s,\"x\":%ld,\"y\":%ld,\"width\":%ld,\"height\":%ld,"
    "\"workX\":%ld,\"workY\":%ld,\"workWidth\":%ld,\"workHeight\":%ld,\"dpi\":%u}",
    ctx->count,
    (mi.dwFlags & MONITORINFOF_PRIMARY) ? "true" : "false",
    mi.rcMonitor.left, mi.rcMonitor.top,
    mi.rcMonitor.right - mi.rcMonitor.left, mi.rcMonitor.bottom - mi.rcMonitor.top,
    mi.rcWork.left, mi.rcWork.top,
    mi.rcWork.right - mi.rcWork.left, mi.rcWork.bottom - mi.rcWork.top,
    dpiX);
  ctx->count++;
  return TRUE;
}

static void handle_monitors(long long id) {
  StrBuf sb;
  sb_init(&sb, 1024);
  sb_printf(&sb,
    "{\"virtual\":{\"x\":%d,\"y\":%d,\"width\":%d,\"height\":%d},\"monitors\":[",
    GetSystemMetrics(SM_XVIRTUALSCREEN),
    GetSystemMetrics(SM_YVIRTUALSCREEN),
    GetSystemMetrics(SM_CXVIRTUALSCREEN),
    GetSystemMetrics(SM_CYVIRTUALSCREEN));
  MonCtx ctx = {&sb, 0};
  EnumDisplayMonitors(NULL, NULL, enum_monitor_cb, (LPARAM)&ctx);
  sb_append(&sb, "]}");
  emit_ok(id, sb.data);
  sb_free(&sb);
}

/* --- Windows enumeration & management --- */
typedef struct {
  StrBuf *sb;
  int count;
  DWORD exclude_pid;
  HWND fg;
} WinCtx;

static void get_process_name(DWORD pid, wchar_t *out, DWORD out_len) {
  out[0] = L'\0';
  HANDLE hp = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!hp) return;
  DWORD sz = out_len;
  if (QueryFullProcessImageNameW(hp, 0, out, &sz)) {
    wchar_t *slash = wcsrchr(out, L'\\');
    if (slash) memmove(out, slash + 1, (wcslen(slash + 1) + 1) * sizeof(wchar_t));
    wchar_t *dot = wcsrchr(out, L'.');
    if (dot && _wcsicmp(dot, L".exe") == 0) *dot = L'\0';
  }
  CloseHandle(hp);
}

static HWND resolve_target_hwnd(long long hwnd_val, DWORD exclude_pid) {
  if (hwnd_val > 0) {
    HWND h = (HWND)(intptr_t)hwnd_val;
    return IsWindow(h) ? h : NULL;
  }
  HWND fg = GetForegroundWindow();
  DWORD self_pid = GetCurrentProcessId();
  if (fg && IsWindow(fg)) {
    DWORD fg_pid = 0;
    GetWindowThreadProcessId(fg, &fg_pid);
    if (fg_pid != 0 && fg_pid != self_pid && (exclude_pid == 0 || fg_pid != exclude_pid)) {
      return fg;
    }
  }
  HWND walk = fg ? GetWindow(fg, GW_HWNDNEXT) : GetTopWindow(NULL);
  while (walk) {
    if (IsWindowVisible(walk) && !IsIconic(walk) && GetWindowTextLengthW(walk) > 0) {
      DWORD pid = 0;
      GetWindowThreadProcessId(walk, &pid);
      if (pid != 0 && pid != self_pid && (exclude_pid == 0 || pid != exclude_pid)) {
        RECT r = {0, 0, 0, 0};
        if (GetWindowRect(walk, &r) && (r.right - r.left) > 40 && (r.bottom - r.top) > 40) {
          return walk;
        }
      }
    }
    walk = GetWindow(walk, GW_HWNDNEXT);
  }
  return (fg && IsWindow(fg)) ? fg : NULL;
}

static void append_active_window_json_ex(StrBuf *sb, DWORD exclude_pid) {
  HWND fg = resolve_target_hwnd(0, exclude_pid);
  if (!fg || !IsWindow(fg)) return;
  DWORD pid = 0;
  GetWindowThreadProcessId(fg, &pid);
  wchar_t pname[260] = {0};
  wchar_t title[256] = {0};
  get_process_name(pid, pname, 260);
  GetWindowTextW(fg, title, 256);
  sb_printf(sb, ",\"activeWindow\":{\"hwnd\":%lld,\"processName\":", (long long)(intptr_t)fg);
  sb_json_wstr(sb, pname, 128);
  sb_append(sb, ",\"title\":");
  sb_json_wstr(sb, title, 200);
  sb_append(sb, "}");
}

static void append_active_window_json(StrBuf *sb) {
  append_active_window_json_ex(sb, 0);
}

static BOOL CALLBACK enum_windows_cb(HWND hwnd, LPARAM data) {
  WinCtx *ctx = (WinCtx *)data;
  if (!IsWindowVisible(hwnd)) return TRUE;
  int len = GetWindowTextLengthW(hwnd);
  if (len <= 0) return TRUE;
  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  if (pid == 0 || pid == ctx->exclude_pid || pid == GetCurrentProcessId()) return TRUE;

  wchar_t title[512];
  GetWindowTextW(hwnd, title, 512);
  if (!title[0]) return TRUE;

  RECT r;
  if (!GetWindowRect(hwnd, &r)) return TRUE;
  if (r.right - r.left <= 0 || r.bottom - r.top <= 0) return TRUE;

  wchar_t pname[260];
  get_process_name(pid, pname, 260);

  if (ctx->count > 0) sb_append(ctx->sb, ",");
  sb_printf(ctx->sb, "{\"hwnd\":%lld,\"pid\":%lu,\"processName\":",
    (long long)(intptr_t)hwnd, (unsigned long)pid);
  sb_json_wstr(ctx->sb, pname, 128);
  sb_append(ctx->sb, ",\"title\":");
  sb_json_wstr(ctx->sb, title, 256);
  sb_printf(ctx->sb,
    ",\"isMinimized\":%s,\"isForeground\":%s,\"rect\":{\"x\":%ld,\"y\":%ld,\"width\":%ld,\"height\":%ld}}",
    IsIconic(hwnd) ? "true" : "false",
    (hwnd == ctx->fg) ? "true" : "false",
    r.left, r.top, r.right - r.left, r.bottom - r.top);
  ctx->count++;
  return ctx->count < 80;
}

static void handle_active_window(long long id, const char *req) {
  long long ex_pid = 0;
  json_get_i64(req, "excludePid", &ex_pid);
  HWND fg = resolve_target_hwnd(0, (DWORD)ex_pid);
  if (!fg || !IsWindow(fg)) {
    emit_ok(id, "null");
    return;
  }
  DWORD pid = 0;
  GetWindowThreadProcessId(fg, &pid);
  wchar_t pname[260] = {0};
  wchar_t title[256] = {0};
  get_process_name(pid, pname, 260);
  GetWindowTextW(fg, title, 256);
  RECT r = {0, 0, 0, 0};
  GetWindowRect(fg, &r);
  StrBuf sb;
  sb_init(&sb, 512);
  sb_printf(&sb, "{\"hwnd\":%lld,\"pid\":%lu,\"processName\":",
    (long long)(intptr_t)fg, (unsigned long)pid);
  sb_json_wstr(&sb, pname, 128);
  sb_append(&sb, ",\"title\":");
  sb_json_wstr(&sb, title, 200);
  sb_printf(&sb, ",\"rect\":{\"x\":%ld,\"y\":%ld,\"width\":%ld,\"height\":%ld}}",
    r.left, r.top, r.right - r.left, r.bottom - r.top);
  emit_ok(id, sb.data);
  sb_free(&sb);
}

static void handle_windows(long long id, const char *req) {
  long long ex_pid = 0;
  json_get_i64(req, "excludePid", &ex_pid);
  StrBuf sb;
  sb_init(&sb, 4096);
  sb_append(&sb, "[");
  WinCtx ctx = {&sb, 0, (DWORD)ex_pid, GetForegroundWindow()};
  EnumWindows(enum_windows_cb, (LPARAM)&ctx);
  sb_append(&sb, "]");
  emit_ok(id, sb.data);
  sb_free(&sb);
}

static void handle_manage_window(long long id, const char *req) {
  long long hwnd_val = 0;
  if (!json_get_i64(req, "hwnd", &hwnd_val) || hwnd_val <= 0) {
    emit_error(id, "Gecerli hwnd gerekli.");
    return;
  }
  HWND hwnd = (HWND)(intptr_t)hwnd_val;
  if (!IsWindow(hwnd)) {
    emit_error(id, "Hedef pencere artik acik degil.");
    return;
  }
  char *action = json_get_str(req, "action");
  if (!action) {
    emit_error(id, "Pencere eylemi eksik.");
    return;
  }
  if (strcmp(action, "minimize") == 0) ShowWindowAsync(hwnd, SW_MINIMIZE);
  else if (strcmp(action, "maximize") == 0) ShowWindowAsync(hwnd, SW_MAXIMIZE);
  else if (strcmp(action, "restore") == 0) ShowWindowAsync(hwnd, SW_RESTORE);
  else if (strcmp(action, "focus") == 0) {
    if (IsIconic(hwnd)) ShowWindowAsync(hwnd, SW_RESTORE);
    SetForegroundWindow(hwnd);
  } else if (strcmp(action, "close") == 0) {
    PostMessageW(hwnd, WM_CLOSE, 0, 0);
  } else {
    free(action);
    emit_error(id, "Desteklenmeyen pencere eylemi.");
    return;
  }
  free(action);
  emit_ok(id, "{\"done\":true}");
}

/* --- Base64 & FNV-1a --- */
static const char B64_TAB[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static char *base64_encode(const uint8_t *in, size_t len) {
  size_t out_len = ((len + 2) / 3) * 4;
  char *out = (char *)malloc(out_len + 1);
  if (!out) return NULL;
  size_t i = 0, o = 0;
  while (i < len) {
    uint32_t a = in[i++];
    uint32_t b = i < len ? in[i++] : 0;
    uint32_t c = i < len ? in[i++] : 0;
    uint32_t triple = (a << 16) | (b << 8) | c;
    out[o++] = B64_TAB[(triple >> 18) & 0x3F];
    out[o++] = B64_TAB[(triple >> 12) & 0x3F];
    out[o++] = B64_TAB[(triple >> 6) & 0x3F];
    out[o++] = B64_TAB[triple & 0x3F];
  }
  size_t mod = len % 3;
  if (mod == 1) { out[out_len - 2] = '='; out[out_len - 1] = '='; }
  else if (mod == 2) { out[out_len - 1] = '='; }
  out[out_len] = '\0';
  return out;
}

static uint64_t fnv1a64(const uint8_t *data, size_t len) {
  uint64_t h = 14695981039346656037ULL;
  for (size_t i = 0; i < len; ++i) {
    h ^= (uint64_t)data[i];
    h *= 1099511628211ULL;
  }
  return h;
}

/* --- Persistent GDI DIB Cache + Zero-Copy WIC JPEG --- */
static void cleanup_capture_dib(void) {
  if (g_cap_dc && g_cap_old) SelectObject(g_cap_dc, g_cap_old);
  if (g_cap_hbm) DeleteObject(g_cap_hbm);
  if (g_cap_dc) DeleteDC(g_cap_dc);
  g_cap_dc = NULL;
  g_cap_hbm = NULL;
  g_cap_old = NULL;
  g_cap_bits = NULL;
  g_cap_w = 0;
  g_cap_h = 0;
}

static int ensure_capture_dib(HDC screen_dc, int w, int h) {
  if (g_cap_dc && g_cap_hbm && g_cap_bits && g_cap_w == w && g_cap_h == h) return 1;
  cleanup_capture_dib();
  HDC dc = CreateCompatibleDC(screen_dc);
  if (!dc) return 0;
  BITMAPINFO bmi;
  ZeroMemory(&bmi, sizeof(bmi));
  bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  bmi.bmiHeader.biWidth = w;
  bmi.bmiHeader.biHeight = -h;
  bmi.bmiHeader.biPlanes = 1;
  bmi.bmiHeader.biBitCount = 32;
  bmi.bmiHeader.biCompression = BI_RGB;
  void *bits = NULL;
  HBITMAP hbm = CreateDIBSection(screen_dc, &bmi, DIB_RGB_COLORS, &bits, NULL, 0);
  if (!hbm || !bits) {
    if (hbm) DeleteObject(hbm);
    DeleteDC(dc);
    return 0;
  }
  g_cap_old = SelectObject(dc, hbm);
  g_cap_dc = dc;
  g_cap_hbm = hbm;
  g_cap_bits = bits;
  g_cap_w = w;
  g_cap_h = h;
  return 1;
}

static int encode_dib_jpeg(const uint8_t *bits, int src_w, int src_h, int max_w, float quality,
                           uint8_t **out_bytes, size_t *out_len, int *out_w, int *out_h) {
  if (!g_wic || !bits || src_w <= 0 || src_h <= 0) return 0;
  IWICBitmap *wic_bmp = NULL;
  IWICBitmapScaler *scaler = NULL;
  IWICBitmapSource *source = NULL;
  IStream *stream = NULL;
  IWICBitmapEncoder *encoder = NULL;
  IWICBitmapFrameEncode *frame = NULL;
  IPropertyBag2 *props = NULL;
  int ok = 0;

  UINT stride = (UINT)src_w * 4u;
  UINT buf_size = stride * (UINT)src_h;
  HRESULT hr = IWICImagingFactory_CreateBitmapFromMemory(
    g_wic, (UINT)src_w, (UINT)src_h, &GUID_WICPixelFormat32bppBGR, stride, buf_size, (BYTE *)bits, &wic_bmp);
  if (FAILED(hr)) goto done;

  int dst_w = src_w;
  int dst_h = src_h;
  if (max_w > 0 && src_w > max_w) {
    dst_w = max_w;
    dst_h = (int)((long long)src_h * max_w / src_w);
    if (dst_h < 1) dst_h = 1;
    hr = IWICImagingFactory_CreateBitmapScaler(g_wic, &scaler);
    if (FAILED(hr)) goto done;
    hr = IWICBitmapScaler_Initialize(scaler, (IWICBitmapSource *)wic_bmp, (UINT)dst_w, (UINT)dst_h, WICBitmapInterpolationModeLinear);
    if (FAILED(hr)) goto done;
    source = (IWICBitmapSource *)scaler;
  } else {
    source = (IWICBitmapSource *)wic_bmp;
  }

  hr = CreateStreamOnHGlobal(NULL, TRUE, &stream);
  if (FAILED(hr)) goto done;
  hr = IWICImagingFactory_CreateEncoder(g_wic, &GUID_ContainerFormatJpeg, NULL, &encoder);
  if (FAILED(hr)) goto done;
  hr = IWICBitmapEncoder_Initialize(encoder, stream, WICBitmapEncoderNoCache);
  if (FAILED(hr)) goto done;
  hr = IWICBitmapEncoder_CreateNewFrame(encoder, &frame, &props);
  if (FAILED(hr)) goto done;

  if (props) {
    PROPBAG2 opt;
    ZeroMemory(&opt, sizeof(opt));
    opt.pstrName = L"ImageQuality";
    VARIANT val;
    VariantInit(&val);
    val.vt = VT_R4;
    val.fltVal = quality;
    IPropertyBag2_Write(props, 1, &opt, &val);
  }
  hr = IWICBitmapFrameEncode_Initialize(frame, props);
  if (FAILED(hr)) goto done;
  hr = IWICBitmapFrameEncode_SetSize(frame, (UINT)dst_w, (UINT)dst_h);
  if (FAILED(hr)) goto done;
  WICPixelFormatGUID fmt = GUID_WICPixelFormat24bppBGR;
  IWICBitmapFrameEncode_SetPixelFormat(frame, &fmt);
  hr = IWICBitmapFrameEncode_WriteSource(frame, source, NULL);
  if (FAILED(hr)) goto done;
  hr = IWICBitmapFrameEncode_Commit(frame);
  if (FAILED(hr)) goto done;
  hr = IWICBitmapEncoder_Commit(encoder);
  if (FAILED(hr)) goto done;

  HGLOBAL hmem = NULL;
  hr = GetHGlobalFromStream(stream, &hmem);
  if (FAILED(hr) || !hmem) goto done;
  STATSTG st;
  if (FAILED(IStream_Stat(stream, &st, STATFLAG_NONAME))) goto done;
  size_t sz = (size_t)st.cbSize.QuadPart;
  void *ptr = GlobalLock(hmem);
  if (!ptr || sz == 0) goto done;
  uint8_t *copy = (uint8_t *)malloc(sz);
  if (copy) {
    memcpy(copy, ptr, sz);
    *out_bytes = copy;
    *out_len = sz;
    *out_w = dst_w;
    *out_h = dst_h;
    ok = 1;
  }
  GlobalUnlock(hmem);

done:
  if (props) IPropertyBag2_Release(props);
  if (frame) IWICBitmapFrameEncode_Release(frame);
  if (encoder) IWICBitmapEncoder_Release(encoder);
  if (stream) IStream_Release(stream);
  if (scaler) IWICBitmapScaler_Release(scaler);
  if (wic_bmp) IWICBitmap_Release(wic_bmp);
  return ok;
}

static uint64_t hash_dib_sampled(const uint8_t *bits, int w, int h) {
  if (!bits || w <= 0 || h <= 0) return 0;
  uint64_t hash = 14695981039346656037ULL;
  size_t total_px = (size_t)w * (size_t)h;
  size_t step = total_px / 16000;
  if (step < 1) step = 1;
  const uint32_t *px = (const uint32_t *)bits;
  for (size_t i = 0; i < total_px; i += step) {
    uint32_t v = px[i] & 0x00F8F8F8u;
    hash ^= (uint64_t)v;
    hash *= 1099511628211ULL;
  }
  hash ^= ((uint64_t)w << 32) | (uint64_t)h;
  hash *= 1099511628211ULL;
  return hash;
}

/* --- DXGI Desktop Duplication (GPU ekran kopyası; BitBlt'ten hızlı, değişmeyen karede kopyalamaz) --- */
static ID3D11Device *g_dx_dev = NULL;
static ID3D11DeviceContext *g_dx_ctx = NULL;
static IDXGIOutputDuplication *g_dx_dup = NULL;
static ID3D11Texture2D *g_dx_stage = NULL;
static uint8_t *g_dx_buf = NULL;
static size_t g_dx_buf_cap = 0;
static int g_dx_w = 0, g_dx_h = 0, g_dx_have = 0;
static unsigned g_dx_calls = 0, g_dx_retry_at = 0;

static void dx_cleanup(void) {
  if (g_dx_dup) IDXGIOutputDuplication_Release(g_dx_dup);
  if (g_dx_stage) ID3D11Texture2D_Release(g_dx_stage);
  if (g_dx_ctx) ID3D11DeviceContext_Release(g_dx_ctx);
  if (g_dx_dev) ID3D11Device_Release(g_dx_dev);
  g_dx_dup = NULL; g_dx_stage = NULL; g_dx_ctx = NULL; g_dx_dev = NULL;
  g_dx_w = g_dx_h = 0;
  g_dx_have = 0;
}

static int dx_init(int w, int h) {
  dx_cleanup();
  IDXGIDevice *dxgi_dev = NULL;
  IDXGIAdapter *adapter = NULL;
  int ok = 0;
  if (FAILED(D3D11CreateDevice(NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, 0, NULL, 0, D3D11_SDK_VERSION,
                               &g_dx_dev, NULL, &g_dx_ctx))) goto done;
  if (FAILED(ID3D11Device_QueryInterface(g_dx_dev, &IID_IDXGIDevice, (void **)&dxgi_dev))) goto done;
  if (FAILED(IDXGIDevice_GetAdapter(dxgi_dev, &adapter))) goto done;
  for (UINT i = 0; i < 8 && !g_dx_dup; ++i) {
    IDXGIOutput *out = NULL;
    if (FAILED(IDXGIAdapter_EnumOutputs(adapter, i, &out))) break;
    DXGI_OUTPUT_DESC desc;
    if (SUCCEEDED(IDXGIOutput_GetDesc(out, &desc)) &&
        desc.DesktopCoordinates.left == 0 && desc.DesktopCoordinates.top == 0 &&
        desc.DesktopCoordinates.right == w && desc.DesktopCoordinates.bottom == h &&
        desc.Rotation <= DXGI_MODE_ROTATION_IDENTITY) {
      IDXGIOutput1 *out1 = NULL;
      if (SUCCEEDED(IDXGIOutput_QueryInterface(out, &IID_IDXGIOutput1, (void **)&out1))) {
        IDXGIOutput1_DuplicateOutput(out1, (IUnknown *)g_dx_dev, &g_dx_dup);
        IDXGIOutput1_Release(out1);
      }
    }
    IDXGIOutput_Release(out);
  }
  if (!g_dx_dup) goto done;

  D3D11_TEXTURE2D_DESC td;
  ZeroMemory(&td, sizeof(td));
  td.Width = (UINT)w;
  td.Height = (UINT)h;
  td.MipLevels = 1;
  td.ArraySize = 1;
  td.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
  td.SampleDesc.Count = 1;
  td.Usage = D3D11_USAGE_STAGING;
  td.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
  if (FAILED(ID3D11Device_CreateTexture2D(g_dx_dev, &td, NULL, &g_dx_stage))) goto done;

  size_t need = (size_t)w * (size_t)h * 4u;
  if (g_dx_buf_cap < need) {
    uint8_t *nb = (uint8_t *)realloc(g_dx_buf, need);
    if (!nb) goto done;
    g_dx_buf = nb;
    g_dx_buf_cap = need;
  }
  g_dx_w = w;
  g_dx_h = h;
  ok = 1;

done:
  if (adapter) IDXGIAdapter_Release(adapter);
  if (dxgi_dev) IDXGIDevice_Release(dxgi_dev);
  if (!ok) dx_cleanup();
  return ok;
}

/* Başarılıysa g_dx_buf güncel masaüstü karesini tutar. Başarısızlıkta 0 döner (BitBlt'e düşülür). */
static int dx_grab(int w, int h) {
  g_dx_calls++;
  if (!g_dx_dup || g_dx_w != w || g_dx_h != h) {
    if (g_dx_calls < g_dx_retry_at) return 0;
    if (!dx_init(w, h)) {
      g_dx_retry_at = g_dx_calls + 30;
      return 0;
    }
  }
  DXGI_OUTDUPL_FRAME_INFO info;
  IDXGIResource *res = NULL;
  HRESULT hr = IDXGIOutputDuplication_AcquireNextFrame(g_dx_dup, g_dx_have ? 16 : 250, &info, &res);
  if (hr == DXGI_ERROR_WAIT_TIMEOUT) return g_dx_have;
  if (FAILED(hr)) {
    dx_cleanup();
    g_dx_retry_at = g_dx_calls + 5;
    return 0;
  }
  int ok = 0;
  if (info.LastPresentTime.QuadPart != 0 || !g_dx_have) {
    ID3D11Texture2D *tex = NULL;
    if (SUCCEEDED(IDXGIResource_QueryInterface(res, &IID_ID3D11Texture2D, (void **)&tex))) {
      ID3D11DeviceContext_CopyResource(g_dx_ctx, (ID3D11Resource *)g_dx_stage, (ID3D11Resource *)tex);
      D3D11_MAPPED_SUBRESOURCE m;
      if (SUCCEEDED(ID3D11DeviceContext_Map(g_dx_ctx, (ID3D11Resource *)g_dx_stage, 0, D3D11_MAP_READ, 0, &m))) {
        size_t row = (size_t)w * 4u;
        if (m.RowPitch == row) {
          memcpy(g_dx_buf, m.pData, row * (size_t)h);
        } else {
          for (int y = 0; y < h; ++y) memcpy(g_dx_buf + row * (size_t)y, (const uint8_t *)m.pData + (size_t)m.RowPitch * (size_t)y, row);
        }
        ID3D11DeviceContext_Unmap(g_dx_ctx, (ID3D11Resource *)g_dx_stage, 0);
        g_dx_have = 1;
        ok = 1;
      }
      ID3D11Texture2D_Release(tex);
    }
  } else {
    ok = g_dx_have;
  }
  IDXGIResource_Release(res);
  IDXGIOutputDuplication_ReleaseFrame(g_dx_dup);
  return ok;
}

/* Kutu ortalamalı hızlı küçültme (WIC ölçekleyiciden çok daha hızlı); eksen başına en fazla 3 örnek. */
static uint8_t *downscale_bgra(const uint8_t *src, int sw, int sh, int dw, int dh) {
  uint8_t *dst = (uint8_t *)malloc((size_t)dw * (size_t)dh * 4u);
  if (!dst) return NULL;
  const uint32_t *s = (const uint32_t *)src;
  uint32_t *d = (uint32_t *)dst;
  for (int y = 0; y < dh; ++y) {
    int y0 = (int)((long long)y * sh / dh);
    int y1 = (int)((long long)(y + 1) * sh / dh);
    if (y1 <= y0) y1 = y0 + 1;
    int ys = (y1 - y0 + 2) / 3;
    for (int x = 0; x < dw; ++x) {
      int x0 = (int)((long long)x * sw / dw);
      int x1 = (int)((long long)(x + 1) * sw / dw);
      if (x1 <= x0) x1 = x0 + 1;
      int xs = (x1 - x0 + 2) / 3;
      unsigned b = 0, g = 0, r = 0, n = 0;
      for (int yy = y0; yy < y1 && yy < sh; yy += ys) {
        const uint32_t *row = s + (size_t)yy * (size_t)sw;
        for (int xx = x0; xx < x1 && xx < sw; xx += xs) {
          uint32_t p = row[xx];
          b += p & 0xFF; g += (p >> 8) & 0xFF; r += (p >> 16) & 0xFF; n++;
        }
      }
      if (!n) n = 1;
      d[(size_t)y * (size_t)dw + (size_t)x] = (b / n) | ((g / n) << 8) | ((r / n) << 16) | 0xFF000000u;
    }
  }
  return dst;
}

/* Gerekirse önce küçültür, sonra JPEG'e çevirir. */
static int encode_frame_jpeg(const uint8_t *bits, int src_w, int src_h, int max_w, float quality,
                             uint8_t **out_bytes, size_t *out_len, int *out_w, int *out_h) {
  if (max_w > 0 && src_w > max_w) {
    int dw = max_w;
    int dh = (int)((long long)src_h * max_w / src_w);
    if (dh < 1) dh = 1;
    uint8_t *small = downscale_bgra(bits, src_w, src_h, dw, dh);
    if (small) {
      int ok = encode_dib_jpeg(small, dw, dh, 0, quality, out_bytes, out_len, out_w, out_h);
      free(small);
      return ok;
    }
  }
  return encode_dib_jpeg(bits, src_w, src_h, max_w, quality, out_bytes, out_len, out_w, out_h);
}

static void handle_capture(long long id, const char *req) {
  LARGE_INTEGER freq, t0, t1;
  QueryPerformanceFrequency(&freq);
  QueryPerformanceCounter(&t0);

  char *mode = json_get_str(req, "mode");
  if (!mode) mode = _strdup("screen");
  char *skip_hash = json_get_str(req, "skipHash");

  long long max_w = 1024, quality = 55, hwnd_val = 0;
  long long rx = 0, ry = 0, rw = 0, rh = 0;
  json_get_i64(req, "maxWidth", &max_w);
  json_get_i64(req, "quality", &quality);
  json_get_i64(req, "hwnd", &hwnd_val);
  json_get_i64(req, "x", &rx);
  json_get_i64(req, "y", &ry);
  json_get_i64(req, "w", &rw);
  json_get_i64(req, "h", &rh);
  if (quality < 20) quality = 20;
  if (quality > 95) quality = 95;

  HDC screen_dc = GetDC(NULL);
  if (!screen_dc) {
    free(mode);
    free(skip_hash);
    emit_error(id, "Ekran DC alinamadi.");
    return;
  }

  int src_x = 0, src_y = 0, src_w = 0, src_h = 0;
  int full_screen = 0;
  HWND target_hwnd = NULL;
  if (strcmp(mode, "window") == 0) {
    target_hwnd = (HWND)(intptr_t)hwnd_val;
    if (!target_hwnd || !IsWindow(target_hwnd)) {
      ReleaseDC(NULL, screen_dc);
      free(mode);
      free(skip_hash);
      emit_error(id, "Hedef pencere bulunamadi.");
      return;
    }
    if (IsIconic(target_hwnd)) {
      ReleaseDC(NULL, screen_dc);
      free(mode);
      free(skip_hash);
      emit_error(id, "Hedef pencere simge durumunda; yakalanamadi.");
      return;
    }
    RECT wr;
    if (!GetWindowRect(target_hwnd, &wr)) {
      ReleaseDC(NULL, screen_dc);
      free(mode);
      free(skip_hash);
      emit_error(id, "Pencere boyutlari alinamadi.");
      return;
    }
    src_x = wr.left; src_y = wr.top;
    src_w = wr.right - wr.left; src_h = wr.bottom - wr.top;
  } else if (strcmp(mode, "region") == 0 && rw > 0 && rh > 0) {
    src_x = (int)rx; src_y = (int)ry;
    src_w = (int)rw; src_h = (int)rh;
  } else {
    src_x = 0; src_y = 0;
    src_w = GetSystemMetrics(SM_CXSCREEN);
    src_h = GetSystemMetrics(SM_CYSCREEN);
    full_screen = 1;
  }

  if (src_w <= 0 || src_h <= 0 || src_w > 16384 || src_h > 16384) {
    ReleaseDC(NULL, screen_dc);
    free(mode);
    free(skip_hash);
    emit_error(id, "Yakalama boyutlari gecersiz.");
    return;
  }

  const uint8_t *bits = NULL;
  int captured = 0;
  const char *backend = "gdi";
  if (full_screen && dx_grab(src_w, src_h)) {
    bits = g_dx_buf;
    captured = 1;
    backend = "dxgi";
  } else {
    if (!ensure_capture_dib(screen_dc, src_w, src_h)) {
      ReleaseDC(NULL, screen_dc);
      free(mode);
      free(skip_hash);
      emit_error(id, "DIB yuzeyi olusturulamadi.");
      return;
    }
    if (target_hwnd) {
      captured = PrintWindow(target_hwnd, g_cap_dc, PW_RENDERFULLCONTENT) || PrintWindow(target_hwnd, g_cap_dc, 0);
    } else {
      captured = BitBlt(g_cap_dc, 0, 0, src_w, src_h, screen_dc, src_x, src_y, SRCCOPY | CAPTUREBLT) ? 1 : 0;
    }
    GdiFlush();
    bits = (const uint8_t *)g_cap_bits;
  }
  ReleaseDC(NULL, screen_dc);

  if (!captured) {
    free(mode);
    free(skip_hash);
    emit_error(id, "Goruntu yakalanamadi.");
    return;
  }

  uint64_t px_hash = hash_dib_sampled(bits, src_w, src_h);
  char px_hash_hex[20];
  snprintf(px_hash_hex, sizeof(px_hash_hex), "%016llx", (unsigned long long)px_hash);

  if (skip_hash && px_hash != 0 && strcmp(skip_hash, px_hash_hex) == 0) {
    free(mode);
    free(skip_hash);
    QueryPerformanceCounter(&t1);
    double ms = (double)(t1.QuadPart - t0.QuadPart) * 1000.0 / (double)freq.QuadPart;
    StrBuf sb;
    sb_init(&sb, 256);
    sb_printf(&sb,
      "{\"unchanged\":true,\"srcX\":%d,\"srcY\":%d,\"srcWidth\":%d,\"srcHeight\":%d,"
      "\"captureMs\":%.2f,\"backend\":\"%s\",\"pixelHash\":\"%s\",\"fingerprint\":\"%s\"",
      src_x, src_y, src_w, src_h, ms, backend, px_hash_hex, px_hash_hex);
    append_active_window_json(&sb);
    sb_append(&sb, "}");
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }
  free(skip_hash);

  uint8_t *jpg = NULL;
  size_t jpg_len = 0;
  int out_w = 0, out_h = 0;
  int enc_ok = encode_frame_jpeg(bits, src_w, src_h, (int)max_w, (float)quality / 100.0f, &jpg, &jpg_len, &out_w, &out_h);
  free(mode);

  if (!enc_ok || !jpg) {
    free(jpg);
    emit_error(id, "JPEG kodlama basarisiz.");
    return;
  }

  uint64_t hash = fnv1a64(jpg, jpg_len);
  char *b64 = base64_encode(jpg, jpg_len);
  free(jpg);
  QueryPerformanceCounter(&t1);
  double ms = (double)(t1.QuadPart - t0.QuadPart) * 1000.0 / (double)freq.QuadPart;

  if (!b64) {
    emit_error(id, "Bellek yetersiz.");
    return;
  }

  StrBuf sb;
  sb_init(&sb, strlen(b64) + 384);
  sb_printf(&sb,
    "{\"unchanged\":false,\"width\":%d,\"height\":%d,\"srcX\":%d,\"srcY\":%d,\"srcWidth\":%d,\"srcHeight\":%d,"
    "\"bytes\":%zu,\"captureMs\":%.2f,\"backend\":\"%s\",\"pixelHash\":\"%s\",\"fingerprint\":\"%016llx\"",
    out_w, out_h, src_x, src_y, src_w, src_h, jpg_len, ms, backend, px_hash_hex, (unsigned long long)hash);
  append_active_window_json(&sb);
  sb_append(&sb, ",\"jpegBase64\":\"");
  sb_append(&sb, b64);
  sb_append(&sb, "\"}");
  free(b64);
  emit_ok(id, sb.data);
  sb_free(&sb);
}

static void handle_bench(long long id) {
  LARGE_INTEGER freq, t0, t1;
  QueryPerformanceFrequency(&freq);
  int scr_w = GetSystemMetrics(SM_CXSCREEN);
  int scr_h = GetSystemMetrics(SM_CYSCREEN);

  /* Active window probe (20 runs) */
  QueryPerformanceCounter(&t0);
  for (int i = 0; i < 20; ++i) {
    HWND fg = GetForegroundWindow();
    wchar_t t[128];
    if (fg) GetWindowTextW(fg, t, 128);
  }
  QueryPerformanceCounter(&t1);
  double aw_us = ((double)(t1.QuadPart - t0.QuadPart) * 1e6 / (double)freq.QuadPart) / 20.0;

  /* Cached DIB screen capture + hash (10 runs) */
  HDC sdc = GetDC(NULL);
  double hash_ms = -1.0, jpeg_ms = -1.0;
  size_t jpg_bytes = 0;
  int out_w = 0, out_h = 0;
  if (sdc && scr_w > 0 && scr_h > 0 && ensure_capture_dib(sdc, scr_w, scr_h)) {
    /* Warmup */
    BitBlt(g_cap_dc, 0, 0, scr_w, scr_h, sdc, 0, 0, SRCCOPY | CAPTUREBLT);
    GdiFlush();
    QueryPerformanceCounter(&t0);
    for (int i = 0; i < 10; ++i) {
      BitBlt(g_cap_dc, 0, 0, scr_w, scr_h, sdc, 0, 0, SRCCOPY | CAPTUREBLT);
      GdiFlush();
      (void)hash_dib_sampled((const uint8_t *)g_cap_bits, scr_w, scr_h);
    }
    QueryPerformanceCounter(&t1);
    hash_ms = ((double)(t1.QuadPart - t0.QuadPart) * 1000.0 / (double)freq.QuadPart) / 10.0;

    QueryPerformanceCounter(&t0);
    for (int i = 0; i < 5; ++i) {
      BitBlt(g_cap_dc, 0, 0, scr_w, scr_h, sdc, 0, 0, SRCCOPY | CAPTUREBLT);
      GdiFlush();
      uint8_t *jpg = NULL;
      size_t jlen = 0;
      if (encode_frame_jpeg((const uint8_t *)g_cap_bits, scr_w, scr_h, 1024, 0.55f, &jpg, &jlen, &out_w, &out_h)) {
        jpg_bytes = jlen;
        free(jpg);
      }
    }
    QueryPerformanceCounter(&t1);
    jpeg_ms = ((double)(t1.QuadPart - t0.QuadPart) * 1000.0 / (double)freq.QuadPart) / 5.0;
  }
  if (sdc) ReleaseDC(NULL, sdc);

  double dxgi_ms = -1.0;
  if (dx_grab(scr_w, scr_h)) {
    QueryPerformanceCounter(&t0);
    for (int i = 0; i < 10; ++i) {
      if (!dx_grab(scr_w, scr_h)) break;
      (void)hash_dib_sampled(g_dx_buf, scr_w, scr_h);
      uint8_t *jpg = NULL;
      size_t jlen = 0;
      int ow = 0, oh = 0;
      if (encode_frame_jpeg(g_dx_buf, scr_w, scr_h, 1024, 0.55f, &jpg, &jlen, &ow, &oh)) free(jpg);
    }
    QueryPerformanceCounter(&t1);
    dxgi_ms = ((double)(t1.QuadPart - t0.QuadPart) * 1000.0 / (double)freq.QuadPart) / 10.0;
  }

  StrBuf sb;
  sb_init(&sb, 256);
  sb_printf(&sb,
    "{\"screenWidth\":%d,\"screenHeight\":%d,\"outWidth\":%d,\"outHeight\":%d,"
    "\"activeWindowUs\":%.2f,\"captureHashMs\":%.2f,\"captureJpegMs\":%.2f,\"dxgiFrameMs\":%.2f,\"jpegBytes\":%zu}",
    scr_w, scr_h, out_w, out_h, aw_us, hash_ms, jpeg_ms, dxgi_ms, jpg_bytes);
  emit_ok(id, sb.data);
  sb_free(&sb);
}

/* --- Windows UI Automation (Cursor-free inspection & execution) --- */
static void uia_clear_table(void) {
  for (int i = 0; i < g_uia_count; ++i) {
    if (g_uia_table[i].elem) IUIAutomationElement_Release(g_uia_table[i].elem);
    g_uia_table[i].elem = NULL;
  }
  g_uia_count = 0;
}

static const char *control_type_name(CONTROLTYPEID ct) {
  switch (ct) {
    case UIA_ButtonControlTypeId: return "button";
    case UIA_CheckBoxControlTypeId: return "checkbox";
    case UIA_ComboBoxControlTypeId: return "combobox";
    case UIA_EditControlTypeId: return "textbox";
    case UIA_HyperlinkControlTypeId: return "link";
    case UIA_ListItemControlTypeId: return "listitem";
    case UIA_MenuItemControlTypeId: return "menuitem";
    case UIA_RadioButtonControlTypeId: return "radio";
    case UIA_SliderControlTypeId: return "slider";
    case UIA_TabItemControlTypeId: return "tab";
    case UIA_TreeItemControlTypeId: return "treeitem";
    case UIA_DocumentControlTypeId: return "document";
    case UIA_TextControlTypeId: return "text";
    case UIA_SplitButtonControlTypeId: return "splitbutton";
    case UIA_DataItemControlTypeId: return "dataitem";
    default: return NULL;
  }
}

static int uia_build_interactive_condition(IUIAutomationCondition **out_cond) {
  static const CONTROLTYPEID types[] = {
    UIA_ButtonControlTypeId,
    UIA_CheckBoxControlTypeId,
    UIA_ComboBoxControlTypeId,
    UIA_EditControlTypeId,
    UIA_HyperlinkControlTypeId,
    UIA_ListItemControlTypeId,
    UIA_MenuItemControlTypeId,
    UIA_RadioButtonControlTypeId,
    UIA_SliderControlTypeId,
    UIA_TabItemControlTypeId,
    UIA_TreeItemControlTypeId,
    UIA_SplitButtonControlTypeId,
    UIA_DataItemControlTypeId,
    UIA_DocumentControlTypeId
  };
  const int n = (int)(sizeof(types) / sizeof(types[0]));
  IUIAutomationCondition *conds[16];
  int built = 0;
  for (int i = 0; i < n; ++i) {
    VARIANT v;
    VariantInit(&v);
    v.vt = VT_I4;
    v.lVal = types[i];
    IUIAutomationCondition *c = NULL;
    if (SUCCEEDED(IUIAutomation_CreatePropertyCondition(g_uia, UIA_ControlTypePropertyId, v, &c)) && c) {
      conds[built++] = c;
    }
  }
  if (built == 0) return 0;
  HRESULT hr = IUIAutomation_CreateOrConditionFromNativeArray(g_uia, conds, built, out_cond);
  for (int i = 0; i < built; ++i) IUIAutomationCondition_Release(conds[i]);
  return SUCCEEDED(hr) && *out_cond != NULL;
}

static void init_uia_caches(void) {
  if (!g_uia) return;
  uia_build_interactive_condition(&g_interactive_cond);

  VARIANT v;
  VariantInit(&v);
  v.vt = VT_I4;
  v.lVal = UIA_TabItemControlTypeId;
  IUIAutomation_CreatePropertyCondition(g_uia, UIA_ControlTypePropertyId, v, &g_tab_cond);

  v.lVal = UIA_TabControlTypeId;
  IUIAutomation_CreatePropertyCondition(g_uia, UIA_ControlTypePropertyId, v, &g_tab_container_cond);

  VariantInit(&v);
  v.vt = VT_BOOL;
  v.boolVal = VARIANT_TRUE;
  IUIAutomation_CreatePropertyCondition(g_uia, UIA_IsScrollPatternAvailablePropertyId, v, &g_scroll_cond);

  if (SUCCEEDED(IUIAutomation_CreateCacheRequest(g_uia, &g_uia_tree_cache)) && g_uia_tree_cache) {
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_NamePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_ControlTypePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_BoundingRectanglePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_IsEnabledPropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_HasKeyboardFocusPropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_IsOffscreenPropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_IsPasswordPropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_IsInvokePatternAvailablePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_IsValuePatternAvailablePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_IsTogglePatternAvailablePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_IsSelectionItemPatternAvailablePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_IsScrollPatternAvailablePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_IsExpandCollapsePatternAvailablePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_IsLegacyIAccessiblePatternAvailablePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_ValueValuePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_LegacyIAccessibleValuePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tree_cache, UIA_LegacyIAccessibleDefaultActionPropertyId);
  }
  if (SUCCEEDED(IUIAutomation_CreateCacheRequest(g_uia, &g_uia_find_cache)) && g_uia_find_cache) {
    IUIAutomationCacheRequest_AddProperty(g_uia_find_cache, UIA_NamePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_find_cache, UIA_ControlTypePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_find_cache, UIA_BoundingRectanglePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_find_cache, UIA_IsEnabledPropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_find_cache, UIA_IsOffscreenPropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_find_cache, UIA_IsPasswordPropertyId);
  }
  if (SUCCEEDED(IUIAutomation_CreateCacheRequest(g_uia, &g_uia_tab_cache)) && g_uia_tab_cache) {
    IUIAutomationCacheRequest_AddProperty(g_uia_tab_cache, UIA_NamePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tab_cache, UIA_BoundingRectanglePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tab_cache, UIA_IsOffscreenPropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_tab_cache, UIA_SelectionItemIsSelectedPropertyId);
  }
  if (SUCCEEDED(IUIAutomation_CreateCacheRequest(g_uia, &g_uia_scroll_cache)) && g_uia_scroll_cache) {
    IUIAutomationCacheRequest_AddProperty(g_uia_scroll_cache, UIA_BoundingRectanglePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_scroll_cache, UIA_IsOffscreenPropertyId);
  }
}

static void release_uia_caches(void) {
  if (g_interactive_cond) { IUIAutomationCondition_Release(g_interactive_cond); g_interactive_cond = NULL; }
  if (g_tab_cond) { IUIAutomationCondition_Release(g_tab_cond); g_tab_cond = NULL; }
  if (g_tab_container_cond) { IUIAutomationCondition_Release(g_tab_container_cond); g_tab_container_cond = NULL; }
  if (g_scroll_cond) { IUIAutomationCondition_Release(g_scroll_cond); g_scroll_cond = NULL; }
  if (g_uia_tree_cache) { IUIAutomationCacheRequest_Release(g_uia_tree_cache); g_uia_tree_cache = NULL; }
  if (g_uia_find_cache) { IUIAutomationCacheRequest_Release(g_uia_find_cache); g_uia_find_cache = NULL; }
  if (g_uia_tab_cache) { IUIAutomationCacheRequest_Release(g_uia_tab_cache); g_uia_tab_cache = NULL; }
  if (g_uia_scroll_cache) { IUIAutomationCacheRequest_Release(g_uia_scroll_cache); g_uia_scroll_cache = NULL; }
}

static void handle_uia_tree(long long id, const char *req) {
  if (!g_uia || !g_interactive_cond) {
    emit_error(id, "UI Automation baslatilamadi.");
    return;
  }
  long long hwnd_val = 0, max_el = 100, ex_pid = 0;
  json_get_i64(req, "hwnd", &hwnd_val);
  json_get_i64(req, "maxElements", &max_el);
  json_get_i64(req, "excludePid", &ex_pid);
  if (max_el < 10) max_el = 10;
  if (max_el > MAX_UIA_ELEMENTS) max_el = MAX_UIA_ELEMENTS;
  char *query_utf8 = json_get_str(req, "query");
  char *role_filter = json_get_str(req, "role");
  wchar_t folded_query[256] = {0};
  if (query_utf8 && query_utf8[0]) {
    wchar_t *wq = utf8_to_wide(query_utf8);
    if (wq) {
      fold_wstr_buf(wq, folded_query, 256);
      free(wq);
    }
  }
  free(query_utf8);

  HWND hwnd = resolve_target_hwnd(hwnd_val, (DWORD)ex_pid);
  if (!hwnd || !IsWindow(hwnd)) {
    free(role_filter);
    emit_error(id, "Hedef pencere bulunamadi.");
    return;
  }

  IUIAutomationElement *root = NULL;
  if (FAILED(IUIAutomation_ElementFromHandle(g_uia, hwnd, &root)) || !root) {
    free(role_filter);
    emit_error(id, "Pencerenin UIA agaci okunamadi.");
    return;
  }

  IUIAutomationCacheRequest *cache = g_uia_tree_cache;
  IUIAutomationElementArray *arr = NULL;
  if (cache) {
    IUIAutomationElement_FindAllBuildCache(root, TreeScope_Subtree, g_interactive_cond, cache, &arr);
  } else {
    IUIAutomationElement_FindAll(root, TreeScope_Subtree, g_interactive_cond, &arr);
  }

  uia_clear_table();
  wchar_t title[256] = {0};
  GetWindowTextW(hwnd, title, 256);
  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  wchar_t pname[260] = {0};
  get_process_name(pid, pname, 260);
  int scr_w = GetSystemMetrics(SM_CXSCREEN);
  int scr_h = GetSystemMetrics(SM_CYSCREEN);
  if (scr_w <= 1) scr_w = 1920;
  if (scr_h <= 1) scr_h = 1080;

  StrBuf sb;
  sb_init(&sb, 8192);
  sb_printf(&sb, "{\"hwnd\":%lld,\"pid\":%lu,\"processName\":",
    (long long)(intptr_t)hwnd, (unsigned long)pid);
  sb_json_wstr(&sb, pname, 128);
  sb_append(&sb, ",\"title\":");
  sb_json_wstr(&sb, title, 200);
  sb_append(&sb, ",\"elements\":[");

  int total = 0;
  if (arr) IUIAutomationElementArray_get_Length(arr, &total);
  DWORD start_tick = GetTickCount();
  DWORD budget_ms = folded_query[0] ? 1000u : 800u;

  for (int i = 0; i < total && g_uia_count < (int)max_el; ++i) {
    if ((i & 31) == 0 && (DWORD)(GetTickCount() - start_tick) > budget_ms) break;
    IUIAutomationElement *node = NULL;
    if (FAILED(IUIAutomationElementArray_GetElement(arr, i, &node)) || !node) continue;

    BOOL is_pwd = FALSE, is_off = FALSE, enabled = FALSE, focused = FALSE;
    CONTROLTYPEID ct = 0;
    RECT r = {0, 0, 0, 0};
    BSTR bname = NULL;
    VARIANT v_inv, v_val, v_tog, v_sel, v_scr, v_exp, v_leg, v_text, v_leg_val, v_leg_act;
    VariantInit(&v_inv); VariantInit(&v_val); VariantInit(&v_tog);
    VariantInit(&v_sel); VariantInit(&v_scr); VariantInit(&v_exp);
    VariantInit(&v_leg); VariantInit(&v_text); VariantInit(&v_leg_val); VariantInit(&v_leg_act);

    if (cache) {
      IUIAutomationElement_get_CachedIsPassword(node, &is_pwd);
      IUIAutomationElement_get_CachedIsOffscreen(node, &is_off);
      IUIAutomationElement_get_CachedControlType(node, &ct);
      IUIAutomationElement_get_CachedBoundingRectangle(node, &r);
      IUIAutomationElement_get_CachedName(node, &bname);
      IUIAutomationElement_get_CachedIsEnabled(node, &enabled);
      IUIAutomationElement_get_CachedHasKeyboardFocus(node, &focused);
      IUIAutomationElement_GetCachedPropertyValue(node, UIA_IsInvokePatternAvailablePropertyId, &v_inv);
      IUIAutomationElement_GetCachedPropertyValue(node, UIA_IsValuePatternAvailablePropertyId, &v_val);
      IUIAutomationElement_GetCachedPropertyValue(node, UIA_IsTogglePatternAvailablePropertyId, &v_tog);
      IUIAutomationElement_GetCachedPropertyValue(node, UIA_IsSelectionItemPatternAvailablePropertyId, &v_sel);
      IUIAutomationElement_GetCachedPropertyValue(node, UIA_IsScrollPatternAvailablePropertyId, &v_scr);
      IUIAutomationElement_GetCachedPropertyValue(node, UIA_IsExpandCollapsePatternAvailablePropertyId, &v_exp);
      IUIAutomationElement_GetCachedPropertyValue(node, UIA_IsLegacyIAccessiblePatternAvailablePropertyId, &v_leg);
      if (v_val.vt == VT_BOOL && v_val.boolVal == VARIANT_TRUE && !is_pwd) {
        IUIAutomationElement_GetCachedPropertyValue(node, UIA_ValueValuePropertyId, &v_text);
      }
      if (v_leg.vt == VT_BOOL && v_leg.boolVal == VARIANT_TRUE && !is_pwd) {
        IUIAutomationElement_GetCachedPropertyValue(node, UIA_LegacyIAccessibleValuePropertyId, &v_leg_val);
        IUIAutomationElement_GetCachedPropertyValue(node, UIA_LegacyIAccessibleDefaultActionPropertyId, &v_leg_act);
      }
    } else {
      IUIAutomationElement_get_CurrentIsPassword(node, &is_pwd);
      IUIAutomationElement_get_CurrentIsOffscreen(node, &is_off);
      IUIAutomationElement_get_CurrentControlType(node, &ct);
      IUIAutomationElement_get_CurrentBoundingRectangle(node, &r);
      IUIAutomationElement_get_CurrentName(node, &bname);
      IUIAutomationElement_get_CurrentIsEnabled(node, &enabled);
      IUIAutomationElement_get_CurrentHasKeyboardFocus(node, &focused);
    }

    const char *role = control_type_name(ct);
    int has_inv = (v_inv.vt == VT_BOOL && v_inv.boolVal == VARIANT_TRUE);
    int has_val = (v_val.vt == VT_BOOL && v_val.boolVal == VARIANT_TRUE);
    int has_tog = (v_tog.vt == VT_BOOL && v_tog.boolVal == VARIANT_TRUE);
    int has_sel = (v_sel.vt == VT_BOOL && v_sel.boolVal == VARIANT_TRUE);
    int has_scr = (v_scr.vt == VT_BOOL && v_scr.boolVal == VARIANT_TRUE);
    int has_exp = (v_exp.vt == VT_BOOL && v_exp.boolVal == VARIANT_TRUE);
    int has_leg_act = (v_leg.vt == VT_BOOL && v_leg.boolVal == VARIANT_TRUE &&
      v_leg_act.vt == VT_BSTR && v_leg_act.bstrVal && v_leg_act.bstrVal[0]);
    int keep = !is_pwd && !is_off && role && (r.right - r.left >= 4) && (r.bottom - r.top >= 4) &&
      ((bname && bname[0]) || has_inv || has_val || has_tog || has_sel || has_exp || has_leg_act);

    if (keep && role_filter && role_filter[0] && _stricmp(role, role_filter) != 0) {
      keep = 0;
    }
    if (keep && folded_query[0]) {
      const wchar_t *val_w = (v_text.vt == VT_BSTR && v_text.bstrVal) ? v_text.bstrVal
        : ((v_leg_val.vt == VT_BSTR && v_leg_val.bstrVal) ? v_leg_val.bstrVal : NULL);
      if (wstr_match_score(bname, folded_query) == 0 && wstr_match_score(val_w, folded_query) == 0) {
        keep = 0;
      }
    }

    if (keep) {
      int eid = g_uia_count + 1;
      IUIAutomationElement_AddRef(node);
      g_uia_table[g_uia_count].id = eid;
      g_uia_table[g_uia_count].elem = node;
      g_uia_table[g_uia_count].is_password = 0;
      g_uia_count++;

      int cx = (int)((long long)(r.left + (r.right - r.left) / 2) * 1000LL / (scr_w - 1));
      int cy = (int)((long long)(r.top + (r.bottom - r.top) / 2) * 1000LL / (scr_h - 1));
      if (cx < 0) cx = 0;
      if (cx > 1000) cx = 1000;
      if (cy < 0) cy = 0;
      if (cy > 1000) cy = 1000;

      if (eid > 1) sb_append(&sb, ",");
      sb_printf(&sb, "{\"id\":%d,\"role\":\"%s\",\"name\":", eid, role);
      sb_json_wstr(&sb, bname ? bname : L"", 140);
      if (v_text.vt == VT_BSTR && v_text.bstrVal && v_text.bstrVal[0]) {
        sb_append(&sb, ",\"value\":");
        sb_json_wstr(&sb, v_text.bstrVal, 240);
      } else if (v_leg_val.vt == VT_BSTR && v_leg_val.bstrVal && v_leg_val.bstrVal[0]) {
        sb_append(&sb, ",\"value\":");
        sb_json_wstr(&sb, v_leg_val.bstrVal, 240);
      }
      sb_printf(&sb,
        ",\"enabled\":%s,\"focused\":%s,\"cx\":%d,\"cy\":%d,\"rect\":{\"x\":%ld,\"y\":%ld,\"w\":%ld,\"h\":%ld},\"patterns\":[",
        enabled ? "true" : "false",
        focused ? "true" : "false",
        cx, cy,
        r.left, r.top, r.right - r.left, r.bottom - r.top);
      int pc = 0;
      if (has_inv) sb_append(&sb, pc++ ? ",\"invoke\"" : "\"invoke\"");
      if (has_val) sb_append(&sb, pc++ ? ",\"value\"" : "\"value\"");
      if (has_tog) sb_append(&sb, pc++ ? ",\"toggle\"" : "\"toggle\"");
      if (has_sel) sb_append(&sb, pc++ ? ",\"select\"" : "\"select\"");
      if (has_exp) sb_append(&sb, pc++ ? ",\"expand\"" : "\"expand\"");
      if (has_leg_act) sb_append(&sb, pc++ ? ",\"legacy_action\"" : "\"legacy_action\"");
      if (has_scr) sb_append(&sb, pc++ ? ",\"scroll\"" : "\"scroll\"");
      sb_append(&sb, "]}");
    }

    VariantClear(&v_inv); VariantClear(&v_val); VariantClear(&v_tog);
    VariantClear(&v_sel); VariantClear(&v_scr); VariantClear(&v_exp);
    VariantClear(&v_leg); VariantClear(&v_text); VariantClear(&v_leg_val); VariantClear(&v_leg_act);
    if (bname) SysFreeString(bname);
    IUIAutomationElement_Release(node);
  }

  sb_printf(&sb, "],\"count\":%d,\"scanned\":%d}", g_uia_count, total);
  free(role_filter);
  if (arr) IUIAutomationElementArray_Release(arr);
  IUIAutomationElement_Release(root);
  emit_ok(id, sb.data);
  sb_free(&sb);
}

static HRESULT uia_exec_action_on_elem(IUIAutomationElement *elem, const char *action, const char *text, const char *dir, const char **used_out) {
  HRESULT hr = E_FAIL;
  const char *used = action;
  if (strcmp(action, "invoke") == 0) {
    IUnknown *unk = NULL;
    if (SUCCEEDED(IUIAutomationElement_GetCurrentPattern(elem, UIA_InvokePatternId, &unk)) && unk) {
      IUIAutomationInvokePattern *inv = NULL;
      if (SUCCEEDED(IUnknown_QueryInterface(unk, &IID_IUIAutomationInvokePattern, (void **)&inv)) && inv) {
        hr = IUIAutomationInvokePattern_Invoke(inv);
        IUIAutomationInvokePattern_Release(inv);
        used = "invoke";
      }
      IUnknown_Release(unk);
    }
    if (FAILED(hr)) {
      unk = NULL;
      if (SUCCEEDED(IUIAutomationElement_GetCurrentPattern(elem, UIA_TogglePatternId, &unk)) && unk) {
        IUIAutomationTogglePattern *tog = NULL;
        if (SUCCEEDED(IUnknown_QueryInterface(unk, &IID_IUIAutomationTogglePattern, (void **)&tog)) && tog) {
          hr = IUIAutomationTogglePattern_Toggle(tog);
          IUIAutomationTogglePattern_Release(tog);
          used = "toggle";
        }
        IUnknown_Release(unk);
      }
    }
    if (FAILED(hr)) {
      unk = NULL;
      if (SUCCEEDED(IUIAutomationElement_GetCurrentPattern(elem, UIA_SelectionItemPatternId, &unk)) && unk) {
        IUIAutomationSelectionItemPattern *sel = NULL;
        if (SUCCEEDED(IUnknown_QueryInterface(unk, &IID_IUIAutomationSelectionItemPattern, (void **)&sel)) && sel) {
          hr = IUIAutomationSelectionItemPattern_Select(sel);
          IUIAutomationSelectionItemPattern_Release(sel);
          used = "select";
        }
        IUnknown_Release(unk);
      }
    }
    if (FAILED(hr)) {
      unk = NULL;
      if (SUCCEEDED(IUIAutomationElement_GetCurrentPattern(elem, UIA_ExpandCollapsePatternId, &unk)) && unk) {
        IUIAutomationExpandCollapsePattern *ec = NULL;
        if (SUCCEEDED(IUnknown_QueryInterface(unk, &IID_IUIAutomationExpandCollapsePattern, (void **)&ec)) && ec) {
          enum ExpandCollapseState st = ExpandCollapseState_Collapsed;
          IUIAutomationExpandCollapsePattern_get_CurrentExpandCollapseState(ec, &st);
          hr = (st == ExpandCollapseState_Expanded)
            ? IUIAutomationExpandCollapsePattern_Collapse(ec)
            : IUIAutomationExpandCollapsePattern_Expand(ec);
          IUIAutomationExpandCollapsePattern_Release(ec);
          used = "expand_collapse";
        }
        IUnknown_Release(unk);
      }
    }
    if (FAILED(hr)) {
      unk = NULL;
      if (SUCCEEDED(IUIAutomationElement_GetCurrentPattern(elem, UIA_LegacyIAccessiblePatternId, &unk)) && unk) {
        IUIAutomationLegacyIAccessiblePattern *leg = NULL;
        if (SUCCEEDED(IUnknown_QueryInterface(unk, &IID_IUIAutomationLegacyIAccessiblePattern, (void **)&leg)) && leg) {
          hr = IUIAutomationLegacyIAccessiblePattern_DoDefaultAction(leg);
          IUIAutomationLegacyIAccessiblePattern_Release(leg);
          used = "legacy_default_action";
        }
        IUnknown_Release(unk);
      }
    }
  } else if (strcmp(action, "set_value") == 0) {
    if (!text) return E_INVALIDARG;
    wchar_t *ws = utf8_to_wide(text);
    BSTR bstr = SysAllocString(ws ? ws : L"");
    IUnknown *unk = NULL;
    if (SUCCEEDED(IUIAutomationElement_GetCurrentPattern(elem, UIA_ValuePatternId, &unk)) && unk) {
      IUIAutomationValuePattern *vp = NULL;
      if (SUCCEEDED(IUnknown_QueryInterface(unk, &IID_IUIAutomationValuePattern, (void **)&vp)) && vp) {
        hr = IUIAutomationValuePattern_SetValue(vp, bstr);
        IUIAutomationValuePattern_Release(vp);
        used = "value";
      }
      IUnknown_Release(unk);
    }
    if (FAILED(hr)) {
      unk = NULL;
      if (SUCCEEDED(IUIAutomationElement_GetCurrentPattern(elem, UIA_LegacyIAccessiblePatternId, &unk)) && unk) {
        IUIAutomationLegacyIAccessiblePattern *leg = NULL;
        if (SUCCEEDED(IUnknown_QueryInterface(unk, &IID_IUIAutomationLegacyIAccessiblePattern, (void **)&leg)) && leg) {
          hr = IUIAutomationLegacyIAccessiblePattern_SetValue(leg, bstr);
          IUIAutomationLegacyIAccessiblePattern_Release(leg);
          used = "legacy_value";
        }
        IUnknown_Release(unk);
      }
    }
    SysFreeString(bstr);
    free(ws);
  } else if (strcmp(action, "toggle") == 0) {
    IUnknown *unk = NULL;
    if (SUCCEEDED(IUIAutomationElement_GetCurrentPattern(elem, UIA_TogglePatternId, &unk)) && unk) {
      IUIAutomationTogglePattern *tog = NULL;
      if (SUCCEEDED(IUnknown_QueryInterface(unk, &IID_IUIAutomationTogglePattern, (void **)&tog)) && tog) {
        hr = IUIAutomationTogglePattern_Toggle(tog);
        IUIAutomationTogglePattern_Release(tog);
        used = "toggle";
      }
      IUnknown_Release(unk);
    }
  } else if (strcmp(action, "select") == 0) {
    IUnknown *unk = NULL;
    if (SUCCEEDED(IUIAutomationElement_GetCurrentPattern(elem, UIA_SelectionItemPatternId, &unk)) && unk) {
      IUIAutomationSelectionItemPattern *sel = NULL;
      if (SUCCEEDED(IUnknown_QueryInterface(unk, &IID_IUIAutomationSelectionItemPattern, (void **)&sel)) && sel) {
        hr = IUIAutomationSelectionItemPattern_Select(sel);
        IUIAutomationSelectionItemPattern_Release(sel);
        used = "select";
      }
      IUnknown_Release(unk);
    }
  } else if (strcmp(action, "focus") == 0) {
    hr = IUIAutomationElement_SetFocus(elem);
    used = "focus";
  } else if (strcmp(action, "scroll") == 0) {
    IUnknown *unk = NULL;
    if (SUCCEEDED(IUIAutomationElement_GetCurrentPattern(elem, UIA_ScrollPatternId, &unk)) && unk) {
      IUIAutomationScrollPattern *sp = NULL;
      if (SUCCEEDED(IUnknown_QueryInterface(unk, &IID_IUIAutomationScrollPattern, (void **)&sp)) && sp) {
        enum ScrollAmount hAmt = ScrollAmount_NoAmount, vAmt = ScrollAmount_NoAmount;
        if (dir && strcmp(dir, "up") == 0) vAmt = ScrollAmount_LargeDecrement;
        else if (dir && strcmp(dir, "down") == 0) vAmt = ScrollAmount_LargeIncrement;
        else if (dir && strcmp(dir, "left") == 0) hAmt = ScrollAmount_LargeDecrement;
        else if (dir && strcmp(dir, "right") == 0) hAmt = ScrollAmount_LargeIncrement;
        hr = IUIAutomationScrollPattern_Scroll(sp, hAmt, vAmt);
        IUIAutomationScrollPattern_Release(sp);
        used = "scroll";
      }
      IUnknown_Release(unk);
    }
  }
  if (used_out) *used_out = used;
  return hr;
}

static void handle_uia_act(long long id, const char *req) {
  long long eid = 0;
  if (!json_get_i64(req, "elementId", &eid) || eid < 1 || eid > g_uia_count) {
    emit_error(id, "Gecersiz veya suresi dolmus UIA oge kimligi.");
    return;
  }
  IUIAutomationElement *elem = g_uia_table[eid - 1].elem;
  if (!elem) {
    emit_error(id, "UIA ogesi artik kullanilamiyor.");
    return;
  }
  BOOL is_pwd = FALSE;
  IUIAutomationElement_get_CurrentIsPassword(elem, &is_pwd);
  if (is_pwd) {
    emit_error(id, "Parola alanina erisim engellendi.");
    return;
  }

  char *action = json_get_str(req, "action");
  if (!action) {
    emit_error(id, "UIA eylemi eksik.");
    return;
  }
  char *text = strcmp(action, "set_value") == 0 ? json_get_str(req, "text") : NULL;
  char *dir = strcmp(action, "scroll") == 0 ? json_get_str(req, "direction") : NULL;
  if (strcmp(action, "set_value") == 0 && !text) {
    free(action);
    emit_error(id, "Yazilacak metin eksik.");
    return;
  }

  const char *used = action;
  HRESULT hr = uia_exec_action_on_elem(elem, action, text, dir, &used);
  free(text);
  free(dir);
  free(action);

  if (FAILED(hr)) {
    emit_error(id, "Bu UIA ogesi imlecsiz deseni desteklemiyor veya islem reddedildi.");
    return;
  }
  StrBuf sb;
  sb_init(&sb, 128);
  sb_printf(&sb, "{\"elementId\":%lld,\"patternUsed\":\"%s\",\"cursorFree\":true}", eid, used);
  emit_ok(id, sb.data);
  sb_free(&sb);
}

static void handle_uia_find_act(long long id, const char *req) {
  if (!g_uia) {
    emit_error(id, "UI Automation baslatilamadi.");
    return;
  }
  char *query_utf8 = json_get_str(req, "query");
  char *action = json_get_str(req, "action");
  if (!query_utf8 || !query_utf8[0] || !action || !action[0]) {
    free(query_utf8);
    free(action);
    emit_error(id, "query ve action gerekli.");
    return;
  }
  char *role_filter = json_get_str(req, "role");
  char *text = strcmp(action, "set_value") == 0 ? json_get_str(req, "text") : NULL;
  char *dir = strcmp(action, "scroll") == 0 ? json_get_str(req, "direction") : NULL;
  long long hwnd_val = 0, occurrence = 1, ex_pid = 0;
  json_get_i64(req, "hwnd", &hwnd_val);
  json_get_i64(req, "occurrence", &occurrence);
  json_get_i64(req, "excludePid", &ex_pid);
  if (occurrence < 1) occurrence = 1;

  wchar_t folded_query[256] = {0};
  wchar_t *wq = utf8_to_wide(query_utf8);
  if (wq) {
    fold_wstr_buf(wq, folded_query, 256);
    free(wq);
  }
  free(query_utf8);

  HWND hwnd = resolve_target_hwnd(hwnd_val, (DWORD)ex_pid);
  if (!hwnd || !IsWindow(hwnd)) {
    free(action); free(role_filter); free(text); free(dir);
    emit_error(id, "Hedef pencere bulunamadi.");
    return;
  }

  IUIAutomationElement *root = NULL;
  IUIAutomationCacheRequest *cache = g_uia_find_cache;
  IUIAutomationElementArray *arr = NULL;
  if (!g_interactive_cond || FAILED(IUIAutomation_ElementFromHandle(g_uia, hwnd, &root)) || !root) {
    if (root) IUIAutomationElement_Release(root);
    free(action); free(role_filter); free(text); free(dir);
    emit_error(id, "UIA agaci hazirlanamadi.");
    return;
  }

  if (cache) {
    IUIAutomationElement_FindAllBuildCache(root, TreeScope_Subtree, g_interactive_cond, cache, &arr);
  } else {
    IUIAutomationElement_FindAll(root, TreeScope_Subtree, g_interactive_cond, &arr);
  }

  int total = 0;
  if (arr) IUIAutomationElementArray_get_Length(arr, &total);
  DWORD start_tick = GetTickCount();

  IUIAutomationElement *best = NULL;
  int best_score = 0;
  RECT best_rect = {0, 0, 0, 0};
  wchar_t best_name[256] = {0};
  const char *best_role = "";
  int match_seen = 0;

  for (int i = 0; i < total; ++i) {
    if ((i & 31) == 0 && (DWORD)(GetTickCount() - start_tick) > 900u) break;
    IUIAutomationElement *node = NULL;
    if (FAILED(IUIAutomationElementArray_GetElement(arr, i, &node)) || !node) continue;

    BOOL is_pwd = FALSE, is_off = FALSE, enabled = TRUE;
    CONTROLTYPEID ct = 0;
    RECT r = {0, 0, 0, 0};
    BSTR bname = NULL;
    if (cache) {
      IUIAutomationElement_get_CachedIsPassword(node, &is_pwd);
      IUIAutomationElement_get_CachedIsOffscreen(node, &is_off);
      IUIAutomationElement_get_CachedControlType(node, &ct);
      IUIAutomationElement_get_CachedBoundingRectangle(node, &r);
      IUIAutomationElement_get_CachedName(node, &bname);
      IUIAutomationElement_get_CachedIsEnabled(node, &enabled);
    } else {
      IUIAutomationElement_get_CurrentIsPassword(node, &is_pwd);
      IUIAutomationElement_get_CurrentIsOffscreen(node, &is_off);
      IUIAutomationElement_get_CurrentControlType(node, &ct);
      IUIAutomationElement_get_CurrentBoundingRectangle(node, &r);
      IUIAutomationElement_get_CurrentName(node, &bname);
      IUIAutomationElement_get_CurrentIsEnabled(node, &enabled);
    }

    const char *role = control_type_name(ct);
    int score = 0;
    if (!is_pwd && !is_off && role && (r.right - r.left >= 4) && (r.bottom - r.top >= 4)) {
      if (!role_filter || !role_filter[0] || _stricmp(role, role_filter) == 0) {
        score = wstr_match_score(bname, folded_query);
        if (score > 0 && enabled) score += 10;
        if (score > 0 && (strcmp(role, "button") == 0 || strcmp(role, "link") == 0 || strcmp(role, "tab") == 0 || strcmp(role, "menuitem") == 0)) {
          score += 5;
        }
      }
    }

    if (score > 0) {
      match_seen++;
      if ((occurrence > 1 && match_seen == (int)occurrence) || (occurrence == 1 && score > best_score)) {
        if (best) IUIAutomationElement_Release(best);
        IUIAutomationElement_AddRef(node);
        best = node;
        best_score = score;
        best_rect = r;
        best_role = role;
        wcsncpy(best_name, bname ? bname : L"", 255);
        best_name[255] = L'\0';
        if (occurrence > 1 && match_seen == (int)occurrence) {
          if (bname) SysFreeString(bname);
          IUIAutomationElement_Release(node);
          break;
        }
        if (occurrence == 1 && score >= 115) {
          if (bname) SysFreeString(bname);
          IUIAutomationElement_Release(node);
          break;
        }
      }
    }

    if (bname) SysFreeString(bname);
    IUIAutomationElement_Release(node);
  }

  if (arr) IUIAutomationElementArray_Release(arr);
  IUIAutomationElement_Release(root);

  if (!best) {
    free(action); free(role_filter); free(text); free(dir);
    emit_error(id, "Eslestirilen UIA ogesi bulunamadi.");
    return;
  }

  int scr_w = GetSystemMetrics(SM_CXSCREEN);
  int scr_h = GetSystemMetrics(SM_CYSCREEN);
  if (scr_w <= 1) scr_w = 1920;
  if (scr_h <= 1) scr_h = 1080;
  int cx = (int)((long long)(best_rect.left + (best_rect.right - best_rect.left) / 2) * 1000LL / (scr_w - 1));
  int cy = (int)((long long)(best_rect.top + (best_rect.bottom - best_rect.top) / 2) * 1000LL / (scr_h - 1));
  if (cx < 0) cx = 0;
  if (cx > 1000) cx = 1000;
  if (cy < 0) cy = 0;
  if (cy > 1000) cy = 1000;

  const char *used = action;
  HRESULT hr = uia_exec_action_on_elem(best, action, text, dir, &used);
  IUIAutomationElement_Release(best);
  free(action); free(role_filter); free(text); free(dir);

  if (FAILED(hr)) {
    StrBuf err;
    sb_init(&err, 256);
    sb_printf(&err, "Oge bulundu (cx:%d, cy:%d) ancak UIA imlecsiz deseni desteklemiyor; Drive modunda click_at(%d,%d) deneyebilirsin.", cx, cy, cx, cy);
    emit_error(id, err.data);
    sb_free(&err);
    return;
  }

  StrBuf sb;
  sb_init(&sb, 512);
  sb_printf(&sb, "{\"matched\":true,\"role\":\"%s\",\"name\":", best_role);
  sb_json_wstr(&sb, best_name, 160);
  sb_printf(&sb, ",\"patternUsed\":\"%s\",\"cx\":%d,\"cy\":%d,\"cursorFree\":true}", used, cx, cy);
  emit_ok(id, sb.data);
  sb_free(&sb);
}

/* --- Native Core Audio & System Control (<1ms, cursor-free) --- */
static int open_audio_endpoint(IAudioEndpointVolume **out_vol) {
  *out_vol = NULL;
  IMMDeviceEnumerator *enm = NULL;
  IMMDevice *dev = NULL;
  HRESULT hr = CoCreateInstance(&MURSID_CLSID_MMDeviceEnumerator, NULL, CLSCTX_ALL,
    &MURSID_IID_IMMDeviceEnumerator, (void **)&enm);
  if (FAILED(hr) || !enm) return 0;
  hr = IMMDeviceEnumerator_GetDefaultAudioEndpoint(enm, eRender, eConsole, &dev);
  IMMDeviceEnumerator_Release(enm);
  if (FAILED(hr) || !dev) return 0;
  hr = IMMDevice_Activate(dev, &MURSID_IID_IAudioEndpointVolume, CLSCTX_ALL, NULL, (void **)out_vol);
  IMMDevice_Release(dev);
  return SUCCEEDED(hr) && *out_vol != NULL;
}

static void send_vk(WORD vk, int key_up);

static void handle_system(long long id, const char *req) {
  char *action = json_get_str(req, "action");
  if (!action) {
    emit_error(id, "Sistem eylemi eksik.");
    return;
  }

  if (strcmp(action, "volume_get") == 0 || strcmp(action, "volume_set") == 0 ||
      strcmp(action, "volume_delta") == 0 || strcmp(action, "volume_change") == 0 ||
      strcmp(action, "volume_mute") == 0) {
    IAudioEndpointVolume *vol = NULL;
    if (!open_audio_endpoint(&vol)) {
      free(action);
      emit_error(id, "Varsayilan ses aygiti acilamadi.");
      return;
    }
    float cur = 0.0f;
    BOOL muted = FALSE;
    IAudioEndpointVolume_GetMasterVolumeLevelScalar(vol, &cur);
    IAudioEndpointVolume_GetMute(vol, &muted);

    if (strcmp(action, "volume_set") == 0) {
      long long val = 50;
      json_get_i64(req, "value", &val);
      if (val < 0) val = 0;
      if (val > 100) val = 100;
      float next = (float)val / 100.0f;
      IAudioEndpointVolume_SetMasterVolumeLevelScalar(vol, next, NULL);
      if (val > 0 && muted) IAudioEndpointVolume_SetMute(vol, FALSE, NULL);
    } else if (strcmp(action, "volume_delta") == 0 || strcmp(action, "volume_change") == 0) {
      long long delta = 0;
      json_get_i64(req, "delta", &delta);
      long long cur_pct = (long long)(cur * 100.0f + 0.5f);
      long long next_pct = cur_pct + delta;
      if (next_pct < 0) next_pct = 0;
      if (next_pct > 100) next_pct = 100;
      IAudioEndpointVolume_SetMasterVolumeLevelScalar(vol, (float)next_pct / 100.0f, NULL);
      if (next_pct > 0 && muted) IAudioEndpointVolume_SetMute(vol, FALSE, NULL);
    } else if (strcmp(action, "volume_mute") == 0) {
      long long m = -1;
      json_get_bool_or_i64(req, "mute", &m);
      BOOL next_mute = (m < 0) ? !muted : (m != 0);
      IAudioEndpointVolume_SetMute(vol, next_mute, NULL);
    }

    IAudioEndpointVolume_GetMasterVolumeLevelScalar(vol, &cur);
    IAudioEndpointVolume_GetMute(vol, &muted);
    IAudioEndpointVolume_Release(vol);
    free(action);

    int pct = (int)(cur * 100.0f + 0.5f);
    StrBuf sb;
    sb_init(&sb, 128);
    sb_printf(&sb, "{\"volume\":%d,\"muted\":%s}", pct, muted ? "true" : "false");
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }

  if (strcmp(action, "media_play_pause") == 0 || strcmp(action, "media_next") == 0 ||
      strcmp(action, "media_prev") == 0 || strcmp(action, "media_stop") == 0) {
    WORD vk = VK_MEDIA_PLAY_PAUSE;
    if (strcmp(action, "media_next") == 0) vk = VK_MEDIA_NEXT_TRACK;
    else if (strcmp(action, "media_prev") == 0) vk = VK_MEDIA_PREV_TRACK;
    else if (strcmp(action, "media_stop") == 0) vk = VK_MEDIA_STOP;
    send_vk(vk, 0);
    Sleep(10);
    send_vk(vk, 1);
    StrBuf sb;
    sb_init(&sb, 128);
    sb_printf(&sb, "{\"mediaAction\":\"%s\",\"done\":true}", action);
    free(action);
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }

  if (strcmp(action, "lock_screen") == 0) {
    BOOL locked = LockWorkStation();
    free(action);
    if (locked) emit_ok(id, "{\"locked\":true}");
    else emit_error(id, "Oturum kilitlenemedi.");
    return;
  }

  if (strcmp(action, "system_info") == 0) {
    MEMORYSTATUSEX mem;
    ZeroMemory(&mem, sizeof(mem));
    mem.dwLength = sizeof(mem);
    GlobalMemoryStatusEx(&mem);
    SYSTEM_POWER_STATUS pwr;
    ZeroMemory(&pwr, sizeof(pwr));
    GetSystemPowerStatus(&pwr);
    int vol_pct = -1;
    BOOL muted = FALSE;
    IAudioEndpointVolume *vol = NULL;
    if (open_audio_endpoint(&vol)) {
      float cur = 0.0f;
      IAudioEndpointVolume_GetMasterVolumeLevelScalar(vol, &cur);
      IAudioEndpointVolume_GetMute(vol, &muted);
      vol_pct = (int)(cur * 100.0f + 0.5f);
      IAudioEndpointVolume_Release(vol);
    }
    long long ex_pid = 0;
    json_get_i64(req, "excludePid", &ex_pid);
    free(action);
    StrBuf sb;
    sb_init(&sb, 512);
    sb_printf(&sb,
      "{\"memoryLoadPercent\":%lu,\"totalRamMb\":%llu,\"availRamMb\":%llu,"
      "\"batteryPercent\":%d,\"acOnline\":%s,\"volume\":%d,\"muted\":%s",
      (unsigned long)mem.dwMemoryLoad,
      (unsigned long long)(mem.ullTotalPhys / (1024ULL * 1024ULL)),
      (unsigned long long)(mem.ullAvailPhys / (1024ULL * 1024ULL)),
      (pwr.BatteryLifePercent <= 100) ? (int)pwr.BatteryLifePercent : -1,
      (pwr.ACLineStatus == 1) ? "true" : "false",
      vol_pct, muted ? "true" : "false");
    append_active_window_json_ex(&sb, (DWORD)ex_pid);
    sb_append(&sb, "}");
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }

  free(action);
  emit_error(id, "Desteklenmeyen sistem eylemi.");
}

/* --- Native Cursor-Free Browser Tab Controller (Chrome/Edge/Brave/Opera/Firefox) --- */
static int is_browser_process(const wchar_t *pname) {
  if (!pname || !pname[0]) return 0;
  return _wcsicmp(pname, L"chrome") == 0 || _wcsicmp(pname, L"msedge") == 0 ||
         _wcsicmp(pname, L"brave") == 0 || _wcsicmp(pname, L"vivaldi") == 0 ||
         _wcsicmp(pname, L"opera") == 0 || _wcsicmp(pname, L"firefox") == 0 ||
         _wcsicmp(pname, L"arc") == 0 || _wcsicmp(pname, L"zen") == 0;
}

typedef struct { HWND found; } BrowserFindCtx;

static BOOL CALLBACK find_browser_cb(HWND hwnd, LPARAM data) {
  BrowserFindCtx *ctx = (BrowserFindCtx *)data;
  if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return TRUE;
  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  if (!pid) return TRUE;
  wchar_t pname[260] = {0};
  get_process_name(pid, pname, 260);
  if (is_browser_process(pname)) {
    ctx->found = hwnd;
    return FALSE;
  }
  return TRUE;
}

static HWND resolve_browser_hwnd(long long hwnd_val) {
  if (hwnd_val > 0 && IsWindow((HWND)(intptr_t)hwnd_val)) return (HWND)(intptr_t)hwnd_val;
  HWND fg = GetForegroundWindow();
  if (fg && IsWindow(fg)) {
    DWORD pid = 0;
    GetWindowThreadProcessId(fg, &pid);
    wchar_t pname[260] = {0};
    get_process_name(pid, pname, 260);
    if (is_browser_process(pname)) return fg;
  }
  BrowserFindCtx ctx = {NULL};
  EnumWindows(find_browser_cb, (LPARAM)&ctx);
  return ctx.found;
}

typedef struct {
  IUIAutomationElement *elem;
  wchar_t title[256];
  BOOL selected;
  RECT rect;
} BrowserTabInfo;

static int cmp_tabs_horizontal(const void *a, const void *b) {
  const BrowserTabInfo *ta = (const BrowserTabInfo *)a;
  const BrowserTabInfo *tb = (const BrowserTabInfo *)b;
  if (ta->rect.left != tb->rect.left) return (ta->rect.left < tb->rect.left) ? -1 : 1;
  return (ta->rect.top < tb->rect.top) ? -1 : (ta->rect.top > tb->rect.top ? 1 : 0);
}

static int cmp_tabs_vertical(const void *a, const void *b) {
  const BrowserTabInfo *ta = (const BrowserTabInfo *)a;
  const BrowserTabInfo *tb = (const BrowserTabInfo *)b;
  if (ta->rect.top != tb->rect.top) return (ta->rect.top < tb->rect.top) ? -1 : 1;
  return (ta->rect.left < tb->rect.left) ? -1 : (ta->rect.left > tb->rect.left ? 1 : 0);
}

static int close_tab_elem_uia(IUIAutomationElement *tab_elem) {
  VARIANT v;
  VariantInit(&v);
  v.vt = VT_I4;
  v.lVal = UIA_ButtonControlTypeId;
  IUIAutomationCondition *btn_cond = NULL;
  if (FAILED(IUIAutomation_CreatePropertyCondition(g_uia, UIA_ControlTypePropertyId, v, &btn_cond)) || !btn_cond) {
    return 0;
  }
  IUIAutomationElementArray *btns = NULL;
  IUIAutomationElement_FindAll(tab_elem, TreeScope_Descendants, btn_cond, &btns);
  IUIAutomationCondition_Release(btn_cond);
  if (!btns) return 0;

  int n = 0;
  IUIAutomationElementArray_get_Length(btns, &n);
  IUIAutomationElement *close_btn = NULL;
  IUIAutomationElement *fallback_btn = NULL;
  for (int i = 0; i < n; ++i) {
    IUIAutomationElement *b = NULL;
    if (FAILED(IUIAutomationElementArray_GetElement(btns, i, &b)) || !b) continue;
    BSTR bn = NULL;
    IUIAutomationElement_get_CurrentName(b, &bn);
    int is_close = bn && (wstr_match_score(bn, L"kapat") > 0 || wstr_match_score(bn, L"close") > 0);
    if (bn) SysFreeString(bn);
    if (is_close) {
      if (close_btn) IUIAutomationElement_Release(close_btn);
      close_btn = b;
      break;
    }
    if (fallback_btn) IUIAutomationElement_Release(fallback_btn);
    fallback_btn = b;
  }
  IUIAutomationElementArray_Release(btns);
  if (!close_btn) {
    close_btn = fallback_btn;
    fallback_btn = NULL;
  }
  if (fallback_btn) IUIAutomationElement_Release(fallback_btn);
  if (!close_btn) return 0;

  const char *used = NULL;
  HRESULT hr = uia_exec_action_on_elem(close_btn, "invoke", NULL, NULL, &used);
  IUIAutomationElement_Release(close_btn);
  return SUCCEEDED(hr) ? 1 : 0;
}

static int invoke_matching_button_in_scope(IUIAutomationElement *scope_elem, IUIAutomationCondition *btn_cond, const wchar_t **needles, int needle_count, int max_scan) {
  IUIAutomationElementArray *btns = NULL;
  IUIAutomationElement_FindAll(scope_elem, TreeScope_Subtree, btn_cond, &btns);
  if (!btns) return 0;

  int n = 0, ok = 0;
  IUIAutomationElementArray_get_Length(btns, &n);
  if (n > max_scan) n = max_scan;
  DWORD start_tick = GetTickCount();
  for (int i = 0; i < n && !ok; ++i) {
    if ((i & 15) == 0 && (DWORD)(GetTickCount() - start_tick) > 450u) break;
    IUIAutomationElement *b = NULL;
    if (FAILED(IUIAutomationElementArray_GetElement(btns, i, &b)) || !b) continue;
    BSTR bn = NULL;
    IUIAutomationElement_get_CurrentName(b, &bn);
    if (bn && bn[0]) {
      for (int k = 0; k < needle_count; ++k) {
        if (wstr_match_score(bn, needles[k]) > 0) {
          const char *used = NULL;
          if (SUCCEEDED(uia_exec_action_on_elem(b, "invoke", NULL, NULL, &used))) {
            ok = 1;
          }
          break;
        }
      }
    }
    if (bn) SysFreeString(bn);
    IUIAutomationElement_Release(b);
  }
  IUIAutomationElementArray_Release(btns);
  return ok;
}

static int invoke_browser_toolbar_button(IUIAutomationElement *root, const wchar_t **needles, int needle_count) {
  VARIANT v_tb, v_btn;
  VariantInit(&v_tb); v_tb.vt = VT_I4; v_tb.lVal = UIA_ToolBarControlTypeId;
  VariantInit(&v_btn); v_btn.vt = VT_I4; v_btn.lVal = UIA_ButtonControlTypeId;
  IUIAutomationCondition *tb_cond = NULL, *btn_cond = NULL;
  IUIAutomation_CreatePropertyCondition(g_uia, UIA_ControlTypePropertyId, v_tb, &tb_cond);
  IUIAutomation_CreatePropertyCondition(g_uia, UIA_ControlTypePropertyId, v_btn, &btn_cond);
  if (!btn_cond) {
    if (tb_cond) IUIAutomationCondition_Release(tb_cond);
    return 0;
  }

  int ok = 0;
  IUIAutomationElement *toolbar = NULL;
  if (tb_cond && SUCCEEDED(IUIAutomationElement_FindFirst(root, TreeScope_Subtree, tb_cond, &toolbar)) && toolbar) {
    ok = invoke_matching_button_in_scope(toolbar, btn_cond, needles, needle_count, 80);
    IUIAutomationElement_Release(toolbar);
  }
  if (!ok) {
    ok = invoke_matching_button_in_scope(root, btn_cond, needles, needle_count, 160);
  }
  if (tb_cond) IUIAutomationCondition_Release(tb_cond);
  IUIAutomationCondition_Release(btn_cond);
  return ok;
}

static void handle_browser_tabs(long long id, const char *req) {
  if (!g_uia) {
    emit_error(id, "UI Automation baslatilamadi.");
    return;
  }
  char *action = json_get_str(req, "action");
  if (!action) {
    emit_error(id, "Tarayici sekme eylemi eksik.");
    return;
  }
  long long hwnd_val = 0, tab_index = 0;
  int has_index = json_get_i64(req, "index", &tab_index);
  json_get_i64(req, "hwnd", &hwnd_val);
  char *query_utf8 = json_get_str(req, "query");
  wchar_t folded_query[256] = {0};
  if (query_utf8 && query_utf8[0]) {
    wchar_t *wq = utf8_to_wide(query_utf8);
    if (wq) {
      fold_wstr_buf(wq, folded_query, 256);
      free(wq);
    }
  }
  free(query_utf8);

  HWND hwnd = resolve_browser_hwnd(hwnd_val);
  if (!hwnd || !IsWindow(hwnd)) {
    free(action);
    emit_error(id, "Acik tarayici penceresi bulunamadi.");
    return;
  }

  IUIAutomationElement *root = NULL;
  if (FAILED(IUIAutomation_ElementFromHandle(g_uia, hwnd, &root)) || !root) {
    free(action);
    emit_error(id, "Tarayici penceresi UIA ile okunamadi.");
    return;
  }

  if (strcmp(action, "back") == 0 || strcmp(action, "forward") == 0 ||
      strcmp(action, "reload") == 0 || strcmp(action, "new_tab") == 0) {
    const wchar_t *back_n[] = {L"geri", L"back"};
    const wchar_t *fwd_n[] = {L"ileri", L"forward"};
    const wchar_t *rel_n[] = {L"yenile", L"reload", L"refresh"};
    const wchar_t *new_n[] = {L"yeni sekme", L"new tab"};
    int ok = 0;
    if (strcmp(action, "back") == 0) ok = invoke_browser_toolbar_button(root, back_n, 2);
    else if (strcmp(action, "forward") == 0) ok = invoke_browser_toolbar_button(root, fwd_n, 2);
    else if (strcmp(action, "reload") == 0) ok = invoke_browser_toolbar_button(root, rel_n, 3);
    else ok = invoke_browser_toolbar_button(root, new_n, 2);
    IUIAutomationElement_Release(root);
    if (!ok) {
      free(action);
      emit_error(id, "Tarayici arac cubugu dugmesi bulunamadi veya tiklanamadi.");
      return;
    }
    StrBuf sb;
    sb_init(&sb, 128);
    sb_printf(&sb, "{\"action\":\"%s\",\"hwnd\":%lld,\"done\":true,\"cursorFree\":true}", action, (long long)(intptr_t)hwnd);
    free(action);
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }

  IUIAutomationCacheRequest *cache = g_uia_tab_cache;
  IUIAutomationElementArray *arr = NULL;
  if (!g_tab_cond) {
    IUIAutomationElement_Release(root);
    free(action);
    emit_error(id, "UIA sekme kosulu olusturulamadi.");
    return;
  }
  IUIAutomationElement *tab_scope = root;
  IUIAutomationElement *tab_strip = NULL;
  if (g_tab_container_cond &&
      SUCCEEDED(IUIAutomationElement_FindFirst(root, TreeScope_Subtree, g_tab_container_cond, &tab_strip)) &&
      tab_strip) {
    tab_scope = tab_strip;
  }
  if (cache) {
    IUIAutomationElement_FindAllBuildCache(tab_scope, TreeScope_Subtree, g_tab_cond, cache, &arr);
  } else {
    IUIAutomationElement_FindAll(tab_scope, TreeScope_Subtree, g_tab_cond, &arr);
  }
  int initial_total = 0;
  if (arr) IUIAutomationElementArray_get_Length(arr, &initial_total);
  if (tab_strip && initial_total == 0) {
    if (arr) { IUIAutomationElementArray_Release(arr); arr = NULL; }
    if (cache) IUIAutomationElement_FindAllBuildCache(root, TreeScope_Subtree, g_tab_cond, cache, &arr);
    else IUIAutomationElement_FindAll(root, TreeScope_Subtree, g_tab_cond, &arr);
  }
  if (tab_strip) IUIAutomationElement_Release(tab_strip);
  IUIAutomationElement_Release(root);

  BrowserTabInfo tabs[128];
  int tcount = 0;
  int total = 0;
  if (arr) IUIAutomationElementArray_get_Length(arr, &total);
  for (int i = 0; i < total && tcount < 128; ++i) {
    IUIAutomationElement *node = NULL;
    if (FAILED(IUIAutomationElementArray_GetElement(arr, i, &node)) || !node) continue;
    BOOL is_off = FALSE;
    RECT r = {0, 0, 0, 0};
    BSTR bn = NULL;
    VARIANT v_sel;
    VariantInit(&v_sel);
    if (cache) {
      IUIAutomationElement_get_CachedIsOffscreen(node, &is_off);
      IUIAutomationElement_get_CachedBoundingRectangle(node, &r);
      IUIAutomationElement_get_CachedName(node, &bn);
      IUIAutomationElement_GetCachedPropertyValue(node, UIA_SelectionItemIsSelectedPropertyId, &v_sel);
    } else {
      IUIAutomationElement_get_CurrentIsOffscreen(node, &is_off);
      IUIAutomationElement_get_CurrentBoundingRectangle(node, &r);
      IUIAutomationElement_get_CurrentName(node, &bn);
      IUIAutomationElement_GetCurrentPropertyValue(node, UIA_SelectionItemIsSelectedPropertyId, &v_sel);
    }
    if (!is_off && (r.right - r.left >= 10) && (r.bottom - r.top >= 10) && bn && bn[0]) {
      IUIAutomationElement_AddRef(node);
      tabs[tcount].elem = node;
      wcsncpy(tabs[tcount].title, bn, 255);
      tabs[tcount].title[255] = L'\0';
      tabs[tcount].selected = (v_sel.vt == VT_BOOL && v_sel.boolVal == VARIANT_TRUE) ? TRUE : FALSE;
      tabs[tcount].rect = r;
      tcount++;
    }
    VariantClear(&v_sel);
    if (bn) SysFreeString(bn);
    IUIAutomationElement_Release(node);
  }
  if (arr) IUIAutomationElementArray_Release(arr);

  if (tcount >= 2) {
    int dx = abs((int)(tabs[1].rect.left - tabs[0].rect.left));
    int dy = abs((int)(tabs[1].rect.top - tabs[0].rect.top));
    qsort(tabs, (size_t)tcount, sizeof(BrowserTabInfo), dy > dx ? cmp_tabs_vertical : cmp_tabs_horizontal);
  }

  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  wchar_t pname[260] = {0};
  get_process_name(pid, pname, 260);

  if (strcmp(action, "list") == 0) {
    StrBuf sb;
    sb_init(&sb, 4096);
    sb_printf(&sb, "{\"hwnd\":%lld,\"processName\":", (long long)(intptr_t)hwnd);
    sb_json_wstr(&sb, pname, 128);
    sb_printf(&sb, ",\"count\":%d,\"tabs\":[", tcount);
    for (int i = 0; i < tcount; ++i) {
      if (i > 0) sb_append(&sb, ",");
      sb_printf(&sb, "{\"index\":%d,\"selected\":%s,\"title\":", i + 1, tabs[i].selected ? "true" : "false");
      sb_json_wstr(&sb, tabs[i].title, 180);
      sb_append(&sb, "}");
    }
    sb_append(&sb, "]}");
    for (int i = 0; i < tcount; ++i) IUIAutomationElement_Release(tabs[i].elem);
    free(action);
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }

  if (tcount == 0) {
    free(action);
    emit_error(id, "Tarayicida gorunur sekme bulunamadi.");
    return;
  }

  if (strcmp(action, "activate") == 0 || strcmp(action, "close") == 0) {
    int target_i = -1;
    if (has_index && tab_index != 0) {
      if (tab_index < 0) target_i = tcount + (int)tab_index;
      else target_i = (int)tab_index - 1;
      if (target_i < 0 || target_i >= tcount) target_i = -1;
    } else if (folded_query[0]) {
      int best_sc = 0;
      for (int i = 0; i < tcount; ++i) {
        int sc = wstr_match_score(tabs[i].title, folded_query);
        if (sc > best_sc) {
          best_sc = sc;
          target_i = i;
        }
      }
    } else {
      for (int i = 0; i < tcount; ++i) {
        if (tabs[i].selected) { target_i = i; break; }
      }
    }

    if (target_i < 0) {
      for (int i = 0; i < tcount; ++i) IUIAutomationElement_Release(tabs[i].elem);
      free(action);
      emit_error(id, "Belirtilen sekme bulunamadi.");
      return;
    }

    int ok = 0;
    if (strcmp(action, "activate") == 0) {
      const char *used = NULL;
      ok = SUCCEEDED(uia_exec_action_on_elem(tabs[target_i].elem, "select", NULL, NULL, &used)) ||
           SUCCEEDED(uia_exec_action_on_elem(tabs[target_i].elem, "invoke", NULL, NULL, &used));
    } else {
      ok = close_tab_elem_uia(tabs[target_i].elem);
    }

    StrBuf sb;
    sb_init(&sb, 512);
    if (ok) {
      sb_printf(&sb, "{\"action\":\"%s\",\"index\":%d,\"totalBefore\":%d,\"title\":", action, target_i + 1, tcount);
      sb_json_wstr(&sb, tabs[target_i].title, 180);
      sb_append(&sb, ",\"cursorFree\":true}");
    }
    for (int i = 0; i < tcount; ++i) IUIAutomationElement_Release(tabs[i].elem);
    free(action);
    if (ok) emit_ok(id, sb.data);
    else emit_error(id, "Sekme eylemi uygulanamadi.");
    sb_free(&sb);
    return;
  }

  if (strcmp(action, "close_matching") == 0) {
    if (!folded_query[0]) {
      for (int i = 0; i < tcount; ++i) IUIAutomationElement_Release(tabs[i].elem);
      free(action);
      emit_error(id, "close_matching icin query gerekli.");
      return;
    }
    int closed = 0;
    StrBuf titles;
    sb_init(&titles, 512);
    sb_append(&titles, "[");
    for (int i = tcount - 1; i >= 0; --i) {
      if (wstr_match_score(tabs[i].title, folded_query) > 0) {
        if (close_tab_elem_uia(tabs[i].elem)) {
          if (closed > 0) sb_append(&titles, ",");
          sb_json_wstr(&titles, tabs[i].title, 120);
          closed++;
          Sleep(10);
        }
      }
    }
    sb_append(&titles, "]");
    for (int i = 0; i < tcount; ++i) IUIAutomationElement_Release(tabs[i].elem);
    free(action);
    StrBuf sb;
    sb_init(&sb, titles.len + 256);
    sb_printf(&sb, "{\"closedCount\":%d,\"totalBefore\":%d,\"closedTitles\":%s,\"cursorFree\":true}",
      closed, tcount, titles.data);
    sb_free(&titles);
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }

  for (int i = 0; i < tcount; ++i) IUIAutomationElement_Release(tabs[i].elem);
  free(action);
  emit_error(id, "Desteklenmeyen tarayici sekme eylemi.");
}

/* --- Native Cursor-Free Background Window Scroll --- */
static void handle_scroll_window(long long id, const char *req) {
  char *dir = json_get_str(req, "direction");
  if (!dir) dir = _strdup("down");
  long long hwnd_val = 0, steps = 3, ex_pid = 0;
  json_get_i64(req, "hwnd", &hwnd_val);
  json_get_i64(req, "steps", &steps);
  json_get_i64(req, "excludePid", &ex_pid);
  if (steps < 1) steps = 1;
  if (steps > 15) steps = 15;
  char *mode = json_get_str(req, "mode");
  int is_small = mode && strcmp(mode, "small") == 0;
  free(mode);

  HWND hwnd = resolve_target_hwnd(hwnd_val, (DWORD)ex_pid);
  if (!hwnd || !IsWindow(hwnd)) {
    free(dir);
    emit_error(id, "Kaydirilacak pencere bulunamadi.");
    return;
  }

  int used_uia = 0;
  if (g_uia && g_scroll_cond) {
    IUIAutomationElement *root = NULL;
    if (SUCCEEDED(IUIAutomation_ElementFromHandle(g_uia, hwnd, &root)) && root) {
      IUIAutomationCacheRequest *cache = g_uia_scroll_cache;
      IUIAutomationElementArray *arr = NULL;
      if (cache) {
        IUIAutomationElement_FindAllBuildCache(root, TreeScope_Subtree, g_scroll_cond, cache, &arr);
      }
      IUIAutomationElement *best = NULL;
      long long best_area = 0;
      int total = 0;
      if (arr) IUIAutomationElementArray_get_Length(arr, &total);
      for (int i = 0; i < total && i < 64; ++i) {
        IUIAutomationElement *node = NULL;
        if (FAILED(IUIAutomationElementArray_GetElement(arr, i, &node)) || !node) continue;
        BOOL off = FALSE;
        RECT r = {0, 0, 0, 0};
        if (cache) {
          IUIAutomationElement_get_CachedIsOffscreen(node, &off);
          IUIAutomationElement_get_CachedBoundingRectangle(node, &r);
        }
        long long area = (long long)(r.right - r.left) * (long long)(r.bottom - r.top);
        if (!off && area > best_area && (r.right - r.left) > 120 && (r.bottom - r.top) > 120) {
          if (best) IUIAutomationElement_Release(best);
          IUIAutomationElement_AddRef(node);
          best = node;
          best_area = area;
        }
        IUIAutomationElement_Release(node);
      }
      if (arr) IUIAutomationElementArray_Release(arr);
      IUIAutomationElement_Release(root);

      if (best) {
        IUnknown *unk = NULL;
        if (SUCCEEDED(IUIAutomationElement_GetCurrentPattern(best, UIA_ScrollPatternId, &unk)) && unk) {
          IUIAutomationScrollPattern *sp = NULL;
          if (SUCCEEDED(IUnknown_QueryInterface(unk, &IID_IUIAutomationScrollPattern, (void **)&sp)) && sp) {
            enum ScrollAmount hAmt = ScrollAmount_NoAmount, vAmt = ScrollAmount_NoAmount;
            if (strcmp(dir, "up") == 0) vAmt = is_small ? ScrollAmount_SmallDecrement : ScrollAmount_LargeDecrement;
            else if (strcmp(dir, "down") == 0) vAmt = is_small ? ScrollAmount_SmallIncrement : ScrollAmount_LargeIncrement;
            else if (strcmp(dir, "left") == 0) hAmt = is_small ? ScrollAmount_SmallDecrement : ScrollAmount_LargeDecrement;
            else if (strcmp(dir, "right") == 0) hAmt = is_small ? ScrollAmount_SmallIncrement : ScrollAmount_LargeIncrement;
            for (long long s = 0; s < steps; ++s) {
              if (SUCCEEDED(IUIAutomationScrollPattern_Scroll(sp, hAmt, vAmt))) used_uia = 1;
              else break;
            }
            IUIAutomationScrollPattern_Release(sp);
          }
          IUnknown_Release(unk);
        }
        IUIAutomationElement_Release(best);
      }
    }
  }

  if (!used_uia) {
    RECT wr;
    GetWindowRect(hwnd, &wr);
    int cx = wr.left + (wr.right - wr.left) / 2;
    int cy = wr.top + (wr.bottom - wr.top) / 2;
    POINT pt = {cx, cy};
    ScreenToClient(hwnd, &pt);
    HWND child = ChildWindowFromPointEx(hwnd, pt, CWP_SKIPINVISIBLE | CWP_SKIPDISABLED);
    HWND target = (child && IsWindow(child)) ? child : hwnd;
    int sign = (strcmp(dir, "up") == 0 || strcmp(dir, "right") == 0) ? 1 : -1;
    UINT msg = (strcmp(dir, "left") == 0 || strcmp(dir, "right") == 0) ? WM_MOUSEHWHEEL : WM_MOUSEWHEEL;
    int delta_per = (is_small ? 1 : 3) * WHEEL_DELTA * sign;
    LPARAM lp = MAKELPARAM(cx, cy);
    for (long long s = 0; s < steps; ++s) {
      PostMessageW(target, msg, MAKEWPARAM(0, (WORD)(SHORT)delta_per), lp);
    }
  }

  StrBuf sb;
  sb_init(&sb, 160);
  sb_printf(&sb, "{\"scrolled\":true,\"method\":\"%s\",\"direction\":\"%s\",\"steps\":%lld,\"cursorFree\":true}",
    used_uia ? "uia_scroll" : "wm_mousewheel", dir, steps);
  free(dir);
  emit_ok(id, sb.data);
  sb_free(&sb);
}

/* --- Tagged SendInput fallback (Physical mouse/keyboard with MURSID_INPUT_TAG) --- */
static void send_mouse_abs(int x, int y, DWORD flags, DWORD mouse_data) {
  int vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
  int vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
  int vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
  int vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
  if (vw <= 1) vw = 1920;
  if (vh <= 1) vh = 1080;
  long long ox = (long long)x - (long long)vx;
  long long oy = (long long)y - (long long)vy;
  if (ox < 0) ox = 0;
  if (ox >= vw) ox = vw - 1;
  if (oy < 0) oy = 0;
  if (oy >= vh) oy = vh - 1;
  LONG nx = (LONG)(((2LL * ox + 1LL) * 32768LL) / (long long)vw);
  LONG ny = (LONG)(((2LL * oy + 1LL) * 32768LL) / (long long)vh);
  INPUT inp;
  ZeroMemory(&inp, sizeof(inp));
  inp.type = INPUT_MOUSE;
  inp.mi.dx = nx;
  inp.mi.dy = ny;
  inp.mi.mouseData = mouse_data;
  inp.mi.dwFlags = flags | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
  inp.mi.dwExtraInfo = MURSID_INPUT_TAG;
  SendInput(1, &inp, sizeof(INPUT));
}

static int is_extended_vk(WORD vk) {
  switch (vk) {
    case VK_LWIN:
    case VK_RWIN:
    case VK_APPS:
    case VK_RCONTROL:
    case VK_RMENU:
    case VK_INSERT:
    case VK_DELETE:
    case VK_HOME:
    case VK_END:
    case VK_PRIOR:
    case VK_NEXT:
    case VK_LEFT:
    case VK_RIGHT:
    case VK_UP:
    case VK_DOWN:
    case VK_DIVIDE:
    case VK_NUMLOCK:
    case VK_SNAPSHOT:
      return 1;
    default:
      return 0;
  }
}

static void send_vk(WORD vk, int key_up) {
  UINT sc = MapVirtualKeyW(vk, MAPVK_VK_TO_VSC_EX);
  int ext = is_extended_vk(vk) || ((sc >> 8) == 0xE0);
  INPUT inp;
  ZeroMemory(&inp, sizeof(inp));
  inp.type = INPUT_KEYBOARD;
  inp.ki.wVk = vk;
  inp.ki.wScan = (WORD)(sc & 0xFF);
  inp.ki.dwFlags = (key_up ? KEYEVENTF_KEYUP : 0) | (ext ? KEYEVENTF_EXTENDEDKEY : 0);
  inp.ki.dwExtraInfo = MURSID_INPUT_TAG;
  SendInput(1, &inp, sizeof(INPUT));
}

static WORD map_key_name(const char *name) {
  if (_stricmp(name, "enter") == 0) return VK_RETURN;
  if (_stricmp(name, "tab") == 0) return VK_TAB;
  if (_stricmp(name, "esc") == 0 || _stricmp(name, "escape") == 0) return VK_ESCAPE;
  if (_stricmp(name, "backspace") == 0) return VK_BACK;
  if (_stricmp(name, "delete") == 0) return VK_DELETE;
  if (_stricmp(name, "space") == 0) return VK_SPACE;
  if (_stricmp(name, "up") == 0) return VK_UP;
  if (_stricmp(name, "down") == 0) return VK_DOWN;
  if (_stricmp(name, "left") == 0) return VK_LEFT;
  if (_stricmp(name, "right") == 0) return VK_RIGHT;
  if (_stricmp(name, "home") == 0) return VK_HOME;
  if (_stricmp(name, "end") == 0) return VK_END;
  if (_stricmp(name, "pageup") == 0) return VK_PRIOR;
  if (_stricmp(name, "pagedown") == 0) return VK_NEXT;
  if (_stricmp(name, "f1") == 0) return VK_F1;
  if (_stricmp(name, "f2") == 0) return VK_F2;
  if (_stricmp(name, "f3") == 0) return VK_F3;
  if (_stricmp(name, "f4") == 0) return VK_F4;
  if (_stricmp(name, "f5") == 0) return VK_F5;
  if (_stricmp(name, "f6") == 0) return VK_F6;
  if (_stricmp(name, "f7") == 0) return VK_F7;
  if (_stricmp(name, "f8") == 0) return VK_F8;
  if (_stricmp(name, "f9") == 0) return VK_F9;
  if (_stricmp(name, "f10") == 0) return VK_F10;
  if (_stricmp(name, "f11") == 0) return VK_F11;
  if (_stricmp(name, "f12") == 0) return VK_F12;
  if (_stricmp(name, "plus") == 0 || _stricmp(name, "equal") == 0) return VK_OEM_PLUS;
  if (_stricmp(name, "minus") == 0) return VK_OEM_MINUS;
  if (_stricmp(name, "printscreen") == 0) return VK_SNAPSHOT;
  if (_stricmp(name, "media_play_pause") == 0) return VK_MEDIA_PLAY_PAUSE;
  if (_stricmp(name, "media_next") == 0) return VK_MEDIA_NEXT_TRACK;
  if (_stricmp(name, "media_prev") == 0) return VK_MEDIA_PREV_TRACK;
  if (_stricmp(name, "volume_up") == 0) return VK_VOLUME_UP;
  if (_stricmp(name, "volume_down") == 0) return VK_VOLUME_DOWN;
  if (_stricmp(name, "volume_mute") == 0) return VK_VOLUME_MUTE;
  if (_stricmp(name, "ctrl") == 0 || _stricmp(name, "control") == 0) return VK_CONTROL;
  if (_stricmp(name, "alt") == 0) return VK_MENU;
  if (_stricmp(name, "shift") == 0) return VK_SHIFT;
  if (_stricmp(name, "win") == 0 || _stricmp(name, "command") == 0) return VK_LWIN;
  if (strlen(name) == 1 && isalnum((unsigned char)name[0])) return (WORD)toupper((unsigned char)name[0]);
  return 0;
}

static void handle_input_inner(long long id, const char *req) {
  char *action = json_get_str(req, "action");
  if (!action) {
    emit_error(id, "Giris eylemi eksik.");
    return;
  }
  if (strcmp(action, "click") == 0 || strcmp(action, "double_click") == 0 || strcmp(action, "right_click") == 0) {
    long long x = 0, y = 0;
    json_get_i64(req, "x", &x);
    json_get_i64(req, "y", &y);
    int is_right = strcmp(action, "right_click") == 0;
    int is_double = strcmp(action, "double_click") == 0;
    DWORD down_f = is_right ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN;
    DWORD up_f = is_right ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP;
    send_mouse_abs((int)x, (int)y, MOUSEEVENTF_MOVE, 0);
    Sleep(1);
    send_mouse_abs((int)x, (int)y, down_f, 0);
    send_mouse_abs((int)x, (int)y, up_f, 0);
    if (is_double) {
      Sleep(10);
      send_mouse_abs((int)x, (int)y, down_f, 0);
      send_mouse_abs((int)x, (int)y, up_f, 0);
    }
    free(action);
    emit_ok(id, "{\"done\":true}");
    return;
  }
  if (strcmp(action, "drag") == 0) {
    long long x1 = 0, y1 = 0, x2 = 0, y2 = 0;
    json_get_i64(req, "x1", &x1); json_get_i64(req, "y1", &y1);
    json_get_i64(req, "x2", &x2); json_get_i64(req, "y2", &y2);
    send_mouse_abs((int)x1, (int)y1, MOUSEEVENTF_MOVE, 0);
    Sleep(2);
    send_mouse_abs((int)x1, (int)y1, MOUSEEVENTF_LEFTDOWN, 0);
    Sleep(4);
    send_mouse_abs((int)x2, (int)y2, MOUSEEVENTF_MOVE, 0);
    Sleep(4);
    send_mouse_abs((int)x2, (int)y2, MOUSEEVENTF_LEFTUP, 0);
    free(action);
    emit_ok(id, "{\"done\":true}");
    return;
  }
  if (strcmp(action, "scroll") == 0) {
    char *dir = json_get_str(req, "direction");
    long long ticks = 5, sx = -1, sy = -1;
    int has_x = json_get_i64(req, "x", &sx);
    int has_y = json_get_i64(req, "y", &sy);
    json_get_i64(req, "ticks", &ticks);
    if (ticks < 1) ticks = 1;
    if (ticks > 24) ticks = 24;
    if (has_x && has_y && sx >= 0 && sy >= 0) {
      send_mouse_abs((int)sx, (int)sy, MOUSEEVENTF_MOVE, 0);
      Sleep(1);
    } else {
      HWND fg = GetForegroundWindow();
      RECT fr;
      POINT cur;
      if (fg && GetWindowRect(fg, &fr) && GetCursorPos(&cur)) {
        int pad_x = (fr.right - fr.left) / 10;
        int pad_y = (fr.bottom - fr.top) / 8;
        if (cur.x < fr.left + pad_x || cur.x > fr.right - pad_x ||
            cur.y < fr.top + pad_y || cur.y > fr.bottom - pad_y) {
          send_mouse_abs(fr.left + (fr.right - fr.left) / 2, fr.top + (fr.bottom - fr.top) / 2, MOUSEEVENTF_MOVE, 0);
          Sleep(1);
        }
      }
    }
    INPUT inp;
    ZeroMemory(&inp, sizeof(inp));
    inp.type = INPUT_MOUSE;
    inp.mi.dwExtraInfo = MURSID_INPUT_TAG;
    if (dir && (strcmp(dir, "left") == 0 || strcmp(dir, "right") == 0)) {
      inp.mi.dwFlags = MOUSEEVENTF_HWHEEL;
      inp.mi.mouseData = (DWORD)((strcmp(dir, "left") == 0 ? -1 : 1) * (int)ticks * WHEEL_DELTA);
    } else {
      inp.mi.dwFlags = MOUSEEVENTF_WHEEL;
      inp.mi.mouseData = (DWORD)((dir && strcmp(dir, "up") == 0 ? 1 : -1) * (int)ticks * WHEEL_DELTA);
    }
    SendInput(1, &inp, sizeof(INPUT));
    free(dir);
    free(action);
    emit_ok(id, "{\"done\":true}");
    return;
  }
  if (strcmp(action, "type_text") == 0) {
    char *text = json_get_str(req, "text");
    if (!text) {
      free(action);
      emit_error(id, "Metin eksik.");
      return;
    }
    wchar_t *ws = utf8_to_wide(text);
    free(text);
    size_t count = 0;
    if (ws) {
      INPUT batch[32];
      size_t i = 0;
      while (ws[i]) {
        UINT n = 0;
        while (ws[i] && n + 2 <= 32) {
          ZeroMemory(&batch[n], sizeof(INPUT) * 2);
          batch[n].type = INPUT_KEYBOARD;
          batch[n].ki.wScan = ws[i];
          batch[n].ki.dwFlags = KEYEVENTF_UNICODE;
          batch[n].ki.dwExtraInfo = MURSID_INPUT_TAG;
          batch[n + 1].type = INPUT_KEYBOARD;
          batch[n + 1].ki.wScan = ws[i];
          batch[n + 1].ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
          batch[n + 1].ki.dwExtraInfo = MURSID_INPUT_TAG;
          n += 2;
          i++;
          count++;
        }
        UINT sent = SendInput(n, batch, sizeof(INPUT));
        if (sent < n && (sent & 1u) == 1u) {
          SendInput(1, &batch[sent], sizeof(INPUT));
        }
        if (ws[i]) Sleep(1);
      }
      free(ws);
    }
    free(action);
    StrBuf sb;
    sb_init(&sb, 64);
    sb_printf(&sb, "{\"characters\":%zu}", count);
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }
  if (strcmp(action, "press_key") == 0) {
    char *combo = json_get_str(req, "key");
    if (!combo) {
      free(action);
      emit_error(id, "Tus bilgisi eksik.");
      return;
    }
    WORD vks[6];
    int n = 0;
    char *tok = strtok(combo, "+");
    while (tok && n < 6) {
      WORD vk = map_key_name(tok);
      if (!vk) {
        free(combo); free(action);
        emit_error(id, "Desteklenmeyen tus.");
        return;
      }
      vks[n++] = vk;
      tok = strtok(NULL, "+");
    }
    for (int i = 0; i < n; ++i) send_vk(vks[i], 0);
    Sleep(1);
    for (int i = n - 1; i >= 0; --i) send_vk(vks[i], 1);
    free(combo);
    free(action);
    emit_ok(id, "{\"done\":true}");
    return;
  }

  free(action);
  emit_error(id, "Desteklenmeyen giris eylemi.");
}

static void handle_input(long long id, const char *req) {
  InterlockedExchange(&g_guard_triggered, 0);
  InterlockedExchange(&g_guard_anchor_set, 0);
  InterlockedExchange(&g_guard_armed, 1);
  handle_input_inner(id, req);
  InterlockedExchange(&g_guard_armed, 0);
}

/* --- Worker dispatch: capture and UIA run on dedicated threads so a slow
   screenshot or accessibility query never blocks input, system or browser
   commands on the stdin reader thread. --- */
enum {
  WORKER_UIA = 1,
  WORKER_CAPTURE = 2
};

typedef struct WorkerTask {
  long long id;
  char *req;
  struct WorkerTask *next;
} WorkerTask;

typedef struct {
  CRITICAL_SECTION lock;
  CONDITION_VARIABLE cv;
  WorkerTask *head;
  WorkerTask *tail;
  HANDLE thread;
  int kind;
  int stopping;
} WorkerQueue;

static WorkerQueue g_uia_queue;
static WorkerQueue g_capture_queue;

static void queue_init(WorkerQueue *q, int kind) {
  InitializeCriticalSection(&q->lock);
  InitializeConditionVariable(&q->cv);
  q->head = NULL;
  q->tail = NULL;
  q->thread = NULL;
  q->kind = kind;
  q->stopping = 0;
}

static void queue_push(WorkerQueue *q, long long id, const char *req) {
  WorkerTask *task = (WorkerTask *)malloc(sizeof(WorkerTask));
  if (!task) {
    emit_error(id, "Bellek yetersiz.");
    return;
  }
  task->id = id;
  task->req = _strdup(req ? req : "{}");
  task->next = NULL;
  if (!task->req) {
    free(task);
    emit_error(id, "Bellek yetersiz.");
    return;
  }
  EnterCriticalSection(&q->lock);
  if (q->tail) q->tail->next = task;
  else q->head = task;
  q->tail = task;
  WakeConditionVariable(&q->cv);
  LeaveCriticalSection(&q->lock);
}

static void dispatch_worker_task(int kind, long long id, const char *req) {
  char *cmd = json_get_str(req, "cmd");
  if (!cmd) {
    emit_error(id, "Komut alani (cmd) eksik.");
    return;
  }
  if (kind == WORKER_CAPTURE) {
    if (strcmp(cmd, "capture") == 0) handle_capture(id, req);
    else if (strcmp(cmd, "bench") == 0) handle_bench(id);
    else emit_error(id, "Bilinmeyen yakalama komutu.");
  } else {
    if (strcmp(cmd, "uia_tree") == 0) handle_uia_tree(id, req);
    else if (strcmp(cmd, "uia_act") == 0) handle_uia_act(id, req);
    else if (strcmp(cmd, "uia_find_act") == 0) handle_uia_find_act(id, req);
    else if (strcmp(cmd, "browser_tabs") == 0) handle_browser_tabs(id, req);
    else if (strcmp(cmd, "scroll_window") == 0) handle_scroll_window(id, req);
    else emit_error(id, "Bilinmeyen UIA komutu.");
  }
  free(cmd);
}

static DWORD WINAPI worker_thread_main(LPVOID param) {
  WorkerQueue *q = (WorkerQueue *)param;
  CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
  if (q->kind == WORKER_UIA) {
    CoCreateInstance(&CLSID_CUIAutomation, NULL, CLSCTX_INPROC_SERVER, &IID_IUIAutomation, (void **)&g_uia);
    init_uia_caches();
  } else {
    CoCreateInstance(&CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER, &IID_IWICImagingFactory, (void **)&g_wic);
  }

  for (;;) {
    EnterCriticalSection(&q->lock);
    while (!q->head && !q->stopping) {
      SleepConditionVariableCS(&q->cv, &q->lock, INFINITE);
    }
    if (!q->head && q->stopping) {
      LeaveCriticalSection(&q->lock);
      break;
    }
    WorkerTask *task = q->head;
    q->head = task->next;
    if (!q->head) q->tail = NULL;
    LeaveCriticalSection(&q->lock);

    dispatch_worker_task(q->kind, task->id, task->req);
    free(task->req);
    free(task);
  }

  if (q->kind == WORKER_UIA) {
    uia_clear_table();
    release_uia_caches();
    if (g_uia) {
      IUIAutomation_Release(g_uia);
      g_uia = NULL;
    }
  } else {
    cleanup_capture_dib();
    dx_cleanup();
    free(g_dx_buf);
    g_dx_buf = NULL;
    g_dx_buf_cap = 0;
    if (g_wic) {
      IWICImagingFactory_Release(g_wic);
      g_wic = NULL;
    }
  }
  CoUninitialize();
  return 0;
}

static void queue_start(WorkerQueue *q) {
  q->thread = CreateThread(NULL, 0, worker_thread_main, q, 0, NULL);
}

static void queue_shutdown(WorkerQueue *q) {
  if (!q->thread) return;
  EnterCriticalSection(&q->lock);
  q->stopping = 1;
  WakeConditionVariable(&q->cv);
  LeaveCriticalSection(&q->lock);
  WaitForSingleObject(q->thread, 5000);
  CloseHandle(q->thread);
  q->thread = NULL;
  DeleteCriticalSection(&q->lock);
}

static int is_uia_worker_command(const char *cmd) {
  return strcmp(cmd, "uia_tree") == 0 ||
    strcmp(cmd, "uia_act") == 0 ||
    strcmp(cmd, "uia_find_act") == 0 ||
    strcmp(cmd, "browser_tabs") == 0 ||
    strcmp(cmd, "scroll_window") == 0;
}

int main(void) {
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
  InitializeCriticalSection(&g_out_lock);
  enable_dpi_awareness();

  CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
  queue_init(&g_uia_queue, WORKER_UIA);
  queue_init(&g_capture_queue, WORKER_CAPTURE);
  queue_start(&g_uia_queue);
  queue_start(&g_capture_queue);

  g_hook_thread = CreateThread(NULL, 0, hook_thread_main, NULL, 0, &g_hook_thread_id);

  char *line = (char *)malloc(MAX_LINE_BYTES);
  if (!line) return 1;

  while (fgets(line, MAX_LINE_BYTES, stdin)) {
    long long id = 0;
    json_get_i64(line, "id", &id);
    char *cmd = json_get_str(line, "cmd");
    if (!cmd) {
      emit_error(id, "Komut alani (cmd) eksik.");
      continue;
    }
    if (strcmp(cmd, "ping") == 0) {
      StrBuf sb;
      sb_init(&sb, 128);
      sb_printf(&sb, "{\"version\":\"2.1.0\",\"pid\":%lu,\"uia\":true,\"wic\":true}",
        (unsigned long)GetCurrentProcessId());
      emit_ok(id, sb.data);
      sb_free(&sb);
    } else if (strcmp(cmd, "monitors") == 0) {
      handle_monitors(id);
    } else if (strcmp(cmd, "active_window") == 0) {
      handle_active_window(id, line);
    } else if (strcmp(cmd, "windows") == 0) {
      handle_windows(id, line);
    } else if (strcmp(cmd, "manage_window") == 0) {
      handle_manage_window(id, line);
    } else if (is_uia_worker_command(cmd)) {
      queue_push(&g_uia_queue, id, line);
    } else if (strcmp(cmd, "capture") == 0 || strcmp(cmd, "bench") == 0) {
      queue_push(&g_capture_queue, id, line);
    } else if (strcmp(cmd, "system") == 0) {
      handle_system(id, line);
    } else if (strcmp(cmd, "input") == 0) {
      handle_input(id, line);
    } else if (strcmp(cmd, "cursor") == 0) {
      POINT pt = {0, 0};
      GetCursorPos(&pt);
      StrBuf sb;
      sb_init(&sb, 64);
      sb_printf(&sb, "{\"x\":%ld,\"y\":%ld}", pt.x, pt.y);
      emit_ok(id, sb.data);
      sb_free(&sb);
    } else if (strcmp(cmd, "guard_arm") == 0) {
      InterlockedExchange(&g_guard_triggered, 0);
      InterlockedExchange(&g_guard_anchor_set, 0);
      InterlockedExchange(&g_guard_armed, 1);
      emit_ok(id, "{\"armed\":true}");
    } else if (strcmp(cmd, "guard_disarm") == 0) {
      InterlockedExchange(&g_guard_armed, 0);
      emit_ok(id, "{\"armed\":false}");
    } else if (strcmp(cmd, "exit") == 0) {
      emit_ok(id, "{\"exiting\":true}");
      free(cmd);
      break;
    } else {
      emit_error(id, "Bilinmeyen yerel komut.");
    }
    free(cmd);
  }

  if (g_hook_thread_id) PostThreadMessageW(g_hook_thread_id, WM_QUIT, 0, 0);
  if (g_hook_thread) {
    WaitForSingleObject(g_hook_thread, 500);
    CloseHandle(g_hook_thread);
  }
  queue_shutdown(&g_uia_queue);
  queue_shutdown(&g_capture_queue);
  CoUninitialize();
  DeleteCriticalSection(&g_out_lock);
  free(line);
  return 0;
}
