<script setup>
import OutlineToggle from "./OutlineToggle.vue";
import { outlinePath } from "./outline.js";
import { computed, ref, shallowRef, watch } from "vue";
import WorldSnapshotLayer from "./WorldSnapshotLayer.vue";
import { regions, surroundings, visualState, difference } from "./rollback-scene.js";

const props = defineProps({ map: Object, rows: Array, selection: Object, conflict: Object, replay: Boolean });
const pages = computed(() => regions(props.rows, props.selection));
const sceneRoot = ref(null);
const conflictView = ref(null);
// A player may have touched only a tiny part of the reported area. If a
// single close-up contains every change, open there with the full view available.
const page = ref(pages.value.length === 2 && pages.value[0].overview &&
  pages.value[0].width >= pages.value[1].width * 2 ? 1 : 0),
  retry = ref(0),
  background = shallowRef(null);
const view = computed(() => conflictView.value || pages.value[page.value] || pages.value[0]);
const whole = computed(() => !conflictView.value && (view.value.overview || pages.value.length === 1 || (pages.value.length === 2 && pages.value[0].overview)));
function locateConflict(conflict) {
  const cells = props.rows.filter(c => c.conflictId === conflict.id);
  if (!cells.length) return;
  conflictView.value = regions(cells)[0];
  sceneRoot.value?.scrollIntoView?.({block:"nearest"});
}
function resetView() {
  conflictView.value = null;
  page.value = 0;
}
defineExpose({ locateConflict });
const manifest = computed(() => ({
  width: props.map.width,
  height: props.map.height,
  surface: props.map.snapshot?.surface,
  showGrid: false,
}));
watch(
  [() => props.map.snapshot, () => JSON.stringify(view.value), retry],
  async (_, old, onCleanup) => {
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    background.value = null;
    try {
      const data = await surroundings(props.map, view.value, controller.signal);
      if (!controller.signal.aborted) background.value = data;
    } catch {
      if (!controller.signal.aborted)
        background.value = { cells: [], incomplete: true };
    }
  },
  { immediate: true },
);
const visible = computed(() =>
  props.rows.filter(
    (c) =>
      c.x >= view.value.x &&
      c.y >= view.value.y &&
      c.x < view.value.x + view.value.width &&
      c.y < view.value.y + view.value.height,
  ),
);
const inspectTarget = ref(false);
const skipped = computed(() => props.rows.filter((c) => c.skipped).length);
const visibleSkipped = computed(() => visible.value.filter(c => c.skipped).length);
const skippedOutside = computed(() => {
  const b = props.selection;
  if (!b) return 0;
  return visible.value.filter(c => c.skipped && (c.x < b.x || c.y < b.y ||
    c.x >= b.x + b.width || c.y >= b.y + b.height)).length;
});
const allSkipped = computed(() => visibleSkipped.value === visible.value.length);
const historicalAvailable = computed(() => visibleSkipped.value > 0 && (allSkipped.value || !!conflictView.value));
const historical = computed(() => historicalAvailable.value && inspectTarget.value);
watch([skipped, page, conflictView], () => { inspectTarget.value = false; });
const projected = computed(() => visible.value.map(c => {
  const before = visualState(c.current.fields);
  const after = visualState((historical.value ? c.proposed : c.target).fields);
  const kind = difference(before,after);
  return { x:c.x, y:c.y, before, after, kind, skipped:c.skipped };
}));
const summary = computed(() => {
  const result = new Map();
  for (const c of projected.value) {
    if (!historical.value && c.skipped) continue;
    result.set(c.kind, (result.get(c.kind) || 0) + 1);
  }
  return Array.from(result, ([name,count]) => name+" "+count+" 格").join(" · ");
});
const showOutline = ref(false);
const outline = computed(() => showOutline.value
  ? outlinePath(projected.value.filter(c =>
      !["空格帧同步", "外观相同"].includes(c.kind)))
  : "");
const scene = computed(() => {
  const result = new Map(
    (background.value?.cells || []).map((c) => [c.x + "," + c.y, c]),
  );
  for (const c of projected.value) result.set(c.x + "," + c.y, c);
  return [...result.values()];
});
const incomplete = computed(() =>
  scene.value.some((c) => !c.before || !c.after),
);
</script>
<template>
  <section ref="sceneRoot" class="rollback-scene" aria-label="回档实景对比">
    <div class="scene-title">
      <strong v-if="conflictView">冲突位置</strong>
      <span aria-live="polite">
        {{ whole ? "" : "局部 · " }}{{ historical ? "历史对照" : summary || "无改动" }}
      </span>
      <button v-if="conflictView" type="button" class="target-toggle" @click="resetView">返回预览</button>
      <select v-else-if="pages.length > 1" v-model="page" aria-label="预览区域">
        <option v-for="(b, i) in pages" :key="i" :value="i">
          {{ b.overview ? "完整预览" : pages.length === 2 && pages[0].overview ? "放大全部改动" : "局部 " + (i + (pages[0].overview ? 0 : 1)) + " · " + b.anchor.x + ", " + b.anchor.y }}
        </option>
      </select>
      <OutlineToggle v-model="showOutline" />
    </div>
    <div v-if="skippedOutside" class="scene-warning" role="status">
      {{ skippedOutside }} 格在选区外，扩大选区可包含完整物体
    </div>
    <div class="scene-pair">
      <figure v-for="side in ['before', 'after']" :key="side">
        <figcaption>
          {{ side === "before" ? "当前状态" : historical ? "历史目标 · 仅供对照" : allSkipped ? "预计回档后 · 无变化" : "预计回档后" }}
          <button v-if="side === 'after' && historicalAvailable" type="button" class="target-toggle" :aria-pressed="historical"
            @click="inspectTarget = !inspectTarget">{{ historical ? "返回实际方案" : "对照历史目标" }}</button>
        </figcaption>
        <svg
          role="img"
          :aria-label="side === 'before' ? '当前状态' : historical ? '历史目标' : '预计回档后'"
          :viewBox="[view.x, view.y, view.width, view.height].join(' ')"
        >
          <WorldSnapshotLayer
            historical
            :snapshot="manifest"
            :view="view"
            :cells="scene"
            :side="side"
          />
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
    <small v-if="!background" role="status">正在读取周边地图…</small>
    <small v-else-if="background.incomplete || incomplete" role="status"
      >棋盘格表示缺少图格数据。<button
        v-if="background.incomplete"
        @click="retry++"
      >
        重试加载
      </button></small
    >
    <small v-else-if="replay">只读快照 · 线路和容器变化可能不可见</small>
  </section>
</template>
<style scoped>
.rollback-scene {
  flex: none;
  display: grid;
  gap: 10px;
  min-width: 0;
}
.scene-title {
  display: flex;
  align-items: center;
  gap: 8px 12px;
  flex-wrap: wrap;
  font-size: 15px;
}
.scene-title span { margin-right: auto; }
.scene-title span,
small {
  color: var(--muted);
  font-size: 12px;
}
.scene-title select {
  width: auto;
  max-width: 100%;
  font-size: 12px;
  padding: 5px 8px;
}
.target-toggle { padding:6px 12px; border-radius:7px; font-size:12px }
figcaption .target-toggle { margin-left:auto; background:transparent; border:0; min-height:0; color:var(--accent); font-size:12px; padding:4px 6px; }
figcaption .target-toggle:hover { background:var(--input); }
.scene-warning { font-size:13px; padding:10px 12px; border:1px solid #f3ae453d; background:#f3ae4510; color:var(--warn,#ffca78); border-radius:8px }
.scene-title span { font-size:13px; color:var(--text); font-variant-numeric:tabular-nums; }
.scene-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
figure {
  margin: 0;
  position: relative;
  overflow: hidden;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: #101927;
}
figcaption {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 14px;
  min-height:42px;
  box-sizing:border-box;
  background: var(--surface-raised, var(--input));
  font-size: 13px;
  font-weight: 600;
}
figcaption:before {
  content: "";
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--danger);
}
figure + figure figcaption:before { background: var(--ok); }
svg {
  display: block;
  width: 100%;
  aspect-ratio: 16/9;
}
small { line-height: 1.65; }
@media (max-width: 650px) {
  .scene-pair { grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .scene-title { gap: 5px 8px; }
  .scene-title span { font-size:12px; }
  .rollback-scene { gap:8px; }
  small { line-height:1.5; font-size:11px; }
  .scene-title strong { margin-right: auto; }
  figcaption { padding: 6px 10px; }
}
</style>
