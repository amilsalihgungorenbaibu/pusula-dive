const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { redactOutput } = require("./shell-runner.cjs");

const MAX_READ_CHARS = 12_000;
const MAX_WRITE_CHARS = 30_000;
const MAX_LIST_ITEMS = 80;
const MAX_SEARCH_RESULTS = 40;
const MAX_SEARCH_DEPTH = 4;

const BLOCKED_PATH_PATTERN = /(?:gemini-api-key\.bin|planner-api-key\.bin|\.ssh[/\\]id_|credentials\.json|\.env(?:\.[^/\\]+)?$|ntuser\.dat|sam$)/i;

const FOLDER_ALIASES = Object.freeze({
  "~": () => os.homedir(),
  home: () => os.homedir(),
  ev: () => os.homedir(),
  desktop: () => path.join(os.homedir(), "Desktop"),
  "masaüstü": () => path.join(os.homedir(), "Desktop"),
  masaustu: () => path.join(os.homedir(), "Desktop"),
  downloads: () => path.join(os.homedir(), "Downloads"),
  indirilenler: () => path.join(os.homedir(), "Downloads"),
  documents: () => path.join(os.homedir(), "Documents"),
  belgeler: () => path.join(os.homedir(), "Documents"),
  pictures: () => path.join(os.homedir(), "Pictures"),
  resimler: () => path.join(os.homedir(), "Pictures"),
  videos: () => path.join(os.homedir(), "Videos"),
  videolar: () => path.join(os.homedir(), "Videos"),
  music: () => path.join(os.homedir(), "Music"),
  "müzik": () => path.join(os.homedir(), "Music"),
  muzik: () => path.join(os.homedir(), "Music")
});

function foldTr(text) {
  return String(text || "")
    .normalize("NFKC")
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .replace(/ö/g, "o")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ç/g, "c")
    .replace(/ğ/g, "g");
}

function resolveUserPath(rawPath) {
  if (typeof rawPath !== "string" || !rawPath.trim() || /\u0000/.test(rawPath)) {
    throw new Error("Geçerli bir dosya veya klasör yolu gerekli.");
  }
  let input = rawPath.trim();
  const key = input.toLocaleLowerCase("tr-TR");
  if (Object.hasOwn(FOLDER_ALIASES, key)) {
    input = FOLDER_ALIASES[key]();
  } else if (input.startsWith("~/") || input.startsWith("~\\")) {
    input = path.join(os.homedir(), input.slice(2));
  }
  const resolved = path.resolve(input);
  if (BLOCKED_PATH_PATTERN.test(resolved)) {
    throw new Error("Güvenlik nedeniyle bu hassas dosyaya erişim engellendi.");
  }
  return resolved;
}

async function searchRecursive(dir, foldedQuery, depth, results, maxResults) {
  if (depth > MAX_SEARCH_DEPTH || results.length >= maxResults) return;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (results.length >= maxResults) return;
    const name = entry.name;
    if (name === "node_modules" || name === ".git" || name === "$Recycle.Bin" || name === "System Volume Information") {
      continue;
    }
    const full = path.join(dir, name);
    if (BLOCKED_PATH_PATTERN.test(full)) continue;
    if (foldTr(name).includes(foldedQuery)) {
      results.push({
        name,
        path: full,
        type: entry.isDirectory() ? "dir" : "file"
      });
    }
    if (entry.isDirectory() && depth < MAX_SEARCH_DEPTH) {
      await searchRecursive(full, foldedQuery, depth + 1, results, maxResults);
    }
  }
}

async function executeFileAction(
  { action, path: rawPath, content, query, maxResults },
  { openPath, trashItem, secrets = [] } = {}
) {
  const targetPath = resolveUserPath(rawPath || "~");

  if (action === "list") {
    const entries = await fs.readdir(targetPath, { withFileTypes: true });
    const items = [];
    for (const entry of entries.slice(0, MAX_LIST_ITEMS)) {
      const full = path.join(targetPath, entry.name);
      let size = 0;
      let mtimeMs = 0;
      try {
        const st = await fs.stat(full);
        size = st.size;
        mtimeMs = Math.round(st.mtimeMs);
      } catch {}
      items.push({
        name: entry.name,
        type: entry.isDirectory() ? "dir" : "file",
        size,
        mtimeMs
      });
    }
    items.sort((a, b) => (a.type !== b.type ? (a.type === "dir" ? -1 : 1) : b.mtimeMs - a.mtimeMs));
    return { path: targetPath, total: entries.length, count: items.length, items };
  }

  if (action === "info") {
    const st = await fs.stat(targetPath);
    return {
      path: targetPath,
      type: st.isDirectory() ? "dir" : "file",
      size: st.size,
      mtime: st.mtime.toISOString()
    };
  }

  if (action === "read") {
    const st = await fs.stat(targetPath);
    if (st.isDirectory()) throw new Error("Bu yol bir klasör; okumak için dosya yolu ver.");
    const raw = await fs.readFile(targetPath, "utf8");
    const clean = redactOutput(raw, secrets);
    const truncated = clean.length > MAX_READ_CHARS;
    return {
      path: targetPath,
      size: st.size,
      truncated,
      content: truncated ? clean.slice(0, MAX_READ_CHARS) : clean
    };
  }

  if (action === "write" || action === "append") {
    if (typeof content !== "string" || content.length > MAX_WRITE_CHARS) {
      throw new Error("Yazılacak içerik geçersiz veya fazla uzun.");
    }
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    if (action === "append") await fs.appendFile(targetPath, content, "utf8");
    else await fs.writeFile(targetPath, content, "utf8");
    return { path: targetPath, action, bytes: Buffer.byteLength(content, "utf8"), ok: true };
  }

  if (action === "search") {
    if (typeof query !== "string" || !query.trim()) {
      throw new Error("Dosya araması için query gerekli.");
    }
    const limit = Math.min(MAX_SEARCH_RESULTS, Math.max(1, Number(maxResults) || 20));
    const results = [];
    await searchRecursive(targetPath, foldTr(query.trim()), 0, results, limit);
    return { root: targetPath, query: query.trim(), count: results.length, results };
  }

  if (action === "open") {
    await fs.access(targetPath);
    if (typeof openPath !== "function") throw new Error("Dosya açma bileşeni kullanılamıyor.");
    const err = await openPath(targetPath);
    if (err) throw new Error(`Dosya açılamadı: ${err}`);
    return { path: targetPath, opened: true };
  }

  if (action === "trash") {
    await fs.access(targetPath);
    if (typeof trashItem !== "function") throw new Error("Geri dönüşüm kutusuna taşıma kullanılamıyor.");
    await trashItem(targetPath);
    return { path: targetPath, trashed: true };
  }

  throw new Error("Desteklenmeyen dosya eylemi.");
}

module.exports = {
  MAX_READ_CHARS,
  MAX_WRITE_CHARS,
  executeFileAction,
  resolveUserPath
};
