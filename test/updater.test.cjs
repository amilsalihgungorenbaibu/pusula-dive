const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  checkForUpdates,
  compareSemver,
  downloadUpdate,
  isAllowedDownloadUrl,
  parseGitHubRepo,
  parseSha256Sums
} = require("../src/core/updater.cjs");

test("updater parses GitHub repo slugs/URLs and compares semver cleanly", () => {
  assert.deepEqual(parseGitHubRepo("amilsalih/pusula-dive"), { owner: "amilsalih", repo: "pusula-dive", slug: "amilsalih/pusula-dive" });
  assert.deepEqual(parseGitHubRepo("https://github.com/amilsalih/pusula-dive.git"), { owner: "amilsalih", repo: "pusula-dive", slug: "amilsalih/pusula-dive" });
  assert.equal(parseGitHubRepo("https://evil.example/amilsalih/pusula-dive"), null);
  assert.equal(parseGitHubRepo("../etc/passwd"), null);
  assert.equal(compareSemver("0.2.1", "0.2.0"), 1);
  assert.equal(compareSemver("v0.2.0", "0.2.0"), 0);
  assert.equal(compareSemver("0.2.0-beta.1", "0.2.0"), -1);
  assert.equal(isAllowedDownloadUrl("https://github.com/amilsalih/pusula-dive/releases/download/v0.2.1/PusulaDive-0.2.1-setup.exe"), true);
  assert.equal(isAllowedDownloadUrl("http://github.com/a/b/c.exe"), false);
  assert.equal(isAllowedDownloadUrl("https://evil.example/PusulaDive-setup.exe"), false);
  const digest = "a".repeat(64);
  assert.equal(parseSha256Sums(`${digest}  PusulaDive-0.2.1-setup.exe\n`, "PusulaDive-0.2.1-setup.exe"), digest);
});

test("checkForUpdates detects newer GitHub release and unconfigured repo", async () => {
  const unconf = await checkForUpdates({ currentVersion: "0.2.0", repo: "" });
  assert.equal(unconf.status, "unconfigured");

  const sha = "b".repeat(64);
  const fetchFn = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      tag_name: "v0.3.0",
      name: "Pusula Dive v0.3.0",
      body: "Hız ve kararlılık iyileştirmeleri.",
      html_url: "https://github.com/amilsalih/pusula-dive/releases/tag/v0.3.0",
      assets: [{
        name: "PusulaDive-0.3.0-setup.exe",
        size: 12345,
        digest: `sha256:${sha}`,
        browser_download_url: "https://github.com/amilsalih/pusula-dive/releases/download/v0.3.0/PusulaDive-0.3.0-setup.exe"
      }]
    })
  });
  const res = await checkForUpdates({ currentVersion: "0.2.0", repo: "amilsalih/pusula-dive", fetchFn });
  assert.equal(res.status, "available");
  assert.equal(res.latestVersion, "0.3.0");
  assert.equal(res.asset?.sha256, sha);

  const same = await checkForUpdates({ currentVersion: "0.3.0", repo: "amilsalih/pusula-dive", fetchFn });
  assert.equal(same.status, "up-to-date");
});

test("downloadUpdate verifies SHA-256 and removes partial file on mismatch", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pusula-upd-"));
  try {
    const payload = Buffer.from("fake-installer-binary");
    const goodHash = crypto.createHash("sha256").update(payload).digest("hex");
    const okFetch = async () => ({
      ok: true,
      status: 200,
      url: "https://objects.githubusercontent.com/pusula/PusulaDive-0.3.0-setup.exe",
      headers: { get: (k) => (k === "content-length" ? String(payload.length) : null) },
      arrayBuffer: async () => payload
    });
    const ok = await downloadUpdate({
      asset: {
        name: "PusulaDive-0.3.0-setup.exe",
        url: "https://github.com/amilsalih/pusula-dive/releases/download/v0.3.0/PusulaDive-0.3.0-setup.exe",
        size: payload.length,
        sha256: goodHash
      },
      destDir: dir,
      fetchFn: okFetch
    });
    assert.equal(ok.verified, true);
    assert.equal(ok.sha256, goodHash);

    await assert.rejects(() => downloadUpdate({
      asset: {
        name: "PusulaDive-0.3.1-setup.exe",
        url: "https://github.com/amilsalih/pusula-dive/releases/download/v0.3.1/PusulaDive-0.3.1-setup.exe",
        size: payload.length,
        sha256: "0".repeat(64)
      },
      destDir: dir,
      fetchFn: okFetch
    }), /SHA-256/);
    const files = await fs.readdir(dir);
    assert.equal(files.some((f) => f.endsWith(".part")), false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
