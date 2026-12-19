const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { redactOutput } = require("./shell-runner.cjs");
const { foldTr, levenshteinSimilarity } = require("./tr-text.cjs");

const MAX_READ_CHARS = 12_000;
const MAX_WRITE_CHARS = 30_000;
const MAX_LIST_ITEMS = 80;
const MAX_SEARCH_RESULTS = 40;
const MAX_SEARCH_DEPTH = 4;

const BLOCKED_PATH_PATTERN = /(?:gemini-api-key\.bin|planner-api-key\.bin|browser-bridge-token|\.ssh[/\\]id_|credentials\.json|\.env(?:\.[^/\\]+)?$|ntuser\.dat|sam$)/i;

let knownFolders = {};

function normalizeKnownFolders(folders) {
  if (!folders || typeof folders !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(folders)) {
    if (typeof v !== "string" || !v.trim()) continue;
    const key = k.toLowerCase();
    if (["desktop", "documents", "downloads", "pictures", "videos", "music"].includes(key)) {
      out[key] = v.trim();
    }
  }
  return out;
}

function setKnownFolders(folders = {}) {
  knownFolders = normalizeKnownFolders(folders);
}

function getKnownFolders() {
  return { ...knownFolders };
}

function getKnownFolder(key, fallbackSubdir, overrideFolders) {
  const custom = overrideFolders ? normalizeKnownFolders(overrideFolders)[key] : undefined;
  return custom || knownFolders[key] || path.join(os.homedir(), fallbackSubdir);
}

const FOLDER_ALIASES = Object.freeze({
  "~": () => os.homedir(),
  home: () => os.homedir(),
  ev: () => os.homedir(),
  desktop: (kf) => getKnownFolder("desktop", "Desktop", kf),
  "masaüstü": (kf) => getKnownFolder("desktop", "Desktop", kf),
  masaustu: (kf) => getKnownFolder("desktop", "Desktop", kf),
  downloads: (kf) => getKnownFolder("downloads", "Downloads", kf),
  indirilenler: (kf) => getKnownFolder("downloads", "Downloads", kf),
  documents: (kf) => getKnownFolder("documents", "Documents", kf),
  belgeler: (kf) => getKnownFolder("documents", "Documents", kf),
  pictures: (kf) => getKnownFolder("pictures", "Pictures", kf),
  resimler: (kf) => getKnownFolder("pictures", "Pictures", kf),
  videos: (kf) => getKnownFolder("videos", "Videos", kf),
  videolar: (kf) => getKnownFolder("videos", "Videos", kf),
  music: (kf) => getKnownFolder("music", "Music", kf),
  "müzik": (kf) => getKnownFolder("music", "Music", kf),
  muzik: (kf) => getKnownFolder("music", "Music", kf)
});

function resolveUserPath(rawPath, { knownFolders: overrideFolders } = {}) {
  if (typeof rawPath !== "string" || !rawPath.trim() || /\u0000/.test(rawPath)) {
    throw new Error("Geçerli bir dosya veya klasör yolu gerekli.");
  }
  let input = rawPath.trim();
  const key = input.toLocaleLowerCase("tr-TR");
  if (Object.hasOwn(FOLDER_ALIASES, key)) {
    input = FOLDER_ALIASES[key](overrideFolders);
  } else if (input.startsWith("~/") || input.startsWith("~\\")) {
    input = path.join(os.homedir(), input.slice(2));
  } else {
    const slashIdx = input.search(/[/\\]/);
    if (slashIdx > 0) {
      const prefixKey = input.slice(0, slashIdx).toLocaleLowerCase("tr-TR");
      const rest = input.slice(slashIdx + 1).replace(/^[/\\]+/, "");
      if (Object.hasOwn(FOLDER_ALIASES, prefixKey)) {
        const baseDir = FOLDER_ALIASES[prefixKey](overrideFolders);
        input = rest ? path.join(baseDir, rest) : baseDir;
      }
    }
  }
  const resolved = path.resolve(input);
  if (BLOCKED_PATH_PATTERN.test(resolved)) {
    throw new Error("Güvenlik nedeniyle bu hassas dosyaya erişim engellendi.");
  }
  return resolved;
}

const EXT_ALIAS_MAP = Object.freeze({
  doj: [".docx", ".doc"],
  doc: [".docx", ".doc"],
  docx: [".docx", ".doc"],
  dokuman: [".docx", ".doc", ".odt", ".pdf"],
  belge: [".docx", ".doc", ".odt", ".pdf"],
  word: [".docx", ".doc"],
  pdf: [".pdf"],
  excel: [".xlsx", ".xls", ".csv"],
  xls: [".xlsx", ".xls"],
  xlsx: [".xlsx", ".xls"],
  ppt: [".pptx", ".ppt"],
  pptx: [".pptx", ".ppt"],
  sunum: [".pptx", ".ppt"],
  jpg: [".jpg", ".jpeg"],
  jpeg: [".jpeg", ".jpg"],
  png: [".png"]
});

function tokenizeFilename(name) {
  return foldTr(name)
    .replace(/\.[^.\s/\\]{1,8}$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function consonantSkeleton(text) {
  return foldTr(text).replace(/[^a-z0-9]/g, "").replace(/[aeiou]/g, "");
}

function isBareRelativePath(rawPath) {
  const trimmed = String(rawPath || "").trim();
  if (!trimmed || /^[a-zA-Z]:|^[/\\~]/.test(trimmed)) return false;
  const firstSeg = trimmed.split(/[/\\]/)[0].toLocaleLowerCase("tr-TR");
  return !Object.hasOwn(FOLDER_ALIASES, firstSeg);
}

async function resolveExistingPath(targetPath, { baseDirs = [], rawPath = "", knownFolders: overrideFolders } = {}) {
  try {
    await fs.access(targetPath);
    return targetPath;
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  const defaultDesktop = path.resolve(path.join(os.homedir(), "Desktop"));
  const resolvedDesktop = path.resolve(getKnownFolder("desktop", "Desktop", overrideFolders));
  const oneDriveDesktop = path.resolve(path.join(os.homedir(), "OneDrive", "Desktop"));
  const resolvedTargetLower = path.resolve(targetPath).toLowerCase();
  if (resolvedTargetLower === defaultDesktop.toLowerCase() || resolvedTargetLower === resolvedDesktop.toLowerCase()) {
    for (const altDesktop of [resolvedDesktop, oneDriveDesktop, defaultDesktop]) {
      if (altDesktop.toLowerCase() === resolvedTargetLower) continue;
      try {
        await fs.access(altDesktop);
        return altDesktop;
      } catch {}
    }
  }
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const candidateDirs = [dir];
  const seenDirs = new Set([path.resolve(dir).toLowerCase()]);
  const addCandDir = (cand) => {
    if (!cand) return;
    const resolved = path.resolve(cand);
    const key = resolved.toLowerCase();
    if (!seenDirs.has(key)) {
      seenDirs.add(key);
      candidateDirs.push(resolved);
    }
  };
  const resolvedDirLower = path.resolve(dir).toLowerCase();
  if (resolvedDirLower === defaultDesktop.toLowerCase() || resolvedDirLower === resolvedDesktop.toLowerCase()) {
    addCandDir(resolvedDesktop);
    addCandDir(oneDriveDesktop);
    addCandDir(defaultDesktop);
  }
  if (isBareRelativePath(rawPath)) {
    const relSubDir = path.dirname(rawPath.trim());
    const relPrefix = relSubDir && relSubDir !== "." ? relSubDir : "";
    for (const extraBase of baseDirs) {
      addCandDir(relPrefix ? path.join(extraBase, relPrefix) : extraBase);
    }
    addCandDir(relPrefix ? path.join(resolvedDesktop, relPrefix) : resolvedDesktop);
    addCandDir(relPrefix ? path.join(defaultDesktop, relPrefix) : defaultDesktop);
    addCandDir(relPrefix ? path.join(oneDriveDesktop, relPrefix) : oneDriveDesktop);
    const docsDir = getKnownFolder("documents", "Documents", overrideFolders);
    const dlDir = getKnownFolder("downloads", "Downloads", overrideFolders);
    addCandDir(relPrefix ? path.join(docsDir, relPrefix) : docsDir);
    addCandDir(relPrefix ? path.join(dlDir, relPrefix) : dlDir);
  }
  const exactFolded = foldTr(base);
  const stemFolded = foldTr(base.replace(/\.[^.\s/\\]{1,8}$/i, ""));
  const querySkeleton = consonantSkeleton(stemFolded);
  const queryTokens = tokenizeFilename(base);
  const extAlias = EXT_ALIAS_MAP[stemFolded] || EXT_ALIAS_MAP[exactFolded];
  const exactMatches = [];
  const tokenMatches = [];
  const extMatches = [];
  const skeletonMatches = [];
  const fuzzyCandidates = [];
  const listedNames = [];

  for (const candDir of candidateDirs) {
    let entries;
    try {
      entries = await fs.readdir(candDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(candDir, entry.name);
      if (BLOCKED_PATH_PATTERN.test(full)) continue;
      if (listedNames.length < 8) listedNames.push(entry.name);
      const entryFolded = foldTr(entry.name);
      const entryExt = path.extname(entry.name).toLowerCase();
      const entryStem = foldTr(entry.name.replace(/\.[^.\s/\\]{1,8}$/i, ""));
      if (entryFolded === exactFolded || (stemFolded.length >= 3 && entryStem === stemFolded)) {
        exactMatches.push(full);
        continue;
      }
      if (extAlias && !entry.isDirectory() && extAlias.includes(entryExt)) {
        extMatches.push(full);
      }
      if (queryTokens.length >= 2) {
        const matchedCount = queryTokens.filter((t) => entryFolded.includes(t)).length;
        if (matchedCount === queryTokens.length) {
          tokenMatches.push(full);
        }
      } else if (stemFolded.length >= 5 && entryStem.includes(stemFolded)) {
        tokenMatches.push(full);
      }
      if (querySkeleton.length >= 3 && consonantSkeleton(entryStem) === querySkeleton) {
        skeletonMatches.push(full);
      }
      const score = levenshteinSimilarity(stemFolded, entryStem, { minLength: 4, maxLengthDiffRatio: 0.4 });
      if (score >= 0.72) fuzzyCandidates.push({ full, score });
    }
  }

  let chosen = exactMatches.length > 0 ? exactMatches : tokenMatches;
  if (chosen.length === 0 && extMatches.length > 0) {
    chosen = extMatches;
  }
  if (chosen.length === 0 && skeletonMatches.length > 0) {
    chosen = skeletonMatches;
  }
  if (chosen.length === 0 && fuzzyCandidates.length > 0) {
    fuzzyCandidates.sort((a, b) => b.score - a.score);
    if (fuzzyCandidates.length === 1 || fuzzyCandidates[0].score - fuzzyCandidates[1].score >= 0.1) {
      chosen = [fuzzyCandidates[0].full];
    }
  }
  if (chosen.length === 1) return chosen[0];
  if (chosen.length > 1) {
    const names = chosen.slice(0, 5).map((p) => path.basename(p)).join(", ");
    throw new Error(`Birden fazla benzer dosya bulundu (${names}); tam dosya adını belirt.`);
  }
  const hint = listedNames.length > 0 ? ` Klasördeki bazı öğeler: ${listedNames.slice(0, 5).join(", ")}` : "";
  const notFound = new Error(`Dosya bulunamadı: ${targetPath}.${hint}`);
  notFound.code = "ENOENT";
  throw notFound;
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
  { openPath, trashItem, secrets = [], baseDirs = [], knownFolders: overrideFolders } = {}
) {
  const targetPath = resolveUserPath(rawPath || "~", { knownFolders: overrideFolders });
  const resolveOpts = { baseDirs, rawPath, knownFolders: overrideFolders };

  if (action === "list") {
    let dirPath = targetPath;
    let entries;
    try {
      entries = await fs.readdir(dirPath, { withFileTypes: true });
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
      dirPath = await resolveExistingPath(targetPath, resolveOpts);
      entries = await fs.readdir(dirPath, { withFileTypes: true });
    }
    const items = [];
    for (const entry of entries.slice(0, MAX_LIST_ITEMS)) {
      const full = path.join(dirPath, entry.name);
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
    return { path: dirPath, total: entries.length, count: items.length, items };
  }

  if (action === "info") {
    const existingPath = await resolveExistingPath(targetPath, resolveOpts);
    const st = await fs.stat(existingPath);
    return {
      path: existingPath,
      type: st.isDirectory() ? "dir" : "file",
      size: st.size,
      mtime: st.mtime.toISOString()
    };
  }

  if (action === "read") {
    const existingPath = await resolveExistingPath(targetPath, resolveOpts);
    const st = await fs.stat(existingPath);
    if (st.isDirectory()) throw new Error("Bu yol bir klasör; okumak için dosya yolu ver.");
    const raw = await fs.readFile(existingPath, "utf8");
    const clean = redactOutput(raw, secrets);
    const truncated = clean.length > MAX_READ_CHARS;
    return {
      path: existingPath,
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
    const existingPath = await resolveExistingPath(targetPath, resolveOpts);
    if (typeof openPath !== "function") throw new Error("Dosya açma bileşeni kullanılamıyor.");
    const err = await openPath(existingPath);
    if (err) throw new Error(`Dosya açılamadı: ${err}`);
    let isDirectory = false;
    try { isDirectory = (await fs.stat(existingPath)).isDirectory(); } catch {}
    return { path: existingPath, opened: true, isDirectory };
  }

  if (action === "trash") {
    const existingPath = await resolveExistingPath(targetPath, resolveOpts);
    if (typeof trashItem !== "function") throw new Error("Geri dönüşüm kutusuna taşıma kullanılamıyor.");
    await trashItem(existingPath);
    let stillExists = false;
    try {
      await fs.access(existingPath);
      stillExists = true;
    } catch (err) {
      if (err?.code !== "ENOENT") stillExists = true;
    }
    if (stillExists) {
      throw new Error(`Dosya silinemedi; hâlâ konumunda duruyor: ${path.basename(existingPath)}`);
    }
    return { path: existingPath, trashed: true };
  }

  if (action === "trash_all") {
    const dirPath = await resolveExistingPath(targetPath, resolveOpts);
    const st = await fs.stat(dirPath);
    if (!st.isDirectory()) throw new Error("Toplu çöpe taşıma için bir klasör yolu gerekli.");
    const normalizedDir = path.resolve(dirPath).toLowerCase();
    const rootDir = path.parse(dirPath).root.toLowerCase();
    const homeDir = path.resolve(os.homedir()).toLowerCase();
    const systemRoot = path.resolve(process.env.SystemRoot || "C:\\Windows").toLowerCase();
    if (normalizedDir === rootDir || normalizedDir === homeDir || normalizedDir === systemRoot ||
        normalizedDir.startsWith(`${systemRoot}\\`) || /\\program files(?: \(x86\))?(?:\\|$)/i.test(normalizedDir)) {
      throw new Error("Güvenlik nedeniyle kök, kullanıcı ana dizini veya sistem klasörlerinde toplu silme engellendi.");
    }
    if (typeof trashItem !== "function") throw new Error("Geri dönüşüm kutusuna taşıma kullanılamıyor.");
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    const needle = typeof query === "string" && query.trim() ? foldTr(query.trim()) : "";
    const files = entries.filter((entry) => {
      if (!entry.isFile()) return false;
      const full = path.join(dirPath, entry.name);
      if (BLOCKED_PATH_PATTERN.test(full)) return false;
      if (needle && !foldTr(entry.name).includes(needle)) return false;
      return true;
    });
    if (files.length === 0) {
      return { path: dirPath, totalFiles: 0, trashedCount: 0, failedCount: 0, failed: [] };
    }
    let trashedCount = 0;
    const failed = [];
    for (const entry of files) {
      const full = path.join(dirPath, entry.name);
      try {
        await trashItem(full);
        let stillExists = false;
        try {
          await fs.access(full);
          stillExists = true;
        } catch (err) {
          if (err?.code !== "ENOENT") stillExists = true;
        }
        if (stillExists) failed.push(entry.name);
        else trashedCount++;
      } catch {
        failed.push(entry.name);
      }
    }
    return {
      path: dirPath,
      totalFiles: files.length,
      trashedCount,
      failedCount: failed.length,
      failed: failed.slice(0, 10)
    };
  }

  throw new Error("Desteklenmeyen dosya eylemi.");
}

module.exports = {
  MAX_READ_CHARS,
  MAX_WRITE_CHARS,
  executeFileAction,
  getKnownFolders,
  resolveUserPath,
  setKnownFolders
};
