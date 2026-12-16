(() => {
  const ring = document.getElementById("focus-ring");
  const label = document.getElementById("focus-label");
  const api = window.mursidOverlay;
  let hideTimer;

  api?.onFocus?.((focus) => {
    if (!focus || typeof focus !== "object") {
      ring.hidden = true;
      return;
    }
    ring.hidden = false;
    ring.style.left = `${Math.round(focus.x)}px`;
    ring.style.top = `${Math.round(focus.y)}px`;
    ring.style.width = `${Math.max(8, Math.round(focus.width))}px`;
    ring.style.height = `${Math.max(8, Math.round(focus.height))}px`;
    const text = typeof focus.label === "string" ? focus.label : "";
    label.textContent = text;
    label.hidden = !text;
    clearTimeout(hideTimer);
    const duration = Number.isFinite(focus.durationMs) ? focus.durationMs : 950;
    hideTimer = setTimeout(() => { ring.hidden = true; }, Math.max(120, duration));
  });
})();
