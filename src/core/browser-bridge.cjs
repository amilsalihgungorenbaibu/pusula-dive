const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const DEFAULT_PORT = 47653;
const DEFAULT_POLL_WAIT_MS = 15_000;
const EXTENSION_CONNECTED_WINDOW_MS = 35_000;
const MAX_BODY_BYTES = 128 * 1024;

function resolveExtensionPath() {
  const candidates = [
    path.join(__dirname, "../../extensions/pusula-browser"),
    typeof process.resourcesPath === "string" && process.resourcesPath
      ? path.join(process.resourcesPath, "extensions", "pusula-browser")
      : ""
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "manifest.json"))) return candidate;
  }
  return candidates[0];
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("İstek gövdesi çok büyük."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Geçersiz JSON gövdesi."));
      }
    });
    req.on("error", reject);
  });
}

function loadOrCreateBridgeToken(filePath) {
  if (typeof filePath === "string" && filePath) {
    try {
      const existing = fs.readFileSync(filePath, "utf8").trim();
      if (/^[a-f0-9]{24,128}$/i.test(existing)) return existing;
    } catch {}
  }
  const generated = crypto.randomBytes(18).toString("hex");
  if (typeof filePath === "string" && filePath) {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, generated, { encoding: "utf8", mode: 0o600 });
    } catch {}
  }
  return generated;
}

function createBrowserBridge({
  port = DEFAULT_PORT,
  token: initialToken,
  tokenFile = "",
  host = "127.0.0.1",
  pollWaitMs = DEFAULT_POLL_WAIT_MS,
  defaultTimeoutMs = 9_000
} = {}) {
  let token = typeof initialToken === "string" && initialToken.trim()
    ? initialToken.trim()
    : loadOrCreateBridgeToken(tokenFile);
  const emitter = new EventEmitter();
  let server;
  let listeningPort = 0;
  let extensionVersion = "";
  let lastSeenAt = 0;
  let activePolls = 0;
  let nextCommandId = 1;
  const commandQueue = [];
  const pending = new Map();
  const waiters = new Set();

  function tokenFromRequest(req) {
    const header = req.headers["x-pusula-token"];
    if (typeof header === "string" && header) return header;
    const auth = req.headers.authorization;
    if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) return auth.slice(7);
    return "";
  }

  function isValidToken(value) {
    if (typeof value !== "string" || !value || !token) return false;
    const a = Buffer.from(value);
    const b = Buffer.from(token);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  function isConnected() {
    return activePolls > 0 || (lastSeenAt > 0 && Date.now() - lastSeenAt < EXTENSION_CONNECTED_WINDOW_MS);
  }

  function getStatus() {
    return {
      connected: isConnected(),
      extensionVersion: extensionVersion || null,
      lastSeenAt: lastSeenAt || null,
      pendingCommands: pending.size + commandQueue.length,
      port: listeningPort,
      extensionPath: resolveExtensionPath()
    };
  }

  function touchExtension(version) {
    const wasConnected = isConnected();
    lastSeenAt = Date.now();
    if (typeof version === "string" && version.trim()) extensionVersion = version.trim().slice(0, 40);
    if (!wasConnected) emitter.emit("status", getStatus());
  }

  function deliverNextCommand() {
    while (commandQueue.length > 0 && waiters.size > 0) {
      const waiter = waiters.values().next().value;
      waiters.delete(waiter);
      const command = commandQueue.shift();
      waiter(command);
    }
  }

  function nextCommand(waitMs) {
    if (commandQueue.length > 0) return Promise.resolve(commandQueue.shift());
    return new Promise((resolve) => {
      let settled = false;
      const waiter = (command) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        waiters.delete(waiter);
        resolve(command);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        waiters.delete(waiter);
        resolve(null);
      }, waitMs);
      timer.unref?.();
      waiters.add(waiter);
    });
  }

  function sendJson(res, status, payload) {
    if (res.writableEnded) return;
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store"
    });
    res.end(body);
  }

  async function handleRequest(req, res) {
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "Cache-Control": "no-store" });
      res.end();
      return;
    }
    const url = new URL(req.url || "/", `http://${host}:${listeningPort || port}`);
    if (!isValidToken(tokenFromRequest(req))) {
      sendJson(res, 403, { ok: false, error: "Geçersiz köprü jetonu." });
      return;
    }
    if (url.pathname === "/hello") {
      let body;
      try {
        body = req.method === "POST" ? await readJsonBody(req) : {};
      } catch {
        sendJson(res, 400, { ok: false, error: "Geçersiz istek." });
        return;
      }
      touchExtension(body.version);
      sendJson(res, 200, { ok: true, port: listeningPort, pollMs: 2_000 });
      return;
    }
    if (url.pathname === "/poll") {
      touchExtension(extensionVersion);
      activePolls++;
      try {
        const wait = Math.max(100, Math.min(pollWaitMs, Number(url.searchParams.get("wait")) || pollWaitMs));
        const command = await nextCommand(wait);
        if (command) touchExtension(extensionVersion);
        sendJson(res, 200, command
          ? { ok: true, command: command.command, args: command.args, id: command.id }
          : { ok: true, id: null });
      } finally {
        activePolls = Math.max(0, activePolls - 1);
        lastSeenAt = Date.now();
      }
      return;
    }
    if (url.pathname === "/result" && req.method === "POST") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error.message });
        return;
      }
      touchExtension(body.version);
      const entry = pending.get(body.id);
      if (!entry) {
        sendJson(res, 404, { ok: false, error: "Bilinmeyen veya süresi dolmuş komut." });
        return;
      }
      pending.delete(body.id);
      clearTimeout(entry.timer);
      if (body.ok === false) {
        entry.reject(new Error(String(body.error || "Tarayıcı komutu başarısız oldu.")));
      } else {
        entry.resolve(body.result ?? {});
      }
      sendJson(res, 200, { ok: true });
      return;
    }
    if (url.pathname === "/status") {
      sendJson(res, 200, { ok: true, ...getStatus() });
      return;
    }
    sendJson(res, 404, { ok: false, error: "Bilinmeyen köprü yolu." });
  }

  function start() {
    if (server) return Promise.resolve({ port: listeningPort, token });
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        void handleRequest(req, res).catch((error) => {
          try {
            sendJson(res, 500, { ok: false, error: error?.message || "Köprü hatası." });
          } catch {}
        });
      });
      srv.on("error", (error) => {
        if (listeningPort === 0) {
          srv.close();
          reject(error);
        }
      });
      srv.listen(port, host, () => {
        server = srv;
        listeningPort = srv.address().port;
        resolve({ port: listeningPort, token, host });
      });
    });
  }

  function stop() {
    return new Promise((resolve) => {
      for (const waiter of waiters) {
        try { waiter(null); } catch {}
      }
      waiters.clear();
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("Tarayıcı köprüsü kapatıldı."));
      }
      pending.clear();
      commandQueue.length = 0;
      if (!server) {
        resolve();
        return;
      }
      const srv = server;
      server = undefined;
      listeningPort = 0;
      activePolls = 0;
      lastSeenAt = 0;
      try { srv.close(() => resolve()); } catch { resolve(); }
      setTimeout(resolve, 300).unref?.();
    });
  }

  function execute(command, args = {}, { timeoutMs = defaultTimeoutMs } = {}) {
    if (typeof command !== "string" || !command) {
      return Promise.reject(new Error("Tarayıcı komutu belirtilmedi."));
    }
    if (!isConnected()) {
      return Promise.reject(new Error("Tarayıcı eklentisi bağlı değil. Pusula Dive Tarayıcı Eklentisi'ni kurup jetonla eşleştir."));
    }
    const id = nextCommandId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        const qIdx = commandQueue.findIndex((item) => item.id === id);
        if (qIdx >= 0) commandQueue.splice(qIdx, 1);
        reject(new Error("Tarayıcı eklentisi komutu zamanında yanıtlamadı."));
      }, Math.max(500, timeoutMs));
      timer.unref?.();
      pending.set(id, { resolve, reject, timer, command });
      commandQueue.push({ id, command, args: args && typeof args === "object" ? args : {} });
      deliverNextCommand();
    });
  }

  function rotateToken() {
    token = crypto.randomBytes(18).toString("hex");
    if (typeof tokenFile === "string" && tokenFile) {
      try {
        fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
        fs.writeFileSync(tokenFile, token, { encoding: "utf8", mode: 0o600 });
      } catch {}
    }
    lastSeenAt = 0;
    emitter.emit("status", getStatus());
    return token;
  }

  return {
    execute,
    getStatus,
    getPort: () => listeningPort,
    getToken: () => token,
    isConnected,
    on: (event, listener) => emitter.on(event, listener),
    off: (event, listener) => emitter.off(event, listener),
    rotateToken,
    start,
    stop
  };
}

module.exports = {
  DEFAULT_PORT,
  createBrowserBridge,
  loadOrCreateBridgeToken,
  resolveExtensionPath
};
