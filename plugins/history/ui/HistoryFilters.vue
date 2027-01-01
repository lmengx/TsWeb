<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { timeOptions } from "./investigation.js";
import BlockLabel from "./BlockLabel.vue";
import HistoryIcon from "./HistoryIcon.vue";

const props = defineProps({
  world: Boolean, filters: Object, players: Array, blocks: Array, tags: Array,
  busy: Boolean, ready: Boolean, mapLoading: Boolean, metadataLoading: Boolean,
  running: Boolean, mapTitle: String,
});
const emit = defineEmits(["change", "submit", "reset", "domain", "remove", "map", "catalog"]);
const timeMenu = ref(null), queryPanel = ref(null), refreshMenu = ref(null), search = ref(null);
const facet = ref("blocks");
const modes = { accounts: "accountMode", blocks: "blockMode", actions: "actionMode" };
const chest = computed(() => props.filters.domain === "chest");
const blockName = computed(() => chest.value ? "物品" : "方块与墙");
const actions = computed(() => chest.value
  ? ["打开", "关闭", "存入", "取出", "修改物品", "改名", "扩容/缩容", "放置箱子", "拆除箱子", "锁状态"]
  : ["放置", "拆除", "替换", "涂色", "其他"]);
function close(menu) {
  menu.open = false;
  menu.querySelector("summary")?.focus();
}
function dismiss(event) {
  for (const menu of [queryPanel.value, timeMenu.value, refreshMenu.value]) {
    if (menu?.open && !menu.contains(event.target)) menu.open = false;
  }
}
onMounted(() => {
  document.addEventListener("pointerdown", dismiss);
  document.addEventListener("focusin", dismiss);
});
onUnmounted(() => {
  document.removeEventListener("pointerdown", dismiss);
  document.removeEventListener("focusin", dismiss);
});
function focusSearch() {
  timeMenu.value.open = refreshMenu.value.open = false;
  queryPanel.value.open = true;
  if (facet.value === "actions") facet.value = "blocks";
  nextTick(() => search.value.focus());
}
defineExpose({ focusSearch });
function change(key, value) {
  emit("change", { ...props.filters, [key]: value });
}
function setTime(key) {
  change("time", key);
  if (key !== "custom") close(timeMenu.value);
}
function toggle(key, value) {
  const rows = props.filters[key];
  change(key, rows.includes(value) ? rows.filter(v => v !== value) : [...rows, value]);
}
const activeCount = computed(() => props.tags.length + Number(props.world && !props.filters.ignoreWorld));
const term = computed(() => props.filters.search.trim().toLowerCase());
const playerMatches = computed(() => props.players.filter(p =>
  !term.value || `${p.player} ${p.account}`.toLowerCase().includes(term.value)));
const blockMatches = computed(() => props.blocks.filter(b =>
  !term.value || `${b.name} ${b.english || ""} ${b.aliases || ""} ${b.detail} ${b.item}`.toLowerCase().includes(term.value)));
const blockPage = ref(0), playerPage = ref(0);
watch(() => props.players.length, () => { playerPage.value = 0; });
watch(() => props.blocks.length, () => { blockPage.value = 0; });
watch([term, chest], () => {
  blockPage.value = playerPage.value = 0;
  if (term.value && facet.value !== "actions") {
    if (!blockMatches.value.length && playerMatches.value.length) facet.value = "accounts";
    if (!playerMatches.value.length && blockMatches.value.length) facet.value = "blocks";
  }
});
watch(chest, () => { facet.value = "blocks"; });
const blockRows = computed(() => {
  if (term.value || !props.filters.blocks.length) return blockMatches.value;
  const selected = new Set(props.filters.blocks);
  return [...props.blocks.filter(b => selected.has(b.key)), ...props.blocks.filter(b => !selected.has(b.key))];
});
const matches = computed(() => {
  if (!term.value) return [];
  if (facet.value === "accounts") {
    const exact = playerMatches.value.filter(p => String(p.account) === term.value || p.player?.toLowerCase() === term.value);
    return (exact.length ? exact : playerMatches.value).map(p => p.account);
  }
  const exact = blockMatches.value.filter(b => (b.itemIds || [b.item]).some(id => String(id) === term.value)
    || b.name.toLowerCase() === term.value || b.english?.toLowerCase() === term.value);
  return (exact.length ? exact : blockMatches.value).map(b => b.key);
});
function applyMatches() {
  if (matches.value.length && matches.value.length <= 100) change(facet.value, matches.value);
}
</script>

<template>
  <form class="history-tools" aria-label="全局查询" @submit.prevent="emit('submit')">
    <details class="hd-time" ref="timeMenu" @keydown.esc="close(timeMenu)">
      <summary :aria-label="'查询时间范围，' + timeOptions[filters.time]" :title="filters.time === 'custom' ? filters.from + ' – ' + filters.to : timeOptions[filters.time]">
        <HistoryIcon name="clock" />{{ timeOptions[filters.time] }}<HistoryIcon name="down" />
      </summary>
      <div class="ht-popup ht-times">
        <button type="button" v-for="(label,key) in timeOptions" :key="key" :aria-pressed="filters.time === key"
          :disabled="running" @click="setTime(key)">{{ label }}</button>
        <div class="hd-dates" v-if="filters.time === 'custom'">
          <label>开始<input type="datetime-local" :value="filters.from" @input="change('from', $event.target.value)" required /></label>
          <label>结束（不含）<input type="datetime-local" :value="filters.to" @input="change('to', $event.target.value)" required /></label>
          <button type="button" @click="close(timeMenu)">完成</button>
        </div>
      </div>
    </details>
    <details ref="queryPanel" class="world-query-options" @keydown.esc="close(queryPanel)">
      <summary :class="{ applied: activeCount }"><HistoryIcon name="sliders" />全局筛选<b v-if="activeCount">{{ activeCount }}</b></summary>
      <section class="ht-popup history-query-panel">
        <header>
          <strong>全局筛选</strong><span>应用到所有分页和地图</span>
          <button type="button" aria-label="关闭全局筛选" @click="close(queryPanel)"><HistoryIcon name="close" /></button>
        </header>
        <nav aria-label="筛选类别">
          <button v-for="(label,key) in {blocks:blockName, accounts:'玩家', actions:'操作'}" :key="key" type="button"
            :aria-pressed="facet === key" @click="facet = key">{{ label }}<b v-if="filters[key].length">{{ filters[key].length }}</b></button>
        </nav>
        <div class="ht-search" v-show="facet !== 'actions'">
          <HistoryIcon name="search" />
          <input ref="search" :value="filters.search" @input="change('search', $event.target.value)"
            aria-label="搜索玩家或方块" @keydown.enter.prevent="applyMatches"
            :placeholder="chest ? '搜索玩家、物品或 ID' : '搜索玩家、方块或 ID'" />
          <button v-if="term" type="button" aria-label="清空搜索" @click="change('search','')"><HistoryIcon name="close" /></button>
          <kbd v-else>/</kbd>
        </div>
        <div class="ht-options">
          <select v-for="(key, name) in {玩家:'accountMode', 方块:'blockMode', 操作:'actionMode'}" :key="key"
            v-show="key === modes[facet]"
            :aria-label="name + '筛选方式'" :value="filters[key]" @change="change(key, $event.target.value)">
            <option value="include">只看所选</option>
            <option value="exclude">排除所选</option>
          </select>
          <select v-show="facet === 'blocks'" aria-label="方块匹配状态" :value="filters.match" @change="change('match', $event.target.value)">
            <option value="either">修改前或修改后</option>
            <option value="before">修改前</option>
            <option value="after">修改后</option>
          </select>
          <span v-if="facet !== 'actions'">{{ facet === 'blocks' ? blockMatches.length : playerMatches.length }} 项</span>
        </div>
        <div data-facet="players" v-show="facet === 'accounts'">
          <div class="ht-choices" :key="playerPage + '/' + term">
            <button type="button" :aria-pressed="!filters.accounts.length" @click="change('accounts', [])">全部</button>
            <button v-for="p in playerMatches.slice(playerPage*20, playerPage*20+20)" :key="p.account" type="button"
              :aria-pressed="filters.accounts.includes(p.account)" :class="{ excluded:filters.accountMode === 'exclude' }"
              @click="toggle('accounts',p.account)">{{ p.player }} <small title="累计记录数">{{ p.count }}</small></button>
          </div>
          <p v-if="!playerMatches.length">{{ term ? "没有匹配的玩家" : "暂无玩家记录" }}</p>
          <div class="ht-pages" v-if="playerMatches.length > 20">
            <button type="button" :disabled="!playerPage" @click="playerPage--">上一页玩家</button>
            {{ playerPage+1 }} / {{ Math.ceil(playerMatches.length/20) }}
            <button type="button" :disabled="(playerPage+1)*20 >= playerMatches.length" @click="playerPage++">下一页玩家</button>
          </div>
        </div>
        <div data-facet="blocks" v-show="facet === 'blocks'">
          <div class="ht-choices hc-block-options" :key="blockPage + '/' + term">
            <button type="button" :aria-pressed="!filters.blocks.length" @click="change('blocks', [])">全部</button>
            <button v-for="b in blockRows.slice(blockPage*24, blockPage*24+24)" :key="b.key" type="button"
              :aria-pressed="filters.blocks.includes(b.key)" :disabled="filters.blocks.length >= 100 && !filters.blocks.includes(b.key)"
              :class="{ excluded:filters.blockMode === 'exclude' }" @click="toggle('blocks', b.key)"><BlockLabel :block="b" /></button>
          </div>
          <p v-if="!blockMatches.length">没有匹配的{{ blockName }}</p>
          <div class="ht-pages" v-if="blockRows.length > 24">
            <button type="button" :disabled="!blockPage" @click="blockPage--">上一页物品</button>
            {{ blockPage+1 }} / {{ Math.ceil(blockRows.length/24) }}
            <button type="button" :disabled="(blockPage+1)*24 >= blockRows.length" @click="blockPage++">下一页物品</button>
          </div>
        </div>
        <div data-facet="actions" v-show="facet === 'actions'">
          <div class="ht-choices">
            <button type="button" :aria-pressed="!filters.actions.length" @click="change('actions', [])">全部</button>
            <button v-for="a in actions" :key="a" type="button" :aria-pressed="filters.actions.includes(a)"
              :class="{ excluded:filters.actionMode === 'exclude' }" @click="toggle('actions',a)">{{ a }}</button>
          </div>
        </div>
        <div v-if="term && facet !== 'actions'" class="ht-matches">
          <button v-if="matches.length && matches.length <= 100" type="button" @click="applyMatches">
            {{ facet === 'accounts' ? '应用玩家搜索' : chest ? '应用物品搜索' : '应用方块搜索' }}
          </button>
          <span v-if="matches.length > 100">请缩小搜索范围或逐项选择</span>
          <button v-if="!chest" type="button" :disabled="busy" @click="emit('domain','chest')">切换箱子物品查询</button>
        </div>
        <label v-if="world" v-show="facet === 'actions'" class="ht-check">
          <input type="checkbox" aria-label="忽略世界自身变动" :checked="filters.ignoreWorld" @change="change('ignoreWorld', $event.target.checked)" />忽略世界自身变动
        </label>
        <div v-if="activeCount" class="hd-active-tags">
          <button v-if="world && !filters.ignoreWorld" type="button" @click="change('ignoreWorld', true)">含世界变动 ×</button>
          <button v-for="t in tags" :key="t.key + t.id" type="button" @click="emit('remove',t)">
            {{ t.exclude ? '排除 ' : '' }}{{ t.block?.name || t.name || t.id }} ×
          </button>
          <button class="hd-text-button" type="button" @click="emit('reset')">重置筛选</button>
        </div>
        <footer><span role="status">{{ busy ? "正在查询…" : "选择后自动更新" }}</span>
          <button type="button" @click="close(queryPanel)">完成</button></footer>
      </section>
    </details>
    <div class="ht-refresh">
      <button type="submit" :disabled="!ready || busy" aria-label="刷新记录" title="刷新记录">
        <HistoryIcon name="refresh" /><span>刷新记录</span>
      </button>
      <details ref="refreshMenu" @keydown.esc="close(refreshMenu)">
        <summary aria-label="更多刷新选项" title="更多刷新选项"><HistoryIcon name="down" /></summary>
        <div class="ht-popup" @click="close(refreshMenu)">
          <button type="button" :title="mapTitle" :disabled="mapLoading || running" @click="emit('map')">{{ mapLoading ? "地图加载中…" : "刷新地图" }}</button>
          <button type="button" :disabled="busy || metadataLoading" @click="emit('catalog')">刷新玩家与方块目录</button>
        </div>
      </details>
    </div>
  </form>
</template>
<style src="./history-tools.css"></style>
