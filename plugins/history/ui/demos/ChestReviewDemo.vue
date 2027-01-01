<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import ChestDemoGroups from "./ChestDemoGroups.vue";
import ChestDemoBoard from "./ChestDemoBoard.vue";
import ChestDemoItem from "./ChestDemoItem.vue";
import ChestDemoMap from "./ChestDemoMap.vue";
import { groups as examples, items } from "./chest-data.js";
import "./chest-demos.css";
import "./chest-review.css";

const key = (g, slot, row) => `${g.id}:${slot}:${row.id}`;
function operations(g) {
  return g.slots
    .flatMap((slot) =>
      slot.history.map((row) => ({
        ...row,
        slot: slot.slot,
        key: key(g, slot.slot, row),
        groupId: g.id,
      })),
    )
    .sort(
      (a, b) => a.time.localeCompare(b.time) || a.slot - b.slot || a.id - b.id,
    );
}
const groups = examples.map((g) => ({
  ...g,
  edits: operations(g).filter((r) => !r.other).length,
}));
const player = ref(""),
  day = ref("today"),
  item = ref(""),
  search = ref(""),
  conflictsOnly = ref(false);
const focused = ref(groups[0].id),
  selectedKeys = ref([]),
  activeSlot = ref(null),
  page = ref(0),
  notice = ref("");
const dialog = ref(null),
  confirmItems = ref(false),
  forced = ref([]),
  previewGroups = ref([]);
const detailPanel = ref(null);
const workspace = ref(null);
let layoutObserver;
function fitWorkspace() {
  const el = workspace.value;
  const host = el?.closest("main.workspace");
  if (!el || !host) return;
  const top = el.getBoundingClientRect().top + host.scrollTop;
  const bottom = Math.min(innerHeight, host.getBoundingClientRect().bottom);
  const padding = parseFloat(getComputedStyle(host).paddingBottom) || 0;
  el.style.setProperty(
    "--cr-workspace-height",
    `${Math.max(240, bottom - padding - top)}px`,
  );
}
onMounted(() => {
  layoutObserver = new ResizeObserver(fitWorkspace);
  layoutObserver.observe(workspace.value.closest("main.workspace"));
  layoutObserver.observe(workspace.value.parentElement);
  window.addEventListener("resize", fitWorkspace);
  fitWorkspace();
});
onUnmounted(() => {
  layoutObserver?.disconnect();
  window.removeEventListener("resize", fitWorkspace);
});
const filtered = computed(() =>
  groups.filter(
    (g) =>
      (!player.value || g.player === player.value) &&
      (day.value === "all" ||
        g.day === (day.value === "today" ? "2026-10-19" : "2026-10-18")) &&
      (!conflictsOnly.value || g.slots.some((s) => s.conflict)) &&
      (!item.value ||
        g.slots.some(
          (s) =>
            s.before.id === items[item.value].id ||
            s.after.id === items[item.value].id,
        )) &&
      (!search.value.trim() ||
        `${g.player} ${g.name} ${g.x},${g.y} ${g.day}`.includes(
          search.value.trim(),
        )),
  ),
);
const current = computed(
  () => filtered.value.find((g) => g.id === focused.value) || filtered.value[0],
);
const selectedSet = computed(() => new Set(selectedKeys.value));
const countFor = (g) =>
  operations(g).filter((r) => !r.other && selectedSet.value.has(r.key)).length;
const chosen = computed(() => filtered.value.filter((g) => countFor(g) > 0));
watch([notice, chosen], () => nextTick(fitWorkspace));
const complete = computed(() =>
  chosen.value.filter((g) => countFor(g) === g.edits).map((g) => g.id),
);
const partial = computed(() =>
  chosen.value.filter((g) => countFor(g) < g.edits).map((g) => g.id),
);
const chestCount = computed(
  () => new Set(chosen.value.map((g) => `${g.x},${g.y}`)).size,
);
const entries = computed(() =>
  current.value
    ? operations(current.value).filter(
        (r) => activeSlot.value === null || r.slot === activeSlot.value,
      )
    : [],
);
const eligible = computed(() => entries.value.filter((r) => !r.other));
const currentCount = computed(() =>
  current.value ? countFor(current.value) : 0,
);

watch(
  () => current.value?.id,
  () => {
    activeSlot.value = null;
    page.value = 0;
    stopPaint();
  },
);
watch([player, day, item, search, conflictsOnly], () => {
  clearSelection();
  notice.value = "";
});
const chestMap = ref(null);
function focus(g) {
  focused.value = g.id;
  chestMap.value?.focus(g);
}
function selectSlot(slot) {
  activeSlot.value = slot;
  page.value = Math.floor(slot / 40);
}
function selectPage(n) {
  page.value = n;
  activeSlot.value = null;
}
function clearSelection() {
  stopPaint();
  selectedKeys.value = [];
}
function checkGroup(g) {
  stopPaint();
  focus(g);
  const keys = operations(g)
      .filter((r) => !r.other)
      .map((r) => r.key),
    set = new Set(selectedKeys.value);
  const remove = keys.every((k) => set.has(k));
  for (const k of keys) remove ? set.delete(k) : set.add(k);
  selectedKeys.value = [...set];
}
function selectVisible() {
  const set = new Set(selectedKeys.value);
  eligible.value.forEach((r) => set.add(r.key));
  selectedKeys.value = [...set];
}
function selectAllGroups() {
  selectedKeys.value = filtered.value.flatMap((g) =>
    operations(g)
      .filter((r) => !r.other)
      .map((r) => r.key),
  );
}
function toggle(row) {
  if (row.other) return;
  const set = new Set(selectedKeys.value);
  set.has(row.key) ? set.delete(row.key) : set.add(row.key);
  selectedKeys.value = [...set];
}
function reset() {
  player.value = "";
  day.value = "today";
  item.value = "";
  search.value = "";
  conflictsOnly.value = false;
}

let slotPaint = null;
function slotRows(slot) {
  return current.value
    ? operations(current.value).filter((r) => r.slot === slot && !r.other)
    : [];
}
const pickedSlots = computed(
  () =>
    current.value?.slots
      .filter((s) => {
        const rows = slotRows(s.slot);
        return rows.length && rows.every((r) => selectedSet.value.has(r.key));
      })
      .map((s) => s.slot) || [],
);
const partialSlots = computed(
  () =>
    current.value?.slots
      .filter((s) => {
        const rows = slotRows(s.slot);
        return (
          rows.some((r) => selectedSet.value.has(r.key)) &&
          !rows.every((r) => selectedSet.value.has(r.key))
        );
      })
      .map((s) => s.slot) || [],
);
function toggleSlot(slot) {
  selectSlot(slot);
  const rows = slotRows(slot),
    set = new Set(selectedKeys.value);
  const remove = rows.every((r) => set.has(r.key));
  rows.forEach((r) => (remove ? set.delete(r.key) : set.add(r.key)));
  selectedKeys.value = [...set];
}
function paintStart({ slot, remove }) {
  slotPaint = {
    original: [...selectedKeys.value],
    group: current.value?.id,
    remove,
    seen: new Set(),
  };
  activeSlot.value = slot;
  paintSlots([slot]);
}
function paintSlots(slots) {
  if (!slotPaint || current.value?.id !== slotPaint.group) return;
  const set = new Set(selectedKeys.value);
  for (const slot of slots) {
    if (slotPaint.seen.has(slot)) continue;
    slotPaint.seen.add(slot);
    slotRows(slot).forEach((r) =>
      slotPaint.remove ? set.delete(r.key) : set.add(r.key),
    );
  }
  selectedKeys.value = [...set];
}
function stopPaint(cancel = false) {
  if (cancel && slotPaint) selectedKeys.value = slotPaint.original;
  slotPaint = null;
}
function selectCurrent() {
  const set = new Set(selectedKeys.value);
  operations(current.value)
    .filter((r) => !r.other)
    .forEach((r) => set.add(r.key));
  selectedKeys.value = [...set];
}
function clearCurrent() {
  stopPaint();
  const keys = new Set(operations(current.value).map((r) => r.key));
  selectedKeys.value = selectedKeys.value.filter((k) => !keys.has(k));
}
onUnmounted(() => stopPaint());

const previewSlots = computed(() =>
  previewGroups.value.flatMap((g) =>
    g.affected.map((s) => ({ ...s, group: g })),
  ),
);
const conflictSlots = computed(() =>
  previewSlots.value.filter((s) => s.conflict),
);
const executableCount = computed(() =>
  previewSlots.value
    .filter((s) => !s.conflict || forced.value.includes(s.key))
    .reduce((n, s) => n + s.selected.length, 0),
);
const previewCount = computed(() =>
  previewGroups.value.reduce((n, g) => n + g.operations.length, 0),
);
async function preview() {
  stopPaint();
  previewGroups.value = chosen.value.map((g) => {
    const rows = operations(g).filter(
      (r) => !r.other && selectedSet.value.has(r.key),
    );
    return {
      ...g,
      operations: rows,
      affected: g.slots
        .filter((s) => rows.some((r) => r.slot === s.slot))
        .map((s) => {
          const selected = s.history.filter(
            (r) => !r.other && selectedSet.value.has(key(g, s.slot, r)),
          );
          const lastIndex = Math.max(
            ...selected.map((r) => s.history.indexOf(r)),
          );
          const later = s.history
            .slice(lastIndex + 1)
            .filter((r) => !selectedSet.value.has(key(g, s.slot, r)));
          return {
            slot: s.slot,
            key: `${g.id}:${s.slot}`,
            selected,
            conflict: later.length > 0,
            later,
          };
        }),
    };
  });
  if (!previewGroups.value.length) return;
  forced.value = [];
  confirmItems.value = false;
  await nextTick();
  dialog.value.showModal();
}
function simulate() {
  const skipped = previewCount.value - executableCount.value;
  notice.value = `已模拟回退 ${executableCount.value} 条修改，涉及 ${new Set(previewSlots.value.filter((s) => !s.conflict || forced.value.includes(s.key)).map((s) => `${s.group.x},${s.group.y}`)).size} 个箱子；跳过 ${skipped} 条冲突修改，强制覆盖 ${forced.value.length} 格。未修改真实服务器。`;
  dialog.value.close();
}
</script>

<template>
  <div class="cd-demo cr-demo">
    <header class="cr-page-head">
      <div>
        <a href="#/s/history" class="cd-back">← 返回历史记录</a>
        <h1>箱子日志 <span>方案 A · 地图联动审阅</span></h1>
      </div>
      <span class="cd-demo-badge"
        ><i />真实测试服地图 · 示例操作 · 回退仅模拟</span
      >
    </header>
    <section class="cd-filters cr-filters" aria-label="箱子日志筛选">
      <div class="cd-filter-toolbar">
        <label class="cd-search"
          ><span>⌕</span
          ><input
            v-model="search"
            aria-label="搜索箱子记录"
            placeholder="搜索箱子、玩家或坐标…"
        /></label>
        <div class="cd-day-chips">
          <button
            v-for="d in [
              { id: 'today', name: '今天' },
              { id: 'yesterday', name: '昨天' },
              { id: 'all', name: '全部日期' },
            ]"
            :key="d.id"
            :aria-pressed="day === d.id"
            @click="day = d.id"
          >
            {{ d.name }}
          </button>
        </div>
        <label class="cd-check"
          ><input v-model="conflictsOnly" type="checkbox" />只看有冲突</label
        >
        <button class="cd-reset" @click="reset">清空条件</button>
      </div>
      <div class="cd-tag-row">
        <strong>玩家</strong
        ><button
          v-for="p in ['', '小满', '星河', '晚风']"
          :key="p"
          :aria-pressed="player === p"
          @click="player = p"
        >
          {{ p || "全部玩家" }}</button
        ><span class="cd-filter-separator" /><strong>物品</strong
        ><button :aria-pressed="!item" @click="item = ''">全部物品</button
        ><button
          v-for="k in ['dirt', 'iron', 'potion']"
          :key="k"
          :aria-pressed="item === k"
          @click="item = item === k ? '' : k"
        >
          <ChestDemoItem :item="{ ...items[k], count: 1 }" />
        </button>
      </div>
    </section>
    <div class="cr-selection-bar">
      <span
        ><strong>{{ filtered.length }}</strong> 组日记录 ·
        {{ new Set(filtered.map((g) => `${g.x},${g.y}`)).size }} 个箱子</span
      >
      <div>
        <button @click="selectAllGroups" :disabled="!filtered.length">
          全选筛选结果</button
        ><button @click="clearSelection" :disabled="!selectedKeys.length">
          清除选择</button
        ><strong class="cr-selection-count"
          >已选 {{ selectedKeys.length }} 条 · {{ chestCount }} 个箱子</strong
        ><button
          class="cd-primary"
          :disabled="!selectedKeys.length"
          @click="preview"
        >
          预览回退{{
            selectedKeys.length ? ` · ${selectedKeys.length} 条` : ""
          }}
        </button>
      </div>
    </div>
    <p v-if="notice" class="cd-notice" role="status">{{ notice }}</p>
    <main ref="workspace" class="cr-workspace cd-workspace">
      <ChestDemoGroups
        :rows="filtered"
        :current="current"
        :selected="complete"
        :partial="partial"
        variant="list"
        @focus="focus"
        @check="checkGroup"
      />
      <div class="cr-review-column">
        <ChestDemoMap
          ref="chestMap"
          :rows="filtered"
          :current="current"
          :selected="chosen.map((g) => g.id)"
          @focus="focus"
        />
        <section v-if="current" class="cr-detail" aria-label="当前箱子编辑详情">
          <header class="cr-detail-head">
            <div>
              <span class="cr-breadcrumb"
                >{{ current.player }} · {{ current.day }} · {{ current.x }},
                {{ current.y }}</span
              >
              <h2>{{ current.name }}</h2>
            </div>
            <span
              >本组已选 <b>{{ currentCount }}</b> / {{ current.edits }} 条</span
            >
          </header>
          <div v-if="chosen.length > 1" class="cr-batch-note">
            跨箱子选择已保留：{{ chestCount }} 个箱子、{{ chosen.length }}
            组日记录。当前查看此箱子，回退预览包含所有已选修改。
          </div>
          <div class="cr-inventory-toolbar">
            <span
              ><strong>在箱子内拖过物品，选择要回退的格子</strong
              ><small
                >拖过已选格子可取消；左右同步，切换箱子保留选择</small
              ></span
            >
            <div>
              <span class="cr-picked-count"
                >已选 {{ pickedSlots.length + partialSlots.length }} 格</span
              ><button @click="selectCurrent">本箱全选</button
              ><button :disabled="!currentCount" @click="clearCurrent">
                清除此箱
              </button>
            </div>
          </div>
          <div class="cr-inventory-scroll">
            <div class="cd-boards paired cd-simple-pair cr-inventories">
              <ChestDemoBoard
                v-for="side in ['before', 'after']"
                :key="side"
                :group="current"
                :selected="activeSlot ?? undefined"
                :page="page"
                :side="side"
                selectable
                :picked="pickedSlots"
                :partial="partialSlots"
                @select="toggleSlot"
                @paint-start="paintStart"
                @paint-slots="paintSlots"
                @paint-end="stopPaint()"
                @paint-cancel="stopPaint(true)"
              />
            </div>
          </div>
          <div class="cr-inventory-footer">
            <span
              ><i class="cr-slot-key" />有修改
              <i class="cr-slot-key conflict" />后续冲突 · 拖选格子回退</span
            >
            <div v-if="current.capacity > 40" class="cd-pages">
              <button
                v-for="p in Math.ceil(current.capacity / 40)"
                :key="p"
                :aria-pressed="page === p - 1"
                @click="selectPage(p - 1)"
              >
                {{ (p - 1) * 40 + 1 }}–{{ Math.min(p * 40, current.capacity) }}
              </button>
            </div>
          </div>
          <p class="cr-inventory-note">
            左：首次修改前；右：最后修改后。格子仅显示图标与数量；灰格无记录，不代表空槽。
          </p>
          <details ref="detailPanel" class="cr-edits" aria-label="箱子修改记录">
            <summary>
              <strong>原始修改明细</strong
              ><span
                >{{
                  activeSlot === null ? "全部槽位" : `第 ${activeSlot + 1} 格`
                }}
                · {{ entries.length }} 条，可展开按条微调</span
              >
            </summary>
            <header>
              <div>
                <h3>
                  编辑明细 <small>{{ entries.length }} 条</small>
                </h3>
                <span>主要在上方箱子内拖选；这里可逐条调整回退范围</span>
              </div>
              <div class="cr-edit-tools">
                <button
                  :aria-pressed="activeSlot === null"
                  @click="activeSlot = null"
                >
                  全部槽位</button
                ><span v-if="activeSlot !== null" class="cr-slot-filter"
                  >第 {{ activeSlot + 1 }} 格
                  <button aria-label="清除槽位筛选" @click="activeSlot = null">
                    ×
                  </button></span
                ><button @click="selectVisible" :disabled="!eligible.length">
                  选择当前明细
                </button>
              </div>
            </header>
            <div class="cr-edit-columns">
              <span></span><span>时间 / 玩家</span><span>槽位 / 操作</span
              ><span>修改前 → 修改后</span><span>状态</span>
            </div>
            <div class="cr-edit-scroll">
              <article
                v-for="row in entries"
                :key="row.key"
                :data-edit-key="row.key"
                class="cr-edit-row"
                :class="{
                  selected: selectedSet.has(row.key),
                  other: row.other,
                }"
                role="checkbox"
                :aria-label="`${row.time} 第${row.slot + 1}格 ${row.other || current.player} ${row.action}`"
                :aria-checked="selectedSet.has(row.key)"
                :aria-disabled="!!row.other"
                :tabindex="row.other ? -1 : 0"
                @click="toggle(row)"
                @keydown.space.prevent="toggle(row)"
                @keydown.enter.prevent="toggle(row)"
              >
                <input
                  type="checkbox"
                  :checked="selectedSet.has(row.key)"
                  :disabled="!!row.other"
                  :aria-label="`选择修改 ${row.key}`"
                  @click.stop
                  @change="toggle(row)"
                />
                <span class="cr-row-time"
                  ><b>{{ row.time }}</b
                  ><small
                    >{{ row.other || current.player }} · #{{ row.id }}</small
                  ></span
                >
                <span class="cr-row-action"
                  ><b>第 {{ row.slot + 1 }} 格</b
                  ><small>{{ row.action }}</small></span
                >
                <span class="cr-row-items"
                  ><ChestDemoItem :item="row.before" icon-only /><span>→</span
                  ><ChestDemoItem :item="row.after" icon-only
                /></span>
                <span class="cr-row-state" :class="{ warning: row.other }">{{
                  row.other
                    ? "他人后续修改 · 仅供核对"
                    : selectedSet.has(row.key)
                      ? "已选回退"
                      : "可选择"
                }}</span>
              </article>
            </div>
          </details>
        </section>
        <section v-else class="cr-empty">
          没有匹配的箱子记录。<button @click="reset">重置筛选</button>
        </section>
      </div>
    </main>
    <dialog
      ref="dialog"
      class="cd-preview-dialog cr-preview"
      aria-label="模拟回退预览"
    >
      <header>
        <div>
          <span class="cd-eyebrow">精确到所选修改 · 模拟预览</span>
          <h2>
            回退 {{ previewCount }} 条修改 ·
            {{ new Set(previewGroups.map((g) => `${g.x},${g.y}`)).size }} 个箱子
          </h2>
        </div>
        <button aria-label="关闭模拟预览" @click="dialog.close()">×</button>
      </header>
      <p>
        只包含勾选的修改，按事件倒序回退。后续未选修改会提示冲突，由你逐格选择跳过或强制覆盖；实际冲突以服端预览为准。
      </p>
      <section v-for="g in previewGroups" :key="g.id" class="cr-preview-group">
        <h3>
          {{ g.player }} · {{ g.name }}
          <small>{{ g.day }} · {{ g.operations.length }} 条修改</small>
        </h3>
        <div class="cr-preview-event-list">
          <span v-for="row in g.operations" :key="row.key"
            >{{ row.time }} · 第 {{ row.slot + 1 }} 格 · #{{ row.id }}</span
          >
        </div>
      </section>
      <section v-if="conflictSlots.length" class="cd-preview-conflict">
        <b>{{ conflictSlots.length }} 格存在后续未选修改，默认跳过</b
        ><label
          v-for="s in conflictSlots"
          :key="s.key"
          class="cr-conflict-choice"
          ><input
            v-model="forced"
            :value="s.key"
            type="checkbox"
            :aria-label="`强制覆盖 ${s.group.player} ${s.group.name} 第${s.slot + 1}格`"
          /><span
            ><strong>{{ s.group.name }} · 第 {{ s.slot + 1 }} 格</strong
            ><small
              >{{
                s.later
                  .map((r) => `${r.other || s.group.player} ${r.time}`)
                  .join("、")
              }}
              后续修改 ·
              {{ forced.includes(s.key) ? "将强制覆盖" : "将跳过" }}</small
            ></span
          ></label
        >
      </section>
      <label class="cd-check cd-confirm-items"
        ><input
          v-model="confirmItems"
          type="checkbox"
        />我已查看物品增删影响；箱子回退不追改玩家背包</label
      >
      <footer>
        <small
          >将模拟 {{ executableCount }} 条，跳过
          {{ previewCount - executableCount }} 条；不向游戏服写入</small
        ><button
          class="cd-primary"
          :disabled="!confirmItems || !executableCount"
          @click="simulate"
        >
          确认模拟回退
        </button>
      </footer>
    </dialog>
  </div>
</template>
