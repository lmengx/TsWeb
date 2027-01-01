<script setup>
import { computed, ref, useId, watch, onMounted, onUnmounted } from "vue";
import { worldAt, tileAt, selection, clusterActivities } from "./geometry.js";
import {
  fitClientMap,
  focusClientMap,
  zoomClientMap,
  panClientMap,
  resizeClientMap,
  mapScale,
  mapCamera,
} from "./client-map.js";
import WorldSnapshotLayer from "./WorldSnapshotLayer.vue";
import HistoryIcon from "./HistoryIcon.vue";
import ClientMapLayer from "./ClientMapLayer.vue";
import { outlinePath } from "./outline.js";
import { levels, pointAtlas, nearestPoint, visibleCoverage } from "./coverage.js";
import { describeCell } from "./world-renderer.js";
import {
  terrainChange,
  terrainSummary,
  terrainAuxiliary,
  changeColors,
  changeLabels,
} from "./terrain-review.js";
const props = defineProps({
  query: Object,
  blocks: Array,
  bounds: Object,
  conflicts: { type: Array, default: () => [] },
  focus: Object,
  detailFocusOnly: Boolean,
  activities: Array,
  selectedActivity: String,
  compact: Boolean,
  allowSelection: Boolean,
  selectionMode: { type: String, default: "select" },
});
const panel = ref(null),
  fullscreen = ref(false),
  fullscreenError = ref("");
const fullscreenSupported =
  typeof document !== "undefined" &&
  !!document.documentElement.requestFullscreen;
function fullscreenTarget() {
  // Keep map mode, selection count and preview controls inside fullscreen.
  return panel.value?.closest(".we-map-stage") || panel.value;
}
function syncFullscreen() {
  fullscreen.value = document.fullscreenElement === fullscreenTarget();
}
async function toggleFullscreen() {
  fullscreenError.value = "";
  try {
    if (fullscreen.value) await document.exitFullscreen();
    else await fullscreenTarget().requestFullscreen();
  } catch {
    fullscreenError.value = "全屏打开失败，可使用滚轮或放大按钮查看。";
  }
}
onMounted(() => document.addEventListener("fullscreenchange", syncFullscreen));
onUnmounted(() =>
  document.removeEventListener("fullscreenchange", syncFullscreen),
);
const emit = defineEmits(["select", "locate", "conflict", "activity", "numbered"]);
const svg = ref(),
  view = ref({ x: 0, y: 0, width: 1, height: 1 }),
  cursor = ref(null),
  drag = ref(null),
  pan = ref(false);
const tileLayer = ref(null),
  tileInfo = ref(""),
  detailed = ref(true);
const viewport = ref({ width: 500, height: 310 });
// Keep the multi-megabyte PNG URL stable across every camera update.
const mapImage = computed(
  () => `data:image/png;base64,${props.query.map.base64}`,
);
let overview = true;
let autoFocus = null;
const layer = ref("changes");
const viewBox = computed(
  () =>
    `${view.value.x} ${view.value.y} ${view.value.width} ${view.value.height}`,
);
function fit() {
  autoFocus = null;
  cursor.value = null;
  if (props.query.markSize) layer.value = "all";
  else if (props.selectedActivity && props.focus?.cells) layer.value = "pins";
  overview = true;
  view.value = fitClientMap(props.query, viewport.value);
}
watch(
  [() => props.query.world, () => props.query.width, () => props.query.height],
  fit,
  { immediate: true },
);
watch(
  () => props.focus,
  (b) => {
    if (b) {
      layer.value = props.query.markSize && !b.cells ? "all" : "changes";
      centerOn(b);
    } else if (props.activities) {
      layer.value = "changes";
      fit();
    }
  },
  { immediate: true },
);
function centerOn(b) {
  cursor.value = null;
  autoFocus = props.query.markSize ? b : null;
  overview = false;
  if (!props.activities) {
    view.value = focusClientMap(b, props.query, viewport.value);
    return;
  }
  // Fit the entire operation, leaving room for the floating controls.
  const { width, height } = viewport.value;
  const area = props.query.markSize && !b.cells;
  // Keep the corners clear of the toolbars on shorter screens.
  const available = area
    ? Math.min(height * 0.76, Math.max(height * 0.52, height - 124))
    : height * 0.6;
  const singleTile = area && b.width === 1 && b.height === 1;
  const scale = Math.min(
    singleTile ? Math.max(20, mapScale(view.value, viewport.value)) : 20,
    (width * (area ? 0.90 : 0.84)) / b.width,
    available / b.height,
  );
  view.value = mapCamera(
    { x: b.x + b.width / 2, y: b.y + b.height / 2 },
    scale,
    props.query,
    viewport.value,
  );
}
function point(e) {
  return tileAt(
    e.clientX,
    e.clientY,
    svg.value.getBoundingClientRect(),
    view.value,
    props.query,
  );
}
function down(e) {
  if (e.button !== 0 && e.button !== 1) return;
  e.preventDefault();
  svg.value.setPointerCapture(e.pointerId);
  const p = point(e);
  cursor.value = p;
  drag.value = {
    start: p,
    pan:
      (props.activities && !props.allowSelection) ||
      (props.allowSelection ? props.selectionMode === "pan" : pan.value) ||
      e.shiftKey ||
      e.button === 1,
    x: e.clientX,
    y: e.clientY,
    original: { ...view.value },
  };
  if (!drag.value.pan) {
    if (inspecting.value) layer.value = "changes";
    if (!props.query.markSize) emit("select", selection(p, p));
  }
}
function move(e) {
  cursor.value = point(e);
  hover.value = !drag.value && atlas.value
    ? nearestPoint(atlas.value, worldAt(e.clientX,e.clientY,svg.value.getBoundingClientRect(),view.value),pixelScale.value)
    : null;
  if (!props.compact && detailed.value && props.query.snapshot && view.value.width < 160)
    tileInfo.value = describeCell(
      tileLayer.value?.inspect(cursor.value.x, cursor.value.y),
    );
  else tileInfo.value = "";
  if (!drag.value) return;
  if (!drag.value.pan) {
    if (!props.query.markSize) emit("select", selection(drag.value.start, cursor.value));
    return;
  }
  const d = drag.value;
  autoFocus = null;
  overview = false;
  view.value = panClientMap(
    d.original,
    e.clientX - d.x,
    e.clientY - d.y,
    props.query,
    viewport.value,
  );
}
const rectangle = computed(() => props.query.markSize && drag.value && !drag.value.pan
  ? selection(drag.value.start, cursor.value || drag.value.start) : props.bounds);
const selectionFrame = computed(() => {
  if (!rectangle.value || !props.compact || !props.query.markSize) return null;
  const { x, y, width, height } = rectangle.value;
  const right = x + width, bottom = y + height;
  const arm = Math.min(width / 3, height / 3, 14 / pixelScale.value);
  const viewRect = view.value;
  return {
    shade: `M${viewRect.x} ${viewRect.y}h${viewRect.width}v${viewRect.height}h-${viewRect.width}Z M${x} ${y}h${width}v${height}h-${width}Z`,
    corners: `M${x} ${y + arm}v-${arm}h${arm} M${right - arm} ${y}h${arm}v${arm} M${right} ${bottom - arm}v${arm}h-${arm} M${x + arm} ${bottom}h-${arm}v-${arm}`,
  };
});
function up(e) {
  const d = drag.value;
  drag.value = null;
  if (!d || e.type !== "pointerup") return;
  const tap = e.button === 0 && !e.shiftKey && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5;
  if (tap && allEdits.value && atlas.value) {
    const p = nearestPoint(atlas.value, worldAt(e.clientX, e.clientY, svg.value.getBoundingClientRect(), view.value), pixelScale.value);
    if (p) {
      hover.value = null;
      centerOn(p);
      return;
    }
  }
  if (props.query.markSize && !d.pan) {
    emit("select", selection(d.start, point(e)));
  } else if (tap && allEdits.value && exact.value && props.allowSelection && !inspecting.value) {
    const p = point(e);
    if (hitTile(p)) emit("select", selection(p,p));
  }
}
function wheel(e) {
  autoFocus = null;
  const factor = e.deltaY > 0 ? 1.25 : 0.8;
  if (!props.query.markSize) return scale(factor);
  const at = worldAt(e.clientX,e.clientY,svg.value.getBoundingClientRect(),view.value);
  const old = view.value;
  const next = zoomClientMap(old, factor, props.query, viewport.value);
  const ratio = next.width / old.width;
  overview = false;
  view.value = mapCamera({
    x: at.x + (old.x + old.width/2 - at.x) * ratio,
    y: at.y + (old.y + old.height/2 - at.y) * ratio,
  }, mapScale(next, viewport.value), props.query, viewport.value);
  cursor.value = point(e);
}
function scale(factor) {
  cursor.value = null;
  autoFocus = null;
  overview = false;
  view.value = zoomClientMap(view.value, factor, props.query, viewport.value);
}
const pixelScale = computed(() => mapScale(view.value, viewport.value));
const minTilePixels = computed(() => {
  if (!props.query.markSize || !props.bounds) return 4;
  return viewport.value.width <= 520 ? 1.5 : 2;
});
const exact = computed(() => pixelScale.value >= minTilePixels.value);
watch(exact, (detail) => {
  if (!detail && props.query.markSize && inspecting.value && layer.value === "changes")
    layer.value = "all";
});
const focusedActivity = computed(() =>
  props.activities?.find((a) => a.key === props.selectedActivity),
);

watch(layer, (value) => {
  if (props.compact) detailed.value = value !== "colors";
  if (props.activities) emit("numbered", value === "pins");
});
const inspecting = computed(
  () => !!focusedActivity.value && !!props.focus?.cells,
);
const showFocusColors = computed(
  () => !inspecting.value || layer.value === "changes",
);

const displayedActivityPins = computed(() =>
  (inspecting.value || props.query.markSize) && layer.value !== "pins" ? [] : activityPins.value,
);
const focusedCells = computed(() =>
  (props.focus?.cells || [])
    .filter((c) => !props.activities || !terrainAuxiliary(c))
    .map((c) => ({ ...c, kind: terrainChange(c) })),
);
const focusOutline = computed(() => outlinePath(focusedCells.value));
const focusFills = computed(() => {
  const kinds = new Map();
  for (const c of focusedCells.value) {
    if (!kinds.has(c.kind)) kinds.set(c.kind, []);
    kinds.get(c.kind).push(c);
  }
  return Array.from(kinds, ([kind, cells]) => ({
    kind, d: kinds.size === 1 ? focusOutline.value : outlinePath(cells),
  }));
});
const focusStroke = computed(() => focusFills.value.length === 1
  ? changeColors[focusFills.value[0].kind] : "#ecfeff");
const changeSymbols = {
  removed: "−",
  placed: "+",
  replaced: "↔",
  adjusted: "•",
  unchanged: "=",
  unknown: "?",
};
const changeKey = computed(() => terrainSummary(focusedCells.value));
const focusKinds = computed(() => [
  ...new Set(focusedCells.value.map((c) => c.kind)),
]);
// A small fixed number of SVG paths avoids creating thousands of DOM
// elements and keeps panning independent of the event and page counts.
const hover = ref(null);
const allEdits = computed(() => !!props.query.markSize && !!props.activities &&
  (layer.value === "all" || (!inspecting.value && layer.value === "changes")));
const bucketStep = computed(() => 2 ** Math.max(0, Math.round(Math.log2(10 / pixelScale.value))));
const atlas = computed(() => allEdits.value && !exact.value && props.query.marks?.length
  ? pointAtlas(props.query.marks,props.query.markSize,props.query.width,props.query.height,bucketStep.value)
  : null);
watch([view,atlas], () => { hover.value = null; });
const focusGlyph = {
  placed: "M-.23 0H.23M0 -.23V.23", removed: "M-.23 0H.23",
  replaced: "M-.24 0H.24M.1 -.14L.24 0 .1 .14M-.1 -.14L-.24 0 -.1 .14",
  adjusted: "M0 -.18L.18 0 0 .18 -.18 0Z",
};
// A single world-aligned pattern marks the centre of each changed tile, even
// inside a connected outline. Never infer individual hits from coarse bins.
const markTiles = ref(false);
const tilePattern = "history-edits-" + useId();
const precise = computed(() => props.query.markSize === 1 || !!props.query.occupied);
const canMarkTiles = computed(() => exact.value && pixelScale.value >= 6 && props.query.markSize &&
  (allEdits.value ? precise.value : inspecting.value && layer.value === "changes"));
const showDots = computed(() => markTiles.value && canMarkTiles.value &&
  (allEdits.value || pixelScale.value < 13));
const dotRadius = computed(() => Math.min(.20, 3.2 / pixelScale.value));
const repeatedTiles = computed(() => props.query.markSize === 1
  ? outlinePath((props.query.marks || []).filter(m => m.count > 1)) : "");
const distinguishRepeats = computed(() => allEdits.value && exact.value && pixelScale.value >= 4 && !!repeatedTiles.value);
const tileCounts = computed(() => new Map(
  (props.query.marks || []).map(m => [m.y * props.query.width + m.x, m.count]),
));
function hitTile({x,y}) {
  const q = props.query;
  if (!q.occupied) return q.markSize === 1 && tileCounts.value.has(y*q.width+x);
  const block = q.occupied[((y >> 6) << 16) | (x >> 6)];
  return !!block && !!(atob(block).charCodeAt((y&63)*8+((x&63)>>3)) & (1 << (x&7)));
}
const hoverTile = computed(() => !drag.value && cursor.value && exact.value && allEdits.value &&
  props.allowSelection && !inspecting.value && hitTile(cursor.value));
const hoverCount = computed(() => hoverTile.value && props.query.markSize === 1
  ? tileCounts.value.get(cursor.value.y * props.query.width + cursor.value.x) : null);
const hoverChange = computed(() => {
  if (!cursor.value || drag.value || !exact.value || !inspecting.value || layer.value !== "changes") return null;
  const {x,y} = cursor.value;
  return focusedCells.value.find(c => c.x === x && c.y === y)?.kind;
});
// The snapshot gives tile and wall IDs but not the item style. Do not guess
// a particular item when multiple styles share the same tile ID.
const materialNames = computed(() => {
  const names = new Map();
  for (const b of props.blocks || []) {
    const key = b.tile >= 0 ? "t" + b.tile : "w" + b.wall;
    names.set(key, names.has(key) && names.get(key) !== b.name ? null : b.name);
  }
  return names;
});
const material = computed(() => {
  if (!props.compact || !cursor.value || !detailed.value) return "";
  const cell = tileLayer.value?.inspect?.(cursor.value.x, cursor.value.y);
  if (!cell?.loaded) return "";
  const result = [];
  if (cell.id >= 0) result.push(materialNames.value.get("t" + cell.id) || "方块 #" + cell.id);
  if (cell.wall > 0) result.push(materialNames.value.get("w" + cell.wall) || "墙 #" + cell.wall);
  return result.join(" / ") || "空格";
});
// Keep the readout away from the tile and its neighbours.
const hintAbove = computed(() => cursor.value &&
  (cursor.value.y + .5 - view.value.y) / view.value.height > .70);
// Recompute dense masks only when the camera crosses a block boundary.
// Include an extra tile so clipping cannot create a border inside the viewport.
const maskWindow = computed(() => {
  const {x,y,width,height} = view.value;
  return [Math.floor((x-1)/64), Math.floor((y-1)/64),
    Math.ceil((x+width+1)/64), Math.ceil((y+height+1)/64)].join(",");
});
const tileOutline = computed(() => {
  const { occupied, marks, markSize, width, height } = props.query;
  if (!occupied) {
    if (markSize === 1) return outlinePath(marks || []);
    // Older backends may only supply the approximate extent of a bin.
    return (marks || []).map(({x,y}) => {
      const w = Math.min(markSize, width - x), h = Math.min(markSize, height - y);
      return `M${x} ${y}h${w}v${h}h-${w}Z`;
    }).join("");
  }
  const [left, top, right, bottom] = maskWindow.value.split(",").map(Number);
  const cells = [];
  visibleCoverage(occupied, {
    x:left*64, y:top*64, width:(right-left)*64, height:(bottom-top)*64,
  }, cells);
  return outlinePath(cells);
});
const visibleMarks = computed(() =>
  props.activities || (props.detailFocusOnly && exact.value)
    ? []
    : props.query.marks || [],
);
const openCluster = ref(null);
watch(layer, () => {
  openCluster.value = null;
});
const activityPins = computed(() =>
  clusterActivities(props.activities || [], view.value, viewport.value),
);
const expandedActivities = computed(() =>
  activityPins.value.find((p) => p.key === openCluster.value),
);
function chooseActivity(activity) {
  openCluster.value = null;
  emit("activity", activity.key);
}
function activatePin(pin) {
  if (pin.items.length === 1) chooseActivity(pin.items[0]);
  else openCluster.value = openCluster.value === pin.key ? null : pin.key;
}
watch(
  () => [view.value, props.activities],
  () => {
    openCluster.value = null;
  },
);
const conflictCells = computed(() =>
  props.conflicts.flatMap((c) => c.cells || c.current || []),
);
let observer;
onMounted(() => {
  if (typeof ResizeObserver === "undefined") return;
  observer = new ResizeObserver(([entry]) => {
    if (entry.contentRect.width && entry.contentRect.height) {
      const next = {
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      };
      if (autoFocus) {
        viewport.value = next;
        centerOn(autoFocus);
        return;
      }
      view.value = overview
        ? fitClientMap(props.query, next)
        : resizeClientMap(view.value, viewport.value, next, props.query);
      viewport.value = next;
    }
  });
  observer.observe(svg.value);
});
onUnmounted(() => observer?.disconnect());
const markerScale = computed(() =>
  Math.max(
    view.value.width / viewport.value.width,
    view.value.height / viewport.value.height,
  ),
);
const pins = computed(() => {
  const size = markerScale.value * 56,
    groups = new Map();
  for (const m of visibleMarks.value) {
    if (
      m.x + 8 < view.value.x ||
      m.y + 8 < view.value.y ||
      m.x > view.value.x + view.value.width ||
      m.y > view.value.y + view.value.height
    )
      continue;
    const key = `${Math.floor(m.x / size)},${Math.floor(m.y / size)}`;
    if (!groups.has(key))
      groups.set(key, { key, x: 0, y: 0, count: 0, marks: [] });
    const g = groups.get(key);
    g.x += (m.x + 4) * m.count;
    g.y += (m.y + 4) * m.count;
    g.count += m.count;
    g.marks.push(m);
  }
  return [...groups.values()].map((g) => {
    const x = g.x / g.count,
      y = g.y / g.count;
    const minX = Math.min(...g.marks.map((m) => m.x)),
      minY = Math.min(...g.marks.map((m) => m.y));
    const bounds = {
      x: minX,
      y: minY,
      width: Math.max(...g.marks.map((m) => m.x + 8)) - minX,
      height: Math.max(...g.marks.map((m) => m.y + 8)) - minY,
    };
    return {
      ...g,
      x,
      y,
      bounds,
      chosen:
        props.focus &&
        bounds.x < props.focus.x + props.focus.width &&
        props.focus.x < bounds.x + bounds.width &&
        bounds.y < props.focus.y + props.focus.height &&
        props.focus.y < bounds.y + bounds.height,
    };
  });
});
</script>
<template>
  <section
    ref="panel"
    class="map-panel"
    :class="{ compact }"
    :data-tool="allowSelection ? selectionMode : undefined"
    tabindex="0"
    @keydown.m.prevent="fullscreenSupported && toggleFullscreen()"
    @keydown.esc="openCluster = null"
  >
    <div class="map-tools">
      <div>
        <button type="button" @click="scale(0.5)" aria-label="放大地图">
          <HistoryIcon name="plus" /></button
        ><button type="button" @click="scale(2)" aria-label="缩小地图">
          <HistoryIcon name="minus" /></button
        ><button type="button" @click="fit">全图</button
        ><button v-if="compact && query.markSize && activities && bounds && !inspecting" type="button"
          aria-label="回到选区" title="回到选区" @click="centerOn(bounds)"><HistoryIcon name="locate" /></button
        ><button
          v-if="query.snapshot && !compact"
          type="button"
          :title="
            detailed
              ? '放大后显示实景贴图，点击改用色块地图'
              : '点击启用实景贴图'
          "
          :aria-pressed="detailed"
          @click="detailed = !detailed"
        >
          {{ detailed ? "实景贴图" : "色块地图" }}</button
        ><button
          v-if="!activities"
          type="button"
          :aria-pressed="pan"
          @click="pan = !pan"
        >
          {{ pan ? "拖动平移" : "拖动框选" }}
        </button>
        <button
          v-if="fullscreenSupported"
          type="button"
          :aria-pressed="fullscreen"
          :aria-label="fullscreen ? '退出全屏' : '全屏查看'"
          :title="fullscreen ? '退出全屏' : '全屏查看'"
          @click="toggleFullscreen"
        >
          <span v-if="!compact">{{ fullscreen ? "退出全屏" : "全屏查看" }}</span
          ><HistoryIcon v-else name="expand" />
        </button>
      </div>
      <span v-if="!compact">{{
        cursor ? `图格 ${cursor.x}, ${cursor.y}` : "滚轮缩放 · Shift 拖动平移"
      }}</span>
    </div>
    <p v-if="fullscreenError" role="status">{{ fullscreenError }}</p>
    <label v-if="query.markSize && activities && !inspecting" class="atlas-controls">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
        <path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/>
      </svg>
      <select aria-label="地图图层" :value="allEdits ? 'all' : layer" @change="layer = $event.target.value">
        <option value="all">全部编辑</option>
        <option value="pins">本页编号</option>
        <option value="base">仅底图</option>
      </select>
    </label>
    <div v-if="atlas" class="atlas-key" role="group" aria-label="点位颜色图例">
      <b>格次</b><span v-for="level in levels" :key="level.min"><i :style="{background:level.color}"/>{{ level.label }}</span>
    </div>
    <div v-else-if="(allEdits && exact) || canMarkTiles" class="atlas-key tile-key" aria-label="历史变动格">
      <template v-if="allEdits">
        <span><i :class="{ dotted: showDots }"/>{{ precise ? "变动" : "编辑范围" }}</span>
        <span v-if="distinguishRepeats"><i :class="showDots ? 'repeated' : 'multi-edge'"/>多次</span>
      </template>
      <button v-if="canMarkTiles" type="button" class="marker-toggle"
        :aria-pressed="markTiles" title="切换逐格标记，关闭后保留轮廓" @click="markTiles = !markTiles">
        <i aria-hidden="true" />逐格标记
      </button>
    </div>
    <div v-if="inspecting" class="activity-focus-bar">
      <div class="activity-layers" role="group" aria-label="地图显示内容">
        <button
          class="activity-return"
          :aria-label="'重新定位操作 ' + focusedActivity.number"
          title="重新定位到当前操作"
          @click="
            layer = 'changes';
            centerOn(focus);
          "
        >
          <b class="activity-focus-number">{{ focusedActivity.number }}</b>
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <circle cx="12" cy="12" r="7" />
            <path d="M12 1v6m0 10v6M1 12h6m10 0h6" />
          </svg>
        </button>
        <select
          aria-label="地图显示内容"
          v-model="layer"
          class="activity-layer-select"
        >
          <option value="changes">改动图格</option>
          <option value="base">仅看底图</option>
          <option v-if="query.markSize" value="all">全部编辑</option>
          <option value="pins">本页编号</option>
          <option v-if="query.snapshot" value="colors">色块地图</option>
        </select>
      </div>
      <div class="activity-key" role="status">
        <template v-if="layer === 'changes'">
          <span v-for="item in changeKey" :key="item.kind"
            ><i :style="{ borderColor: item.color }" />{{ item.label }}
            {{ item.count }} 格</span
          >
          <span v-if="!changeKey.length">仅贴图同步，无独立改动图格</span>
        </template>
        <span v-else-if="layer === 'all'">全图查询范围</span>
        <span v-else-if="layer === 'base' || layer === 'colors'"
          >当前地图 · 已隐藏操作标记{{ bounds ? "与选区" : "" }}</span
        >
        <span v-else>{{
          activityPins.length
            ? "编号对应编辑记录，点击可切换操作"
            : "视野内无操作，点击全图查看"
        }}</span>
      </div>
    </div>
    <svg
      ref="svg"
      class="map hd-map-svg"
      :data-map-mode="detailed && exact ? 'sprites' : 'client'"
      :viewBox="viewBox"
      role="img"
      :aria-label="
        activities
          ? query.markSize && selectionMode === 'select' ? '世界编辑地图，拖框查询选区历史' : '世界编辑地图，点击编号查看操作'
          : '当前世界地图和玩家编辑区域，拖动框选回退范围'
      "
      @pointerdown="down"
      @pointermove="move"
      @pointerleave="cursor = null; hover = null"
      @pointerup="up"
      @pointercancel="up"
      @lostpointercapture="up"
      @wheel.prevent="wheel"
      :class="{ 'point-hover': hover, 'tile-hover': hoverTile }"
    >
      <image
        v-if="query.map.base64"
        :href="mapImage"
        x="0"
        y="0"
        :width="query.width"
        :height="query.height"
        :style="{ imageRendering: pixelScale >= 1 ? 'pixelated' : 'auto' }"
      />
      <ClientMapLayer
        v-if="query.map.tiled"
        :key="query.mapId"
        :map-data="query"
        :view="view"
      />
      <WorldSnapshotLayer
        v-if="detailed && exact && query.snapshot"
        ref="tileLayer"
        :snapshot="query.snapshot"
        :min-tile-pixels="minTilePixels"
        :view="view"
      />
      <defs v-if="markTiles && canMarkTiles">
        <pattern :id="tilePattern" width="1" height="1" patternUnits="userSpaceOnUse">
          <rect v-if="pixelScale >= 10" width="1" height="1" fill="none"
            stroke="#041425" stroke-opacity=".56" :stroke-width="1 / pixelScale" />
          <circle v-if="showDots" class="tile-dot" cx=".5" cy=".5" :r="dotRadius"
            fill="#8ffaff" stroke="#071425" :stroke-width="Math.min(.14, 1.45 / pixelScale)" />
        </pattern>
        <pattern v-if="distinguishRepeats" :id="tilePattern + '-repeat'" width="1" height="1" patternUnits="userSpaceOnUse">
          <rect x="-.95" y="-.95" width="1.9" height="1.9" rx=".22"
            :transform="'translate(.5 .5) rotate(45) scale(' + (dotRadius * 1.3) + ')'"
            fill="#ffdb59" stroke="#1f1920" stroke-width=".4" />
        </pattern>
      </defs>
      <g v-if="allEdits && query.marks?.length" class="map-coverage" pointer-events="none">
        <rect v-if="atlas" :width="query.width" :height="query.height" fill="#020818" opacity=".55" />
        <g v-if="atlas" class="edit-points" fill="none" stroke-linecap="round">
          <path v-for="b in atlas.bands" :key="'halo'+b.min" :d="b.d"
            stroke="#041424" :stroke-width="(b.diameter+3.2)*markerScale" />
          <path v-for="b in atlas.bands" :key="b.min" :d="b.d"
            :stroke="b.color" :stroke-width="b.diameter*markerScale" />
          <path v-for="b in atlas.bands.filter(b=>b.min>=50)" :key="'center'+b.min" :d="b.d"
            stroke="#fffbe8" :stroke-width="3*markerScale" />
          <circle v-if="hover" :cx="hover.cx" :cy="hover.cy" :r="(hover.diameter/2+3)*markerScale"
            stroke="white" :stroke-width="1.7*markerScale" />
        </g>
        <g v-else class="edit-tiles" stroke-linejoin="round">
          <path :d="tileOutline" :fill="showDots ? 'url(#' + tilePattern + ')' : 'none'"
            stroke="#061426" stroke-opacity=".83" stroke-width="3.2" vector-effect="non-scaling-stroke" />
          <path :d="tileOutline" fill="none" stroke="#69fbff"
            stroke-width="1.45" vector-effect="non-scaling-stroke" />
          <g v-if="distinguishRepeats">
            <path v-if="!showDots" :d="repeatedTiles" fill="none" stroke="#241a0a"
              stroke-width="3" stroke-opacity=".7" vector-effect="non-scaling-stroke"/>
            <path class="repeated-edits" :d="repeatedTiles"
              :fill="showDots ? 'url(#' + tilePattern + '-repeat)' : 'none'"
              :stroke="showDots ? 'none' : '#ffda64'" stroke-width="1.4" vector-effect="non-scaling-stroke" />
          </g>
        </g>
      </g>
      <rect
        v-for="m in visibleMarks"
        :key="`${m.x},${m.y}`"
        :x="m.x"
        :y="m.y"
        :width="8"
        :height="8"
        fill="#22d3ee"
        :opacity="Math.min(0.78, 0.25 + Math.log2(m.count + 1) / 15)"
        stroke="#67e8f9"
        stroke-width="1"
        vector-effect="non-scaling-stroke"
      />
      <g
        v-if="focus && focus.cells && showFocusColors"
        class="focus-cell-overlay"
        pointer-events="none"
      >
        <g v-for="band in focusFills" :key="band.kind" :data-kind="band.kind">
          <path v-if="exact && query.markSize && focusFills.length > 1" :d="band.d"
            fill="none" :stroke="changeColors[band.kind]" stroke-width="1.75" vector-effect="non-scaling-stroke" />
        </g>
        <path v-if="markTiles && canMarkTiles" :d="focusOutline"
          :fill="'url(#' + tilePattern + ')'" />
        <path v-if="exact" :d="focusOutline" fill="none" stroke="#09111e" stroke-width="4"
          stroke-linejoin="round" vector-effect="non-scaling-stroke" />
        <path class="focus-outline" :d="focusOutline" fill="none" :stroke="focusStroke"
          :stroke-width="exact ? 2 : 1" stroke-linejoin="round"
          :stroke-dasharray="focusKinds.every(k=>['unchanged','unknown'].includes(k)) ? '3 2' : undefined"
          vector-effect="non-scaling-stroke" />
        <g v-if="markTiles && query.markSize && pixelScale >= 13" fill="none" stroke-linecap="round" stroke-linejoin="round">
          <g v-for="c in focusedCells" :key="c.x+','+c.y" :transform="'translate('+(c.x+.5)+' '+(c.y+.5)+')'">
            <path v-if="focusGlyph[c.kind]" :d="focusGlyph[c.kind]" stroke="#071222" stroke-width=".21" />
            <path v-if="focusGlyph[c.kind]" :d="focusGlyph[c.kind]" stroke="#fff" stroke-width=".114" />
            <title>{{ changeLabels[c.kind] }} · {{ c.x }},{{ c.y }}</title>
          </g>
        </g>
      </g>
      <rect
        v-for="c in exact ? conflicts.filter(c => !(c.cells || c.current)?.length) : conflicts"
        :key="c.id"
        v-bind="c.bounds"
        fill="#fb7185"
        fill-opacity=".18"
        stroke="#fb7185"
        vector-effect="non-scaling-stroke"
        stroke-width="2"
      />
      <path v-if="exact && conflictCells.length" :d="outlinePath(conflictCells)"
        fill="#fb7185" fill-opacity=".35" stroke="#fb7185" stroke-width="1.5"
        stroke-linejoin="round" vector-effect="non-scaling-stroke" />
      <g v-if="selectionFrame && (!inspecting || (drag && !drag.pan))" pointer-events="none">
        <path :d="selectionFrame.shade" fill="#06101f" fill-opacity=".27" fill-rule="evenodd" />
        <rect v-bind="rectangle" fill="none" stroke="#c6fffc" stroke-width="1.25"
          :stroke-dasharray="drag && !drag.pan ? '6 4' : null" vector-effect="non-scaling-stroke" />
        <path :d="selectionFrame.corners" fill="none" stroke="#f0fffd" stroke-linecap="square"
          stroke-width="3" vector-effect="non-scaling-stroke" />
      </g>
      <g v-else-if="rectangle && (!inspecting || (drag && !drag.pan))" pointer-events="none">
        <rect v-bind="rectangle" fill="#54dcec" fill-opacity=".055" stroke="#072137" stroke-opacity=".85"
          stroke-width="3.5" vector-effect="non-scaling-stroke" />
        <rect v-bind="rectangle" fill="none" stroke="#99f6ff" stroke-width="2"
          :stroke-dasharray="drag && !drag.pan ? '6 4' : null" vector-effect="non-scaling-stroke" />
      </g>
      <g v-if="hoverTile || hoverChange" pointer-events="none" class="tile-highlight">
        <rect :x="cursor.x" :y="cursor.y" width="1" height="1" fill="none"
          stroke="#071425" stroke-width="4.5" vector-effect="non-scaling-stroke" />
        <rect :x="cursor.x" :y="cursor.y" width="1" height="1" fill="none"
          stroke="#fff395" stroke-width="2.25" vector-effect="non-scaling-stroke" />
      </g>
      <g
        v-for="p in displayedActivityPins"
        :key="p.key"
        class="activity-map-pin"
        :style="allowSelection && selectionMode === 'select' ? { pointerEvents: 'none' } : null"
        :class="{ chosen: p.items.some((a) => a.key === selectedActivity) }"
        role="button"
        tabindex="0"
        :aria-expanded="p.items.length > 1 ? openCluster === p.key : undefined"
        :aria-label="
          p.items.length > 1
            ? `展开重叠标号，${p.items.length} 次操作`
            : `定位标号 ${p.number}：${p.items[0].title}`
        "
        :data-numbers="p.items.map((a) => a.number).join(',')"
        :transform="`translate(${p.x} ${p.y}) scale(${markerScale})`"
        @pointerdown.stop
        @click.stop="activatePin(p)"
        @keydown.enter.prevent="activatePin(p)"
        @keydown.space.prevent="activatePin(p)"
      >
        <circle
          r="19"
          :fill="
            p.items.some((a) => a.key === selectedActivity)
              ? '#ffd353'
              : '#d4e8ff'
          "
          stroke="#172b45"
          stroke-width="2.5"
        />
        <text
          text-anchor="middle"
          y="4.5"
          fill="#12213b"
          font-size="13"
          font-weight="800"
        >
          {{ p.number }}
        </text>
        <g v-if="p.items.length > 1">
          <rect
            x="7"
            y="-27"
            width="30"
            height="18"
            rx="9"
            fill="#254d7d"
            stroke="#99c8ff"
            stroke-width="1"
          />
          <text
            x="22"
            y="-14"
            text-anchor="middle"
            fill="white"
            font-size="10"
            font-weight="700"
          >
            +{{ p.items.length - 1 }}
          </text>
        </g>
        <title>
          {{
            p.items.length > 1
              ? "点击展开此处的所有操作编号"
              : `标号 ${p.number} · ${p.items[0].player} · ${p.items[0].cellCount} 格`
          }}
        </title>
      </g>
      <g
        v-for="p in pins"
        :key="p.key"
        class="history-pin"
        role="button"
        tabindex="0"
        :aria-label="`定位编辑区域 ${Math.floor(p.x)}, ${Math.floor(p.y)}，${p.count} 格次`"
        :transform="`translate(${p.x} ${p.y}) scale(${markerScale})`"
        @pointerdown.stop
        @click="emit('locate', p.bounds)"
        @keydown.enter.prevent="emit('locate', p.bounds)"
        @keydown.space.prevent="emit('locate', p.bounds)"
      >
        <circle cy="-20" r="23" fill="#60a5fa" fill-opacity=".2" />
        <circle
          v-if="p.chosen"
          cy="-20"
          r="21"
          fill="none"
          stroke="#ffe096"
          stroke-width="3"
        />
        <path
          d="M0 0C-3-7-16-15-16-25a16 16 0 1 1 32 0C16-15 3-7 0 0Z"
          fill="#8fb8ff"
          stroke="#12213b"
          stroke-width="2.5"
        />
        <text
          y="-20"
          text-anchor="middle"
          fill="#0d1830"
          stroke="none"
          font-weight="800"
          :font-size="p.count > 999 ? 9 : 12"
        >
          {{ p.count > 999 ? "999+" : p.count }}
        </text>
        <title>{{ p.count }} 格次 · 点击定位；同一格的多次编辑分别计数</title>
      </g>
      <g
        v-for="c in conflicts"
        :key="`alert-${c.id}`"
        :transform="`translate(${c.bounds.x + c.bounds.width / 2} ${c.bounds.y + c.bounds.height / 2}) scale(${markerScale})`"
        class="history-conflict-pin"
        role="button"
        tabindex="0"
        :aria-label="`定位冲突 ${c.bounds.x}, ${c.bounds.y}`"
        @pointerdown.stop
        @click="emit('conflict', c)"
        @keydown.enter.prevent="emit('conflict', c)"
        @keydown.space.prevent="emit('conflict', c)"
      >
        <circle cy="-21" r="23" fill="#fb7185" fill-opacity=".25" />
        <path
          d="M0 0L-18-30Q-20-36-14-36H14Q20-36 18-30Z"
          fill="#ff8f86"
          stroke="#3f1726"
          stroke-width="2"
        />
        <text
          y="-16"
          text-anchor="middle"
          fill="#3f1726"
          stroke="none"
          font-size="19"
          font-weight="800"
        >
          !
        </text>
        <title>{{ c.reason }}</title>
      </g>
    </svg>
    <section
      v-if="expandedActivities"
      class="activity-popover"
      role="region"
      aria-label="重叠位置的操作记录"
    >
      <header>
        <strong>此处 {{ expandedActivities.items.length }} 次操作</strong
        ><button aria-label="关闭重叠记录" @click="openCluster = null">
          ×
        </button>
      </header>
      <div class="activity-popover-list">
        <button
          v-for="a in expandedActivities.items"
          :key="a.key"
          class="activity-popover-row"
          :data-number="a.number"
          @click="chooseActivity(a)"
        >
          <b>{{ a.number }}</b
          ><span
            ><strong>{{ a.title }}</strong
            ><small
              >{{ a.player }} · {{ a.cellCount }} 格 ·
              {{ a.eventCount }} 条记录</small
            ><small>{{ a.timeLabel }}</small></span
          ><span aria-hidden="true">↗</span>
        </button>
      </div>
    </section>
    <output v-if="compact && query.markSize && drag && !drag.pan && rectangle" class="atlas-hover drag-size" aria-live="off">
      {{ rectangle.width }} × {{ rectangle.height }} 格 · {{ (rectangle.width * rectangle.height).toLocaleString() }} 格
    </output>
    <output v-else-if="hover && !drag" class="atlas-hover">
      <i :style="{background:hover.color}"/> {{ hover.count.toLocaleString() }} 格次 · 点击放大
    </output>
    <output v-else-if="hoverTile || hoverChange" class="tile-hint" :class="{ above: hintAbove }" aria-live="off">
      <strong>X {{cursor.x}}　Y {{cursor.y}}</strong>
      <span v-if="material">底图 · {{material}}</span>
      <span v-if="hoverChange">{{changeLabels[hoverChange]}}</span>
      <span v-else><template v-if="hoverCount">变动 {{hoverCount.toLocaleString()}} 次 · </template>点击查记录</span>
    </output>
    <output v-else-if="compact && cursor" class="activity-coordinates"
      >{{ cursor.x }}, {{ cursor.y }}</output
    >
    <div class="map-legend">
      <span v-if="!compact && tileInfo && cursor"
        >({{ cursor.x }},{{ cursor.y }}) · {{ tileInfo }}</span
      >
      <span v-if="activities && !compact" class="activity-map-hint"
        >编号对应编辑记录，点击带 + 的标记可展开。</span
      >
      <template v-else-if="!activities"
        ><span><i class="edit" />编辑格次 · 点击图钉定位</span
        ><span><i class="conflict" />冲突；放大可查看具体格</span
        ><span><i class="selected" />选区／当前定位</span></template
      >
      <span
        v-for="kind in !inspecting && showFocusColors && focus
          ? focusKinds
          : []"
        :key="kind"
        class="focus-color-key"
        :style="{ color: changeColors[kind] }"
        >{{ changeSymbols[kind] }} {{ changeLabels[kind] }}</span
      >
    </div>
  </section>
</template>
<style scoped>
.atlas-controls,.atlas-key,.atlas-hover {
  display:flex; align-items:center; position:absolute; z-index:3;
  color:#eff6ff; border:1px solid #a6c4ea36; background:#081323ed;
  box-shadow:0 3px 14px #0004; backdrop-filter:blur(10px);
  border-radius:10px; font-size:12px; font-weight:500; line-height:1.45;
}
.atlas-controls { top:12px; left:12px; padding:0 8px 0 10px; gap:5px; margin:0; }
.atlas-controls svg { color:#88f5ff; }
.map-panel .atlas-controls select {
  width:auto; min-width:0; padding:8px 2px; cursor:pointer;
  background:transparent; border:0; font:inherit; color:#eff6ff; color-scheme:dark;
}
.atlas-controls option { background:#101b29; }
.atlas-key { flex-direction:row; flex-wrap:nowrap; right:12px; top:12px; gap:13px; padding:10px 13px; pointer-events:none; font-variant-numeric:tabular-nums }
.atlas-key span,.atlas-hover { display:flex; white-space:nowrap; align-items:center; gap:6px }
.atlas-key i,.atlas-hover i { width:9px; height:9px; border-radius:50% }
.atlas-key b { font-weight:500; color:#b3c5de }
.tile-key i { border:1.5px solid #67faff; border-radius:2px; width:11px; height:11px }
.tile-key .dotted { width:7px; height:7px; border-radius:50%; border:none; background:#8ffaff; }
.tile-key .repeated { width:8px; height:8px; border:none; background:#ffdb59; transform:rotate(45deg); }
.tile-key .multi-edge { border-color:#ffda64; background:none; }
.atlas-key.tile-key { padding:5px 9px; min-height:37px; gap:10px; pointer-events:auto; }
.map-panel .tile-key .marker-toggle {
  display:flex; align-items:center; gap:7px;
  padding:4px 8px; color:#ebf3fc; font-size:12px; border:1px solid #a8bfd844;
  border-radius:6px; background:#ffffff0a; cursor:pointer;
}
.tile-key .marker-toggle i {width:22px; height:13px; border-radius:9px; background:#536375; border:none; padding:2px}
.tile-key .marker-toggle i::after {content:""; display:block; width:9px; height:9px; background:white; border-radius:50%}
.tile-key .marker-toggle[aria-pressed=true] i {background:#06877f}
.tile-key .marker-toggle[aria-pressed=true] i::after {transform:translateX(9px)}
.map-panel .tile-key .marker-toggle:is(:hover,[aria-pressed=true]) { color:#85f8ed; background:#184650; border-color:#79e0d585; }
.tile-hint {
  position:absolute; z-index:4; display:flex; align-items:center; gap:12px;
  right:12px; bottom:14px;
  pointer-events:none; flex-wrap:wrap; max-width:calc(100% - 24px); padding:7px 12px; border-radius:8px;
  color:#c6d9ea; background:#081321f7; border:1px solid #adc6e54d;
  box-shadow:0 3px 12px #02081150; font-size:12px; font-variant-numeric:tabular-nums;
}
.tile-hint.above { bottom:auto; top:62px; }
.tile-hint strong { color:#fff4b3; font-size:13px; font-weight:600; }
.atlas-hover {bottom:14px; right:14px; padding:8px 12px; pointer-events:none}
.drag-size { color:#99f6ff; font-weight:600; font-variant-numeric:tabular-nums; }
.map-panel[data-tool] .map.point-hover {cursor:zoom-in}
.map-panel[data-tool="pan"] .map.tile-hover {cursor:pointer}
@container history-canvas (max-width:460px) {
  .atlas-key {top:60px; left:12px;right:auto; gap:8px; font-size:11px; padding:6px 9px}
  .atlas-key.tile-key {top:12px; left:auto; right:12px; padding:4px 6px; gap:6px;}
  .tile-hint { bottom:60px; right:8px; gap:8px; }
  .tile-key span:has(~ button) {display:none;}
  .atlas-hover { bottom:60px; }
}
.activity-focus-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid var(--border);
  background: var(--surface, #18212d);
  color: var(--text);
}
.activity-focus-number {
  display: inline-grid;
  place-items: center;
  min-width: 26px;
  height: 26px;
  border-radius: 7px;
  background: #ffd353;
  color: #12213b;
}
.activity-focus-bar button[aria-pressed="true"] {
  border-color: #ffd353;
  color: #ffe6a0;
}
.focus-color-key {
  font-weight: 700;
}
.map-panel {
  position: relative;
  border: 1px solid var(--border);
  border-radius: 12px;
  overflow: hidden;
  background: var(--input);
}
.map-panel:fullscreen {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  border-radius: 0;
  background: var(--bg, #080e1c);
}
.map-panel:fullscreen .map {
  flex: 1;
  min-height: 0;
  height: 100%;
}
.history-pin,
.history-conflict-pin {
  cursor: pointer;
  filter: drop-shadow(0 2px 2px #0009);
}
.history-pin:focus-visible,
.history-conflict-pin:focus-visible {
  outline: 2px solid #ffe096;
}
.map-tools,
.map-legend {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: center;
  padding: 10px 14px;
  color: var(--muted);
  font-size: 12px;
  flex-wrap: wrap;
}
.map-tools > div {
  display: flex;
  gap: 6px;
}
.map-tools button {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 5px 10px;
  color: var(--text);
  cursor: pointer;
}
.map-tools button[aria-pressed="true"] {
  border-color: var(--accent);
}
.map {
  display: block;
  width: 100%;
  height: 460px;
  background: #080e1c;
  touch-action: none;
  user-select: none;
  cursor: crosshair;
}
.map-legend {
  justify-content: flex-start;
  border-top: 1px solid var(--border);
}
.map-legend span {
  display: flex;
  gap: 6px;
  align-items: center;
}
.map-legend i {
  width: 8px;
  height: 8px;
  border-radius: 2px;
}
.edit {
  background: #22d3ee;
}
.conflict {
  background: #fb7185;
}
.selected {
  background: #818cf8;
}
@media (max-width: 700px) {
  .map {
    height: 340px;
  }
}
.map-panel[data-tool="pan"] .map {
  cursor: grab;
}
.map-panel[data-tool="pan"] .map:active {
  cursor: grabbing;
}
.activity-layers,
.activity-key,
.activity-key span,
.activity-layers button {
  display: flex;
  align-items: center;
  gap: 6px;
}
.activity-layers {
  gap: 3px;
  width: 100%;
}
.activity-key {
  flex-wrap: wrap;
  gap: 4px 12px;
  padding: 3px 5px 2px;
  font-size: 11px;
  color: #e2e8f0;
}
.activity-key i {
  width: 10px;
  height: 10px;
  border: 2px solid;
  border-radius: 3px;
}
.activity-coordinates {
  position: absolute;
  bottom: 16px;
  right: 14px;
  padding: 5px 9px;
  background: #081128e6;
  color: white;
  border-radius: 7px;
  font:
    12px/1.4 ui-monospace,
    monospace;
  pointer-events: none;
}
.map-panel {
  container: history-canvas / inline-size;
}
@container history-canvas (max-width:430px) {
  .activity-layers svg,
  .activity-coordinates {
    display: none;
  }
  .activity-layers {
    gap: 0;
  }
}
.map-panel .activity-layer-select {
  width: auto;
  flex: 1;
  font: 600 12px/1.4 system-ui;
  border: 0;
  border-radius: 6px;
  padding: 6px 8px;
  background: #ffffff12;
  color: #fff;
  cursor: pointer;
}
.activity-layer-select option {
  background: #121c30;
  color: white;
}
</style>

<style scoped>
.activity-map-pin {
  cursor: pointer;
  filter: drop-shadow(0 2px 3px #0009);
}
.activity-map-pin.chosen circle {
  stroke: #ffe59d;
  stroke-width: 3;
}
.activity-map-pin:focus-visible {
  outline: 3px solid #ffd353;
}
.activity-popover {
  position: absolute;
  right: 14px;
  top: 58px;
  width: 330px;
  max-width: calc(100% - 28px);
  z-index: 5;
  background: var(--surface, #18212d);
  border: 1px solid #6682a5;
  border-radius: 10px;
  box-shadow: 0 12px 35px #0008;
  color: var(--text);
}
.activity-popover > header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  font-size: 13px;
}
.activity-popover > header button {
  background: transparent;
  border: 0;
  color: var(--muted);
  font-size: 20px;
  padding: 0 5px;
}
.activity-popover > p {
  font-size: 11px;
  color: var(--muted);
  margin: 8px 12px;
}
.activity-popover-list {
  max-height: 280px;
  overflow: auto;
}
.activity-popover-row {
  display: grid;
  grid-template-columns: 27px minmax(0, 1fr) 12px;
  gap: 8px;
  align-items: center;
  width: 100%;
  box-sizing: border-box;
  text-align: left;
  padding: 11px 12px;
  border: 0;
  border-top: 1px solid var(--border);
  border-radius: 0;
  background: transparent;
  color: var(--text);
  cursor: pointer;
}
.activity-popover-row:hover {
  background: #ffffff09;
}
.activity-popover-row > b {
  display: grid;
  place-items: center;
  width: 25px;
  height: 25px;
  border-radius: 50%;
  background: #d4e8ff;
  color: #12213b;
  font-size: 12px;
}
.activity-popover-row strong {
  font-size: 12px;
}
.activity-popover-row small {
  display: block;
  font-size: 11px;
  color: var(--muted);
  margin-top: 4px;
  line-height: 1.4;
}

.map-panel.compact {
  display: flex;
  flex-direction: column;
  min-height: 0;
  box-sizing: border-box;
}
.map-panel.compact .map-tools {
  flex-shrink: 0;
  padding: 6px 8px;
  gap: 6px;
}
.map-panel.compact .activity-focus-bar {
  padding: 4px 8px;
  gap: 6px;
  font-size: 11px;
  flex-shrink: 0;
}
.map-panel.compact .activity-focus-number {
  min-width: 21px;
  height: 21px;
}
.map-panel.compact .map-tools button,
.map-panel.compact .activity-focus-bar button {
  padding: 4px 7px;
  font-size: 11px;
}
.map-panel.compact .map-legend {
  flex-shrink: 0;
  padding: 4px 8px;
  font-size: 10px;
}
.map-panel.compact .map-legend:empty {
  display: none;
}
.map-panel.compact:fullscreen .hd-map-svg {
  height: 100%;
  flex: 1;
  min-height: 0;
}
</style>
