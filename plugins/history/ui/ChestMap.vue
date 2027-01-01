<script setup>
import { computed, ref, watch, onMounted, onUnmounted } from "vue";
import WorldSnapshotLayer from "./WorldSnapshotLayer.vue";
import ClientMapLayer from "./ClientMapLayer.vue";
import HistoryIcon from "./HistoryIcon.vue";
import { tileAt, selection, worldAt } from "./geometry.js";
import {
  mapCamera,
  fitClientMap,
  focusClientMap,
  zoomClientMap,
  panClientMap,
  resizeClientMap,
  mapScale,
  mapLimits,
} from "./client-map.js";
const props = defineProps({
  rows: Array,
  current: Object,
  selected: Array,
  mapData: { type: Object, required: true },
  spawn: Object,
  demo: Boolean,
  explore: Boolean,
  preserveView: Boolean,
  ready: Boolean,
  legacy: Boolean,
  bounds: Object,
});
const mapImage = computed(
  () => `data:image/png;base64,${props.mapData.map.base64}`,
);
const emit = defineEmits(["focus", "browse", "viewport"]);
const markers = ref(true);
const hoveredPin = ref(null);
const selecting = ref(false),
  draft = ref(null);
const viewport = ref({ width: 960, height: 320 });
const limits = computed(() => mapLimits(props.mapData, viewport.value));
const svg = ref(null),
  selectedOnly = ref(false),
  detailed = ref(true),
  expanded = ref(false);
const view = ref(fitClientMap(props.mapData, viewport.value));
const scale = computed(() => mapScale(view.value, viewport.value));
let overview = true;
const pins = computed(() => {
  const merged = new Map();
  for (const group of props.rows) {
    if (selectedOnly.value && !props.selected.includes(group.id)) continue;
    const key = `${group.x},${group.y}`;
    if (!merged.has(key))
      merged.set(key, {
        key,
        x: group.x,
        y: group.y,
        name: group.name.split(" · ")[0],
        rows: [],
      });
    merged.get(key).rows.push(group);
  }
  return [...merged.values()];
});
const size = computed(() => 7 / scale.value);
const sitePins = computed(() => {
  if (!props.explore || !markers.value) return [];
  const groups = new Map(), step = 34 / scale.value;
  const v = view.value;
  for (const site of props.rows) {
    if (site.x < v.x-step || site.y < v.y-step || site.x > v.x+v.width+step || site.y > v.y+v.height+step) continue;
    const key = scale.value >= 5 ? site.id : Math.floor(site.x/step) + ":" + Math.floor(site.y/step);
    if (!groups.has(key)) groups.set(key, {key,x:0,y:0,rows:[],logs:0});
    const pin = groups.get(key);
    pin.rows.push(site);
    pin.x += site.x + 1;
    pin.y += site.y + 1;
    pin.logs += site.count;
  }
  // A warehouse can straddle grid lines. Merge colliding markers across
  // the adjacent cells before drawing their counts.
  const placed = [];
  for (const p of groups.values()) {
    const x = p.x/p.rows.length, y = p.y/p.rows.length;
    const neighbor = scale.value < 5 && placed.find(n => Math.hypot(n.x-x,n.y-y)*scale.value < 28);
    if (neighbor) {
      neighbor.rows.push(...p.rows);
      neighbor.logs += p.logs;
    } else placed.push({...p,x,y});
  }
  return placed.map(p=>({...p,active:p.rows.some(s => s.id===props.current?.id)}));
});
watch(sitePins, () => { hoveredPin.value = null; });
function frame(sites) {
  if (!sites.length) return fit();
  const xs = sites.map(s=>s.x), ys = sites.map(s=>s.y);
  const left = Math.min(...xs), top = Math.min(...ys), right = Math.max(...xs)+2, bottom = Math.max(...ys)+2;
  const viewportSize = viewport.value;
  const pixels = Math.min(20,(viewportSize.width-52)/(right-left+8), (viewportSize.height-44)/(bottom-top+12));
  overview = false;
  view.value = mapCamera({x:(left+right)/2, y:(top+bottom)/2},pixels,props.mapData,viewportSize);
}
function fitSites() {
  markers.value = true;
  frame(props.rows);
}
function jump(point) {
  overview = false;
  const detail = Math.max(5,Math.min(8,viewport.value.width/105,viewport.value.height/76));
  view.value = mapCamera(point, detail, props.mapData,viewport.value);
}
let positioned = false;
function initialSites() {
  if (!positioned && props.explore && props.ready && (props.spawn || props.rows.length) && svg.value?.getBoundingClientRect().width) {
    positioned = true;
    if (props.spawn) jump(props.spawn);
    else fit();
  }
}
watch([() => props.ready, () => props.rows, () => props.explore, () => props.spawn], initialSites, {flush:"post"});
watch([view, () => props.explore], () => {
  if (props.explore) emit("viewport", view.value);
}, {flush:"post"});
function activate(pin) {
  if (selecting.value || !props.ready) return;
  if (pin.rows.length > 1) frame(pin.rows);
  else emit("focus",pin.rows[0]);
}
function pinLabel(pin) {
  const s = pin.rows[0];
  if (pin.rows.length > 1) return "放大查看附近 " + pin.rows.length + " 处箱子";
  return s.name + " · " + s.id + " · " + (s.count ? s.count + " 次操作" : "当前时段无记录");
}
let observer;
const texturedDetail = computed(
  () =>
    detailed.value &&
    !!props.mapData.snapshot &&
    Math.min(
      viewport.value.width / view.value.width,
      viewport.value.height / view.value.height,
    ) >= 4,
);
const highlights = computed(() =>
  pins.value
    .filter((pin) =>
      pin.rows.some(
        (g) => g.id === props.current?.id || props.selected.includes(g.id),
      ),
    )
    .map((pin) => ({
      x: pin.x,
      y: pin.y,
      animated: pin.rows.some((g) => g.id === props.current?.id),
      color: pin.rows.some((g) => g.id === props.current?.id)
        ? "#ffd353"
        : "#ac89ff",
    })),
);
const captured = computed(() =>
  new Date(props.mapData.map.started).toLocaleString("zh-CN", {
    hour12: false,
  }),
);
watch(
  [() => props.mapData.world, () => props.mapData.width, () => props.mapData.height],
  () => { positioned = false; fit(); initialSites(); },
);
watch(
  () => props.current?.id,
  () => {
    if (!props.explore && !props.preserveView) detailCurrent();
  },
);
function detailCurrent(group = props.current) {
  if (!group) return;
  markers.value = true;
  overview = false;
  view.value = focusClientMap(
    { x: group.x, y: group.y, width: 2, height: 2 },
    props.mapData,
    viewport.value,
  );
}
defineExpose({ focus: detailCurrent, fitSites, fit, jump });
let drag;
function down(event) {
  if (
    event.button !== 0 ||
    (!selecting.value && event.target.closest("[data-pin]"))
  )
    return;
  drag = {
    select: selecting.value,
    start: tileAt(
      event.clientX,
      event.clientY,
      svg.value.getBoundingClientRect(),
      view.value,
      props.mapData,
    ),
    x: event.clientX,
    y: event.clientY,
    original: { ...view.value },
  };
  if (drag.select) draft.value = selection(drag.start, drag.start);
  svg.value.setPointerCapture(event.pointerId);
}
function move(event) {
  if (!drag) return;
  if (drag.select) {
    draft.value = selection(
      drag.start,
      tileAt(
        event.clientX,
        event.clientY,
        svg.value.getBoundingClientRect(),
        view.value,
        props.mapData,
      ),
    );
    return;
  }
  overview = false;
  view.value = panClientMap(
    drag.original,
    event.clientX - drag.x,
    event.clientY - drag.y,
    props.mapData,
    viewport.value,
  );
}
function wheel(event, factor = event.deltaY > 0 ? 1 / 1.32 : 1.32) {
  if (!props.explore) return zoom(factor);
  const rect = svg.value.getBoundingClientRect();
  const point = worldAt(event.clientX,event.clientY,rect,view.value);
  const pixels = Math.max(limits.value.min, Math.min(limits.value.max, scale.value*factor));
  overview = false;
  view.value = mapCamera({
    x:point.x - (event.clientX-rect.left-rect.width/2)/pixels,
    y:point.y - (event.clientY-rect.top-rect.height/2)/pixels,
  },pixels,props.mapData,viewport.value);
}
function zoom(factor) {
  overview = false;
  view.value = zoomClientMap(
    view.value,
    1 / factor,
    props.mapData,
    viewport.value,
  );
}
function fit() {
  overview = true;
  view.value = fitClientMap(props.mapData, viewport.value);
}
function focusPin(pin) {
  const group = pin.rows.find((g) => g.id === props.current?.id) || pin.rows[0];
  detailCurrent(group);
  emit("focus", group);
}
function end() {
  if (drag?.select && draft.value) {
    if (props.explore) selecting.value = false;
    emit("browse", draft.value);
  }
  draft.value = null;
  drag = null;
}
function cancel() {
  draft.value = null;
  drag = null;
}
onMounted(() => {
  const measure = () => {
    const r = svg.value?.getBoundingClientRect();
    if (r?.width && r?.height) {
      const next = { width: r.width, height: r.height };
      view.value = overview
        ? fitClientMap(props.mapData, next)
        : resizeClientMap(view.value, viewport.value, next, props.mapData);
      viewport.value = next;
      initialSites();
    }
  };
  measure();
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(measure);
    observer.observe(svg.value);
  }
});
onUnmounted(() => {
  observer?.disconnect();
  drag = null;
});
</script>
<template>
  <section class="cr-map" :class="{ expanded, exploring:explore }" aria-label="箱子位置地图">
    <div
      class="cr-map-tools"
      role="toolbar"
      aria-label="地图操作"
    >
      <div v-if="explore" class="cr-map-mode">
        <button :aria-pressed="!selecting" @click="selecting = false"><HistoryIcon name="move"/>平移</button>
        <button :aria-pressed="selecting" :disabled="!ready" @click="selecting = true"><HistoryIcon name="select"/>框选箱子</button>
        <button :disabled="!rows.length" @click="fitSites"><HistoryIcon name="locate"/>箱子区域</button>
      </div>
      <div class="cr-map-mode" v-else-if="rows.length">
        <select v-model="selecting" aria-label="箱子地图操作">
          <option :value="false">浏览地图</option>
          <option :value="true">框选箱子</option>
        </select>
        <select v-if="selected.length || selectedOnly" v-model="selectedOnly" aria-label="箱子地图显示范围">
          <option :value="false">所有箱子</option>
          <option :value="true">已选箱子</option>
        </select>
        <button v-if="current" @click="detailCurrent()">箱子细节</button>
      </div>
      <div class="cr-map-zoom">
      <button
        aria-label="缩小地图"
        :disabled="scale <= limits.min + 1e-10"
        @click="zoom(1 / 1.5)"
      >
        −
      </button>
      <button
        aria-label="放大地图"
        :disabled="scale >= limits.max - 1e-10"
        @click="zoom(1.5)"
      >
        ＋
      </button>
      <button @click="fit">全图</button>
      </div>
      <div class="cr-map-display">
      <button v-if="explore" :aria-pressed="markers" @click="markers = !markers">箱子标记</button>
      <button
        v-if="mapData.snapshot"
        :aria-pressed="detailed"
        @click="detailed = !detailed"
      >
        实景贴图
      </button>
      <button v-if="!explore" :aria-pressed="expanded" @click="expanded = !expanded">
        {{ expanded ? "收起" : "展开" }}
      </button>
      </div>
    </div>
    <div class="cr-map-stage" :style="{'--map-note-size':12/scale+'px'}">
      <svg
        ref="svg"
        :data-map-mode="texturedDetail ? 'sprites' : 'client'"
        :viewBox="`${view.x} ${view.y} ${view.width} ${view.height}`"
        role="group"
        :aria-label="
          demo ? '本机测试服原版地图与示例箱子位置' : '服务器地图与箱子日志位置'
        "
        @pointerdown="down"
        @pointermove="move"
        @pointerup="end"
        @pointercancel="cancel"
        @lostpointercapture="cancel"
        :class="{framing:selecting}" @wheel.prevent="wheel"
          @dblclick="explore && !selecting && !$event.target.closest('[data-pin]') && wheel($event,2.5)"
      >
        <image
          v-if="mapData.map.base64"
          :href="mapImage"
          :width="mapData.width"
          :height="mapData.height"
          :style="{ imageRendering: scale >= 1 ? 'pixelated' : 'auto' }"
        />
        <ClientMapLayer v-if="mapData.map.tiled" :key="mapData.mapId" :map-data="mapData" :view="view" />
        <WorldSnapshotLayer
          v-if="texturedDetail"
          :snapshot="mapData.snapshot"
          :view="view"
          :highlights="highlights"
        />
        <rect
          v-if="draft || bounds"
          v-bind="draft || bounds"
          fill="#5cbce62a"
          stroke="#8edcff"
          stroke-width="2"
          vector-effect="non-scaling-stroke"
          pointer-events="none"
        />
        <g
          v-for="pin in sitePins" :key="pin.key" class="site-pin" data-pin
          :data-location="pin.rows.length === 1 ? pin.rows[0].id : undefined"
          :class="{ quiet:!pin.logs, picked:pin.active, cluster:pin.rows.length > 1 }"
          :transform="`translate(${pin.x} ${pin.y}) scale(${1/scale})`"
          :style="selecting ? {pointerEvents:'none'} : undefined"
          :aria-label="pinLabel(pin)" role="button" tabindex="0"
          @pointerenter="hoveredPin=pin" @pointerleave="hoveredPin=null"
          @focus="hoveredPin=pin" @blur="hoveredPin=null"
          @click.stop="activate(pin)" @keydown.enter.prevent="activate(pin)" @keydown.space.prevent="activate(pin)">
          <title>{{ pinLabel(pin) }}</title>
          <template v-if="pin.rows.length === 1 && scale >= 5">
            <rect :x="-scale" :y="-scale" :width="scale*2" :height="scale*2" rx="2" class="site-outline"/>
            <path v-if="pin.logs || pin.active || scale>=10" d="M-4 -6 L0 0 L4 -6Z" :transform="`translate(0 ${-scale-3})`" fill="currentColor" stroke="#0e1d2e" stroke-width=".7"/>
          </template>
          <template v-else-if="scale < 1.4 && pin.rows.length===1">
            <circle r="9" style="fill:transparent;stroke:none"/>
            <circle :r="pin.logs ? 5 : 3" style="stroke:#101c31;stroke-width:1.3;fill:currentColor"/>
          </template>
          <template v-else>
            <circle r="12" />
            <text v-if="pin.rows.length > 1" y="4" text-anchor="middle">{{ pin.rows.length }}</text>
            <path v-else d="M-6 5V-3Q-6-5-4-5H4Q6-5 6-3V5ZM-6 0H6M0-1V2" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" fill="none" />
          </template>
        </g>
        <g
          v-for="(pin, i) in explore ? [] : pins"
          :key="pin.key"
          data-pin
          :data-location="pin.key"
          class="cr-map-pin"
          :style="selecting ? { pointerEvents: 'none' } : undefined"
          :class="{
            current: pin.rows.some((g) => g.id === current?.id),
            selected: pin.rows.some((g) => selected.includes(g.id)),
          }"
          role="button"
          tabindex="0"
          :aria-label="`定位${pin.name}，${pin.x},${pin.y}，${pin.rows.length}组记录`"
          @click="focusPin(pin)"
          @keydown.enter.prevent="focusPin(pin)"
          @keydown.space.prevent="focusPin(pin)"
        >
          <title>
            {{ pin.name }} · {{ pin.x }}, {{ pin.y }} ·
            {{ pin.rows.length }} 组记录
          </title>
          <circle
            v-if="!texturedDetail && scale < 4"
            class="cr-pin-halo"
            :cx="pin.x"
            :cy="pin.y"
            :r="size * 1.6"
          />
          <circle
            v-if="!texturedDetail && scale < 4"
            class="cr-pin-dot"
            :cx="pin.x"
            :cy="pin.y"
            :r="size"
          />
          <rect
            v-if="scale >= 4"
            class="cr-chest-hit-target"
            :x="pin.x"
            :y="pin.y"
            width="2"
            height="2"
            :style="
              texturedDetail
                ? { fill: 'transparent', stroke: 'none' }
                : {
                    fill: pin.rows.some((g) => g.id === current?.id)
                      ? '#ffd35366'
                      : 'transparent',
                    stroke: pin.rows.some((g) => g.id === current?.id)
                      ? '#ffd353'
                      : 'transparent',
                    strokeWidth: 2 / scale,
                  }
            "
            pointer-events="all"
          />
          <text
            v-if="!texturedDetail && scale < 4"
            :x="pin.x"
            :y="pin.y + size * 0.46"
            text-anchor="middle"
            :font-size="size * 1.35"
            class="cr-pin-number"
          >
            {{ i + 1 }}
          </text>
          <rect
            v-if="
              !texturedDetail &&
              scale < 4 &&
              (pin.rows.some((g) => g.id === current?.id) || view.width < 300)
            "
            :x="pin.x - size * 3.4"
            :y="pin.y - size * 4.3"
            :width="size * 6.8"
            :height="size * 2"
            :rx="size * 0.35"
            class="cr-pin-label-bg"
            pointer-events="none"
          />
          <text
            v-if="
              !texturedDetail &&
              scale < 4 &&
              (pin.rows.some((g) => g.id === current?.id) || view.width < 300)
            "
            :x="pin.x"
            :y="pin.y - size * 2.9"
            text-anchor="middle"
            :font-size="size * 1.15"
            class="cr-pin-label"
          >
            {{ pin.name }} · {{ pin.rows.length }}组
          </text>
        </g>
      </svg>
      <span v-if="!pins.length && selectedOnly" class="cr-map-empty"
        >尚未选择箱子记录，可切换“所有箱子”</span
      >
    </div>
    <div v-if="explore" class="site-key">
      <span v-if="selecting">拖框选中一片房屋，松开后查看框内箱子日志</span>
      <span v-else-if="hoveredPin" class="site-label"><HistoryIcon name="chest"/> {{ pinLabel(hoveredPin) }}</span>
      <template v-else><span><i/>有操作记录</span><span v-if="!legacy"><i class="quiet"/>当前时段无记录</span>
        <span>{{ legacy ? "旧版服务端仅显示已加载位置" : "数字表示附近箱子数量" }}</span></template>
    </div>
    <p v-if="!explore && selecting && rows.length" class="cr-map-hint">框选仅筛选已加载的箱子。勾选槽位后即可预览回档。</p>
    <footer v-if="!explore && rows.length"
      :title="`底图 ${captured} · ${demo ? '箱子标记为示例数据 · ' : ''}拖动平移，筛选仅更新标记`"
    >
      <span
        ><i class="cr-map-key" />当前查看
        <i class="cr-map-key selected" />已选回退
        <i class="cr-map-key normal" />其他箱子</span
      >
    </footer>
  </section>
</template>
<style scoped>
.cr-demo .cr-map {
  display:flex;
  flex-direction:column;
  border-color:var(--border);
  border-radius:12px;
  background:var(--surface-solid);
}
.cr-demo .cr-map-tools, .cr-demo .cr-map-tools > div {
  display:flex;
  flex-direction:row;
  flex-wrap:wrap;
  align-items:center;
  gap:4px;
}
.cr-demo .cr-map-tools {
  justify-content:flex-end;
  gap:8px;
  border:0;
  border-bottom:1px solid var(--border);
  padding:10px 12px;
}
.cr-demo .cr-map-tools .cr-map-mode { margin-right:auto; }
.cr-demo .cr-map-tools :is(button,select) {
  width:auto;
  min-width:32px;
  font-size:12px;
  color:var(--text);
  border:1px solid var(--border);
  background:var(--input);
  border-radius:7px;
  padding:6px 9px;
  height:32px;
}
.cr-demo .cr-map-tools button[aria-pressed=true] { color:var(--accent); border-color:var(--history-rule); background:var(--history-tint); }
.cr-demo .cr-map-tools .cr-map-zoom { border-radius:8px; padding:1px; border:1px solid var(--border); }
.cr-demo .cr-map-tools .cr-map-zoom button { border:0; background:transparent; height:28px; }
.cr-demo .cr-map-tools button:hover { background:var(--surface-raised); }
.cr-demo .cr-map-hint { margin:8px 12px; font-size:12px; color:var(--muted); }
.cr-demo .cr-map-stage { flex:none; }
@media(max-width:640px) {
  .cr-demo .cr-map-tools .cr-map-mode { width:100%; }
  .cr-demo .cr-map-tools .cr-map-zoom { margin-right:auto; }
  .cr-demo .cr-map-tools :is(button,select) { padding:5px; min-width:28px; }
  .cr-demo .cr-map-tools { padding:8px; }
}
.cr-demo .cr-map.exploring {height:100%;border:0;border-radius:0;overflow:hidden}
.cr-demo .exploring .cr-map-stage {flex:1;min-height:0;height:auto}
.cr-demo .exploring .cr-map-tools button {display:inline-flex;align-items:center;justify-content:center;gap:6px}
.cr-demo .exploring .cr-map-stage svg.framing {cursor:crosshair}
.cr-demo .exploring .cr-map-stage :deep(.world-tile-status) {font-size:var(--map-note-size)!important;border-radius:0 0 .5em 0}
.site-pin {color:#5ef2da;cursor:pointer;outline:none;filter:drop-shadow(0 1px 2px #000c)}
.site-pin.quiet {color:#d1d9e8}
.site-pin:is(:hover,:focus-visible,.picked) {color:#ffda69}
.site-pin circle,.site-outline {stroke:currentColor;stroke-width:1.8;fill:#0e1d2e}
.site-pin .site-outline {fill:transparent;pointer-events:all}
.site-pin.quiet:not(:hover,:focus-visible,.picked) .site-outline {stroke-width:1.15;opacity:.85}
.framing .site-pin .site-outline {pointer-events:none}
.site-pin text {font:600 11px system-ui;fill:currentColor;stroke:none;pointer-events:none}
.site-key {display:flex;flex-wrap:wrap;align-items:center;gap:6px 18px;padding:11px 16px;font-size:12px;color:var(--muted)}
.site-key i {display:inline-block;width:8px;height:8px;border-radius:3px;margin-right:6px;background:var(--accent)}
.site-key i.quiet {background:#afbacb}
.site-key span:last-child {margin-left:auto}
.site-key .site-label:last-child {display:flex;align-items:center;gap:7px;margin:0;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
</style>
