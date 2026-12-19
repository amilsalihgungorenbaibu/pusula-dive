(() => {
  const api = window.pusulaOverlay;
  const ring = document.getElementById("focus-ring");
  const focusLabel = document.getElementById("focus-label");
  const screenGlow = document.getElementById("screen-glow");
  const aiCursor = document.getElementById("ai-cursor");
  const aiCursorVisual = document.getElementById("ai-cursor-visual");
  const aiCursorPill = document.getElementById("ai-cursor-pill");
  const rippleLayer = document.getElementById("ripple-layer");
  const scrollHud = document.getElementById("scroll-hud");
  const scrollHudArrow = document.getElementById("scroll-hud-arrow");
  const scrollHudText = document.getElementById("scroll-hud-text");
  const annoSvg = document.getElementById("annotation-svg");
  const annoLayer = document.getElementById("annotation-layer");

  const config = {
    cursorStyle: "compass",
    cursorColor: "prussian",
    cursorSize: "medium",
    showClickRipple: true,
    showActionLabel: true,
    screenBorderGlow: "subtle"
  };

  const ANNO_PALETTE = {
    prussian: { color: "#58b8dc", fill: "rgba(88, 184, 220, 0.14)", hi: "rgba(88, 184, 220, 0.28)", glow: "rgba(88, 184, 220, 0.55)" },
    gold:     { color: "#f5b82e", fill: "rgba(245, 184, 46, 0.14)", hi: "rgba(245, 184, 46, 0.32)", glow: "rgba(245, 184, 46, 0.58)" },
    amber:    { color: "#f59e0b", fill: "rgba(245, 158, 11, 0.14)", hi: "rgba(245, 158, 11, 0.30)", glow: "rgba(245, 158, 11, 0.56)" },
    red:      { color: "#ef4444", fill: "rgba(239, 68, 68, 0.14)",  hi: "rgba(239, 68, 68, 0.28)",  glow: "rgba(239, 68, 68, 0.56)" },
    emerald:  { color: "#10b981", fill: "rgba(16, 185, 129, 0.14)", hi: "rgba(16, 185, 129, 0.28)", glow: "rgba(16, 185, 129, 0.55)" },
    violet:   { color: "#8b5cf6", fill: "rgba(139, 92, 246, 0.14)", hi: "rgba(139, 92, 246, 0.28)", glow: "rgba(139, 92, 246, 0.55)" },
    cyan:     { color: "#22d3ee", fill: "rgba(34, 211, 238, 0.14)", hi: "rgba(34, 211, 238, 0.28)", glow: "rgba(34, 211, 238, 0.55)" },
    pearl:    { color: "#f8fafc", fill: "rgba(248, 250, 252, 0.14)", hi: "rgba(248, 250, 252, 0.28)", glow: "rgba(248, 250, 252, 0.52)" }
  };

  let focusHideTimer;
  let cursorHideTimer;

  function renderCursorSvg(style) {
    if (style === "arrow") {
      return `<svg viewBox="0 0 36 36" fill="none">
        <path d="M7 5 L28 17.5 L18.2 20.2 L14.5 29.8 Z" fill="var(--cursor-color)" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/>
      </svg>`;
    }
    if (style === "ring") {
      return `<svg viewBox="0 0 36 36" fill="none">
        <circle cx="18" cy="18" r="13" stroke="var(--cursor-color)" stroke-width="2.6" fill="var(--cursor-soft)"/>
        <circle cx="18" cy="18" r="3.4" fill="#ffffff" stroke="var(--cursor-color)" stroke-width="1.5"/>
      </svg>`;
    }
    if (style === "crosshair") {
      return `<svg viewBox="0 0 36 36" fill="none">
        <circle cx="18" cy="18" r="11" stroke="var(--cursor-color)" stroke-width="2"/>
        <path d="M18 2 V11 M18 25 V34 M2 18 H11 M25 18 H34" stroke="var(--cursor-color)" stroke-width="2.2" stroke-linecap="round"/>
        <circle cx="18" cy="18" r="2.2" fill="#ffffff"/>
      </svg>`;
    }
    if (style === "laser") {
      return `<svg viewBox="0 0 36 36" fill="none">
        <circle cx="18" cy="18" r="12" fill="var(--cursor-soft)"/>
        <circle cx="18" cy="18" r="6" fill="var(--cursor-color)"/>
        <circle cx="18" cy="18" r="2.5" fill="#ffffff"/>
      </svg>`;
    }
    // Default: compass (Pusula Dive Pusula)
    return `<svg viewBox="0 0 36 36" fill="none">
      <circle cx="18" cy="18" r="14" stroke="var(--cursor-color)" stroke-width="1.6" stroke-dasharray="6 3" opacity="0.85"/>
      <path d="M18 4 L21 15 L32 18 L21 21 L18 32 L15 21 L4 18 L15 15 Z" fill="var(--cursor-color)" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"/>
      <circle cx="18" cy="18" r="3" fill="#0d2d3c" stroke="#ffffff" stroke-width="1.4"/>
    </svg>`;
  }

  function applyConfig(next) {
    Object.assign(config, next || {});
    document.body.dataset.cursorStyle = config.cursorStyle || "compass";
    document.body.dataset.cursorColor = config.cursorColor || "prussian";
    document.body.dataset.cursorSize = config.cursorSize || "medium";
    document.body.dataset.borderGlow = config.screenBorderGlow || "subtle";
    if (aiCursorVisual) {
      aiCursorVisual.innerHTML = renderCursorSvg(config.cursorStyle);
    }
  }

  function spawnRipple(x, y, { doubleClick = false, guide = false } = {}) {
    if (!config.showClickRipple || !rippleLayer) return;
    const makeWave = (delayMs) => {
      setTimeout(() => {
        const el = document.createElement("div");
        el.className = `click-ripple${guide ? " is-guide" : ""}`;
        el.style.left = `${Math.round(x)}px`;
        el.style.top = `${Math.round(y)}px`;
        rippleLayer.appendChild(el);
        setTimeout(() => el.remove(), guide ? 950 : 600);
      }, delayMs);
    };
    makeWave(0);
    if (doubleClick) makeWave(130);
  }

  function renderAnnotations(items) {
    if (!annoLayer || !annoSvg) return;
    annoLayer.replaceChildren();
    const defs = annoSvg.querySelector("defs");
    annoSvg.replaceChildren();
    if (defs) annoSvg.appendChild(defs);

    if (!Array.isArray(items) || items.length === 0) return;

    for (const item of items) {
      const pal = ANNO_PALETTE[item.color] || ANNO_PALETTE.gold;
      const setPaletteVars = (el) => {
        el.style.setProperty("--anno-color", pal.color);
        el.style.setProperty("--anno-fill", pal.fill);
        el.style.setProperty("--anno-hi", pal.hi);
        el.style.setProperty("--anno-glow", pal.glow);
      };

      const shortNum = Number.isInteger(item.number) ? String(item.number) : String(item.id || "").replace(/^not-/i, "#");

      if (item.kind === "arrow") {
        const x1 = Math.round(item.x);
        const y1 = Math.round(item.y);
        const x2 = Math.round(Number.isFinite(item.x2) ? item.x2 : item.x + 80);
        const y2 = Math.round(Number.isFinite(item.y2) ? item.y2 : item.y + 40);
        const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
        line.setAttribute("x1", String(x1));
        line.setAttribute("y1", String(y1));
        line.setAttribute("x2", String(x2));
        line.setAttribute("y2", String(y2));
        line.setAttribute("stroke", pal.color);
        line.setAttribute("stroke-width", "3.2");
        line.setAttribute("stroke-linecap", "round");
        line.setAttribute("marker-end", "url(#anno-arrowhead)");
        annoSvg.appendChild(line);

        if (item.text) {
          const badge = document.createElement("div");
          badge.className = "anno-pin";
          badge.style.left = `${x1}px`;
          badge.style.top = `${y1}px`;
          setPaletteVars(badge);
          const card = document.createElement("div");
          card.className = "anno-pin-card";
          const idBadge = document.createElement("span");
          idBadge.className = "anno-id";
          idBadge.textContent = shortNum;
          const txt = document.createElement("span");
          txt.textContent = item.text;
          card.append(idBadge, txt);
          badge.append(card);
          annoLayer.appendChild(badge);
        }
        continue;
      }

      if (item.kind === "pin" || item.kind === "note") {
        const pin = document.createElement("div");
        pin.className = "anno-pin";
        pin.style.left = `${Math.round(item.x)}px`;
        pin.style.top = `${Math.round(item.y)}px`;
        setPaletteVars(pin);
        const card = document.createElement("div");
        card.className = "anno-pin-card";
        const idBadge = document.createElement("span");
        idBadge.className = "anno-id";
        idBadge.textContent = shortNum;
        const txt = document.createElement("span");
        txt.textContent = item.text || "İşaret";
        card.append(idBadge, txt);
        const stem = document.createElement("div");
        stem.className = "anno-pin-stem";
        const dot = document.createElement("div");
        dot.className = "anno-pin-dot";
        pin.append(card, stem, dot);
        annoLayer.appendChild(pin);
        continue;
      }

      // box, highlight, circle, triangle, heart
      const hasBox = Number.isFinite(item.x2) && Number.isFinite(item.y2);
      const defaultW = item.kind === "highlight" ? 160 : (item.kind === "heart" ? 72 : (item.kind === "triangle" ? 88 : 120));
      const defaultH = item.kind === "highlight" ? 32 : (item.kind === "heart" ? 64 : (item.kind === "triangle" ? 78 : 64));
      const left = hasBox ? Math.min(item.x, item.x2) : item.x - defaultW / 2;
      const top = hasBox ? Math.min(item.y, item.y2) : item.y - defaultH / 2;
      const width = Math.max(24, hasBox ? Math.abs(item.x2 - item.x) : defaultW);
      const height = Math.max(20, hasBox ? Math.abs(item.y2 - item.y) : defaultH);

      const box = document.createElement("div");
      box.className = item.kind === "highlight" ? "anno-highlight"
        : item.kind === "circle" ? "anno-circle"
        : item.kind === "triangle" ? "anno-triangle"
        : item.kind === "heart" ? "anno-heart"
        : "anno-box";
      box.style.left = `${Math.round(left)}px`;
      box.style.top = `${Math.round(top)}px`;
      box.style.width = `${Math.round(width)}px`;
      box.style.height = `${Math.round(height)}px`;
      setPaletteVars(box);

      if (item.kind === "heart") {
        box.innerHTML = `<svg viewBox="0 0 32 29" aria-hidden="true"><path d="M16 28.5C16 28.5 1.5 19.6 1.5 9.8 1.5 4.9 5.4 1 10.3 1c2.4 0 4.6 1 6.2 2.8C17.1 2 19.3 1 21.7 1 26.6 1 30.5 4.9 30.5 9.8 30.5 19.6 16 28.5 16 28.5Z" fill="var(--anno-color)" stroke="#ffffff" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
      } else if (item.kind === "triangle") {
        box.innerHTML = `<svg viewBox="0 0 32 29" preserveAspectRatio="none" aria-hidden="true"><polygon points="16,2 30.5,27.5 1.5,27.5" fill="var(--anno-fill)" stroke="var(--anno-color)" stroke-width="2.4" stroke-linejoin="round"/></svg>`;
      }

      if (item.text || shortNum) {
        const tag = document.createElement("div");
        tag.className = "anno-tag";
        const idBadge = document.createElement("span");
        idBadge.className = "anno-id";
        idBadge.textContent = shortNum;
        tag.appendChild(idBadge);
        if (item.text) {
          const txt = document.createElement("span");
          txt.textContent = item.text;
          tag.appendChild(txt);
        }
        box.appendChild(tag);
      }
      annoLayer.appendChild(box);
    }
  }

  applyConfig(config);

  api?.onConfig?.((next) => applyConfig(next));

  api?.onActivity?.((activity) => {
    if (screenGlow) {
      screenGlow.hidden = !(activity?.watching && config.screenBorderGlow !== "off");
    }
    if (scrollHud && scrollHudArrow && scrollHudText) {
      if (activity?.scrolling) {
        const dir = activity.scrolling.direction;
        const speedTr = activity.scrolling.speed === "fast" ? "Hızlı" : activity.scrolling.speed === "medium" ? "Orta hızda" : "Yavaşça";
        const dirTr = dir === "up" ? "yukarı" : dir === "left" ? "sola" : dir === "right" ? "sağa" : "aşağı";
        scrollHudArrow.textContent = dir === "up" ? "↑" : dir === "left" ? "←" : dir === "right" ? "→" : "↓";
        scrollHudText.textContent = `${speedTr} ${dirTr} kaydırılıyor · "Dur" de`;
        scrollHud.hidden = false;
      } else {
        scrollHud.hidden = true;
      }
    }
  });

  api?.onAnnotations?.((items) => renderAnnotations(items));

  api?.onCursor?.((evt) => {
    if (!evt || typeof evt !== "object" || config.cursorStyle === "hidden") return;
    if (!aiCursor) return;
    const targetX = evt.kind === "drag" && Number.isFinite(evt.x2) ? evt.x2 : evt.x;
    const targetY = evt.kind === "drag" && Number.isFinite(evt.y2) ? evt.y2 : evt.y;
    aiCursor.hidden = false;
    aiCursor.style.transform = `translate3d(${Math.round(evt.x)}px, ${Math.round(evt.y)}px, 0)`;
    if (evt.kind === "drag" && Number.isFinite(evt.x2)) {
      requestAnimationFrame(() => {
        aiCursor.style.transform = `translate3d(${Math.round(targetX)}px, ${Math.round(targetY)}px, 0)`;
      });
    }
    aiCursor.classList.remove("is-clicking");
    void aiCursor.offsetWidth;
    aiCursor.classList.add("is-clicking");

    spawnRipple(evt.x, evt.y, {
      doubleClick: Boolean(evt.doubleClick),
      guide: evt.kind === "guide"
    });

    if (aiCursorPill) {
      const label = config.showActionLabel && typeof evt.label === "string" ? evt.label.trim() : "";
      aiCursorPill.textContent = label;
      aiCursorPill.hidden = !label;
    }

    clearTimeout(cursorHideTimer);
    const duration = Number.isFinite(evt.durationMs) ? evt.durationMs : 1150;
    cursorHideTimer = setTimeout(() => { aiCursor.hidden = true; }, Math.max(300, duration));
  });

  api?.onFocus?.((focus) => {
    if (!focus || typeof focus !== "object" || config.cursorStyle === "hidden") {
      ring.hidden = true;
      return;
    }
    ring.hidden = false;
    ring.style.left = `${Math.round(focus.x)}px`;
    ring.style.top = `${Math.round(focus.y)}px`;
    ring.style.width = `${Math.max(8, Math.round(focus.width))}px`;
    ring.style.height = `${Math.max(8, Math.round(focus.height))}px`;
    const text = config.showActionLabel && typeof focus.label === "string" ? focus.label : "";
    focusLabel.textContent = text;
    focusLabel.hidden = !text;
    clearTimeout(focusHideTimer);
    const duration = Number.isFinite(focus.durationMs) ? focus.durationMs : 950;
    focusHideTimer = setTimeout(() => { ring.hidden = true; }, Math.max(120, duration));
  });
})();
