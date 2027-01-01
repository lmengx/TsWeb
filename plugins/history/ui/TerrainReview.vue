<script setup>
import OutlineToggle from "./OutlineToggle.vue";
import { outlinePath } from "./outline.js";
import { computed, ref, watch } from "vue";
import WorldSnapshotLayer from "./WorldSnapshotLayer.vue";
import {
  terrainRecordGroups,
  terrainChange,
  terrainAuxiliary,
  terrainSummary,
} from "./terrain-review.js";
import { tileAt, worldAt, zoom } from "./geometry.js";
import { historicalCell, describeCell } from "./world-renderer.js";
const props = defineProps({
  rows: Array,
  mapData: Object,
  next: Number,
  current: Object,
  groupKey: String,
  comparisonScope: String,
  compact: Boolean,
  groupData: Object,
});
const emit = defineEmits(["locate", "group", "scope"]);
const groups = computed(() =>
  props.groupData ? [props.groupData] : terrainRecordGroups(props.rows || []),
);
const scope = ref(props.comparisonScope || "record");
function setScope(value) {
  scope.value = value;
  emit("scope", value);
}
watch(
  () => props.comparisonScope,
  (value) => {
    if (value) scope.value = value;
  },
);
const key = ref(""),
  view = ref({ x: 0, y: 0, width: 128, height: 128 });
const expanded = ref(false);
const picked = ref(null);
const pickedCell = computed(() =>
  current.value?.cells.find((c) => `${c.x},${c.y}` === picked.value),
);
const activeGroup = computed(
  () => groups.value.find((g) => g.key === key.value) || groups.value[0],
);
const record = computed(
  () =>
    activeGroup.value?.records.find((r) => r.id === props.current?.id) ||
    activeGroup.value?.records[0],
);
const current = computed(() => {
  const group = activeGroup.value;
  if (!group || scope.value === "batch") return group;
  const r = record.value;
  return {
    ...group,
    rows: [r],
    first: r.time,
    last: r.time,
    bounds: r.bounds,
    cells: r.cells.map((c) => ({
      ...c,
      before: c.beforeState ?? c.before ?? null,
      after: c.afterState ?? c.after ?? null,
    })),
    incomplete: r.cells.some((c) => !c.beforeState || !c.afterState),
    interrupted: false,
  };
});
const stats = computed(() =>
  terrainSummary(
    (current.value?.cells || []).filter(
      (c) => !props.compact || !terrainAuxiliary(c),
    ),
  ),
);
const differences = computed(() =>
  (current.value?.cells || []).filter(
    (c) =>
      terrainChange(c) !== "unchanged" &&
      (!props.compact || !terrainAuxiliary(c)),
  ),
);
const changes = ref(false);
const outline = computed(() => changes.value ? outlinePath(differences.value) : "");
const manifest = computed(() => ({
  showGrid: false,
  width: props.mapData?.width || 8400,
  height: props.mapData?.height || 2400,
  surface: props.mapData?.snapshot?.surface || 0,
}));
function fit() {
  const g = current.value;
  if (!g) return;
  view.value = {
    ...(g.chunkBounds || g.bounds),
    width: Math.min(128, manifest.value.width - (g.chunkBounds || g.bounds).x),
    height: Math.min(
      128,
      manifest.value.height - (g.chunkBounds || g.bounds).y,
    ),
  };
}
function fitChanges() {
  const g = current.value;
  if (!g?.cells.length) return fit();
  const xs = g.cells.map((c) => c.x),
    ys = g.cells.map((c) => c.y),
    x0 = Math.min(...xs),
    y0 = Math.min(...ys),
    x1 = Math.max(...xs) + 1,
    y1 = Math.max(...ys) + 1,
    size = Math.min(128, Math.max(8, x1 - x0 + 4, y1 - y0 + 4));
  view.value = {
    x: Math.max(0, Math.min(manifest.value.width - size, (x0 + x1 - size) / 2)),
    y: Math.max(
      0,
      Math.min(manifest.value.height - size, (y0 + y1 - size) / 2),
    ),
    width: Math.min(manifest.value.width, size),
    height: Math.min(manifest.value.height, size),
  };
}
watch(
  () => current.value,
  () => {
    if (!key.value && current.value) key.value = current.value.key;
    fitChanges();
  },
  { immediate: true },
);
watch(
  () => props.current,
  (record) => {
    const id = record?.id;
    const g = groups.value.find(
      (g) =>
        (!props.groupKey || g.key === props.groupKey) &&
        g.rows.some((r) => r.id === id),
    );
    if (g) {
      key.value = g.key;
      scope.value = props.comparisonScope || "record";
      picked.value = null;
    }
  },
  { immediate: true },
);
watch(
  () => props.groupKey,
  (value) => {
    if (groups.value.some((g) => g.key === value)) {
      key.value = value;
      scope.value = props.comparisonScope || "record";
      picked.value = null;
    }
  },
  { immediate: true },
);
function scale(factor, center) {
  view.value = zoom(
    view.value,
    factor,
    center || {
      x: view.value.x + view.value.width / 2,
      y: view.value.y + view.value.height / 2,
    },
    manifest.value,
  );
}
let drag;
function down(e) {
  if (e.button !== 0) return;
  const svg = e.currentTarget;
  svg.setPointerCapture(e.pointerId);
  drag = { x: e.clientX, y: e.clientY, view: { ...view.value } };
}
function move(e) {
  if (!drag) return;
  const r = e.currentTarget.getBoundingClientRect(),
    s = Math.min(r.width / drag.view.width, r.height / drag.view.height);
  view.value = {
    ...drag.view,
    x: Math.max(
      0,
      Math.min(
        manifest.value.width - drag.view.width,
        drag.view.x - (e.clientX - drag.x) / s,
      ),
    ),
    y: Math.max(
      0,
      Math.min(
        manifest.value.height - drag.view.height,
        drag.view.y - (e.clientY - drag.y) / s,
      ),
    ),
  };
}
function up(e) {
  if (drag && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) {
    const p = tileAt(
      e.clientX,
      e.clientY,
      e.currentTarget.getBoundingClientRect(),
      view.value,
      manifest.value,
    );
    picked.value = `${p.x},${p.y}`;
  }
  drag = null;
}
const date = (t) => new Date(t).toLocaleString("zh-CN", { hour12: false });
</script>
<template>
  <section
    v-if="groups.length"
    class="terrain-review"
    :class="{ expanded, compact }"
    aria-label="世界编辑记录与连续操作批次前后对比"
    tabindex="-1"
    @keydown.esc="expanded = false"
  >
    <header>
      <strong>编辑前后对比</strong>
      <div v-if="!compact" class="terrain-scope" role="group" aria-label="对比范围">
        <button :aria-pressed="scope === 'record'" @click="setScope('record')">
          {{ compact ? "查看单步" : "本条记录 #" + record?.id }}
        </button>
        <button :aria-pressed="scope === 'batch'" @click="setScope('batch')">
          {{ compact ? "整次操作" : "整批结果" }} ·
          {{ activeGroup.rows.length }} 条
        </button>
      </div>
      <OutlineToggle v-model="changes" />
      <button @click="expanded = !expanded">
        {{ expanded ? "收起对比" : "展开对比" }}
      </button>
    </header>
    <div v-if="!compact" class="terrain-stats" role="status">
      <span
        v-for="s in stats"
        :key="s.kind"
        :data-kind="s.kind"
        :style="{ color: s.color, borderColor: s.color }"
        >{{ s.label }} <b>{{ s.count }}</b> 格</span
      >
    </div>
    <p v-if="!compact" class="terrain-context">
      {{ current.player }} · {{ date(current.first)
      }}{{ current.first !== current.last ? " — " + date(current.last) : "" }} ·
      {{
        scope === "record"
          ? "只比较当前记录的实际前后状态"
          : "本批每格最早修改前 → 最后修改后；重复修改只计一格"
      }}
    </p>
    <div v-if="!compact || expanded" class="terrain-tools">
      <button @click="scale(0.5)">放大对比</button
      ><button @click="scale(2)">缩小对比</button
      ><button @click="fitChanges">编辑范围</button
      ><button @click="fit">整个区块</button>
      <button
        @click="emit('locate', { ...current.bounds, cells: current.cells })"
      >
        地图定位
      </button>
      <select
        v-if="!compact"
        v-model="key"
        aria-label="选择操作批次"
        @change="
          scope = 'record';
          emit('group', key);
        "
      >
        <option v-for="g in groups" :key="g.key" :value="g.key">
          {{ g.player || "世界变化" }} · 区块 {{ g.cx }},{{ g.cy }} ·
          {{ date(g.first) }} · {{ g.rows.length }} 条
        </option>
      </select>
    </div>
    <div v-if="picked" class="terrain-cell" role="status">
      <strong>图格 {{ picked }}</strong>
      <template v-if="pickedCell"
        ><p>前：{{ describeCell(historicalCell(pickedCell.before)) }}</p>
        <p>
          后：{{ describeCell(historicalCell(pickedCell.after)) }}
        </p></template
      >
      <p v-else>本组未记录此格，无法还原历史状态。</p>
    </div>
    <p v-if="current.interrupted" class="warning">
      同一格的记录状态不连续，可能有其他玩家、世界变化或查询未包含的修改；此处不是整个区块在同一时刻的历史还原。
    </p>
    <p v-if="current.incomplete" class="warning">
      部分旧记录缺少完整前后状态，缺失图格显示为棋盘格。需要新版 History.dll
      提供详细状态。
    </p>
    <div class="terrain-pair">
      <figure v-for="side in ['before', 'after']" :key="side" :class="side">
        <figcaption>
          <strong>{{
            side === "before"
              ? compact
                ? "编辑前"
                : "编辑前 BEFORE"
              : compact
                ? "编辑后"
                : "编辑后 AFTER"
          }}</strong>
          <span v-if="!compact">{{
            side === "before"
              ? "破坏前的实体在左侧保留"
              : "放置后的实体在右侧出现"
          }}</span>
        </figcaption>
        <svg
          :viewBox="`${view.x} ${view.y} ${view.width} ${view.height}`"
          role="img"
          :aria-label="side === 'before' ? '地形编辑前' : '地形编辑后'"
          @pointerdown="down"
          @pointermove="move"
          @pointerup="up"
          @pointercancel="drag = null"
          @lostpointercapture="drag = null"
          @wheel.prevent="
            scale(
              $event.deltaY > 0 ? 1.25 : 0.8,
              worldAt(
                $event.clientX,
                $event.clientY,
                $event.currentTarget.getBoundingClientRect(),
                view,
              ),
            )
          "
        >
          <WorldSnapshotLayer
            v-if="
              current.cells.some(
                (c) => Array.isArray(c[side]) && c[side].length === 11,
              )
            "
            :snapshot="manifest"
            :view="view"
            :cells="current.cells"
            :side="side"
            historical
          />
          <text
            v-else
            :x="view.x + view.width / 2"
            :y="view.y + view.height / 2"
            text-anchor="middle"
            :font-size="view.width / 26"
            fill="#aab7c6"
          >
            旧记录无详细图格状态
          </text>
          <path
            v-if="outline"
            class="terrain-diff-overlay"
            :d="outline"
            fill="none"
            :stroke="side === 'before' ? '#ff99a1' : '#64ffcb'"
            stroke-width="1.6"
            stroke-linejoin="round"
            vector-effect="non-scaling-stroke"
            pointer-events="none"
          />
        </svg>
      </figure>
    </div>
    <p v-if="!compact" class="terrain-legend">
      <span style="color: #ff707d">■ 破坏：实体 → 空气</span
      ><span style="color: #4ee0a0">■ 放置：空气 → 实体</span
      ><span style="color: #ffc45c">■ 替换：实体类型改变</span
      ><span style="color: #8eafff">■ 调整：墙、形状或其他字段改变</span>
    </p>
    <p v-if="!compact">
      两侧同步缩放和拖动。棋盘格表示没有历史记录。贴图为静态全亮显示。
    </p>
    <p v-if="next != null" class="warning">
      仅包含已加载记录，加载更多后批次可能更新。
    </p>
  </section>
</template>
<style scoped>
.terrain-review {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px;
  display: grid;
  gap: 8px;
  margin-top: 12px;
}
.terrain-review.expanded {
  position: fixed;
  inset: 20px;
  z-index: 1000;
  background: var(--surface-solid, #18212d);
  overflow: auto;
  display: block;
  box-shadow: 0 0 0 24px #000a;
}
.terrain-review.expanded .terrain-pair {
  margin-top: 12px;
  max-width: 1250px;
  margin-inline: auto;
}
.terrain-review header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.terrain-review header > strong { margin-right:auto; }
.terrain-review select {
  flex: 1;
  min-width: 180px;
}
.terrain-review p {
  margin: 0;
  font-size: 12px;
  color: var(--muted);
}
.terrain-review .warning {
  color: #d99e38;
}
.terrain-pair {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.terrain-cell {
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  line-height: 1.6;
}
figure {
  margin: 0;
  min-width: 0;
}
figcaption {
  font-size: 12px;
  margin-bottom: 6px;
}
svg {
  width: 100%;
  aspect-ratio: 1;
  display: block;
  background: #202a36;
  touch-action: none;
  cursor: grab;
}
@media (max-width: 550px) {
  .terrain-pair {
    grid-template-columns: 1fr;
  }
}
</style>

<style scoped>
.terrain-review {
  margin-top: 0;
  padding: 14px;
  background: var(--surface, #18212d);
  gap: 12px;
}
.terrain-scope {
  display: flex;
  gap: 4px;
  flex: 1;
}
.terrain-scope button[aria-pressed="true"] {
  background: #ffd35322;
  border-color: #ffd353;
  color: #ffd353;
}
.terrain-stats {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.terrain-stats span {
  border: 1px solid;
  border-radius: 6px;
  padding: 7px 12px;
  background: #ffffff05;
}
.terrain-stats b {
  font-size: 20px;
  margin-left: 4px;
}
.terrain-tools {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}
.terrain-tools select {
  flex-basis: 100%;
  font-size: 11px;
}
.terrain-tools label {
  font-size: 12px;
  white-space: nowrap;
}
figure {
  border: 1px solid var(--border);
  border-radius: 7px;
  overflow: hidden;
}
figcaption {
  display: grid;
  gap: 4px;
  padding: 10px 12px;
  margin: 0;
  background: #ffffff04;
}
figcaption strong {
  font-size: 14px;
}
figcaption span {
  color: var(--muted);
  font-size: 11px;
}
figure.before figcaption strong {
  color: var(--danger);
}
figure.after figcaption strong {
  color: var(--ok);
}
svg {
  aspect-ratio: auto;
  height: 280px;
}
.expanded svg {
  height: min(62vh, 650px);
}
.terrain-legend {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  line-height: 1.8;
}
.compact .terrain-stats {
  display: flex;
}
.compact .terrain-stats span {
  border: 0;
  padding: 0;
  background: none;
  font-size: 12px;
}
.compact .terrain-stats b {
  font-size: 13px;
}
.compact .terrain-scope {
  justify-content: flex-end;
}
.compact header {
  padding-bottom: 4px;
}
.compact .terrain-tools {
  font-size: 12px;
}
.compact .terrain-tools button {
  font-size: 11px;
  padding: 5px 8px;
}
.compact figcaption span {
  display: none;
}
.compact .terrain-legend {
  font-size: 11px;
  gap: 10px;
}
.compact svg {
  height: 310px;
}
.compact .terrain-pair {
  gap: 14px;
}

.terrain-review.compact:not(.expanded) {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 8px;
  gap: 6px;
  position: relative;
  overflow: hidden;
}
.terrain-review.compact > header,
.terrain-review.compact .terrain-tools {
  flex-shrink: 0;
  gap: 4px;
}
.terrain-review.compact > header > strong {
  font-size: 12px;
}
.terrain-review.compact button {
  padding: 4px 6px;
  font-size: 11px;
}
.terrain-review.compact .terrain-tools label {
  font-size: 11px;
}
.terrain-review.compact .terrain-pair {
  flex: 1;
  min-height: 0;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 6px;
}
.terrain-review.compact figure {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.terrain-review.compact figcaption {
  padding: 5px 8px;
  flex-shrink: 0;
}
.terrain-review.compact figcaption strong {
  font-size: 12px;
}
.terrain-review.compact svg {
  height: 100%;
  min-height: 0;
  flex: 1 1 0;
}
.terrain-review.compact .terrain-cell {
  position: absolute;
  top: 76px;
  right: 8px;
  z-index: 2;
  max-width: 85%;
  background: var(--surface-solid);
}
.terrain-review.compact.expanded .terrain-pair {
  height: calc(100dvh - 190px);
}
</style>
