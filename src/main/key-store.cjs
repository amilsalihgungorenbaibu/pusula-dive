const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { normalizeApiKey } = require("../core/session-config.cjs");

const KEY_FILE = "gemini-api-key.bin";
const PLANNER_KEY_FILE = "planner-api-key.bin";

function createKeyStore({
  app,
  safeStorage,
  getActiveApiKey = () => "",
  isSessionActive = () => false,
  stopSession = async () => {},
  setApiKeyAvailable = () => {}
}) {
  function keyPath(filename) {
    return path.join(app.getPath("userData"), filename);
  }

  async function isEncryptionAvailable() {
    return safeStorage.isAsyncEncryptionAvailable();
  }

  async function hasApiKey() {
    try {
      await fs.access(keyPath(KEY_FILE));
      setApiKeyAvailable(true);
      return true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      setApiKeyAvailable(false);
      return false;
    }
  }

  async function hasPlannerKey() {
    try {
      await fs.access(keyPath(PLANNER_KEY_FILE));
      return true;
    } catch {
      return false;
    }
  }

  async function writeEncryptedFile(filename, encrypted) {
    const directory = app.getPath("userData");
    await fs.mkdir(directory, { recursive: true });
    const target = path.join(directory, filename);
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, encrypted, { mode: 0o600, flag: "wx" });
      await fs.rename(temporary, target);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function writeEncryptedKey(encrypted) {
    return writeEncryptedFile(KEY_FILE, encrypted);
  }

  async function readApiKey() {
    if (!await safeStorage.isAsyncEncryptionAvailable()) {
      throw new Error("Windows güvenli şifreleme kullanılamıyor. API anahtarı kaydedilmedi.");
    }
    const encrypted = await fs.readFile(keyPath(KEY_FILE));
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(encrypted);
    const key = normalizeApiKey(result);
    if (shouldReEncrypt) {
      const updated = await safeStorage.encryptStringAsync(key);
      await writeEncryptedKey(updated);
    }
    return key;
  }

  async function readOptionalKey(filename) {
    try {
      if (!await safeStorage.isAsyncEncryptionAvailable()) return "";
      const encrypted = await fs.readFile(keyPath(filename));
      const { result } = await safeStorage.decryptStringAsync(encrypted);
      return normalizeApiKey(result);
    } catch {
      return "";
    }
  }

  async function persistApiKey(input) {
    const key = normalizeApiKey(input);
    if (!await safeStorage.isAsyncEncryptionAvailable()) {
      throw new Error("Windows güvenli şifreleme kullanılamıyor. API anahtarı kaydedilmedi.");
    }
    if (isSessionActive()) {
      await stopSession("API anahtarı değiştiği için görüşme kapatıldı.");
    }
    const encrypted = await safeStorage.encryptStringAsync(key);
    await writeEncryptedKey(encrypted);
    setApiKeyAvailable(true);
    return { hasApiKey: true };
  }

  async function removeApiKey() {
    if (isSessionActive()) {
      await stopSession("Kaydedilen anahtarı silmeden önce görüşme kapatıldı.");
    }
    await fs.rm(keyPath(KEY_FILE), { force: true });
    setApiKeyAvailable(false);
    return { hasApiKey: false };
  }

  async function savePlannerKey(rawKey) {
    if (!await safeStorage.isAsyncEncryptionAvailable()) {
      throw new Error("Güvenli şifreleme kullanılamıyor.");
    }
    const key = normalizeApiKey(rawKey);
    const enc = await safeStorage.encryptStringAsync(key);
    await writeEncryptedFile(PLANNER_KEY_FILE, enc);
  }

  async function removePlannerKey() {
    await fs.rm(keyPath(PLANNER_KEY_FILE), { force: true });
    return { hasPlannerKey: false };
  }

  function publicError(error, extraSecrets = []) {
    const raw = typeof error?.message === "string" ? error.message : "Bilinmeyen bir hata oluştu.";
    const activeApiKey = getActiveApiKey();
    let redacted = activeApiKey ? raw.split(activeApiKey).join("[gizli anahtar]") : raw;
    for (const secret of extraSecrets) {
      if (secret) redacted = redacted.split(secret).join("[gizli anahtar]");
    }
    return redacted
      .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[gizli anahtar]")
      .replace(/\bsk-[A-Za-z0-9_-]{20,}/g, "[gizli anahtar]");
  }

  return {
    hasApiKey,
    hasPlannerKey,
    isEncryptionAvailable,
    persistApiKey,
    publicError,
    readApiKey,
    readOptionalKey,
    removeApiKey,
    removePlannerKey,
    savePlannerKey,
    writeEncryptedFile,
    writeEncryptedKey
  };
}

module.exports = {
  KEY_FILE,
  PLANNER_KEY_FILE,
  createKeyStore
};
