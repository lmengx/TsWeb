<script setup>
import { computed, ref, watch, onMounted, onUnmounted } from "vue";
import { canvasFrame, visibleView } from "./geometry.js";
const props = defineProps({ mapData: Object, view: Object });
const canvas = ref(), viewport = ref({ width: 0, height: 0 });
const renderView = computed(() => visibleView(props.view, viewport.value));
const canvasBox = computed(() => canvasFrame(renderView.value, viewport.value));
const error = ref("");
const tiles = new Map(), pending = new Map();
const failures = new Map();
let observer, frame, timer, disposed = false, viewController = new AbortController();
function schedule() {
  if (disposed || frame) return;
  frame = requestAnimationFrame(() => { frame = 0; draw(); });
}
function tileKey(lod, cx, cy) { return `${lod}:${cx}-${cy}`; }
async function load(lod, cx, cy, signal) {
  const key = tileKey(lod, cx, cy);
  if (pending.has(key)) return;
  const task = (async () => {
    try {
      const result = await props.mapData.map.loadTile(cx, cy, lod, signal);
      if (disposed) return;
      const response = await fetch(`data:image/png;base64,${result.base64}`);
      const image = await createImageBitmap(await response.blob());
      if (disposed) { image.close(); return; }
      tiles.get(key)?.image.close();
      tiles.delete(key);
      tiles.set(key, { image, lod, cx, cy, at: Date.now() });
      failures.delete(key);
      while (tiles.size > 96) { const first = tiles.keys().next().value; tiles.get(first).image.close(); tiles.delete(first); }
      error.value = "";
    } catch (e) { if (e.name !== "AbortError" && !disposed) { failures.set(key, Date.now()); error.value = e.message; } }
    finally { pending.delete(key); schedule(); }
  })();
  pending.set(key, task);
}
function draw() {
  if (!canvas.value || !viewport.value.width) return;
  const v = renderView.value, width = Math.round(viewport.value.width), height = Math.round(viewport.value.height);
  const scale = width / v.width, scaleY = height / v.height;
  const lod = Math.max(1, Math.min(64, 2 ** Math.floor(Math.log2(1 / scale))));
  const size = 256 * lod, world = props.mapData;
  const x0 = Math.max(0, Math.floor(v.x / size)), x1 = Math.min(Math.ceil(world.width / size), Math.ceil((v.x + v.width) / size));
  const y0 = Math.max(0, Math.floor(v.y / size)), y1 = Math.min(Math.ceil(world.height / size), Math.ceil((v.y + v.height) / size));
  canvas.value.width = width; canvas.value.height = height;
  const ctx = canvas.value.getContext("2d");
  ctx.fillStyle = "#101927"; ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = false;
  // Keep a coarse or previous good tile underneath while fresh finer tiles arrive.
  for (const t of [...tiles.values()].sort((a, b) => b.lod - a.lod || a.at - b.at)) {
    if (t.lod < lod) continue;
    const x = t.cx * 256 * t.lod, y = t.cy * 256 * t.lod;
    const w = Math.min(t.image.width * t.lod, world.width - x), h = Math.min(t.image.height * t.lod, world.height - y);
    if (x + w < v.x || y + h < v.y || x > v.x + v.width || y > v.y + v.height) continue;
    ctx.drawImage(t.image, 0, 0, w / t.lod, h / t.lod, (x - v.x) * scale, (y - v.y) * scaleY, w * scale, h * scaleY);
  }
  const requested = [];
  for (let cy = y0; cy < y1; cy++) for (let cx = x0; cx < x1; cx++) {
    const t = tiles.get(tileKey(lod, cx, cy));
    if ((!t || world.snapshot?.live && Date.now() - t.at >= 5000) && !(Date.now() - (failures.get(tileKey(lod, cx, cy)) || 0) < 2000)) requested.push({ cx, cy, distance: Math.abs((cx + .5) * size - v.x - v.width / 2) + Math.abs((cy + .5) * size - v.y - v.height / 2) });
  }
  // Center first. The shared loader bounds concurrency and skips obsolete queued views.
  for (const t of requested.sort((a, b) => a.distance - b.distance)) load(lod, t.cx, t.cy, viewController.signal);
  canvas.value.dataset.loadedTiles = tiles.size;
  canvas.value.dataset.pendingTiles = pending.size;
  canvas.value.dataset.lod = lod;
}
watch(() => props.view, () => { viewController.abort(); viewController = new AbortController(); schedule(); });
onMounted(() => {
  const svg = canvas.value.closest("svg");
  const measure = () => { const r = svg.getBoundingClientRect(); viewport.value = { width: r.width, height: r.height }; schedule(); };
  measure();
  if (typeof ResizeObserver !== "undefined") { observer = new ResizeObserver(measure); observer.observe(svg); }
  timer = setInterval(() => { if (!document.hidden) schedule(); }, 1000);
});
onUnmounted(() => { disposed = true; viewController.abort(); observer?.disconnect(); clearInterval(timer); cancelAnimationFrame(frame); for (const t of tiles.values()) t.image.close(); tiles.clear(); });
</script>
<template>
  <foreignObject v-bind="canvasBox" pointer-events="none">
    <div xmlns="http://www.w3.org/1999/xhtml" class="client-map-viewport">
      <canvas ref="canvas" aria-label="原版配色地图" />
      <span v-if="error" class="client-map-error">{{ error }}</span>
    </div>
  </foreignObject>
</template>
<style scoped>
.client-map-viewport, canvas { width: 100%; height: 100%; display: block; image-rendering: pixelated; }
.client-map-viewport { position: relative; }
.client-map-error { position: absolute; inset: 0 auto auto 0; background: #17202de8; color: #ffdb9b; padding: .3em; font-size: 12px; }
</style>
