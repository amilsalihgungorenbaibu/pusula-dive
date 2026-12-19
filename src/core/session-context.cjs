const { foldTrQuery: foldTr } = require("./tr-text.cjs");

const ORDINALS = Object.freeze({
  ilk: 1, birinci: 1, ikinci: 2, ucuncu: 3, dorduncu: 4, besinci: 5,
  altinci: 6, yedinci: 7, sekizinci: 8, dokuzuncu: 9, onuncu: 10
});

function parseOrdinal(folded) {
  return Object.hasOwn(ORDINALS, folded) ? ORDINALS[folded] : undefined;
}

function createSessionContext() {
  let activeWindow = null;
  let activeTab = null;
  let activeDocument = null;
  let media = null;
  let tabs = [];
  let searchResults = [];
  let lastQuery = "";
  let annotations = [];
  let recentActions = [];
  let focusStack = [];
  let updatedAt = Date.now();

  function touch() {
    updatedAt = Date.now();
  }

  function clone(value) {
    if (value === undefined || value === null) return value;
    try {
      return structuredClone(value);
    } catch {
      return JSON.parse(JSON.stringify(value));
    }
  }

  function setActiveWindow(win) {
    activeWindow = win ? { hwnd: win.hwnd, title: win.title || "", processName: win.processName || "" } : null;
    touch();
  }

  function setActiveTab(tab) {
    activeTab = tab ? { id: tab.id, index: tab.index, title: tab.title || "", url: tab.url || "" } : null;
    if (activeTab && /\.pdf(?:$|[?#])/i.test(`${activeTab.url} ${activeTab.title}`)) {
      activeDocument = {
        kind: "pdf",
        title: activeTab.title || "",
        url: activeTab.url || "",
        tabId: activeTab.id
      };
    }
    touch();
  }

  function setDocument(doc) {
    activeDocument = doc ? clone(doc) : null;
    touch();
  }

  function setTabs(list) {
    tabs = Array.isArray(list) ? list.slice(0, 30).map((item) => clone(item)) : [];
    touch();
  }

  function setLastQuery(query) {
    lastQuery = typeof query === "string" ? query.trim().slice(0, 200) : "";
    touch();
  }

  function setMedia(next) {
    media = next ? clone(next) : null;
    touch();
  }

  function setSearchResults(results) {
    searchResults = Array.isArray(results) ? results.slice(0, 10).map((item) => clone(item)) : [];
    touch();
  }

  function setAnnotations(list) {
    annotations = Array.isArray(list) ? list.map((item) => clone(item)) : [];
    touch();
  }

  function pushAction(entry) {
    if (!entry || typeof entry !== "object") return;
    recentActions.push({
      at: Date.now(),
      tool: String(entry.tool || ""),
      target: String(entry.target || entry.summary || "").slice(0, 160),
      ok: entry.ok !== false,
      verified: entry.verified !== false
    });
    if (recentActions.length > 24) recentActions = recentActions.slice(-24);
    touch();
  }

  function pushFocus(name) {
    if (typeof name !== "string" || !name.trim()) return;
    const clean = name.trim().slice(0, 80);
    focusStack = focusStack.filter((item) => item !== clean);
    focusStack.push(clean);
    if (focusStack.length > 12) focusStack = focusStack.slice(-12);
    touch();
  }

  function popFocus() {
    return focusStack.pop();
  }

  function reset() {
    activeWindow = null;
    activeTab = null;
    activeDocument = null;
    media = null;
    tabs = [];
    searchResults = [];
    lastQuery = "";
    annotations = [];
    recentActions = [];
    focusStack = [];
    touch();
  }

  function getState() {
    return {
      activeWindow: clone(activeWindow),
      activeTab: clone(activeTab),
      activeDocument: clone(activeDocument),
      media: clone(media),
      tabs: clone(tabs),
      searchResults: clone(searchResults),
      lastQuery,
      annotations: clone(annotations),
      recentActions: clone(recentActions),
      focusStack: [...focusStack],
      updatedAt
    };
  }

  function resolveReference(text) {
    if (typeof text !== "string" || !text.trim()) return null;
    const folded = foldTr(text);

    if (/\b(hepsi|hepsini|tumu|tumunu|tum|butun|butununu|tamamini|her birini)\b/.test(folded)) {
      return { kind: "all" };
    }
    if (/\b(bunu|sunu|onu|bunlari|sunlari|onlari)\b/.test(folded)) {
      const last = recentActions[recentActions.length - 1];
      return { kind: "current", target: last?.target || activeTab?.title || activeWindow?.title || "" };
    }
    const numbered = folded.match(/^(\d{1,2})\s*numarali\b/);
    if (numbered) {
      return { kind: "item", index: Number(numbered[1]) };
    }
    const ordinalMatch = folded.match(/^(ilk|birinci|ikinci|ucuncu|dorduncu|besinci|altinci|yedinci|sekizinci|dokuzuncu|onuncu|sonuncu|son)(?:ye|ya|e|a)?(?![a-z])/);
    if (ordinalMatch) {
      const key = ordinalMatch[1];
      if (key === "sonuncu" || key === "son") {
        if (/\b(?:sonuc|video|shorts|link|baglanti)/.test(folded)) {
          if (searchResults.length === 0) return { kind: "result", index: -1, missing: true };
          return { kind: "result", index: searchResults.length - 1, item: clone(searchResults[searchResults.length - 1]) };
        }
        return { kind: "ordinal", last: true };
      }
      const index = parseOrdinal(key);
      if (/\b(?:sonuc|video|shorts|link|baglanti)/.test(folded)) {
        if (searchResults.length === 0) return { kind: "result", index: -1, missing: true };
        if (index < 1 || index > searchResults.length) return { kind: "result", index: -1, missing: true };
        return { kind: "result", index, item: clone(searchResults[index - 1]) };
      }
      return { kind: "ordinal", index };
    }
    // "birincisi", "ikincisi", "ucuncusu" gibi si ekli ifadeler
    const ordinalSiMatch = folded.match(/^(ilk|birinci|ikinci|ucuncu|dorduncu|besinci|altinci|yedinci|sekizinci|dokuzuncu|onuncu|sonuncu)si\b/);
    if (ordinalSiMatch) {
      const index = parseOrdinal(ordinalSiMatch[1]);
      if (/\bsonuc/.test(folded)) {
        if (searchResults.length === 0 || !Number.isInteger(index) || index < 1 || index > searchResults.length) return { kind: "result", index: -1, missing: true };
        return { kind: "result", index, item: clone(searchResults[index - 1]) };
      }
      return { kind: "ordinal", index };
    }
    if (/^sonuc(u)?\b/.test(folded)) {
      if (searchResults.length === 0) return { kind: "result", index: -1, missing: true };
      return { kind: "result", index: searchResults.length - 1, item: clone(searchResults[searchResults.length - 1]) };
    }
    const minuteMatch = folded.match(/(\d{1,3})\s*(?:\.\s*)?(?:dakika|dk)/) || folded.match(/\b(?:dakika|dk)\s*(\d{1,3})/);
    if (minuteMatch) {
      const minutes = Number(minuteMatch[1]);
      if (Number.isFinite(minutes)) {
        const rest = folded.slice(minuteMatch.index + minuteMatch[0].length);
        const secMatch = rest.match(/^\s*(\d{1,2})\s*(?:saniye|sn)?/);
        const extraSeconds = secMatch && Number(secMatch[1]) < 60 ? Number(secMatch[1]) : 0;
        return { kind: "time", seconds: minutes * 60 + extraSeconds };
      }
    }
    const timeSec = folded.match(/(\d{1,4})\s*(?:saniye|sn)/);
    if (timeSec) return { kind: "time", seconds: Number(timeSec[1]) };
    const annotationNum = folded.match(/(\d{1,2})(?:\.|\s+)?\s*(?:numarali|nolu)?\s*(?:isaret|not|etiket|cizim|kalp|kalb|ok|kutu|kare|dikdortgen|ucgen|daire)[a-z]*/);
    if (annotationNum) return { kind: "annotation", index: Number(annotationNum[1]) };
    return null;
  }

  return {
    getState,
    popFocus,
    pushAction,
    pushFocus,
    reset,
    resolveReference,
    setActiveTab,
    setActiveWindow,
    setAnnotations,
    setDocument,
    setLastQuery,
    setMedia,
    setSearchResults,
    setTabs
  };
}

module.exports = { createSessionContext };
