(() => {
  const OWNER = "amilsalihgungorenbaibu";
  const REPO = "pusula-dive";
  const REPO_URL = `https://github.com/${OWNER}/${REPO}`;
  const RELEASES_URL = `${REPO_URL}/releases`;
  const LATEST_RELEASE_URL = `${REPO_URL}/releases/latest`;
  const ISSUES_URL = `${REPO_URL}/issues`;
  const API_URL = `https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`;
  const ALLOWED_HOSTS = new Set([
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com"
  ]);

  const els = {
    heroDownload: document.getElementById("hero-download-btn"),
    heroDownloadText: document.getElementById("hero-download-text"),
    navDownload: document.getElementById("nav-download-btn"),
    versionBadge: document.getElementById("release-version"),
    sizeBadge: document.getElementById("release-size"),
    dateBadge: document.getElementById("release-date"),
    verifyVersion: document.getElementById("verify-version"),
    verifySize: document.getElementById("verify-size"),
    verifyDate: document.getElementById("verify-date"),
    verifyFile: document.getElementById("verify-file"),
    shaText: document.getElementById("sha256-value"),
    copyShaBtn: document.getElementById("copy-sha-btn"),
    copyCmdBtn: document.getElementById("copy-cmd-btn"),
    releasePageLink: document.getElementById("release-page-link"),
    releaseNotes: document.getElementById("release-notes")
  };

  for (const link of document.querySelectorAll("[data-repo-link]")) {
    const kind = link.getAttribute("data-repo-link");
    if (kind === "repo") link.href = REPO_URL;
    else if (kind === "releases") link.href = RELEASES_URL;
    else if (kind === "latest") link.href = LATEST_RELEASE_URL;
    else if (kind === "issues") link.href = ISSUES_URL;
  }

  let currentSha = "";
  let currentFileName = "PusulaDive-0.2.0-setup.exe";

  function isSafeDownloadUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      return parsed.protocol === "https:" && ALLOWED_HOSTS.has(parsed.hostname.toLowerCase());
    } catch {
      return false;
    }
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "—";
    const mb = bytes / (1024 * 1024);
    return `${mb.toFixed(1).replace(".", ",")} MB`;
  }

  function formatDateTr(iso) {
    if (!iso) return "—";
    try {
      return new Intl.DateTimeFormat("tr-TR", {
        day: "numeric",
        month: "long",
        year: "numeric"
      }).format(new Date(iso));
    } catch {
      return "—";
    }
  }

  function extractDigest(asset) {
    const raw = typeof asset?.digest === "string" ? asset.digest.trim() : "";
    const match = raw.match(/^sha256:([a-f0-9]{64})$/i);
    return match ? match[1].toLowerCase() : "";
  }

  function parseSha256Sums(text, fileName) {
    if (typeof text !== "string" || !fileName) return "";
    const target = fileName.toLowerCase();
    for (const line of text.split(/\r?\n/)) {
      const match = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
      if (match && match[2].trim().toLowerCase().endsWith(target)) {
        return match[1].toLowerCase();
      }
    }
    return "";
  }

  async function copyText(button, text, doneLabel) {
    if (!text || !navigator.clipboard) return;
    const original = button.textContent;
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = doneLabel;
      setTimeout(() => {
        button.textContent = original;
      }, 1800);
    } catch {
      button.textContent = "Kopyalanamadı";
      setTimeout(() => {
        button.textContent = original;
      }, 1800);
    }
  }

  if (els.copyShaBtn) {
    els.copyShaBtn.addEventListener("click", () => {
      if (currentSha) {
        copyText(els.copyShaBtn, currentSha, "Kopyalandı");
      }
    });
  }

  if (els.copyCmdBtn) {
    els.copyCmdBtn.addEventListener("click", () => {
      const cmd = `Get-FileHash "$env:USERPROFILE\\Downloads\\${currentFileName}" -Algorithm SHA256`;
      copyText(els.copyCmdBtn, cmd, "Komut Kopyalandı");
    });
  }

  function applyFallback() {
    if (els.heroDownload) els.heroDownload.href = LATEST_RELEASE_URL;
    if (els.navDownload) els.navDownload.href = LATEST_RELEASE_URL;
    if (els.releasePageLink) els.releasePageLink.href = LATEST_RELEASE_URL;
    if (els.shaText) {
      els.shaText.textContent = "SHA-256 doğrulama özeti GitHub Releases sayfasındaki SHA256SUMS.txt dosyasında yer alır.";
    }
  }

  async function loadLatestRelease() {
    try {
      const res = await fetch(API_URL, {
        headers: { Accept: "application/vnd.github+json" }
      });
      if (!res.ok) {
        applyFallback();
        return;
      }
      const release = await res.json();
      const assets = Array.isArray(release.assets) ? release.assets : [];
      const exeAsset =
        assets.find((a) => a && typeof a.name === "string" && /setup\.exe$/i.test(a.name) && isSafeDownloadUrl(a.browser_download_url)) ||
        assets.find((a) => a && typeof a.name === "string" && /\.exe$/i.test(a.name) && isSafeDownloadUrl(a.browser_download_url));
      const sumAsset = assets.find(
        (a) => a && typeof a.name === "string" && /^SHA256SUMS(\.txt)?$/i.test(a.name) && isSafeDownloadUrl(a.browser_download_url)
      );

      const tag = typeof release.tag_name === "string" && release.tag_name.trim() ? release.tag_name.trim() : "v0.2.0";
      const dateStr = formatDateTr(release.published_at);
      const releaseHtmlUrl = isSafeDownloadUrl(release.html_url) ? release.html_url : LATEST_RELEASE_URL;

      if (els.versionBadge) els.versionBadge.textContent = tag;
      if (els.verifyVersion) els.verifyVersion.textContent = tag;
      if (els.dateBadge) els.dateBadge.textContent = dateStr;
      if (els.verifyDate) els.verifyDate.textContent = dateStr;
      if (els.releasePageLink) els.releasePageLink.href = releaseHtmlUrl;

      if (exeAsset) {
        currentFileName = exeAsset.name;
        const sizeStr = formatBytes(exeAsset.size);
        if (els.heroDownload) els.heroDownload.href = exeAsset.browser_download_url;
        if (els.navDownload) els.navDownload.href = exeAsset.browser_download_url;
        if (els.heroDownloadText) els.heroDownloadText.textContent = `Windows İçin İndir (${tag})`;
        if (els.sizeBadge) els.sizeBadge.textContent = sizeStr;
        if (els.verifySize) els.verifySize.textContent = sizeStr;
        if (els.verifyFile) els.verifyFile.textContent = exeAsset.name;

        let sha = extractDigest(exeAsset);
        if (!sha && sumAsset) {
          try {
            const sumRes = await fetch(sumAsset.browser_download_url);
            if (sumRes.ok) {
              sha = parseSha256Sums(await sumRes.text(), exeAsset.name);
            }
          } catch {
            // CORS engeli durumunda aşağıdaki yedek mesaj görünür
          }
        }
        if (sha) {
          currentSha = sha;
          if (els.shaText) els.shaText.textContent = sha;
          if (els.copyShaBtn) els.copyShaBtn.disabled = false;
        } else if (els.shaText) {
          els.shaText.textContent = "SHA-256 özetini doğrulamak için sürüm sayfasındaki SHA256SUMS.txt dosyasını inceleyebilirsin.";
        }
      } else {
        applyFallback();
      }

      if (els.releaseNotes && typeof release.body === "string" && release.body.trim()) {
        els.releaseNotes.hidden = false;
        els.releaseNotes.textContent = release.body.trim().slice(0, 700);
      }
    } catch {
      applyFallback();
    }
  }

  loadLatestRelease();

  // Video chapter jump controls + active chapter highlight
  const promoVideo = document.getElementById("promo-video");
  const chapterBtns = Array.from(document.querySelectorAll("[data-seek]"));
  if (promoVideo && chapterBtns.length > 0) {
    const syncActiveChapter = () => {
      const now = promoVideo.currentTime || 0;
      for (const btn of chapterBtns) {
        const start = Number(btn.getAttribute("data-seek"));
        const end = Number(btn.getAttribute("data-end"));
        const active = Number.isFinite(start) && Number.isFinite(end) && now >= start && now < end;
        btn.classList.toggle("is-active", active);
      }
    };

    promoVideo.addEventListener("timeupdate", syncActiveChapter);

    for (const btn of chapterBtns) {
      btn.addEventListener("click", () => {
        const targetTime = Number(btn.getAttribute("data-seek"));
        if (!Number.isFinite(targetTime)) return;
        const jump = () => {
          promoVideo.currentTime = targetTime;
          syncActiveChapter();
          const p = promoVideo.play();
          if (p && typeof p.catch === "function") p.catch(() => {});
        };
        if (promoVideo.readyState >= 1) jump();
        else {
          promoVideo.addEventListener("loadedmetadata", jump, { once: true });
          promoVideo.load();
        }
      });
    }
  }

  // Zero-dependency accessible lightbox (deduplicates hero preview trigger)
  const lightbox = document.getElementById("gallery-lightbox");
  const lightboxImg = document.getElementById("lightbox-img");
  const lightboxTitle = document.getElementById("lightbox-title");
  const lightboxCaption = document.getElementById("lightbox-caption");
  const lightboxCounter = document.getElementById("lightbox-counter");
  const lightboxCloseBtn = document.getElementById("lightbox-close-btn");
  const lightboxPrev = document.getElementById("lightbox-prev");
  const lightboxNext = document.getElementById("lightbox-next");
  const galleryTriggers = Array.from(document.querySelectorAll("[data-lightbox-src]"));
  const galleryItems = [];
  const srcToIndex = new Map();

  for (const el of galleryTriggers) {
    const src = el.getAttribute("data-lightbox-src") || "";
    if (!src) continue;
    if (!srcToIndex.has(src)) {
      srcToIndex.set(src, galleryItems.length);
      galleryItems.push({
        src,
        title: el.getAttribute("data-lightbox-title") || "",
        caption: el.getAttribute("data-lightbox-caption") || ""
      });
    }
  }

  if (lightbox && lightboxImg && galleryItems.length > 0) {
    let activeIndex = 0;
    let lastFocused = null;

    function showLightboxItem(index) {
      activeIndex = (index + galleryItems.length) % galleryItems.length;
      const item = galleryItems[activeIndex];
      lightboxImg.src = item.src;
      lightboxImg.alt = item.title;
      if (lightboxTitle) lightboxTitle.textContent = item.title;
      if (lightboxCaption) lightboxCaption.textContent = item.caption;
      if (lightboxCounter) lightboxCounter.textContent = `${activeIndex + 1} / ${galleryItems.length}`;
    }

    function openLightbox(index) {
      lastFocused = document.activeElement;
      showLightboxItem(index);
      lightbox.hidden = false;
      document.body.style.overflow = "hidden";
      if (lightboxCloseBtn) lightboxCloseBtn.focus();
    }

    function closeLightbox() {
      if (lightbox.hidden) return;
      lightbox.hidden = true;
      document.body.style.overflow = "";
      if (lastFocused && typeof lastFocused.focus === "function") {
        lastFocused.focus();
      }
    }

    for (const el of galleryTriggers) {
      const src = el.getAttribute("data-lightbox-src") || "";
      const idx = srcToIndex.get(src);
      if (idx !== undefined) {
        el.addEventListener("click", () => openLightbox(idx));
      }
    }

    for (const closer of lightbox.querySelectorAll("[data-lightbox-close]")) {
      closer.addEventListener("click", closeLightbox);
    }
    if (lightboxCloseBtn) lightboxCloseBtn.addEventListener("click", closeLightbox);
    if (lightboxPrev) lightboxPrev.addEventListener("click", () => showLightboxItem(activeIndex - 1));
    if (lightboxNext) lightboxNext.addEventListener("click", () => showLightboxItem(activeIndex + 1));

    document.addEventListener("keydown", (ev) => {
      if (lightbox.hidden) return;
      if (ev.key === "Escape") closeLightbox();
      else if (ev.key === "ArrowLeft") showLightboxItem(activeIndex - 1);
      else if (ev.key === "ArrowRight") showLightboxItem(activeIndex + 1);
    });
  }
})();
