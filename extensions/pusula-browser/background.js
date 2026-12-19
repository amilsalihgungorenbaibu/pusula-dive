const DEFAULT_PORT = 47653;
const HELLO_INTERVAL_MS = 25000;
let pollActive = false;
let lastHelloAt = 0;

async function getConfig() {
  const stored = await chrome.storage.local.get(["pusulaToken", "pusulaPort"]);
  return {
    token: typeof stored.pusulaToken === "string" ? stored.pusulaToken.trim() : "",
    port: Number.isInteger(stored.pusulaPort) && stored.pusulaPort > 0 ? stored.pusulaPort : DEFAULT_PORT
  };
}

function baseUrl(port) {
  return `http://127.0.0.1:${port}`;
}

async function api(config, path, options = {}) {
  const response = await fetch(`${baseUrl(config.port)}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "x-pusula-token": config.token,
      ...(options.headers || {})
    }
  });
  const text = await response.text();
  let payload = {};
  try { payload = text ? JSON.parse(text) : {}; } catch {}
  if (!response.ok) {
    throw new Error(payload.error || `Köprü isteği başarısız (${response.status}).`);
  }
  return payload;
}

async function sayHello(config) {
  try {
    await api(config, "/hello", {
      method: "POST",
      body: JSON.stringify({ version: chrome.runtime.getManifest().version })
    });
    lastHelloAt = Date.now();
    return true;
  } catch {
    return false;
  }
}

function tabInfo(tab) {
  return {
    id: tab.id,
    index: tab.index,
    windowId: tab.windowId,
    title: tab.title || "",
    url: tab.url || "",
    active: Boolean(tab.active),
    pinned: Boolean(tab.pinned)
  };
}

async function tabsInActiveWindow() {
  let win;
  try {
    win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
  } catch {}
  const query = win?.id ? { windowId: win.id } : {};
  const tabs = await chrome.tabs.query(query);
  return tabs.sort((a, b) => a.index - b.index);
}

function foldTabText(text) {
  return String(text || "")
    .replace(/[Iıİ]/g, "i")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function matchTabsByQuery(tabs, query) {
  const q = foldTabText(query);
  if (!q) return [];
  const tokens = q.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  const scored = [];
  for (const tab of tabs) {
    const hay = foldTabText(`${tab.title || ""} ${tab.url || ""}`);
    if (!hay) continue;
    let score = 0;
    if (hay.includes(q)) score = 100;
    else if (tokens.length > 0 && tokens.every((t) => hay.includes(t))) score = 80;
    else if (tokens.length >= 2) {
      const hits = tokens.filter((t) => hay.includes(t)).length;
      if (hits >= Math.ceil(tokens.length * 0.6)) score = 50 + hits;
    }
    if (score > 0) scored.push({ tab, score });
  }
  scored.sort((a, b) => b.score - a.score || (b.tab.active ? 1 : 0) - (a.tab.active ? 1 : 0));
  return scored.map((item) => item.tab);
}

async function orderedAllTabs() {
  const allTabs = await chrome.tabs.query({});
  const focused = await tabsInActiveWindow();
  const activeIds = new Set(focused.map((tab) => tab.id));
  return [
    ...focused,
    ...allTabs.filter((tab) => !activeIds.has(tab.id))
  ];
}

function formatOpenTabsHint(tabs) {
  const titles = (Array.isArray(tabs) ? tabs : [])
    .map((t) => String(t.title || t.url || "").replace(/\s+/g, " ").trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 12);
  return titles.length > 0 ? ` Açık sekmeler: ${titles.join(" | ")}` : "";
}

async function handleTabs(args = {}) {
  const action = args.action;
  if (action === "list") {
    const ordered = (await orderedAllTabs()).map(tabInfo);
    return { ok: true, count: ordered.length, tabs: ordered, results: ordered };
  }
  if (action === "activate") {
    const focused = await tabsInActiveWindow();
    let target;
    let allTabs;
    if (Number.isInteger(args.index) && args.index !== 0) {
      const idx = args.index < 0 ? focused.length + args.index : args.index - 1;
      target = focused[idx];
    } else if (args.query) {
      target = matchTabsByQuery(focused, args.query)[0];
      if (!target) {
        allTabs = await orderedAllTabs();
        target = matchTabsByQuery(allTabs, args.query)[0];
      }
    }
    if (!target) {
      if (!allTabs) allTabs = await orderedAllTabs();
      throw new Error(`Eşleşen sekme bulunamadı.${formatOpenTabsHint(allTabs)}`);
    }
    await chrome.tabs.update(target.id, { active: true });
    if (target.windowId) await chrome.windows.update(target.windowId, { focused: true });
    if (!allTabs) allTabs = await orderedAllTabs();
    return { ok: true, activated: tabInfo(target), results: allTabs.map(tabInfo) };
  }
  if (action === "close_matching" || action === "close_many") {
    const tabs = await chrome.tabs.query({});
    const ids = new Set(Array.isArray(args.ids) ? args.ids : []);
    const matches = ids.size > 0
      ? tabs.filter((tab) => ids.has(tab.id))
      : args.query ? matchTabsByQuery(tabs, args.query) : [];
    if (matches.length === 0) return { ok: true, closedCount: 0, closedIds: [], tabs: tabs.map(tabInfo) };
    const closedIds = matches.map((tab) => tab.id);
    await chrome.tabs.remove(closedIds);
    const remaining = await chrome.tabs.query({});
    return { ok: true, closedCount: closedIds.length, closedIds, tabs: remaining.map(tabInfo), results: remaining.map(tabInfo) };
  }
  if (action === "close") {
    const focused = await tabsInActiveWindow();
    let target;
    if (Number.isInteger(args.index) && args.index !== 0) {
      const idx = args.index < 0 ? focused.length + args.index : args.index - 1;
      target = focused[idx];
    } else if (args.query) {
      let allTabs;
      target = matchTabsByQuery(focused, args.query)[0];
      if (!target) {
        allTabs = await orderedAllTabs();
        target = matchTabsByQuery(allTabs, args.query)[0];
      }
      if (!target) {
        if (!allTabs) allTabs = await orderedAllTabs();
        throw new Error(`"${args.query}" ile eşleşen sekme bulunamadı.${formatOpenTabsHint(allTabs)}`);
      }
    } else {
      target = focused.find((tab) => tab.active) || focused[focused.length - 1];
    }
    if (!target) throw new Error("Kapatılacak sekme bulunamadı.");
    const before = (await chrome.tabs.query({})).length;
    await chrome.tabs.remove(target.id);
    const remaining = await chrome.tabs.query({});
    return { ok: true, closed: true, closedCount: Math.max(0, before - remaining.length), closedId: target.id, closedTitle: target.title || "", remaining: remaining.length, tabs: remaining.map(tabInfo) };
  }
  if (action === "reopen_closed") {
    const restored = await chrome.sessions.restore();
    return { ok: true, reopened: Boolean(restored?.tab), tab: restored?.tab ? tabInfo(restored.tab) : undefined };
  }
  const [active] = (await tabsInActiveWindow()).filter((tab) => tab.active);
  if (action === "new_tab") {
    const created = await chrome.tabs.create({ active: true, ...(args.query ? { url: args.query } : {}) });
    return { ok: true, created: tabInfo(created) };
  }
  if (!active) throw new Error("Aktif sekme bulunamadı.");
  if (action === "reload") { await chrome.tabs.reload(active.id); return { ok: true, reloaded: true, tabId: active.id }; }
  if (action === "back") { await chrome.tabs.goBack(active.id); return { ok: true, navigated: "back", tabId: active.id }; }
  if (action === "forward") { await chrome.tabs.goForward(active.id); return { ok: true, navigated: "forward", tabId: active.id }; }
  throw new Error(`Bilinmeyen sekme eylemi: ${action}`);
}

function pageMediaAction(args) {
  const candidates = Array.from(document.querySelectorAll("video, audio"));
  const pickMedia = () => {
    if (candidates.length === 0) return null;
    const playing = candidates.find((el) => !el.paused && !el.ended && el.readyState > 0);
    if (playing) return playing;
    const sized = candidates
      .map((el) => {
        const rect = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : { width: 0, height: 0 };
        return { el, area: (rect.width || 0) * (rect.height || 0), ready: el.readyState || 0 };
      })
      .sort((a, b) => (b.ready > 0) - (a.ready > 0) || b.area - a.area);
    return sized[0]?.el || candidates[0];
  };
  const media = pickMedia();
  if (!media) return { ok: false, verified: false, error: "Sayfada oynatıcı (video/ses) bulunamadı." };
  const snap = () => ({
    found: true,
    paused: Boolean(media.paused),
    ended: Boolean(media.ended),
    currentTime: Number.isFinite(media.currentTime) ? media.currentTime : 0,
    duration: Number.isFinite(media.duration) ? media.duration : null,
    playbackRate: Number.isFinite(media.playbackRate) ? media.playbackRate : 1,
    readyState: media.readyState
  });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const action = args.action;
  if (action === "get_state" || action === "get_time") {
    return { ok: true, verified: true, ...snap(), ...(action === "get_time" ? { minutes: Math.floor(media.currentTime / 60), seconds: Math.floor(media.currentTime % 60) } : {}) };
  }
  if (action === "play") {
    const p = media.play();
    return Promise.resolve(p).then(() => ({ ok: true, ...snap() })).catch((error) => ({ ok: false, verified: false, error: error?.message || "Oynatılamadı." }));
  }
  if (action === "pause") {
    media.pause();
    return wait(60).then(() => ({ ok: true, ...snap() }));
  }
  if (action === "stop") {
    media.pause();
    try { media.currentTime = 0; } catch {}
    return wait(60).then(() => ({ ok: true, ...snap() }));
  }
  if (action === "set_rate") {
    const requested = Number(args.rate);
    if (!Number.isFinite(requested)) return { ok: false, verified: false, error: "Geçersiz hız." };
    let applied = media.playbackRate;
    try { applied = media.playbackRate = requested; } catch {}
    return wait(140).then(() => {
      applied = media.playbackRate;
      const verified = Math.abs(applied - requested) < 0.01;
      return {
        ok: true,
        verified,
        requestedRate: requested,
        appliedRate: applied,
        maxRate: applied,
        ...snap(),
        ...(verified ? {} : { note: `Oynatıcı istenen ${requested}x hızını uygulamadı; raporlanan hız ${applied}x.` })
      };
    });
  }
  if (action === "seek") {
    const seconds = Number(args.seconds);
    if (!Number.isFinite(seconds) || seconds < 0) return { ok: false, verified: false, error: "Geçersiz saniye." };
    const target = Number.isFinite(media.duration) ? Math.min(seconds, media.duration) : seconds;
    try { media.currentTime = target; } catch (error) { return { ok: false, verified: false, error: error?.message || "Sarılma başarısız." }; }
    return wait(120).then(() => {
      const state = snap();
      const verified = Math.abs(state.currentTime - target) <= Math.max(2, target * 0.03);
      return { ok: true, verified, targetSeconds: target, ...state };
    });
  }
  return { ok: false, verified: false, error: `Bilinmeyen medya eylemi: ${action}` };
}

async function handleMedia(args = {}) {
  const tabs = await tabsInActiveWindow();
  const active = tabs.find((tab) => tab.active);
  if (!active) throw new Error("Aktif sekme bulunamadı.");
  if (/^(chrome|edge|about|devtools):/i.test(active.url || "")) {
    throw new Error("Tarayıcının kendi sayfalarında oynatıcı kontrol edilemez.");
  }
  const injection = await chrome.scripting.executeScript({
    target: { tabId: active.id, allFrames: false },
    func: pageMediaAction,
    args: [args]
  });
  const result = injection?.[0]?.result;
  if (!result) throw new Error("Sayfadan yanıt alınamadı.");
  return { ...result, tabTitle: active.title || "", tabUrl: active.url || "" };
}

function pageExtractResults(maxItems) {
  const limit = Math.max(1, Math.min(20, Number(maxItems) || 10));
  const seen = new Set();
  const out = [];
  const pushLink = (title, url, meta = {}) => {
    const cleanTitle = String(title || "").replace(/\s+/g, " ").trim();
    const cleanUrl = String(url || "").trim();
    if (!cleanTitle || !/^https?:\/\//i.test(cleanUrl) || seen.has(cleanUrl)) return;
    seen.add(cleanUrl);
    const entry = { index: out.length + 1, title: cleanTitle.slice(0, 140), url: cleanUrl };
    if (meta.channel) entry.channel = String(meta.channel).replace(/\s+/g, " ").trim().slice(0, 60);
    if (meta.duration) entry.duration = String(meta.duration).replace(/\s+/g, " ").trim().slice(0, 20);
    if (meta.isShort) entry.isShort = true;
    out.push(entry);
  };
  const host = location.hostname.toLowerCase();
  if (host.includes("youtube.com")) {
    for (const card of document.querySelectorAll("ytd-video-renderer, ytd-reel-item-renderer, ytm-shorts-lockup-view-model")) {
      const a = card.querySelector("a#video-title, a[href*='/watch?'], a[href*='/shorts/']");
      if (!a) continue;
      const href = a.href || "";
      const isShort = /\/shorts\//i.test(href);
      const title = a.getAttribute("title") || a.textContent || card.querySelector("#video-title, h3")?.textContent || "";
      const channel = card.querySelector("#channel-name a, ytd-channel-name a, #byline-container")?.textContent || "";
      const duration = card.querySelector("ytd-thumbnail-overlay-time-status-renderer #text, span.badge-shape-wiz__text")?.textContent || "";
      pushLink(title, href, { channel, duration, isShort });
      if (out.length >= limit) break;
    }
    if (out.length === 0) {
      for (const a of document.querySelectorAll("a#video-title, ytd-video-renderer a#video-title")) {
        pushLink(a.getAttribute("title") || a.textContent, a.href, { isShort: /\/shorts\//i.test(a.href || "") });
        if (out.length >= limit) break;
      }
    }
  } else if (host.includes("google.")) {
    for (const h3 of document.querySelectorAll("a h3")) {
      const a = h3.closest("a");
      if (a) pushLink(h3.textContent, a.href);
      if (out.length >= limit) break;
    }
  }
  if (out.length === 0) {
    for (const a of document.querySelectorAll("main a[href], article a[href], #search a[href], h2 a[href], h3 a[href]")) {
      pushLink(a.textContent, a.href);
      if (out.length >= limit) break;
    }
  }
  return { ok: true, count: out.length, results: out, pageTitle: document.title || "", pageUrl: location.href };
}

async function handleResults(args = {}) {
  const tabs = await tabsInActiveWindow();
  const active = tabs.find((tab) => tab.active);
  if (!active) throw new Error("Aktif sekme bulunamadı.");
  if (/^(chrome|edge|about|devtools):/i.test(active.url || "")) {
    throw new Error("Tarayıcının kendi sayfalarında sonuç okunamaz.");
  }
  const injection = await chrome.scripting.executeScript({
    target: { tabId: active.id, allFrames: false },
    func: pageExtractResults,
    args: [args.maxItems || 10]
  });
  const result = injection?.[0]?.result;
  if (!result) throw new Error("Sayfa sonuçları okunamadı.");
  return result;
}

async function dispatch(command, args) {
  if (command === "tabs") return handleTabs(args);
  if (command === "media") return handleMedia(args);
  if (command === "results") return handleResults(args);
  if (command === "ping") return { ok: true, pong: true };
  throw new Error(`Bilinmeyen köprü komutu: ${command}`);
}

async function pollLoop() {
  if (pollActive) return;
  pollActive = true;
  try {
    while (true) {
      const config = await getConfig();
      if (!config.token) {
        pollActive = false;
        return;
      }
      if (Date.now() - lastHelloAt > HELLO_INTERVAL_MS) await sayHello(config);
      let payload;
      try {
        payload = await api(config, "/poll?wait=15000");
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        continue;
      }
      if (!payload?.command || !payload.id) continue;
      let body;
      try {
        const result = await dispatch(payload.command, payload.args || {});
        body = { id: payload.id, ok: true, result, version: chrome.runtime.getManifest().version };
      } catch (error) {
        body = { id: payload.id, ok: false, error: error?.message || "Komut başarısız.", version: chrome.runtime.getManifest().version };
      }
      try {
        await api(config, "/result", { method: "POST", body: JSON.stringify(body) });
      } catch {}
    }
  } finally {
    pollActive = false;
  }
}

chrome.action?.onClicked?.addListener(() => {
  try { chrome.runtime.openOptionsPage(); } catch {}
});
chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create("pusula-keepalive", { periodInMinutes: 0.5 });
  void pollLoop();
});
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create("pusula-keepalive", { periodInMinutes: 0.5 });
  void pollLoop();
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name === "pusula-keepalive") void pollLoop();
});
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "pusula-reconnect") {
    lastHelloAt = 0;
    void getConfig().then((config) => sayHello(config)).then((connected) => {
      void pollLoop();
      sendResponse({ ok: true, connected });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "pusula-status") {
    void getConfig().then(async (config) => {
      if (!config.token) {
        sendResponse({ ok: false, configured: false });
        return;
      }
      try {
        const status = await api(config, "/status");
        sendResponse({ ok: true, configured: true, status });
      } catch (error) {
        sendResponse({ ok: false, configured: true, error: error?.message || "Köprüye ulaşılamadı." });
      }
    });
    return true;
  }
  return false;
});
void pollLoop();
