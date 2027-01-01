<script setup>
import { computed, nextTick, ref, watch, onUnmounted } from "vue";
import HistoryIcon from "./HistoryIcon.vue";
import ChestMap from "./ChestMap.vue";
import ChestLookup from "./ChestLookup.vue";
import ChestOverview from "./ChestOverview.vue";
import ChestDemoBoard from "./demos/ChestDemoBoard.vue";
import ChestDemoItem from "./demos/ChestDemoItem.vue";
import { chestClues, investigateChest, pickKey, reviewGroups } from "./chest-review.js";
import { chestsInBounds } from "./terrain-review.js";
import "./demos/chest-demos.css";
import "./demos/chest-review.css";
import "./chest-review-live.css";
const props = defineProps({
  rows: Array,
  mapFirst: Boolean,
  spawn: Object,
  actors: Array,
  items: Array,
  scope: Object,
  sites: Array,
  place: Object,
  mapMismatch: Boolean,
  demoState: Object,
  canQueryItem: Boolean,
  widerRange: String,
  current: Object,
  mapData: Object,
  selected: Array,
  dictionary: Object,
  catalog: Array,
  disabled: Boolean,
  canRollback: Boolean,
  loadingMore: Boolean,
  next: Number,
  total: Number,
  editTotal: Number,
  mapLoading: Boolean,
  mapError: String,
  conflicts: Array,
});
const emit = defineEmits([
  "reset-demo",
  "browse-location",
  "search-world",
  "query-item",
  "widen",
  "focus",
  "selection",
  "preview",
  "more",
  "retry-map",
]);
const chestMap = ref(null);
const page = ref(0),
  activeSlot = ref(null),
  search = ref("");
const groups = computed(() =>
  reviewGroups(
    props.rows || [],
    props.dictionary,
    props.catalog,
    props.conflicts,
  ),
);
const mapBounds = ref(null), finding = ref(props.mapFirst), selectedOnly = ref(false);
const placeSearch = ref(""), activeOnly = ref(false), pointed = ref(null);
const mapSites = computed(() => {
  const sites = new Map();
  for (const s of props.sites || []) sites.set(s.x+","+s.y, {...s, id:s.x+","+s.y});
  for (const g of groups.value) {
    const id = g.x+","+g.y;
    if (!sites.has(id)) sites.set(id, {id, x:g.x, y:g.y, name:g.name, count:0});
    const site = sites.get(id);
    if (!site.name) site.name = g.name;
    if (!props.sites) site.count += g.edits;
  }
  return [...sites.values()].map(s => ({...s, name:s.name || (s.present === false ? "历史箱子" : "未命名箱子")}))
    .sort((a,b) => b.count-a.count || a.x-b.x || a.y-b.y);
});
const logged = computed(() => mapSites.value.filter(s => s.count > 0));
const visibleSites = computed(() => {
  const term = placeSearch.value.trim().toLowerCase();
  const loc = chestClues(term).position;
  return (activeOnly.value ? logged.value : mapSites.value).filter(s => loc
    ? s.x===loc.x && s.y===loc.y
    : !term || s.name.toLowerCase().includes(term) || s.id.includes(term.replace(/，/g, ",")));
});
const siteLimit = ref(50);
const camera = ref(null);
const inView = computed(() => {
  const v = camera.value;
  if (!v || placeSearch.value) return visibleSites.value;
  return visibleSites.value.filter(s => s.x+2>v.x && s.x<v.x+v.width && s.y+2>v.y && s.y<v.y+v.height);
});
watch([activeOnly,placeSearch], () => { siteLimit.value = 50; });
function showSite(site) {
  pointed.value = site;
  chestMap.value?.focus(site);
}
function openLogs(place) {
  resetLocal();
  if (!place) pointed.value = null;
  if (!props.sites && place) mapBounds.value = place;
  finding.value = false;
  nextTick(() => { detail.value?.scrollTo?.(0, 0); revealGroup(); });
}
defineExpose({openLogs,returnToMap});
function worldTab() {
  placeSearch.value = "";
  activeOnly.value = false;
  pointed.value = null;
  if (props.scope) emit("search-world",null);
  returnToMap();
}
function searchWorld(target) {
  placeSearch.value = "";
  activeOnly.value = false;
  emit("search-world",target);
}
function findBoxes(term) {
  placeSearch.value = term;
  if (!finding.value) returnToMap();
}
function locateBoxes() {
  if (!finding.value) {
    returnToMap();
    nextTick(locateBoxes);
    return;
  }
  if (!placeSearch.value.trim()) return chestMap.value?.fit();
  if (visibleSites.value.length === 1) showSite(visibleSites.value[0]);
  else chestMap.value?.fitSites();
}
function locateGroup(g) {
  if (!props.mapFirst) return searchLocation(g);
  const site = mapSites.value.find(s => s.x===g.x && s.y===g.y);
  if (!site) return;
  placeSearch.value = "";
  activeOnly.value = !!props.scope;
  returnToMap();
  nextTick(()=>showSite(site));
}
function showDistribution() {
  placeSearch.value = "";
  activeOnly.value = true;
  returnToMap();
  nextTick(()=>chestMap.value?.fitSites());
}
function chooseSite(site) {
  if (props.disabled || props.mapMismatch || props.loadingMore) return;
  pointed.value = site;
  const place = site && {x:site.x, y:site.y, width:1, height:1, name:site.name};
  if (props.mapFirst) emit("browse-location", place);
  else openLogs(place);
}
function chooseArea(area) {
  if (!finding.value || !props.mapFirst) { mapBounds.value = area; return; }
  if (props.disabled || props.mapMismatch || props.loadingMore) return;
  pointed.value = null;
  emit("browse-location", area);
}
function returnToMap() {
  finding.value = true;
  nextTick(() => detail.value?.scrollTo?.(0,0));
}
const hoverSlot = ref(null), list = ref(null), log = ref(null), detail = ref(null);
const allDetails = ref(false);
const direction = ref(0);
// A known item name must not match a longer item name or a chest with the same label.
const itemAliases = computed(() => {
  const aliases = new Map();
  for (const row of props.catalog || []) {
    const item = props.dictionary?.[row.item];
    for (const name of [String(row.item), row.name, item?.chinese, item?.english, item?.internal]) {
      if (!name) continue;
      const key = name.toLowerCase();
      aliases.set(key, aliases.has(key) && aliases.get(key)?.item !== row.item ? null : row);
    }
  }
  return aliases;
});
const clues = computed(() => {
  const query = chestClues(search.value);
  if (!query.terms.length) return query;
  const exact = itemAliases.value.get(query.terms.join(" "));
  query.terms = exact ? [String(exact.item)] : query.terms.map(t => String(itemAliases.value.get(t)?.item ?? t));
  return query;
});
const exactItem = computed(() => {
  if (!props.canQueryItem || props.next == null || props.selected.length || clues.value.terms.length !== 1) return null;
  return itemAliases.value.get(clues.value.terms[0]);
});
const searching = computed(() => !!(search.value.trim() || direction.value || mapBounds.value || props.scope?.kind==="item"));
const selectedSet = computed(() => new Set((props.selected || []).map(pickKey)));
const matches = computed(() => {
  const only = selectedOnly.value;
  let query = only ? {terms:[]} : clues.value;
  // A single event may have changed several slots. Only offer rollback
  // of the slots involving the requested item, even on later pages.
  if (!only && props.scope?.kind === "item")
    query = {...query, terms:[...query.terms,String(props.scope.id)]};
  const selected = only ? selectedSet.value : null;
  return groups.value.map(g => investigateChest(g, query, only ? 0 : direction.value, selected)).filter(Boolean);
});
const filtered = computed(() => mapBounds.value && !selectedOnly.value
  ? chestsInBounds(matches.value, mapBounds.value) : matches.value);
const current = computed(
  () =>
    filtered.value.find(
      (g) =>
        String(g.id) === String(props.current?.groupId ?? props.current?.id),
    ) || filtered.value[0],
);
const selectable = g => g.hits.filter(r => r.canSelect);
const countFor = (g) =>
  new Set(
    g.operations
      .filter((r) => selectedSet.value.has(r.key))
      .map((r) => r.eventId),
  ).size;
const selectedGroups = computed(() => groups.value.filter((g) => countFor(g)));
const chestCount = computed(
  () => new Set(selectedGroups.value.map((g) => `${g.x},${g.y}`)).size,
);
const eventCount = computed(
  () =>
    new Set((props.selected || []).map((r) => `${r.groupId}:${r.eventId}`))
      .size,
);
const groupFull = (g) =>
  selectable(g).length > 0 &&
  selectable(g).every((r) => selectedSet.value.has(r.key));
const currentIndex = computed(() => filtered.value.indexOf(current.value));
const hiddenCount = computed(() => {
  const visible = new Map(filtered.value.map(g => [g.id, new Set(g.hits.map(r => r.key))]));
  return selectedGroups.value.filter(g => g.operations.some(r =>
    selectedSet.value.has(r.key) && !visible.get(g.id)?.has(r.key)
  )).length;
});
const matchingSlots = computed(() => current.value?.narrowed
  ? [...new Set(current.value.hits.flatMap(r => r.slots))] : []);
const matchingOnly = computed(() => current.value?.narrowed && !allDetails.value);
const hitKeys = computed(() => new Set(current.value?.hits.map(r => r.key)));
const hitCount = g => new Set(g.hits.map(r => r.eventId)).size;
const timeRange = g => [...new Set(g.narrowed
  ? [g.hits[0]?.time, g.hits.at(-1)?.time] : [g.start,g.end])].filter(Boolean).join("–");
const deltaText = i => (i.delta > 0 ? "+" : "−") + Math.abs(i.delta).toLocaleString();
function selectResults() {
  apply(filtered.value.flatMap(selectable));
}
function searchLocation(g) {
  resetLocal();
  search.value = g.x + "," + g.y;
  focus(g);
}
function searchItem(item) {
  const g = current.value;
  selectedOnly.value = false;
  search.value = `${g.x},${g.y} ${itemAliases.value.get(item.name.toLowerCase())?.item === item.id ? item.name : item.id}`;
  direction.value = Math.sign(item.delta);
  focus(g);
}
const highlighted = computed(() => hoverSlot.value ?? activeSlot.value);
const inspected = computed(() => current.value?.slots.find(s => s.slot === highlighted.value));
function describe(item) {
  return item?.id ? `${item.name} × ${item.count.toLocaleString()}${item.prefix ? " · 前缀 " + item.prefix : ""}` : "空槽";
}
function difference(row) {
  const a = row.before, b = row.after;
  if (!a || !b) return "";
  if (a.id && b.id && (a.id !== b.id || a.prefix !== b.prefix)) return "替换";
  const n = b.count - a.count;
  return n ? (n > 0 ? "+" : "−") + Math.abs(n).toLocaleString() : "无净变化";
}
function inspectSlot(slot) {
  activeSlot.value = slot;
  if (slot != null) page.value = Math.floor(slot / 40);
}
function resetLocal() {
  search.value = "";
  direction.value = 0;
  mapBounds.value = null;
  selectedOnly.value = false;
}
// The list runs horizontally on small screens. Scroll only the list, never the page.
function revealGroup() {
  const pane = list.value;
  const active = pane?.querySelector(".active");
  if (!active) return;
  const box = pane.getBoundingClientRect(), row = active.getBoundingClientRect();
  pane.scrollBy?.({
    left: Math.min(0, row.left - box.left - 5) + Math.max(0, row.right - box.right + 5),
    top: Math.min(0, row.top - box.top - 5) + Math.max(0, row.bottom - box.bottom + 5),
  });
}
watch(list, (pane, _, onCleanup) => {
  if (!pane || typeof ResizeObserver === "undefined") return;
  const resize = new ResizeObserver(revealGroup);
  resize.observe(pane);
  onCleanup(() => resize.disconnect());
});
function step(delta) {
  const g = filtered.value[currentIndex.value + delta];
  if (!g || props.disabled) return;
  const moveFocus = list.value?.contains(document.activeElement);
  focus(g);
  if (moveFocus) nextTick(() => list.value?.querySelector(".active button")?.focus({preventScroll:true}));
}
const entries = computed(() => {
  const g = current.value;
  if (!g) return [];
  const rows = matchingOnly.value ? g.hits : g.operations;
  return activeSlot.value == null ? rows : rows.filter(r => r.slots.includes(activeSlot.value));
});
const eligible = computed(() => entries.value.filter(r => r.canSelect && hitKeys.value.has(r.key)));
const slotRows = slot => current.value?.slots.find(s => s.slot === slot)
  ?.history.filter(r => r.canSelect && hitKeys.value.has(r.key)) || [];
function previewMatches() {
  if (props.disabled || !props.canRollback || props.selected.length || !eligible.value.length) return;
  apply(eligible.value);
  emit("preview");
}
const picked = computed(
  () =>
    current.value?.slots
      .filter((s) => {
        const rows = slotRows(s.slot);
        return rows.length && rows.every((r) => selectedSet.value.has(r.key));
      })
      .map((s) => s.slot) || [],
);
const partial = computed(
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
let brush;
function apply(rows, remove = false) {
  if (!props.canRollback || props.disabled) return;
  const set = new Map((props.selected || []).map((p) => [pickKey(p), p]));
  for (const r of rows.filter((r) => r.canSelect)) {
    if (remove) set.delete(r.key);
    else
      set.set(r.key, { groupId: r.groupId, eventId: r.eventId, slot: r.slot });
  }
  emit("selection", [...set.values()]);
}
function toggle(row) {
  apply([row], selectedSet.value.has(row.key));
}
function toggleSlot(slot) {
  if (current.value.narrowed && !matchingSlots.value.includes(slot)) return;
  inspectSlot(activeSlot.value === slot ? null : slot);
  const rows = slotRows(slot);
  apply(
    rows,
    rows.every((r) => selectedSet.value.has(r.key)),
  );
}
function checkGroup(g) {
  apply(selectable(g), groupFull(g));
}
function focus(g) {
  if (mapBounds.value && !chestsInBounds([g], mapBounds.value).length)
    mapBounds.value = null;
  if (!props.disabled) emit("focus", g.raw);
  if (!props.disabled && !props.mapFirst) chestMap.value?.focus(g);
}
function paintStart({ slot, remove }) {
  if (!props.canRollback || props.disabled || !slotRows(slot).length) return;
  brush = {
    original: [...props.selected],
    seen: new Set(),
    remove,
    group: current.value.id,
  };
  activeSlot.value = slot;
  paintSlots([slot]);
}
function paintSlots(slots) {
  if (!brush || props.disabled || current.value?.id !== brush.group) return;
  const rows = [];
  for (const slot of slots)
    if (!brush.seen.has(slot)) {
      brush.seen.add(slot);
      rows.push(...slotRows(slot));
    }
  apply(rows, brush.remove);
}
function stopPaint(cancel = false) {
  if (cancel && brush && !props.disabled && props.canRollback)
    emit("selection", brush.original);
  brush = null;
}
watch(
  () => current.value?.id,
  () => {
    stopPaint();
    page.value = 0;
    activeSlot.value = null;
    hoverSlot.value = null;
    detail.value?.scrollTo?.(0, 0);
  },
);
watch([() => current.value?.id, search, direction, selectedOnly, mapBounds], revealGroup, {flush:"post"});
watch([page, search], () => { hoverSlot.value = null; });
watch(() => props.demoState?.restored, () => { resetLocal(); finding.value = false; });
watch([search, direction], () => { selectedOnly.value = false; });
watch([search, direction, selectedOnly, () => current.value?.id], () => {
  allDetails.value = false;
  activeSlot.value = null;
  hoverSlot.value = null;
});
watch([() => current.value?.id, activeSlot, search, direction, selectedOnly, allDetails], () => log.value?.scrollTo?.(0, 0));
watch(matchingSlots, slots => {
  if (slots.length && !slots.some(slot => Math.floor(slot / 40) === page.value)) {
    page.value = Math.floor(slots[0] / 40);
    activeSlot.value = null;
  }
});
watch(() => props.selected.length, n => { if (!n) selectedOnly.value = false; });
watch(
  () => props.disabled,
  () => stopPaint(),
);
onUnmounted(() => {
  brush = null;
});
watch(
  () => props.mapData?.world,
  () => {
    mapBounds.value = null;
  },
);
</script>
<template>
  <div class="cd-demo cr-demo cr-live">
    <ChestLookup v-if="mapFirst" :actors="actors" :items="items" :rows="rows" :scope="scope"
      :disabled="disabled || loadingMore" :box-search="placeSearch" :matches="visibleSites.length"
      @world="worldTab" @query="searchWorld" @find="findBoxes" @locate="locateBoxes" />
    <main class="cr-workspace" :class="{ finding, 'cr-no-groups': !finding && !groups.length && next == null }">
      <section v-if="finding" class="journal-list finder-list" aria-label="地图上的箱子">
        <ChestOverview v-if="mapData && !mapMismatch" :map-data="mapData" :sites="visibleSites" :camera="camera"
          :spawn="spawn" @jump="chestMap?.jump($event)" />
        <div class="journal-heading">
          <strong><HistoryIcon name="chest" />{{ scope ? scope.name + " · 箱子" : "箱子位置" }}</strong>
          <small>{{ placeSearch ? "匹配" : "视野内" }} {{ inView.length }} 处</small>
        </div>
        <div class="journal-search">
          <div class="journal-flow">
            <button :aria-pressed="!activeOnly" @click="activeOnly = false">全部 {{ mapSites.length }}</button>
            <button :aria-pressed="activeOnly" @click="showDistribution">有记录 {{ logged.length }}</button>
          </div>
        </div>
        <div class="journal-rows">
          <article v-for="s in inView.slice(0,siteLimit)" :key="s.id" class="site-entry"
            :class="{pointed:pointed?.id === s.id,quiet:!s.count}">
            <button class="site-center" :aria-label="'在地图上定位' + s.name + ' ' + s.id" title="放大到此箱子" @click="showSite(s)">
              <HistoryIcon name="locate"/>
            </button>
            <button class="site-log" :disabled="disabled || loadingMore || mapMismatch" @click="chooseSite(s)">
              <b>{{ s.name }}</b>
              <span>X {{ s.x }}　Y {{ s.y }} <em>{{ s.count ? s.count + " 次操作" : "时段内无记录" }}</em></span>
              <HistoryIcon name="next"/>
            </button>
          </article>
          <button v-if="inView.length > siteLimit" class="hc-load-more" @click="siteLimit += 50">显示更多位置</button>
          <div v-if="!inView.length" class="journal-nothing">
            {{ disabled ? "正在读取箱子位置…" : visibleSites.length ? "当前视野内没有箱子" : "没有符合条件的箱子" }}
            <button v-if="visibleSites.length" @click="chestMap?.fitSites()">定位箱子区域</button>
          </div>
        </div>
        <div class="finder-foot">
          <small v-if="selected.length">切换位置将清空已选回退记录</small>
          <button :disabled="disabled || loadingMore" @click="chooseSite(null)">{{ scope ? "查看匹配日志" : "查看全部日志" }} <HistoryIcon name="arrow" /></button>
        </div>
      </section>
      <section v-if="!finding && (groups.length || next != null)" class="journal-list" aria-label="玩家箱子每日记录">
        <div class="journal-heading">
          <strong><HistoryIcon name="history" />{{ scope ? scope.name : "查找记录" }}</strong>
          <small :title="'按玩家、箱子和日期分组，每 200 次操作分段'">
            {{ groups.length === total ? total : groups.length + " / " + total }} 组
            <template v-if="editTotal != null"> · {{ editTotal.toLocaleString() }} 次操作</template>
          </small>
        </div>
        <div class="journal-search">
          <div v-if="demoState?.restored" class="journal-report" role="status">
            <div><b>模拟回退完成</b><button @click="emit('reset-demo')">重置演示 <HistoryIcon name="refresh" /></button></div>
            <p>已更新 {{ demoState.restored }} 个槽位，可在「模拟回退」记录中核对物品变化。</p>
          </div>
          <label class="cr-record-search">
            <HistoryIcon name="search" />
            <input v-model="search" aria-label="搜索箱子记录" :placeholder="scope?.kind==='item' ? '按玩家或箱名筛选当前结果' : '按物品、箱名或玩家筛选当前结果'" @keydown.esc="resetLocal" @input="selectedOnly = false" />
            <button v-if="search" aria-label="清空搜索" @click.prevent="search = ''"><HistoryIcon name="close" /></button>
          </label>
          <div v-if="scope && !place" class="journal-range">
            <span>全世界 · {{ logged.length }} 处箱子</span>
            <button v-if="logged.length" @click="showDistribution">查看分布</button>
          </div>
          <p v-else-if="!search && !place" class="journal-tip">可组合搜索箱名、物品或操作人</p>
          <div v-if="place" class="journal-range">
            <span>{{ place.name || "框选 " + place.width + " × " + place.height + " 格" }}</span>
            <button :disabled="disabled || loadingMore" @click="chooseSite(null)">全部位置</button>
          </div>
          <div class="journal-flow" role="group" aria-label="物品变化方向">
            <button v-for="item in [{id:0,text:'全部'},{id:-1,text:'物品减少'},{id:1,text:'物品增加'}]" :key="item.id"
              :aria-pressed="!selectedOnly && direction === item.id" @click="direction = item.id; selectedOnly = false">{{ item.text }}</button>
          </div>
          <div class="journal-actions">
            <span>{{ selectedOnly ? '已选 ' + filtered.length + ' 组' : searching ? '匹配 ' + filtered.length + ' 组' : '已加载 ' + groups.length + ' 组' }}</span>
            <button v-if="canRollback && selected.length" :aria-pressed="selectedOnly" @click="selectedOnly = !selectedOnly">只看已选</button>
            <button v-if="canRollback && !selectedOnly" :disabled="disabled || !filtered.some(g => selectable(g).length)"
              @click="selectResults">{{ searching ? '全选匹配记录' : '全选已加载记录' }}</button>
          </div>
          <div v-if="next != null && searching && !selectedOnly" class="journal-more">
            已查 {{ groups.length }} / {{ total }} 组<button :disabled="loadingMore || disabled" @click="emit('more')">{{ loadingMore ? "查找中…" : "继续查找" }}</button>
          </div>
          <div v-if="exactItem" class="journal-more">
            <button :disabled="disabled || loadingMore" @click="emit('query-item',exactItem.item)">在整个时段查「{{ dictionary?.[exactItem.item]?.chinese || exactItem.name }}」 <HistoryIcon name="arrow" /></button>
          </div>
          <div v-if="mapBounds && !selectedOnly" class="journal-range" role="status">
            框选 {{ mapBounds.width }} × {{ mapBounds.height }} 格
            <span>已加载 {{ filtered.length }} 组{{ next != null ? '，还有更多记录' : '' }}</span>
            <button @click="mapBounds = null">清除框选</button>
          </div>
        </div>
        <div class="journal-rows" ref="list">
          <article v-for="g in filtered" :key="g.id" class="cd-group-card"
            :class="{ active: current?.id === g.id }" @click="focus(g)">
            <input v-if="canRollback" type="checkbox" :aria-label="`选择分组 ${g.id}`"
              :disabled="disabled || !selectable(g).length" :checked="groupFull(g)"
              :indeterminate="countFor(g) > 0 && !groupFull(g)" @click.stop @change="checkGroup(g)" />
            <button :aria-label="`查看${g.player}的${g.name} ${g.day}`"
              :aria-current="current?.id === g.id ? 'true' : undefined"
              :disabled="disabled" @click.stop="focus(g)" @keydown.up.prevent="step(-1)" @keydown.down.prevent="step(1)">
              <span class="journal-title"><b>{{ g.player || "未知来源" }}</b>
                <span v-if="g.narrowed && g.deltas.length" class="journal-net" :class="{loss:g.deltas[0].delta < 0}">
                  {{ g.deltas[0].name }} {{ deltaText(g.deltas[0]) }}{{ g.deltas.length > 1 ? " 等" : "" }}
                </span>
                <time v-else>{{ g.end || g.day.slice(5) }}</time>
              </span>
              <span class="journal-place">{{ g.name }}</span>
              <span class="journal-meta">{{ g.narrowed ? hitCount(g) + " 次匹配操作" : g.slots.length + " 格 · " + g.edits + " 次操作" }}
                <time>{{ g.day.slice(5) }} {{ g.narrowed ? g.hits.at(-1)?.time : "" }}</time>
              </span>
              <span v-if="g.slots.some(s => s.conflict)" class="warning">槽位冲突</span>
            </button>
          </article>
          <div v-if="!filtered.length" class="journal-nothing">
            <p>已加载的记录中没有匹配项</p><button @click="resetLocal">清除本地筛选</button>
          </div>
          <button v-if="next != null && !searching && !selectedOnly" class="hc-load-more" :disabled="loadingMore || disabled" @click="emit('more')">
            {{ loadingMore ? "正在加载…" : "加载更多记录" }}
          </button>
        </div>
      </section>
      <div class="journal-main">
        <div v-if="finding" class="journal-top finder-top">
          <strong><HistoryIcon name="map"/>世界地图</strong>
          <span>滚轮缩放 · 拖动平移 · 点箱子查日志</span>
        </div>
        <div v-else class="journal-top">
          <div v-if="current" class="journal-current">
            <strong><HistoryIcon name="chest" />{{ current.name }}</strong>
            <small>
              <b>{{ current.player || "未知来源" }}</b>
              <span>{{ current.day }} {{ current.segment }}</span>
              <span v-if="timeRange(current)">{{ timeRange(current) }}</span>
              <button class="journal-locate" :disabled="disabled" :title="mapFirst ? '在世界地图上定位这只箱子' : '查看这个位置的全部已加载记录'"
                @click="locateGroup(current)">
                <HistoryIcon name="locate" /> X {{ current.x }}　Y {{ current.y }}
              </button>
            </small>
          </div>
          <strong v-else>{{ place?.name ? place.name + " · X " + place.x + " Y " + place.y : (place ? "框选范围内的箱子" : "查询结果") }}</strong>
          <div class="journal-nav">
            <button @click="returnToMap"><HistoryIcon name="map" />返回地图</button>
            <template v-if="current">
              <span>{{ currentIndex + 1 }} / {{ filtered.length }}</span>
              <button :disabled="disabled || !currentIndex" aria-label="上一组箱子记录" @click="step(-1)"><HistoryIcon name="previous" /></button>
              <button :disabled="disabled || currentIndex + 1 >= filtered.length" aria-label="下一组箱子记录" @click="step(1)"><HistoryIcon name="next" /></button>
            </template>
          </div>
        </div>
        <div class="journal-body" ref="detail">
          <div class="journal-map" v-show="finding">
            <div v-if="mapMismatch" role="alert" class="journal-nothing">地图与记录来自不同世界，请刷新地图和记录</div>
            <ChestMap ref="chestMap" v-else-if="mapData" :rows="finding ? visibleSites : matches" :current="finding ? pointed : current"
              :explore="finding" :preserve-view="mapFirst" :ready="!disabled" :legacy="!sites" :selected="finding ? [] : selectedGroups.map(g => g.id)"
              :map-data="mapData" :spawn="spawn" :bounds="finding ? null : mapBounds"
              @viewport="camera = $event" @browse="chooseArea" @focus="finding ? chooseSite($event) : focus($event)" />
            <section v-else class="cr-live-map-state" role="status">
              <span v-if="mapLoading">正在获取地图…</span>
              <template v-else-if="mapError"><p>地图获取失败：{{ mapError }}</p><button @click="emit('retry-map')">重试获取地图</button></template>
              <span v-else>等待获取地图</span>
            </section>
          </div>
          <section v-if="!finding && current" class="journal-detail" aria-label="当前箱子编辑详情">
            <div class="journal-impact" v-if="current.deltas.length || current.narrowed">
              <span>{{ current.narrowed ? '匹配记录' : '本组' }}净变化</span>
              <div class="journal-changes">
                <button v-for="i in current.deltas" :key="i.id + ':' + i.prefix" @click="searchItem(i)"
                  :title="'查找此坐标的' + i.name + (i.delta < 0 ? '减少' : '增加') + '记录'">
                  <ChestDemoItem :item="i" icon-only />
                  {{ i.name }}{{ i.prefix ? ' · 前缀 ' + i.prefix : '' }}
                  <b class="journal-net" :class="{loss:i.delta < 0}">{{ deltaText(i) }}</b>
                </button>
                <small v-if="!current.deltas.length">数量无净变化</small>
              </div>
            </div>
            <div class="journal-inventory">
              <ChestDemoBoard v-for="side in ['before','after']" :key="side"
                :group="current" :page="page" :side="side" :selected="activeSlot ?? undefined"
                :selectable="canRollback" :disabled="disabled" :picked="picked" :partial="partial"
                :highlighted="highlighted ?? undefined" :matches="matchingSlots" :limited="current.narrowed" @inspect="hoverSlot = $event"
                @select="toggleSlot" @paint-start="paintStart" @paint-slots="paintSlots"
                @paint-end="stopPaint()" @paint-cancel="stopPaint(true)" />
            </div>
            <div class="journal-info">
              <div v-if="inspected" class="journal-diff">
                <b>第 {{ inspected.slot + 1 }} 格</b>
                <span>{{ describe(inspected.before) }}</span><HistoryIcon name="arrow" />
                <span>{{ describe(inspected.after) }}</span><b>{{ difference(inspected) }}</b>
              </div>
              <span v-else-if="matchingSlots.length">高亮 {{ matchingSlots.length }} 个槽位 · 格子显示本组首末状态，回退只选匹配记录</span>
              <span v-else>灰格没有修改记录 · {{ canRollback ? "悬停查看变化，点选或拖选回退槽位" : "点击有记录的格子查看明细" }}</span>
              <div v-if="current.capacity > 40" class="cd-pages">
                <button v-for="n in Math.ceil(current.capacity / 40)" :key="n" :disabled="disabled"
                  :aria-pressed="page === n - 1" @click="page = n - 1; activeSlot = null">
                  {{ (n - 1) * 40 + 1 }}–{{ Math.min(n * 40, current.capacity) }}
                </button>
              </div>
            </div>
            <section class="cr-edits journal-events" aria-label="箱子修改记录">
              <div class="journal-heading">
                <strong>操作明细 <small>{{ entries.length }} 条</small></strong>
                <div class="journal-actions">
                  <button v-if="activeSlot != null" @click="inspectSlot(null)" title="返回全部槽位">
                    第 {{ activeSlot + 1 }} 格 <HistoryIcon name="close" />
                  </button>
                  <button v-else-if="current.narrowed && !selectedOnly" :aria-pressed="!!matchingOnly" @click="allDetails = !allDetails">
                    {{ matchingOnly ? "查看全部明细" : "只看匹配记录" }}
                  </button>
                  <button v-if="canRollback && (activeSlot != null || current.narrowed)" :disabled="disabled || !eligible.length"
                    @click="apply(eligible, eligible.every(r => selectedSet.has(r.key)))">
                    {{ eligible.length && eligible.every(r => selectedSet.has(r.key)) ? "取消选中明细" : "选中匹配记录" }}
                  </button>
                  <button v-else-if="canRollback" :disabled="disabled || !selectable(current).length" @click="checkGroup(current)">
                    {{ groupFull(current) ? "清除此组" : "本组全选" }}
                  </button>
                </div>
              </div>
              <div class="journal-log" ref="log">
                <article v-for="row in entries" :key="row.key" class="cr-edit-row"
                  :class="{ outside: !hitKeys.has(row.key), selected: selectedSet.has(row.key), inspecting: highlighted != null && row.slots.includes(highlighted) }"
                  @pointerenter="hoverSlot = row.slot" @pointerleave="hoverSlot = null">
                  <input v-if="canRollback" type="checkbox" :aria-label="`选择修改 ${row.key}`"
                    :checked="selectedSet.has(row.key)" :disabled="disabled || !row.canSelect || !hitKeys.has(row.key)" @change="toggle(row)" />
                  <time :title="'记录 #' + row.eventId">{{ row.time }}</time>
                  <button v-if="row.slot != null" :disabled="!hitKeys.has(row.key)" :aria-pressed="activeSlot === row.slot" title="只看此格明细"
                    @click="inspectSlot(activeSlot === row.slot ? null : row.slot)">第 {{ row.slot + 1 }} 格</button>
                  <span v-else>整条操作</span>
                  <span class="journal-action">{{ row.action }}</span>
                  <div v-if="row.before && row.slot != null" class="journal-items">
                    <span><ChestDemoItem v-if="row.before.id" :item="row.before" icon-only />{{ describe(row.before) }}</span>
                    <HistoryIcon name="arrow" />
                    <span><ChestDemoItem v-if="row.after.id" :item="row.after" icon-only />{{ describe(row.after) }}</span>
                  </div>
                  <span v-else>{{ row.beforeName !== row.afterName ? (row.beforeName || "未命名") + " → " + (row.afterName || "未命名") : (row.slots.length ? row.slots.length + " 格变化" : row.canSelect ? "结构变动" : "访问记录") }}</span>
                  <b v-if="row.slot != null" class="journal-amount" :data-sign="difference(row)[0]">{{ difference(row) }}</b>
                </article>
              </div>
            </section>
          </section>
          <div v-else-if="!finding && !disabled" class="journal-nothing" role="status">
            <strong>{{ next != null ? "已加载的记录中没有匹配项" : "当前条件下没有匹配的箱子记录" }}</strong>
            <small v-if="next != null">还有 {{ total - groups.length }} 组未加载，可继续查找或用全局筛选缩小范围。</small>
            <template v-else>
              <small>{{ place ? "可延长查询时间，或返回地图查看相邻箱子。" : "请核对物品名，也可以调整时间或全局筛选。" }}</small>
              <button v-if="widerRange && !selected.length" @click="emit('widen')">扩大到{{ widerRange }}</button>
            </template>
            <button v-if="groups.length" @click="resetLocal">查看全部已加载记录</button>
          </div>
        </div>
        <div v-if="!finding && canRollback && !selected.length && current?.narrowed && eligible.length" class="journal-selection">
          <strong>{{ current.player }} · {{ eligible.length }} 条匹配记录</strong>
          <button class="journal-preview" :disabled="disabled" @click="previewMatches">预览回退这 {{ eligible.length }} 条 <HistoryIcon name="arrow" /></button>
        </div>
        <div v-if="!finding && canRollback && selected.length" class="journal-selection">
          <strong class="cr-selection-count">已选 {{ eventCount }} 次操作 · {{ chestCount }} 个箱子</strong>
          <small v-if="hiddenCount">含当前筛选外的 {{ hiddenCount }} 组</small>
          <button :disabled="disabled" @click="emit('selection', [])">清除选择</button>
          <button class="journal-preview" :disabled="disabled" @click="emit('preview')">预览回退</button>
        </div>
      </div>
    </main>
  </div>
</template>
