<script setup>
import { computed, ref, watch, onMounted, onUnmounted } from "vue";
const props = defineProps({
  rows: Array,
  focus: Object,
  selected: Array,
  large: Boolean,
  selection: Object,
  fill: Boolean,
});
const emit = defineEmits(["focus", "select"]);
const level = ref(1),
  overview = ref(false),
  svg = ref(null),
  drag = ref(null),
  rubber = ref(null),
  tool = ref("inspect");
const view = computed(() => {
  const w = 1200 / level.value,
    h =
      props.fill && !overview.value
        ? Math.min(
            500 / level.value,
            (w * viewport.value.height) / viewport.value.width,
          )
        : 500 / level.value,
    cx = props.focus ? props.focus.x / 7 : 600,
    cy = props.focus ? props.focus.y / 4.8 : 250;
  return `${Math.max(0, Math.min(1200 - w, cx - w / 2))} ${Math.max(0, Math.min(500 - h, cy - h / 2))} ${w} ${h}`;
});
const surface = Array.from(
  { length: 61 },
  (_, i) =>
    `${i * 20},${100 + Math.round(Math.sin(i * 0.31) * 17 + Math.cos(i * 0.71) * 10)}`,
);
const terrain = "M0,500 L" + surface.join(" L") + " L1200,500 Z";
const caves = Array.from({ length: 120 }, (_, i) => ({
  x: (i * 167 + 39) % 1180,
  y: 145 + ((i * 67) % 300),
  w: 10 + ((i * 13) % 40),
  h: 4 + ((i * 3) % 10),
}));
const marks = computed(() =>
  props.rows.map((r) => ({ ...r, px: r.x / 7, py: r.y / 4.8 })),
);
const viewport = ref({ width: 480, height: 230 });
const markerScale = computed(() =>
  Math.max(
    Number(view.value.split(" ")[2]) / viewport.value.width,
    Number(view.value.split(" ")[3]) / viewport.value.height,
  ),
);
let observer;
onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    if (width && height) viewport.value = { width, height };
  });
  observer.observe(svg.value);
});
onUnmounted(() => observer?.disconnect());
const clusters = computed(() => {
  const groups = [];
  for (const m of marks.value) {
    const group = groups.find(
      (rows) =>
        Math.hypot(m.px - rows[0].px, m.py - rows[0].py) <
        markerScale.value * 58,
    );
    if (group) group.push(m);
    else groups.push([m]);
  }
  return groups
    .map((rows) => ({
      ...rows[0],
      px: rows.reduce((s, r) => s + r.px, 0) / rows.length,
      py: rows.reduce((s, r) => s + r.py, 0) / rows.length,
      count: rows.length,
      ids: rows.map((r) => r.id),
      conflict: rows.some((r) => r.conflict),
      conflicts: rows.filter((r) => r.conflict).length,
    }))
    .sort(
      (a, b) =>
        Number(a.ids.includes(props.focus?.id)) -
        Number(b.ids.includes(props.focus?.id)),
    );
});
watch(
  () => props.focus?.id,
  (id, old) => {
    if (id && old && id !== old) {
      overview.value = false;
      level.value = Math.max(2, level.value);
    }
  },
);
watch(
  () => props.fill,
  () => {
    overview.value = false;
  },
);
function point(e) {
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(
    svg.value.getScreenCTM().inverse(),
  );
  return {
    x: Math.max(0, Math.min(1200, p.x)),
    y: Math.max(0, Math.min(500, p.y)),
  };
}
function down(e) {
  if (tool.value !== "select" || e.button !== 0) return;
  svg.value.setPointerCapture(e.pointerId);
  drag.value = point(e);
  rubber.value = null;
}
function move(e) {
  if (!drag.value) return;
  const p = point(e),
    start = drag.value;
  rubber.value = {
    x: Math.min(p.x, start.x),
    y: Math.min(p.y, start.y),
    width: Math.abs(p.x - start.x),
    height: Math.abs(p.y - start.y),
  };
}
function up() {
  if (rubber.value?.width > 2 && rubber.value?.height > 2)
    emit("select", {
      x: Math.floor(rubber.value.x * 7),
      y: Math.floor(rubber.value.y * 4.8),
      width: Math.ceil(rubber.value.width * 7),
      height: Math.ceil(rubber.value.height * 4.8),
    });
  drag.value = null;
  rubber.value = null;
}
const box = computed(
  () =>
    rubber.value ||
    (props.selection
      ? {
          x: props.selection.x / 7,
          y: props.selection.y / 4.8,
          width: props.selection.width / 7,
          height: props.selection.height / 4.8,
        }
      : null),
);
</script>
<template>
  <section class="hd-map" :class="{ large }">
    <div class="hd-map-head">
      <span
        ><i class="hd-dot" /> 当前地图 <small>· 进入页面时获取一次</small></span
      ><span class="hd-map-actions"
        ><button
          :aria-pressed="tool === 'inspect'"
          @click="
            tool = 'inspect';
            overview = false;
          "
        >
          定位</button
        ><button :aria-pressed="tool === 'select'" @click="tool = 'select'">
          框选区域</button
        ><button
          aria-label="放大地图"
          @click="
            overview = false;
            level = Math.min(8, level * 2);
          "
        >
          ＋</button
        ><button
          aria-label="缩小地图"
          @click="
            overview = false;
            level = Math.max(1, level / 2);
          "
        >
          −</button
        ><button
          @click="
            level = 1;
            overview = true;
          "
        >
          全图
        </button></span
      >
    </div>
    <svg
      ref="svg"
      class="hd-map-svg"
      :viewBox="view"
      role="img"
      aria-label="编辑活动地图，可点击标记定位或框选区域"
      :class="{ selecting: tool === 'select' }"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="
        drag = null;
        rubber = null;
      "
    >
      <defs>
        <linearGradient id="hd-sky" x2="0" y2="1">
          <stop stop-color="#152e52" />
          <stop offset="1" stop-color="#39607b" />
        </linearGradient>
        <pattern
          id="hd-stone"
          width="27"
          height="19"
          patternUnits="userSpaceOnUse"
        >
          <rect width="27" height="19" fill="#424448" />
          <path d="M0 3h15m7 8h5M3 18h13" stroke="#53565a" stroke-width="3" />
        </pattern>
        <pattern
          id="hd-cell"
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
        >
          <path
            d="M6 0H0V6"
            fill="none"
            stroke="currentColor"
            stroke-opacity=".17"
            stroke-width=".4"
          />
        </pattern>
      </defs>
      <rect width="1200" height="500" fill="url(#hd-sky)" />
      <path :d="terrain" fill="url(#hd-stone)" />
      <path
        :d="'M0,142 L' + surface.join(' L') + ' L1200,149 L1200,167 L0,167 Z'"
        fill="#635346"
        opacity=".65"
      />
      <polyline
        :points="surface.join(' ')"
        fill="none"
        stroke="#678061"
        stroke-width="5"
      />
      <path d="M850 98L980 117L1050 500H850Z" fill="#386052" opacity=".55" />
      <path d="M122 96L250 78L330 500H170Z" fill="#76818a" opacity=".3" />
      <rect
        v-for="(c, i) in caves"
        :key="i"
        :x="c.x"
        :y="c.y"
        :width="c.w"
        :height="c.h"
        rx="2"
        fill="#202a35"
      />
      <g
        v-for="x in [
          28, 52, 66, 103, 328, 356, 781, 820, 844, 1000, 1084, 1147,
        ]"
        :key="x"
      >
        <path :d="`M${x},111v-35`" stroke="#70604e" stroke-width="3" />
        <path
          :d="`M${x - 13},80L${x},58L${x + 13},80Z M${x - 17},91L${x},70L${x + 17},91Z`"
          fill="#577a65"
        />
      </g>
      <g v-for="x in [565, 593, 624]" :key="x">
        <rect :x="x" y="77" width="22" height="30" fill="#8b7962" />
        <path :d="`M${x - 4},77L${x + 11},65L${x + 26},77Z`" fill="#5b6b7b" />
        <rect :x="x + 7" y="88" width="6" height="10" fill="#bdab7b" />
      </g>
      <path d="M0 482H1200V500H0Z" fill="#975747" opacity=".7" />
      <rect v-if="level >= 4" width="1200" height="500" fill="url(#hd-cell)" />
      <g
        v-for="m in clusters"
        :key="m.id"
        class="hd-mark"
        :class="{
          conflict: m.conflict,
          focused: m.ids.includes(focus?.id),
          chosen: m.ids.some((id) => selected?.includes(id)),
        }"
        :transform="`translate(${m.px} ${m.py}) scale(${markerScale})`"
        role="button"
        tabindex="0"
        :aria-label="`定位记录 ${m.id}，${m.area}，${m.count} 次编辑${m.conflict ? '，含 ' + m.conflicts + ' 处冲突' : ''}`"
        @pointerdown.stop
        @click="emit('focus', m)"
        @keydown.enter.prevent="emit('focus', m)"
        @keydown.space.prevent="emit('focus', m)"
      >
        <circle cy="-22" r="24" class="hd-mark-halo" />
        <circle
          v-if="
            m.ids.includes(focus?.id) ||
            m.ids.some((id) => selected?.includes(id))
          "
          cy="-22"
          r="20"
          class="hd-pin-selected"
        />
        <path
          class="hd-map-pin"
          d="M0 0C-3-7-16-15-16-25a16 16 0 1 1 32 0C16-15 3-7 0 0Z"
        />
        <text y="-20" text-anchor="middle" class="hd-pin-count">
          {{ m.count }}
        </text>
        <g v-if="m.conflict" class="hd-pin-alert">
          <circle cx="15" cy="-39" r="8" />
          <text x="15" y="-35" text-anchor="middle">!</text>
        </g>
        <rect
          x="-53"
          y="9"
          width="106"
          height="23"
          rx="5"
          class="hd-pin-label-bg"
        />
        <text y="24" text-anchor="middle" class="hd-pin-label">
          {{ m.area }}
        </text>
        <title>
          {{ m.count }} 次编辑 · {{ m.area
          }}{{ m.conflict ? " · " + m.conflicts + " 处后续修改" : "" }}
        </title>
      </g>
      <g
        v-if="focus"
        class="hd-map-focus"
        :transform="`translate(${focus.x / 7} ${focus.y / 4.8}) scale(${markerScale})`"
      >
        <path
          d="M-10 0H-4M4 0H10M0-10V-4M0 4V10"
          stroke="currentColor"
          stroke-width="2"
        />
        <circle r="3" fill="currentColor" />
      </g>
      <rect v-if="box" v-bind="box" class="hd-selection" />
    </svg>
    <div class="hd-map-foot">
      <span
        ><i class="hd-legend edit" />匹配编辑
        <i class="hd-legend conflict" />冲突
        <i class="hd-legend selected" />当前选中</span
      ><span>{{
        selection
          ? "已框选 " + selection.width + " × " + selection.height + " 格"
          : "点击标记查看记录 · 切换框选限定区域"
      }}</span>
    </div>
    <div v-if="focus" class="hd-map-location">
      <span class="hd-map-location-badge">已定位</span
      ><strong>{{ focus.area }}</strong
      ><span class="hd-mono">{{ focus.x }}, {{ focus.y }}</span
      ><span v-if="focus.conflict" class="hd-state-conflict"
        >此处有后续修改</span
      >
    </div>
  </section>
</template>
