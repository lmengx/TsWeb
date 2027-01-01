const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function preserve(element, properties) {
  const previous = properties.map(key => [key, element.style.getPropertyValue(key), element.style.getPropertyPriority(key)]);
  return () => {
    for (const [key, value, priority] of previous) {
      if (value) element.style.setProperty(key, value, priority);
      else element.style.removeProperty(key);
    }
  };
}

// Vue has removed the confirmation, but the list must also reach a painted frame
// before its card disappears. This also handles a tile inside the workspace scroller.
export async function revealServerRemoval(tile, signal) {
  if (!tile?.isConnected || signal?.aborted) return;
  tile.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "instant" });
  if (!window.requestAnimationFrame) return;
  await new Promise(resolve => {
    let first, second;
    const finish = () => {
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    signal?.addEventListener("abort", finish, { once: true });
    first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(finish);
    });
  });
}

// Each fragment keeps the actual card's artwork, perspective and position.
// Only a small, local drift is applied; the card never leaves its server tile.
export async function animateServerDissolve(tile, signal) {
  const card = tile?.querySelector(".physical-card");
  if (!tile?.isConnected || !card?.animate || signal?.aborted || reducedMotion()) return;
  const bounds = tile.getBoundingClientRect();
  if (!bounds.width || bounds.bottom < 0 || bounds.top > window.innerHeight) return;

  const style = window.getComputedStyle(card), tileStyle = window.getComputedStyle(tile);
  const base = style.transform === "none" || !style.transform ? "" : style.transform;
  const restoreTile = preserve(tile, ["opacity", "transform", "transition", "pointer-events"]);
  const restoreCard = preserve(card, ["visibility"]);
  const animations = [], fragments = [];
  let completed = false;
  const cancel = () => animations.forEach(animation => animation.cancel());
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    Object.assign(tile.style, { transform: tileStyle.transform, transition: "none", pointerEvents: "none" });
    const batch = document.createDocumentFragment();
    const columns = 7, rows = 10;
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const fragment = card.cloneNode(true);
        fragment.classList.add("server-dissolve-fragment");
        fragment.setAttribute("aria-hidden", "true");
        Object.assign(fragment.style, {
          position: "absolute", left: style.left, top: style.top,
          right: style.right, bottom: style.bottom,
          width: `${card.offsetWidth}px`, height: `${card.offsetHeight}px`,
          margin: style.margin, transform: base || "none", transformOrigin: style.transformOrigin,
          transition: "none", animation: "none", visibility: "visible", opacity: "1",
          pointerEvents: "none", willChange: "transform, opacity", boxShadow: "none",
          clipPath: `inset(${row / rows * 100}% ${(columns - column - 1) / columns * 100}% ${(rows - row - 1) / rows * 100}% ${column / columns * 100}%)`,
        });
        fragments.push(fragment);
        batch.append(fragment);
      }
    }
    tile.append(batch);
    card.style.visibility = "hidden";
    fragments.forEach((fragment, index) => {
      // A deterministic stagger avoids a mechanical row-by-row wipe.
      const seed = ((index + 1) * 2654435761) >>> 0;
      const delay = (seed % 190) + Math.floor(index / columns) * 7;
      const dx = ((seed >>> 8) % 19) - 9, dy = -5 - ((seed >>> 16) % 13);
      animations.push(fragment.animate([
        { transform: base || "none", opacity: 1, filter: "blur(0px)" },
        { transform: `${base} translate3d(${dx}px,${dy}px,0)`, opacity: 0, filter: "blur(1px)" },
      ], { duration: 300 + seed % 100, delay, easing: "ease-out", fill: "both" }));
    });
    animations.push(tile.animate([
      { opacity: 1, offset: 0 },
      { opacity: 1, offset: .35 },
      { opacity: 0, offset: 1 },
    ], { duration: 660, easing: "ease-in", fill: "forwards" }));
    await Promise.all(animations.map(animation => animation.finished.catch(() => {})));
    completed = !signal?.aborted;
  } finally {
    cancel();
    signal?.removeEventListener("abort", cancel);
    fragments.forEach(fragment => fragment.remove());
    restoreCard();
    restoreTile();
    // Keep the last frame until Vue removes the retained tile on its next render.
    if (completed) tile.style.opacity = "0";
  }
}

export function captureServerGrid(grid) {
  return new Map([...(grid?.children || [])].map(element => {
    const rect = element.getBoundingClientRect();
    return [element, { x: rect.left + window.scrollX, y: rect.top + window.scrollY }];
  }));
}

export async function animateServerGrid(grid, previous, signal) {
  if (!grid?.isConnected || signal?.aborted || reducedMotion()) return;
  const animations = [], restorers = [];
  const cancel = () => animations.forEach(animation => animation.cancel());
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    for (const element of grid.children) {
      const before = previous.get(element);
      if (!before || !element.animate) continue;
      const rect = element.getBoundingClientRect();
      const dx = before.x - rect.left - window.scrollX, dy = before.y - rect.top - window.scrollY;
      if (Math.abs(dx) < .5 && Math.abs(dy) < .5) continue;
      const computed = window.getComputedStyle(element);
      const base = computed.transform === "none" ? "" : computed.transform;
      restorers.push(preserve(element, ["transition", "will-change"]));
      Object.assign(element.style, { transition: "none", willChange: "transform" });
      animations.push(element.animate([
        { transform: `translate3d(${dx}px,${dy}px,0) ${base}` },
        { transform: base || "none" },
      ], { duration: 280, easing: "cubic-bezier(.22,1,.36,1)" }));
    }
    await Promise.all(animations.map(animation => animation.finished.catch(() => {})));
  } finally {
    cancel();
    signal?.removeEventListener("abort", cancel);
    restorers.forEach(restore => restore());
  }
}
