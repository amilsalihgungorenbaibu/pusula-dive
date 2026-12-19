#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <mmsystem.h>
#include <ole2.h>
#include <oleauto.h>
#include <uiautomation.h>
#include <mmdeviceapi.h>
#include <endpointvolume.h>
#include <shellscalingapi.h>
#include <powrprof.h>
#include <shlobj.h>
#include <knownfolders.h>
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
#include <wctype.h>
#include <stdarg.h>

#define PUSULA_INPUT_TAG ((ULONG_PTR)0x50555355u)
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
static volatile LONG g_input_abort_gen = 0;
static POINT g_guard_anchor = {0, 0};
static volatile LONG g_esc_down = 0;
static DWORD g_last_esc_tick = 0;
static DWORD g_hook_thread_id = 0;
static HANDLE g_hook_thread = NULL;

static IUIAutomation *g_uia = NULL;
static IWICImagingFactory *g_wic = NULL;
static IUIAutomationCondition *g_interactive_cond = NULL;
static IUIAutomationCondition *g_broad_find_cond = NULL;
static IUIAutomationCondition *g_text_cond = NULL;
static IUIAutomationCondition *g_tab_cond = NULL;
static IUIAutomationCondition *g_tab_container_cond = NULL;
static IUIAutomationCondition *g_scroll_cond = NULL;
static IUIAutomationCacheRequest *g_uia_tree_cache = NULL;
static IUIAutomationCacheRequest *g_uia_find_cache = NULL;
static IUIAutomationCacheRequest *g_uia_text_cache = NULL;
static IUIAutomationCacheRequest *g_uia_tab_cache = NULL;
static IUIAutomationCacheRequest *g_uia_scroll_cache = NULL;

static HDC g_cap_dc = NULL;
static HBITMAP g_cap_hbm = NULL;
static HGDIOBJ g_cap_old = NULL;
static void *g_cap_bits = NULL;
static int g_cap_w = 0;
static int g_cap_h = 0;

static const GUID PUSULA_CLSID_MMDeviceEnumerator =
  {0xBCDE0395, 0xE52F, 0x467C, {0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E}};
static const GUID PUSULA_IID_IMMDeviceEnumerator =
  {0xA95664D2, 0x9614, 0x4F35, {0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6}};
static const GUID PUSULA_IID_IAudioEndpointVolume =
  {0x5CDF2C82, 0x841E, 0x4546, {0x97, 0x22, 0x0C, 0xF7, 0x40, 0x78, 0x22, 0x9A}};

static wchar_t fold_tr_wchar(wchar_t c) {
  switch (c) {
    case L'\u0130': case L'\u0131': case L'\u00CE': case L'\u00EE': case L'I': case L'i': return L'i';
    case L'\u00C2': case L'\u00E2': return L'a';
    case L'\u00DB': case L'\u00FB': case L'\u00DC': case L'\u00FC': return L'u';
    case L'\u015E': case L'\u015F': return L's';
    case L'\u011E': case L'\u011F': return L'g';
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

static void fold_alnum_wstr_buf(const wchar_t *src, wchar_t *dst, size_t cap) {
  size_t o = 0;
  if (src) {
    for (size_t i = 0; src[i] && o + 1 < cap; ++i) {
      wchar_t c = fold_tr_wchar(src[i]);
      if (iswalnum((wint_t)c)) dst[o++] = c;
    }
  }
  dst[o] = L'\0';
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
  wchar_t ah[512], an[256];
  fold_alnum_wstr_buf(fh, ah, 512);
  fold_alnum_wstr_buf(folded_needle, an, 256);
  size_t anlen = wcslen(an);
  if (anlen >= 3 && ah[0]) {
    if (wcscmp(ah, an) == 0) return 90;
    if (wcsncmp(ah, an, anlen) == 0) return 65;
    if (anlen >= 4 && wcsstr(ah, an) != NULL) return 35;
    size_t ahlen = wcslen(ah);
    size_t min_len = ahlen < anlen ? ahlen : anlen;
    size_t cp = 0;
    while (cp < min_len && ah[cp] == an[cp]) cp++;
    if (cp >= 5 && cp * 10 >= min_len * 6) return 55;
    if (ahlen >= 4 && ahlen <= 28 && anlen > ahlen && wcsstr(an, ah) != NULL) return 32;
  }
  /* Token/gövde bazlı Türkçe ek toleransı (örn. "arsivdeki mesajlar" -> "arsivlenmis") */
  wchar_t qtok[6][48];
  int qn = 0;
  const wchar_t *p = folded_needle;
  while (*p && qn < 6) {
    while (*p && !iswalnum((wint_t)*p)) p++;
    if (!*p) break;
    size_t tl = 0;
    while (*p && iswalnum((wint_t)*p)) {
      if (tl + 1 < 48) qtok[qn][tl++] = *p;
      p++;
    }
    qtok[qn][tl] = L'\0';
    if (tl >= 3) qn++;
  }
  if (qn > 0) {
    int matched = 0;
    int strong = 0;
    for (int i = 0; i < qn; ++i) {
      size_t tl = wcslen(qtok[i]);
      if (wcsstr(fh, qtok[i]) != NULL) {
        matched++;
        strong++;
      } else if (tl >= 5) {
        wchar_t stem[6];
        wcsncpy(stem, qtok[i], 5);
        stem[5] = L'\0';
        if (wcsstr(fh, stem) != NULL) matched++;
      }
    }
    if (qn >= 2 && matched == qn) return strong == qn ? 62 : 48;
    if (qn >= 2 && matched >= 1 && wcslen(ah) <= 24) {
      wchar_t hstem[6];
      size_t ahlen = wcslen(ah);
      if (ahlen >= 5) {
        wcsncpy(hstem, ah, 5);
        hstem[5] = L'\0';
        for (int i = 0; i < qn; ++i) {
          if (wcsncmp(qtok[i], hstem, 5) == 0) return 46;
        }
      }
    }
  }
  return 0;
}

typedef struct {
  int id;
  IUIAutomationElement *elem;
  int is_password;
  RECT rect;
} UiaEntry;

static UiaEntry g_uia_table[MAX_UIA_ELEMENTS];
static int g_uia_count = 0;
static uint64_t g_uia_tree_gen = 0;
static HWND g_uia_tree_hwnd = NULL;

/* --- Visual Privacy Shield (frame-level blackout for sensitive apps & password fields) --- */
enum { MAX_PRIVACY_PWD_RECTS = 32, MAX_PRIVACY_MASKS = 48 };
typedef struct {
  HWND hwnd;
  RECT rect;
  DWORD at_tick;
} PrivacyPwdRect;

static CRITICAL_SECTION g_privacy_lock;
static volatile LONG g_privacy_enabled = 1;
static char g_privacy_apps[1024] =
  "1password,bitwarden,keepass,keepassxc,lastpass,dashlane,enpass,nordpass,protonpass,authy,credential manager,kimlik bilgisi";
static PrivacyPwdRect g_pwd_rects[MAX_PRIVACY_PWD_RECTS];
static int g_pwd_rect_count = 0;
static IUIAutomation *g_cap_uia = NULL;

static void privacy_set_config(int has_enabled, int enabled, const char *apps_csv) {
  EnterCriticalSection(&g_privacy_lock);
  if (has_enabled) InterlockedExchange(&g_privacy_enabled, enabled ? 1 : 0);
  if (apps_csv) {
    size_t j = 0;
    for (size_t i = 0; apps_csv[i] && j + 1 < sizeof(g_privacy_apps); ++i) {
      unsigned char ch = (unsigned char)apps_csv[i];
      g_privacy_apps[j++] = (char)tolower(ch);
    }
    g_privacy_apps[j] = '\0';
  }
  LeaveCriticalSection(&g_privacy_lock);
}

static void privacy_record_pwd_rect(HWND hwnd, RECT r) {
  if (!hwnd || r.right - r.left < 4 || r.bottom - r.top < 4) return;
  DWORD now = GetTickCount();
  EnterCriticalSection(&g_privacy_lock);
  for (int i = 0; i < g_pwd_rect_count; ++i) {
    if (g_pwd_rects[i].hwnd == hwnd &&
        abs((int)(g_pwd_rects[i].rect.left - r.left)) <= 6 &&
        abs((int)(g_pwd_rects[i].rect.top - r.top)) <= 6) {
      g_pwd_rects[i].rect = r;
      g_pwd_rects[i].at_tick = now;
      LeaveCriticalSection(&g_privacy_lock);
      return;
    }
  }
  if (g_pwd_rect_count < MAX_PRIVACY_PWD_RECTS) {
    g_pwd_rects[g_pwd_rect_count].hwnd = hwnd;
    g_pwd_rects[g_pwd_rect_count].rect = r;
    g_pwd_rects[g_pwd_rect_count].at_tick = now;
    g_pwd_rect_count++;
  } else {
    int oldest = 0;
    for (int i = 1; i < MAX_PRIVACY_PWD_RECTS; ++i) {
      if ((DWORD)(now - g_pwd_rects[i].at_tick) > (DWORD)(now - g_pwd_rects[oldest].at_tick)) oldest = i;
    }
    g_pwd_rects[oldest].hwnd = hwnd;
    g_pwd_rects[oldest].rect = r;
    g_pwd_rects[oldest].at_tick = now;
  }
  LeaveCriticalSection(&g_privacy_lock);
}

/* --- Dynamic string buffer for JSON responses --- */
typedef struct {
  char *data;
  size_t len;
  size_t cap;
  int oom;
} StrBuf;

static void sb_init(StrBuf *sb, size_t cap) {
  sb->cap = cap < 256 ? 256 : cap;
  sb->data = (char *)malloc(sb->cap);
  sb->len = 0;
  sb->oom = (sb->data == NULL);
  if (sb->data) sb->data[0] = '\0';
  else sb->cap = 0;
}

static void sb_free(StrBuf *sb) {
  free(sb->data);
  sb->data = NULL;
  sb->len = sb->cap = 0;
  sb->oom = 0;
}

static void sb_reserve(StrBuf *sb, size_t extra) {
  if (sb->oom) return;
  if (extra > SIZE_MAX - sb->len - 1) {
    sb->oom = 1;
    return;
  }
  size_t need = sb->len + extra + 1;
  if (need <= sb->cap) return;
  size_t next = sb->cap ? sb->cap : 256;
  while (next < need) {
    if (next > SIZE_MAX / 2) {
      next = need;
      break;
    }
    next *= 2;
  }
  char *p = (char *)realloc(sb->data, next);
  if (!p) {
    sb->oom = 1;
    return;
  }
  sb->data = p;
  sb->cap = next;
}

static void sb_append_n(StrBuf *sb, const char *s, size_t n) {
  if (sb->oom || !s || n == 0) return;
  sb_reserve(sb, n);
  if (sb->oom || !sb->data || sb->len + n + 1 > sb->cap) return;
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
  if (!line) return;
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
  if (!sb.oom && sb.data) {
    emit_line(sb.data);
  } else {
    char fb[96];
    snprintf(fb, sizeof(fb), "{\"id\":%lld,\"ok\":false,\"error\":\"Bellek yetersiz.\"}", id);
    emit_line(fb);
  }
  sb_free(&sb);
}

static void emit_ok(long long id, const char *result_json) {
  if (!result_json) {
    emit_error(id, "Bellek yetersiz.");
    return;
  }
  StrBuf sb;
  sb_init(&sb, strlen(result_json) + 64);
  sb_printf(&sb, "{\"id\":%lld,\"ok\":true,\"result\":", id);
  sb_append(&sb, result_json);
  sb_append(&sb, "}");
  if (!sb.oom && sb.data) {
    emit_line(sb.data);
  } else {
    char fb[96];
    snprintf(fb, sizeof(fb), "{\"id\":%lld,\"ok\":false,\"error\":\"Bellek yetersiz.\"}", id);
    emit_line(fb);
  }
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
  if (sb.oom) {
    sb_free(&sb);
    return NULL;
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
    if (ms && ms->dwExtraInfo != PUSULA_INPUT_TAG && !(ms->flags & LLMHF_INJECTED)) {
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
    if (kb && kb->dwExtraInfo != PUSULA_INPUT_TAG && !(kb->flags & LLKHF_INJECTED)) {
      if (wParam == WM_KEYUP || wParam == WM_SYSKEYUP) {
        if (kb->vkCode == VK_ESCAPE) InterlockedExchange(&g_esc_down, 0);
      } else if (wParam == WM_KEYDOWN || wParam == WM_SYSKEYDOWN) {
        if (kb->vkCode == VK_ESCAPE) {
          if (InterlockedExchange(&g_esc_down, 1) == 0) {
            DWORD now = GetTickCount();
            if (g_last_esc_tick != 0 && (now - g_last_esc_tick) <= 450) {
              g_last_esc_tick = 0;
              InterlockedExchange(&g_guard_armed, 0);
              InterlockedIncrement(&g_input_abort_gen);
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

typedef HRESULT (WINAPI *PFN_DwmGetWindowAttribute)(HWND, DWORD, PVOID, DWORD);

static int is_window_cloaked(HWND hwnd) {
  static int init = 0;
  static PFN_DwmGetWindowAttribute pfn = NULL;
  if (!init) {
    init = 1;
    HMODULE mod = LoadLibraryW(L"dwmapi.dll");
    if (mod) pfn = (PFN_DwmGetWindowAttribute)(void *)GetProcAddress(mod, "DwmGetWindowAttribute");
  }
  if (!pfn) return 0;
  DWORD cloaked = 0;
  if (SUCCEEDED(pfn(hwnd, 14 /* DWMWA_CLOAKED */, &cloaked, sizeof(cloaked))) && cloaked != 0) {
    return 1;
  }
  return 0;
}

typedef struct {
  HWND owner;
  DWORD owner_pid;
  RECT owner_rect;
  int owner_enabled;
  HWND found;
} OwnedPopupCtx;

static BOOL CALLBACK find_owned_popup_cb(HWND hwnd, LPARAM data) {
  OwnedPopupCtx *ctx = (OwnedPopupCtx *)data;
  if (hwnd == ctx->owner) return FALSE;
  if (!IsWindowVisible(hwnd) || IsIconic(hwnd) || is_window_cloaked(hwnd) || !IsWindowEnabled(hwnd)) return TRUE;
  LONG_PTR ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
  if (ex & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)) return TRUE;
  HWND w_owner = GetWindow(hwnd, GW_OWNER);
  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  int is_owned = (w_owner == ctx->owner);
  int is_win32_dlg = 0;
  if (!is_owned && ctx->owner_pid && pid == ctx->owner_pid) {
    wchar_t cls[32] = {0};
    if (GetClassNameW(hwnd, cls, 32) > 0 && wcscmp(cls, L"#32770") == 0) {
      is_win32_dlg = 1;
    }
  }
  if (is_owned || is_win32_dlg) {
    RECT r = {0, 0, 0, 0};
    if (GetWindowRect(hwnd, &r)) {
      long rw = r.right - r.left;
      long rh = r.bottom - r.top;
      if (rw >= 140 && rh >= 70) {
        long ow = ctx->owner_rect.right - ctx->owner_rect.left;
        long oh = ctx->owner_rect.bottom - ctx->owner_rect.top;
        LONG_PTR st = GetWindowLongPtrW(hwnd, GWL_STYLE);
        if (is_owned && ctx->owner_enabled && (st & WS_MAXIMIZEBOX) &&
            ow > 0 && oh > 0 && rw >= (ow * 85) / 100 && rh >= (oh * 85) / 100) {
          return TRUE;
        }
        ctx->found = hwnd;
        return FALSE;
      }
    }
  }
  return TRUE;
}

static HWND find_owned_popup_hwnd(HWND owner) {
  if (!owner || !IsWindow(owner)) return NULL;
  RECT ow_rect = {0, 0, 0, 0};
  GetWindowRect(owner, &ow_rect);
  int ow_enabled = IsWindowEnabled(owner) ? 1 : 0;
  HWND pop = GetLastActivePopup(owner);
  if (pop && pop != owner && IsWindowVisible(pop) && !IsIconic(pop) && !is_window_cloaked(pop) && IsWindowEnabled(pop)) {
    LONG_PTR ex = GetWindowLongPtrW(pop, GWL_EXSTYLE);
    if (!(ex & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE))) {
      RECT r = {0, 0, 0, 0};
      if (GetWindowRect(pop, &r) && (r.right - r.left) >= 140 && (r.bottom - r.top) >= 70) {
        return pop;
      }
    }
  }
  DWORD owner_pid = 0;
  GetWindowThreadProcessId(owner, &owner_pid);
  OwnedPopupCtx ctx = { owner, owner_pid, ow_rect, ow_enabled, NULL };
  EnumWindows(find_owned_popup_cb, (LPARAM)&ctx);
  return ctx.found;
}

static HWND resolve_target_hwnd(long long hwnd_val, DWORD exclude_pid) {
  if (hwnd_val == -1) {
    HWND tray = FindWindowW(L"Shell_TrayWnd", NULL);
    return (tray && IsWindow(tray)) ? tray : NULL;
  }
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
    if (IsWindowVisible(walk) && !IsIconic(walk) && !is_window_cloaked(walk)) {
      DWORD pid = 0;
      GetWindowThreadProcessId(walk, &pid);
      if (pid != 0 && pid != self_pid && (exclude_pid == 0 || pid != exclude_pid)) {
        RECT r = {0, 0, 0, 0};
        if (GetWindowRect(walk, &r) && (r.right - r.left) >= 80 && (r.bottom - r.top) >= 40) {
          if (GetWindowTextLengthW(walk) > 0 || GetWindow(walk, GW_OWNER) != NULL) {
            return walk;
          }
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
  if (is_window_cloaked(hwnd)) return TRUE;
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

static void send_mouse_abs(int x, int y, DWORD flags, DWORD mouse_data);
static void send_vk(WORD vk, int key_up);
static void send_shortcut_2(WORD mod_vk, WORD key_vk);
static int blink_click_point(int x, int y, DWORD down_f, DWORD up_f, int is_double, int restore_cursor);
static size_t send_unicode_text_ex(const char *text, int pace_ms, LONG abort_gen, int *aborted_out);
static void clear_focused_input(void);

static int force_foreground_window(HWND hwnd) {
  if (!hwnd || !IsWindow(hwnd)) return 0;
  int changed = 0;
  if (IsIconic(hwnd)) {
    ShowWindowAsync(hwnd, SW_RESTORE);
    Sleep(20);
    changed = 1;
  }
  HWND fg = GetForegroundWindow();
  if (fg == hwnd) return changed;
  changed = 1;
  DWORD cur_tid = GetCurrentThreadId();
  DWORD fg_tid = fg ? GetWindowThreadProcessId(fg, NULL) : 0;
  DWORD target_tid = GetWindowThreadProcessId(hwnd, NULL);
  BOOL attached_fg = (fg_tid && fg_tid != cur_tid) ? AttachThreadInput(cur_tid, fg_tid, TRUE) : FALSE;
  BOOL attached_target = (target_tid && target_tid != cur_tid && target_tid != fg_tid)
    ? AttachThreadInput(cur_tid, target_tid, TRUE) : FALSE;
  AllowSetForegroundWindow(ASFW_ANY);
  BringWindowToTop(hwnd);
  SetForegroundWindow(hwnd);
  SetActiveWindow(hwnd);
  if (attached_target) AttachThreadInput(cur_tid, target_tid, FALSE);
  if (attached_fg) AttachThreadInput(cur_tid, fg_tid, FALSE);
  if (GetForegroundWindow() != hwnd) {
    LONG_PTR ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    if (!(ex & WS_EX_TOPMOST)) {
      SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
      SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
    }
    BringWindowToTop(hwnd);
    SetForegroundWindow(hwnd);
  }
  return changed;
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
  else if (strcmp(action, "maximize") == 0) {
    ShowWindowAsync(hwnd, SW_MAXIMIZE);
    force_foreground_window(hwnd);
  } else if (strcmp(action, "restore") == 0) {
    ShowWindowAsync(hwnd, SW_RESTORE);
    force_foreground_window(hwnd);
  } else if (strcmp(action, "focus") == 0) {
    force_foreground_window(hwnd);
  } else if (strcmp(action, "close") == 0) {
    PostMessageW(hwnd, WM_CLOSE, 0, 0);
    int closed = 0;
    int modal_popup = 0;
    for (int i = 0; i < 10; ++i) {
      Sleep(25);
      if (!IsWindow(hwnd) || !IsWindowVisible(hwnd)) { closed = 1; break; }
      HWND popup = GetLastActivePopup(hwnd);
      if (popup && popup != hwnd && IsWindowVisible(popup)) { modal_popup = 1; break; }
    }
    if (!closed && !modal_popup) {
      PostMessageW(hwnd, WM_SYSCOMMAND, SC_CLOSE, 0);
      for (int i = 0; i < 10; ++i) {
        Sleep(25);
        if (!IsWindow(hwnd) || !IsWindowVisible(hwnd)) { closed = 1; break; }
        HWND popup = GetLastActivePopup(hwnd);
        if (popup && popup != hwnd && IsWindowVisible(popup)) { modal_popup = 1; break; }
      }
    }
    free(action);
    StrBuf sb;
    sb_init(&sb, 128);
    sb_printf(&sb, "{\"done\":true,\"closed\":%s,\"stillOpen\":%s,\"modalPopup\":%s}",
      closed ? "true" : "false",
      closed ? "false" : "true",
      modal_popup ? "true" : "false");
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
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

static void sb_append_base64(StrBuf *sb, const uint8_t *in, size_t len) {
  if (sb->oom || !in || len == 0) return;
  if (len > ((SIZE_MAX - 2) / 4) * 3) {
    sb->oom = 1;
    return;
  }
  size_t out_len = ((len + 2) / 3) * 4;
  sb_reserve(sb, out_len);
  if (sb->oom || !sb->data || sb->len + out_len + 1 > sb->cap) return;
  char *out = sb->data + sb->len;
  size_t i = 0, o = 0;
  while (i + 3 <= len) {
    uint32_t triple = ((uint32_t)in[i] << 16) | ((uint32_t)in[i + 1] << 8) | (uint32_t)in[i + 2];
    out[o++] = B64_TAB[(triple >> 18) & 0x3F];
    out[o++] = B64_TAB[(triple >> 12) & 0x3F];
    out[o++] = B64_TAB[(triple >> 6) & 0x3F];
    out[o++] = B64_TAB[triple & 0x3F];
    i += 3;
  }
  if (i < len) {
    uint32_t a = in[i++];
    uint32_t b = i < len ? in[i] : 0;
    uint32_t triple = (a << 16) | (b << 8);
    out[o++] = B64_TAB[(triple >> 18) & 0x3F];
    out[o++] = B64_TAB[(triple >> 12) & 0x3F];
    out[o++] = (len % 3 == 2) ? B64_TAB[(triple >> 6) & 0x3F] : '=';
    out[o++] = '=';
  }
  sb->len += o;
  sb->data[sb->len] = '\0';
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
  size_t step = total_px / 64000;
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

static uint64_t hash_dib_region_sampled(const uint8_t *full_bits, int full_w, int full_h, int rx, int ry, int rw, int rh) {
  if (!full_bits || full_w <= 0 || full_h <= 0 || rw <= 0 || rh <= 0) return 0;
  if (rx < 0 || ry < 0 || rx + rw > full_w || ry + rh > full_h) return 0;
  uint64_t hash = 14695981039346656037ULL;
  size_t total_px = (size_t)rw * (size_t)rh;
  size_t step = total_px / 64000;
  if (step < 1) step = 1;
  const uint32_t *px = (const uint32_t *)full_bits;
  for (size_t i = 0; i < total_px; i += step) {
    size_t y = i / (size_t)rw;
    size_t x = i % (size_t)rw;
    uint32_t v = px[(size_t)(ry + (int)y) * (size_t)full_w + (size_t)(rx + (int)x)] & 0x00F8F8F8u;
    hash ^= (uint64_t)v;
    hash *= 1099511628211ULL;
  }
  hash ^= ((uint64_t)rw << 32) | (uint64_t)rh;
  hash *= 1099511628211ULL;
  return hash;
}

static uint8_t *g_last_full_bits = NULL;
static size_t g_last_full_cap = 0;
static int g_last_full_x = 0, g_last_full_y = 0, g_last_full_w = 0, g_last_full_h = 0;
static uint64_t g_last_full_hash = 0;

static void store_last_full_frame(const uint8_t *bits, int x, int y, int w, int h, uint64_t raw_hash) {
  if (!bits || w <= 0 || h <= 0) return;
  if (raw_hash != 0 && raw_hash == g_last_full_hash &&
      g_last_full_x == x && g_last_full_y == y && g_last_full_w == w && g_last_full_h == h) {
    return;
  }
  size_t need = (size_t)w * (size_t)h * 4u;
  if (need > 64u * 1024u * 1024u) return;
  if (g_last_full_cap < need) {
    uint8_t *nb = (uint8_t *)realloc(g_last_full_bits, need);
    if (!nb) return;
    g_last_full_bits = nb;
    g_last_full_cap = need;
  }
  memcpy(g_last_full_bits, bits, need);
  g_last_full_x = x;
  g_last_full_y = y;
  g_last_full_w = w;
  g_last_full_h = h;
  g_last_full_hash = raw_hash;
}

static void cleanup_last_full_frame(void) {
  free(g_last_full_bits);
  g_last_full_bits = NULL;
  g_last_full_cap = 0;
  g_last_full_x = 0;
  g_last_full_y = 0;
  g_last_full_w = 0;
  g_last_full_h = 0;
  g_last_full_hash = 0;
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
static uint64_t g_dx_last_raw_hash = 0;
static int g_dx_last_frame_updated = 0;
static uint8_t *g_scale_buf = NULL;
static size_t g_scale_cap = 0;
static int *g_lut_buf = NULL;
static size_t g_lut_cap = 0;
static int g_lut_sw = 0, g_lut_sh = 0, g_lut_dw = 0, g_lut_dh = 0;

static void cleanup_scale_buffers(void) {
  free(g_scale_buf);
  g_scale_buf = NULL;
  g_scale_cap = 0;
  free(g_lut_buf);
  g_lut_buf = NULL;
  g_lut_cap = 0;
  g_lut_sw = g_lut_sh = g_lut_dw = g_lut_dh = 0;
}

static void dx_cleanup(void) {
  if (g_dx_dup) IDXGIOutputDuplication_Release(g_dx_dup);
  if (g_dx_stage) ID3D11Texture2D_Release(g_dx_stage);
  if (g_dx_ctx) ID3D11DeviceContext_Release(g_dx_ctx);
  if (g_dx_dev) ID3D11Device_Release(g_dx_dev);
  g_dx_dup = NULL; g_dx_stage = NULL; g_dx_ctx = NULL; g_dx_dev = NULL;
  g_dx_w = g_dx_h = 0;
  g_dx_have = 0;
  g_dx_last_raw_hash = 0;
  g_dx_last_frame_updated = 0;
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
  g_dx_last_frame_updated = 0;
  if (!g_dx_dup || g_dx_w != w || g_dx_h != h) {
    if (g_dx_calls < g_dx_retry_at) return 0;
    if (!dx_init(w, h)) {
      g_dx_retry_at = g_dx_calls + 30;
      return 0;
    }
  }
  DXGI_OUTDUPL_FRAME_INFO info;
  IDXGIResource *res = NULL;
  HRESULT hr = IDXGIOutputDuplication_AcquireNextFrame(g_dx_dup, g_dx_have ? 0 : 120, &info, &res);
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
        g_dx_last_frame_updated = 1;
        g_dx_last_raw_hash = 0;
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

/* Ön hesaplamalı hızlı 2x2 kutu küçültme (iç döngüde sıfır bölme, kalıcı WORKER_CAPTURE tamponları). */
static uint8_t *downscale_bgra(const uint8_t *src, int sw, int sh, int dw, int dh) {
  if (!src || sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return NULL;
  size_t need_buf = (size_t)dw * (size_t)dh * 4u;
  if (g_scale_cap < need_buf) {
    uint8_t *nb = (uint8_t *)realloc(g_scale_buf, need_buf);
    if (!nb) return NULL;
    g_scale_buf = nb;
    g_scale_cap = need_buf;
  }
  size_t need_lut = (size_t)dw * 2u * sizeof(int);
  if (g_lut_cap < need_lut) {
    int *nl = (int *)realloc(g_lut_buf, need_lut);
    if (!nl) return NULL;
    g_lut_buf = nl;
    g_lut_cap = need_lut;
  }
  uint8_t *dst = g_scale_buf;
  int *x0_lut = g_lut_buf;
  int *xm_lut = x0_lut + dw;
  if (g_lut_sw != sw || g_lut_sh != sh || g_lut_dw != dw || g_lut_dh != dh) {
    for (int x = 0; x < dw; ++x) {
      int a = (int)((long long)x * sw / dw);
      int b = (int)((long long)(x + 1) * sw / dw);
      if (a >= sw) a = sw - 1;
      int m = (a + b) >> 1;
      if (m >= sw) m = sw - 1;
      x0_lut[x] = a;
      xm_lut[x] = m;
    }
    g_lut_sw = sw;
    g_lut_sh = sh;
    g_lut_dw = dw;
    g_lut_dh = dh;
  }
  const uint32_t *s = (const uint32_t *)src;
  uint32_t *d = (uint32_t *)dst;
  for (int y = 0; y < dh; ++y) {
    int y0 = (int)((long long)y * sh / dh);
    int y1 = (int)((long long)(y + 1) * sh / dh);
    if (y0 >= sh) y0 = sh - 1;
    int ym = (y0 + y1) >> 1;
    if (ym >= sh) ym = sh - 1;
    const uint32_t *r0 = s + (size_t)y0 * (size_t)sw;
    const uint32_t *r1 = s + (size_t)ym * (size_t)sw;
    uint32_t *dr = d + (size_t)y * (size_t)dw;
    for (int x = 0; x < dw; ++x) {
      int ax = x0_lut[x], bx = xm_lut[x];
      uint32_t p0 = r0[ax], p1 = r0[bx], p2 = r1[ax], p3 = r1[bx];
      uint32_t b = ((p0 & 0xFFu) + (p1 & 0xFFu) + (p2 & 0xFFu) + (p3 & 0xFFu) + 2u) >> 2;
      uint32_t g = (((p0 >> 8) & 0xFFu) + ((p1 >> 8) & 0xFFu) + ((p2 >> 8) & 0xFFu) + ((p3 >> 8) & 0xFFu) + 2u) >> 2;
      uint32_t r = (((p0 >> 16) & 0xFFu) + ((p1 >> 16) & 0xFFu) + ((p2 >> 16) & 0xFFu) + ((p3 >> 16) & 0xFFu) + 2u) >> 2;
      dr[x] = b | (g << 8) | (r << 16) | 0xFF000000u;
    }
  }
  return dst;
}

static const uint8_t GRID_FONT_3X5[10][5] = {
  {7,5,5,5,7}, {2,6,2,2,7}, {7,1,7,4,7}, {7,1,7,1,7}, {5,5,7,1,1},
  {7,4,7,1,7}, {7,4,7,5,7}, {7,1,1,2,2}, {7,5,7,5,7}, {7,5,7,1,7}
};

static void bgra_blend_px(uint32_t *buf, int w, int h, int x, int y, uint8_t r, uint8_t g, uint8_t b, int alpha256) {
  if (x < 0 || y < 0 || x >= w || y >= h) return;
  uint32_t *p = &buf[(size_t)y * (size_t)w + (size_t)x];
  if (alpha256 >= 256) {
    *p = (uint32_t)b | ((uint32_t)g << 8) | ((uint32_t)r << 16) | 0xFF000000u;
    return;
  }
  uint32_t dst = *p;
  int inv = 256 - alpha256;
  uint32_t db = dst & 0xFFu;
  uint32_t dg = (dst >> 8) & 0xFFu;
  uint32_t dr = (dst >> 16) & 0xFFu;
  uint32_t ob = (b * (uint32_t)alpha256 + db * (uint32_t)inv) >> 8;
  uint32_t og = (g * (uint32_t)alpha256 + dg * (uint32_t)inv) >> 8;
  uint32_t or_ = (r * (uint32_t)alpha256 + dr * (uint32_t)inv) >> 8;
  *p = ob | (og << 8) | (or_ << 16) | 0xFF000000u;
}

static void bgra_draw_number_pill(uint32_t *buf, int w, int h, int cx, int cy, int value) {
  char digits[8];
  int len = snprintf(digits, sizeof(digits), "%d", value);
  if (len <= 0 || len > 4) return;
  int scale = 2;
  int text_w = len * (3 * scale) + (len - 1) * 2;
  int text_h = 5 * scale;
  int pad_x = 3, pad_y = 2;
  int box_w = text_w + pad_x * 2;
  int box_h = text_h + pad_y * 2;
  int x0 = cx - box_w / 2;
  int y0 = cy - box_h / 2;
  if (x0 < 1) x0 = 1;
  if (y0 < 1) y0 = 1;
  if (x0 + box_w >= w) x0 = w - box_w - 1;
  if (y0 + box_h >= h) y0 = h - box_h - 1;
  for (int yy = y0; yy < y0 + box_h; ++yy) {
    for (int xx = x0; xx < x0 + box_w; ++xx) {
      bgra_blend_px(buf, w, h, xx, yy, 12, 16, 24, 210);
    }
  }
  int dx = x0 + pad_x;
  int dy = y0 + pad_y;
  for (int i = 0; i < len; ++i) {
    int d = digits[i] - '0';
    if (d < 0 || d > 9) continue;
    for (int row = 0; row < 5; ++row) {
      uint8_t bits = GRID_FONT_3X5[d][row];
      for (int col = 0; col < 3; ++col) {
        if (bits & (1u << (2 - col))) {
          for (int sy = 0; sy < scale; ++sy) {
            for (int sx = 0; sx < scale; ++sx) {
              bgra_blend_px(buf, w, h, dx + col * scale + sx, dy + row * scale + sy, 255, 232, 72, 256);
            }
          }
        }
      }
    }
    dx += 3 * scale + 2;
  }
}

static void bgra_draw_coord_grid_range(uint32_t *buf, int w, int h, int gx1, int gy1, int gx2, int gy2) {
  if (!buf || w < 160 || h < 120) return;
  if (gx1 == 0 && gy1 == 0 && gx2 == 1000 && gy2 == 1000) {
    for (int g = 50; g <= 950; g += 50) {
      int gx = (int)((long long)g * (w - 1) / 1000LL);
      int gy = (int)((long long)g * (h - 1) / 1000LL);
      if (g % 100 == 0) {
        for (int y = 0; y < h; ++y) bgra_blend_px(buf, w, h, gx, y, 0, 215, 255, 52);
        for (int x = 0; x < w; ++x) bgra_blend_px(buf, w, h, x, gy, 0, 215, 255, 52);
        bgra_draw_number_pill(buf, w, h, gx, 9, g);
        bgra_draw_number_pill(buf, w, h, gx, h - 10, g);
        bgra_draw_number_pill(buf, w, h, 16, gy, g);
        bgra_draw_number_pill(buf, w, h, w - 17, gy, g);
      } else {
        for (int t = 0; t < 8; ++t) {
          bgra_blend_px(buf, w, h, gx, t, 255, 232, 72, 160);
          bgra_blend_px(buf, w, h, gx, h - 1 - t, 255, 232, 72, 160);
          bgra_blend_px(buf, w, h, t, gy, 255, 232, 72, 160);
          bgra_blend_px(buf, w, h, w - 1 - t, gy, 255, 232, 72, 160);
        }
      }
    }
    return;
  }
  int span_x = gx2 - gx1;
  int span_y = gy2 - gy1;
  if (span_x < 10 || span_y < 10) return;
  const int divs = 5;
  for (int i = 1; i < divs; ++i) {
    int lx = (int)((long long)i * (w - 1) / divs);
    int ly = (int)((long long)i * (h - 1) / divs);
    int vx = gx1 + (span_x * i) / divs;
    int vy = gy1 + (span_y * i) / divs;
    for (int y = 0; y < h; ++y) bgra_blend_px(buf, w, h, lx, y, 0, 215, 255, 62);
    for (int x = 0; x < w; ++x) bgra_blend_px(buf, w, h, x, ly, 0, 215, 255, 62);
    bgra_draw_number_pill(buf, w, h, lx, 9, vx);
    bgra_draw_number_pill(buf, w, h, lx, h - 10, vx);
    bgra_draw_number_pill(buf, w, h, 16, ly, vy);
    bgra_draw_number_pill(buf, w, h, w - 17, ly, vy);
  }
}

static void bgra_draw_crosshair(uint32_t *buf, int w, int h, int mark_x, int mark_y) {
  if (!buf || mark_x < 0 || mark_y < 0 || mark_x > 1000 || mark_y > 1000) return;
  int cx = (int)((long long)mark_x * (w - 1) / 1000LL);
  int cy = (int)((long long)mark_y * (h - 1) / 1000LL);
  for (int d = -16; d <= 16; ++d) {
    bgra_blend_px(buf, w, h, cx + d, cy - 1, 255, 255, 255, 240);
    bgra_blend_px(buf, w, h, cx + d, cy + 1, 255, 255, 255, 240);
    bgra_blend_px(buf, w, h, cx - 1, cy + d, 255, 255, 255, 240);
    bgra_blend_px(buf, w, h, cx + 1, cy + d, 255, 255, 255, 240);
  }
  for (int d = -15; d <= 15; ++d) {
    bgra_blend_px(buf, w, h, cx + d, cy, 255, 32, 32, 256);
    bgra_blend_px(buf, w, h, cx, cy + d, 255, 32, 32, 256);
  }
  int r = 11;
  for (int dy = -r - 1; dy <= r + 1; ++dy) {
    for (int dx = -r - 1; dx <= r + 1; ++dx) {
      int dist2 = dx * dx + dy * dy;
      if (dist2 >= (r - 1) * (r - 1) && dist2 <= (r + 1) * (r + 1)) {
        bgra_blend_px(buf, w, h, cx + dx, cy + dy, 255, 32, 32, 256);
      }
    }
  }
}

static void bgra_draw_user_cursor(uint32_t *buf, int w, int h, int cur_x, int cur_y) {
  if (!buf || cur_x < 0 || cur_y < 0 || cur_x > 1000 || cur_y > 1000) return;
  int cx = (int)((long long)cur_x * (w - 1) / 1000LL);
  int cy = (int)((long long)cur_y * (h - 1) / 1000LL);
  int r = 9;
  for (int dy = -r - 1; dy <= r + 1; ++dy) {
    for (int dx = -r - 1; dx <= r + 1; ++dx) {
      int d2 = dx * dx + dy * dy;
      if (d2 >= (r - 1) * (r - 1) && d2 <= (r + 1) * (r + 1)) {
        bgra_blend_px(buf, w, h, cx + dx, cy + dy, 0, 235, 96, 256);
      } else if (d2 <= 4) {
        bgra_blend_px(buf, w, h, cx + dx, cy + dy, 255, 255, 255, 256);
      }
    }
  }
  for (int i = 0; i <= 12; ++i) {
    bgra_blend_px(buf, w, h, cx, cy + i, 0, 235, 96, 256);
    bgra_blend_px(buf, w, h, cx + 1, cy + i, 20, 40, 20, 220);
    if (i <= 9) {
      bgra_blend_px(buf, w, h, cx + i, cy + i, 0, 235, 96, 256);
      bgra_blend_px(buf, w, h, cx + i + 1, cy + i, 20, 40, 20, 220);
    }
  }
}

static int bgra_draw_som_marks(uint32_t *buf, int w, int h, int src_x, int src_y, int src_w, int src_h, HWND som_hwnd) {
  enum { SOM_MAX_MARKS = 40 };
  if (!buf || w < 40 || h < 40 || src_w <= 0 || src_h <= 0 || g_uia_count <= 0) return 0;
  if (som_hwnd && g_uia_tree_hwnd && som_hwnd != g_uia_tree_hwnd) return 0;

  RECT placed[SOM_MAX_MARKS];
  int placed_count = 0;

  for (int i = 0; i < g_uia_count && placed_count < SOM_MAX_MARKS; ++i) {
    const UiaEntry *e = &g_uia_table[i];
    if (!e->elem || e->is_password || e->id <= 0) continue;
    int rx0 = (int)e->rect.left - src_x;
    int ry0 = (int)e->rect.top - src_y;
    int rx1 = (int)e->rect.right - src_x;
    int ry1 = (int)e->rect.bottom - src_y;
    if (rx1 <= 0 || ry1 <= 0 || rx0 >= src_w || ry0 >= src_h) continue;
    if (rx0 < 0) rx0 = 0;
    if (ry0 < 0) ry0 = 0;
    if (rx1 > src_w) rx1 = src_w;
    if (ry1 > src_h) ry1 = src_h;
    if (rx1 - rx0 < 2 || ry1 - ry0 < 2) continue;

    int ex0 = (int)((long long)rx0 * w / src_w);
    int ey0 = (int)((long long)ry0 * h / src_h);
    int ex1 = (int)((long long)rx1 * w / src_w);
    int ey1 = (int)((long long)ry1 * h / src_h);

    int eid = e->id;
    int digits = (eid >= 1000) ? 4 : ((eid >= 100) ? 3 : ((eid >= 10) ? 2 : 1));
    int box_w = digits * 6 + (digits - 1) * 2 + 6;
    int box_h = 14;
    if (box_w + 4 >= w || box_h + 4 >= h) continue;

    int cand_x[8] = {
      ex0,
      ex0 + box_w + 2,
      ex0,
      ex1 - box_w,
      ex0,
      ex0,
      ex0 + box_w + 2,
      ex1 - box_w
    };
    int cand_y[8] = {
      ey0,
      ey0,
      ey0 + box_h + 2,
      ey0,
      ey1 - box_h,
      ey0 - box_h - 2,
      ey0 + box_h + 2,
      ey1 - box_h
    };

    int best_x0 = 1, best_y0 = 1;
    long long best_overlap = -1;
    for (int c = 0; c < 8; ++c) {
      int px0 = cand_x[c];
      int py0 = cand_y[c];
      if (px0 < 1) px0 = 1;
      if (py0 < 1) py0 = 1;
      if (px0 + box_w >= w - 1) px0 = w - box_w - 2;
      if (py0 + box_h >= h - 1) py0 = h - box_h - 2;
      int px1 = px0 + box_w;
      int py1 = py0 + box_h;

      long long overlap = 0;
      for (int j = 0; j < placed_count; ++j) {
        int ix0 = (px0 - 1 > placed[j].left) ? (px0 - 1) : (int)placed[j].left;
        int iy0 = (py0 - 1 > placed[j].top) ? (py0 - 1) : (int)placed[j].top;
        int ix1 = (px1 + 1 < placed[j].right) ? (px1 + 1) : (int)placed[j].right;
        int iy1 = (py1 + 1 < placed[j].bottom) ? (py1 + 1) : (int)placed[j].bottom;
        if (ix1 > ix0 && iy1 > iy0) {
          overlap += (long long)(ix1 - ix0) * (long long)(iy1 - iy0);
        }
      }
      if (best_overlap < 0 || overlap < best_overlap) {
        best_overlap = overlap;
        best_x0 = px0;
        best_y0 = py0;
        if (overlap == 0) break;
      }
    }

    placed[placed_count].left = best_x0;
    placed[placed_count].top = best_y0;
    placed[placed_count].right = best_x0 + box_w;
    placed[placed_count].bottom = best_y0 + box_h;
    placed_count++;

    for (int xx = best_x0 - 1; xx <= best_x0 + box_w; ++xx) {
      bgra_blend_px(buf, w, h, xx, best_y0 - 1, 255, 232, 72, 235);
      bgra_blend_px(buf, w, h, xx, best_y0 + box_h, 255, 232, 72, 235);
    }
    for (int yy = best_y0; yy < best_y0 + box_h; ++yy) {
      bgra_blend_px(buf, w, h, best_x0 - 1, yy, 255, 232, 72, 235);
      bgra_blend_px(buf, w, h, best_x0 + box_w, yy, 255, 232, 72, 235);
    }
    bgra_draw_number_pill(buf, w, h, best_x0 + box_w / 2, best_y0 + box_h / 2, eid);
  }
  return placed_count;
}

typedef struct {
  int src_x, src_y, src_w, src_h;
  char tokens[1024];
  RECT *out;
  int count;
  int cap;
} PrivacyEnumCtx;

static int ascii_ci_substr(const char *hay, const char *needle) {
  if (!hay || !needle || !needle[0]) return 0;
  size_t nlen = strlen(needle);
  for (size_t i = 0; hay[i]; ++i) {
    size_t k = 0;
    while (k < nlen && hay[i + k] && tolower((unsigned char)hay[i + k]) == tolower((unsigned char)needle[k])) k++;
    if (k == nlen) return 1;
  }
  return 0;
}

static int privacy_matches_tokens(const wchar_t *wstr, const char *csv) {
  if (!wstr || !wstr[0] || !csv || !csv[0]) return 0;
  char utf8[512];
  int n = WideCharToMultiByte(CP_UTF8, 0, wstr, -1, utf8, (int)sizeof(utf8), NULL, NULL);
  if (n <= 1) return 0;
  const char *p = csv;
  while (*p) {
    while (*p == ',' || *p == ' ' || *p == '\t') p++;
    if (!*p) break;
    const char *start = p;
    while (*p && *p != ',') p++;
    const char *end = p;
    while (end > start && (end[-1] == ' ' || end[-1] == '\t')) end--;
    size_t len = (size_t)(end - start);
    if (len >= 2 && len < 120) {
      char tok[128];
      memcpy(tok, start, len);
      tok[len] = '\0';
      if (ascii_ci_substr(utf8, tok)) return 1;
    }
  }
  return 0;
}

static void privacy_push_rect(RECT *out, int *count, int cap, RECT r, int src_x, int src_y, int src_w, int src_h, int pad) {
  if (*count >= cap) return;
  RECT c;
  c.left = r.left - pad;
  c.top = r.top - pad;
  c.right = r.right + pad;
  c.bottom = r.bottom + pad;
  if (c.left < src_x) c.left = src_x;
  if (c.top < src_y) c.top = src_y;
  if (c.right > src_x + src_w) c.right = src_x + src_w;
  if (c.bottom > src_y + src_h) c.bottom = src_y + src_h;
  if (c.right - c.left < 4 || c.bottom - c.top < 4) return;
  out[(*count)++] = c;
}

static BOOL CALLBACK privacy_enum_windows_cb(HWND hwnd, LPARAM lParam) {
  PrivacyEnumCtx *ctx = (PrivacyEnumCtx *)lParam;
  if (ctx->count >= ctx->cap) return FALSE;
  if (!IsWindowVisible(hwnd) || IsIconic(hwnd) || is_window_cloaked(hwnd)) return TRUE;
  RECT wr;
  if (!GetWindowRect(hwnd, &wr)) return TRUE;
  if (wr.right - wr.left < 24 || wr.bottom - wr.top < 24) return TRUE;
  if (wr.right <= ctx->src_x || wr.left >= ctx->src_x + ctx->src_w ||
      wr.bottom <= ctx->src_y || wr.top >= ctx->src_y + ctx->src_h) return TRUE;
  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  if (pid == GetCurrentProcessId()) return TRUE;
  wchar_t pname[128] = {0};
  wchar_t title[256] = {0};
  get_process_name(pid, pname, 128);
  GetWindowTextW(hwnd, title, 256);
  if (privacy_matches_tokens(pname, ctx->tokens) || privacy_matches_tokens(title, ctx->tokens)) {
    privacy_push_rect(ctx->out, &ctx->count, ctx->cap, wr, ctx->src_x, ctx->src_y, ctx->src_w, ctx->src_h, 0);
  }
  return TRUE;
}

static int privacy_collect_rects(int src_x, int src_y, int src_w, int src_h, HWND target_hwnd, RECT *out, int cap) {
  if (!out || cap <= 0) return 0;
  PrivacyEnumCtx ctx;
  ctx.src_x = src_x; ctx.src_y = src_y; ctx.src_w = src_w; ctx.src_h = src_h;
  ctx.out = out; ctx.count = 0; ctx.cap = cap;
  ctx.tokens[0] = '\0';

  DWORD now = GetTickCount();
  EnterCriticalSection(&g_privacy_lock);
  strncpy(ctx.tokens, g_privacy_apps, sizeof(ctx.tokens) - 1);
  ctx.tokens[sizeof(ctx.tokens) - 1] = '\0';
  int kept = 0;
  for (int i = 0; i < g_pwd_rect_count; ++i) {
    if ((DWORD)(now - g_pwd_rects[i].at_tick) > 30000u) continue;
    if (!IsWindow(g_pwd_rects[i].hwnd) || !IsWindowVisible(g_pwd_rects[i].hwnd) || IsIconic(g_pwd_rects[i].hwnd)) continue;
    g_pwd_rects[kept++] = g_pwd_rects[i];
    if (!target_hwnd || g_pwd_rects[i].hwnd == target_hwnd) {
      privacy_push_rect(out, &ctx.count, cap, g_pwd_rects[i].rect, src_x, src_y, src_w, src_h, 4);
    }
  }
  g_pwd_rect_count = kept;
  LeaveCriticalSection(&g_privacy_lock);

  if (ctx.tokens[0]) {
    if (target_hwnd) {
      privacy_enum_windows_cb(target_hwnd, (LPARAM)&ctx);
    } else {
      EnumWindows(privacy_enum_windows_cb, (LPARAM)&ctx);
    }
  }

  if (g_cap_uia && ctx.count < cap) {
    IUIAutomationElement *focused = NULL;
    if (SUCCEEDED(IUIAutomation_GetFocusedElement(g_cap_uia, &focused)) && focused) {
      BOOL is_pwd = FALSE;
      if (SUCCEEDED(IUIAutomationElement_get_CurrentIsPassword(focused, &is_pwd)) && is_pwd) {
        RECT fr = {0, 0, 0, 0};
        if (SUCCEEDED(IUIAutomationElement_get_CurrentBoundingRectangle(focused, &fr))) {
          privacy_push_rect(out, &ctx.count, cap, fr, src_x, src_y, src_w, src_h, 6);
        }
      }
      IUIAutomationElement_Release(focused);
    }
  }
  return ctx.count;
}

static void bgra_apply_privacy_masks(uint32_t *buf, int w, int h, int src_x, int src_y, int src_w, int src_h,
                                     const RECT *rects, int count) {
  if (!buf || w <= 0 || h <= 0 || src_w <= 0 || src_h <= 0 || !rects || count <= 0) return;
  const uint32_t fill = 0xFF0D1117u;
  const uint32_t border = 0xFFC83232u;
  for (int i = 0; i < count; ++i) {
    int x0 = (int)((long long)(rects[i].left - src_x) * w / src_w);
    int y0 = (int)((long long)(rects[i].top - src_y) * h / src_h);
    int x1 = (int)((long long)(rects[i].right - src_x) * w / src_w);
    int y1 = (int)((long long)(rects[i].bottom - src_y) * h / src_h);
    if (x0 < 0) x0 = 0;
    if (y0 < 0) y0 = 0;
    if (x1 > w) x1 = w;
    if (y1 > h) y1 = h;
    if (x1 <= x0 || y1 <= y0) continue;
    for (int y = y0; y < y1; ++y) {
      uint32_t *row = buf + (size_t)y * (size_t)w;
      int is_tb = (y <= y0 + 1 || y >= y1 - 2);
      for (int x = x0; x < x1; ++x) {
        int is_lr = (x <= x0 + 1 || x >= x1 - 2);
        row[x] = (is_tb || is_lr) ? border : fill;
      }
    }
  }
}

/* Gerekirse önce küçültür, gizlilik maskesi ve isteğe bağlı koordinat ızgarası/nişangâh/imleç/SoM çizer, sonra JPEG'e çevirir. */
static int encode_frame_jpeg_ex(const uint8_t *bits, int src_w, int src_h, int max_w, float quality,
                                int draw_grid, int gx1, int gy1, int gx2, int gy2,
                                int mark_x, int mark_y, int cur_x, int cur_y,
                                int draw_som, int src_x, int src_y, HWND som_hwnd, int *som_count_out,
                                const RECT *mask_rects, int mask_count,
                                uint8_t **out_bytes, size_t *out_len, int *out_w, int *out_h) {
  if (som_count_out) *som_count_out = 0;
  int draw_cur = draw_grid && gx1 == 0 && gy1 == 0 && gx2 == 1000 && gy2 == 1000 && cur_x >= 0 && cur_y >= 0;
  int need_overlay = draw_grid || (mark_x >= 0 && mark_y >= 0) || draw_cur || draw_som || (mask_count > 0);
  if (max_w > 0 && src_w > max_w) {
    int dw = max_w;
    int dh = (int)((long long)src_h * max_w / src_w);
    if (dh < 1) dh = 1;
    uint8_t *small = downscale_bgra(bits, src_w, src_h, dw, dh);
    if (small) {
      if (mask_count > 0) bgra_apply_privacy_masks((uint32_t *)small, dw, dh, src_x, src_y, src_w, src_h, mask_rects, mask_count);
      if (draw_grid) bgra_draw_coord_grid_range((uint32_t *)small, dw, dh, gx1, gy1, gx2, gy2);
      if (draw_cur) bgra_draw_user_cursor((uint32_t *)small, dw, dh, cur_x, cur_y);
      if (mark_x >= 0 && mark_y >= 0) bgra_draw_crosshair((uint32_t *)small, dw, dh, mark_x, mark_y);
      if (draw_som) {
        int sc = bgra_draw_som_marks((uint32_t *)small, dw, dh, src_x, src_y, src_w, src_h, som_hwnd);
        if (som_count_out) *som_count_out = sc;
      }
      return encode_dib_jpeg(small, dw, dh, 0, quality, out_bytes, out_len, out_w, out_h);
    }
  }
  if (need_overlay) {
    size_t sz = (size_t)src_w * (size_t)src_h * 4u;
    if (g_scale_cap < sz) {
      uint8_t *nb = (uint8_t *)realloc(g_scale_buf, sz);
      if (nb) {
        g_scale_buf = nb;
        g_scale_cap = sz;
      }
    }
    if (g_scale_buf && g_scale_cap >= sz) {
      memcpy(g_scale_buf, bits, sz);
      if (mask_count > 0) bgra_apply_privacy_masks((uint32_t *)g_scale_buf, src_w, src_h, src_x, src_y, src_w, src_h, mask_rects, mask_count);
      if (draw_grid) bgra_draw_coord_grid_range((uint32_t *)g_scale_buf, src_w, src_h, gx1, gy1, gx2, gy2);
      if (draw_cur) bgra_draw_user_cursor((uint32_t *)g_scale_buf, src_w, src_h, cur_x, cur_y);
      if (mark_x >= 0 && mark_y >= 0) bgra_draw_crosshair((uint32_t *)g_scale_buf, src_w, src_h, mark_x, mark_y);
      if (draw_som) {
        int sc = bgra_draw_som_marks((uint32_t *)g_scale_buf, src_w, src_h, src_x, src_y, src_w, src_h, som_hwnd);
        if (som_count_out) *som_count_out = sc;
      }
      return encode_dib_jpeg(g_scale_buf, src_w, src_h, 0, quality, out_bytes, out_len, out_w, out_h);
    }
  }
  return encode_dib_jpeg(bits, src_w, src_h, max_w, quality, out_bytes, out_len, out_w, out_h);
}

static int encode_frame_jpeg(const uint8_t *bits, int src_w, int src_h, int max_w, float quality,
                             uint8_t **out_bytes, size_t *out_len, int *out_w, int *out_h) {
  return encode_frame_jpeg_ex(bits, src_w, src_h, max_w, quality, 0, 0, 0, 1000, 1000, -1, -1, -1, -1, 0, 0, 0, NULL, NULL, NULL, 0, out_bytes, out_len, out_w, out_h);
}

static void handle_capture(long long id, const char *req) {
  LARGE_INTEGER freq, t0, t1;
  QueryPerformanceFrequency(&freq);
  QueryPerformanceCounter(&t0);

  char *mode = json_get_str(req, "mode");
  if (!mode) mode = _strdup("screen");
  char *skip_hash = json_get_str(req, "skipHash");
  char *skip_raw_hash = json_get_str(req, "skipRawHash");

  long long max_w = 1024, quality = 55, hwnd_val = 0, draw_grid = 0, draw_som = 0, mark_x = -1, mark_y = -1;
  long long gx1 = 0, gy1 = 0, gx2 = 1000, gy2 = 1000;
  long long rx = 0, ry = 0, rw = 0, rh = 0;
  long long privacy_req = -1;
  json_get_i64(req, "maxWidth", &max_w);
  json_get_i64(req, "quality", &quality);
  json_get_i64(req, "hwnd", &hwnd_val);
  json_get_bool_or_i64(req, "grid", &draw_grid);
  json_get_bool_or_i64(req, "som", &draw_som);
  json_get_bool_or_i64(req, "privacyShield", &privacy_req);
  json_get_i64(req, "gridX1", &gx1);
  json_get_i64(req, "gridY1", &gy1);
  json_get_i64(req, "gridX2", &gx2);
  json_get_i64(req, "gridY2", &gy2);
  json_get_i64(req, "markX", &mark_x);
  json_get_i64(req, "markY", &mark_y);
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
    free(skip_raw_hash);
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
      free(skip_raw_hash);
      emit_error(id, "Hedef pencere bulunamadi.");
      return;
    }
    if (IsIconic(target_hwnd)) {
      ReleaseDC(NULL, screen_dc);
      free(mode);
      free(skip_hash);
      free(skip_raw_hash);
      emit_error(id, "Hedef pencere simge durumunda; yakalanamadi.");
      return;
    }
    RECT wr;
    if (!GetWindowRect(target_hwnd, &wr)) {
      ReleaseDC(NULL, screen_dc);
      free(mode);
      free(skip_hash);
      free(skip_raw_hash);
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
    free(skip_raw_hash);
    emit_error(id, "Yakalama boyutlari gecersiz.");
    return;
  }

  const uint8_t *bits = NULL;
  int captured = 0;
  int dxgi_used = 0;
  const char *backend = "gdi";
  if (full_screen && dx_grab(src_w, src_h)) {
    bits = g_dx_buf;
    captured = 1;
    dxgi_used = 1;
    backend = "dxgi";
  } else {
    if (!ensure_capture_dib(screen_dc, src_w, src_h)) {
      ReleaseDC(NULL, screen_dc);
      free(mode);
      free(skip_hash);
      free(skip_raw_hash);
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
    free(skip_raw_hash);
    emit_error(id, "Goruntu yakalanamadi.");
    return;
  }

  int cur_nx = -1, cur_ny = -1;
  if (!target_hwnd && src_w > 1 && src_h > 1) {
    POINT cpt = {0, 0};
    if (GetCursorPos(&cpt) &&
        cpt.x >= src_x && cpt.x < src_x + src_w &&
        cpt.y >= src_y && cpt.y < src_y + src_h) {
      cur_nx = (int)((long long)(cpt.x - src_x) * 1000LL / (src_w - 1));
      cur_ny = (int)((long long)(cpt.y - src_y) * 1000LL / (src_h - 1));
      if (cur_nx < 0) cur_nx = 0;
      if (cur_nx > 1000) cur_nx = 1000;
      if (cur_ny < 0) cur_ny = 0;
      if (cur_ny > 1000) cur_ny = 1000;
    }
  }

  uint64_t raw_px_hash;
  if (dxgi_used && !g_dx_last_frame_updated && g_dx_last_raw_hash != 0) {
    raw_px_hash = g_dx_last_raw_hash;
  } else {
    raw_px_hash = hash_dib_sampled(bits, src_w, src_h);
    if (dxgi_used) g_dx_last_raw_hash = raw_px_hash;
  }
  uint64_t prev_raw_px_hash = 0;
  int has_prev_region_hash = 0;
  if (!target_hwnd && strcmp(mode, "region") == 0 && !full_screen && g_last_full_bits &&
      src_x >= g_last_full_x && src_y >= g_last_full_y &&
      src_x + src_w <= g_last_full_x + g_last_full_w &&
      src_y + src_h <= g_last_full_y + g_last_full_h) {
    prev_raw_px_hash = hash_dib_region_sampled(
      g_last_full_bits, g_last_full_w, g_last_full_h,
      src_x - g_last_full_x, src_y - g_last_full_y, src_w, src_h);
    if (prev_raw_px_hash != 0) has_prev_region_hash = 1;
  }
  if (!target_hwnd && (full_screen || (strcmp(mode, "region") == 0 && src_w >= 640 && src_h >= 480))) {
    store_last_full_frame(bits, src_x, src_y, src_w, src_h, raw_px_hash);
  }

  RECT mask_rects[MAX_PRIVACY_MASKS];
  int mask_count = 0;
  int use_privacy = (privacy_req >= 0) ? (privacy_req != 0) : (InterlockedCompareExchange(&g_privacy_enabled, 0, 0) != 0);
  if (use_privacy) {
    mask_count = privacy_collect_rects(src_x, src_y, src_w, src_h, target_hwnd, mask_rects, MAX_PRIVACY_MASKS);
  }
  uint64_t px_hash = raw_px_hash;
  if (px_hash != 0 && mask_count > 0) {
    uint64_t mtag = (uint64_t)mask_count * 0x9e3779b97f4a7c15ULL;
    mtag ^= (uint64_t)(unsigned int)mask_rects[0].left ^ ((uint64_t)(unsigned int)mask_rects[0].top << 16);
    px_hash ^= mtag;
    px_hash = (px_hash ^ (px_hash >> 30)) * 0xbf58476d1ce4e5b9ULL;
    if (px_hash == 0) px_hash = 1;
  }
  if (px_hash != 0 && cur_nx >= 0 && cur_ny >= 0) {
    uint64_t cur_tag = ((uint64_t)(cur_nx >> 3) << 16) | (uint64_t)(cur_ny >> 3);
    px_hash ^= cur_tag * 0x9e3779b97f4a7c15ULL;
    px_hash = (px_hash ^ (px_hash >> 30)) * 0xbf58476d1ce4e5b9ULL;
    if (px_hash == 0) px_hash = 1;
  }
  char raw_px_hash_hex[20];
  char px_hash_hex[20];
  char prev_raw_hash_hex[20] = {0};
  snprintf(raw_px_hash_hex, sizeof(raw_px_hash_hex), "%016llx", (unsigned long long)raw_px_hash);
  snprintf(px_hash_hex, sizeof(px_hash_hex), "%016llx", (unsigned long long)px_hash);
  if (has_prev_region_hash) {
    snprintf(prev_raw_hash_hex, sizeof(prev_raw_hash_hex), "%016llx", (unsigned long long)prev_raw_px_hash);
  }

  int raw_skipped = skip_raw_hash && raw_px_hash != 0 && strcmp(skip_raw_hash, raw_px_hash_hex) == 0;
  int full_skipped = skip_hash && px_hash != 0 && strcmp(skip_hash, px_hash_hex) == 0;
  if (raw_skipped || full_skipped) {
    free(mode);
    free(skip_hash);
    free(skip_raw_hash);
    QueryPerformanceCounter(&t1);
    double ms = (double)(t1.QuadPart - t0.QuadPart) * 1000.0 / (double)freq.QuadPart;
    StrBuf sb;
    sb_init(&sb, 352);
    sb_printf(&sb,
      "{\"unchanged\":true,\"srcX\":%d,\"srcY\":%d,\"srcWidth\":%d,\"srcHeight\":%d,"
      "\"captureMs\":%.2f,\"backend\":\"%s\",\"pixelHash\":\"%s\",\"rawPixelHash\":\"%s\",\"fingerprint\":\"%s\"",
      src_x, src_y, src_w, src_h, ms, backend, px_hash_hex, raw_px_hash_hex, px_hash_hex);
    if (has_prev_region_hash) sb_printf(&sb, ",\"prevRawPixelHash\":\"%s\"", prev_raw_hash_hex);
    if (cur_nx >= 0 && cur_ny >= 0) sb_printf(&sb, ",\"cursorX\":%d,\"cursorY\":%d", cur_nx, cur_ny);
    append_active_window_json(&sb);
    sb_append(&sb, "}");
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }
  free(skip_hash);
  free(skip_raw_hash);

  uint8_t *jpg = NULL;
  size_t jpg_len = 0;
  int out_w = 0, out_h = 0, som_count = 0;
  int enc_ok = encode_frame_jpeg_ex(bits, src_w, src_h, (int)max_w, (float)quality / 100.0f,
    draw_grid != 0, (int)gx1, (int)gy1, (int)gx2, (int)gy2, (int)mark_x, (int)mark_y, cur_nx, cur_ny,
    draw_som != 0, src_x, src_y, target_hwnd, &som_count, mask_rects, mask_count, &jpg, &jpg_len, &out_w, &out_h);
  free(mode);

  if (!enc_ok || !jpg) {
    free(jpg);
    emit_error(id, "JPEG kodlama basarisiz.");
    return;
  }

  uint64_t hash = fnv1a64(jpg, jpg_len);
  size_t b64_len = ((jpg_len + 2) / 3) * 4;
  QueryPerformanceCounter(&t1);
  double ms = (double)(t1.QuadPart - t0.QuadPart) * 1000.0 / (double)freq.QuadPart;

  StrBuf sb;
  sb_init(&sb, b64_len + 512);
  sb_printf(&sb,
    "{\"unchanged\":false,\"width\":%d,\"height\":%d,\"srcX\":%d,\"srcY\":%d,\"srcWidth\":%d,\"srcHeight\":%d,"
    "\"bytes\":%zu,\"captureMs\":%.2f,\"backend\":\"%s\",\"pixelHash\":\"%s\",\"rawPixelHash\":\"%s\",\"fingerprint\":\"%016llx\",\"privacyMasked\":%d",
    out_w, out_h, src_x, src_y, src_w, src_h, jpg_len, ms, backend, px_hash_hex, raw_px_hash_hex, (unsigned long long)hash, mask_count);
  if (has_prev_region_hash) sb_printf(&sb, ",\"prevRawPixelHash\":\"%s\"", prev_raw_hash_hex);
  if (cur_nx >= 0 && cur_ny >= 0) sb_printf(&sb, ",\"cursorX\":%d,\"cursorY\":%d", cur_nx, cur_ny);
  if (draw_som != 0) sb_printf(&sb, ",\"somCount\":%d", som_count);
  append_active_window_json(&sb);
  sb_append(&sb, ",\"jpegBase64\":\"");
  sb_append_base64(&sb, jpg, jpg_len);
  sb_append(&sb, "\"}");
  free(jpg);
  if (sb.oom || !sb.data) {
    sb_free(&sb);
    emit_error(id, "Bellek yetersiz.");
    return;
  }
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
    g_uia_table[i].rect.left = 0;
    g_uia_table[i].rect.top = 0;
    g_uia_table[i].rect.right = 0;
    g_uia_table[i].rect.bottom = 0;
  }
  g_uia_count = 0;
  g_uia_tree_hwnd = NULL;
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
    case UIA_GroupControlTypeId: return "group";
    case UIA_CustomControlTypeId: return "custom";
    case UIA_PaneControlTypeId: return "pane";
    case UIA_ImageControlTypeId: return "image";
    default: return NULL;
  }
}

static int uia_build_types_condition(const CONTROLTYPEID *types, int n, IUIAutomationCondition **out_cond) {
  IUIAutomationCondition *conds[20];
  int built = 0;
  for (int i = 0; i < n && built < 20; ++i) {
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
  return uia_build_types_condition(types, (int)(sizeof(types) / sizeof(types[0])), out_cond);
}

static int uia_build_broad_condition(IUIAutomationCondition **out_cond) {
  static const CONTROLTYPEID types[] = {
    UIA_TextControlTypeId,
    UIA_GroupControlTypeId,
    UIA_CustomControlTypeId,
    UIA_PaneControlTypeId,
    UIA_ImageControlTypeId
  };
  return uia_build_types_condition(types, (int)(sizeof(types) / sizeof(types[0])), out_cond);
}

static void init_uia_caches(void) {
  if (!g_uia) return;
  uia_build_interactive_condition(&g_interactive_cond);
  uia_build_broad_condition(&g_broad_find_cond);

  VARIANT v;
  VariantInit(&v);
  v.vt = VT_I4;
  v.lVal = UIA_TabItemControlTypeId;
  IUIAutomation_CreatePropertyCondition(g_uia, UIA_ControlTypePropertyId, v, &g_tab_cond);

  v.lVal = UIA_TabControlTypeId;
  IUIAutomation_CreatePropertyCondition(g_uia, UIA_ControlTypePropertyId, v, &g_tab_container_cond);

  v.lVal = UIA_TextControlTypeId;
  IUIAutomation_CreatePropertyCondition(g_uia, UIA_ControlTypePropertyId, v, &g_text_cond);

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
    IUIAutomationCacheRequest_AddProperty(g_uia_find_cache, UIA_HelpTextPropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_find_cache, UIA_ValueValuePropertyId);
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
  if (SUCCEEDED(IUIAutomation_CreateCacheRequest(g_uia, &g_uia_text_cache)) && g_uia_text_cache) {
    IUIAutomationCacheRequest_AddProperty(g_uia_text_cache, UIA_NamePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_text_cache, UIA_BoundingRectanglePropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_text_cache, UIA_IsOffscreenPropertyId);
    IUIAutomationCacheRequest_AddProperty(g_uia_text_cache, UIA_IsPasswordPropertyId);
  }
}

static void release_uia_caches(void) {
  if (g_interactive_cond) { IUIAutomationCondition_Release(g_interactive_cond); g_interactive_cond = NULL; }
  if (g_broad_find_cond) { IUIAutomationCondition_Release(g_broad_find_cond); g_broad_find_cond = NULL; }
  if (g_text_cond) { IUIAutomationCondition_Release(g_text_cond); g_text_cond = NULL; }
  if (g_tab_cond) { IUIAutomationCondition_Release(g_tab_cond); g_tab_cond = NULL; }
  if (g_tab_container_cond) { IUIAutomationCondition_Release(g_tab_container_cond); g_tab_container_cond = NULL; }
  if (g_scroll_cond) { IUIAutomationCondition_Release(g_scroll_cond); g_scroll_cond = NULL; }
  if (g_uia_tree_cache) { IUIAutomationCacheRequest_Release(g_uia_tree_cache); g_uia_tree_cache = NULL; }
  if (g_uia_find_cache) { IUIAutomationCacheRequest_Release(g_uia_find_cache); g_uia_find_cache = NULL; }
  if (g_uia_text_cache) { IUIAutomationCacheRequest_Release(g_uia_text_cache); g_uia_text_cache = NULL; }
  if (g_uia_tab_cache) { IUIAutomationCacheRequest_Release(g_uia_tab_cache); g_uia_tab_cache = NULL; }
  if (g_uia_scroll_cache) { IUIAutomationCacheRequest_Release(g_uia_scroll_cache); g_uia_scroll_cache = NULL; }
}

typedef struct {
  int top;
  int left;
  wchar_t *text;
} UiaTextChunk;

static int cmp_text_chunk_top(const void *a, const void *b) {
  const UiaTextChunk *ca = (const UiaTextChunk *)a;
  const UiaTextChunk *cb = (const UiaTextChunk *)b;
  if (ca->top != cb->top) return ca->top < cb->top ? -1 : 1;
  if (ca->left != cb->left) return ca->left < cb->left ? -1 : 1;
  return 0;
}

static int cmp_text_chunk_left(const void *a, const void *b) {
  const UiaTextChunk *ca = (const UiaTextChunk *)a;
  const UiaTextChunk *cb = (const UiaTextChunk *)b;
  if (ca->left != cb->left) return ca->left < cb->left ? -1 : 1;
  if (ca->top != cb->top) return ca->top < cb->top ? -1 : 1;
  return 0;
}

static int norm_coord_1000(int px, int origin, int span) {
  int denom = span > 1 ? (span - 1) : 1;
  int v = (int)((long long)(px - origin) * 1000LL / denom);
  if (v < 0) v = 0;
  if (v > 1000) v = 1000;
  return v;
}

static void resolve_monitor_bounds(HWND hwnd, const char *req, int *out_ox, int *out_oy, int *out_w, int *out_h) {
  long long req_ox = 0, req_oy = 0, req_w = 0, req_h = 0;
  int has_w = req && json_get_i64(req, "screenW", &req_w) && req_w > 1;
  int has_h = req && json_get_i64(req, "screenH", &req_h) && req_h > 1;
  if (has_w && has_h) {
    if (req) {
      json_get_i64(req, "originX", &req_ox);
      json_get_i64(req, "originY", &req_oy);
    }
    *out_ox = (int)req_ox;
    *out_oy = (int)req_oy;
    *out_w = (int)req_w;
    *out_h = (int)req_h;
    return;
  }
  HMONITOR hmon = hwnd ? MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) : NULL;
  MONITORINFO mi;
  memset(&mi, 0, sizeof(mi));
  mi.cbSize = sizeof(mi);
  if (hmon && GetMonitorInfoW(hmon, &mi)) {
    int mw = mi.rcMonitor.right - mi.rcMonitor.left;
    int mh = mi.rcMonitor.bottom - mi.rcMonitor.top;
    if (mw > 1 && mh > 1) {
      *out_ox = mi.rcMonitor.left;
      *out_oy = mi.rcMonitor.top;
      *out_w = mw;
      *out_h = mh;
      return;
    }
  }
  int sw = GetSystemMetrics(SM_CXSCREEN);
  int sh = GetSystemMetrics(SM_CYSCREEN);
  *out_ox = 0;
  *out_oy = 0;
  *out_w = sw > 1 ? sw : 1920;
  *out_h = sh > 1 ? sh : 1080;
}

static void append_uia_visible_text(StrBuf *sb, IUIAutomationElement *root, int ox, int oy, int scr_w, int scr_h) {
  IUIAutomationElement *foc = NULL;
  if (SUCCEEDED(IUIAutomation_GetFocusedElement(g_uia, &foc)) && foc) {
    BOOL is_pwd = FALSE;
    CONTROLTYPEID ct = 0;
    BSTR fname = NULL;
    VARIANT fval;
    VariantInit(&fval);
    IUIAutomationElement_get_CurrentIsPassword(foc, &is_pwd);
    IUIAutomationElement_get_CurrentControlType(foc, &ct);
    IUIAutomationElement_get_CurrentName(foc, &fname);
    if (!is_pwd) IUIAutomationElement_GetCurrentPropertyValue(foc, UIA_ValueValuePropertyId, &fval);
    const char *frole = control_type_name(ct);
    sb_printf(sb, ",\"focusedElement\":{\"role\":\"%s\",\"name\":", frole ? frole : "unknown");
    sb_json_wstr(sb, (fname && !is_pwd) ? fname : L"", 160);
    sb_append(sb, ",\"value\":");
    sb_json_wstr(sb, (!is_pwd && fval.vt == VT_BSTR && fval.bstrVal) ? fval.bstrVal : L"", 240);
    sb_append(sb, "}");
    VariantClear(&fval);
    if (fname) SysFreeString(fname);
    IUIAutomationElement_Release(foc);
  }

  if (!g_text_cond) return;
  IUIAutomationElementArray *tarr = NULL;
  if (g_uia_text_cache) {
    IUIAutomationElement_FindAllBuildCache(root, TreeScope_Subtree, g_text_cond, g_uia_text_cache, &tarr);
  } else {
    IUIAutomationElement_FindAll(root, TreeScope_Subtree, g_text_cond, &tarr);
  }
  if (!tarr) return;

  int total = 0;
  IUIAutomationElementArray_get_Length(tarr, &total);
  UiaTextChunk chunks[320];
  int count = 0;
  DWORD start_tick = GetTickCount();
  for (int i = 0; i < total && count < 320; ++i) {
    if ((i & 31) == 0 && (DWORD)(GetTickCount() - start_tick) > 450u) break;
    IUIAutomationElement *node = NULL;
    if (FAILED(IUIAutomationElementArray_GetElement(tarr, i, &node)) || !node) continue;
    BOOL is_pwd = FALSE, is_off = FALSE;
    RECT r = {0, 0, 0, 0};
    BSTR bn = NULL;
    if (g_uia_text_cache) {
      IUIAutomationElement_get_CachedIsPassword(node, &is_pwd);
      IUIAutomationElement_get_CachedIsOffscreen(node, &is_off);
      IUIAutomationElement_get_CachedBoundingRectangle(node, &r);
      IUIAutomationElement_get_CachedName(node, &bn);
    } else {
      IUIAutomationElement_get_CurrentIsPassword(node, &is_pwd);
      IUIAutomationElement_get_CurrentIsOffscreen(node, &is_off);
      IUIAutomationElement_get_CurrentBoundingRectangle(node, &r);
      IUIAutomationElement_get_CurrentName(node, &bn);
    }
    if (!is_pwd && !is_off && bn && bn[0] &&
        r.right - r.left >= 2 && r.bottom - r.top >= 4 &&
        r.top >= oy && r.left >= ox && r.top < oy + scr_h && r.left < ox + scr_w) {
      const wchar_t *p = bn;
      while (*p == L' ' || *p == L'\t' || *p == L'\r' || *p == L'\n') p++;
      if (*p) {
        chunks[count].top = (int)r.top;
        chunks[count].left = (int)r.left;
        chunks[count].text = _wcsdup(p);
        if (chunks[count].text) count++;
      }
    }
    if (bn) SysFreeString(bn);
    IUIAutomationElement_Release(node);
  }
  IUIAutomationElementArray_Release(tarr);

  if (count > 1) {
    qsort(chunks, (size_t)count, sizeof(UiaTextChunk), cmp_text_chunk_top);
    int row_start = 0;
    while (row_start < count) {
      int row_top = chunks[row_start].top;
      int row_end = row_start + 1;
      while (row_end < count && chunks[row_end].top - row_top <= 14) row_end++;
      if (row_end - row_start > 1) {
        qsort(&chunks[row_start], (size_t)(row_end - row_start), sizeof(UiaTextChunk), cmp_text_chunk_left);
      }
      row_start = row_end;
    }
  }

  wchar_t out[2600];
  size_t olen = 0;
  int prev_row_top = -1000;
  for (int i = 0; i < count && olen + 2 < 2500; ++i) {
    if (i > 0) {
      int same_line = (chunks[i].top - prev_row_top <= 14);
      out[olen++] = same_line ? L' ' : L'\n';
      if (!same_line) prev_row_top = chunks[i].top;
    } else {
      prev_row_top = chunks[i].top;
    }
    const wchar_t *s = chunks[i].text;
    while (*s && olen + 1 < 2500) {
      wchar_t ch = *s++;
      if (ch == L'\r') continue;
      out[olen++] = (ch == L'\n' || ch == L'\t') ? L' ' : ch;
    }
  }
  out[olen] = L'\0';
  for (int i = 0; i < count; ++i) free(chunks[i].text);

  sb_append(sb, ",\"visibleText\":");
  sb_json_wstr(sb, out, 2500);
}

static void handle_uia_tree(long long id, const char *req) {
  if (!g_uia || !g_interactive_cond) {
    emit_error(id, "UI Automation baslatilamadi.");
    return;
  }
  long long hwnd_val = 0, max_el = 100, ex_pid = 0, include_text = 0;
  json_get_i64(req, "hwnd", &hwnd_val);
  json_get_i64(req, "maxElements", &max_el);
  json_get_i64(req, "excludePid", &ex_pid);
  json_get_bool_or_i64(req, "includeText", &include_text);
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
  if (hwnd_val == 0) {
    HWND popup = find_owned_popup_hwnd(hwnd);
    if (popup) hwnd = popup;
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
  g_uia_tree_gen++;
  g_uia_tree_hwnd = hwnd;
  wchar_t title[256] = {0};
  GetWindowTextW(hwnd, title, 256);
  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  wchar_t pname[260] = {0};
  get_process_name(pid, pname, 260);
  int ox = 0, oy = 0, scr_w = 1920, scr_h = 1080;
  resolve_monitor_bounds(hwnd, req, &ox, &oy, &scr_w, &scr_h);

  StrBuf sb;
  sb_init(&sb, 8192);
  sb_printf(&sb, "{\"hwnd\":%lld,\"treeGen\":%llu,\"pid\":%lu,\"processName\":",
    (long long)(intptr_t)hwnd, (unsigned long long)g_uia_tree_gen, (unsigned long)pid);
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
    if (is_pwd && !is_off && (r.right - r.left >= 4) && (r.bottom - r.top >= 4)) {
      privacy_record_pwd_rect(hwnd, r);
    }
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
      g_uia_table[g_uia_count].rect = r;
      g_uia_count++;

      int cx = norm_coord_1000((int)(r.left + (r.right - r.left) / 2), ox, scr_w);
      int cy = norm_coord_1000((int)(r.top + (r.bottom - r.top) / 2), oy, scr_h);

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

  sb_printf(&sb, "],\"count\":%d,\"scanned\":%d", g_uia_count, total);
  if (include_text) {
    append_uia_visible_text(&sb, root, ox, oy, scr_w, scr_h);
  }
  sb_append(&sb, "}");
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
  long long req_tree_gen = 0;
  if (json_get_i64(req, "treeGen", &req_tree_gen)) {
    if (req_tree_gen <= 0 || (uint64_t)req_tree_gen != g_uia_tree_gen || !g_uia_tree_hwnd || !IsWindow(g_uia_tree_hwnd)) {
      emit_error(id, "Bayat UIA ogesi (agac yenilenmis veya pencere kapanmis); once uia_tree ile yenile.");
      return;
    }
  } else if (g_uia_tree_hwnd && !IsWindow(g_uia_tree_hwnd)) {
    emit_error(id, "Bayat UIA ogesi (hedef pencere artik acik degil).");
    return;
  }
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

static void uia_scan_pass(
    IUIAutomationElement *root,
    IUIAutomationCondition *cond,
    IUIAutomationCacheRequest *cache,
    const wchar_t *folded_query,
    const char *role_filter,
    int occurrence,
    int has_near,
    int near_x,
    int near_y,
    int max_dist,
    int ox,
    int oy,
    int scr_w,
    int scr_h,
    DWORD time_limit_ms,
    int is_broad,
    int prefer_editable,
    IUIAutomationElement **best_io,
    int *best_score_io,
    long long *best_area_io,
    RECT *best_rect_io,
    wchar_t *best_name_io,
    const char **best_role_io,
    int *match_seen_io) {
  if (!root || !cond) return;
  IUIAutomationElementArray *arr = NULL;
  if (cache) IUIAutomationElement_FindAllBuildCache(root, TreeScope_Subtree, cond, cache, &arr);
  else IUIAutomationElement_FindAll(root, TreeScope_Subtree, cond, &arr);
  if (!arr) return;

  int total = 0;
  IUIAutomationElementArray_get_Length(arr, &total);
  DWORD start_tick = GetTickCount();

  for (int i = 0; i < total; ++i) {
    if ((i & 31) == 0 && (DWORD)(GetTickCount() - start_tick) > time_limit_ms) break;
    IUIAutomationElement *node = NULL;
    if (FAILED(IUIAutomationElementArray_GetElement(arr, i, &node)) || !node) continue;

    BOOL is_pwd = FALSE, is_off = FALSE, enabled = TRUE;
    CONTROLTYPEID ct = 0;
    RECT r = {0, 0, 0, 0};
    BSTR bname = NULL;
    BSTR bhelp = NULL;
    VARIANT v_val;
    VariantInit(&v_val);
    if (cache) {
      IUIAutomationElement_get_CachedIsPassword(node, &is_pwd);
      IUIAutomationElement_get_CachedIsOffscreen(node, &is_off);
      IUIAutomationElement_get_CachedControlType(node, &ct);
      IUIAutomationElement_get_CachedBoundingRectangle(node, &r);
      IUIAutomationElement_get_CachedName(node, &bname);
      IUIAutomationElement_get_CachedHelpText(node, &bhelp);
      IUIAutomationElement_get_CachedIsEnabled(node, &enabled);
      if (!is_pwd) IUIAutomationElement_GetCachedPropertyValue(node, UIA_ValueValuePropertyId, &v_val);
    } else {
      IUIAutomationElement_get_CurrentIsPassword(node, &is_pwd);
      IUIAutomationElement_get_CurrentIsOffscreen(node, &is_off);
      IUIAutomationElement_get_CurrentControlType(node, &ct);
      IUIAutomationElement_get_CurrentBoundingRectangle(node, &r);
      IUIAutomationElement_get_CurrentName(node, &bname);
      IUIAutomationElement_get_CurrentHelpText(node, &bhelp);
      IUIAutomationElement_get_CurrentIsEnabled(node, &enabled);
      if (!is_pwd) IUIAutomationElement_GetCurrentPropertyValue(node, UIA_ValueValuePropertyId, &v_val);
    }

    const char *role = control_type_name(ct);
    long rw = r.right - r.left;
    long rh = r.bottom - r.top;
    int score = 0;
    const wchar_t *matched_text = bname;
    if (!is_pwd && !is_off && role && rw >= 4 && rh >= 4) {
      int giant_container = (rw > (scr_w * 3) / 4 && rh > scr_h / 3) &&
        strcmp(role, "textbox") != 0 && strcmp(role, "document") != 0;
      if ((!is_broad || !giant_container) && (!role_filter || !role_filter[0] || _stricmp(role, role_filter) == 0)) {
        int s_name = wstr_match_score(bname, folded_query);
        int s_help = wstr_match_score(bhelp, folded_query);
        int s_val = (v_val.vt == VT_BSTR && v_val.bstrVal && v_val.bstrVal[0])
          ? wstr_match_score(v_val.bstrVal, folded_query) : 0;
        score = s_name;
        if (s_help > score) { score = s_help; matched_text = bhelp; }
        if (s_val > score) { score = s_val; matched_text = v_val.bstrVal; }
        if (score > 0 && is_broad && score < 35) score = 0;
        if (score > 0 && matched_text && matched_text[0]) {
          size_t mlen = wcslen(matched_text);
          size_t qlen = wcslen(folded_query);
          if (mlen > qlen * 3 + 24 && score < 70) {
            score = score > 12 ? score - 12 : 1;
          }
        }
        if (score > 0 && has_near) {
          int ncx = norm_coord_1000((int)(r.left + rw / 2), ox, scr_w);
          int ncy = norm_coord_1000((int)(r.top + rh / 2), oy, scr_h);
          int dx = abs(ncx - near_x);
          int dy = abs(ncy - near_y);
          if (dx > max_dist || dy > max_dist) {
            score = 0;
          } else {
            int prox = (max_dist - (dx > dy ? dx : dy)) / 4;
            score += prox;
          }
        }
        if (score > 0 && enabled) score += 10;
        if (score > 0 && prefer_editable) {
          if (strcmp(role, "textbox") == 0 || strcmp(role, "combobox") == 0 || strcmp(role, "document") == 0) {
            score += 30;
          } else if (strcmp(role, "button") == 0 || strcmp(role, "link") == 0 ||
              strcmp(role, "tab") == 0 || strcmp(role, "menuitem") == 0) {
            score = score > 20 ? score - 20 : 1;
          }
        } else if (score > 0 && !is_broad) {
          if (strcmp(role, "button") == 0 || strcmp(role, "menuitem") == 0 || strcmp(role, "link") == 0) {
            score += 14;
          } else if (strcmp(role, "tab") == 0) {
            score += (role_filter && _stricmp(role_filter, "tab") == 0) ? 14 : 4;
          } else if (strcmp(role, "textbox") == 0) {
            score += 10;
          } else if (strcmp(role, "listitem") == 0 || strcmp(role, "treeitem") == 0) {
            score += 10;
          }
        }
      }
    }

    if (score > 0) {
      (*match_seen_io)++;
      long long area = (long long)rw * (long long)rh;
      int better = 0;
      if (occurrence > 1) {
        better = (*match_seen_io == occurrence);
      } else if (score > *best_score_io || (score == *best_score_io && area < *best_area_io)) {
        better = 1;
      }
      if (better) {
        if (*best_io) IUIAutomationElement_Release(*best_io);
        IUIAutomationElement_AddRef(node);
        *best_io = node;
        *best_score_io = score;
        *best_area_io = area;
        *best_rect_io = r;
        *best_role_io = role;
        wcsncpy(best_name_io, (matched_text && matched_text[0]) ? matched_text : L"", 255);
        best_name_io[255] = L'\0';
        if (occurrence > 1 && *match_seen_io == occurrence) {
          VariantClear(&v_val);
          if (bhelp) SysFreeString(bhelp);
          if (bname) SysFreeString(bname);
          IUIAutomationElement_Release(node);
          break;
        }
        if (occurrence == 1 && !has_near && !is_broad &&
            !(strcmp(role, "tab") == 0 && (!role_filter || !role_filter[0])) &&
            score >= 118 && area < (long long)scr_w * scr_h / 6) {
          VariantClear(&v_val);
          if (bhelp) SysFreeString(bhelp);
          if (bname) SysFreeString(bname);
          IUIAutomationElement_Release(node);
          break;
        }
      }
    }

    VariantClear(&v_val);
    if (bhelp) SysFreeString(bhelp);
    if (bname) SysFreeString(bname);
    IUIAutomationElement_Release(node);
  }
  IUIAutomationElementArray_Release(arr);
}

static void clamp_rect_center_px(HWND hwnd, RECT r, int ox, int oy, int scr_w, int scr_h, int *out_px, int *out_py) {
  RECT wr = {ox, oy, ox + scr_w, oy + scr_h};
  if (hwnd && GetWindowRect(hwnd, &wr)) {
    if (r.left < wr.left) r.left = wr.left;
    if (r.top < wr.top) r.top = wr.top;
    if (r.right > wr.right) r.right = wr.right;
    if (r.bottom > wr.bottom) r.bottom = wr.bottom;
  }
  int px = (int)(r.left + (r.right - r.left) / 2);
  int py = (int)(r.top + (r.bottom - r.top) / 2);
  if (px < ox) px = ox;
  if (px >= ox + scr_w) px = ox + scr_w - 1;
  if (py < oy) py = oy;
  if (py >= oy + scr_h) py = oy + scr_h - 1;
  *out_px = px;
  *out_py = py;
}

static int is_webview_or_chromium_process(HWND hwnd) {
  if (!hwnd || !IsWindow(hwnd)) return 0;
  wchar_t cls[128] = {0};
  if (GetClassNameW(hwnd, cls, 128) > 0 && wcsstr(cls, L"Chrome_WidgetWin") != NULL) {
    return 1;
  }
  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  if (!pid) return 0;
  wchar_t pname[260] = {0};
  get_process_name(pid, pname, 260);
  if (!pname[0]) return 0;
  wchar_t lp[260] = {0};
  fold_wstr_buf(pname, lp, 260);
  return (wcsstr(lp, L"chrome") != NULL ||
          wcsstr(lp, L"msedge") != NULL ||
          wcsstr(lp, L"webview") != NULL ||
          wcsstr(lp, L"electron") != NULL ||
          wcsstr(lp, L"whatsapp") != NULL ||
          wcsstr(lp, L"brave") != NULL ||
          wcsstr(lp, L"opera") != NULL ||
          wcsstr(lp, L"vivaldi") != NULL ||
          wcscmp(lp, L"code") == 0 ||
          wcsstr(lp, L"antigravity") != NULL ||
          wcsstr(lp, L"discord") != NULL ||
          wcsstr(lp, L"slack") != NULL ||
          wcsstr(lp, L"spotify") != NULL ||
          wcsstr(lp, L"teams") != NULL ||
          wcsstr(lp, L"notion") != NULL ||
          wcsstr(lp, L"obsidian") != NULL);
}

static void uia_eval_point_elem(
    IUIAutomationElement *node,
    const wchar_t *folded_query,
    int near_x,
    int near_y,
    int max_dist,
    int ox,
    int oy,
    int scr_w,
    int scr_h,
    IUIAutomationElement **best_io,
    int *best_score_io,
    int *best_raw_score_io,
    long long *best_area_io,
    RECT *best_rect_io,
    wchar_t *best_name_io,
    const char **best_role_io) {
  if (!node) return;
  BOOL is_pwd = FALSE, is_off = FALSE, enabled = TRUE;
  CONTROLTYPEID ct = 0;
  RECT r = {0, 0, 0, 0};
  BSTR bname = NULL;
  BSTR bhelp = NULL;
  VARIANT v_val;
  VariantInit(&v_val);
  IUIAutomationElement_get_CurrentIsPassword(node, &is_pwd);
  IUIAutomationElement_get_CurrentIsOffscreen(node, &is_off);
  IUIAutomationElement_get_CurrentControlType(node, &ct);
  IUIAutomationElement_get_CurrentBoundingRectangle(node, &r);
  IUIAutomationElement_get_CurrentName(node, &bname);
  IUIAutomationElement_get_CurrentHelpText(node, &bhelp);
  IUIAutomationElement_get_CurrentIsEnabled(node, &enabled);
  if (!is_pwd) IUIAutomationElement_GetCurrentPropertyValue(node, UIA_ValueValuePropertyId, &v_val);

  const char *role = control_type_name(ct);
  long rw = r.right - r.left;
  long rh = r.bottom - r.top;
  int score = 0;
  int raw_score = 0;
  const wchar_t *matched_text = bname;
  if (!is_pwd && !is_off && role && rw >= 4 && rh >= 4) {
    int giant_container = (rw > (scr_w * 3) / 4 && rh > scr_h / 3) &&
      strcmp(role, "textbox") != 0 && strcmp(role, "document") != 0;
    if (!giant_container) {
      int s_name = wstr_match_score(bname, folded_query);
      int s_help = wstr_match_score(bhelp, folded_query);
      int s_val = (v_val.vt == VT_BSTR && v_val.bstrVal && v_val.bstrVal[0])
        ? wstr_match_score(v_val.bstrVal, folded_query) : 0;
      raw_score = s_name;
      if (s_help > raw_score) { raw_score = s_help; matched_text = bhelp; }
      if (s_val > raw_score) { raw_score = s_val; matched_text = v_val.bstrVal; }
      score = raw_score;
      if (score > 0 && matched_text && matched_text[0]) {
        size_t mlen = wcslen(matched_text);
        size_t qlen = wcslen(folded_query);
        if (mlen > qlen * 3 + 24 && score < 70) {
          score = score > 12 ? score - 12 : 1;
        }
      }
      if (score > 0) {
        int ncx = norm_coord_1000((int)(r.left + rw / 2), ox, scr_w);
        int ncy = norm_coord_1000((int)(r.top + rh / 2), oy, scr_h);
        int dx = abs(ncx - near_x);
        int dy = abs(ncy - near_y);
        int dist = dx > dy ? dx : dy;
        if (dist > max_dist || (dist > max_dist / 2 && raw_score < 65)) {
          score = 0;
        } else {
          int prox = max_dist > 0 ? ((max_dist - dist) * 24) / max_dist : 0;
          score += prox;
        }
      }
      if (score > 0 && enabled) score += 8;
      if (score > 0) {
        if (strcmp(role, "button") == 0 || strcmp(role, "menuitem") == 0 || strcmp(role, "link") == 0) {
          score += 10;
        } else if (strcmp(role, "tab") == 0) {
          score += 4;
        } else if (strcmp(role, "textbox") == 0 || strcmp(role, "listitem") == 0 || strcmp(role, "treeitem") == 0) {
          score += 8;
        }
      }
    }
  }

  if (score > 0 && raw_score >= 45) {
    long long area = (long long)rw * (long long)rh;
    if (score > *best_score_io || (score == *best_score_io && area < *best_area_io)) {
      if (*best_io) IUIAutomationElement_Release(*best_io);
      IUIAutomationElement_AddRef(node);
      *best_io = node;
      *best_score_io = score;
      if (best_raw_score_io) *best_raw_score_io = raw_score;
      *best_area_io = area;
      *best_rect_io = r;
      *best_role_io = role;
      wcsncpy(best_name_io, (matched_text && matched_text[0]) ? matched_text : L"", 255);
      best_name_io[255] = L'\0';
    }
  }

  VariantClear(&v_val);
  if (bhelp) SysFreeString(bhelp);
  if (bname) SysFreeString(bname);
}

static void uia_locate_fast_near(
    const wchar_t *folded_query,
    DWORD exclude_pid,
    int near_x,
    int near_y,
    int max_dist,
    int ox,
    int oy,
    int scr_w,
    int scr_h,
    IUIAutomationElement **best_io,
    int *best_score_io,
    int *best_raw_score_io,
    long long *best_area_io,
    RECT *best_rect_io,
    wchar_t *best_name_io,
    const char **best_role_io,
    HWND *matched_hwnd_io) {
  if (!g_uia) return;
  int base_px = ox + (int)((long long)near_x * (scr_w > 1 ? (scr_w - 1) : 1) / 1000LL);
  int base_py = oy + (int)((long long)near_y * (scr_h > 1 ? (scr_h - 1) : 1) / 1000LL);
  static const int offsets[17][2] = {
    {0, 0},
    {-12, 0}, {12, 0}, {0, -12}, {0, 12},
    {-12, -12}, {12, -12}, {-12, 12}, {12, 12},
    {-26, 0}, {26, 0}, {0, -26}, {0, 26},
    {-24, -24}, {24, -24}, {-24, 24}, {24, 24}
  };

  IUIAutomationTreeWalker *walker = NULL;
  IUIAutomation_get_ControlViewWalker(g_uia, &walker);

  for (int i = 0; i < 17; ++i) {
    POINT pt;
    pt.x = base_px + offsets[i][0];
    pt.y = base_py + offsets[i][1];
    if (pt.x < ox) pt.x = ox;
    if (pt.x >= ox + scr_w) pt.x = ox + scr_w - 1;
    if (pt.y < oy) pt.y = oy;
    if (pt.y >= oy + scr_h) pt.y = oy + scr_h - 1;

    IUIAutomationElement *cur = NULL;
    if (FAILED(IUIAutomation_ElementFromPoint(g_uia, pt, &cur)) || !cur) continue;

    int prev_score = *best_score_io;
    for (int depth = 0; depth <= 2 && cur; ++depth) {
      int pid_i = 0;
      if (exclude_pid && SUCCEEDED(IUIAutomationElement_get_CurrentProcessId(cur, &pid_i)) && (DWORD)pid_i == exclude_pid) {
        IUIAutomationElement_Release(cur);
        cur = NULL;
        break;
      }
      uia_eval_point_elem(cur, folded_query, near_x, near_y, max_dist, ox, oy, scr_w, scr_h,
        best_io, best_score_io, best_raw_score_io, best_area_io, best_rect_io, best_name_io, best_role_io);
      if (depth == 2 || !walker) {
        IUIAutomationElement_Release(cur);
        cur = NULL;
        break;
      }
      IUIAutomationElement *parent = NULL;
      HRESULT hrp = IUIAutomationTreeWalker_GetParentElement(walker, cur, &parent);
      IUIAutomationElement_Release(cur);
      cur = (SUCCEEDED(hrp) && parent) ? parent : NULL;
    }

    if (*best_score_io > prev_score) {
      HWND wpt = WindowFromPoint(pt);
      if (wpt) {
        HWND root_w = GetAncestor(wpt, GA_ROOT);
        if (root_w && IsWindow(root_w)) *matched_hwnd_io = root_w;
      }
    }
    if (*best_io && best_raw_score_io && *best_raw_score_io >= 90) break;
  }

  if (walker) IUIAutomationTreeWalker_Release(walker);
}

static int uia_phys_aborted(LONG abort_gen) {
  return InterlockedCompareExchange(&g_input_abort_gen, 0, 0) != abort_gen;
}

static void uia_guard_begin(void) {
  InterlockedExchange(&g_guard_triggered, 0);
  InterlockedExchange(&g_guard_anchor_set, 0);
  InterlockedExchange(&g_guard_armed, 1);
}

static void uia_guard_end(void) {
  InterlockedExchange(&g_guard_armed, 0);
  InterlockedExchange(&g_guard_triggered, 0);
}

static void handle_uia_find_act(long long id, const char *req, LONG abort_gen) {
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
  long long hwnd_val = 0, occurrence = 1, ex_pid = 0, allow_phys = 1, prefer_uia = 0, submit = 0, clear_first = 0, pace_ms = 0, double_click = 0;
  long long near_x = -1, near_y = -1, max_dist = 180;
  json_get_i64(req, "hwnd", &hwnd_val);
  json_get_i64(req, "occurrence", &occurrence);
  json_get_i64(req, "excludePid", &ex_pid);
  json_get_bool_or_i64(req, "allowPhysical", &allow_phys);
  json_get_bool_or_i64(req, "preferUia", &prefer_uia);
  json_get_bool_or_i64(req, "submit", &submit);
  json_get_bool_or_i64(req, "clearFirst", &clear_first);
  json_get_i64(req, "paceMs", &pace_ms);
  json_get_bool_or_i64(req, "doubleClick", &double_click);
  int prefer_editable = (strcmp(action, "set_value") == 0);
  int has_near_x = json_get_i64(req, "nearX", &near_x);
  int has_near_y = json_get_i64(req, "nearY", &near_y);
  json_get_i64(req, "maxDist", &max_dist);
  int has_near = (has_near_x && has_near_y && near_x >= 0 && near_y >= 0);
  if (occurrence < 1) occurrence = 1;
  if (max_dist < 40) max_dist = 40;
  if (max_dist > 500) max_dist = 500;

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
  if (!g_interactive_cond || FAILED(IUIAutomation_ElementFromHandle(g_uia, hwnd, &root)) || !root) {
    if (root) IUIAutomationElement_Release(root);
    free(action); free(role_filter); free(text); free(dir);
    emit_error(id, "UIA agaci hazirlanamadi.");
    return;
  }

  int ox = 0, oy = 0, scr_w = 1920, scr_h = 1080;
  resolve_monitor_bounds(hwnd, req, &ox, &oy, &scr_w, &scr_h);

  IUIAutomationElement *best = NULL;
  int best_score = 0;
  long long best_area = (long long)scr_w * (long long)scr_h * 4LL;
  RECT best_rect = {0, 0, 0, 0};
  wchar_t best_name[256] = {0};
  const char *best_role = "";
  int match_seen = 0;
  HWND matched_hwnd = hwnd;

  HWND popup_hwnd = (hwnd_val == 0) ? find_owned_popup_hwnd(hwnd) : NULL;
  if (popup_hwnd) {
    IUIAutomationElement *pop_root = NULL;
    if (SUCCEEDED(IUIAutomation_ElementFromHandle(g_uia, popup_hwnd, &pop_root)) && pop_root) {
      uia_scan_pass(pop_root, g_interactive_cond, g_uia_find_cache, folded_query, role_filter,
        (int)occurrence, has_near, (int)near_x, (int)near_y, (int)max_dist, ox, oy, scr_w, scr_h, 250u, 0, prefer_editable,
        &best, &best_score, &best_area, &best_rect, best_name, &best_role, &match_seen);
      if ((!best || (occurrence == 1 && best_score < 80)) && g_broad_find_cond) {
        uia_scan_pass(pop_root, g_broad_find_cond, g_uia_find_cache, folded_query, role_filter,
          (int)occurrence, has_near, (int)near_x, (int)near_y, (int)max_dist, ox, oy, scr_w, scr_h, 200u, 1, prefer_editable,
          &best, &best_score, &best_area, &best_rect, best_name, &best_role, &match_seen);
      }
      IUIAutomationElement_Release(pop_root);
      if (best) matched_hwnd = popup_hwnd;
    }
  }

  if (!best) {
    uia_scan_pass(root, g_interactive_cond, g_uia_find_cache, folded_query, role_filter,
      (int)occurrence, has_near, (int)near_x, (int)near_y, (int)max_dist, ox, oy, scr_w, scr_h, 550u, 0, prefer_editable,
      &best, &best_score, &best_area, &best_rect, best_name, &best_role, &match_seen);

    if ((!best || (occurrence == 1 && best_score < 80)) && g_broad_find_cond) {
      uia_scan_pass(root, g_broad_find_cond, g_uia_find_cache, folded_query, role_filter,
        (int)occurrence, has_near, (int)near_x, (int)near_y, (int)max_dist, ox, oy, scr_w, scr_h, 350u, 1, prefer_editable,
        &best, &best_score, &best_area, &best_rect, best_name, &best_role, &match_seen);
    }
  }

  IUIAutomationElement_Release(root);

  if (!best) {
    free(action); free(role_filter); free(text); free(dir);
    emit_error(id, "Eslestirilen UIA ogesi bulunamadi.");
    return;
  }

  if (matched_hwnd != hwnd) {
    resolve_monitor_bounds(matched_hwnd, req, &ox, &oy, &scr_w, &scr_h);
  }
  int px = 0, py = 0;
  clamp_rect_center_px(matched_hwnd, best_rect, ox, oy, scr_w, scr_h, &px, &py);
  int cx = norm_coord_1000(px, ox, scr_w);
  int cy = norm_coord_1000(py, oy, scr_h);

  int is_click_action = (strcmp(action, "invoke") == 0 || strcmp(action, "toggle") == 0 ||
    strcmp(action, "select") == 0 || strcmp(action, "focus") == 0);
  int is_set_value = (strcmp(action, "set_value") == 0 && text != NULL);
  int is_web_proc = is_webview_or_chromium_process(matched_hwnd);
  int try_uia_first = (hwnd_val == -1 || !allow_phys ||
    (prefer_uia && !is_web_proc &&
      ((is_click_action && !double_click) || (is_set_value && !submit && pace_ms <= 0))));

  if (try_uia_first) {
    const char *used = action;
    HRESULT hr = uia_exec_action_on_elem(best, action, text, dir, &used);
    if (SUCCEEDED(hr)) {
      IUIAutomationElement_Release(best);
      free(action); free(role_filter); free(text); free(dir);
      StrBuf sb;
      sb_init(&sb, 512);
      sb_printf(&sb, "{\"matched\":true,\"role\":\"%s\",\"name\":", best_role);
      sb_json_wstr(&sb, best_name, 160);
      sb_printf(&sb, ",\"patternUsed\":\"%s\",\"cx\":%d,\"cy\":%d,\"px\":%d,\"py\":%d,\"cursorFree\":true}", used, cx, cy, px, py);
      emit_ok(id, sb.data);
      sb_free(&sb);
      return;
    }
    if (!allow_phys || hwnd_val == -1 || (!is_click_action && !is_set_value)) {
      IUIAutomationElement_Release(best);
      free(action); free(role_filter); free(text); free(dir);
      StrBuf err;
      sb_init(&err, 256);
      sb_printf(&err, "Oge bulundu (cx:%d, cy:%d) ancak UIA imlecsiz deseni desteklemiyor; Drive modunda click_at(%d,%d) deneyebilirsin.", cx, cy, cx, cy);
      emit_error(id, err.data);
      sb_free(&err);
      return;
    }
  }

  if (allow_phys && hwnd_val != -1 && is_click_action) {
    IUIAutomationElement_Release(best);
    free(action); free(role_filter); free(text); free(dir);
    if (uia_phys_aborted(abort_gen)) {
      emit_ok(id, "{\"matched\":true,\"done\":false,\"aborted\":true}");
      return;
    }
    uia_guard_begin();
    if (force_foreground_window(matched_hwnd)) Sleep(35);
    int aborted = uia_phys_aborted(abort_gen) || InterlockedCompareExchange(&g_guard_triggered, 0, 0);
    int restored = 0;
    if (!aborted) {
      restored = blink_click_point(px, py, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, double_click ? 1 : 0, 1);
    }
    uia_guard_end();
    if (aborted) {
      emit_ok(id, "{\"matched\":true,\"done\":false,\"aborted\":true}");
      return;
    }
    StrBuf sb;
    sb_init(&sb, 512);
    sb_printf(&sb, "{\"matched\":true,\"role\":\"%s\",\"name\":", best_role);
    sb_json_wstr(&sb, best_name, 160);
    sb_printf(&sb, ",\"patternUsed\":\"%s\",\"cx\":%d,\"cy\":%d,\"px\":%d,\"py\":%d,\"doubleClick\":%s,\"cursorFree\":false,\"cursorRestored\":%s}",
      double_click ? "uia_blink_double_click" : "uia_blink_click", cx, cy, px, py, double_click ? "true" : "false", restored ? "true" : "false");
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }

  if (allow_phys && hwnd_val != -1 && is_set_value) {
    IUIAutomationElement_Release(best);
    if (uia_phys_aborted(abort_gen)) {
      free(action); free(role_filter); free(text); free(dir);
      emit_ok(id, "{\"matched\":true,\"done\":false,\"aborted\":true}");
      return;
    }
    uia_guard_begin();
    if (force_foreground_window(matched_hwnd)) Sleep(20);
    int aborted = uia_phys_aborted(abort_gen) || InterlockedCompareExchange(&g_guard_triggered, 0, 0);
    int restored = 0;
    size_t typed = 0;
    if (!aborted) {
      restored = blink_click_point(px, py, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, 0, 1);
      Sleep(45);
      aborted = uia_phys_aborted(abort_gen) || InterlockedCompareExchange(&g_guard_triggered, 0, 0);
    }
    if (!aborted) {
      if (clear_first) clear_focused_input();
      typed = send_unicode_text_ex(text, (int)pace_ms, abort_gen, &aborted);
      if (submit && !aborted && !uia_phys_aborted(abort_gen) && !InterlockedCompareExchange(&g_guard_triggered, 0, 0)) {
        Sleep(35);
        send_vk(VK_RETURN, 0);
        Sleep(10);
        send_vk(VK_RETURN, 1);
      }
    }
    uia_guard_end();
    free(action); free(role_filter); free(text); free(dir);
    if (aborted && typed == 0) {
      emit_ok(id, "{\"matched\":true,\"done\":false,\"aborted\":true}");
      return;
    }
    StrBuf sb;
    sb_init(&sb, 512);
    sb_printf(&sb, "{\"matched\":true,\"role\":\"%s\",\"name\":", best_role);
    sb_json_wstr(&sb, best_name, 160);
    sb_printf(&sb, ",\"patternUsed\":\"uia_click_type\",\"characters\":%zu,\"submitted\":%s,\"aborted\":%s,\"cx\":%d,\"cy\":%d,\"px\":%d,\"py\":%d,\"cursorFree\":false,\"cursorRestored\":%s}",
      typed, (submit && !aborted) ? "true" : "false", aborted ? "true" : "false", cx, cy, px, py, restored ? "true" : "false");
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }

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
  sb_printf(&sb, ",\"patternUsed\":\"%s\",\"cx\":%d,\"cy\":%d,\"px\":%d,\"py\":%d,\"cursorFree\":true}", used, cx, cy, px, py);
  emit_ok(id, sb.data);
  sb_free(&sb);
}

static void handle_uia_locate(long long id, const char *req) {
  if (!g_uia || !g_interactive_cond) {
    emit_ok(id, "{\"found\":false}");
    return;
  }
  char *query_utf8 = json_get_str(req, "query");
  if (!query_utf8 || !query_utf8[0]) {
    free(query_utf8);
    emit_ok(id, "{\"found\":false}");
    return;
  }
  long long hwnd_val = 0, ex_pid = 0, near_x = -1, near_y = -1, max_dist = 80;
  json_get_i64(req, "hwnd", &hwnd_val);
  json_get_i64(req, "excludePid", &ex_pid);
  int has_near_x = json_get_i64(req, "nearX", &near_x);
  int has_near_y = json_get_i64(req, "nearY", &near_y);
  json_get_i64(req, "maxDist", &max_dist);
  int has_near = (has_near_x && has_near_y && near_x >= 0 && near_y >= 0);
  if (max_dist < 10) max_dist = 10;
  if (max_dist > 250) max_dist = 250;

  wchar_t folded_query[256] = {0};
  wchar_t *wq = utf8_to_wide(query_utf8);
  if (wq) {
    fold_wstr_buf(wq, folded_query, 256);
    free(wq);
  }
  free(query_utf8);

  HWND hwnd = resolve_target_hwnd(hwnd_val, (DWORD)ex_pid);
  if (!hwnd || !IsWindow(hwnd)) {
    emit_ok(id, "{\"found\":false}");
    return;
  }

  int ox = 0, oy = 0, scr_w = 1920, scr_h = 1080;
  resolve_monitor_bounds(hwnd, req, &ox, &oy, &scr_w, &scr_h);

  IUIAutomationElement *best = NULL;
  int best_score = 0;
  int best_raw_score = 0;
  long long best_area = (long long)scr_w * (long long)scr_h * 4LL;
  RECT best_rect = {0, 0, 0, 0};
  wchar_t best_name[256] = {0};
  const char *best_role = "";
  int match_seen = 0;
  HWND matched_hwnd = hwnd;

  if (has_near) {
    uia_locate_fast_near(folded_query, (DWORD)ex_pid, (int)near_x, (int)near_y, (int)max_dist,
      ox, oy, scr_w, scr_h, &best, &best_score, &best_raw_score, &best_area, &best_rect, best_name, &best_role, &matched_hwnd);
    if (best && (best_score < 80 || best_raw_score < 45)) {
      IUIAutomationElement_Release(best);
      best = NULL;
      best_score = 0;
      best_raw_score = 0;
      best_area = (long long)scr_w * (long long)scr_h * 4LL;
      best_name[0] = L'\0';
      best_role = "";
      matched_hwnd = hwnd;
    }
  }

  if (!best) {
    IUIAutomationElement *root = NULL;
    if (FAILED(IUIAutomation_ElementFromHandle(g_uia, hwnd, &root)) || !root) {
      if (root) IUIAutomationElement_Release(root);
      emit_ok(id, "{\"found\":false}");
      return;
    }

    HWND popup_hwnd = (hwnd_val == 0) ? find_owned_popup_hwnd(hwnd) : NULL;
    if (popup_hwnd) {
      IUIAutomationElement *pop_root = NULL;
      if (SUCCEEDED(IUIAutomation_ElementFromHandle(g_uia, popup_hwnd, &pop_root)) && pop_root) {
        uia_scan_pass(pop_root, g_interactive_cond, g_uia_find_cache, folded_query, NULL,
          1, has_near, (int)near_x, (int)near_y, (int)max_dist, ox, oy, scr_w, scr_h, 120u, 0, 0,
          &best, &best_score, &best_area, &best_rect, best_name, &best_role, &match_seen);
        if ((!best || best_score < 60) && g_broad_find_cond) {
          uia_scan_pass(pop_root, g_broad_find_cond, g_uia_find_cache, folded_query, NULL,
            1, has_near, (int)near_x, (int)near_y, (int)max_dist, ox, oy, scr_w, scr_h, 100u, 1, 0,
            &best, &best_score, &best_area, &best_rect, best_name, &best_role, &match_seen);
        }
        IUIAutomationElement_Release(pop_root);
        if (best) matched_hwnd = popup_hwnd;
      }
    }

    if (!best) {
      uia_scan_pass(root, g_interactive_cond, g_uia_find_cache, folded_query, NULL,
        1, has_near, (int)near_x, (int)near_y, (int)max_dist, ox, oy, scr_w, scr_h, 140u, 0, 0,
        &best, &best_score, &best_area, &best_rect, best_name, &best_role, &match_seen);

      if ((!best || best_score < 60) && g_broad_find_cond) {
        uia_scan_pass(root, g_broad_find_cond, g_uia_find_cache, folded_query, NULL,
          1, has_near, (int)near_x, (int)near_y, (int)max_dist, ox, oy, scr_w, scr_h, 120u, 1, 0,
          &best, &best_score, &best_area, &best_rect, best_name, &best_role, &match_seen);
      }
    }

    IUIAutomationElement_Release(root);
  }

  if (!best || best_score < 80) {
    if (best) IUIAutomationElement_Release(best);
    emit_ok(id, "{\"found\":false}");
    return;
  }
  IUIAutomationElement_Release(best);

  if (matched_hwnd != hwnd) {
    resolve_monitor_bounds(matched_hwnd, req, &ox, &oy, &scr_w, &scr_h);
  }

  if (has_near && best_role &&
      (strcmp(best_role, "text") == 0 || strcmp(best_role, "image") == 0 ||
       strcmp(best_role, "pane") == 0 || strcmp(best_role, "group") == 0)) {
    int top_ny = norm_coord_1000((int)best_rect.top, oy, scr_h);
    if (near_y < top_ny - 10) {
      emit_ok(id, "{\"found\":false}");
      return;
    }
  }

  int px = 0, py = 0;
  clamp_rect_center_px(matched_hwnd, best_rect, ox, oy, scr_w, scr_h, &px, &py);
  int cx = norm_coord_1000(px, ox, scr_w);
  int cy = norm_coord_1000(py, oy, scr_h);

  StrBuf sb;
  sb_init(&sb, 512);
  sb_printf(&sb, "{\"found\":true,\"role\":\"%s\",\"name\":", best_role);
  sb_json_wstr(&sb, best_name, 160);
  sb_printf(&sb, ",\"cx\":%d,\"cy\":%d,\"px\":%d,\"py\":%d,\"score\":%d,\"matchScore\":%d}", cx, cy, px, py, best_score, best_raw_score > 0 ? best_raw_score : best_score);
  emit_ok(id, sb.data);
  sb_free(&sb);
}

/* --- Native Core Audio & System Control (<1ms, cursor-free) --- */
static int open_audio_endpoint(IAudioEndpointVolume **out_vol) {
  *out_vol = NULL;
  IMMDeviceEnumerator *enm = NULL;
  IMMDevice *dev = NULL;
  HRESULT hr = CoCreateInstance(&PUSULA_CLSID_MMDeviceEnumerator, NULL, CLSCTX_ALL,
    &PUSULA_IID_IMMDeviceEnumerator, (void **)&enm);
  if (FAILED(hr) || !enm) return 0;
  hr = IMMDeviceEnumerator_GetDefaultAudioEndpoint(enm, eRender, eConsole, &dev);
  IMMDeviceEnumerator_Release(enm);
  if (FAILED(hr) || !dev) return 0;
  hr = IMMDevice_Activate(dev, &PUSULA_IID_IAudioEndpointVolume, CLSCTX_ALL, NULL, (void **)out_vol);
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

  if (strcmp(action, "media_play_pause") == 0 || strcmp(action, "media_play") == 0 ||
      strcmp(action, "media_pause") == 0 || strcmp(action, "media_next") == 0 ||
      strcmp(action, "media_prev") == 0 || strcmp(action, "media_stop") == 0) {
    WORD vk = VK_MEDIA_PLAY_PAUSE;
    if (strcmp(action, "media_next") == 0) vk = VK_MEDIA_NEXT_TRACK;
    else if (strcmp(action, "media_prev") == 0) vk = VK_MEDIA_PREV_TRACK;
    else if (strcmp(action, "media_stop") == 0) vk = VK_MEDIA_STOP;
    send_vk(vk, 0);
    Sleep(10);
    send_vk(vk, 1);
    const char *toggle_note = (strcmp(action, "media_play") == 0 || strcmp(action, "media_pause") == 0)
      ? ",\"toggle\":true,\"verified\":false" : "";
    StrBuf sb;
    sb_init(&sb, 160);
    sb_printf(&sb, "{\"mediaAction\":\"%s\",\"done\":true%s}", action, toggle_note);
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

  if (strcmp(action, "screenshot") == 0 || strcmp(action, "screenshot_fullscreen") == 0 ||
      strcmp(action, "screen_record_toggle") == 0) {
    if (strcmp(action, "screenshot") == 0) {
      send_vk(VK_LWIN, 0);
      send_vk(VK_SHIFT, 0);
      send_vk('S', 0);
      Sleep(12);
      send_vk('S', 1);
      send_vk(VK_SHIFT, 1);
      send_vk(VK_LWIN, 1);
    } else if (strcmp(action, "screenshot_fullscreen") == 0) {
      send_vk(VK_LWIN, 0);
      send_vk(VK_SNAPSHOT, 0);
      Sleep(12);
      send_vk(VK_SNAPSHOT, 1);
      send_vk(VK_LWIN, 1);
    } else {
      send_vk(VK_LWIN, 0);
      send_vk(VK_MENU, 0);
      send_vk('R', 0);
      Sleep(12);
      send_vk('R', 1);
      send_vk(VK_MENU, 1);
      send_vk(VK_LWIN, 1);
    }
    StrBuf sb;
    sb_init(&sb, 128);
    sb_printf(&sb, "{\"captureAction\":\"%s\",\"done\":true}", action);
    free(action);
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }

  if (strcmp(action, "sleep") == 0 || strcmp(action, "hibernate") == 0) {
    int hibernate = strcmp(action, "hibernate") == 0;
    BOOL ok = SetSuspendState(hibernate ? TRUE : FALSE, FALSE, FALSE);
    free(action);
    if (ok) {
      StrBuf sb;
      sb_init(&sb, 96);
      sb_printf(&sb, "{\"powerAction\":\"%s\",\"done\":true}", hibernate ? "hibernate" : "sleep");
      emit_ok(id, sb.data);
      sb_free(&sb);
    } else {
      emit_error(id, hibernate ? "Hazirda bekletme baslatilamadi." : "Uyku moduna alinamadi.");
    }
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
  if (!IsWindowVisible(hwnd) || IsIconic(hwnd) || is_window_cloaked(hwnd)) return TRUE;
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

static int close_tab_elem_uia(IUIAutomationElement *tab_elem, int *attempted_out) {
  if (attempted_out) *attempted_out = 0;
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

  if (attempted_out) *attempted_out = 1;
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
    BOOL enabled = TRUE, offscreen = FALSE;
    IUIAutomationElement_get_CurrentIsEnabled(b, &enabled);
    IUIAutomationElement_get_CurrentIsOffscreen(b, &offscreen);
    if (!enabled || offscreen) {
      IUIAutomationElement_Release(b);
      continue;
    }
    BSTR bn = NULL;
    IUIAutomationElement_get_CurrentName(b, &bn);
    if (bn && bn[0]) {
      for (int k = 0; k < needle_count; ++k) {
        if (wstr_match_score(bn, needles[k]) >= 65) {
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
  IUIAutomationElementArray *tbs = NULL;
  if (tb_cond && SUCCEEDED(IUIAutomationElement_FindAll(root, TreeScope_Subtree, tb_cond, &tbs)) && tbs) {
    int tn = 0;
    IUIAutomationElementArray_get_Length(tbs, &tn);
    if (tn > 6) tn = 6;
    for (int t = 0; t < tn && !ok; ++t) {
      IUIAutomationElement *toolbar = NULL;
      if (SUCCEEDED(IUIAutomationElementArray_GetElement(tbs, t, &toolbar)) && toolbar) {
        ok = invoke_matching_button_in_scope(toolbar, btn_cond, needles, needle_count, 80);
        IUIAutomationElement_Release(toolbar);
      }
    }
    IUIAutomationElementArray_Release(tbs);
  }
  if (tb_cond) IUIAutomationCondition_Release(tb_cond);
  IUIAutomationCondition_Release(btn_cond);
  return ok;
}

static void send_shortcut_2(WORD mod_vk, WORD key_vk) {
  if (mod_vk) send_vk(mod_vk, 0);
  send_vk(key_vk, 0);
  Sleep(6);
  send_vk(key_vk, 1);
  if (mod_vk) send_vk(mod_vk, 1);
}

static void send_shortcut_3(WORD mod1_vk, WORD mod2_vk, WORD key_vk) {
  send_vk(mod1_vk, 0);
  send_vk(mod2_vk, 0);
  send_vk(key_vk, 0);
  Sleep(6);
  send_vk(key_vk, 1);
  send_vk(mod2_vk, 1);
  send_vk(mod1_vk, 1);
}

static void handle_browser_tabs(long long id, const char *req, LONG abort_gen) {
  if (!g_uia) {
    emit_error(id, "UI Automation baslatilamadi.");
    return;
  }
  char *action = json_get_str(req, "action");
  if (!action) {
    emit_error(id, "Tarayici sekme eylemi eksik.");
    return;
  }
  long long hwnd_val = 0, tab_index = 0, allow_phys = 1;
  int has_index = json_get_i64(req, "index", &tab_index);
  json_get_i64(req, "hwnd", &hwnd_val);
  json_get_bool_or_i64(req, "allowPhysical", &allow_phys);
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

  if (strcmp(action, "reopen_closed") == 0) {
    if (!allow_phys) {
      free(action);
      emit_error(id, "Kapatilan sekmeyi geri acmak icin Arka Plan modundan cikin.");
      return;
    }
    if (uia_phys_aborted(abort_gen)) {
      free(action);
      emit_ok(id, "{\"action\":\"reopen_closed\",\"done\":false,\"aborted\":true}");
      return;
    }
    uia_guard_begin();
    if (force_foreground_window(hwnd)) Sleep(20);
    int aborted = uia_phys_aborted(abort_gen) || InterlockedCompareExchange(&g_guard_triggered, 0, 0);
    if (!aborted) send_shortcut_3(VK_CONTROL, VK_SHIFT, 'T');
    uia_guard_end();
    if (aborted) {
      free(action);
      emit_ok(id, "{\"action\":\"reopen_closed\",\"done\":false,\"aborted\":true}");
      return;
    }
    StrBuf sb;
    sb_init(&sb, 160);
    sb_printf(&sb, "{\"action\":\"reopen_closed\",\"hwnd\":%lld,\"method\":\"ctrl_shift_t\",\"done\":true,\"cursorFree\":true}",
      (long long)(intptr_t)hwnd);
    free(action);
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }

  /* Fast & single-shot active tab close: avoids UIA invoke + Ctrl+W double-close race */
  if (strcmp(action, "close") == 0 && !has_index && !folded_query[0] && allow_phys) {
    if (uia_phys_aborted(abort_gen)) {
      free(action);
      emit_ok(id, "{\"action\":\"close\",\"done\":false,\"aborted\":true}");
      return;
    }
    uia_guard_begin();
    if (force_foreground_window(hwnd)) Sleep(20);
    int aborted = uia_phys_aborted(abort_gen) || InterlockedCompareExchange(&g_guard_triggered, 0, 0);
    if (!aborted) {
      send_shortcut_2(VK_CONTROL, 'W');
      Sleep(25);
    }
    uia_guard_end();
    if (aborted) {
      free(action);
      emit_ok(id, "{\"action\":\"close\",\"done\":false,\"aborted\":true}");
      return;
    }
    HWND pop = find_owned_popup_hwnd(hwnd);
    StrBuf sb;
    sb_init(&sb, 224);
    sb_printf(&sb, "{\"action\":\"close\",\"hwnd\":%lld,\"method\":\"ctrl_w\",\"modalPopup\":%s,\"done\":true,\"cursorFree\":true}",
      (long long)(intptr_t)hwnd, pop ? "true" : "false");
    free(action);
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }

  if ((strcmp(action, "reload") == 0 || strcmp(action, "back") == 0 || strcmp(action, "forward") == 0) &&
      find_owned_popup_hwnd(hwnd) != NULL) {
    StrBuf sb;
    sb_init(&sb, 256);
    sb_printf(&sb, "{\"action\":\"%s\",\"hwnd\":%lld,\"done\":false,\"modalPopup\":true,\"hint\":\"Tarayicida acik bir onay/iletisim penceresi var; once o penceredeki dugmeye uia_find_and_act ile tikla.\"}",
      action, (long long)(intptr_t)hwnd);
    free(action);
    emit_ok(id, sb.data);
    sb_free(&sb);
    return;
  }

  if (allow_phys &&
      (strcmp(action, "back") == 0 || strcmp(action, "forward") == 0 ||
       strcmp(action, "reload") == 0 || strcmp(action, "new_tab") == 0)) {
    if (uia_phys_aborted(abort_gen)) {
      StrBuf sb;
      sb_init(&sb, 128);
      sb_printf(&sb, "{\"action\":\"%s\",\"done\":false,\"aborted\":true}", action);
      free(action);
      emit_ok(id, sb.data);
      sb_free(&sb);
      return;
    }
    uia_guard_begin();
    if (force_foreground_window(hwnd)) Sleep(25);
    int aborted = uia_phys_aborted(abort_gen) || InterlockedCompareExchange(&g_guard_triggered, 0, 0);
    if (!aborted) {
      if (strcmp(action, "back") == 0) send_shortcut_2(VK_MENU, VK_LEFT);
      else if (strcmp(action, "forward") == 0) send_shortcut_2(VK_MENU, VK_RIGHT);
      else if (strcmp(action, "reload") == 0) send_shortcut_2(0, VK_F5);
      else send_shortcut_2(VK_CONTROL, 'T');
      Sleep(25);
    }
    uia_guard_end();
    if (aborted) {
      StrBuf sb;
      sb_init(&sb, 128);
      sb_printf(&sb, "{\"action\":\"%s\",\"done\":false,\"aborted\":true}", action);
      free(action);
      emit_ok(id, sb.data);
      sb_free(&sb);
      return;
    }
    HWND pop = (strcmp(action, "reload") == 0 || strcmp(action, "back") == 0) ? find_owned_popup_hwnd(hwnd) : NULL;
    StrBuf sb;
    sb_init(&sb, 192);
    sb_printf(&sb, "{\"action\":\"%s\",\"hwnd\":%lld,\"method\":\"shortcut\",\"modalPopup\":%s,\"done\":true,\"cursorFree\":true}",
      action, (long long)(intptr_t)hwnd, pop ? "true" : "false");
    free(action);
    emit_ok(id, sb.data);
    sb_free(&sb);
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
    const char *method = "uia";
    if (strcmp(action, "back") == 0) ok = invoke_browser_toolbar_button(root, back_n, 2);
    else if (strcmp(action, "forward") == 0) ok = invoke_browser_toolbar_button(root, fwd_n, 2);
    else if (strcmp(action, "reload") == 0) ok = invoke_browser_toolbar_button(root, rel_n, 3);
    else ok = invoke_browser_toolbar_button(root, new_n, 2);
    IUIAutomationElement_Release(root);
    if (!ok && allow_phys) {
      if (uia_phys_aborted(abort_gen)) {
        StrBuf sb;
        sb_init(&sb, 128);
        sb_printf(&sb, "{\"action\":\"%s\",\"done\":false,\"aborted\":true}", action);
        free(action);
        emit_ok(id, sb.data);
        sb_free(&sb);
        return;
      }
      uia_guard_begin();
      if (force_foreground_window(hwnd)) Sleep(20);
      int aborted = uia_phys_aborted(abort_gen) || InterlockedCompareExchange(&g_guard_triggered, 0, 0);
      if (!aborted) {
        if (strcmp(action, "back") == 0) send_shortcut_2(VK_MENU, VK_LEFT);
        else if (strcmp(action, "forward") == 0) send_shortcut_2(VK_MENU, VK_RIGHT);
        else if (strcmp(action, "reload") == 0) send_shortcut_2(0, VK_F5);
        else send_shortcut_2(VK_CONTROL, 'T');
        ok = 1;
        method = "shortcut_fallback";
      }
      uia_guard_end();
      if (aborted) {
        StrBuf sb;
        sb_init(&sb, 128);
        sb_printf(&sb, "{\"action\":\"%s\",\"done\":false,\"aborted\":true}", action);
        free(action);
        emit_ok(id, sb.data);
        sb_free(&sb);
        return;
      }
    }
    if (!ok) {
      free(action);
      emit_error(id, "Tarayici arac cubugu dugmesi bulunamadi veya tiklanamadi.");
      return;
    }
    HWND pop = (strcmp(action, "reload") == 0 || strcmp(action, "back") == 0) ? find_owned_popup_hwnd(hwnd) : NULL;
    StrBuf sb;
    sb_init(&sb, 192);
    sb_printf(&sb, "{\"action\":\"%s\",\"hwnd\":%lld,\"method\":\"%s\",\"modalPopup\":%s,\"done\":true,\"cursorFree\":true}",
      action, (long long)(intptr_t)hwnd, method, pop ? "true" : "false");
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
    if (strcmp(action, "close") == 0 && !has_index && !folded_query[0] && allow_phys) {
      if (uia_phys_aborted(abort_gen)) {
        free(action);
        emit_ok(id, "{\"action\":\"close\",\"done\":false,\"aborted\":true}");
        return;
      }
      uia_guard_begin();
      force_foreground_window(hwnd);
      Sleep(25);
      int aborted = uia_phys_aborted(abort_gen) || InterlockedCompareExchange(&g_guard_triggered, 0, 0);
      if (!aborted) send_shortcut_2(VK_CONTROL, 'W');
      uia_guard_end();
      free(action);
      emit_ok(id, aborted ? "{\"action\":\"close\",\"done\":false,\"aborted\":true}" : "{\"action\":\"close\",\"method\":\"ctrl_w\",\"cursorFree\":true}");
      return;
    }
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
      if (target_i < 0 && strcmp(action, "close") == 0 && allow_phys) {
        if (uia_phys_aborted(abort_gen)) {
          for (int i = 0; i < tcount; ++i) IUIAutomationElement_Release(tabs[i].elem);
          free(action);
          emit_ok(id, "{\"action\":\"close\",\"done\":false,\"aborted\":true}");
          return;
        }
        uia_guard_begin();
        force_foreground_window(hwnd);
        Sleep(25);
        int aborted = uia_phys_aborted(abort_gen) || InterlockedCompareExchange(&g_guard_triggered, 0, 0);
        if (!aborted) send_shortcut_2(VK_CONTROL, 'W');
        uia_guard_end();
        for (int i = 0; i < tcount; ++i) IUIAutomationElement_Release(tabs[i].elem);
        free(action);
        if (aborted) {
          emit_ok(id, "{\"action\":\"close\",\"done\":false,\"aborted\":true}");
          return;
        }
        StrBuf sb;
        sb_init(&sb, 160);
        sb_printf(&sb, "{\"action\":\"close\",\"totalBefore\":%d,\"method\":\"ctrl_w\",\"cursorFree\":true}", tcount);
        emit_ok(id, sb.data);
        sb_free(&sb);
        return;
      }
    }

    if (target_i < 0) {
      for (int i = 0; i < tcount; ++i) IUIAutomationElement_Release(tabs[i].elem);
      free(action);
      emit_error(id, "Belirtilen sekme bulunamadi.");
      return;
    }

    int ok = 0;
    int aborted = 0;
    const char *method = "uia";
    int cursor_free = 1;
    if (strcmp(action, "activate") == 0) {
      const char *used = NULL;
      ok = SUCCEEDED(uia_exec_action_on_elem(tabs[target_i].elem, "select", NULL, NULL, &used)) ||
           SUCCEEDED(uia_exec_action_on_elem(tabs[target_i].elem, "invoke", NULL, NULL, &used));
      if (!ok && allow_phys) {
        RECT r = tabs[target_i].rect;
        if (r.right - r.left >= 6 && r.bottom - r.top >= 6) {
          if (uia_phys_aborted(abort_gen)) {
            aborted = 1;
          } else {
            uia_guard_begin();
            force_foreground_window(hwnd);
            Sleep(25);
            aborted = uia_phys_aborted(abort_gen) || InterlockedCompareExchange(&g_guard_triggered, 0, 0);
            if (!aborted) {
              blink_click_point((r.left + r.right) / 2, (r.top + r.bottom) / 2, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, 0, 1);
              ok = 1;
              method = "click_fallback";
              cursor_free = 0;
            }
            uia_guard_end();
          }
        }
      }
    } else {
      int attempted_uia = 0;
      ok = close_tab_elem_uia(tabs[target_i].elem, &attempted_uia);
      if (!ok && !attempted_uia && allow_phys) {
        if (tabs[target_i].selected) {
          if (uia_phys_aborted(abort_gen)) {
            aborted = 1;
          } else {
            uia_guard_begin();
            if (force_foreground_window(hwnd)) Sleep(20);
            aborted = uia_phys_aborted(abort_gen) || InterlockedCompareExchange(&g_guard_triggered, 0, 0);
            if (!aborted) {
              send_shortcut_2(VK_CONTROL, 'W');
              ok = 1;
              method = "ctrl_w";
              cursor_free = 1;
            }
            uia_guard_end();
          }
        } else {
          RECT r = tabs[target_i].rect;
          if (r.right - r.left >= 6 && r.bottom - r.top >= 6) {
            if (uia_phys_aborted(abort_gen)) {
              aborted = 1;
            } else {
              uia_guard_begin();
              if (force_foreground_window(hwnd)) Sleep(20);
              aborted = uia_phys_aborted(abort_gen) || InterlockedCompareExchange(&g_guard_triggered, 0, 0);
              if (!aborted) {
                blink_click_point((r.left + r.right) / 2, (r.top + r.bottom) / 2, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, 0, 1);
                ok = 1;
                method = "middle_click";
                cursor_free = 0;
              }
              uia_guard_end();
            }
          }
        }
      }
    }

    StrBuf sb;
    sb_init(&sb, 512);
    if (aborted) {
      sb_printf(&sb, "{\"action\":\"%s\",\"done\":false,\"aborted\":true}", action);
    } else if (ok) {
      sb_printf(&sb, "{\"action\":\"%s\",\"index\":%d,\"totalBefore\":%d,\"method\":\"%s\",\"title\":",
        action, target_i + 1, tcount, method);
      sb_json_wstr(&sb, tabs[target_i].title, 180);
      sb_printf(&sb, ",\"cursorFree\":%s}", cursor_free ? "true" : "false");
    }
    for (int i = 0; i < tcount; ++i) IUIAutomationElement_Release(tabs[i].elem);
    free(action);
    if (aborted || ok) emit_ok(id, sb.data);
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
    int used_phys = 0;
    int aborted = 0;
    StrBuf titles;
    sb_init(&titles, 512);
    sb_append(&titles, "[");
    for (int i = tcount - 1; i >= 0; --i) {
      if (wstr_match_score(tabs[i].title, folded_query) > 0) {
        int attempted_uia = 0;
        int tab_closed = close_tab_elem_uia(tabs[i].elem, &attempted_uia);
        if (!tab_closed && !attempted_uia && allow_phys) {
          RECT r = tabs[i].rect;
          if (r.right - r.left >= 6 && r.bottom - r.top >= 6) {
            if (uia_phys_aborted(abort_gen) || (used_phys && InterlockedCompareExchange(&g_guard_triggered, 0, 0))) {
              aborted = 1;
              break;
            }
            if (!used_phys) {
              uia_guard_begin();
              used_phys = 1;
              if (force_foreground_window(hwnd)) Sleep(20);
              if (uia_phys_aborted(abort_gen) || InterlockedCompareExchange(&g_guard_triggered, 0, 0)) {
                aborted = 1;
                break;
              }
            }
            blink_click_point((r.left + r.right) / 2, (r.top + r.bottom) / 2, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, 0, 1);
            tab_closed = 1;
            Sleep(20);
          }
        }
        if (tab_closed) {
          if (closed > 0) sb_append(&titles, ",");
          sb_json_wstr(&titles, tabs[i].title, 120);
          closed++;
          Sleep(10);
        }
      }
    }
    if (used_phys) uia_guard_end();
    sb_append(&titles, "]");
    for (int i = 0; i < tcount; ++i) IUIAutomationElement_Release(tabs[i].elem);
    free(action);
    StrBuf sb;
    sb_init(&sb, titles.len + 256);
    sb_printf(&sb, "{\"closedCount\":%d,\"totalBefore\":%d,\"closedTitles\":%s,\"cursorFree\":%s%s}",
      closed, tcount, titles.data, used_phys ? "false" : "true", aborted ? ",\"aborted\":true" : "");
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
  long long hwnd_val = 0, steps = 3, ex_pid = 0, px = -1, py = -1;
  json_get_i64(req, "hwnd", &hwnd_val);
  json_get_i64(req, "steps", &steps);
  json_get_i64(req, "excludePid", &ex_pid);
  int has_pt = json_get_i64(req, "x", &px) && json_get_i64(req, "y", &py) && px >= 0 && py >= 0;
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
      IUIAutomationElement *pt_best = NULL;
      long long best_area = 0;
      long long pt_best_area = 0;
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
        long long w = (long long)(r.right - r.left);
        long long h = (long long)(r.bottom - r.top);
        long long area = w * h;
        if (!off && w > 80 && h > 80) {
          if (has_pt && px >= r.left && px <= r.right && py >= r.top && py <= r.bottom) {
            if (!pt_best || area < pt_best_area) {
              if (pt_best) IUIAutomationElement_Release(pt_best);
              IUIAutomationElement_AddRef(node);
              pt_best = node;
              pt_best_area = area;
            }
          }
          if (area > best_area && w > 120 && h > 120) {
            if (best) IUIAutomationElement_Release(best);
            IUIAutomationElement_AddRef(node);
            best = node;
            best_area = area;
          }
        }
        IUIAutomationElement_Release(node);
      }
      if (arr) IUIAutomationElementArray_Release(arr);
      IUIAutomationElement_Release(root);

      IUIAutomationElement *chosen = pt_best ? pt_best : best;
      if (chosen) {
        IUnknown *unk = NULL;
        if (SUCCEEDED(IUIAutomationElement_GetCurrentPattern(chosen, UIA_ScrollPatternId, &unk)) && unk) {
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
      }
      if (pt_best) IUIAutomationElement_Release(pt_best);
      if (best) IUIAutomationElement_Release(best);
    }
  }

  if (!used_uia) {
    RECT wr;
    GetWindowRect(hwnd, &wr);
    int cx = has_pt ? (int)px : (wr.left + (wr.right - wr.left) / 2);
    int cy = has_pt ? (int)py : (wr.top + (wr.bottom - wr.top) / 2);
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

/* --- Tagged SendInput fallback (Physical mouse/keyboard with PUSULA_INPUT_TAG) --- */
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
  inp.mi.dwExtraInfo = PUSULA_INPUT_TAG;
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

static void fill_vk_input(INPUT *inp, WORD vk, int key_up, HKL hkl) {
  UINT sc = hkl ? MapVirtualKeyExW(vk, MAPVK_VK_TO_VSC_EX, hkl) : MapVirtualKeyW(vk, MAPVK_VK_TO_VSC_EX);
  int ext = is_extended_vk(vk) || ((sc >> 8) == 0xE0);
  ZeroMemory(inp, sizeof(*inp));
  inp->type = INPUT_KEYBOARD;
  inp->ki.wVk = vk;
  inp->ki.wScan = (WORD)(sc & 0xFF);
  inp->ki.dwFlags = (key_up ? KEYEVENTF_KEYUP : 0) | (ext ? KEYEVENTF_EXTENDEDKEY : 0);
  inp->ki.dwExtraInfo = PUSULA_INPUT_TAG;
}

static void fill_unicode_input(INPUT *inp, wchar_t ch, int key_up) {
  ZeroMemory(inp, sizeof(*inp));
  inp->type = INPUT_KEYBOARD;
  inp->ki.wScan = ch;
  inp->ki.dwFlags = KEYEVENTF_UNICODE | (key_up ? KEYEVENTF_KEYUP : 0);
  inp->ki.dwExtraInfo = PUSULA_INPUT_TAG;
}

static void send_input_all(INPUT *items, UINT count) {
  UINT sent_total = 0;
  int retries = 0;
  while (sent_total < count) {
    UINT sent = SendInput(count - sent_total, items + sent_total, sizeof(INPUT));
    if (sent == 0) break;
    sent_total += sent;
    if (sent_total < count && ++retries >= 4) break;
  }
}

static void send_vk_hkl(WORD vk, int key_up, HKL hkl) {
  INPUT inp;
  fill_vk_input(&inp, vk, key_up, hkl);
  SendInput(1, &inp, sizeof(INPUT));
}

static void send_vk(WORD vk, int key_up) {
  send_vk_hkl(vk, key_up, NULL);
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
  if (_stricmp(name, "plus") == 0 || _stricmp(name, "numpad_plus") == 0) return VK_ADD;
  if (_stricmp(name, "equal") == 0) return VK_OEM_PLUS;
  if (_stricmp(name, "minus") == 0 || _stricmp(name, "numpad_minus") == 0) return VK_SUBTRACT;
  if (_stricmp(name, "numpad_dot") == 0 || _stricmp(name, "numpad_period") == 0) return VK_DECIMAL;
  if (_stricmp(name, "numpad_slash") == 0) return VK_DIVIDE;
  if (_stricmp(name, "numpad_star") == 0) return VK_MULTIPLY;
  if (_strnicmp(name, "numpad", 6) == 0 && strlen(name) == 7 && name[6] >= '0' && name[6] <= '9') {
    return (WORD)(VK_NUMPAD0 + (name[6] - '0'));
  }
  if (_stricmp(name, "bracketleft") == 0) return VK_OEM_4;
  if (_stricmp(name, "bracketright") == 0) return VK_OEM_6;
  if (_stricmp(name, "period") == 0) return VK_OEM_PERIOD;
  if (_stricmp(name, "comma") == 0) return VK_OEM_COMMA;
  if (_stricmp(name, "slash") == 0) return VK_OEM_2;
  if (_stricmp(name, "backslash") == 0) return VK_OEM_5;
  if (_stricmp(name, "semicolon") == 0) return VK_OEM_1;
  if (_stricmp(name, "quote") == 0) return VK_OEM_7;
  if (_stricmp(name, "grave") == 0 || _stricmp(name, "tilde") == 0) return VK_OEM_3;
  if (_stricmp(name, "insert") == 0) return VK_INSERT;
  if (_stricmp(name, "printscreen") == 0 || _stricmp(name, "prtsc") == 0) return VK_SNAPSHOT;
  if (_stricmp(name, "pause") == 0 || _stricmp(name, "break") == 0) return VK_PAUSE;
  if (_stricmp(name, "capslock") == 0) return VK_CAPITAL;
  if (_stricmp(name, "numlock") == 0) return VK_NUMLOCK;
  if (_stricmp(name, "scrolllock") == 0) return VK_SCROLL;
  if (_stricmp(name, "apps") == 0 || _stricmp(name, "menu") == 0) return VK_APPS;
  if (_stricmp(name, "browser_back") == 0) return VK_BROWSER_BACK;
  if (_stricmp(name, "browser_forward") == 0) return VK_BROWSER_FORWARD;
  if (_stricmp(name, "browser_refresh") == 0) return VK_BROWSER_REFRESH;
  if (_stricmp(name, "browser_home") == 0) return VK_BROWSER_HOME;
  if (_stricmp(name, "media_play_pause") == 0 || _stricmp(name, "media_play") == 0 || _stricmp(name, "media_pause") == 0) return VK_MEDIA_PLAY_PAUSE;
  if (_stricmp(name, "media_stop") == 0) return VK_MEDIA_STOP;
  if (_stricmp(name, "media_next") == 0) return VK_MEDIA_NEXT_TRACK;
  if (_stricmp(name, "media_prev") == 0) return VK_MEDIA_PREV_TRACK;
  if (_stricmp(name, "volume_up") == 0) return VK_VOLUME_UP;
  if (_stricmp(name, "volume_down") == 0) return VK_VOLUME_DOWN;
  if (_stricmp(name, "volume_mute") == 0) return VK_VOLUME_MUTE;
  if (_stricmp(name, "ctrl") == 0 || _stricmp(name, "control") == 0) return VK_CONTROL;
  if (_stricmp(name, "alt") == 0) return VK_MENU;
  if (_stricmp(name, "shift") == 0) return VK_SHIFT;
  if (_stricmp(name, "rwin") == 0) return VK_RWIN;
  if (_stricmp(name, "win") == 0 || _stricmp(name, "lwin") == 0 || _stricmp(name, "command") == 0) return VK_LWIN;
  if (strlen(name) == 1 && isalnum((unsigned char)name[0])) return (WORD)toupper((unsigned char)name[0]);
  return 0;
}

static int blink_click_point(int x, int y, DWORD down_f, DWORD up_f, int is_double, int restore_cursor) {
  POINT saved = {0, 0};
  BOOL have_saved = restore_cursor ? GetCursorPos(&saved) : FALSE;
  send_mouse_abs(x, y, MOUSEEVENTF_MOVE, 0);
  Sleep(12);
  send_mouse_abs(x, y, down_f, 0);
  Sleep(12);
  send_mouse_abs(x, y, up_f, 0);
  if (is_double) {
    Sleep(32);
    send_mouse_abs(x, y, down_f, 0);
    Sleep(12);
    send_mouse_abs(x, y, up_f, 0);
  }
  if (have_saved && !InterlockedCompareExchange(&g_guard_triggered, 0, 0)) {
    Sleep(12);
    send_mouse_abs(saved.x, saved.y, MOUSEEVENTF_MOVE, 0);
    return 1;
  }
  return 0;
}

static void clear_focused_input(void) {
  send_shortcut_2(VK_CONTROL, 'A');
  Sleep(30);
  send_vk(VK_BACK, 0);
  Sleep(6);
  send_vk(VK_BACK, 1);
  Sleep(24);
}

static size_t send_unicode_text_ex(const char *text, int pace_ms, LONG abort_gen, int *aborted_out) {
  if (aborted_out) *aborted_out = 0;
  if (!text || !text[0]) return 0;
  if (pace_ms < 0) pace_ms = 0;
  if (pace_ms > 200) pace_ms = 200;
  wchar_t *ws = utf8_to_wide(text);
  size_t count = 0;
  if (!ws) return 0;

  HWND fg = GetForegroundWindow();
  DWORD fg_tid = fg ? GetWindowThreadProcessId(fg, NULL) : 0;
  HKL hkl = GetKeyboardLayout(fg_tid);
  int caps_on = (GetKeyState(VK_CAPITAL) & 1) != 0;

  if (pace_ms == 0) {
    INPUT batch[128];
    size_t i = 0;
    while (ws[i]) {
      if (InterlockedCompareExchange(&g_input_abort_gen, 0, 0) != abort_gen) {
        if (aborted_out) *aborted_out = 1;
        break;
      }
      UINT bn = 0;
      size_t bchars = 0;
      while (ws[i] && bchars < 8 && bn + 4 <= 128) {
        wchar_t ch = ws[i];
        if (ch >= 0xD800 && ch <= 0xDBFF && ws[i + 1] >= 0xDC00 && ws[i + 1] <= 0xDFFF) {
          wchar_t lo = ws[i + 1];
          fill_unicode_input(&batch[bn++], ch, 0);
          fill_unicode_input(&batch[bn++], lo, 0);
          fill_unicode_input(&batch[bn++], ch, 1);
          fill_unicode_input(&batch[bn++], lo, 1);
          i += 2;
          bchars++;
          count++;
          continue;
        }
        if (ch == L' ') {
          fill_vk_input(&batch[bn++], VK_SPACE, 0, hkl);
          fill_vk_input(&batch[bn++], VK_SPACE, 1, hkl);
          i++;
          bchars++;
          count++;
          continue;
        }
        if (ch == L'\t') {
          fill_vk_input(&batch[bn++], VK_TAB, 0, hkl);
          fill_vk_input(&batch[bn++], VK_TAB, 1, hkl);
          i++;
          bchars++;
          count++;
          continue;
        }
        int sent_hw = 0;
        if (!caps_on && ch >= 0x21) {
          SHORT vks = VkKeyScanExW(ch, hkl);
          if (vks != -1) {
            BYTE vk = (BYTE)(vks & 0xFF);
            BYTE shift = (BYTE)((vks >> 8) & 0xFF);
            if (vk != 0 && (shift == 0 || shift == 1) &&
                (MapVirtualKeyExW(vk, MAPVK_VK_TO_CHAR, hkl) & 0x80000000u) == 0) {
              if (shift == 1) fill_vk_input(&batch[bn++], VK_SHIFT, 0, hkl);
              fill_vk_input(&batch[bn++], vk, 0, hkl);
              fill_vk_input(&batch[bn++], vk, 1, hkl);
              if (shift == 1) fill_vk_input(&batch[bn++], VK_SHIFT, 1, hkl);
              sent_hw = 1;
            }
          }
        }
        if (!sent_hw) {
          fill_unicode_input(&batch[bn++], ch, 0);
          fill_unicode_input(&batch[bn++], ch, 1);
        }
        i++;
        bchars++;
        count++;
      }
      if (bn > 0) send_input_all(batch, bn);
      if (ws[i]) Sleep(1);
    }
    free(ws);
    return count;
  }

  for (size_t i = 0; ws[i]; ++i) {
    if (InterlockedCompareExchange(&g_input_abort_gen, 0, 0) != abort_gen) {
      if (aborted_out) *aborted_out = 1;
      break;
    }
    wchar_t ch = ws[i];
    if (ch >= 0xD800 && ch <= 0xDBFF && ws[i + 1] >= 0xDC00 && ws[i + 1] <= 0xDFFF) {
      INPUT sp[4];
      wchar_t lo = ws[i + 1];
      fill_unicode_input(&sp[0], ch, 0);
      fill_unicode_input(&sp[1], lo, 0);
      fill_unicode_input(&sp[2], ch, 1);
      fill_unicode_input(&sp[3], lo, 1);
      send_input_all(sp, 4);
      i++;
      count++;
      if (ws[i + 1]) Sleep((DWORD)pace_ms);
      continue;
    }
    if (ch == L' ') {
      send_vk_hkl(VK_SPACE, 0, hkl);
      Sleep(pace_ms >= 8 ? 4 : 2);
      send_vk_hkl(VK_SPACE, 1, hkl);
      count++;
      if (ws[i + 1] || pace_ms > 0) Sleep(pace_ms > 15 ? (DWORD)pace_ms : 15);
      continue;
    }
    if (ch == L'\t') {
      send_vk_hkl(VK_TAB, 0, hkl);
      Sleep(2);
      send_vk_hkl(VK_TAB, 1, hkl);
      count++;
      if (ws[i + 1]) Sleep((DWORD)pace_ms);
      continue;
    }
    int sent_hw = 0;
    if (!caps_on && ch >= 0x21) {
      SHORT vks = VkKeyScanExW(ch, hkl);
      if (vks != -1) {
        BYTE vk = (BYTE)(vks & 0xFF);
        BYTE shift = (BYTE)((vks >> 8) & 0xFF);
        if (vk != 0 && (shift == 0 || shift == 1) &&
            (MapVirtualKeyExW(vk, MAPVK_VK_TO_CHAR, hkl) & 0x80000000u) == 0) {
          if (shift == 1) {
            send_vk_hkl(VK_SHIFT, 0, hkl);
            Sleep(1);
          }
          send_vk_hkl(vk, 0, hkl);
          if (pace_ms >= 8) Sleep(2);
          send_vk_hkl(vk, 1, hkl);
          if (shift == 1) {
            Sleep(1);
            send_vk_hkl(VK_SHIFT, 1, hkl);
          }
          sent_hw = 1;
        }
      }
    }
    if (!sent_hw) {
      INPUT pair[2];
      fill_unicode_input(&pair[0], ch, 0);
      fill_unicode_input(&pair[1], ch, 1);
      send_input_all(pair, 2);
    }
    count++;
    if (ws[i + 1]) Sleep((DWORD)pace_ms);
  }
  free(ws);
  return count;
}

static void handle_input_inner(long long id, const char *req, LONG abort_gen) {
  char *action = json_get_str(req, "action");
  if (!action) {
    emit_error(id, "Giris eylemi eksik.");
    return;
  }
  if (strcmp(action, "click") == 0 || strcmp(action, "double_click") == 0 ||
      strcmp(action, "right_click") == 0 || strcmp(action, "middle_click") == 0) {
    long long x = 0, y = 0, restore_cursor = 1;
    json_get_i64(req, "x", &x);
    json_get_i64(req, "y", &y);
    json_get_bool_or_i64(req, "restoreCursor", &restore_cursor);
    int is_right = strcmp(action, "right_click") == 0;
    int is_middle = strcmp(action, "middle_click") == 0;
    int is_double = strcmp(action, "double_click") == 0;
    DWORD down_f = is_middle ? MOUSEEVENTF_MIDDLEDOWN : (is_right ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN);
    DWORD up_f = is_middle ? MOUSEEVENTF_MIDDLEUP : (is_right ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP);
    int restored = blink_click_point((int)x, (int)y, down_f, up_f, is_double, restore_cursor != 0);
    free(action);
    emit_ok(id, restored ? "{\"done\":true,\"cursorRestored\":true}" : "{\"done\":true,\"cursorRestored\":false}");
    return;
  }
  if (strcmp(action, "drag") == 0) {
    long long x1 = 0, y1 = 0, x2 = 0, y2 = 0, restore_cursor = 0;
    json_get_i64(req, "x1", &x1); json_get_i64(req, "y1", &y1);
    json_get_i64(req, "x2", &x2); json_get_i64(req, "y2", &y2);
    json_get_bool_or_i64(req, "restoreCursor", &restore_cursor);
    char *btn = json_get_str(req, "button");
    char *mods = json_get_str(req, "modifiers");
    int is_right = btn && _stricmp(btn, "right") == 0;
    int is_middle = btn && _stricmp(btn, "middle") == 0;
    DWORD down_f = is_middle ? MOUSEEVENTF_MIDDLEDOWN : (is_right ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_LEFTDOWN);
    DWORD up_f = is_middle ? MOUSEEVENTF_MIDDLEUP : (is_right ? MOUSEEVENTF_RIGHTUP : MOUSEEVENTF_LEFTUP);
    WORD mod_vks[4];
    int mod_n = 0;
    if (mods && mods[0]) {
      char *tok = strtok(mods, ",+");
      while (tok && mod_n < 4) {
        WORD vk = map_key_name(tok);
        if (vk == VK_SHIFT || vk == VK_CONTROL || vk == VK_MENU) mod_vks[mod_n++] = vk;
        tok = strtok(NULL, ",+");
      }
    }
    POINT saved = {0, 0};
    BOOL have_saved = restore_cursor ? GetCursorPos(&saved) : FALSE;
    send_mouse_abs((int)x1, (int)y1, MOUSEEVENTF_MOVE, 0);
    Sleep(14);
    for (int m = 0; m < mod_n; ++m) { send_vk(mod_vks[m], 0); Sleep(4); }
    send_mouse_abs((int)x1, (int)y1, down_f, 0);
    Sleep(22);
    const int steps = 14;
    int aborted = 0;
    for (int s = 1; s <= steps; ++s) {
      if (InterlockedCompareExchange(&g_input_abort_gen, 0, 0) != abort_gen) {
        aborted = 1;
        break;
      }
      int cx = (int)(x1 + ((x2 - x1) * s) / steps);
      int cy = (int)(y1 + ((y2 - y1) * s) / steps);
      send_mouse_abs(cx, cy, MOUSEEVENTF_MOVE, 0);
      Sleep(8);
    }
    Sleep(18);
    send_mouse_abs((int)(aborted ? x1 : x2), (int)(aborted ? y1 : y2), up_f, 0);
    for (int m = mod_n - 1; m >= 0; --m) { Sleep(4); send_vk(mod_vks[m], 1); }
    if (have_saved && !aborted && !InterlockedCompareExchange(&g_guard_triggered, 0, 0)) {
      Sleep(12);
      send_mouse_abs(saved.x, saved.y, MOUSEEVENTF_MOVE, 0);
    }
    free(btn);
    free(mods);
    free(action);
    emit_ok(id, aborted ? "{\"done\":false,\"aborted\":true}" : "{\"done\":true}");
    return;
  }
  if (strcmp(action, "scroll") == 0) {
    char *dir = json_get_str(req, "direction");
    long long ticks = 5, sx = -1, sy = -1, restore_cursor = 1, zoom = 0;
    int has_x = json_get_i64(req, "x", &sx);
    int has_y = json_get_i64(req, "y", &sy);
    json_get_i64(req, "ticks", &ticks);
    json_get_bool_or_i64(req, "restoreCursor", &restore_cursor);
    json_get_bool_or_i64(req, "zoom", &zoom);
    if (ticks < 1) ticks = 1;
    if (ticks > 24) ticks = 24;
    POINT saved = {0, 0};
    BOOL have_saved = restore_cursor ? GetCursorPos(&saved) : FALSE;
    int moved_cursor = 0;
    if (has_x && has_y && sx >= 0 && sy >= 0) {
      send_mouse_abs((int)sx, (int)sy, MOUSEEVENTF_MOVE, 0);
      moved_cursor = 1;
      Sleep(zoom ? 10 : 4);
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
          moved_cursor = 1;
          Sleep(zoom ? 10 : 4);
        }
      }
    }
    if (zoom) {
      send_vk(VK_CONTROL, 0);
      Sleep(10);
      int sign = (dir && strcmp(dir, "down") == 0) ? -1 : 1;
      long long zoom_steps = ticks > 10 ? 10 : ticks;
      for (long long z = 0; z < zoom_steps; ++z) {
        if (InterlockedCompareExchange(&g_input_abort_gen, 0, 0) != abort_gen) break;
        INPUT inp;
        ZeroMemory(&inp, sizeof(inp));
        inp.type = INPUT_MOUSE;
        inp.mi.dwExtraInfo = PUSULA_INPUT_TAG;
        inp.mi.dwFlags = MOUSEEVENTF_WHEEL;
        inp.mi.mouseData = (DWORD)(sign * WHEEL_DELTA);
        SendInput(1, &inp, sizeof(INPUT));
        if (z + 1 < zoom_steps) Sleep(18);
      }
      Sleep(10);
      send_vk(VK_CONTROL, 1);
    } else {
      INPUT inp;
      ZeroMemory(&inp, sizeof(inp));
      inp.type = INPUT_MOUSE;
      inp.mi.dwExtraInfo = PUSULA_INPUT_TAG;
      if (dir && (strcmp(dir, "left") == 0 || strcmp(dir, "right") == 0)) {
        inp.mi.dwFlags = MOUSEEVENTF_HWHEEL;
        inp.mi.mouseData = (DWORD)((strcmp(dir, "left") == 0 ? -1 : 1) * (int)ticks * WHEEL_DELTA);
      } else {
        inp.mi.dwFlags = MOUSEEVENTF_WHEEL;
        inp.mi.mouseData = (DWORD)((dir && strcmp(dir, "up") == 0 ? 1 : -1) * (int)ticks * WHEEL_DELTA);
      }
      SendInput(1, &inp, sizeof(INPUT));
    }
    int restored = 0;
    if (moved_cursor && have_saved && !InterlockedCompareExchange(&g_guard_triggered, 0, 0)) {
      Sleep(6);
      send_mouse_abs(saved.x, saved.y, MOUSEEVENTF_MOVE, 0);
      restored = 1;
    }
    free(dir);
    free(action);
    emit_ok(id, restored ? "{\"done\":true,\"cursorRestored\":true}" : "{\"done\":true,\"cursorRestored\":false}");
    return;
  }
  if (strcmp(action, "type_text") == 0) {
    char *text = json_get_str(req, "text");
    if (!text) {
      free(action);
      emit_error(id, "Metin eksik.");
      return;
    }
    long long submit = 0, clear_first = 0, pace_ms = 0;
    json_get_bool_or_i64(req, "submit", &submit);
    json_get_bool_or_i64(req, "clearFirst", &clear_first);
    json_get_i64(req, "paceMs", &pace_ms);
    if (clear_first) clear_focused_input();
    int aborted = 0;
    size_t total_chars = 0;
    for (const unsigned char *p = (const unsigned char *)text; *p; ++p) {
      if ((*p & 0xC0u) != 0x80u) total_chars++;
    }
    size_t count = send_unicode_text_ex(text, (int)pace_ms, abort_gen, &aborted);
    if (submit && !aborted) {
      Sleep(35);
      send_vk(VK_RETURN, 0);
      Sleep(10);
      send_vk(VK_RETURN, 1);
    }
    free(text);
    free(action);
    StrBuf sb;
    sb_init(&sb, 160);
    sb_printf(&sb, "{\"characters\":%zu,\"totalChars\":%zu,\"submitted\":%s,\"aborted\":%s}",
      count, total_chars, (submit && !aborted) ? "true" : "false", aborted ? "true" : "false");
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
    long long repeat = 1;
    json_get_i64(req, "repeat", &repeat);
    if (repeat < 1) repeat = 1;
    if (repeat > 20) repeat = 20;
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
    int aborted = 0;
    for (long long r = 0; r < repeat; ++r) {
      if (InterlockedCompareExchange(&g_input_abort_gen, 0, 0) != abort_gen) {
        aborted = 1;
        break;
      }
      for (int i = 0; i < n; ++i) send_vk(vks[i], 0);
      Sleep(2);
      for (int i = n - 1; i >= 0; --i) send_vk(vks[i], 1);
      if (r + 1 < repeat) Sleep(14);
    }
    free(combo);
    free(action);
    emit_ok(id, aborted ? "{\"done\":false,\"aborted\":true}" : "{\"done\":true}");
    return;
  }

  free(action);
  emit_error(id, "Desteklenmeyen giris eylemi.");
}

static void handle_input(long long id, const char *req, LONG abort_gen) {
  if (InterlockedCompareExchange(&g_input_abort_gen, 0, 0) != abort_gen) {
    emit_ok(id, "{\"done\":false,\"aborted\":true}");
    return;
  }
  InterlockedExchange(&g_guard_triggered, 0);
  InterlockedExchange(&g_guard_anchor_set, 0);
  InterlockedExchange(&g_guard_armed, 1);
  handle_input_inner(id, req, abort_gen);
  InterlockedExchange(&g_guard_armed, 0);
  InterlockedExchange(&g_guard_triggered, 0);
}

/* --- Worker dispatch: capture, UIA, and input run on dedicated threads so slow
   operations never block stdin commands such as abort_input. --- */
enum {
  WORKER_UIA = 1,
  WORKER_CAPTURE = 2,
  WORKER_INPUT = 3
};

typedef struct WorkerTask {
  long long id;
  LONG gen;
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
static WorkerQueue g_input_queue;

static void queue_init(WorkerQueue *q, int kind) {
  InitializeCriticalSection(&q->lock);
  InitializeConditionVariable(&q->cv);
  q->head = NULL;
  q->tail = NULL;
  q->thread = NULL;
  q->kind = kind;
  q->stopping = 0;
}

static void queue_push(WorkerQueue *q, long long id, const char *req, LONG gen) {
  WorkerTask *task = (WorkerTask *)malloc(sizeof(WorkerTask));
  if (!task) {
    emit_error(id, "Bellek yetersiz.");
    return;
  }
  task->id = id;
  task->gen = gen;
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

static void dispatch_worker_task(int kind, long long id, const char *req, LONG gen) {
  if (kind == WORKER_INPUT) {
    handle_input(id, req, gen);
    return;
  }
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
    else if (strcmp(cmd, "uia_find_act") == 0) handle_uia_find_act(id, req, gen);
    else if (strcmp(cmd, "uia_locate") == 0) handle_uia_locate(id, req);
    else if (strcmp(cmd, "browser_tabs") == 0) handle_browser_tabs(id, req, gen);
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
  } else if (q->kind == WORKER_CAPTURE) {
    CoCreateInstance(&CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER, &IID_IWICImagingFactory, (void **)&g_wic);
    CoCreateInstance(&CLSID_CUIAutomation, NULL, CLSCTX_INPROC_SERVER, &IID_IUIAutomation, (void **)&g_cap_uia);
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

    dispatch_worker_task(q->kind, task->id, task->req, task->gen);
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
  } else if (q->kind == WORKER_CAPTURE) {
    cleanup_capture_dib();
    dx_cleanup();
    cleanup_scale_buffers();
    cleanup_last_full_frame();
    free(g_dx_buf);
    g_dx_buf = NULL;
    g_dx_buf_cap = 0;
    if (g_cap_uia) {
      IUIAutomation_Release(g_cap_uia);
      g_cap_uia = NULL;
    }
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

static void append_known_folder_field(StrBuf *sb, const char *field, REFKNOWNFOLDERID rfid, const wchar_t *fallback_sub, int first) {
  if (!first) sb_append(sb, ",");
  sb_printf(sb, "\"%s\":", field);
  PWSTR wpath = NULL;
  if (SUCCEEDED(SHGetKnownFolderPath(rfid, 0, NULL, &wpath)) && wpath && wpath[0]) {
    sb_json_wstr(sb, wpath, 1024);
    CoTaskMemFree(wpath);
    return;
  }
  if (wpath) CoTaskMemFree(wpath);
  wchar_t prof[512];
  DWORD n = GetEnvironmentVariableW(L"USERPROFILE", prof, 512);
  if (n > 0 && n < 480 && fallback_sub && fallback_sub[0]) {
    wchar_t joined[600];
    _snwprintf(joined, 600, L"%s\\%s", prof, fallback_sub);
    joined[599] = 0;
    sb_json_wstr(sb, joined, 1024);
  } else {
    sb_append(sb, "\"\"");
  }
}

static void handle_known_folders(long long id) {
  StrBuf sb;
  sb_init(&sb, 512);
  sb_append(&sb, "{");
  append_known_folder_field(&sb, "desktop", &FOLDERID_Desktop, L"Desktop", 1);
  append_known_folder_field(&sb, "documents", &FOLDERID_Documents, L"Documents", 0);
  append_known_folder_field(&sb, "downloads", &FOLDERID_Downloads, L"Downloads", 0);
  append_known_folder_field(&sb, "pictures", &FOLDERID_Pictures, L"Pictures", 0);
  sb_append(&sb, "}");
  emit_ok(id, sb.data);
  sb_free(&sb);
}

static int is_uia_worker_command(const char *cmd) {
  return strcmp(cmd, "uia_tree") == 0 ||
    strcmp(cmd, "uia_act") == 0 ||
    strcmp(cmd, "uia_find_act") == 0 ||
    strcmp(cmd, "uia_locate") == 0 ||
    strcmp(cmd, "browser_tabs") == 0 ||
    strcmp(cmd, "scroll_window") == 0;
}

int main(void) {
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
  InitializeCriticalSection(&g_out_lock);
  InitializeCriticalSection(&g_privacy_lock);
  enable_dpi_awareness();
  timeBeginPeriod(1);

  CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
  queue_init(&g_uia_queue, WORKER_UIA);
  queue_init(&g_capture_queue, WORKER_CAPTURE);
  queue_init(&g_input_queue, WORKER_INPUT);
  queue_start(&g_uia_queue);
  queue_start(&g_capture_queue);
  queue_start(&g_input_queue);

  g_hook_thread = CreateThread(NULL, 0, hook_thread_main, NULL, 0, &g_hook_thread_id);

  char *line = (char *)malloc(MAX_LINE_BYTES);
  if (!line) {
    timeEndPeriod(1);
    return 1;
  }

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
      sb_init(&sb, 160);
      sb_printf(&sb, "{\"version\":\"2.2.0\",\"pid\":%lu,\"uia\":true,\"wic\":true,\"privacyShield\":true}",
        (unsigned long)GetCurrentProcessId());
      emit_ok(id, sb.data);
      sb_free(&sb);
    } else if (strcmp(cmd, "set_privacy") == 0) {
      long long en = 1;
      int has_en = json_get_bool_or_i64(line, "enabled", &en);
      char *apps = json_get_str(line, "blockedApps");
      privacy_set_config(has_en, en != 0, apps);
      free(apps);
      emit_ok(id, InterlockedCompareExchange(&g_privacy_enabled, 0, 0) ? "{\"enabled\":true}" : "{\"enabled\":false}");
    } else if (strcmp(cmd, "monitors") == 0) {
      handle_monitors(id);
    } else if (strcmp(cmd, "known_folders") == 0) {
      handle_known_folders(id);
    } else if (strcmp(cmd, "active_window") == 0) {
      handle_active_window(id, line);
    } else if (strcmp(cmd, "windows") == 0) {
      handle_windows(id, line);
    } else if (strcmp(cmd, "manage_window") == 0) {
      handle_manage_window(id, line);
    } else if (is_uia_worker_command(cmd)) {
      LONG gen = InterlockedCompareExchange(&g_input_abort_gen, 0, 0);
      queue_push(&g_uia_queue, id, line, gen);
    } else if (strcmp(cmd, "capture") == 0 || strcmp(cmd, "bench") == 0) {
      queue_push(&g_capture_queue, id, line, 0);
    } else if (strcmp(cmd, "system") == 0) {
      handle_system(id, line);
    } else if (strcmp(cmd, "input") == 0) {
      LONG gen = InterlockedCompareExchange(&g_input_abort_gen, 0, 0);
      queue_push(&g_input_queue, id, line, gen);
    } else if (strcmp(cmd, "abort_input") == 0) {
      InterlockedIncrement(&g_input_abort_gen);
      emit_ok(id, "{\"aborted\":true}");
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
  InterlockedIncrement(&g_input_abort_gen);
  queue_shutdown(&g_input_queue);
  queue_shutdown(&g_uia_queue);
  queue_shutdown(&g_capture_queue);
  CoUninitialize();
  timeEndPeriod(1);
  DeleteCriticalSection(&g_privacy_lock);
  DeleteCriticalSection(&g_out_lock);
  free(line);
  return 0;
}
