const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const readline = require("node:readline");
const { version: PKG_VERSION } = require("../../package.json");
const { redactOutput } = require("./shell-runner.cjs");

const SERVER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
const MAX_SERVERS = 16;
const MAX_RESULT_CHARS = 8000;

const MCP_PRESETS = Object.freeze([
  Object.freeze({
    id: "word",
    category: "ofis",
    name: "Microsoft Word (DOCX)",
    command: "uvx",
    args: ["--from", "office-word-mcp-server", "word_mcp_server"],
    description: "Word belgeleri oluşturma, düzenleme, başlık/tablo ve biçimlendirme işlemleri (Python/uv gerekir).",
    setupNote: "Gerekli: uv (uvx). Belgeleri doğrudan okur ve düzenler."
  }),
  Object.freeze({
    id: "excel",
    category: "ofis",
    name: "Microsoft Excel (XLSX)",
    command: "uvx",
    args: ["excel-mcp-server", "stdio"],
    description: "Excel çalışma kitapları, formül değerlendirme, tablo ve grafik otomasyonu (openpyxl tabanlı).",
    setupNote: "Gerekli: uv (uvx). Excel kurulu olmasa da dosya üzerinde çalışır."
  }),
  Object.freeze({
    id: "powerpoint",
    category: "ofis",
    name: "Microsoft PowerPoint (PPTX)",
    command: "uvx",
    args: ["office-powerpoint-mcp-server"],
    description: "Sunum slaytı oluşturma, metin, görsel ve düzen ekleme şablonu (komutu yerel kurulumuna göre düzenleyebilirsin).",
    setupNote: "Kurulu PowerPoint MCP paket adını düzenleyerek bağlayabilirsin."
  }),
  Object.freeze({
    id: "photoshop",
    category: "adobe",
    name: "Adobe Photoshop",
    command: "npx",
    args: ["-y", "@alisaitteke/photoshop-mcp"],
    description: "Katman, metin, renk, efekt ve eylem otomasyonu için Photoshop MCP köprüsü.",
    setupNote: "Gerekli: Node.js/npx ve açık Adobe Photoshop. Alternatif: uvx photoshop-mcp-server."
  }),
  Object.freeze({
    id: "adobe-suite",
    category: "adobe",
    name: "Adobe Creative Suite",
    command: "npx",
    args: ["-y", "@ajsmonty/adobe-mcp"],
    description: "Photoshop, Illustrator, Premiere Pro ve After Effects için birleşik ExtendScript/CEP MCP köprüsü.",
    setupNote: "İlgili Adobe uygulamasında CEP/betik köprüsünün etkin olması gerekir."
  }),
  Object.freeze({
    id: "after-effects",
    category: "adobe",
    name: "Adobe After Effects",
    command: "npx",
    args: ["-y", "after-effects-mcp"],
    description: "Kompozisyon, katman, anahtar kare (keyframe) ve animasyon otomasyonu şablonu.",
    setupNote: "Komutu yerel after-effects-mcp kurulum yoluna göre düzenleyebilirsin."
  }),
  Object.freeze({
    id: "vectorcraft",
    category: "artcraft",
    name: "ArtCraft VectorCraft",
    command: "vectorcraft-cli",
    args: ["mcp", "--connect", "127.0.0.1:7979"],
    description: "Açık kaynak ArtCraft vektör çizim uygulaması için canlı yerel MCP bağlantısı.",
    setupNote: "VectorCraft açıkken yerel MCP portunu (varsayılan 7979) veya CLI yolunu ayarla."
  }),
  Object.freeze({
    id: "photocraft",
    category: "artcraft",
    name: "ArtCraft PhotoCraft",
    command: "photocraft-cli",
    args: ["mcp", "--connect", "127.0.0.1:7980"],
    description: "ArtCraft fotoğraf düzenleyici için katman, pozlama ve filtre odaklı yerel MCP bağlantısı.",
    setupNote: "PhotoCraft uygulamasındaki gerçek CLI adı ve portu kullanacak şekilde düzenleyebilirsin."
  }),
  Object.freeze({
    id: "filmcraft",
    category: "artcraft",
    name: "ArtCraft FilmCraft",
    command: "filmcraft-cli",
    args: ["mcp", "--connect", "127.0.0.1:7981"],
    description: "ArtCraft video kurgu uygulaması için zaman çizelgesi ve klip kontrol MCP bağlantısı.",
    setupNote: "FilmCraft uygulamasındaki gerçek CLI adı ve portu kullanacak şekilde düzenleyebilirsin."
  }),
  Object.freeze({
    id: "blender",
    category: "3d",
    name: "Blender 3D (blender-mcp)",
    command: "uvx",
    args: ["blender-mcp"],
    description: "Blender sahneleri, 3D modelleme, bpy Python betikleri ve Cycles render kontrolü.",
    setupNote: "Gerekli: uv (uvx) ve Blender içinde blender-mcp eklentisi."
  }),
  Object.freeze({
    id: "playwright",
    category: "tarayici",
    name: "Playwright Tarayıcı",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest"],
    description: "Derin DOM tabanlı web sayfası, tıklama ve form otomasyonu.",
    setupNote: "Gerekli: Node.js/npx."
  })
]);

function validateServerConfig(entry) {
  if (!entry || typeof entry !== "object") throw new Error("MCP sunucu kaydı geçersiz.");
  const id = String(entry.id || "").trim();
  const name = String(entry.name || id).trim().slice(0, 80);
  const command = String(entry.command || "").trim();
  if (!SERVER_ID_RE.test(id)) throw new Error(`MCP sunucu kimliği geçersiz: ${id}`);
  if (!command || command.length > 260 || /[\u0000\r\n]/.test(command)) {
    throw new Error(`MCP sunucu komutu geçersiz (${id}).`);
  }
  const args = Array.isArray(entry.args)
    ? entry.args.map((a) => String(a)).filter((a) => !/[\u0000\r\n]/.test(a)).slice(0, 32)
    : [];
  const env = {};
  if (entry.env && typeof entry.env === "object" && !Array.isArray(entry.env)) {
    for (const [k, v] of Object.entries(entry.env)) {
      if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) && typeof v === "string" && v.length <= 2048) {
        env[k] = v;
      }
    }
  }
  const category = typeof entry.category === "string" ? entry.category.trim().slice(0, 32) : "";
  const description = typeof entry.description === "string" ? entry.description.trim().slice(0, 240) : "";
  return {
    id,
    name: name || id,
    command,
    args,
    env,
    enabled: entry.enabled !== false,
    ...(category ? { category } : {}),
    ...(description ? { description } : {})
  };
}

function createMcpClientManager({ configPath, spawnImpl = spawn } = {}) {
  let configs = [];
  let loaded = false;
  const connections = new Map();

  async function loadConfig() {
    if (loaded) return configs;
    if (configPath) {
      try {
        const raw = await fs.readFile(configPath, "utf8");
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed?.servers) ? parsed.servers : (Array.isArray(parsed) ? parsed : []);
        configs = list.slice(0, MAX_SERVERS).map((item) => {
          try {
            return validateServerConfig(item);
          } catch {
            return null;
          }
        }).filter(Boolean);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        configs = [];
      }
    }
    loaded = true;
    return configs;
  }

  async function saveConfig(nextServers) {
    const list = Array.isArray(nextServers) ? nextServers : [];
    if (list.length > MAX_SERVERS) throw new Error(`En fazla ${MAX_SERVERS} MCP sunucusu eklenebilir.`);
    const seen = new Set();
    const clean = [];
    for (const item of list) {
      const validated = validateServerConfig(item);
      if (seen.has(validated.id)) throw new Error(`Yinelenen MCP sunucu kimliği: ${validated.id}`);
      seen.add(validated.id);
      clean.push(validated);
    }
    configs = clean;
    loaded = true;
    if (configPath) {
      await fs.mkdir(path.dirname(configPath), { recursive: true });
      const tmp = `${configPath}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(tmp, JSON.stringify({ servers: configs }, null, 2), { encoding: "utf8", mode: 0o600, flag: "wx" });
        await fs.rename(tmp, configPath);
      } catch (error) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw error;
      }
    }
    for (const id of [...connections.keys()]) {
      const cfg = configs.find((c) => c.id === id);
      if (!cfg || !cfg.enabled) await disconnectServer(id);
    }
    return configs;
  }

  function disconnectServer(id) {
    const conn = connections.get(id);
    if (!conn) return Promise.resolve({ disconnected: false });
    connections.delete(id);
    for (const [, p] of conn.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(`MCP sunucusu bağlantısı kapatıldı (${id}).`));
    }
    conn.pending.clear();
    try { conn.rl?.close(); } catch {}
    try {
      if (conn.child && !conn.child.killed) conn.child.kill();
    } catch {}
    return Promise.resolve({ disconnected: true, id });
  }

  async function disconnectAll() {
    for (const id of [...connections.keys()]) {
      await disconnectServer(id);
    }
  }

  function sendRpc(conn, method, params, timeoutMs = 15_000) {
    const id = ++conn.nextId;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }) + "\n";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        conn.pending.delete(id);
        reject(new Error(`MCP sunucusu yanıt vermedi (${conn.id}:${method}).`));
      }, timeoutMs);
      conn.pending.set(id, { resolve, reject, timer });
      try {
        conn.child.stdin.write(payload, "utf8");
      } catch (error) {
        clearTimeout(timer);
        conn.pending.delete(id);
        reject(error);
      }
    });
  }

  function sendNotification(conn, method, params = {}) {
    try {
      conn.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n", "utf8");
    } catch {}
  }

  async function connectServer(id) {
    await loadConfig();
    const cfg = configs.find((c) => c.id === id);
    if (!cfg) throw new Error(`MCP sunucusu bulunamadı: ${id}`);
    if (connections.has(id)) {
      const existing = connections.get(id);
      return { connected: true, id, name: cfg.name, tools: existing.tools };
    }

    const child = spawnImpl(cfg.command, cfg.args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...cfg.env }
    });

    const conn = {
      id: cfg.id,
      name: cfg.name,
      child,
      rl: undefined,
      nextId: 0,
      pending: new Map(),
      tools: [],
      lastError: ""
    };

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    conn.rl = rl;
    rl.on("line", (line) => {
      if (!line.trim()) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.id === undefined || !conn.pending.has(msg.id)) return;
      const entry = conn.pending.get(msg.id);
      conn.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(msg.error.message || `MCP hatası (${msg.error.code || "?"})`));
      else entry.resolve(msg.result);
    });

    child.stderr?.on("data", (chunk) => {
      const text = String(chunk || "").trim();
      if (text) conn.lastError = text.slice(-240);
    });

    child.once("error", (error) => {
      conn.lastError = error.message;
      void disconnectServer(id);
    });

    child.once("exit", () => {
      void disconnectServer(id);
    });

    connections.set(id, conn);

    try {
      await sendRpc(conn, "initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "pusula-dive-desktop", version: PKG_VERSION }
      }, 12_000);
      sendNotification(conn, "notifications/initialized", {});
      const listRes = await sendRpc(conn, "tools/list", {}, 12_000);
      conn.tools = Array.isArray(listRes?.tools)
        ? listRes.tools.map((t) => ({
          server: cfg.id,
          name: String(t.name || ""),
          description: String(t.description || "").slice(0, 260),
          inputSchema: t.inputSchema || { type: "object", properties: {} }
        })).filter((t) => t.name)
        : [];
      return { connected: true, id: cfg.id, name: cfg.name, tools: conn.tools };
    } catch (error) {
      await disconnectServer(id);
      throw error;
    }
  }

  async function connectEnabled() {
    await loadConfig();
    const results = [];
    for (const cfg of configs) {
      if (!cfg.enabled) continue;
      try {
        results.push(await connectServer(cfg.id));
      } catch (error) {
        results.push({ connected: false, id: cfg.id, name: cfg.name, error: error.message });
      }
    }
    return results;
  }

  async function listServers() {
    await loadConfig();
    return configs.map((cfg) => {
      const conn = connections.get(cfg.id);
      return {
        ...cfg,
        connected: Boolean(conn),
        toolCount: conn ? conn.tools.length : 0,
        lastError: conn?.lastError || ""
      };
    });
  }

  async function listTools(serverId) {
    await loadConfig();
    const out = [];
    for (const cfg of configs) {
      if (serverId && cfg.id !== serverId) continue;
      if (!cfg.enabled) continue;
      if (!connections.has(cfg.id)) {
        try {
          await connectServer(cfg.id);
        } catch {
          continue;
        }
      }
      const conn = connections.get(cfg.id);
      if (conn) out.push(...conn.tools);
    }
    return out;
  }

  async function callTool(serverId, toolName, args = {}, { timeoutMs = 30_000, secrets = [] } = {}) {
    await loadConfig();
    const cfg = configs.find((c) => c.id === serverId);
    if (!cfg || !cfg.enabled) {
      throw new Error(`Etkin MCP sunucusu bulunamadı: ${serverId}`);
    }
    if (!connections.has(serverId)) {
      await connectServer(serverId);
    }
    const conn = connections.get(serverId);
    if (!conn) throw new Error(`MCP sunucusuna bağlanılamadı: ${serverId}`);
    const result = await sendRpc(conn, "tools/call", {
      name: toolName,
      arguments: args && typeof args === "object" ? args : {}
    }, timeoutMs);

    const blocks = Array.isArray(result?.content) ? result.content : [];
    const textParts = blocks
      .filter((b) => b?.type === "text" && typeof b.text === "string")
      .map((b) => redactOutput(b.text, secrets));
    const joined = textParts.join("\n").slice(0, MAX_RESULT_CHARS);
    const images = blocks
      .filter((b) => b?.type === "image" && typeof b.data === "string" && b.data.length > 0)
      .slice(0, 1)
      .map((b) => ({ data: b.data, mimeType: b.mimeType || "image/png" }));

    return {
      ok: result?.isError !== true,
      server: serverId,
      tool: toolName,
      text: joined || (result?.isError ? "MCP aracı hata döndürdü." : "Tamamlandı."),
      ...(images.length > 0 ? { images } : {})
    };
  }

  async function hasEnabledServers() {
    await loadConfig();
    return configs.some((c) => c.enabled);
  }

  return Object.freeze({
    loadConfig,
    saveConfig,
    listServers,
    connectServer,
    disconnectServer,
    disconnectAll,
    connectEnabled,
    listTools,
    callTool,
    hasEnabledServers
  });
}

module.exports = {
  MCP_PRESETS,
  createMcpClientManager,
  validateServerConfig
};
