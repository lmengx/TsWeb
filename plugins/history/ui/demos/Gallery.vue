<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import Filters from "./Filters.vue";
import DemoMap from "./Map.vue";
import BlockLabel from "./BlockLabel.vue";
import { edits, newFilters, filterRows, clock, day } from "./data.js";
import "./history-demos.css";
const options = [
  {
    id: "a",
    title: "标签日志",
    subtitle: "先筛选，再逐条核查",
    description:
      "熟悉的标签筛选，日志与地图并排，点击一条即可查看位置和前后变化。",
  },
  {
    id: "b",
    title: "地图工作台",
    subtitle: "先找到区域，再追踪记录",
    description:
      "地图占据主视区，框选后记录同步收窄，适合定位集中破坏和整片恢复。",
  },
  {
    id: "c",
    title: "编辑时间线",
    subtitle: "按一次活动成组查看",
    description:
      "把同一玩家、区域和时间段的编辑合成一组，减少逐条翻日志，保留展开核查。",
  },
];
const initial = new URLSearchParams(location.hash.split("?")[1]).get("demo");
const mode = ref(options.some((o) => o.id === initial) ? initial : "c");
const filters = ref(newFilters()),
  focus = ref(null),
  selection = ref(null),
  selectedIds = ref([]),
  page = ref(0),
  preview = ref(false),
  forces = ref([]),
  toast = ref(""),
  applied = ref([]),
  groupOpen = ref("");
const dialog = ref(null),
  searchHost = ref(null);
const filtersOpen = ref(false);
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
    visible.value.find((r) => r.id === focus.value?.id) ||
    visible.value[0] ||
    null,
);
const maxPage = computed(() =>
  Math.max(0, Math.ceil(visible.value.length / 8) - 1),
);
const paged = computed(() =>
  visible.value.slice(page.value * 8, page.value * 8 + 8),
);
const groups = computed(() => {
  const result = new Map();
  for (const r of visible.value) {
    const half = Math.floor(r.time / 1800000),
      key = `${r.player}-${r.area}-${half}`;
    if (!result.has(key))
      result.set(key, {
        key,
        player: r.player,
        area: r.area,
        rows: [],
        time: r.time,
      });
    result.get(key).rows.push(r);
  }
  return [...result.values()].sort((a, b) => b.time - a.time);
});
const activeTags = computed(() =>
  ["players", "blocks", "actions"].flatMap((key) =>
    filters.value[key].map((value) => ({
      key,
      value,
      label: (filters.value.modes[key] === "exclude" ? "排除 " : "") + value,
    })),
  ),
);
const picked = computed(() =>
  visible.value.filter((r) => selectedIds.value.includes(r.id)),
);
const targets = computed(() =>
  picked.value.length ? picked.value : current.value ? [current.value] : [],
);
const conflicts = computed(() => targets.value.filter((r) => r.conflict));
const allowed = computed(() =>
  targets.value.filter((r) => !r.conflict || forces.value.includes(r.id)),
);
const totalCells = computed(() =>
  visible.value.reduce((sum, r) => sum + r.cells, 0),
);
const pickedCells = computed(() =>
  targets.value.reduce((sum, r) => sum + r.cells, 0),
);
const timeLabel = computed(
  () =>
    ({
      hour: "近 1 小时",
      today: "今天",
      week: "近 7 天",
      custom: `${filters.value.from.replace("T", " ")} 至 ${filters.value.to.replace("T", " ")}`,
    })[filters.value.time],
);
const conflictCount = computed(
  () => visible.value.filter((r) => r.conflict).length,
);
watch(
  filters,
  () => {
    page.value = 0;
    focus.value = null;
    selection.value = null;
    selectedIds.value = [];
    preview.value = false;
    forces.value = [];
  },
  { deep: true },
);
watch(selection, () => {
  page.value = 0;
  selectedIds.value = selection.value ? visible.value.map((r) => r.id) : [];
  focus.value = null;
  preview.value = false;
});
function chooseMode(id) {
  mode.value = id;
  preview.value = false;
  history.replaceState(
    null,
    "",
    location.pathname + location.search + "#/s/history/demos?demo=" + id,
  );
}
function reset() {
  filters.value = newFilters();
  toast.value = "";
}
function remove(tag) {
  filters.value = {
    ...filters.value,
    [tag.key]: filters.value[tag.key].filter((v) => v !== tag.value),
  };
}
function locate(row) {
  focus.value = row;
  selectedIds.value = [row.id];
  if (mode.value === "c") {
    const group = groups.value.find((g) => g.rows.some((r) => r.id === row.id));
    if (group) groupOpen.value = group.key;
  }
}
function selectGroup(g, keepOpen = false) {
  selectedIds.value = g.rows.map((r) => r.id);
  focus.value = g.rows[0];
  groupOpen.value = keepOpen ? g.key : groupOpen.value === g.key ? "" : g.key;
}
function check(row) {
  selectedIds.value = selectedIds.value.includes(row.id)
    ? selectedIds.value.filter((id) => id !== row.id)
    : [...selectedIds.value, row.id];
}
function checkPage() {
  const ids = paged.value.map((r) => r.id);
  selectedIds.value = ids.every((id) => selectedIds.value.includes(id))
    ? selectedIds.value.filter((id) => !ids.includes(id))
    : [...new Set([...selectedIds.value, ...ids])];
}
async function openPreview() {
  if (!targets.value.length) return;
  forces.value = [];
  preview.value = true;
  await nextTick();
  dialog.value?.focus();
}
function closePreview() {
  preview.value = false;
  nextTick(() =>
    searchHost.value?.querySelector(".hd-preview-trigger")?.focus(),
  );
}
function simulate() {
  applied.value = [
    ...new Set([...applied.value, ...allowed.value.map((r) => r.id)]),
  ];
  toast.value = `已模拟回退 ${allowed.value.length} 条记录，跳过 ${conflicts.value.length - forces.value.length} 条冲突。`;
  closePreview();
}
function undo() {
  applied.value = [];
  toast.value = "已撤销模拟回退，示例记录恢复。";
}
function keys(e) {
  if (e.key === "Escape" && preview.value) {
    e.preventDefault();
    closePreview();
  } else if (
    !preview.value &&
    e.key === "/" &&
    !["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)
  ) {
    e.preventDefault();
    filtersOpen.value = true;
    nextTick(() =>
      searchHost.value?.querySelector(".hd-search-wrap input")?.focus(),
    );
  }
}
function trap(e) {
  if (e.key !== "Tab") return;
  const nodes = [...dialog.value.querySelectorAll("button,input")].filter(
    (n) => !n.disabled,
  );
  const first = nodes[0],
    last = nodes.at(-1);
  if (
    e.shiftKey &&
    (document.activeElement === first ||
      document.activeElement === dialog.value)
  ) {
    e.preventDefault();
    last?.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first?.focus();
  }
}
onMounted(() => window.addEventListener("keydown", keys));
onUnmounted(() => window.removeEventListener("keydown", keys));
</script>
<template>
  <div ref="searchHost" class="hd-gallery" :class="'hd-mode-' + mode">
    <header class="hd-gallery-head">
      <div>
        <a class="hd-back" href="#/s/history">← 返回地图编辑历史</a>
        <h1>地图历史：查询与查看方案</h1>
        <p>三种查询与查看方式，试着筛选玩家、点击记录，或在地图上框选。</p>
      </div>
      <span class="hd-demo-badge">交互演示 · 示例数据</span>
    </header>
    <nav class="hd-switcher" aria-label="界面方案">
      <button
        v-for="o in options"
        :key="o.id"
        :aria-pressed="mode === o.id"
        @click="chooseMode(o.id)"
      >
        <span class="hd-letter">{{ o.id.toUpperCase() }}</span
        ><span
          ><strong>{{ o.title }}</strong
          ><small>{{ o.subtitle }}</small></span
        ><span class="hd-option-check" v-if="mode === o.id">✓</span>
      </button>
    </nav>
    <p class="hd-design-note">
      {{ options.find((o) => o.id === mode).description
      }}<span> 示例日期：2026-10-18</span>
    </p>
    <button
      class="hd-mobile-filter-toggle"
      :aria-expanded="filtersOpen"
      aria-controls="hd-demo-filters"
      @click="filtersOpen = !filtersOpen"
    >
      <span
        >筛选条件
        <small
          >{{ timeLabel
          }}{{
            activeTags.length ? " · " + activeTags.length + " 个标签" : ""
          }}</small
        ></span
      ><span>{{ filtersOpen ? "收起 −" : "展开 ＋" }}</span>
    </button>
    <div class="hd-workspace">
      <div
        id="hd-demo-filters"
        class="hd-filter-slot"
        :class="{ open: filtersOpen }"
      >
        <div v-if="mode === 'c'" class="hd-section-heading">
          <strong>筛选编辑活动</strong><small>组合条件，缩小范围</small>
        </div>
        <Filters
          :filters="filters"
          :compact="mode === 'c'"
          :map-first="mode === 'b'"
          @change="filters = $event"
          @reset="reset"
        />
      </div>
      <main class="hd-results">
        <div class="hd-result-bar">
          <div>
            <strong>{{ visible.length }}</strong> 条编辑
            <span>· {{ totalCells }} 格 · {{ timeLabel }}</span
            ><span class="hd-conflict-count" v-if="conflictCount"
              >{{ conflictCount }} 条待核查冲突</span
            >
          </div>
          <span class="hd-live-status"
            ><i class="hd-dot" />记录成功的地图变化</span
          >
        </div>
        <div
          v-if="activeTags.length || selection"
          class="hd-active-tags"
          aria-label="已选筛选条件"
        >
          <span>正在查看</span
          ><button
            v-for="tag in activeTags"
            :key="tag.key + tag.value"
            @click="remove(tag)"
            :aria-label="'取消筛选 ' + tag.label"
          >
            <span
              v-if="tag.key === 'blocks' && filters.modes.blocks === 'exclude'"
              >排除</span
            ><BlockLabel v-if="tag.key === 'blocks'" :name="tag.value" /><span
              v-else
              >{{ tag.label }}</span
            >
            <span>×</span></button
          ><button v-if="selection" @click="selection = null">
            框选区域 <span>×</span></button
          ><button class="hd-text-button" @click="reset">清空</button>
        </div>
        <div v-if="toast" class="hd-toast" role="status">
          <span>{{ toast }} 此操作仅作用于演示。</span
          ><button v-if="applied.length" @click="undo">撤销模拟</button
          ><button @click="toast = ''" aria-label="关闭提示">×</button>
        </div>
        <div class="hd-content-grid">
          <section v-if="mode === 'b'" class="hd-primary-map">
            <DemoMap
              :rows="visible"
              :focus="current"
              :selected="selectedIds"
              :selection="selection"
              large
              @focus="locate"
              @select="selection = $event"
            />
            <div class="hd-map-summary">
              <div>
                <strong>{{
                  selection ? "已限定框选区域" : "全图活动分布"
                }}</strong
                ><span>{{
                  selection
                    ? `${visible.length} 条记录在此区域内`
                    : "先点一个活动标记，或框选需要检查的区域"
                }}</span>
              </div>
              <button v-if="selection" @click="selection = null">
                取消区域筛选
              </button>
            </div>
          </section>
          <section v-if="mode === 'a'" class="hd-log-panel">
            <div class="hd-panel-title">
              <h2>编辑记录</h2>
              <small>最新在前 · 点击记录定位</small>
            </div>
            <div class="hd-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        aria-label="选择当前页记录"
                        :checked="
                          paged.length > 0 &&
                          paged.every((r) => selectedIds.includes(r.id))
                        "
                        @change="checkPage"
                      />
                    </th>
                    <th>时间 / 玩家</th>
                    <th>修改内容</th>
                    <th>位置</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="r in paged"
                    :key="r.id"
                    :class="{ active: current?.id === r.id }"
                    tabindex="0"
                    @click="locate(r)"
                    @keydown.enter="locate(r)"
                  >
                    <td @click.stop>
                      <input
                        type="checkbox"
                        :aria-label="'选择记录 ' + r.id"
                        :checked="selectedIds.includes(r.id)"
                        @change="check(r)"
                      />
                    </td>
                    <td>
                      <strong>{{ r.player }}</strong
                      ><small>{{ day(r.time) }} {{ clock(r.time) }}</small>
                    </td>
                    <td>
                      {{ r.action
                      }}<BlockLabel :name="r.block" :item="r.item" /><small
                        >{{ r.cells }} 格
                        <span v-if="applied.includes(r.id)"
                          >· 已模拟回退</span
                        ></small
                      >
                    </td>
                    <td>
                      {{ r.area
                      }}<small class="hd-mono">{{ r.x }}, {{ r.y }}</small>
                    </td>
                    <td>
                      <span
                        :class="
                          r.conflict ? 'hd-state-conflict' : 'hd-state-ok'
                        "
                        >{{ r.conflict ? "有冲突" : "可回退" }}</span
                      >
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-if="!visible.length" class="hd-empty">
              <strong>没有符合条件的编辑</strong
              ><span>取消部分标签，或扩大时间范围。</span
              ><button @click="reset">重置筛选</button>
            </div>
            <footer class="hd-pagination">
              <span
                >{{ visible.length ? page * 8 + 1 : 0 }}–{{
                  Math.min(page * 8 + 8, visible.length)
                }}
                / {{ visible.length }}</span
              >
              <div>
                <button
                  :disabled="page === 0"
                  @click="page--"
                  aria-label="上一页"
                >
                  ←</button
                ><span>{{ page + 1 }} / {{ maxPage + 1 }}</span
                ><button
                  :disabled="page >= maxPage"
                  @click="page++"
                  aria-label="下一页"
                >
                  →
                </button>
              </div>
            </footer>
          </section>
          <section v-if="mode === 'b'" class="hd-map-records">
            <div class="hd-panel-title">
              <h2>区域记录</h2>
              <small>{{ visible.length }} 条</small>
            </div>
            <div class="hd-record-scroll">
              <button
                v-for="r in visible"
                :key="r.id"
                class="hd-mini-record"
                :class="{ active: current?.id === r.id }"
                @click="locate(r)"
              >
                <span class="hd-mini-top"
                  ><strong>{{ r.player }}</strong
                  ><time>{{ clock(r.time) }}</time></span
                ><span
                  >{{ r.action }}<BlockLabel :name="r.block" :item="r.item" />
                  <small>{{ r.cells }} 格</small></span
                ><span class="hd-mini-bottom"
                  >{{ r.area
                  }}<span v-if="r.conflict" class="hd-state-conflict"
                    >有冲突</span
                  ><span v-else class="hd-mono"
                    >{{ r.x }}, {{ r.y }}</span
                  ></span
                >
                <span v-if="current?.id === r.id" class="hd-mini-change"
                  ><span
                    ><small>修改前</small><BlockLabel :name="r.before" /></span
                  ><span>→</span
                  ><span
                    ><small>修改后</small><BlockLabel :name="r.after" /></span
                ></span>
              </button>
              <div v-if="!visible.length" class="hd-empty">
                没有匹配记录<button @click="reset">重置筛选</button>
              </div>
            </div>
          </section>
          <section v-if="mode === 'c'" class="hd-timeline">
            <div class="hd-panel-title">
              <h2>
                编辑活动 <small>{{ groups.length }} 组</small>
              </h2>
              <small>按玩家、区域、半小时分组</small>
            </div>
            <article
              v-for="g in groups"
              :key="g.key"
              class="hd-session"
              :class="{ active: groupOpen === g.key }"
            >
              <div class="hd-session-dot" />
              <div class="hd-session-heading">
                <span class="hd-avatar">{{ g.player.slice(0, 1) }}</span>
                <div>
                  <strong>{{ g.player }}</strong
                  ><span>在 {{ g.area }}</span>
                </div>
                <time>{{ day(g.time) }} {{ clock(g.time) }}</time>
              </div>
              <div class="hd-session-tags">
                <span
                  v-for="b in [...new Set(g.rows.map((r) => r.block))]"
                  :key="b"
                  ><BlockLabel :name="b"
                /></span>
              </div>
              <p>
                {{ g.rows.length }} 次编辑
                <span>· {{ g.rows.reduce((s, r) => s + r.cells, 0) }} 格</span
                ><span
                  v-if="g.rows.some((r) => r.conflict)"
                  class="hd-state-conflict"
                  >含后续修改</span
                >
              </p>
              <div class="hd-session-actions">
                <button @click="selectGroup(g)">
                  {{ groupOpen === g.key ? "收起记录" : "展开并定位" }}</button
                ><button
                  @click="
                    selectGroup(g, true);
                    openPreview();
                  "
                >
                  预览这一组回退
                </button>
              </div>
              <div v-if="groupOpen === g.key" class="hd-session-rows">
                <button v-for="r in g.rows" :key="r.id" @click="locate(r)">
                  <time>{{ clock(r.time) }}</time
                  ><span
                    >{{ r.action
                    }}<BlockLabel :name="r.block" :item="r.item" /></span
                  ><span class="hd-mono">{{ r.x }}, {{ r.y }}</span
                  ><span v-if="r.conflict" class="hd-state-conflict"
                    >有冲突</span
                  >
                </button>
              </div>
            </article>
            <div v-if="!groups.length" class="hd-empty">
              <strong>没有匹配的活动</strong
              ><button @click="reset">重置筛选</button>
            </div>
          </section>
          <div v-if="mode !== 'b'" class="hd-context">
            <DemoMap
              :rows="visible"
              :focus="current"
              :selected="selectedIds"
              :selection="selection"
              @focus="locate"
              @select="selection = $event"
            />
            <div v-if="current" class="hd-detail">
              <div class="hd-panel-title">
                <h2>编辑详情</h2>
                <span class="hd-mono">#{{ current.id }}</span>
              </div>
              <p>
                <strong>{{ current.player }}</strong> {{ current.action }}了
                {{ current.cells }} 格
                <BlockLabel :name="current.block" :item="current.item" />
              </p>
              <div class="hd-change">
                <div>
                  <small>修改前</small><BlockLabel :name="current.before" />
                </div>
                <span>→</span>
                <div>
                  <small>修改后</small><BlockLabel :name="current.after" />
                </div>
              </div>
              <dl>
                <div>
                  <dt>时间</dt>
                  <dd>{{ day(current.time) }} {{ clock(current.time) }}</dd>
                </div>
                <div>
                  <dt>区域</dt>
                  <dd>{{ current.area }}</dd>
                </div>
                <div>
                  <dt>坐标</dt>
                  <dd class="hd-mono">{{ current.x }}, {{ current.y }}</dd>
                </div>
              </dl>
              <div v-if="current.conflict" class="hd-conflict-note">
                <strong>这块位置后来被 {{ current.laterPlayer }} 修改</strong>
                <p>预览中可查看冲突坐标，逐项决定是否强制覆盖。</p>
              </div>
              <details>
                <summary>方块与物品编号</summary>
                <p>方块 ID {{ current.tile }} · 物品 ID {{ current.item }}</p>
                <small>正式版以游戏运行时映射为准</small>
              </details>
            </div>
            <div v-else class="hd-empty">选择一条记录查看详情</div>
          </div>
        </div>
        <div class="hd-selection-bar">
          <div>
            <strong>{{
              picked.length
                ? `已选择 ${targets.length} 条编辑`
                : current
                  ? "当前记录 #" + current.id
                  : "未选择编辑"
            }}</strong
            ><small>{{
              targets.length
                ? `${pickedCells} 格 · ${conflicts.length} 条存在冲突`
                : "可点击记录、勾选多条或在地图上框选"
            }}</small>
          </div>
          <div>
            <button
              v-if="selectedIds.length"
              @click="
                selectedIds = [];
                focus = null;
              "
            >
              取消选择</button
            ><button
              class="hd-primary hd-preview-trigger"
              :disabled="!targets.length"
              @click="openPreview"
            >
              预览回退 <span v-if="targets.length">{{ targets.length }}</span> →
            </button>
          </div>
        </div>
      </main>
    </div>
    <p class="hd-demo-foot">
      演示中的玩家、记录和冲突均为示例；筛选、地图定位、框选及回退预览可交互，任何操作都不会修改游戏世界。
    </p>
    <div v-if="preview" class="hd-modal-backdrop" @click.self="closePreview">
      <section
        ref="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hd-plan-title"
        tabindex="-1"
        class="hd-modal"
        @keydown="trap"
      >
        <header>
          <div>
            <small>先核对影响，再决定回退</small>
            <h2 id="hd-plan-title">回退预览</h2>
          </div>
          <button @click="closePreview" aria-label="关闭回退预览">×</button>
        </header>
        <div class="hd-plan-summary">
          <div>
            <strong>{{ targets.length }}</strong
            ><span>条选中编辑</span>
          </div>
          <div>
            <strong>{{ pickedCells }}</strong
            ><span>格受影响</span>
          </div>
          <div>
            <strong>{{ conflicts.length }}</strong
            ><span>条后续修改</span>
          </div>
        </div>
        <p class="hd-preview-description">
          回退只处理当前选中的记录。冲突默认跳过；勾选后会覆盖该位置后来的修改。
        </p>
        <div class="hd-conflict-list">
          <article v-for="r in conflicts" :key="r.id">
            <div>
              <span class="hd-state-conflict">冲突</span
              ><strong>{{ r.area }} · ({{ r.x }}, {{ r.y }})</strong>
            </div>
            <p>
              {{ r.laterPlayer }} 在这次编辑之后，将此处改为
              <BlockLabel name="石块" />。
            </p>
            <div class="hd-conflict-cells">
              <span
                v-for="i in Math.min(r.cells, 6)"
                :key="i"
                :class="{ conflicting: i === 1 }"
                :title="`${r.x + i - 1}, ${r.y}`"
                role="img"
                :aria-label="`${i === 1 ? '冲突格' : '关联格'} ${r.x + i - 1}, ${r.y}`"
                >{{ i === 1 ? "!" : "" }}</span
              >
              <small>红格：{{ r.x }}, {{ r.y }} · 其余为同组关联方块</small>
            </div>
            <div class="hd-change">
              <div><small>当前状态</small><BlockLabel name="石块" /></div>
              <span>→</span>
              <div><small>回退后</small><BlockLabel :name="r.before" /></div>
            </div>
            <label
              ><input
                type="checkbox"
                :value="r.id"
                v-model="forces"
              />强制覆盖这一处后续修改</label
            >
          </article>
          <p v-if="!conflicts.length" class="hd-clean">
            <i class="hd-dot" />当前选择没有发现后续修改冲突。
          </p>
        </div>
        <footer>
          <span
            >将回退 {{ allowed.length }} 条，跳过
            {{ conflicts.length - forces.length }} 条</span
          >
          <div>
            <button @click="closePreview">返回检查</button
            ><button
              class="hd-danger"
              :disabled="!allowed.length"
              @click="simulate"
            >
              {{ forces.length ? "模拟强制回退" : "模拟回退" }}
            </button>
          </div>
        </footer>
      </section>
    </div>
  </div>
</template>
