<script setup>
import { reportArea, landmarkAreas, padArea } from "./investigation.js";
import AreaTools from "./AreaTools.vue";
import HistoryIcon from "./HistoryIcon.vue";
import { computed, ref, watch, onMounted, onUnmounted, nextTick } from "vue";
import HistoryMap from "./HistoryMap.vue";
import TerrainReview from "./TerrainReview.vue";
import WorldEditStats from "./WorldEditStats.vue";
import { actorKey } from "./edit-statistics.js";
import {
  terrainRecordGroups,
  terrainActivity,
  terrainAuxiliary,
  terrainAction,
  terrainFragile,
  filterTerrainGroup,
  worldEdit,
} from "./terrain-review.js";
const props = defineProps({
  rows: { type: Array, default: () => [] },
  mapData: Object,
  next: Number,
  loadingMore: Boolean,
  externalWorldFilter: Boolean,
  ignoreWorld: { type: Boolean, default: true },
  canRollback: Boolean,
  disabled: Boolean,
  disabledReason: String,
  previewing: Boolean,
  total: Number,
  globalTotal: Number,
  region: Object,
  queryId: [String, Number],
  filters: Object,
  investigation: String,
  blocks: Array,
  landmarkHint: String,
  locateBlock: Function,
  regionPending: Boolean,
  regionError: String,
  previewError: String,
  offset: { type: Number, default: 0 },
  bounds: Object,
});
const emit = defineEmits([
  "more",
  "page",
  "update:ignoreWorld",
  "selection",
  "refine",
  "isolate",
  "restore",
  "retry",
  "preview",
]);
const hideWorld = ref(props.ignoreWorld);
watch(
  () => props.ignoreWorld,
  (value) => {
    hideWorld.value = value;
  },
);
watch(hideWorld, (value) => emit("update:ignoreWorld", value));
const workspace = ref(null),
  stacked = ref(false),
  workspaceHeight = ref(680);
let layoutObserver;
function sizeWorkspace() {
  if (!workspace.value) return;
  const { width, top } = workspace.value.getBoundingClientRect();
  stacked.value = width > 0 && width < 930;
  workspaceHeight.value = Math.max(
    380,
    Math.floor(window.innerHeight - Math.max(0, top) - 20),
  );
}
function dismissPopovers(event) {
  if (!workspace.value) return;
  if (!workspace.value.querySelector(".we-report")?.contains(event.target)) dismissSearch();
  for (const panel of workspace.value.querySelectorAll(
    ".we-statistics[open],.we-more-filters[open],.we-area-tools[open]",
  )) {
    if (!panel.contains(event.target)) panel.open = false;
  }
}
function revealWorkspace() {
  if (stacked.value)
    nextTick(() => {
      workspace.value?.querySelector(".we-map-stage")?.scrollIntoView?.({ block: "start", behavior: "auto" });
      sizeWorkspace();
    });
}
watch(
  () => [props.rows, props.disabled, props.previewing],
  () => nextTick(sizeWorkspace),
);
onMounted(() => {
  sizeWorkspace();
  if (props.mapData?.focusLatest) {
    const recent = filtered.value[0];
    if (recent) focus.value = { ...recent.bounds };
  }
  window.addEventListener("resize", sizeWorkspace);
  document.addEventListener("pointerdown", dismissPopovers);
  document.addEventListener("focusin", dismissPopovers);
  if (typeof ResizeObserver !== "undefined") {
    layoutObserver = new ResizeObserver(sizeWorkspace);
    layoutObserver.observe(workspace.value.parentElement);
  }
});
onUnmounted(() => {
  window.removeEventListener("resize", sizeWorkspace);
  document.removeEventListener("pointerdown", dismissPopovers);
  document.removeEventListener("focusin", dismissPopovers);
  layoutObserver?.disconnect();
});
const allGroups = computed(() =>
  terrainRecordGroups(
    props.rows.filter((row) => !hideWorld.value || !worldEdit(row)),
  ).map((g, index) => ({
    ...g,
    number: index + 1,
    activity: terrainActivity(g),
  })),
);
const complete = computed(() => !!props.mapData?.markSize);
const showNumbers = ref(false);
const regional = computed(() => !!selectedArea.value && !groupKey.value && !selectedEventIds.value && complete.value);
const hideFragile = ref(!complete.value);
const timeRange = ref(null),
  mapMode = ref(complete.value ? "select" : "pan"),
  selectedArea = ref(props.bounds || null),
  selectedEventIds = ref(null),
  selectionLabel = ref("");
watch(
  () => props.bounds,
  (value) => {
    if (!value) {
      selectedEventIds.value = null;
      selectionLabel.value = "";
    }
    selectedArea.value = value;
  },
);
const statisticRows = computed(() =>
  props.rows
    .filter((row) => !hideWorld.value || !worldEdit(row))
    .map((row) => ({
      ...row,
      cells: (row.cells || []).filter(
        (cell) => !hideFragile.value || !terrainFragile(cell),
      ),
    })),
);
const groups = computed(() =>
  !hideFragile.value && !timeRange.value
    ? allGroups.value
    : allGroups.value.flatMap((group) => {
        const filtered = filterTerrainGroup(
          group,
          (c) => !hideFragile.value || !terrainFragile(c),
          (record) =>
            !timeRange.value ||
            (record.time >= timeRange.value[0] &&
              record.time < timeRange.value[1]),
        );
        return filtered
          ? [{ ...filtered, activity: terrainActivity(filtered) }]
          : [];
      }),
);
const search = ref(""),
  player = ref(""),
  kind = ref("all"),
  showAuxiliary = ref(complete.value),
  day = ref(""),
  size = ref("");
const groupKey = ref(""),
  current = ref(null),
  focus = ref(null),
  scope = ref("batch");
const players = computed(() => [
  ...new Map(
    groups.value.map((g) => [actorKey(g), g.player || `账号 ${g.account}`]),
  ).entries(),
]);
const auxiliaryCount = computed(
  () => groups.value.filter((g) => g.activity.auxiliaryOnly).length,
);
const filtered = computed(() =>
  groups.value.filter(
    (g) =>
      (showAuxiliary.value || !g.activity.auxiliaryOnly) &&
      (!player.value || actorKey(g) === player.value) &&
      (!day.value || dayKey(g.last) === day.value) &&
      (!size.value ||
        (size.value === "small"
          ? g.activity.cellCount > 0 && g.activity.cellCount <= 5
          : size.value === "medium"
            ? g.activity.cellCount > 5 && g.activity.cellCount <= 20
            : g.activity.cellCount > 20)) &&
      (kind.value === "all" ||
        (kind.value === "other"
          ? !g.activity.kinds.some((kind) =>
              ["removed", "placed"].includes(kind),
            )
          : g.activity.kinds.includes(kind.value))) &&
      `${g.player} ${g.account} ${g.cx},${g.cy} ${g.cells.map((c) => `${c.x},${c.y}`).join(" ")} ${g.activity.title} ${g.records.map((r) => `${r.id} ${r.action}`).join(" ")}`
        .toLowerCase()
        .replace(/\s+/g, "")
        .includes(search.value.trim().toLowerCase().replace(/\s+/g, "")),
  ),
);
const dayKey = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};
const date = (t) =>
  new Date(t).toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
const clock = (t) =>
  new Date(t).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
const precise = (t) =>
  new Date(t).toLocaleTimeString("zh-CN", { hour12: false });
function entryTime(t) {
  const stamp = new Date(t);
  return `${stamp.getMonth() + 1}/${stamp.getDate()} ${precise(t)}`;
}
const dates = computed(() => [
  ...new Map(
    groups.value.map((g) => [
      dayKey(g.last),
      `${new Date(g.last).getMonth() + 1}/${new Date(g.last).getDate()}`,
    ]),
  ).entries(),
]);
const activities = computed(() =>
  filtered.value.map((g) => ({
    key: g.key,
    number: g.number,
    x: g.bounds.x + g.bounds.width / 2,
    y: g.bounds.y + g.bounds.height / 2,
    title: g.activity.title,
    player: g.player || "世界变化",
    cellCount: g.activity.cellCount,
    eventCount: g.records.length,
    timeLabel: `${date(g.last)} ${clock(g.last)}`,
  })),
);
const hasFilters = computed(
  () =>
    !!(
      player.value ||
      day.value ||
      size.value ||
      kind.value !== "all" ||
      search.value ||
      showAuxiliary.value !== complete.value ||
      hideFragile.value === complete.value ||
      (!props.externalWorldFilter && !hideWorld.value) ||
      timeRange.value
    ),
);
function resetFilters() {
  hideFragile.value = !complete.value;
  if (!props.externalWorldFilter) hideWorld.value = true;
  timeRange.value = null;
  player.value = "";
  day.value = "";
  size.value = "";
  kind.value = "all";
  search.value = "";
  showAuxiliary.value = complete.value;
}
const activeGroup = computed(() =>
  groups.value.find((g) => g.key === groupKey.value),
);
const position = computed(() =>
  filtered.value.findIndex((g) => g.key === groupKey.value),
);
function returnToArea() {
  if (!props.region?.area || !groupKey.value) return;
  groupKey.value = "";
  current.value = null;
  selectedEventIds.value = null;
  selectedArea.value = props.region.area;
  focus.value = { ...props.region.area };
  mapMode.value = "select";
  emit("restore");
}
function closeDetail() {
  const number = activeGroup.value?.number;
  if (props.region) returnToArea();
  else {
    if (selectedEventIds.value) chooseArea(null);
    groupKey.value = "";
    focus.value = null;
    current.value = null;
    if (complete.value) mapMode.value = "select";
  }
  nextTick(() => {
    const button = workspace.value?.querySelector(`.we-session[data-number="${number}"]`);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView?.({ block: "nearest" });
  });
}
function detailKeys(event) {
  if (!activeGroup.value || event.defaultPrevented || event.isComposing ||
      event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
      event.target.closest("input,select,textarea,[contenteditable],dialog,.expanded,.we-location,.terrain-review")) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeDetail();
  } else if (["ArrowUp", "ArrowDown"].includes(event.key)) {
    event.preventDefault();
    const group = filtered.value[position.value + (event.key === "ArrowUp" ? -1 : 1)];
    if (group && !props.disabled) locateGroup(group.key);
  }
}
const rawRecords = computed(() =>
  [...(activeGroup.value?.records || [])].reverse(),
);
const period = computed(() =>
  scope.value === "record" && current.value
    ? { first: current.value.time, last: current.value.time }
    : activeGroup.value,
);
const selectedBounds = computed(() =>
  scope.value === "record" && current.value
    ? current.value.bounds
    : activeGroup.value?.bounds,
);
const rawAction = (record) => {
  const primary = record.cells.filter((c) => !terrainAuxiliary(c));
  return primary.length ? terrainAction(primary) : "贴图同步";
};
function locate(group, record) {
  groupKey.value = group.key;
  current.value = { ...record };
  scope.value = "record";
  focus.value = { ...record.bounds, cells: record.cells };
  selectFocused();
  revealWorkspace();
}
function locateGroup(key) {
  if (props.region && props.disabled) return;
  const group = groups.value.find((g) => g.key === key);
  if (!group) return;
  groupKey.value = key;
  nextTick(() => {
    const inspector = workspace.value?.querySelector(".we-inspector");
    inspector?.scrollTo?.(0, 0);
    inspector?.focus({ preventScroll: true });
  });
  current.value = null;
  scope.value = "batch";

  focus.value = { ...group.bounds, cells: group.cells };
  selectFocused();
  revealWorkspace();
}
function selectFocused() {
  mapMode.value = "pan";
  if (
    props.canRollback &&
    !props.disabled &&
    !activeGroup.value?.activity.auxiliaryOnly
  )
    chooseGroup();
  else if (props.region) {
    selectedArea.value = null;
    selectedEventIds.value = null;
    emit("selection", { inspectOnly: true });
  } else if (selectedArea.value) chooseArea(null);
}
function changeScope(id) {
  if (id === "batch") locateGroup(groupKey.value);
  else {
    const row = rawRecords.value.find((r) => String(r.id) === id);
    if (row) locate(activeGroup.value, row);
  }
}
const report = ref(props.landmarkHint || "");
const reportError = ref(false);
const searchOpen = ref(false), finding = ref(false), sites = ref(null), lookupError = ref("");
let lookupRevision = 0;
const showItems = computed(() => props.locateBlock && report.value.trim() &&
  !/^(?:[xXyY\d\s,，、:=：.-]+)$/.test(report.value.trim()));
const suggestions = computed(() => {
  if (!showItems.value) return [];
  const term=report.value.trim().toLowerCase();
  return (props.blocks || []).filter(b=>[b.name,b.english,b.aliases].some(n=>n?.toLowerCase().includes(term)))
    .sort((a,b)=>Number(b.name===term)-Number(a.name===term)).slice(0,8);
});
const siteLimit = ref(8);
const siteIndex = computed(() => {
  const box = props.region?.area || (regional.value && selectedArea.value);
  if (!box || !sites.value) return -1;
  return sites.value.findIndex(({ bounds }) =>
    ["x", "y", "width", "height"].every(field => box[field] === bounds[field]));
});
function stepSite(delta) {
  const index = siteIndex.value + delta;
  if (!sites.value?.[index] || props.disabled) return;
  siteLimit.value = Math.max(siteLimit.value, index + 1);
  investigateSite(sites.value[index].bounds);
}
function clearReport() {
  report.value = "";
  resetSearch();
  workspace.value?.querySelector(".we-report input")?.focus();
}
function searchKeys(event) {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    dismissSearch();
    event.target.blur();
    return;
  }
  if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
  const form = event.currentTarget;
  const items = [...form.querySelectorAll("input, .we-search-popup button:enabled")];
  if (items.length < 2) return;
  event.preventDefault();
  const index = items.indexOf(event.target);
  items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
}
function dismissSearch() {
  searchOpen.value = false;
  reportError.value = false;
  lookupRevision++;
  finding.value = false;
}
function resetSearch() {
  dismissSearch();
  sites.value = null;
  siteLimit.value = 8;
  lookupError.value = "";
  searchOpen.value = true;
}
watch([() => props.mapData?.world, () => props.queryId], () => {
  dismissSearch();
  sites.value = null;
  lookupError.value = "";
});
async function findItem(block) {
  if (!block || props.disabled || finding.value) return;
  siteLimit.value=8;
  const rev=++lookupRevision;
  finding.value=true;
  searchOpen.value=true;
  report.value=block.name;
  lookupError.value="";
  sites.value=null;
  try {
    const matches=await props.locateBlock(block);
    if (rev===lookupRevision) sites.value=landmarkAreas(matches,props.mapData.width,props.mapData.height);
  } catch(e) {
    if (rev===lookupRevision) lookupError.value=e.message;
  } finally {
    if (rev===lookupRevision) finding.value=false;
  }
}
function investigateSite(b) {
  if (props.disabled) return;
  dismissSearch();
  chooseArea(b);
  if (!sites.value) report.value = "";
  workspace.value?.querySelector(".we-report input")?.blur();
}
const reportBox = computed(() => reportArea(report.value, props.mapData?.width, props.mapData?.height));
function submitCoords() {
  if (props.disabled || finding.value) return;
  if (showItems.value) {
    if (sites.value?.length===1) investigateSite(sites.value[0].bounds);
    else if (sites.value?.length || !suggestions.value.length) searchOpen.value=true;
    else findItem(suggestions.value[0]);
    return;
  }
  if (!reportBox.value) {
    searchOpen.value=true;
    reportError.value=true;
    return;
  }
  investigateSite(reportBox.value);
}
function changeMode(mode) {
  if (mode === mapMode.value) return;
  mapMode.value = mode;
  if (mode === "select") {
    if (props.region && activeGroup.value) returnToArea();
    else if (!regional.value) chooseArea(null);
  } else if (activeGroup.value) selectFocused();
}
function clearSelection() {
  if (activeGroup.value) selectFocused();
  else chooseArea(null);
}
watch(
  filtered,
  (list) => {
    const selected = list.find((g) => g.key === groupKey.value);
    if (!selected) {
      groupKey.value = "";
      current.value = null;
      if (!regional.value) focus.value = null;
    } else if (current.value) {
      const record = selected.records.find((r) => r.id === current.value.id);
      if (record) current.value = { ...record };
      else {
        current.value = null;
        scope.value = "batch";
      }
    }
    if (selected) {
      const record = scope.value === "record" && current.value;
      const cells = record ? record.cells : selected.cells;
      if (focus.value?.cells !== cells)
        focus.value = { ...(record ? record.bounds : selected.bounds), cells };
    }
  },
  { immediate: true },
);
const query = computed(() => {
  if (!props.mapData?.map) return null;
  if (complete.value) return props.mapData;
  const marks = new Map();
  for (const row of props.rows)
    for (const c of row.cells || []) {
      const x = Math.floor(c.x / 8) * 8,
        y = Math.floor(c.y / 8) * 8,
        k = `${x},${y}`;
      if (!marks.has(k)) marks.set(k, { x, y, count: 0 });
      marks.get(k).count++;
    }
  return { ...props.mapData, marks: [...marks.values()] };
});
const matchesArea = (cell, area) =>
  cell.x >= area.x &&
  cell.x < area.x + area.width &&
  cell.y >= area.y &&
  cell.y < area.y + area.height;
const selectedRecords = computed(() => {
  if (!selectedArea.value || regional.value) return [];
  const records = new Map();
  for (const group of filtered.value)
    for (const record of group.records) {
      if (selectedEventIds.value && !selectedEventIds.value.includes(record.id))
        continue;
      const cells = record.cells.filter(
        (cell) =>
          matchesArea(cell, selectedArea.value) && !terrainAuxiliary(cell),
      );
      if (!cells.length) continue;
      if (!records.has(record.id))
        records.set(record.id, { ...record, cells: [] });
      records.get(record.id).cells.push(...cells);
    }
  return [...records.values()];
});
const selectedCells = computed(
  () =>
    new Set(
      selectedRecords.value.flatMap((row) =>
        row.cells.map((c) => c.x + "," + c.y),
      ),
    ).size,
);
const selectionHint = computed(() => {
  if (regional.value) {
    if (props.regionPending) return "正在查询选区内的全部编辑…";
    if (props.regionError) return props.regionError;
    if (props.previewing) return "正在核对整块选区的图格状态和后续编辑…";
    if (props.previewError) return props.previewError;
    if (!props.region?.total) return "可扩大时间范围，或在地图上重新拖框";
    if (props.canRollback && !props.disabledReason) return props.investigation + " · 共 " + props.region.total.toLocaleString() + " 条记录";
  }
  if (props.regionError) return props.regionError;
  if (props.previewError) return props.previewError;
  if (!props.canRollback) return "当前账号仅可查看编辑记录";
  if (props.previewing) return "正在向服务器核对图格状态和后续编辑";
  if (props.disabledReason) return props.disabledReason;
  if (selectedArea.value) {
    if (!selectedRecords.value.length)
      return "选区内没有匹配的编辑，请调整范围或筛选条件";
    if (selectedRecords.value.length > 512)
      return "每次最多 512 条记录，请缩小选区";
    const b = selectedArea.value;
    return (
      `起点 (${b.x}, ${b.y}) · ${b.width} × ${b.height} 格` +
      (props.next != null ? " · 仅含已加载记录" : "")
    );
  }
  if (mapMode.value === "select") return complete.value
    ? "拖框查历史，点击标记放大，按住 Shift 拖动平移"
    : "拖动框选，按住 Shift 可临时平移";
  return activeGroup.value
    ? "可切换记录或框选其他区域"
    : complete.value ? "点击彩色点位放大，点击高亮图格查询记录，拖动可平移" : "点击地图标记或编辑记录，拖动可平移";
});
function previewArea(bounds) {
  chooseArea(bounds, null, true);
  focus.value = { ...bounds };
}
defineExpose({ previewArea, returnToArea });
const actorSummary = computed(() => props.region?.actors || []);
const ranked = computed(() => actorSummary.value.length && !props.filters?.accounts.length);
const actorLimit = ref(5);
watch(() => props.region, () => { actorLimit.value=5; });
const investigating = computed(() => !!props.region || regional.value);
const currentPage = computed(() => Math.floor(props.offset / 100) + 1);
const pageCount = computed(() => Math.ceil((props.total || 0) / 100));
const pageDraft = ref(1);
watch([currentPage, () => props.region, () => props.queryId, () => props.loadingMore], () => {
  pageDraft.value = currentPage.value;
}, { immediate: true });
function jumpPage() {
  const page = /^\d+$/.test(pageDraft.value) ? Number(pageDraft.value) : NaN;
  if (!props.disabled && !props.loadingMore && Number.isInteger(page) &&
      page > 0 && page <= pageCount.value && page !== currentPage.value)
    emit("page", (page - 1) * 100);
  else pageDraft.value = currentPage.value;
}
function inspectNearby() {
  if (props.disabled || !selectedBounds.value) return;
  chooseArea(padArea(selectedBounds.value, 10, props.mapData.width, props.mapData.height));
}
const nextPeriod = computed(() => {
  const time = props.filters?.time;
  if (time === "week" || time === "custom") return null;
  return time === "day" ? { time: "week", label: "查近 7 天" } : { time: "day", label: "查近 24 小时" };
});
function canIsolate(group) {
  return props.region && props.filters && /^\d+$/.test(group.account) && Number(group.account) > 0 &&
    !props.filters.accounts.length;
}
watch([() => props.region, () => props.offset], () => {
  const list = workspace.value?.querySelector(".we-record-scroll");
  if (list) list.scrollTop = 0;
});
function chooseArea(area, eventIds = null, preview = false) {
  if (props.disabled && area) return;
  if (!area && regional.value) focus.value = null;
  if (area && !eventIds) {
    mapMode.value = "select";
    if (complete.value) {
      resetFilters();
      groupKey.value = "";
      current.value = null;
      focus.value = { ...area };
      revealWorkspace();
    }
  }
  selectionLabel.value =
    eventIds && activeGroup.value
      ? scope.value === "record"
        ? "记录 #" + current.value.id
        : "操作 #" + activeGroup.value.number
      : "框选区域";
  selectedEventIds.value = eventIds;
  selectedArea.value = area;
  emit(
    "selection",
    area
      ? eventIds && !selectedRecords.value.length && props.region
        ? { inspectOnly:true }
        : (regional.value || (!eventIds && props.next != null))
        ? { bounds: area, area: true, ...(preview ? {preview:true} : {}) }
        : { bounds: area, eventIds: selectedRecords.value.map((row) => row.id) }
      : null,
  );
}
function chooseGroup() {
  if (activeGroup.value)
    chooseArea(
      selectedBounds.value,
      scope.value === "record" && current.value
        ? [current.value.id]
        : activeGroup.value.records.map((row) => row.id),
    );
}
watch([() => props.rows, () => props.rows.length], () => {
  if (selectedArea.value && !regional.value) chooseArea(null);
});
watch(complete, value => {
  if (value) mapMode.value = "select";
  hideFragile.value = !value;
  showAuxiliary.value = value;
});
watch(
  [
    hideFragile,
    hideWorld,
    player,
    kind,
    day,
    size,
    search,
    timeRange,
    showAuxiliary,
  ],
  () => {
    if (selectedArea.value && !regional.value) chooseArea(null);
  },
);
</script>

<template>
  <section
    ref="workspace"
    class="we-workspace"
    :class="{ 'has-detail': activeGroup, stacked }"
    :style="{ '--workspace-height': workspaceHeight + 'px' }"
    aria-label="世界编辑记录与地图"
  >
    <section class="we-records" aria-label="世界编辑记录">
      <header v-if="investigating" class="we-case-title">
        <HistoryIcon name="history" /><strong>选区历史</strong>
        <span v-if="region">{{ region.total.toLocaleString() }} 条记录</span>
      </header>
      <header v-else>
        <HistoryIcon name="history" /><strong>编辑记录</strong>
        <span>{{ complete ? "本页 " : "" }}{{ filtered.length }} 次操作</span>
        <details
          class="we-statistics"
          @keydown.esc="$event.currentTarget.open = false"
        >
          <summary title="编辑统计与趋势" :aria-label="complete ? '本页统计' : '编辑统计'"><HistoryIcon name="chart" /></summary>
          <WorldEditStats
            :rows="statisticRows"
            :player="player"
            :range="timeRange"
            :partial="next != null || offset > 0"
            @player="player = $event"
            @range="timeRange = $event"
          />
        </details>
      </header>
      <div v-if="investigating && !ranked" class="we-case-scope">
        <template v-if="filters?.accounts.length || filters?.actions.length || filters?.blocks.length">
          <span>{{ investigation }}</span>
          <button v-if="filters.accounts.length" :disabled="disabled || regionPending" @click="emit('refine', {accounts:[], accountMode:'include'})">全部玩家</button>
        </template>
        <span v-else>点记录查看前后变化<template v-if="filtered.some(canIsolate)">，“只查此人”筛选整个选区</template></span>
      </div>
      <div v-else-if="!investigating" class="we-filters">
        <HistoryIcon name="search" />
        <input
          v-model="search"
          aria-label="搜索编辑记录"
          :placeholder="complete ? '本页搜索玩家、坐标或记录号' : '搜索玩家、坐标或记录号'"
        />
        <details
          class="we-more-filters"
          @keydown.esc="$event.currentTarget.open = false"
        >
          <summary :title="complete ? '本页筛选' : '列表筛选'" :aria-label="complete ? '本页筛选' : '列表筛选'">
            <HistoryIcon name="filter" /><span>{{ complete ? "本页筛选" : "列表筛选" }}</span>
          </summary>
          <p class="we-filter-note">{{ complete ? "仅筛选本页列表，框选回档仍查询所有分页。" : "筛选已加载的操作记录。" }}</p>
          <fieldset class="we-tags">
            <nav aria-label="筛选操作类型">
              <button
                v-for="tab in [
                  { key: 'all', label: '全部' },
                  { key: 'removed', label: '破坏' },
                  { key: 'placed', label: '放置' },
                  { key: 'replaced', label: '替换' },
                  { key: 'adjusted', label: '调整' },
                ]"
                :key="tab.key"
                :aria-pressed="kind === tab.key"
                @click="kind = kind === tab.key ? 'all' : tab.key"
              >
                {{ tab.label }}
              </button>
            </nav>
          </fieldset>
          <div class="we-default-filters">
            <label v-if="!externalWorldFilter"
              ><input
                type="checkbox"
                v-model="hideWorld"
                aria-label="忽略世界自身变动"
              />忽略世界自身变动</label
            >
            <label
              ><input
                type="checkbox"
                v-model="hideFragile"
                aria-label="过滤易碎方块"
              />忽略易碎方块</label
            >
          </div>
          <details class="we-pick" v-if="players.length">
            <summary>玩家<span>{{ players.find(([id]) => id === player)?.[1] || "全部" }}</span></summary>
            <div role="group" aria-label="筛选玩家">
              <button :aria-pressed="!player" @click="player = ''">全部</button
              ><button
                v-for="[key, name] in players"
                :key="key"
                :aria-pressed="player === key"
                @click="player = player === key ? '' : key"
              >
                {{ name }}
              </button>
            </div>
          </details>
          <details class="we-pick">
            <summary>日期<span>{{ dates.find(([id]) => id === day)?.[1] || "全部" }}</span></summary>
            <div role="group" aria-label="筛选日期">
              <button :aria-pressed="!day" @click="day = ''">全部</button
              ><button
                v-for="[key, label] in dates"
                :key="key"
                :aria-pressed="day === key"
                @click="day = day === key ? '' : key"
              >
                {{ label }}
              </button>
            </div>
          </details>
          <details class="we-pick">
            <summary>编辑量<span>{{ {small:"1–5 格",medium:"6–20 格",large:"超过 20 格"}[size] || "全部" }}</span></summary>
            <div role="group" aria-label="筛选方块量">
              <button
                v-for="tag in [
                  { key: '', label: '全部' },
                  { key: 'small', label: '1–5 格' },
                  { key: 'medium', label: '6–20 格' },
                  { key: 'large', label: '超过 20 格' },
                ]"
                :key="tag.key"
                :aria-pressed="size === tag.key"
                @click="size = size === tag.key ? '' : tag.key"
              >
                {{ tag.label }}
              </button>
            </div>
          </details>
          <label v-if="auxiliaryCount"
            ><input
              type="checkbox"
              v-model="showAuxiliary"
              aria-label="显示贴图同步"
            />显示贴图同步</label
          >
          <div class="we-filter-actions">
            <button type="button" :disabled="!hasFilters" @click="resetFilters">重置</button>
            <button type="button" @click="$event.currentTarget.closest('.we-more-filters').open = false">完成</button>
          </div>
        </details>
        <div v-if="hasFilters" class="we-active-filter">
          <span>{{
            player
              ? players.find((p) => p[0] === player)?.[1]
              : timeRange
                ? "已选时间段"
                : "筛选已应用"
          }}</span
          ><button class="we-reset" @click="resetFilters">重置</button>
        </div>
      </div>

      <div class="we-record-scroll">
        <section v-if="ranked" class="we-actors" aria-label="全选区玩家统计">
          <div class="we-actor-label" title="按整个选区的变动格次统计，含墙体">玩家 · {{ actorSummary.length }}<span>破坏</span><span>建造</span><span>替换</span></div>
          <div class="we-actor" v-for="actor in actorSummary.slice(0,actorLimit)" :key="actor.account + ':' + actor.player">
            <strong :title="actor.player">{{ actor.player }}</strong>
            <b :class="{ loss:actor.removed }">{{ actor.removed || '–' }}</b>
            <b :class="{ gain:actor.built }">{{ actor.built || '–' }}</b>
            <b :class="{ replace:actor.replaced }">{{ actor.replaced || '–' }}</b>
            <button v-if="canIsolate(actor)" class="we-only-player" :disabled="disabled"
              :aria-label="'只查玩家 ' + actor.player + ' 在选区内的全部记录'"
              @click="emit('isolate',String(actor.account))">只查此人</button>
          </div>
          <button v-if="actorSummary.length>actorLimit" @click="actorLimit+=20">更多玩家 · 共 {{actorSummary.length}} 人</button>
        </section>
        <div v-if="investigating && filtered.length" class="we-session-label">操作时间线<span>本页 {{ filtered.length }} 次</span></div>
        <div v-for="group in filtered" :key="group.key" class="we-entry">
          <button
            class="we-session we-group-locate"
            :class="{ active: groupKey === group.key }"
            :data-session="group.key"
            :data-number="group.number"
            :data-chunk="group.cx + ',' + group.cy"
            :data-actions="group.activity.kinds.join(' ')"
            :aria-pressed="groupKey === group.key"
            :disabled="!!region && disabled"
            :title="'操作 #' + group.number + '　' + date(group.last) + '　X ' + group.bounds.x + ' · Y ' + group.bounds.y"
            @click="locateGroup(group.key)"
          >
            <span class="we-marker" aria-hidden="true">
              <b v-if="!complete || showNumbers">{{ group.number }}</b>
            </span>
            <span class="we-result-info">
              <strong>{{ group.player || "世界变化" }}</strong>
              <small :title="date(group.last)">{{ entryTime(group.last) }}<i/>{{ group.records.length }} 条记录</small>
            </span>
            <span class="we-activity" :data-kind="group.activity.summary.length === 1 ? group.activity.summary[0].kind : 'mixed'">{{ group.activity.title }}</span>
            <HistoryIcon name="next" class="we-record-arrow" />
          </button>
          <button v-if="!ranked && canIsolate(group)" class="we-only-player" type="button"
            :disabled="disabled" :aria-label="'只查玩家 ' + group.player + ' 在选区内的全部记录'"
            @click="emit('isolate', String(group.account))">只查此人</button>
        </div>
        <div v-if="investigating && !filtered.length" class="we-empty">
          <strong>{{ regionPending ? "正在查询选区…" : regionError ? "查询失败" : "选区内没有匹配的编辑" }}</strong>
          <p v-if="!regionPending">{{ regionError || investigation }}</p>
          <button v-if="!regionError && !regionPending && (filters?.actions.length || filters?.accounts.length || filters?.blocks.length)"
            :disabled="disabled" @click="emit('refine', { actions:[], accounts:[], blocks:[] })">清除筛选再查</button>
        </div>
        <div v-else-if="!filtered.length" class="we-empty">
          <strong>{{
            rows.length ? "没有匹配的操作" : "当前范围内暂无记录"
          }}</strong>
          <p>
            {{
              next != null
                ? "可以加载更多记录，或调整筛选条件。"
                : "试试扩大查询时间范围。"
            }}
          </p>
          <button v-if="hasFilters" @click="resetFilters">重置列表筛选</button>
        </div>
      </div>
      <footer v-if="complete && (!investigating || region?.total > 100)" class="we-pages">
        <span class="we-page-range">{{ total ? offset + 1 : 0 }}–{{ offset + rows.length }} / {{ total?.toLocaleString() }}</span>
        <button title="上一页" aria-label="上一页" :disabled="loadingMore || !offset" @click="emit('page', Math.max(0, offset - 100))"><HistoryIcon name="previous" /></button>
        <form v-if="pageCount > 1" class="we-page-jump" @submit.prevent="jumpPage">
          <input v-model="pageDraft" type="text" inputmode="numeric" autocomplete="off" enterkeyhint="go"
            aria-label="跳转页码" :disabled="loadingMore" :title="'第 ' + (offset+1) + '–' + (offset+rows.length) + ' 条，共 ' + total + ' 条。输入页码并回车跳转'"
            @focus="$event.target.select()" @keydown.esc="$event.target.blur()" @blur="pageDraft = currentPage" />
          <span>/ {{ pageCount }}</span>
        </form>
        <button title="下一页" aria-label="下一页" :disabled="loadingMore || next == null" @click="emit('page', next)"><HistoryIcon name="next" /></button>
      </footer>
      <footer v-else-if="!complete">
        <button
          v-if="next != null"
          :disabled="loadingMore"
          @click="emit('more')"
        >
          {{ loadingMore ? "加载中…" : "加载更多记录" }}</button
        ><span
          >已加载 {{ rows.length
          }}{{ total != null ? " / " + total : "" }} 条记录</span
        >
      </footer>
    </section>
    <div class="we-map-column">
      <div class="we-map-stage">
        <header class="we-map-header">
          <template v-if="complete">
            <nav class="we-modes" aria-label="地图操作">
              <button type="button" :aria-pressed="mapMode === 'select'" @click="changeMode('select')">
                <HistoryIcon name="select" />框选
              </button>
              <button type="button" :aria-pressed="mapMode === 'pan'" @click="changeMode('pan')">
                <HistoryIcon name="move" />平移
              </button>
            </nav>
            <AreaTools :key="mapData.world" :area="region?.area" :width="mapData.width" :height="mapData.height"
              :disabled="disabled || regionPending" @query="chooseArea" />
            <form class="we-report" @submit.prevent="submitCoords" @keydown="searchKeys">
              <HistoryIcon name="search" />
              <input v-model="report" :aria-label="locateBlock ? '按物品名称或反馈坐标定位' : '反馈坐标'" :placeholder="locateBlock ? '物品名或坐标，如 700,220' : '输入坐标，如 700,220'" autocomplete="off"
                :aria-invalid="reportError" aria-describedby="we-report-help" @input="resetSearch"
                @focus="searchOpen=true" @click="searchOpen=true" />
              <button v-if="report" class="we-clear-report" type="button" aria-label="清空定位输入" title="清空定位输入" @click="clearReport"><HistoryIcon name="close" /></button>
              <div v-if="siteIndex >= 0 && sites.length > 1" class="we-switch-site">
                <button type="button" aria-label="上一处地点" title="上一处地点" :disabled="disabled || !siteIndex" @click="stepSite(-1)"><HistoryIcon name="down" /></button>
                <button type="button" aria-label="显示全部地点" :aria-expanded="searchOpen" @click="searchOpen = !searchOpen">{{ siteIndex+1 }} / {{ sites.length }}</button>
                <button type="button" aria-label="下一处地点" title="下一处地点" :disabled="disabled || siteIndex === sites.length-1" @click="stepSite(1)"><HistoryIcon name="down" /></button>
              </div>
              <button v-else type="submit" :disabled="disabled || finding">{{ finding ? "查找中" : "定位查询" }}</button>
              <div v-if="searchOpen" id="we-report-help" class="we-search-popup" :class="{invalid:reportError}">
                <template v-if="showItems">
                  <span v-if="finding" role="status">正在查找全图现存物品与时段内的编辑…</span>
                  <span v-else-if="lookupError" role="alert">{{lookupError}}</span>
                  <template v-else-if="sites">
                    <span>{{ sites.length ? sites.length + " 处地点 · 优先显示有历史记录的区域" : "全图和当前时段内没有匹配位置" }}</span>
                    <button v-for="(site, index) in sites.slice(0,siteLimit)" :key="site.x+','+site.y" type="button" class="we-site"
                      :aria-current="index === siteIndex ? 'location' : undefined" :disabled="disabled" @click="investigateSite(site.bounds)">
                      <strong>{{Math.floor((site.x+site.right)/2)}}, {{Math.floor((site.y+site.bottom)/2)}}</strong>
                      <span>现存 {{site.current}} 格 · <b :class="{ 'we-history-hit':site.history }">历史 {{site.history}} 格次</b></span>
                    </button>
                    <button v-if="sites.length>siteLimit" type="button" @click="siteLimit+=20">更多地点 · 共 {{sites.length}} 处</button>
                  </template>
                  <template v-else>
                    <span>{{ suggestions.length ? "选择物品，在全图定位" : "没有匹配的方块或墙" }}</span>
                    <button v-for="block in suggestions" :key="block.key" type="button" class="we-suggestion" :disabled="disabled" @click="findItem(block)">
                      {{block.name}}<span>{{block.detail}}</span>
                    </button>
                  </template>
                </template>
                <template v-else>{{ reportError ? "坐标或范围无效。X 取 0–" + (mapData.width - 1) + "，Y 取 0–" + (mapData.height - 1) :
                  (locateBlock ? "输入物品名查全图，" : "") + "输入 X,Y 查周围 10 格，或输入左上角 X,Y,宽,高 精确查询" }}</template>
              </div>
            </form>
          </template>
          <strong v-else>世界地图</strong>
          <select v-if="!complete"
            class="we-select"
            aria-label="地图操作"
            :value="mapMode"
            @change="changeMode($event.target.value)"
          >
            <option value="pan">浏览地图</option>
            <option value="select">框选区域</option>
          </select>
        </header>
        <HistoryMap
          v-if="query"
          :blocks="blocks"
          compact
          detail-focus-only
          allow-selection
          :selection-mode="mapMode"
          :query="query"
          :focus="focus"
          :bounds="selectedArea"
          :activities="activities"
          :selected-activity="groupKey"
          @numbered="showNumbers = $event"
          @activity="locateGroup"
          @locate="focus = $event"
          @select="chooseArea"
        />
        <p v-else class="we-empty">正在获取世界地图</p>
        <div
          class="we-selection-bar"
          aria-live="polite"
          :class="{ selected: selectedArea }"
          aria-label="回退选区"
        >
          <HistoryIcon v-if="regional" name="bounds" class="we-selection-icon" />
          <div>
            <strong v-if="regional">选区 {{ selectedArea.width }} × {{ selectedArea.height }} 格 <span class="we-position">X {{selectedArea.x}}　Y {{selectedArea.y}}</span>
              <span class="we-count" v-if="region">{{ region.changes?.toLocaleString() || 0 }} 格次</span>
            </strong>
            <strong v-else-if="selectedArea"
              >{{ selectionLabel }} · {{ selectedCells }} 格 ·
              {{ selectedRecords.length }} 条记录</strong
            >
            <strong v-else>{{
              !canRollback
                ? "只读浏览"
                : mapMode === "select"
                  ? complete ? "全图 " + (globalTotal || 0).toLocaleString() + " 条记录" : "拖动框选回档范围"
                  : activeGroup
                    ? "当前操作无可选图格"
                    : complete ? "查看编辑分布" : "选择一条编辑记录"
            }}</strong>
            <small :class="{ 'we-problem': previewError || regionError }">{{ selectionHint }}</small>
          </div>
          <button
            v-if="selectedArea && !selectedEventIds"
            class="we-clear-area"
            :disabled="disabled"
            @click="clearSelection"
          >
            {{ activeGroup ? "返回当前操作" : "清除选区" }}</button
          >
          <button v-if="regional && regionError" class="we-retry" :disabled="regionPending" @click="emit('retry')">重新查询</button>
          <button v-else-if="regional && !regionPending && !region?.total && nextPeriod" class="we-extend"
            :disabled="disabled" @click="emit('refine', {time:nextPeriod.time})">{{ nextPeriod.label }}</button>
          <button
            v-else-if="canRollback && selectedArea && (!regional || region?.total)"
            class="we-primary"
            :disabled="
              regional ? (disabled || regionPending || !!regionError || !region?.total) :
                (disabled || !!regionError || !selectedRecords.length || selectedRecords.length > 512)
            "
            @click="emit('preview')"
          >
            {{ previewing ? "核对中…" : regional ? (filters?.accounts.length === 1 && filters.accountMode === "include" ? "预览该玩家回档" : actorSummary.length > 1 ? "预览整个选区回档" : "预览选区回档") : selectedEventIds && complete ? (scope === "record" ? "预览单条回档" : "预览本次操作回档") : "预览回档"
            }}<HistoryIcon v-if="!previewing" name="arrow" />
          </button>
        </div>
      </div>
      <section class="we-inspector" aria-label="编辑详情与前后对比" tabindex="-1" @keydown="detailKeys">
        <template v-if="activeGroup">
          <nav class="we-browse" aria-label="浏览操作">
            <button
              class="we-close-detail"
              aria-label="关闭编辑详情"
              title="返回 (Esc)"
              @click="closeDetail"
            >
              <HistoryIcon name="previous" />{{ region ? "选区历史" : "返回列表" }}
            </button>
            <span>{{ position + 1 }} / {{ filtered.length }}</span>
            <button
              aria-label="上一次操作"
              title="上一次操作 (↑)"
              :disabled="position <= 0"
              @click="locateGroup(filtered[position - 1].key)"
            >
              <HistoryIcon name="previous" />
            </button>
            <button
              aria-label="下一次操作"
              title="下一次操作 (↓)"
              :disabled="position >= filtered.length - 1"
              @click="locateGroup(filtered[position + 1].key)"
            >
              <HistoryIcon name="next" />
            </button>
          </nav>
          <header class="we-current">
            <div>
              <span class="we-detail-eyebrow"
                >操作 #{{ activeGroup.number }}</span
              >
              <h2>
                {{
                  scope === "record" && current
                    ? rawAction(current)
                    : activeGroup.activity.title
                }}
              </h2>
              <p>
                {{ activeGroup.player || "世界变化" }} ·
                {{ date(period.first) }} {{ precise(period.first)
                }}{{
                  precise(period.first) !== precise(period.last) || date(period.first) !== date(period.last)
                    ? " — " + (date(period.first) === date(period.last) ? "" : date(period.last) + " ") + precise(period.last)
                    : ""
                }}
              </p>
              <div v-if="complete && selectedBounds" class="we-nearby">
                <span><HistoryIcon name="locate" />{{selectedBounds.x}}, {{selectedBounds.y}} · {{selectedBounds.width}} × {{selectedBounds.height}} 格</span>
                <button type="button" :disabled="disabled" title="保留全局筛选，向四周各扩 10 格查询" @click="inspectNearby">查附近 10 格</button>
              </div>
            </div>
          </header>
          <div class="we-location">
            <label for="we-scope">操作范围</label>
            <select
              id="we-scope"
              class="we-select we-scope"
              :value="scope === 'record' ? String(current.id) : 'batch'"
              @change="changeScope($event.target.value)"
            >
              <option value="batch">
                整次操作 · {{ rawRecords.length }} 条记录
              </option>
              <option
                class="we-record"
                v-for="record in rawRecords"
                :key="record.id"
                :data-event="record.id"
                :value="String(record.id)"
              >
                {{ precise(record.time) }} · {{ rawAction(record) }} · #{{
                  record.id
                }}
              </option>
            </select>
          </div>
          <slot
            name="comparison"
            :group="activeGroup"
            :bounds="selectedBounds"
            :record="scope === 'record' ? current : null"
          >
            <TerrainReview
              :rows="rows"
              :group-data="activeGroup"
              :map-data="mapData"
              :next="next"
              :current="current"
              :group-key="groupKey"
              :comparison-scope="scope"
              compact
              @locate="focus = $event"
              @group="locateGroup"
            />
          </slot>
        </template>
      </section>
    </div>
  </section>
</template>
<style scoped>
.we-workspace {
  --line: var(--border, #334155);
  --paper: var(--surface-solid, var(--surface, #172232));
  --wash: color-mix(in srgb, var(--accent, #69aaff) 11%, transparent);
  display: grid;
  --head-height: 64px;
  --foot-height: 72px;
  grid-template-columns: minmax(0,1fr) clamp(318px,29%,410px);
  grid-template-rows: minmax(0,1fr);
  gap: 16px;
  height: var(--workspace-height);
  min-height: 490px;
  color: var(--text);
  font-size: 13px;
  line-height: 1.5;
  position: relative;
  container: editor / inline-size;
}
.we-workspace * {
  box-sizing: border-box;
  min-width: 0;
}
.we-map-header,
.we-map-header strong,
.we-records header,
.we-current,
.we-location,
.we-selection-bar,
.we-records footer,
.we-active-filter,
.we-tags nav {
  display: flex;
  align-items: center;
  gap: 9px;
}
.we-records header,
.we-current,
.we-location,
.we-records footer,
.we-active-filter {
  justify-content: space-between;
}
.we-workspace button,
.we-workspace summary {
  font: inherit;
  cursor: pointer;
  color: inherit;
  transition:
    background 0.16s,
    color 0.16s,
    border-color 0.16s;
}
.we-workspace button,
.we-statistics summary,
.we-more-filters > summary {
  border: 1px solid var(--line);
  padding: 6px 11px;
  background: transparent;
  border-radius: 8px;
  font-size: 12px;
}
.we-workspace button:disabled {
  opacity: 0.45;
  cursor: default;
}
.we-workspace button:enabled:hover,
.we-workspace summary:hover,
.we-workspace details[open] > summary {
  background: var(--wash);
  color: var(--accent);
}
.we-workspace :focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.we-statistics[open] > :deep(.we-analytics) {
  position: absolute;
  right: 8px;
  top: calc(var(--head-height) - 4px);
  width: min(760px, 100cqw - 18px);
  z-index: 25;
  height: clamp(190px, 32vh, 340px);
  overflow: auto;
  background: var(--paper);
  padding: 16px;
  border: 1px solid var(--line);
  box-shadow: 0 14px 36px #02081740;
  border-radius: 14px;
}
.we-map-column {
  display: contents;
}
.we-records,
.we-inspector,
.we-map-stage {
  border: 1px solid var(--line);
  background: var(--paper);
  border-radius: 15px;
  min-height: 0;
  overflow: hidden;
  box-shadow: 0 4px 14px #08163309;
}
.we-records,
.we-inspector {
  grid-area: 1/2;
  display: flex;
  flex-direction: column;
}
.we-records {
  position: relative;
  overflow: visible;
}
.we-statistics { margin-left:auto; }
.we-statistics > summary, .we-more-filters:not([open]) > summary {
  color:var(--muted); padding:8px; border:0;
}
.we-more-filters:not([open]) > summary span { display:none; }
.we-records > header > svg { width:18px; height:18px; color:var(--muted); }
.we-records header.we-case-title span { margin-left:auto; font-size:13px; }
.we-inspector,
.has-detail .we-records {
  display: none;
}
.has-detail .we-inspector {
  display: flex;
  overflow: auto;
}
.we-inspector > * {
  flex-shrink: 0;
}
.we-map-stage:fullscreen {
  width:100vw;
  height:100dvh;
  border-radius:0;
  background:var(--surface-solid);
}
.we-map-stage {
  grid-area: 1/1;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  container: stage / size;
  --tools-height: calc(100cqh - 86px);
}
.we-map-header,
.we-records header {
  padding: 10px 18px;
  min-height: var(--head-height);
  border-bottom: 1px solid var(--line);
}
.we-map-header strong,
.we-records header strong {
  font-size: 15px;
}
.we-map-header strong {
  margin-right: auto;
  white-space: nowrap;
}
.we-map-header svg { color:var(--muted); }
.we-map-header > span,
.we-records header span,
.we-workspace small,
.we-workspace footer,
.we-location,
.we-empty,
.we-current p,
.we-active-filter {
  color: var(--muted);
  font-size: 12px;
}
.we-tags nav {
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--muted) 10%, transparent);
}
.we-tags nav button {
  flex: 1;
  border: none;
  white-space: nowrap;
  padding: 5px 8px;
  color: var(--muted);
  font-weight: 500;
}
.we-tags button[aria-pressed="true"],
.we-map-header button[aria-pressed="true"] {
  background: var(--paper);
  color: var(--accent);
  box-shadow: 0 1px 4px #05132521;
  font-weight: 650;
}
.we-map-stage :deep(.map-panel.compact) {
  position: relative;
  display: block;
  padding: 0;
  height: 100%;
  border: none;
  border-radius: 0;
  overflow: hidden;
  background: #0b1325;
}
.we-map-stage :deep(.map-panel.compact .map) {
  width: 100%;
  height: 100%;
  min-height: 0;
  max-height: none;
}
.we-map-stage :deep(.map-panel.compact .map-tools),
.we-map-stage :deep(.map-panel.compact .activity-focus-bar),
.we-map-stage :deep(.map-panel.compact .map-legend:not(:empty)) {
  position: absolute;
  left: 12px;
  bottom: 12px;
  z-index: 3;
  padding: 4px;
  max-width: calc(100% - 24px);
  border-radius: 10px;
  background: #0a1224de;
  backdrop-filter: blur(12px);
  border: 1px solid #ffffff29;
  color: #f8faff;
  box-shadow: 0 3px 14px #0003;
}
.we-map-stage :deep(.map-panel.compact .activity-focus-bar) {
  top: 12px;
  bottom: auto;
  padding: 6px 9px;
}
.we-map-stage :deep(.map-panel.compact .map-legend:not(:empty)) {
  left: auto;
  right: 12px;
  padding: 7px;
}
.we-map-stage :deep(.map-tools > div) {
  flex-wrap: wrap;
  gap: 2px;
}
.we-map-stage :deep(.map-panel.compact button) {
  background: transparent;
  color: #f6f9ff;
  padding: 6px 9px;
  border: 1px solid transparent;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
}
.we-map-stage :deep(.map-panel.compact button:hover),
.we-map-stage :deep(.map-panel.compact button[aria-pressed="true"]) {
  background: #ffffff25;
  border-color: #ffffff30;
}
.we-selection-bar {
  min-height: var(--foot-height);
  padding: 12px 18px;
  flex-wrap: wrap;
  gap: 12px;
  font-variant-numeric:tabular-nums;
  border-top:1px solid var(--line);
}
.we-selection-bar > div { margin-right:auto; overflow-wrap:anywhere; flex:1 1 180px; }
.we-selection-bar strong { font-size:14px; font-weight:600; }
.we-selection-icon { color:var(--accent); width:22px; height:22px; flex:none; }
.we-selection-bar .we-count { margin-left:10px; font-size:12px; color:var(--muted); font-weight:400; }
.we-selection-bar .we-position { color:var(--muted); margin-left:10px; font-size:12px; font-weight:400; }
.we-selection-bar small { display:block; margin-top:4px; }
.we-selection-bar small.we-problem { color:var(--warn); }
.we-selection-bar button { flex:none; font-size:13px; white-space:nowrap; }
.we-selection-bar .we-clear-area { border:none; color:var(--muted); padding:9px; }
.we-selection-bar .we-primary {
  display:inline-flex; align-items:center; justify-content:center; gap:10px;
  background: var(--history-action, var(--primary));
  border: none;
  color: var(--history-ink,white);
  padding: 10px 16px;
  font-weight: 600;
}
.we-selection-bar .we-primary:enabled:hover {
  background:var(--history-action, var(--primary));
  color:var(--history-ink,white);
  filter:brightness(1.08);
}
.we-records header {
  justify-content: flex-start;
}
.we-filters {
  padding: 12px 14px;
  border-bottom: 1px solid var(--line);
  flex: none;
}
.we-filters > input {
  width: 100%;
  background: transparent;
  border: 1px solid var(--line);
  border-radius: 9px;
  padding: 9px 12px;
  color: inherit;
  font: inherit;
  margin-bottom: 10px;
}
.we-tags {
  padding: 0;
  margin: 0;
  border: 0;
}
.we-tags nav button {
  padding: 5px 2px;
}
.we-more-filters {
  position: absolute;
  top: calc(var(--head-height) / 2 - 16px);
  right: 12px;
  z-index: 5;
}
.we-more-filters[open] {
  left: 9px;
  right: 9px;
  max-height: calc(100% - 24px);
  overflow: auto;
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 10px;
  box-shadow: 0 8px 30px #0003;
}
.we-more-filters[open] > summary {
  width: fit-content;
  margin-left: auto;
}
.we-default-filters {
  display: grid;
  gap: 6px;
  margin-top: 10px;
}
.we-more-filters label {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
}
.we-more-filters input {
  accent-color: var(--accent);
  width: 14px;
  height: 14px;
}
.we-tags legend {
  padding: 12px 0 6px;
  font-weight: 600;
}
.we-pick > div {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}
.we-pick > div button {
  padding: 4px 7px;
  overflow-wrap: anywhere;
}
.we-active-filter {
  margin-top: 8px;
}
.we-active-filter button {
  padding: 3px 8px;
}
.we-record-scroll,
.we-inspector {
  scrollbar-width: thin;
  overscroll-behavior: contain;
}
.we-record-scroll {
  overflow:auto;
  flex:1;
  min-height:0;
  padding:6px 12px 12px;
}
.we-workspace .we-session {
  position:relative;
  display:grid;
  align-items:center;
  grid-template-columns:auto minmax(0,1fr) auto auto;
  width:100%; text-align:left;
  gap:3px 12px; border:0; padding:12px 8px;
  font-size:14px; flex:1;
}
.we-marker {
  position:relative; display:grid; place-items:center;
  width:16px; grid-area:1/1/3/2;
  align-self:stretch;
}
.we-marker:empty::after {
  content:""; height:7px; width:7px; border-radius:50%;
  background:var(--surface-solid);
  border:1.5px solid color-mix(in srgb,var(--muted) 78%,transparent);
}
.we-entry:has(+ .we-entry) .we-marker:empty::before {
  content:""; position:absolute; width:1px; height:calc(100% + 8px);
  top:calc(50% + 8px); background:var(--line); pointer-events:none;
}
.we-marker:has(b) {
  width:25px; height:25px; border-radius:50%; font-size:12px;
  color:var(--accent); background:var(--wash); align-self:center;
}
.we-session:is(:hover,:focus-visible) .we-marker:empty::after {
  background:var(--accent); border-color:var(--accent);
}
.we-result-info { display:contents; }
.we-result-info strong {
  grid-area:1/2;
  font-weight:550;
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap;
}
.we-result-info small {
  grid-area:2/2/3/-1;
  display:flex; align-items:center; flex-wrap:wrap; gap:2px 7px;
  font-size:12px; font-variant-numeric:tabular-nums;
}
.we-result-info i { width:2px; height:2px; background:currentColor; border-radius:50%; }
.we-activity {
  grid-area:1/3;
  font-size:13px; font-weight:500; font-variant-numeric:tabular-nums;
  color:var(--muted); text-align:right;
}
.we-activity[data-kind=placed] { color:var(--history-gain); }
.we-activity[data-kind=removed] { color:var(--history-loss); }
.we-activity[data-kind=replaced] { color:var(--history-replace); }
.we-record-arrow { grid-area:1/4/3/5; color:var(--muted); opacity:.7; margin-left:-6px; }
.we-inspector:focus-visible { outline:none; }
.we-nearby, .we-session-label {
  display:flex; align-items:center; flex-wrap:wrap; justify-content:space-between;
  gap:6px; font-size:12px; color:var(--muted);
}
.we-nearby span { display:inline-flex; align-items:center; gap:5px; }
.we-nearby { margin-top:10px; font-variant-numeric:tabular-nums; }
.we-nearby button { color:var(--accent); padding:5px 0; border:0; }
.we-session-label { padding:16px 8px 4px; color:var(--text); font-size:14px; font-weight:600; }
.we-session-label span { color:var(--muted); font-size:12px; font-weight:400; }
.we-records footer {
  border-top:1px solid var(--line);
  padding:10px 18px;
  min-height:var(--foot-height);
  flex-wrap:wrap;
}
.we-current,
.we-location {
  padding: 14px 16px;
  border-bottom: 1px solid var(--line);
  flex-wrap: wrap;
}
.we-current > div {
  width: 100%;
  overflow-wrap: anywhere;
}
.we-current h2 {
  margin: 4px 0;
  font-size: 19px;
}
.we-current p {
  margin: 0;
}
.we-detail-eyebrow {
  font-size: 12px;
  color: var(--accent);
}
.we-empty {
  padding: 20px;
  text-align: center;
}
@media (prefers-reduced-motion: no-preference) {
  .has-detail .we-inspector,
  .we-records {
    animation: we-appear 0.18s ease-out;
  }
  @keyframes we-appear {
    from {
      opacity: 0;
      transform: translateY(5px);
    }
  }
}
@container editor (max-width:960px) {
  .we-map-header > span {
    display: none;
  }
  .we-map-stage :deep(.map-panel.compact .map-legend:not(:empty)) {
    bottom: 62px;
  }
}
@container editor (max-width:740px) {
  .we-map-header,
  .we-selection-bar {
    padding: 10px;
    gap: 6px;
  }
  .we-map-header strong {
    font-size: 13px;
    gap: 4px;
  }

  .we-selection-bar button {
    padding: 8px;
  }
  .we-selection-bar small {
    font-size: 11px;
  }
}
.we-workspace.stacked {
  grid-template-columns:minmax(0,1fr);
  height:auto;
  grid-template-rows:clamp(484px,59vh,660px) auto;
}
.stacked .we-records, .stacked .we-inspector { grid-area:2/1; height:475px; }

.we-inspector :deep(.terrain-review.compact:not(.expanded)) {
  padding: 12px;
  gap: 10px;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.we-inspector :deep(.terrain-review.compact:not(.expanded) .terrain-pair) {
  flex: none;
  grid-template-columns: 1fr;
  gap: 10px;
}
.we-inspector :deep(.terrain-review.compact:not(.expanded) .terrain-pair svg) {
  height: clamp(125px, 17vh, 210px);
  flex: none;
  width: 100%;
}
.we-inspector :deep(.terrain-review.compact:not(.expanded) > header) {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
}
.we-inspector :deep(.terrain-review.compact:not(.expanded) .terrain-scope) {
  order: 3;
  flex-basis: 100%;
}
.we-inspector :deep(.terrain-scope button) {
  flex: 1;
}
.we-inspector :deep(.terrain-review button) {
  font-size: 11px;
  padding: 5px 6px;
}
.we-inspector :deep(.terrain-review button[aria-pressed="true"]) {
  color: var(--accent);
  background: var(--wash);
  border-color: var(--accent);
}
.we-inspector :deep(.terrain-review.compact:not(.expanded) .terrain-tools) {
  gap: 5px;
}
.we-inspector
  :deep(.terrain-review.compact:not(.expanded) .terrain-tools button) {
  padding: 5px;
}
.we-inspector
  :deep(.terrain-review.compact:not(.expanded) .terrain-tools label) {
  display: flex;
  align-items: center;
}
.we-inspector
  :deep(.terrain-review.compact:not(.expanded) .terrain-tools input) {
  width: 14px;
}
.we-browse {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--line);
  background: var(--paper);
  position: sticky;
  top: 0;
  z-index: 2;
}
.we-browse span {
  margin-left: auto;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
}
.we-browse button {
  display:inline-flex; align-items:center; gap:4px;
  padding: 6px;
  font-weight: 600;
}
.we-browse .we-close-detail {
  border: none;
  color: var(--accent);
  padding-left: 3px;
}
.we-map-stage :deep(.map-panel.compact .activity-focus-bar) {
  display: grid;
  gap: 4px;
  padding: 5px;
  border-radius: 13px;
  background: #0a1427ed;
}
.we-map-stage :deep(.map-panel.compact .activity-layers button) {
  padding: 6px 8px;
  font-size: 12px;
  white-space: nowrap;
}
.we-map-stage
  :deep(.map-panel.compact .activity-layers button[aria-pressed="true"]) {
  background: #e4edff;
  color: #14233f;
  font-weight: 650;
}
.we-map-stage :deep(.map-panel.compact .activity-layers .activity-return) {
  padding: 3px 6px;
  border-right: 1px solid #ffffff30;
  border-radius: 6px 0 0 6px;
}
.we-map-stage :deep(.map-panel.compact .activity-focus-number) {
  background: #ffd475;
  border-radius: 50%;
}
.we-map-stage :deep(.map-panel.compact .map-tools) {
  padding: 4px;
}
.we-empty strong {
  color: var(--text);
  font-size: 14px;
}
.we-records header {
  padding-right: 50px;
  flex-wrap: wrap;
  gap: 3px 8px;
}
.we-workspace .we-filters input[type="text"],
.we-workspace .we-filters > input {
  font-size: 12px;
}
@container editor (max-width: 520px) {
  .we-map-stage :deep(.map-panel.compact .activity-layers button) {
    padding: 5px;
    font-size: 11px;
  }
  .we-map-stage :deep(.map-panel.compact .map-tools button) {
    padding: 5px;
    font-size: 11px;
  }
  .we-selection-bar.selected div {
    flex-basis: 100%;
  }
  .we-selection-bar small {
    line-height: 1.45;
  }
  .we-workspace .we-map-header strong {
    flex-shrink: 0;
  }
  .we-workspace .we-map-header div {
    flex: 0 1 auto;
  }
  .we-current > div {
    max-width: 100%;
  }
  .we-records header strong {
    font-size: 14px;
  }
  .we-selection-bar.selected .we-primary {
    flex: 1;
  }
}
.we-workspace .we-select {
  width: auto;
  min-width: 0;
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 9px;
  font: inherit;
  font-size: 12px;
  color: var(--text);
  padding: 7px 9px;
  cursor: pointer;
}
.we-workspace .we-scope {
  flex: 1;
  max-width: 100%;
  text-overflow: ellipsis;
}
.we-location label {
  white-space: nowrap;
}
.we-more-filters .we-tags nav {
  margin-top: 10px;
}
.we-filters > .history-icon {
  position: absolute;
  margin: 10px 12px;
  pointer-events: none;
  color: var(--muted);
}
.we-filters > input {
  margin-bottom: 0;
}
.we-records .we-pages {
  font-size:13px; font-variant-numeric:tabular-nums;
  justify-content:flex-end; gap:6px;
}
.we-page-range { margin-right:auto; }
.we-pages button { padding:7px; border:none; color:var(--text); display:grid; place-items:center; }
.we-page-jump { display:flex; align-items:center; gap:7px; }
.we-page-jump input {
  width:38px; text-align:center; padding:3px; height:30px; background:var(--input);
  border:1px solid var(--line); border-radius:6px; font:inherit; color:var(--text);
}
.we-workspace .we-select { background:var(--input); }
.we-session.active { background:var(--wash); }
.we-more-filters[open] { padding:14px; }
.we-filter-note { font-size:12px; color:var(--muted); margin:12px 0; }
.we-filter-actions { display:flex; gap:8px; margin-top:16px; justify-content:flex-end; }
.we-filter-actions button:last-child { background:var(--primary); color:white; }
.we-default-filters { margin:12px 0; }
.we-pick { border-top:1px solid var(--line); font-size:13px; }
.we-pick summary { padding:10px 4px; display:flex; align-items:center; gap:8px; }
.we-pick summary::after { content:"⌄"; color:var(--muted); }
.we-pick[open] summary::after { transform:rotate(180deg); }
.we-pick summary span { margin-left:auto; color:var(--muted); max-width:60%; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.we-pick > div { padding:0 0 10px; max-height:150px; overflow:auto; }
.we-pick button[aria-pressed=true] { color:var(--accent); background:var(--wash); }
.we-pick:last-of-type { margin-bottom:6px; }
.we-more-filters[open] { scrollbar-width:thin; overscroll-behavior:contain; }
.we-map-header { position:relative; }
.we-workspace .we-map-header .we-report input {
  border:none; background:transparent; padding:4px; height:30px; box-shadow:none;
}
.we-modes, .we-report, .we-modes button, .we-case-scope, .we-entry {
  display:flex;
  align-items:center;
}
.we-modes { gap:3px; flex:none; }
.we-map-header .we-modes button {
  gap:7px; font-size:13px; font-weight:500; padding:8px 11px;
  border:0; color:var(--muted); background:none; box-shadow:none;
}
.we-modes button svg { color:inherit; }
.we-map-header .we-modes button[aria-pressed=true] { background:var(--wash); color:var(--accent); font-weight:600; }
.we-map-header .we-report {
  position:relative; margin-left:auto; width:min(45%,355px);
  height:37px; background:var(--input); border:1px solid var(--line);
  border-radius:9px; padding:0 4px 0 12px; gap:6px;
}
.we-report input {
  flex:1; background:none; border:0; color:var(--text);
  font:inherit; font-variant-numeric:tabular-nums;
}
.we-report input::placeholder { color:var(--muted); }
.we-report input:focus-visible { outline:0; }
.we-report button, .we-case-scope button, .we-records .we-only-player {
  color:var(--accent); background:transparent; border:0; font-weight:500;
  padding:6px 9px; flex:none;
}
.we-report .we-clear-report, .we-report .we-switch-site button {
  display:grid; place-items:center; background:none; padding:0 4px;
  height:28px; min-width:26px;
}
.we-report .we-switch-site {
  display:flex; align-items:center; flex:none; white-space:nowrap;
  font-variant-numeric:tabular-nums; border-left:1px solid var(--line); padding-left:4px;
}
.we-switch-site button:first-child svg { transform:rotate(90deg); }
.we-switch-site button:last-child svg { transform:rotate(-90deg); }
.we-switch-site button:nth-child(2) { color:var(--text); }
.we-search-popup {
  display:grid; gap:6px; max-height:min(340px,50dvh,var(--tools-height)); overflow:auto; font-size:12px; position:absolute; top:calc(100% + 8px); right:0;
  background:var(--surface-solid); color:var(--text); z-index:9;
  border-radius:9px; border:1px solid var(--line); padding:10px 12px; width:100%;
  box-shadow:0 8px 18px #0003;
}
.we-search-popup.invalid { color:var(--warn); }
.we-report .we-search-popup button { display:flex; align-items:center; justify-content:space-between; gap:6px; padding:8px; text-align:left; }
.we-search-popup button span { color:var(--muted); font-weight:400; font-size:11px; }
.we-search-popup .we-site { flex-wrap:wrap; font-variant-numeric:tabular-nums; }
.we-search-popup .we-site[aria-current] { box-shadow:inset 0 0 0 1px var(--accent); }
.we-search-popup .we-site .we-history-hit { color:var(--accent); }
.we-actors {
  border-bottom:1px solid var(--line); padding:10px 8px 13px;
}
.we-actor-label,.we-actor {
  display:grid; grid-template-columns:minmax(0,1fr) repeat(3,minmax(34px,15%)) 68px;
  align-items:center; gap:2px; font-size:13px; font-variant-numeric:tabular-nums;
}
.we-actor-label { color:var(--muted); font-size:12px; margin-bottom:6px; }
.we-actor-label span,.we-actor b { text-align:center; }
.we-actor { min-height:39px; }
.we-actor strong { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-weight:500; font-size:14px; }
.we-actor b { color:color-mix(in srgb,var(--muted) 64%,transparent); font-weight:500; font-size:14px; }
.we-actor .loss { color:var(--history-loss); font-weight:600; }
.we-actor .gain { color:var(--history-gain); }
.we-actor .replace { color:var(--history-replace); }
.we-records .we-actor .we-only-player { margin:0 -6px 0 0; padding:6px; justify-self:end; }
.we-map-header .we-report:focus-within { border-color:var(--accent); }
.we-workspace .we-records .we-case-title { padding-right:20px; flex:none; }
.we-case-scope {
  justify-content:space-between; gap:8px; font-size:12px; color:var(--muted);
  border-bottom:1px solid var(--line); padding:10px 15px; overflow-wrap:anywhere;
}
.we-entry:has(.we-only-player) .we-record-arrow { display:none; }
.we-records .we-only-player { padding:7px 8px; font-weight:500; }
.we-selection-bar .we-extend, .we-selection-bar .we-retry { background:var(--wash); color:var(--accent); }
@container stage (max-width: 720px) {
  .we-map-header .we-report { flex:1; max-width:330px; }
  .we-map-header { padding-inline:10px; gap:4px; }
  .we-selection-icon { display:none; }
  .we-selection-bar { gap:6px; padding:10px 12px; }
  .we-selection-bar .we-position { display:none; }
}
@container stage (max-width: 560px) {
  .we-map-header { flex-wrap:wrap; --tools-height:calc(100cqh - 116px); gap:8px; }
  .we-map-header .we-report { flex:1 0 100%; max-width:none; }
  .we-map-header .we-modes button { padding:6px 9px; }
  .we-selection-bar.selected > div { flex-basis:100%; }
  .we-selection-bar.selected > button { padding:8px 12px; }
  .we-selection-bar.selected .we-primary { flex:1; }
  .we-selection-bar .we-position { display:inline; }
}
@container stage (max-width: 360px) {
  .we-selection-bar .we-position { display:none; }
  .we-selection-bar.selected > button { padding:8px; font-size:12px; }
}
@container editor (max-width: 420px) {
  .we-workspace .we-session { column-gap:7px; font-size:13px; padding:11px 3px; }
  .we-actors { padding-inline:3px; }
  .we-activity, .we-result-info small { font-size:12px; }
  .we-actor strong { font-size:13px; }
  .we-records > header { padding-inline:14px 50px; }
  .we-records .we-pages { min-height:56px; padding-inline:12px; font-size:12px; }
}
</style>
