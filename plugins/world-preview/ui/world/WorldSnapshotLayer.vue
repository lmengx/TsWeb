<script setup>
import { computed, ref, watch, onMounted, onUnmounted } from "vue";
import { createWorldRenderer } from "./world-renderer.js";
import { canvasFrame, visibleView } from "./geometry.js";
const props = defineProps({
  snapshot: Object,
  view: Object,
  cells: Array,
  side: String,
  historical: Boolean,
  highlights: Array,
  minTilePixels: Number,
});
const canvas = ref(),
  highlightCanvas = ref(),
  viewport = ref({ width: 0, height: 0 }),
  status = ref({ pending: 0, errors: [] });
const renderView = computed(() => visibleView(props.view, viewport.value));
const canvasBox = computed(() => canvasFrame(renderView.value, viewport.value));
let renderer,
  observer,
  refreshTimer,
  frame,
  animationFrame,
  lastAnimation = 0,
  motionPreference,
  mounted = false;
function stopAnimation() {
  cancelAnimationFrame(animationFrame);
  animationFrame = 0;
}
function animate(time) {
  animationFrame = 0;
  if (
    !mounted ||
    document.hidden ||
    !status.value.animated ||
    motionPreference?.matches
  )
    return;
  if (time - lastAnimation >= 1000 / 30) {
    renderer?.animateHighlights(time);
    lastAnimation = time;
  }
  animationFrame = requestAnimationFrame(animate);
}
function syncAnimation() {
  stopAnimation();
  renderer?.animateHighlights(performance.now(), !!motionPreference?.matches);
  if (
    mounted &&
    status.value.animated &&
    !document.hidden &&
    !motionPreference?.matches
  )
    animationFrame = requestAnimationFrame(animate);
}
function schedule() {
  if (!mounted || frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    if (!renderer || !canvas.value) return;
    const r = canvas.value.getBoundingClientRect();
    try {
      status.value = renderer.render(
        renderView.value,
        r.width,
        r.height,
        props.cells,
        props.side,
        props.highlights,
        props.minTilePixels,
      );
      syncAnimation();
    } catch (e) {
      status.value = { pending: 0, errors: [e.message] };
    }
  });
}
function reset() {
  stopAnimation();
  renderer?.dispose();
  renderer = null;
  if (
    !props.snapshot ||
    (!props.historical && props.snapshot.format !== "tsweb-tiles-v1")
  )
    return;
  try {
    renderer = createWorldRenderer(
      canvas.value,
      props.snapshot,
      schedule,
      props.historical,
      highlightCanvas.value,
    );
    schedule();
  } catch (e) {
    status.value = { pending: 0, errors: [e.message] };
  }
}
watch(
  () => props.snapshot,
  () => {
    if (mounted) reset();
  },
);
// Callers replace camera objects and group arrays; avoid traversing every
// historical field again on every pan or zoom.
watch(() => [renderView.value, props.cells, props.side, props.highlights, props.minTilePixels], schedule);
onMounted(() => {
  mounted = true;
  const svg = canvas.value.closest("svg");
  const measure = () => {
    const r = svg.getBoundingClientRect();
    viewport.value = { width: r.width, height: r.height };
    schedule();
  };
  measure();
  motionPreference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  motionPreference?.addEventListener("change", syncAnimation);
  document.addEventListener("visibilitychange", syncAnimation);
  reset();
  refreshTimer = setInterval(() => { if (props.snapshot?.live && !document.hidden) schedule(); }, 1000);
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(measure);
    observer.observe(svg);
  }
});
onUnmounted(() => {
  mounted = false;
  cancelAnimationFrame(frame);
  stopAnimation();
  motionPreference?.removeEventListener("change", syncAnimation);
  document.removeEventListener("visibilitychange", syncAnimation);
  observer?.disconnect();
  clearInterval(refreshTimer);
  renderer?.dispose();
});
defineExpose({ inspect: (x, y) => renderer?.inspect(x, y) });
</script>
<template>
  <foreignObject
    v-bind="canvasBox"
    class="world-tile-layer"
    pointer-events="none"
  >
    <div xmlns="http://www.w3.org/1999/xhtml" class="world-tile-viewport">
      <canvas ref="canvas" aria-label="逐格贴图快照" />
      <canvas
        ref="highlightCanvas"
        class="world-chest-highlight"
        aria-hidden="true"
      />
    </div>
  </foreignObject>
  <foreignObject
    v-if="status.errors?.length || status.pending || status.invalidFrames"
    :x="renderView.x"
    :y="renderView.y"
    :width="renderView.width"
    :height="renderView.height"
    pointer-events="none"
  >
    <div
      xmlns="http://www.w3.org/1999/xhtml"
      class="world-tile-status"
      :style="{ fontSize: `${Math.max(view.width / 70, view.height / 35)}px` }"
    >
      <span v-if="status.errors?.length"
        >贴图读取失败（{{ status.errors.length }}）
        <button
          style="pointer-events: auto"
          @pointerdown.stop
          @click.stop="renderer?.retry()"
        >
          重试
        </button></span
      >
      <span v-else-if="status.pending">正在读取详细图格…</span>
      <span v-else>部分特殊帧尚未适配（{{ status.invalidFrames }}）</span>
    </div>
  </foreignObject>
</template>
<style scoped>
.world-tile-viewport,
.world-tile-viewport canvas {
  width: 100%;
  height: 100%;
  display: block;
  image-rendering: pixelated;
}
.world-tile-viewport {
  position: relative;
}
.world-chest-highlight {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.world-tile-status {
  width: max-content;
  max-width: 95%;
  padding: 0.3em 0.6em;
  background: #17202de8;
  color: #ffdb9b;
  line-height: 1.5;
}
</style>
