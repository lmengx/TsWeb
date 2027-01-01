<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import LayoutRecords from "./LayoutRecords.vue";
import LayoutMap from "./LayoutMap.vue";
import BlockLabel from "./BlockLabel.vue";
import {
  edits,
  people,
  blocks,
  actions,
  newFilters,
  filterRows,
  clock,
} from "./data.js";
import "./history-demos.css";
import "./history-layouts.css";
const options = [
  {
    id: "a",
    name: "并排审阅",
    subtitle: "左列表右地图，上方展开筛选",
    detail:
      "左侧查看编辑记录，右侧联动地图；上方筛选区占工作区约 30% 高度，常用标签直接展开。拖动分隔线调整列表与地图宽度。",
  },
  {
    id: "b",
    name: "上图下表",
    subtitle: "通栏地图，完整表格紧贴下方",
    detail:
      "地图与记录共享一屏高度，拖动横向分隔线分配空间。表格直接展示前后变化，适合同时比较大量编辑。",
  },
  {
    id: "c",
    name: "日志与地图抽屉",
    subtitle: "先浏览完整日志，需要时打开地图",
    detail:
      "默认给编辑列表完整宽度，点击记录后展开地图侧栏；随时收起地图继续查阅。适合以搜索、筛选和批量选择为主的操作。",
  },
];
const initial = new URLSearchParams(location.hash.split("?")[1]).get("demo");
const mode = ref(options.some((o) => o.id === initial) ? initial : "a");
const filters = ref({ ...newFilters(), time: "week" });
const picker = ref("");
const pickerSearch = ref("");
const focused = ref(null),
  selected = ref([]),
  selection = ref(null),
  applied = ref([]),
  notice = ref("");
const drawerOpen = ref(false),
  filterArea = ref(null),
  filterHeight = ref("240px"),
  shell = ref(null),
  dialog = ref(null),
  forces = ref([]),
  previewRows = ref([]);
const shares = ref({ a: 55, b: 35, c: 46 });
const inlineGroups = [
  { key: "players", title: "玩家", values: people },
  { key: "blocks", title: "方块", values: blocks.map((b) => b.name) },
  { key: "actions", title: "操作", values: actions },
];
function countTag(key, value) {
  return filterRows(edits, filters.value, key).filter(
    (r) =>
      r[{ players: "player", blocks: "block", actions: "action" }[key]] ===
      value,
  ).length;
}
const dragging = ref(false);
const shellHeight = ref("650px");
let returnFocus;
const definition = computed(() => options.find((o) => o.id === mode.value));
const filtered = computed(() => filterRows(edits, filters.value));
const visible = computed(() =>
  filtered.value.filter(
    (r) =>
      !selection.value ||
      (r.x >= selection.value.x &&
        r.x < selection.value.x + selection.value.width &&
        r.y >= selection.value.y &&
        r.y < selection.value.y + selection.value.height),
  ),
);
const current = computed(
  () =>
    visible.value.find((r) => r.id === focused.value) ||
    visible.value[0] ||
    null,
);
const selectedRows = computed(() =>
  visible.value.filter((r) => selected.value.includes(r.id)),
);
const activeTags = computed(() =>
  ["players", "blocks", "actions"].flatMap((key) =>
    filters.value[key].map((value) => ({
      key,
      value,
      exclude: filters.value.modes[key] === "exclude",
    })),
  ),
);
const pickerOptions = computed(() =>
  (picker.value === "players" ? people : blocks.map((b) => b.name)).filter(
    (n) => n.includes(pickerSearch.value),
  ),
);
const conflicts = computed(() => previewRows.value.filter((r) => r.conflict));
const permitted = computed(() =>
  previewRows.value.filter((r) => !r.conflict || forces.value.includes(r.id)),
);
watch(
  filters,
  () => {
    selected.value = [];
    selection.value = null;
    focused.value = null;
    notice.value = "";
  },
  { deep: true },
);
watch(selection, () => {
  selected.value = [];
  focused.value = null;
});
function choose(id) {
  mode.value = id;
  picker.value = "";
  history.replaceState(
    null,
    "",
    location.pathname + location.search + "#/s/history/demos?view=map&demo=" + id,
  );
}
function toggle(key, value) {
  const rows = filters.value[key];
  filters.value = {
    ...filters.value,
    [key]: rows.includes(value)
      ? rows.filter((v) => v !== value)
      : [...rows, value],
  };
}
function reset() {
  filters.value = { ...newFilters(), time: "week" };
}
function locate(row) {
  focused.value = row.id;
  if (mode.value === "c") drawerOpen.value = true;
}
function check(row) {
  selected.value = selected.value.includes(row.id)
    ? selected.value.filter((id) => id !== row.id)
    : [...selected.value, row.id];
}
function all() {
  selected.value = visible.value.every((r) => selected.value.includes(r.id))
    ? []
    : visible.value.map((r) => r.id);
}
function openPicker(key) {
  picker.value = picker.value === key ? "" : key;
  pickerSearch.value = "";
}
function beginResize(e) {
  if (e.button !== 0) return;
  dragging.value = true;
  e.currentTarget.setPointerCapture(e.pointerId);
  e.preventDefault();
}
function resize(e) {
  if (!dragging.value || !shell.value) return;
  const box = shell.value.getBoundingClientRect();
  const value =
    mode.value === "b"
      ? ((e.clientY - box.top) / box.height) * 100
      : ((box.right - e.clientX) / box.width) * 100;
  shares.value[mode.value] = Math.max(
    30,
    Math.min(mode.value === "b" ? 65 : 70, value),
  );
}
function resizeKey(e) {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key))
    return;
  e.preventDefault();
  const delta = ["ArrowLeft", "ArrowUp"].includes(e.key) ? -5 : 5;
  shares.value[mode.value] = Math.max(
    30,
    Math.min(
      65,
      shares.value[mode.value] + (mode.value !== "b" ? -delta : delta),
    ),
  );
}
async function preview(single = false) {
  previewRows.value = single
    ? current.value
      ? [current.value]
      : []
    : selectedRows.value.length
      ? [...selectedRows.value]
      : current.value
        ? [current.value]
        : [];
  if (!previewRows.value.length) return;
  forces.value = [];
  returnFocus = document.activeElement;
  await nextTick();
  dialog.value.showModal();
}
function simulate() {
  applied.value = [
    ...new Set([...applied.value, ...permitted.value.map((r) => r.id)]),
  ];
  notice.value = `已模拟回退 ${permitted.value.length} 条，跳过 ${previewRows.value.length - permitted.value.length} 条。未操作游戏世界。`;
  dialog.value.close();
}
function closeDialog() {
  returnFocus?.focus?.();
}
function keys(e) {
  if (e.key === "Escape") picker.value = "";
  if (
    e.key === "/" &&
    !["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName) &&
    !dialog.value?.open
  ) {
    e.preventDefault();
    document.querySelector(".hl-search input")?.focus();
  }
}
function outside(e) {
  if (!e.target.closest(".hl-picker")) picker.value = "";
}
async function updateHeight() {
  await nextTick();
  if (mode.value === "a" && filterArea.value && window.innerWidth > 800) {
    const available =
      window.innerHeight -
      filterArea.value.getBoundingClientRect().top -
      window.scrollY -
      36;
    filterHeight.value = Math.max(130, Math.round(available * 0.3)) + "px";
    await nextTick();
  }
  if (shell.value)
    shellHeight.value =
      Math.max(
        mode.value === "a" ? 300 : 480,
        window.innerHeight -
          shell.value.getBoundingClientRect().top -
          window.scrollY -
          36,
      ) + "px";
}
watch(
  () => [
    mode.value,
    activeTags.value.length,
    !!selection.value,
    !!notice.value,
    !!filters.value.q,
  ],
  updateHeight,
);
onMounted(() => {
  updateHeight();
  window.addEventListener("resize", updateHeight);
  window.addEventListener("keydown", keys);
  window.addEventListener("click", outside);
});
onUnmounted(() => {
  window.removeEventListener("resize", updateHeight);
  window.removeEventListener("keydown", keys);
  window.removeEventListener("click", outside);
});
</script>
<template>
  <div class="hd-gallery hl-gallery">
    <header class="hl-page-head">
      <div>
        <a class="hd-back" href="#/s/history">← 正式页面</a>
        <h1>地图与记录，三种布局</h1>
      </div>
      <span class="hl-demo-label"><i />交互演示 · 固定示例数据</span>
    </header>
    <nav class="hl-modes" aria-label="布局方案">
      <button
        v-for="o in options"
        :key="o.id"
        :aria-pressed="mode === o.id"
        @click="choose(o.id)"
      >
        <b>{{ o.id.toUpperCase() }}</b
        ><span
          ><strong>{{ o.name }}</strong
          ><small>{{ o.subtitle }}</small></span
        ><span class="hl-mode-check">{{ mode === o.id ? "✓" : "↗" }}</span>
      </button>
    </nav>
    <section
      ref="filterArea"
      class="hl-filter-area"
      :class="{ 'hl-expanded-filters': mode === 'a' }"
      :style="{ '--hl-filter-height': filterHeight }"
      aria-label="筛选条件"
    >
      <div class="hl-toolbar">
        <label class="hl-search"
          ><svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
            <circle cx="10" cy="10" r="6" />
            <path d="m15 15 5 5" /></svg
          ><input
            v-model="filters.q"
            aria-label="搜索编辑记录"
            placeholder="搜索玩家、方块、坐标…"
          /><kbd>/</kbd></label
        >
        <div class="hl-quick-times">
          <button
            v-for="t in [
              { id: 'hour', name: '近 1 小时' },
              { id: 'today', name: '今天' },
              { id: 'week', name: '近 7 天' },
              ...(mode === 'a' ? [{ id: 'custom', name: '自定义时间' }] : []),
            ]"
            :key="t.id"
            :aria-pressed="filters.time === t.id"
            @click="filters.time = t.id"
          >
            {{ t.name }}
          </button>
        </div>
        <template v-if="mode !== 'a'">
          <div
            v-for="key in ['players', 'blocks']"
            :key="key"
            class="hl-picker"
          >
            <button :aria-expanded="picker === key" @click="openPicker(key)">
              {{ key === "players" ? "玩家" : "方块"
              }}<b v-if="filters[key].length">{{ filters[key].length }}</b
              ><span>⌄</span>
            </button>
            <div v-if="picker === key" class="hl-picker-panel">
              <div class="hl-picker-title">
                <strong>{{
                  key === "players" ? "筛选玩家" : "筛选方块"
                }}</strong
                ><select
                  v-model="filters.modes[key]"
                  :aria-label="`${key === 'players' ? '玩家' : '方块'}筛选方式`"
                >
                  <option value="include">只看所选</option>
                  <option value="exclude">排除所选</option>
                </select>
              </div>
              <input
                v-model="pickerSearch"
                aria-label="搜索筛选标签"
                placeholder="输入名称筛选标签…"
              />
              <div class="hl-picker-options">
                <button
                  :aria-pressed="!filters[key].length"
                  @click="filters[key] = []"
                >
                  全部</button
                ><button
                  v-for="value in pickerOptions"
                  :key="value"
                  :aria-pressed="filters[key].includes(value)"
                  @click="toggle(key, value)"
                >
                  <BlockLabel v-if="key === 'blocks'" :name="value" /><span
                    v-else
                    >{{ value }}</span
                  ><span v-if="filters[key].includes(value)">✓</span>
                </button>
              </div>
              <small>点击即筛选，可多选</small>
            </div>
          </div>
          <div class="hl-actions" aria-label="操作标签">
            <button
              v-for="a in actions"
              :key="a"
              :aria-pressed="filters.actions.includes(a)"
              @click="toggle('actions', a)"
            >
              {{ a }}
            </button>
          </div>
        </template>
        <div v-if="mode === 'a'" class="hl-filter-summary">
          <small>点击标签即筛选 · 可多选或排除</small
          ><button @click="reset">重置筛选</button>
        </div>
        <button
          v-if="mode === 'c'"
          class="hl-drawer-toggle"
          :aria-expanded="drawerOpen"
          @click="drawerOpen = !drawerOpen"
        >
          {{ drawerOpen ? "收起地图" : "打开地图" }}
        </button>
      </div>
      <div v-if="mode === 'a'" class="hl-inline-filters">
        <div v-if="filters.time === 'custom'" class="hl-custom-dates">
          <label
            >开始时间<input
              v-model="filters.from"
              type="datetime-local"
              aria-label="开始时间" /></label
          ><label
            >结束时间<input
              v-model="filters.to"
              type="datetime-local"
              aria-label="结束时间"
          /></label>
        </div>
        <div
          v-for="group in inlineGroups"
          :key="group.key"
          class="hl-inline-group"
          :data-filter="group.key"
        >
          <strong>{{ group.title }}</strong>
          <select
            v-model="filters.modes[group.key]"
            :aria-label="`${group.title}筛选方式`"
          >
            <option value="include">只看所选</option>
            <option value="exclude">排除所选</option>
          </select>
          <div class="hl-inline-options">
            <button
              :aria-pressed="!filters[group.key].length"
              @click="filters[group.key] = []"
            >
              全部</button
            ><button
              v-for="value in group.values"
              :key="value"
              :aria-pressed="filters[group.key].includes(value)"
              :class="{
                excluded:
                  filters.modes[group.key] === 'exclude' &&
                  filters[group.key].includes(value),
              }"
              @click="toggle(group.key, value)"
            >
              <BlockLabel v-if="group.key === 'blocks'" :name="value" /><span
                v-else
                >{{ value }}</span
              ><small>{{ countTag(group.key, value) }}</small>
            </button>
          </div>
        </div>
      </div>
      <div
        v-if="activeTags.length || selection || filters.q"
        class="hl-active-tags"
      >
        <span>已筛选</span
        ><button
          v-for="tag in activeTags"
          :key="tag.key + tag.value"
          @click="toggle(tag.key, tag.value)"
        >
          <span v-if="tag.exclude">排除 </span
          ><BlockLabel v-if="tag.key === 'blocks'" :name="tag.value" /><span
            v-else
            >{{ tag.value }}</span
          ><span>×</span></button
        ><button v-if="selection" @click="selection = null">地图选区 ×</button
        ><button class="hl-clear" @click="reset">清空筛选</button>
      </div>
    </section>
    <div class="hl-layout-hint">
      <span>{{ definition.detail }}</span
      ><small
        >{{ visible.length }} 条编辑 ·
        {{ visible.reduce((sum, r) => sum + r.cells, 0) }} 格</small
      >
    </div>
    <div v-if="notice" class="hl-notice" role="status">
      <span>{{ notice }}</span
      ><button
        @click="
          applied = [];
          notice = '';
        "
      >
        撤销模拟
      </button>
    </div>
    <div
      ref="shell"
      class="hl-shell"
      :class="[
        'hl-layout-' + mode,
        { 'is-drawer-open': drawerOpen, 'is-resizing': dragging },
      ]"
      :style="{ '--hl-share': shares[mode] + '%', '--hl-height': shellHeight }"
    >
      <LayoutMap
        v-if="mode !== 'c' || drawerOpen"
        :rows="visible"
        :current="current"
        :selected="selected"
        :selection="selection"
        :wide="mode === 'b'"
        @locate="locate"
        @select="selection = $event"
        @preview="preview(true)"
      />
      <div
        v-if="mode !== 'c' || drawerOpen"
        class="hl-divider"
        role="separator"
        tabindex="0"
        :aria-orientation="mode === 'b' ? 'horizontal' : 'vertical'"
        :aria-valuenow="Math.round(shares[mode])"
        :aria-valuemin="30"
        :aria-valuemax="70"
        aria-label="调整地图和列表大小"
        @pointerdown="beginResize"
        @pointermove="resize"
        @pointerup="dragging = false"
        @lostpointercapture="dragging = false"
        @keydown="resizeKey"
      >
        <span />
      </div>
      <LayoutRecords
        :rows="visible"
        :current="current"
        :selected="selected"
        :applied="applied"
        :compact="mode === 'a' || (mode === 'c' && drawerOpen)"
        @locate="locate"
        @check="check"
        @all="all"
        @preview="preview(false)"
      />
    </div>
    <p class="hl-demo-foot">
      三版共用示例记录，标签自动筛选、地图定位、框选与冲突预览均可操作。示意底图固定，不随筛选重建；回退仅模拟。
    </p>
    <dialog
      ref="dialog"
      class="hl-preview"
      aria-labelledby="hl-preview-title"
      @close="closeDialog"
    >
      <header>
        <div>
          <small>示例操作 · 不写入游戏世界</small>
          <h2 id="hl-preview-title">回退预览</h2>
        </div>
        <button aria-label="关闭回退预览" @click="dialog.close()">×</button>
      </header>
      <p>
        {{ previewRows.length }} 条记录，{{ conflicts.length }}
        条含后续修改。未勾选的冲突会跳过。
      </p>
      <div class="hl-preview-rows">
        <article
          v-for="r in previewRows"
          :key="r.id"
          :class="{ 'has-conflict': r.conflict }"
        >
          <div>
            <strong>#{{ r.id }} · {{ r.player }} · {{ clock(r.time) }}</strong
            ><small
              >{{ r.area }} · ({{ r.x }}, {{ r.y }}) · {{ r.cells }} 格</small
            >
          </div>
          <div class="hl-preview-change">
            <BlockLabel :name="r.after" /><span>→</span
            ><BlockLabel :name="r.before" />
          </div>
          <p v-if="r.conflict">
            ! {{ r.laterPlayer }} 后来修改了这里的图格 ({{ r.x }},
            {{ r.y }})。选择强制覆盖会覆盖对应后续修改。
          </p>
          <label v-if="r.conflict"
            ><input
              v-model="forces"
              type="checkbox"
              :value="r.id"
              :aria-label="`强制覆盖记录 ${r.id}`"
            />强制覆盖此处冲突</label
          ><small v-else class="hl-clean-note">✓ 可回退，无后续修改冲突</small>
        </article>
      </div>
      <footer>
        <span
          >将模拟回退 {{ permitted.length }} 条，跳过
          {{ previewRows.length - permitted.length }} 条</span
        ><button
          class="hl-primary"
          :disabled="!permitted.length"
          @click="simulate"
        >
          确认模拟回退
        </button>
      </footer>
    </dialog>
  </div>
</template>
