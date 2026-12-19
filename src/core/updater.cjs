const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { Readable } = require("node:stream");

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com"
]);
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024;
const CHECK_TIMEOUT_MS = 12_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;
const REPO_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

function parseGitHubRepo(input) {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  let owner;
  let repo;
  const urlMatch = trimmed.match(/^(?:git\+)?https:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i);
  if (urlMatch) {
    owner = urlMatch[1];
    repo = urlMatch[2];
  } else {
    const shortMatch = trimmed.match(/^([^/\s]+)\/([^/\s]+)$/);
    if (!shortMatch) return null;
    owner = shortMatch[1];
    repo = shortMatch[2].replace(/\.git$/i, "");
  }
  if (!REPO_SEGMENT_RE.test(owner) || !REPO_SEGMENT_RE.test(repo)) return null;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  return { owner, repo, slug: `${owner}/${repo}` };
}

function parseSemver(raw) {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().replace(/^v/i, "");
  const match = clean.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : []
  };
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (const key of ["major", "minor", "patch"]) {
    if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1;
  }
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;
  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;
    const na = /^\d+$/.test(ia) ? Number(ia) : null;
    const nb = /^\d+$/.test(ib) ? Number(ib) : null;
    if (na !== null && nb !== null) return na > nb ? 1 : -1;
    if (na !== null) return -1;
    if (nb !== null) return 1;
    return ia > ib ? 1 : -1;
  }
  return 0;
}

function isAllowedDownloadUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
  return ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase());
}

function isSafeReleaseUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  return parsed.protocol === "https:" && !parsed.username && !parsed.password && parsed.hostname.toLowerCase() === "github.com";
}

function selectWindowsInstallerAsset(assets) {
  if (!Array.isArray(assets)) return null;
  const exeAssets = assets.filter((a) =>
    a && typeof a.name === "string" && /\.exe$/i.test(a.name) && isAllowedDownloadUrl(a.browser_download_url)
  );
  if (exeAssets.length === 0) return null;
  return exeAssets.find((a) => /setup\.exe$/i.test(a.name)) ||
    exeAssets.find((a) => /pusula/i.test(a.name)) ||
    exeAssets[0];
}

function selectChecksumAsset(assets) {
  if (!Array.isArray(assets)) return null;
  return assets.find((a) =>
    a && typeof a.name === "string" && /^(?:SHA256SUMS(?:\.txt)?|checksums\.txt)$/i.test(a.name) &&
    isAllowedDownloadUrl(a.browser_download_url)
  ) || null;
}

function parseSha256Sums(text, fileName) {
  if (typeof text !== "string" || !fileName) return "";
  const target = path.basename(fileName).toLowerCase();
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (!match) continue;
    if (path.basename(match[2].trim()).toLowerCase() === target) {
      return match[1].toLowerCase();
    }
  }
  return "";
}

function extractAssetDigest(asset) {
  const raw = typeof asset?.digest === "string" ? asset.digest.trim() : "";
  const match = raw.match(/^sha256:([a-f0-9]{64})$/i);
  return match ? match[1].toLowerCase() : "";
}

async function fetchWithTimeout(fetchFn, url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    return await fetchFn(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function checkForUpdates({
  currentVersion,
  repo,
  fetchFn = globalThis.fetch,
  timeoutMs = CHECK_TIMEOUT_MS
} = {}) {
  const parsedRepo = parseGitHubRepo(repo);
  if (!parsedRepo) {
    return {
      status: "unconfigured",
      currentVersion,
      message: "GitHub güncelleme deposu tanımlı değil."
    };
  }
  if (typeof fetchFn !== "function") {
    throw new Error("Ağ istemcisi kullanılamıyor.");
  }
  const apiUrl = `https://api.github.com/repos/${parsedRepo.owner}/${parsedRepo.repo}/releases/latest`;
  const res = await fetchWithTimeout(fetchFn, apiUrl, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": `PusulaDive-Desktop/${currentVersion || "0.0.0"}`
    }
  }, timeoutMs);
  if (res.status === 404) {
    return {
      status: "up-to-date",
      currentVersion,
      repo: parsedRepo.slug,
      checkedAt: Date.now(),
      message: "Henüz yayınlanmış bir sürüm bulunamadı."
    };
  }
  if (res.status === 403 || res.status === 429) {
    return {
      status: "error",
      currentVersion,
      repo: parsedRepo.slug,
      checkedAt: Date.now(),
      message: "GitHub istek sınırına ulaşıldı. Biraz sonra tekrar dene."
    };
  }
  if (!res.ok) {
    return {
      status: "error",
      currentVersion,
      repo: parsedRepo.slug,
      checkedAt: Date.now(),
      message: `Güncelleme denetlenemedi (HTTP ${res.status}).`
    };
  }
  const release = await res.json();
  const rawTag = typeof release?.tag_name === "string" ? release.tag_name.trim() : "";
  const latestVersion = rawTag.replace(/^v/i, "");
  const releaseUrl = isSafeReleaseUrl(release?.html_url) ? release.html_url : `https://github.com/${parsedRepo.slug}/releases/latest`;
  const asset = selectWindowsInstallerAsset(release?.assets);
  const checksumAsset = selectChecksumAsset(release?.assets);
  const isNewer = Boolean(parseSemver(latestVersion) && parseSemver(currentVersion) && compareSemver(latestVersion, currentVersion) > 0);
  if (!isNewer) {
    return {
      status: "up-to-date",
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      releaseUrl,
      repo: parsedRepo.slug,
      checkedAt: Date.now(),
      message: `Güncelsin (v${currentVersion}).`
    };
  }
  let expectedSha256 = extractAssetDigest(asset);
  if (!expectedSha256 && asset && checksumAsset) {
    try {
      const sumRes = await fetchWithTimeout(fetchFn, checksumAsset.browser_download_url, {
        headers: { "User-Agent": `PusulaDive-Desktop/${currentVersion || "0.0.0"}` }
      }, timeoutMs);
      if (sumRes.ok) {
        const sumText = await sumRes.text();
        expectedSha256 = parseSha256Sums(sumText, asset.name);
      }
    } catch {}
  }
  return {
    status: "available",
    currentVersion,
    latestVersion,
    releaseName: typeof release?.name === "string" ? release.name.trim().slice(0, 120) : `v${latestVersion}`,
    releaseNotes: typeof release?.body === "string" ? release.body.trim().slice(0, 2000) : "",
    releaseUrl,
    repo: parsedRepo.slug,
    checkedAt: Date.now(),
    asset: asset
      ? {
          name: path.basename(asset.name),
          url: asset.browser_download_url,
          size: Number.isFinite(asset.size) ? asset.size : 0,
          sha256: expectedSha256 || ""
        }
      : null,
    message: `Yeni sürüm mevcut: v${latestVersion}`
  };
}

async function downloadUpdate({
  asset,
  destDir,
  fetchFn = globalThis.fetch,
  onProgress = () => {},
  maxBytes = MAX_DOWNLOAD_BYTES,
  timeoutMs = DOWNLOAD_TIMEOUT_MS
} = {}) {
  if (!asset || !isAllowedDownloadUrl(asset.url)) {
    throw new Error("Güncelleme indirme adresi güvenli değil veya geçersiz.");
  }
  const safeName = path.basename(String(asset.name || "")).replace(/[^A-Za-z0-9._-]/g, "_");
  if (!safeName || !/\.exe$/i.test(safeName)) {
    throw new Error("Güncelleme dosya adı geçersiz.");
  }
  if (asset.sha256 && !SHA256_HEX_RE.test(asset.sha256)) {
    throw new Error("SHA-256 doğrulama özeti geçersiz.");
  }
  await fsp.mkdir(destDir, { recursive: true });
  const targetPath = path.join(destDir, safeName);
  const partPath = `${targetPath}.${crypto.randomUUID()}.part`;
  const res = await fetchWithTimeout(fetchFn, asset.url, {
    headers: { "User-Agent": "PusulaDive-Desktop-Updater" },
    redirect: "follow"
  }, timeoutMs);
  if (res.url && !isAllowedDownloadUrl(res.url)) {
    throw new Error("İndirme yönlendirmesi izin verilmeyen bir adrese gitti.");
  }
  if (!res.ok) {
    throw new Error(`İndirme başarısız (HTTP ${res.status}).`);
  }
  const totalHeader = Number(res.headers?.get?.("content-length") || 0);
  const totalBytes = totalHeader > 0 ? totalHeader : (Number(asset.size) > 0 ? Number(asset.size) : 0);
  if (totalBytes > maxBytes) {
    throw new Error("Güncelleme paketi izin verilen boyut sınırını aşıyor.");
  }
  const hash = crypto.createHash("sha256");
  let downloaded = 0;
  const writer = fs.createWriteStream(partPath, { flags: "wx", mode: 0o600 });
  try {
    const stream = res.body && typeof res.body.getReader === "function"
      ? Readable.fromWeb(res.body)
      : (res.body && typeof res.body[Symbol.asyncIterator] === "function"
          ? res.body
          : Readable.from([Buffer.from(await res.arrayBuffer())]));
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      downloaded += buf.length;
      if (downloaded > maxBytes) {
        throw new Error("Güncelleme paketi izin verilen boyut sınırını aşıyor.");
      }
      hash.update(buf);
      if (!writer.write(buf)) {
        await new Promise((resolve, reject) => {
          writer.once("drain", resolve);
          writer.once("error", reject);
        });
      }
      onProgress({
        downloaded,
        total: totalBytes,
        percent: totalBytes > 0 ? Math.min(100, Math.round((downloaded / totalBytes) * 100)) : 0
      });
    }
    await new Promise((resolve, reject) => {
      writer.end((err) => (err ? reject(err) : resolve()));
    });
    const actualSha256 = hash.digest("hex");
    if (asset.sha256 && actualSha256 !== asset.sha256.toLowerCase()) {
      throw new Error("İndirilen dosyanın SHA-256 doğrulaması başarısız oldu.");
    }
    await fsp.rename(partPath, targetPath);
    return {
      filePath: targetPath,
      size: downloaded,
      sha256: actualSha256,
      verified: Boolean(asset.sha256)
    };
  } catch (error) {
    writer.destroy();
    await fsp.rm(partPath, { force: true }).catch(() => {});
    throw error;
  }
}

function createUpdater({
  currentVersion = "0.2.0",
  getRepo = () => "",
  tempDir = "",
  openPath = async () => "",
  openExternal = async () => {},
  quitApp = () => {},
  fetchFn = globalThis.fetch,
  onStatus = () => {}
} = {}) {
  let status = {
    status: "idle",
    currentVersion,
    message: `Sürüm v${currentVersion}`
  };
  let busy = false;
  let lastCheck = null;

  function emit(next) {
    status = { ...next, currentVersion };
    onStatus(status);
    return status;
  }

  async function check() {
    if (busy) return status;
    busy = true;
    emit({ status: "checking", message: "Güncellemeler denetleniyor…" });
    try {
      const repo = await getRepo();
      const result = await checkForUpdates({ currentVersion, repo, fetchFn });
      lastCheck = result;
      return emit(result);
    } catch (error) {
      return emit({
        status: "error",
        message: error?.name === "AbortError"
          ? "Bağlantı zaman aşımına uğradı."
          : `Güncelleme denetlenemedi: ${error?.message || "Ağ hatası."}`
      });
    } finally {
      busy = false;
    }
  }

  async function downloadAndInstall() {
    if (busy) return status;
    if (!lastCheck || lastCheck.status !== "available") {
      const checked = await check();
      if (checked.status !== "available") return checked;
    }
    if (!lastCheck?.asset) {
      if (lastCheck?.releaseUrl && isSafeReleaseUrl(lastCheck.releaseUrl)) {
        await openExternal(lastCheck.releaseUrl);
        return emit({
          ...lastCheck,
          status: "available",
          message: "Kurulum dosyası tarayıcıda açıldı."
        });
      }
      return emit({
        status: "error",
        message: "Bu sürümde uygun Windows kurulum dosyası bulunamadı."
      });
    }
    busy = true;
    emit({
      ...lastCheck,
      status: "downloading",
      percent: 0,
      message: `v${lastCheck.latestVersion} indiriliyor…`
    });
    try {
      const destDir = path.join(tempDir || process.env.TEMP || process.cwd(), "pusula-updates");
      const downloaded = await downloadUpdate({
        asset: lastCheck.asset,
        destDir,
        fetchFn,
        onProgress: ({ percent }) => {
          emit({
            ...lastCheck,
            status: "downloading",
            percent,
            message: percent > 0 ? `v${lastCheck.latestVersion} indiriliyor… %${percent}` : `v${lastCheck.latestVersion} indiriliyor…`
          });
        }
      });
      const openErr = await openPath(downloaded.filePath);
      if (typeof openErr === "string" && openErr.trim()) {
        throw new Error(`Kurulum başlatılamadı: ${openErr}`);
      }
      emit({
        ...lastCheck,
        status: "ready",
        percent: 100,
        verified: downloaded.verified,
        message: `v${lastCheck.latestVersion} kurulumu başlatıldı; uygulama kapanıyor.`
      });
      setTimeout(() => quitApp(), 500).unref?.();
      return status;
    } catch (error) {
      return emit({
        ...lastCheck,
        status: "error",
        message: `Güncelleme indirilemedi: ${error?.message || "Ağ hatası."}`
      });
    } finally {
      busy = false;
    }
  }

  async function openReleasePage() {
    const url = lastCheck?.releaseUrl;
    if (isSafeReleaseUrl(url)) {
      await openExternal(url);
      return { opened: true, url };
    }
    const repo = parseGitHubRepo(await getRepo());
    if (!repo) return { opened: false };
    const fallback = `https://github.com/${repo.slug}/releases`;
    await openExternal(fallback);
    return { opened: true, url: fallback };
  }

  return Object.freeze({
    check,
    downloadAndInstall,
    getStatus: () => status,
    openReleasePage
  });
}

module.exports = {
  ALLOWED_DOWNLOAD_HOSTS,
  checkForUpdates,
  compareSemver,
  createUpdater,
  downloadUpdate,
  extractAssetDigest,
  isAllowedDownloadUrl,
  parseGitHubRepo,
  parseSemver,
  parseSha256Sums,
  selectWindowsInstallerAsset
};
