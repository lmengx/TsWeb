<script setup>
import { computed, nextTick, ref, watch, onMounted, onUnmounted } from "vue";
import ChestDemoBoard from "./ChestDemoBoard.vue";
import ChestDemoGroups from "./ChestDemoGroups.vue";
import ChestDemoTimeline from "./ChestDemoTimeline.vue";
import ChestDemoItem from "./ChestDemoItem.vue";
import { groups, modes, items } from "./chest-data.js";
import "./chest-demos.css";
const mode = ref("a"),
  player = ref(""),
  day = ref("today"),
  search = ref(""),
  item = ref(""),
  conflictsOnly = ref(false);
const focused = ref(groups[0].id),
  selected = ref([]),
  slot = ref(0),
  page = ref(0),
  showMap = ref(false),
  notice = ref("");
const workspace = ref(null),
  workspaceHeight = ref("650px");
async function fitWorkspace() {
  await nextTick();
  if (!workspace.value) return;
  let top = workspace.value.getBoundingClientRect().top + window.scrollY;
  for (
    let parent = workspace.value.parentElement;
    parent && parent !== document.body;
    parent = parent.parentElement
  )
    top += parent.scrollTop;
  workspaceHeight.value = `${Math.max(510, window.innerHeight - top - 20)}px`;
}
onMounted(() => {
  window.addEventListener("resize", fitWorkspace);
  fitWorkspace();
});
onUnmounted(() => window.removeEventListener("resize", fitWorkspace));
watch([mode, notice], fitWorkspace);
const dialog = ref(null),
  previewRows = ref([]),
  force = ref(false),
  confirm = ref(false);
function syncMode() {
  const value = new URLSearchParams(location.hash.split("?")[1]).get("demo");
  mode.value = modes.some((m) => m.id === value) ? value : "a";
}
syncMode();
onMounted(() => window.addEventListener("hashchange", syncMode));
onUnmounted(() => window.removeEventListener("hashchange", syncMode));
const definition = computed(() => modes.find((m) => m.id === mode.value));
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
const currentSlot = computed(
  () =>
    current.value?.slots.find((s) => s.slot === slot.value) ||
    current.value?.slots[0],
);
const selectedGroups = computed(() =>
  filtered.value.filter((g) => selected.value.includes(g.id)),
);
const previewConflicts = computed(() =>
  previewRows.value.flatMap((g) =>
    g.slots.filter((s) => s.conflict).map((s) => ({ group: g, slot: s })),
  ),
);
watch(
  () => current.value?.id,
  () => {
    slot.value = current.value?.slots[0]?.slot || 0;
    page.value = 0;
  },
);
watch([player, day, search, item, conflictsOnly], () => {
  selected.value = [];
  notice.value = "";
});
function choose(id) {
  mode.value = id;
  location.hash = '/s/history/demos?view=chest&demo=' + id;
}
function focus(g) {
  focused.value = g.id;
}
function selectSlot(n) {
  slot.value = n;
}
function selectPage(n) {
  page.value = n;
  slot.value =
    current.value.slots.find((s) => s.slot >= n * 40 && s.slot < (n + 1) * 40)
      ?.slot ?? n * 40;
}
function check(g) {
  selected.value = selected.value.includes(g.id)
    ? selected.value.filter((id) => id !== g.id)
    : [...selected.value, g.id];
}
function reset() {
  player.value = "";
  day.value = "today";
  search.value = "";
  item.value = "";
  conflictsOnly.value = false;
}
async function preview() {
  previewRows.value = selectedGroups.value.length
    ? [...selectedGroups.value]
    : current.value
      ? [current.value]
      : [];
  if (!previewRows.value.length) return;
  force.value = false;
  confirm.value = false;
  await nextTick();
  dialog.value.showModal();
}
function simulate() {
  notice.value = `已模拟回退 ${previewRows.value.length} 组；${previewConflicts.value.length} 格冲突${force.value ? "已选择强制覆盖" : "将跳过"}。此演示不会修改真实服务器。`;
  dialog.value.close();
}
</script>
<template>
  <div class="cd-demo" :class="`cd-mode-${mode}`">
    <header class="cd-page-head">
      <div>
        <a href="#/s/history" class="cd-back">← 返回历史记录</a>
        <h1>箱子日志 · 前后对照演示</h1>
        <p>点击 A / B / C 对比布局，格子、筛选和回退预览均可交互。</p>
      </div>
      <span class="cd-demo-badge"><i />演示数据 · 不写入服务器</span>
    </header>
    <nav class="cd-mode-nav" aria-label="箱子布局方案">
      <button
        v-for="m in modes"
        :key="m.id"
        :aria-pressed="mode === m.id"
        @click="choose(m.id)"
      >
        <span class="cd-mode-letter">{{ m.id.toUpperCase() }}</span
        ><span
          ><strong>{{ m.name }}</strong
          ><small>{{ m.hint }}</small></span
        ><span class="cd-mode-tick">{{ mode === m.id ? "✓" : "↗" }}</span>
      </button>
    </nav>
    <div class="cd-introduction">
      <span>{{ definition.fit }}</span>
      <p>{{ definition.description }}</p>
    </div>
    <section class="cd-filters" aria-label="箱子日志筛选">
      <div class="cd-filter-toolbar">
        <label class="cd-search"
          ><span>⌕</span
          ><input
            v-model="search"
            placeholder="搜索箱子、玩家或坐标…"
            aria-label="搜索箱子记录"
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
        ><button class="cd-reset" @click="reset">清空条件</button>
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
          v-for="key in ['dirt', 'iron', 'potion']"
          :key="key"
          :aria-pressed="item === key"
          @click="item = item === key ? '' : key"
        >
          <ChestDemoItem :item="{ ...items[key], count: 1 }" />
        </button>
      </div>
    </section>
    <div class="cd-result-bar">
      <span
        ><b>{{ filtered.length }}</b> 组日记录 <i>·</i>
        {{ filtered.reduce((n, g) => n + g.edits, 0) }} 次操作
        <i>·</i> 按玩家＋箱子＋自然日</span
      >
      <div>
        <span>{{
          selected.length
            ? `已勾选 ${selected.length} 组`
            : "未勾选时预览当前组"
        }}</span
        ><button class="cd-primary" :disabled="!current" @click="preview">
          预览回退{{ selected.length ? " · " + selected.length + " 组" : "" }}
        </button>
      </div>
    </div>
    <p v-if="notice" class="cd-notice" role="status">{{ notice }}</p>
    <main
      ref="workspace"
      class="cd-workspace"
      :class="`layout-${mode}`"
      :style="{ '--cd-workspace-height': workspaceHeight }"
    >
      <ChestDemoGroups
        :rows="filtered"
        :current="current"
        :selected="selected"
        :variant="mode === 'a' ? 'list' : mode === 'b' ? 'table' : 'rail'"
        @focus="focus"
        @check="check"
      />
      <section v-if="current" class="cd-workbench" aria-label="当前箱子审阅区">
        <header class="cd-current">
          <div>
            <div class="cd-current-crumb">
              <span class="cd-avatar">{{ current.player.slice(0, 1) }}</span
              ><strong>{{ current.player }}</strong
              ><span>/</span><span>{{ current.day }}</span>
            </div>
            <h2>{{ current.name }}</h2>
            <p>
              {{ current.start }}–{{ current.end }} · {{ current.edits }} 次操作
              · {{ current.slots.length }} 个修改槽位
            </p>
          </div>
          <button class="cd-position-button" @click="showMap = !showMap">
            ⌖ {{ current.x }}, {{ current.y }} <span>查看位置</span>
          </button>
        </header>
        <div class="cd-comparison-scroll">
          <div class="cd-boards paired cd-simple-pair">
            <ChestDemoBoard
              v-for="side in ['before', 'after']"
              :key="side"
              :group="current"
              :selected="currentSlot?.slot"
              :page="page"
              :side="side"
              @select="selectSlot"
            />
          </div>
        </div>
        <div class="cd-comparison-tools">
          <div class="cd-legend">
            <span><i class="changed" />有修改</span>
            <span><i class="conflict" />后续冲突</span>
            <span><i class="chosen" />当前格子</span>
          </div>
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
        <p class="cd-record-note">
          左：该玩家首次修改前；右：最后修改后。灰格无修改记录，不代表空槽；点击有修改的格子查看明细。
        </p>
        <ChestDemoTimeline
          v-if="mode !== 'c'"
          :group="current"
          :change="currentSlot"
        />
      </section>
      <ChestDemoTimeline
        v-if="mode === 'c' && current"
        class="cd-side-timeline"
        :group="current"
        :change="currentSlot"
        vertical
      />
      <div v-if="!current" class="cd-empty cd-no-current">
        <h2>没有匹配的箱子记录</h2>
        <button @click="reset">重置筛选</button>
      </div>
    </main>
    <section
      v-if="showMap && current"
      class="cd-location-popover"
      aria-label="箱子位置示意"
    >
      <header>
        <div>
          <span class="cd-eyebrow">LOCATION · 辅助定位</span
          ><strong
            >{{ current.name }} · {{ current.x }}, {{ current.y }}</strong
          >
        </div>
        <button aria-label="关闭位置示意" @click="showMap = false">×</button>
      </header>
      <svg viewBox="0 0 480 190" role="img" aria-label="出生点及箱子位置示意图">
        <rect width="480" height="190" fill="#102b42" />
        <path
          d="M0 80L50 64 100 85 150 73 200 90 260 70 310 89 380 58 430 74 480 66V190H0Z"
          fill="#355938"
        />
        <path
          d="M0 108L70 95 140 122 210 112 290 130 370 100 480 126V190H0Z"
          fill="#494031"
        />
        <path
          d="M0 152L75 139 145 155 240 144 330 162 420 143 480 157V190H0Z"
          fill="#35333d"
        />
        <path
          d="M35 128H180V93H300V142H445"
          fill="none"
          stroke="#c4cfe5"
          stroke-dasharray="5 5"
          opacity=".4"
        />
        <g
          v-for="(p, i) in [
            { x: 110, y: 105, n: '出生点' },
            { x: 240, y: 150, n: '矿场' },
            { x: 385, y: 98, n: '基地' },
          ]"
          :key="i"
        >
          <circle
            :cx="p.x"
            :cy="p.y"
            r="9"
            :fill="current.x === [4180, 2370, 6430][i] ? '#fbbf24' : '#8595b0'"
          />
          <text
            :x="p.x"
            :y="p.y - 17"
            fill="white"
            text-anchor="middle"
            font-size="12"
          >
            {{ p.n }}
          </text>
        </g></svg
      ><small>演示用位置示意；正式版沿用进入页面时获取的地图。</small>
    </section>
    <dialog ref="dialog" class="cd-preview-dialog" aria-label="模拟回退预览">
      <header>
        <div>
          <span class="cd-eyebrow">ROLLBACK PREVIEW · 模拟预览</span>
          <h2>回退 {{ previewRows.length }} 组箱子操作</h2>
        </div>
        <button @click="dialog.close()" aria-label="关闭模拟预览">×</button>
      </header>
      <p>按所选玩家、箱子和日期恢复修改过的槽位；此处只演示交互。</p>
      <article v-for="g in previewRows" :key="g.id">
        <strong>{{ g.player }} · {{ g.name }}</strong
        ><span>{{ g.day }} · {{ g.slots.length }} 格</span>
      </article>
      <div v-if="previewConflicts.length" class="cd-preview-conflict">
        <b>{{ previewConflicts.length }} 格存在后续他人修改</b>
        <p v-for="c in previewConflicts" :key="c.group.id + '-' + c.slot.slot">
          {{ c.group.name }} · 第 {{ c.slot.slot + 1 }} 格 ·
          {{ c.slot.history.find((r) => r.other)?.other }}后来修改过
        </p>
        <label class="cd-check"
          ><input
            v-model="force"
            type="checkbox"
          />模拟强制覆盖这些冲突格子</label
        >
      </div>
      <label class="cd-check cd-confirm-items"
        ><input
          v-model="confirm"
          type="checkbox"
        />我已查看物品增删影响；箱子回退不追改玩家背包</label
      >
      <footer>
        <small>演示不会向游戏服发送写入请求</small
        ><button class="cd-primary" :disabled="!confirm" @click="simulate">
          确认模拟回退
        </button>
      </footer>
    </dialog>
  </div>
</template>
