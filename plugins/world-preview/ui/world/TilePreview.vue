<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import { createWorldRenderer } from "./world-renderer.js";
import ClientMapLayer from "./ClientMapLayer.vue";
const props = defineProps({
  data: Object,
  bounds: Object,
  label: String,
  thumbnail: Boolean,
  boundaryLabel: String,
  markers: { type: Array, default: () => [] },
  showStatus: { type: Boolean, default: true },
});
const canvas = ref(null),
  container = ref(null),
  size = ref({ width: 600, height: 330 }),
  level = ref(1),
  pan = ref({ x: 0, y: 0 }),
  boundary = ref(true),
  status = ref({ pending: 0, errors: [] });
let renderer,
  observer,
  frame,
  timer,
  disposed = false;
let drag;
const view = computed(() => {
  const b = props.bounds || {
    x: 0,
    y: 0,
    width: props.data?.width || 1,
    height: props.data?.height || 1,
  };
  const padding = props.data?.previewId ? 0 : 3,
    ratio = size.value.width / size.value.height;
  const width =
    Math.max(b.width + padding * 2, (b.height + padding * 2) * ratio) /
    level.value;
  return {
    x: b.x + b.width / 2 - width / 2 + pan.value.x,
    y: b.y + b.height / 2 - width / ratio / 2 + pan.value.y,
    width,
    height: width / ratio,
  };
});
const detail = computed(() => size.value.width / view.value.width >= 4);
const border = computed(() => {
  const b = props.bounds;
  if (!b) return {};
  const v = view.value;
  return {
    left: ((b.x - v.x) / v.width) * 100 + "%",
    top: ((b.y - v.y) / v.height) * 100 + "%",
    width: (b.width / v.width) * 100 + "%",
    height: (b.height / v.height) * 100 + "%",
  };
});
const visibleMarkers = computed(() =>
  props.markers
    .filter((m) => Number.isFinite(m.x) && Number.isFinite(m.y))
    .map((m) => ({
      ...m,
      left: ((m.x + 0.5 - view.value.x) / view.value.width) * 100,
      top: ((m.y + 0.5 - view.value.y) / view.value.height) * 100,
    }))
    .filter((m) => m.left >= 0 && m.left <= 100 && m.top >= 0 && m.top <= 100),
);
const imageStyle = computed(() => {
  const v = view.value;
  return {
    left: (-v.x / v.width) * 100 + "%",
    top: (-v.y / v.height) * 100 + "%",
    width: ((props.data?.width || 1) / v.width) * 100 + "%",
    height: ((props.data?.height || 1) / v.height) * 100 + "%",
  };
});
function schedule() {
  if (frame || disposed) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    if (!canvas.value || !renderer) return;
    try {
      status.value = renderer.render(
        view.value,
        size.value.width,
        size.value.height,
      );
    } catch (e) {
      status.value = { errors: [e.message], pending: 0 };
    }
  });
}
function fit() {
  level.value = 1;
  pan.value = { x: 0, y: 0 };
}
function pointerDown(e) {
  if (props.thumbnail || e.button !== 0) return;
  drag = {
    id: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    pan: { ...pan.value },
    scale: view.value.width / size.value.width,
  };
  e.currentTarget.setPointerCapture(e.pointerId);
}
function pointerMove(e) {
  if (!drag || drag.id !== e.pointerId) return;
  pan.value = {
    x: drag.pan.x - (e.clientX - drag.x) * drag.scale,
    y: drag.pan.y - (e.clientY - drag.y) * drag.scale,
  };
}
function reset() {
  renderer?.dispose();
  renderer = null;
  fit();
  status.value = { pending: 0, errors: [] };
  if (props.data?.snapshot && canvas.value)
    try {
      renderer = createWorldRenderer(
        canvas.value,
        props.data.snapshot,
        schedule,
      );
    } catch (e) {
      status.value = { errors: [e.message], pending: 0 };
    }
  schedule();
}
watch(() => props.data, reset);
watch([view, size], schedule);
onMounted(() => {
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(([e]) => {
      if (e.contentRect.width > 0 && e.contentRect.height > 0)
        size.value = {
          width: e.contentRect.width,
          height: e.contentRect.height,
        };
    });
    observer.observe(container.value);
  }
  reset();
  timer = setInterval(() => {
    if (props.data?.snapshot?.live && !document.hidden) schedule();
  }, 1000);
});
onUnmounted(() => {
  disposed = true;
  cancelAnimationFrame(frame);
  clearInterval(timer);
  observer?.disconnect();
  renderer?.dispose();
});
</script>
<template>
  <section
    class="base-tile-preview"
    :class="{ thumbnail }"
    :aria-label="label || '图格预览'"
  >
    <div v-if="!thumbnail" class="preview-tools">
      <span>{{ label || "建筑内容" }}</span>
      <div>
        <button
          :disabled="level <= 1"
          @click="level = Math.max(1, level / 1.5)"
          aria-label="缩小"
        >
          −</button
        ><button
          :disabled="level >= 32"
          @click="level = Math.min(32, level * 1.5)"
          aria-label="放大"
        >
          ＋</button
        ><button @click="fit">适应</button
        ><label v-if="bounds"
          ><input type="checkbox" v-model="boundary" />边界</label
        >
      </div>
    </div>
    <div
      ref="container"
      class="preview-scene"
      @pointerdown="pointerDown"
      @pointermove="pointerMove"
      @pointerup="drag = null"
      @pointercancel="drag = null"
      @lostpointercapture="drag = null"
    >
      <svg
        v-if="data?.map?.tiled"
        :viewBox="`${view.x} ${view.y} ${view.width} ${view.height}`"
        aria-label="地图缩略图"
      >
        <ClientMapLayer :map-data="data" :view="view" />
      </svg>
      <img
        v-else-if="data?.map?.base64"
        :src="`data:image/png;base64,${data.map.base64}`"
        :style="imageStyle"
        alt="存档内容缩略图"
      />
      <canvas ref="canvas" :aria-label="label || '图格内容'" />
      <div
        v-for="marker in visibleMarkers"
        :key="marker.id || marker.label"
        class="preview-point"
        :class="{ 'near-right': marker.left > 65, 'near-top': marker.top < 18 }"
        :style="{ left: marker.left + '%', top: marker.top + '%' }"
        :aria-label="`${marker.label} ${marker.x}, ${marker.y}`"
        role="img"
      >
        <span class="point-dot" />
        <span class="point-label"
          >{{ marker.label }}
          <small>{{ marker.x }}, {{ marker.y }}</small></span
        >
      </div>
      <div v-if="bounds && boundary" class="preview-boundary" :style="border">
        <span v-if="!thumbnail" class="boundary-label"
          >{{ boundaryLabel || "范围边界" }} · {{ bounds.width }} ×
          {{ bounds.height }}</span
        >
        <i
          v-for="corner in ['tl', 'tr', 'bl', 'br']"
          :key="corner"
          :class="['boundary-corner', corner]"
        />
      </div>
      <div v-if="bounds && boundary && !thumbnail" class="boundary-coordinates">
        左上 {{ bounds.x }}, {{ bounds.y }} · 右下
        {{ bounds.x + bounds.width - 1 }}, {{ bounds.y + bounds.height - 1 }}
      </div>
    </div>
    <div
      v-if="
        !thumbnail && (showStatus || status.errors?.length || status.pending)
      "
      class="preview-status"
      role="status"
    >
      <template v-if="status.errors?.length"
        >图格读取失败 <button @click="renderer?.retry()">重试</button></template
      ><template v-else-if="status.pending">正在读取图格…</template
      ><template v-else-if="status.invalidFrames"
        >部分特殊帧尚未适配（{{ status.invalidFrames }}）</template
      ><template v-else>{{
        detail ? "详细图格" : "内容缩略图 · 放大查看图格"
      }}</template>
    </div>
  </section>
</template>
<style scoped>
.preview-point {
  position: absolute;
  z-index: 2;
  pointer-events: none;
  transform: translate(-50%, -50%);
}
.point-dot {
  display: block;
  width: 12px;
  height: 12px;
  box-sizing: border-box;
  border: 3px solid white;
  border-radius: 50%;
  background: #22d3ee;
  box-shadow:
    0 0 0 2px #076074,
    0 2px 8px #0008;
}
.point-label {
  position: absolute;
  bottom: 20px;
  left: -5px;
  display: flex;
  gap: 6px;
  align-items: center;
  white-space: nowrap;
  color: #e5fcff;
  background: #0b303cee;
  padding: 4px 7px;
  border: 1px solid #22d3ee;
  border-radius: 4px;
  font-size: 12px;
}
.point-label small {
  font-size: 10px;
  color: #a9dbe5;
}
.near-right .point-label {
  left: auto;
  right: -5px;
}
.near-top .point-label {
  bottom: auto;
  top: 20px;
}
.base-tile-preview {
  min-width: 0;
}
.preview-tools,
.preview-tools > div {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.preview-tools {
  justify-content: space-between;
  margin-bottom: 8px;
}
.preview-tools label {
  display: flex;
  gap: 4px;
  align-items: center;
  font-size: 12px;
}
.preview-tools button {
  padding: 3px 8px;
}
.preview-scene {
  touch-action: none;
  position: relative;
  aspect-ratio: 20/11;
  overflow: hidden;
  background: var(--input, var(--surface));
  border: 1px solid var(--border);
  border-radius: 5px;
}
.preview-scene canvas,
.preview-scene svg {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  image-rendering: pixelated;
}
.preview-scene img {
  position: absolute;
  image-rendering: pixelated;
  max-width: none;
}
.preview-boundary {
  position: absolute;
  box-sizing: border-box;
  border: 2px solid #ffd166;
  box-shadow:
    0 0 0 1px #18202b,
    0 0 0 9999px #07111b66,
    inset 0 0 0 1px #18202baa;
  pointer-events: none;
}
.boundary-label {
  position: absolute;
  top: 5px;
  left: 5px;
  max-width: calc(100% - 10px);
  padding: 3px 7px;
  color: #18202b;
  background: #ffd166;
  border-radius: 3px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.boundary-corner {
  position: absolute;
  width: 12px;
  height: 12px;
  border: 3px solid #fff4cf;
}
.boundary-corner.tl {
  top: -3px;
  left: -3px;
  border-right: 0;
  border-bottom: 0;
}
.boundary-corner.tr {
  top: -3px;
  right: -3px;
  border-left: 0;
  border-bottom: 0;
}
.boundary-corner.bl {
  bottom: -3px;
  left: -3px;
  border-right: 0;
  border-top: 0;
}
.boundary-corner.br {
  bottom: -3px;
  right: -3px;
  border-left: 0;
  border-top: 0;
}
.boundary-coordinates {
  position: absolute;
  bottom: 8px;
  left: 8px;
  padding: 4px 7px;
  color: #fff4cf;
  background: #101927df;
  border-radius: 3px;
  font-size: 11px;
  pointer-events: none;
}
.thumbnail .preview-boundary {
  border-width: 1px;
}
.thumbnail .boundary-corner {
  width: 5px;
  height: 5px;
  border-width: 1px;
}
.thumbnail .boundary-corner.tl,
.thumbnail .boundary-corner.tr {
  top: -1px;
}
.thumbnail .boundary-corner.bl,
.thumbnail .boundary-corner.br {
  bottom: -1px;
}
.thumbnail .boundary-corner.tl,
.thumbnail .boundary-corner.bl {
  left: -1px;
}
.thumbnail .boundary-corner.tr,
.thumbnail .boundary-corner.br {
  right: -1px;
}
.preview-status {
  color: var(--muted);
  font-size: 12px;
  min-height: 24px;
  margin: 5px 0;
}
.thumbnail .preview-scene {
  aspect-ratio: 4/3;
  border: 0;
}
.thumbnail canvas {
  pointer-events: none;
}
</style>
