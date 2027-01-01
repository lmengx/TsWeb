/** World rectangle visible through an SVG's centered, aspect-preserving viewBox.
 * Letterbox space also exposes world content; retain its true coordinates. */
export function visibleView(view, viewport) {
  const scale = Math.min(
    viewport.width / view.width,
    viewport.height / view.height,
  );
  if (!Number.isFinite(scale) || scale <= 0) return { ...view };
  const width = viewport.width / scale,
    height = viewport.height / scale;
  return {
    x: view.x - (width - view.width) / 2,
    y: view.y - (height - view.height) / 2,
    width,
    height,
  };
}

// Lay the HTML canvas out in screen pixels. If it is only ~40 CSS pixels
// wide in world space, browser pixel snapping grows into a visible tile
// offset when the SVG magnifies it. Transform the entire pixel box instead.
export function canvasFrame(view, viewport) {
  const width = Math.max(1, Math.round(viewport.width));
  const height = Math.max(1, Math.round(viewport.height));
  return {
    width, height,
    transform: `translate(${view.x} ${view.y}) scale(${view.width / width} ${view.height / height})`,
  };
}
