const fs = require("node:fs/promises");
const path = require("node:path");
const { redactOutput } = require("./shell-runner.cjs");

const MAX_FACTS = 40;
const MAX_RECENT = 25;
const MAX_VALUE_LEN = 300;
const MAX_KEY_LEN = 64;

const DEFAULT_PREFERENCES = Object.freeze({
  plannerProvider: "none",
  plannerModel: "",
  plannerBaseUrl: "",
  executionMode: "background",
  voiceOutputEnabled: false,
  liveVoice: "Kore",
  microphoneId: "",
  screenSourceId: ""
});

function createContextMemory(filePath) {
  let data = { facts: {}, recent: [], preferences: { ...DEFAULT_PREFERENCES } };
  let loaded = false;
  let flushTimer;

  async function load() {
    if (loaded) return data;
    try {
      const raw = await fs.readFile(filePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        data = {
          facts: parsed.facts && typeof parsed.facts === "object" ? parsed.facts : {},
          recent: Array.isArray(parsed.recent) ? parsed.recent.slice(-MAX_RECENT) : [],
          preferences: {
            ...DEFAULT_PREFERENCES,
            ...(parsed.preferences && typeof parsed.preferences === "object" ? parsed.preferences : {})
          }
        };
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    loaded = true;
    return data;
  }

  async function save() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    await fs.rename(tmp, filePath);
  }

  function scheduleSave() {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = undefined;
      void save().catch(() => {});
    }, 5000);
    flushTimer.unref?.();
  }

  async function remember(key, value) {
    await load();
    if (typeof key !== "string" || !key.trim() || key.trim().length > MAX_KEY_LEN) {
      throw new Error("Hafıza anahtarı geçersiz.");
    }
    if (typeof value !== "string" || !value.trim() || value.trim().length > MAX_VALUE_LEN) {
      throw new Error("Hafıza değeri geçersiz.");
    }
    const cleanKey = key.trim();
    const cleanVal = redactOutput(value.trim());
    const keys = Object.keys(data.facts);
    if (!Object.hasOwn(data.facts, cleanKey) && keys.length >= MAX_FACTS) {
      delete data.facts[keys[0]];
    }
    data.facts[cleanKey] = { value: cleanVal, updatedAt: Date.now() };
    await save();
    return { saved: true, key: cleanKey, value: cleanVal };
  }

  async function forget(key) {
    await load();
    const cleanKey = String(key || "").trim();
    const existed = Object.hasOwn(data.facts, cleanKey);
    delete data.facts[cleanKey];
    if (existed) await save();
    return { forgotten: existed, key: cleanKey };
  }

  async function listFacts() {
    await load();
    return Object.entries(data.facts).map(([key, entry]) => ({
      key,
      value: entry.value,
      updatedAt: entry.updatedAt
    }));
  }

  async function recordRecent(entry) {
    await load();
    data.recent.push({
      at: Date.now(),
      tool: String(entry.tool || ""),
      summary: redactOutput(String(entry.summary || "").slice(0, 160))
    });
    if (data.recent.length > MAX_RECENT) {
      data.recent = data.recent.slice(-MAX_RECENT);
    }
    scheduleSave();
  }

  async function getRecent(limit = 8) {
    await load();
    const count = Math.max(1, Math.min(MAX_RECENT, Number(limit) || 8));
    return data.recent.slice(-count);
  }

  async function setPreferences(patch) {
    await load();
    data.preferences = { ...data.preferences, ...patch };
    await save();
    return data.preferences;
  }

  async function getPreferences() {
    await load();
    return { ...data.preferences };
  }

  async function clear() {
    await load();
    data = { facts: {}, recent: [], preferences: { ...data.preferences } };
    loaded = true;
    await save();
    return { cleared: true };
  }

  async function formatForSystemPrompt() {
    await load();
    const entries = Object.entries(data.facts);
    if (entries.length === 0) return "";
    const lines = entries.slice(-15).map(([k, v]) => `- ${k}: ${v.value}`);
    const block = `KULLANICI BAĞLAM HAFIZASI:\n${lines.join("\n")}`;
    return block.slice(0, 900);
  }

  return Object.freeze({
    load,
    save,
    remember,
    forget,
    listFacts,
    recordRecent,
    getRecent,
    setPreferences,
    getPreferences,
    clear,
    formatForSystemPrompt
  });
}

module.exports = { createContextMemory };
