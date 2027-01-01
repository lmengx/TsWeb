<script setup>
import MapConflicts from "./MapConflicts.vue";
import HistoryIcon from "./HistoryIcon.vue";
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import { useHost } from "@tsweb/client";
import { randomId } from "../../../client/core/ids.js";
import { attachMapChunks } from "./map-data.js";
import ChestChanges from "./ChestChanges.vue";
import ChestReview from "./ChestReview.vue";
import { pickKey, reviewGroups } from "./chest-review.js";
import HistoryMap from "./HistoryMap.vue";
import TerrainReview from "./TerrainReview.vue";
import WorldEditReview from "./WorldEditReview.vue";
import RollbackPreview from "./RollbackPreview.vue";
import RollbackComparison from "./RollbackComparison.vue";
import { investigationScope } from "./investigation.js";
import { partitionArea } from "./area-preview.js";
import { rollbackRows } from "./rollback-scene.js";
import { terrainAction } from "./terrain-review.js";
const displayAction = (row) =>
  row.domain !== "chest" && row.cells?.length
    ? terrainAction(row.cells)
    : row.action || "编辑";
import HistoryFilters from "./HistoryFilters.vue";
import BlockLabel from "./BlockLabel.vue";
import {
  blockKey,
  describeBlock,
  activityGroups,
  unionBounds,
  intersects,
} from "./presentation.js";
import "./demos/history-demos.css";
import "./history-c.css";
import "./history-a.css";
const host = useHost();
const players = ref([]),
  catalog = ref([]),
  dictionary = ref({}),
  status = ref(null),
  error = ref(""),
  notice = ref(""),
  busy = ref(false),
  progress = ref("");
function localDate(time) {
  const date = new Date(time);
  return new Date(time - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
function defaults(domain = host.previewDomain === "chest" ? "chest" : "map") {
  const now = host.previewTime ?? Date.now();
  return {
    domain,
    accounts: [],
    blocks: [],
    actions: [],
    accountMode: "include",
    blockMode: "include",
    actionMode: "include",
    match: "either",
    time: "hour",
    from: localDate(now - 86400000),
    to: localDate(Math.ceil(now / 60000) * 60000),
    search: "",
    ignoreWorld: domain === "map",
  };
}
const filters = ref(defaults()),
  appliedFilters = ref(null),
  loaded = ref(false),
  metadataLoading = ref(false),
  loadingMore = ref(false),
  current = ref(null),
  selectedIds = ref(null),
  chestSelection = ref([]);
const queryDomain = computed(() => filters.value.domain);
const runtimeBlocks = computed(() => {
  const rows = catalog.value.map(r => ({ ...r, key: `item:${r.item}`, name: itemName(r), english: dictionary.value[r.item]?.english || r.name,
    aliases: `${r.name} ${dictionary.value[r.item]?.english || ""} ${dictionary.value[r.item]?.internal || ""} ${r.item}`, itemIds: [r.item], detail: `物品 ${r.item}` }));
  if (queryDomain.value === "chest") return rows;
  const blocks = new Map();
  for (const row of rows.filter(r => r.tile >= 0 || r.wall > 0)) {
    const key = blockKey(row), previous = blocks.get(key);
    if (previous) { previous.aliases += ` ${row.name} ${row.aliases}`; previous.itemIds.push(row.item); }
    else blocks.set(key, { ...row, key, detail: `${row.tile >= 0 ? `方块 ${row.tile} · 样式 ${row.style}` : `墙 ${row.wall}`} · 物品 ${row.item}` });
  }
  return [...blocks.values()];
});
const dirty = computed(
  () =>
    appliedFilters.value &&
    JSON.stringify({ ...filters.value, search: "" }) !== appliedFilters.value,
);
const visibleEvents = computed(() =>
  events.value.filter(
    (e) =>
      !bounds.value ||
      (e.cells?.length
        ? e.cells.some(
            (c) =>
              c.x >= bounds.value.x &&
              c.x < bounds.value.x + bounds.value.width &&
              c.y >= bounds.value.y &&
              c.y < bounds.value.y + bounds.value.height,
          )
        : intersects(e.bounds, bounds.value)),
  ),
);
const groups = computed(() => activityGroups(visibleEvents.value));
const currentGroup = computed(() =>
  current.value?.domain === "chest"
    ? null
    : groups.value.find((g) => g.rows.some((e) => e.id === current.value?.id)),
);
const workspace = ref(null),
  workspaceHeight = ref("720px"),
  mapShare = ref(55),
  resizing = ref(false);
let layoutObserver;
async function updateLayout() {
  await nextTick();
  if (!workspace.value) return;
  let top = workspace.value.getBoundingClientRect().top + window.scrollY;
  for (
    let parent = workspace.value.parentElement;
    parent && parent !== document.body;
    parent = parent.parentElement
  )
    top += parent.scrollTop;
  workspaceHeight.value = `${Math.max(440, window.innerHeight - top - 24)}px`;
}
onMounted(() => {
  window.addEventListener("resize", updateLayout);
  if (typeof ResizeObserver !== "undefined") {
    layoutObserver = new ResizeObserver(updateLayout);
    layoutObserver.observe(workspace.value.parentElement);
  }
  updateLayout();
});
onUnmounted(() => {
  window.removeEventListener("resize", updateLayout);
  layoutObserver?.disconnect();
});
watch([error, notice, metadataLoading, status], updateLayout);
function beginResize(e) {
  if (e.button !== 0) return;
  resizing.value = true;
  e.currentTarget.setPointerCapture(e.pointerId);
  e.preventDefault();
}
function resize(e) {
  if (!resizing.value) return;
  const box = e.currentTarget.parentElement.getBoundingClientRect();
  mapShare.value = Math.max(
    35,
    Math.min(65, ((box.right - e.clientX) / box.width) * 100),
  );
}
function resizeKey(e) {
  if (!["ArrowLeft", "ArrowRight", "Home"].includes(e.key)) return;
  e.preventDefault();
  mapShare.value =
    e.key === "Home"
      ? 55
      : Math.max(
          35,
          Math.min(65, mapShare.value + (e.key === "ArrowLeft" ? 5 : -5)),
        );
}
function checkRecord(event) {
  if (running.value || busy.value || dirty.value) return;
  const ids = selectedIds.value || [];
  setRecords(
    ids.includes(event.id)
      ? ids.filter((id) => id !== event.id)
      : [...ids, event.id],
  );
}
function setRecords(ids) {
  selectionRevision++;
  selectedIds.value = ids.length ? ids : null;
  chestSelection.value = [];
  plan.value = null;
  confirmItems.value = false;
  forces.value = {};
  selectedConflict.value = null;
}
function setChestSelection(picks) {
  if (
    !canRollback.value ||
    status.value?.chestSlotSelection !== true ||
    status.value?.chestSlotProxy !== true ||
    running.value ||
    busy.value ||
    dirty.value
  )
    return;
  setRecords([]);
  chestSelection.value = picks;
}
function chestPayload() {
  if (
    status.value?.chestSlotSelection !== true ||
    status.value?.chestSlotProxy !== true
  )
    throw new Error("请等待 History.dll 2.4.0 同步完成");
  const picks = chestSelection.value;
  if (picks.length <= 1024) return { chestEdits: picks };
  const selected = new Set(picks.map(pickKey));
  const groups = reviewGroups(
    events.value,
    dictionary.value,
    catalog.value,
  ).filter((g) => picks.some((p) => p.groupId === g.id));
  if (
    groups.every((g) =>
      g.operations.filter((r) => r.canSelect).every((r) => selected.has(r.key)),
    )
  )
    return { groupIds: groups.map((g) => g.id) };
  throw new Error(
    "一次最多选择 1024 条槽位修改，请缩小范围，或按完整日记录回退",
  );
}
const useChestReview = computed(
  () =>
    filters.value.domain === "chest" && events.value.every((e) => e.groupId),
);
const useWorldReview = computed(
  () => filters.value.domain === "map" && !!(mapData.value?.snapshot || (query.value?.markSize && mapData.value?.map)),
);
function checkAll() {
  if (running.value || busy.value || dirty.value) return;
  setRecords(
    visibleEvents.value.every((e) => selectedIds.value?.includes(e.id))
      ? []
      : visibleEvents.value.map((e) => e.id),
  );
}
function eventConflict(e) {
  return plan.value?.conflicts.some((c) => intersects(e.bounds, c.bounds));
}

const cellSide = (c, side) =>
  describeBlock(
    catalog.value,
    dictionary.value,
    c[side] ?? -1,
    c[side + "Style"] || 0,
    c[side + "Wall"] || 0,
  );
function itemLabel(item) {
  return {
    key: `item:${item.type}:${item.prefix}:${item.stack}`,
    item: item.type,
    empty: !item.type,
    name: item.type
      ? `${dictionary.value[item.type]?.chinese || catalog.value.find((r) => r.item === item.type)?.name || `物品 ${item.type}`} × ${item.stack}`
      : "空槽",
    detail: `物品 ${item.type} · 前缀 ${item.prefix}`,
  };
}
function eventBlocks(e) {
  if (e.domain === "chest") {
    const totals = new Map();
    for (const c of e.chest || [])
      for (const s of c.slots || [])
        for (const step of s.history || [s])
          for (const [i, sign] of [
            [step.before, -1],
            [step.after, 1],
          ]) {
            if (!i.type || !i.stack) continue;
            const key = `${i.type}:${i.prefix}`;
            if (!totals.has(key)) totals.set(key, { ...i, stack: 0 });
            totals.get(key).stack += sign * i.stack;
          }
    const changed = [...totals.values()].filter((i) => i.stack);
    return (changed.length ? changed : [...totals.values()]).map((i) => {
      const label = itemLabel({ ...i, stack: Math.abs(i.stack) });
      label.name = `${dictionary.value[i.type]?.chinese || catalog.value.find((r) => r.item === i.type)?.name || `物品 ${i.type}`} ${i.stack ? `${i.stack > 0 ? "+" : "−"}${Math.abs(i.stack)}` : "· 槽位/属性变化"}`;
      return label;
    });
  }
  return [
    ...new Map(
      (e.cells || [])
        .flatMap((c) => [cellSide(c, "before"), cellSide(c, "after")])
        .filter((b) => !b.empty)
        .map((b) => [b.key, b]),
    ).values(),
  ];
}
function resetFilters() {
  const { domain, time, from, to } = filters.value;
  changeFilters({ ...defaults(domain), time, from, to });
}
function changeDomain(domain) {
  if (domain === filters.value.domain || busy.value || running.value) return;
  if (host.openPreviewDomain) return host.openPreviewDomain(domain);
  chestPlace.value = null;
  leaveInvestigation();
  query.value = null;
  events.value = [];
  current.value = null;
  selectedIds.value = null;
  chestSelection.value = [];
  bounds.value = null;
  next.value = null;
  changeFilters({ ...defaults(domain), time: filters.value.time, from: filters.value.from, to: filters.value.to, search: filters.value.search, accounts: [...filters.value.accounts], accountMode: filters.value.accountMode });
}
function selectGroup(g) {
  setRecords(g.rows.map((e) => e.id));
  focus.value = { ...g.bounds };
}
function locateMark(box) {
  const e = events.value.find((e) =>
    (e.cells || []).some(
      (c) =>
        c.x >= box.x &&
        c.x < box.x + box.width &&
        c.y >= box.y &&
        c.y < box.y + box.height,
    ),
  );
  if (e) look(e, false);
  else {
    focus.value = { ...box };
    notice.value = "已定位活动区域；可加载更多记录查看此处详情。";
  }
}
const blocksByKey = computed(() => new Map(runtimeBlocks.value.map(b => [b.key, b])));
const activeTags = computed(() => [
  ...filters.value.accounts.map((id) => ({
    key: "accounts",
    id,
    name: players.value.find((p) => p.account === id)?.player || id,
    exclude: filters.value.accountMode === "exclude",
  })),
  ...filters.value.blocks.map((id) => ({
    key: "blocks",
    id,
    block: blocksByKey.value.get(id),
    exclude: filters.value.blockMode === "exclude",
  })),
  ...filters.value.actions.map((id) => ({
    key: "actions",
    id,
    name: id,
    exclude: filters.value.actionMode === "exclude",
  })),
]);
function removeTag(t) {
  changeFilters({
    ...filters.value,
    [t.key]: filters.value[t.key].filter((v) => v !== t.id),
  });
}
function shortcut(e) {
  // The retry button can disappear after recovery, leaving focus on the document.
  if (settingsOpen.value) {
    if (!settingsPanel.value?.contains(e.target)) panelKeys(e);
    return;
  }
  if (plan.value && useWorldReview.value) return;
  if (
    e.key === "/" &&
    !["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)
  ) {
    e.preventDefault();
    queryPanel.value?.focusSearch();
  }
}
onMounted(() => window.addEventListener("keydown", shortcut));
onUnmounted(() => window.removeEventListener("keydown", shortcut));
const mapData = shallowRef(null),
  mapLoading = ref(false),
  mapError = ref(""),
  query = shallowRef(null),
  events = ref([]),
  next = ref(null),
  bounds = ref(null),
  plan = shallowRef(null),
  forces = ref({}),
  confirmItems = ref(false),
  focus = ref(null),
  operation = ref(null),
  running = ref(false);
const chestPlace = shallowRef(null);
const chestRoot = computed(() => query.value?.chestRoot || query.value);
const chestViewer = ref(null);
const chestActors = computed(() => {
  const all = new Map();
  for (const p of [...(chestRoot.value?.chestPlayers || []), ...players.value])
    if (p.account && !all.has(p.account)) all.set(p.account, p);
  return [...all.values()];
});
const chestScope = computed(() => {
  const f = filters.value;
  if (f.blocks.length === 1 && f.blockMode === "include") {
    const row = blocksByKey.value.get(f.blocks[0]);
    if (row) return {kind:"item",id:row.item,name:row.name};
  }
  if (f.accounts.length === 1 && f.accountMode === "include") {
    const id = f.accounts[0];
    return {kind:"player",id,name:chestActors.value.find(p=>p.account===id)?.player || id};
  }
  return null;
});
async function searchWorld(target) {
  if (!useChestReview.value || busy.value || running.value || loadingMore.value || queryPending.value) return;
  // A new lookup starts in the whole world, keeping the chosen time window.
  const {time,from,to} = filters.value;
  const next = {...defaults("chest"),time,from,to};
  if (target?.kind === "player") next.accounts = [target.id];
  if (target?.kind === "item") next.blocks = ["item:" + target.id];
  chestPlace.value = null;
  const signal = controller.signal;
  changeFilters(next);
  await submit();
  if (!signal.aborted && !dirty.value && query.value && !queryPending.value) {
    if (target) chestViewer.value?.openLogs(null);
    else chestViewer.value?.returnToMap();
  }
}
async function chestQueryAt(root, place) {
  if (!place || !root?.chestSites) return root;
  const { x, y, width, height } = place;
  const bounds = { x, y, width, height };
  // A drag can touch any part of a 2×2 chest. The journal stores only
  // its top-left tile. A named pin already gives that exact tile.
  if (!place.name) {
    if (x > 0) { bounds.x--; bounds.width++; }
    if (y > 0) { bounds.y--; bounds.height++; }
  }
  const data = result(await wait(await api("area", { method:"POST", json:{queryId:root.queryId, bounds} })));
  if (data.world !== root.world || !data.queryId ||
      Object.keys(bounds).some(key => data.area?.[key] !== bounds[key]))
    throw new Error("箱子位置或世界已变化，请刷新后重新选择");
  return {...data, chestRoot:root};
}
async function browseChests(place) {
  if (busy.value || running.value || loadingMore.value || dirty.value || queryPending.value || !useChestReview.value) return;
  const root = chestRoot.value;
  if (!root || worldMismatch.value) return;
  const signal = controller.signal;
  busy.value = true;
  await attempt(async () => {
    const data = await chestQueryAt(root, place);
    if (root !== chestRoot.value || dirty.value || queryPending.value) return;
    if (data !== query.value) {
      select(null);
      query.value = data;
      events.value = [...data.events.rows];
      next.value = data.events.next;
      current.value = events.value[0] || null;
    }
    chestPlace.value = place;
    chestViewer.value?.openLogs(place);
  });
  if (!signal.aborted) busy.value = false;
}
// Regional results have their own cursor. Neither browsing them nor clearing
// the rectangle changes the full-world query or its overview.
const region = shallowRef(null), regionPending = ref(false), regionError = ref("");
const mapPage = shallowRef(null);
const browsing = computed(() => region.value || query.value);
let isolatedAccount = null;
function isolatePlayer(id) {
  if (!region.value || filters.value.accounts.length || worldBlock.value) return;
  isolatedAccount = id;
  refineInvestigation({ accounts:[id], accountMode:"include" });
}
function refineInvestigation(patch) {
  changeFilters({ ...filters.value, ...patch });
  if (queryPending.value) submit();
}
function leaveInvestigation() {
  if (isolatedAccount === null) return;
  isolatedAccount = null;
  changeFilters({ ...filters.value, accounts:[] });
}
const investigation = computed(() => investigationScope(filters.value, players.value));
const mapRows = computed(() => {
  // Never show global records as if they belonged to a pending selection.
  if (regionPending.value || regionError.value) return [];
  const rows = mapPage.value?.rows || browsing.value?.events?.rows || [];
  const area = region.value?.area;
  if (!area) return rows;
  // /events returns whole edits even when only one cell hit the rectangle.
  return rows.map(row => ({
    ...row,
    cells: row.cells.filter(c => c.x >= area.x && c.x < area.x + area.width &&
      c.y >= area.y && c.y < area.y + area.height),
  }));
});
const areaSelection = computed(() => !!region.value && !selectedIds.value && !!bounds.value);
const partitions = shallowRef(null);
let regionTimer, regionRevision = 0;
function clearRegion() {
  clearTimeout(regionTimer);
  regionRevision++;
  partitions.value = null;
  region.value = null;
  regionPending.value = false;
  regionError.value = "";
  mapPage.value = null;
  loadingMore.value = false;
}
watch(query, clearRegion, {flush: "sync"});
onUnmounted(clearRegion);

async function locateBlock(block) {
  const original=query.value;
  if (!original?.filter || !original.markSize || worldMismatch.value) throw Error("请先刷新地图记录");
  const {from,to}=original.filter;
  const resultData=result(await wait(await api("query",{method:"POST",json:{
    domain:"map",from,to,accounts:[],locate:true,blocks:[block.tile>=0
      ? {tile:block.tile,style:block.style} : {wall:block.wall}],
  }})));
  if (query.value!==original || resultData.world!==original.world || worldMismatch.value)
    throw Error("地图或查询已切换，请重新定位");
  if (!Array.isArray(resultData.locations)) throw Error("当前服务端不支持物品定位，请更新 History");
  return resultData.locations;
}
async function browsePage(offset) {
  const source = browsing.value, revision = regionRevision;
  if (!source || loadingMore.value || offset < 0 || offset >= source.total) return;
  loadingMore.value = true;
  try {
    const page = await api(`events?queryId=${source.queryId}&offset=${offset}`);
    if (revision === regionRevision && source === browsing.value) mapPage.value = { ...page, offset };
  } catch (e) {
    if (revision === regionRevision && source === browsing.value && e.name !== "AbortError") error.value = e.message;
  } finally {
    if (revision === regionRevision && source === browsing.value) loadingMore.value = false;
  }
}
const rollbackBounds = computed(() => {
  if (bounds.value) return bounds.value;
  const rows = events.value.filter(
    (e) =>
      selectedIds.value?.includes(e.id) ||
      chestSelection.value.some((p) => p.groupId === e.groupId),
  );
  return rows.length ? unionBounds(rows) : null;
});
const mapView = computed(
  () =>
    mapData.value && {
      ...mapData.value,
      marks:
        query.value?.world === mapData.value.world ? query.value.marks : [],
      occupied: query.value?.world === mapData.value.world ? query.value.occupied : null,
      markSize: query.value?.world === mapData.value.world ? query.value?.markSize : null,
    },
);
let controller = new AbortController();
let selectionRevision = 0;
let queryTimer;
const queryPending = ref(false);
const queryPanel = ref(null);
const queryTools = computed(() => ({
  world: useWorldReview.value, filters: filters.value, players: players.value, blocks: runtimeBlocks.value, tags: activeTags.value,
  ready: loaded.value, busy: busy.value || running.value, running: running.value,
  metadataLoading: metadataLoading.value, mapLoading: mapLoading.value,
  mapTitle: mapData.value?.map ? `底图 ${date(mapData.value.map.started)}，点击重新采集` : '采集世界地图',
}));
const queryEvents = {
  change: changeFilters, domain: changeDomain, reset: resetFilters, remove: removeTag,
  submit, map: () => loadMap(true), catalog: load,
};
const worldMismatch = computed(() => !!(mapData.value?.world && query.value?.world && query.value.world !== mapData.value.world));
const worldBlock = computed(() => {
  if (worldMismatch.value) return "地图与记录属于不同世界，请刷新地图和记录";
  if (running.value) return "正在执行回档，请等待任务完成";
  if (busy.value || dirty.value || queryPending.value || loadingMore.value) return "正在更新数据，请稍候";
  if (!status.value?.healthy) return "回档已锁定，请查看设置与诊断";
  return "";
});
const previewContext = ref("");
const previewing = ref(false);
const previewError = ref("");
const partIndex = ref(0);
const areaReview = ref(null);
function showPartitions(reason) {
  const data = region.value;
  const parts = partitionArea(data.area, data.marks || [], data.markSize);
  partIndex.value = 0;
  partitions.value = { parts, reason, total: data.total, changes: data.changes };
  previewError.value = "";
  error.value = "";
}
function previewPart() {
  const part = partitions.value?.parts[partIndex.value];
  if (!part || worldBlock.value) return;
  partitions.value = null;
  areaReview.value?.previewArea(part.bounds);
}

const filterKey = () => JSON.stringify({ ...filters.value, search: "" });
function clearScheduledQuery() {
  clearTimeout(queryTimer);
  queryTimer = undefined;
  queryPending.value = false;
}
function scheduleQuery() {
  clearTimeout(queryTimer);
  if (!loaded.value || busy.value || running.value) return;
  queryTimer = setTimeout(submit, 180);
}
function changeFilters(value) {
  if (value.accountMode !== "include" || value.accounts.length !== 1 || value.accounts[0] !== isolatedAccount)
    isolatedAccount = null;
  const previous = filterKey();
  filters.value = value;
  if (previous === filterKey()) return;
  selectionRevision++;
  plan.value = null;
  confirmItems.value = false;
  forces.value = {};
  selectedConflict.value = null;
  queryPending.value = true;
  scheduleQuery();
}
watch([loaded, running, busy], () => {
  if (queryPending.value) scheduleQuery();
});
const canRollback = computed(() => host.canFeature("history:rollback"));
const canBrowse = computed(
  () => host.canFeature("history:browse") || host.canFeature("history:manage") || canRollback.value,
);
const canManage = computed(() => host.canFeature("history:manage"));
const settingsSection = ref("storage");
const settingsOpen = ref(false), settingsPanel = ref(null), settingsButton = ref(null);
const retrying = ref(false), retryMessage = ref("");
async function openSettings(section) {
  settingsSection.value = section === "diagnostics" || !status.value?.retention ? "diagnostics" : "storage";
  settingsOpen.value = true;
  await nextTick();
  settingsPanel.value?.focus();
}
function closeSettings() {
  settingsOpen.value = false;
  settingsButton.value?.focus();
}
function panelKeys(event) {
  if (event.key === "Escape") { event.preventDefault(); closeSettings(); }
  if (event.key !== "Tab") return;
  const items = [...settingsPanel.value.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex="0"]')];
  const visible = items.filter(item => item.getClientRects().length);
  const first = visible[0], last = visible[visible.length-1];
  if (event.shiftKey && (document.activeElement === first || document.activeElement === settingsPanel.value)) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && (document.activeElement === last || document.activeElement === settingsPanel.value)) { event.preventDefault(); first?.focus(); }
}
async function refreshStatus(retry = canManage.value && !!status.value?.auditRecovery && (status.value?.healthy === false || !!status.value?.currentError || !!status.value?.lastProbeError || !!status.value?.retention?.error)) {
  if (retrying.value || !canBrowse.value || (retry && !canManage.value)) return;
  const signal = controller.signal;
  retrying.value = true; retryMessage.value = "";
  try {
    let retryFailure = "";
    if (retry) {
      if (!status.value?.auditRecovery) throw new Error("请先将游戏服 History.dll 更新至 2.7.2 后刷新恢复");
      const result = await wait(await api("retry", { method: "POST", json: {} }));
      if (!canManage.value) return;
      if (result.state !== "completed") retryFailure = result.error || "重新检测失败";
      else retryMessage.value = result.result?.message || "刷新恢复成功，已恢复正常使用。";
    }
    const latest = await api("status");
    status.value = latest;
    if (retryFailure) throw new Error(retryFailure);
    if (retry) {
      if (!latest.healthy || latest.currentError || latest.lastProbeError) throw new Error(latest.currentError || latest.lastProbeError || "恢复后又发生故障，请根据错误原因处理后重试");
      plan.value = null; forces.value = {}; operation.value = null; error.value = ""; notice.value = "";
    }
    if (!retry) retryMessage.value = "状态已刷新";
  } catch (e) {
    if (!signal.aborted && (!retry || canManage.value) && e.name !== "AbortError") retryMessage.value = e.message;
  } finally { if (!signal.aborted) retrying.value = false; }
}
const retentionDays = ref(10), maxDatabaseSizeMB = ref(1024), retentionSaving = ref(false), retentionMessage = ref("");
watch(() => status.value?.retention?.retentionDays, (days) => {
  if (Number.isInteger(days)) retentionDays.value = days;
});
watch(() => status.value?.retention?.maxDatabaseSizeMB, (size) => {
  if (Number.isInteger(size)) maxDatabaseSizeMB.value = size;
});
const chestDays = ref(30), chestLimit = ref(128), pruneDomain = ref("");
const splitStorage = computed(() => !!status.value?.retention?.chest);
const presets = [["节省空间", 128, 64], ["推荐配置", 384, 128], ["大型服务器", 768, 256]];
watch(() => status.value?.retention?.chest?.retentionDays, days => {
  if (Number.isInteger(days)) chestDays.value = days;
});
watch(() => status.value?.retention?.chest?.maxDatabaseSizeMB, size => {
  if (Number.isInteger(size)) chestLimit.value = size;
});
async function pruneExpired(domain) {
  if (!canManage.value || retentionSaving.value || !splitStorage.value || pruneDomain.value !== domain) return;
  const current = status.value.retention;
  const days = (domain === "map" ? current : current.chest).retentionDays;
  const signal = controller.signal;
  retentionSaving.value = true;
  pruneDomain.value = "";
  try {
    const task = await wait(await api("retention/prune", { method: "POST", json: { domain, days, confirm: true } }));
    if (task.state !== "completed") throw new Error(task.error || "清理未完成");
    retentionMessage.value = "已清理 " + task.result.deleted + " 条过期记录";
    await refreshStatus(false);
  } catch (e) {
    if (!signal.aborted) retentionMessage.value = e.message;
  } finally {
    if (!signal.aborted) retentionSaving.value = false;
  }
}
async function saveRetention() {
  if (!canManage.value || retentionSaving.value) return;
  const days = Number(retentionDays.value);
  retentionMessage.value = "";
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    retentionMessage.value = "请输入 1 至 3650 天的整数";
    return;
  }
  const size = Number(maxDatabaseSizeMB.value);
  if (!Number.isInteger(size) || size < 1 || size > 1048576) {
    retentionMessage.value = "请输入 1 至 1048576 MB 的整数";
    return;
  }
  const signal = controller.signal;
  retentionSaving.value = true;
  try {
    const json = { retentionDays: days, maxDatabaseSizeMB: size };
    if (splitStorage.value) {
      const d = Number(chestDays.value), m = Number(chestLimit.value);
      if (!Number.isInteger(d) || d < 1 || d > 3650 || !Number.isInteger(m) || m < 1 || m > 1048576)
        throw new Error("箱子保留天数须为 1 至 3650 的整数，容量须为 1 至 1048576 MB 的整数");
      json.chest = { retentionDays: d, maxDatabaseSizeMB: m };
    }
    pruneDomain.value = "";
    const saved = await api("retention/set", { method: "POST", json });
    if (json.chest && !saved.chest) throw new Error("请检查面板和游戏服的 History 版本并刷新");
    if (!canManage.value) return;
    status.value = { ...status.value, retention: saved };
    retentionMessage.value = "已保存，超期或容量超限记录将由后台自动清理";
  } catch (e) {
    if (!signal.aborted && e.name !== "AbortError") retentionMessage.value = e.message;
  } finally {
    if (!signal.aborted) retentionSaving.value = false;
  }
}
const waitingForGame = computed(() => status.value?.tickAgeMs > 5000);
const healthLabel = computed(() => {
  const value = status.value;
  if (!value) return "连接中";
  if (value.currentError) return "本次审计故障";
  if (value.lastProbeError) return "写入检测失败";
  if (!value.healthy) return value.auditGap?.loadedAtStartup ? "旧缺口 · 回退锁定" : "审计缺口 · 回退锁定";
  if (value.stopped || value.writerAlive === false) return "写入线程已停止";
  if (host.exercise) return "隔离演练";
  if (host.previewTime) return "离线回放";
  return waitingForGame.value ? "等待游戏服更新" : "正在记录";
});
const auditMessage = computed(() => {
  const value = status.value;
  if (!value?.error) return "";
  const saved = /^(\d{10,16}):\s*([\s\S]*)$/.exec(value.error);
  const timestamp = value.auditGap?.detectedAt ?? (saved ? Number(saved[1]) : null);
  const when = timestamp && Number.isFinite(new Date(timestamp).getTime()) ? `（${date(timestamp)}）` : "";
  const reason = value.auditGap?.reason || saved?.[2] || value.error;
  const origin = value.auditGap?.loadedAtStartup ? "重启载入的历史审计缺口" : "审计缺口记录";
  return `${origin}${when}：${reason.replace(/[。.]$/, "")}。此记录不代表当前队列仍然已满。历史回退保持锁定，记录查询可以继续使用。`;
});
const writerLabel = computed(() => {
  const value = status.value;
  if (value?.stopped || value?.writerAlive === false) return "已停止";
  return ({ idle: "空闲", capture: "提交记录", control: "处理任务", stopped: "已停止" })[value?.writerActivity] || "未提供诊断";
});
const itemName = (row) =>
  dictionary.value[row.item]?.chinese || row.name || `物品 ${row.item}`;
const chosen = computed(
  () => plan.value?.conflicts.filter((c) => forces.value[c.id]).length || 0,
);
const readyCount = computed(() =>
  plan.value
    ? plan.value.units.filter(
        (u) => !u.conflictId || forces.value[u.conflictId],
      ).length
    : 0,
);
const selectedConflict = shallowRef(null);
function chooseForce(c, checked) {
  if (!c.canForce || busy.value || running.value || dirty.value) return;
  if (!checked) delete forces.value[c.id];
  else if (chosen.value < 512) forces.value[c.id] = c.version;
}
const comparison = ref(null);
async function api(path, options = {}) {
  const signal = controller.signal;
  signal.throwIfAborted();
  const result = await host.api(`/api/history/${path}`, { ...options, signal });
  signal.throwIfAborted();
  return result;
}
async function wait(ticket, track = false, endpoint = "task") {
  const signal = controller.signal;
  let lastProbe = Date.now();
  for (;;) {
    signal.throwIfAborted();
    const result = await api(
      `${endpoint}?taskId=${encodeURIComponent(ticket.taskId)}`,
    );
    if (track) {
      progress.value = `${result.done || 0} / ${result.total || 0}`;
      if (running.value) operation.value = { ...result, taskId: ticket.taskId };
    }
    if (!["queued", "running", "prepared"].includes(result.state))
      return result;
    if (Date.now() - lastProbe > 5000) {
      status.value = await api("status");
      lastProbe = Date.now();
    }
    await new Promise((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(new DOMException("已取消", "AbortError"));
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      }, 500);
      signal.addEventListener("abort", abort, { once: true });
    });
  }
}
function result(job) {
  if (job.state !== "completed")
    throw new Error(job.error || `任务状态：${job.state}`);
  return job.result;
}
async function attempt(fn) {
  error.value = "";
  try {
    await fn();
  } catch (e) {
    if (e.name !== "AbortError") error.value = e.message;
  }
}
async function loadMap(refresh = false) {
  refresh = refresh === true;
  if (mapLoading.value || (mapData.value && !refresh)) return;
  const signal = controller.signal;
  mapLoading.value = true;
  mapError.value = "";
  try {
    const ticket = await api(refresh ? "map?refresh=1" : "map");
    const data =
      ticket.state === "completed"
        ? ticket.result
        : result(await wait(ticket, false, "map-task"));
    signal.throwIfAborted();
    mapData.value = bindMap(data, signal);
  } catch (e) {
    if (e.name !== "AbortError") mapError.value = e.message;
  } finally {
    if (!signal.aborted) mapLoading.value = false;
  }
}
let mapRecovery;
function bindMap(data, signal) {
  return attachMapChunks(
    data,
    async (path, options = {}) => {
      signal.throwIfAborted();
      try {
        const value = await host.api(`/api/history/${path}`, {
          signal: options.signal || signal,
        });
        signal.throwIfAborted();
        return value;
      } catch (e) {
        signal.throwIfAborted();
        if (
          !data.snapshot?.live ||
          ![404, 409].includes(e.status) ||
          !/地图已过期|地图任务不存在|世界已经切换/.test(e.message)
        )
          throw e;
        // Renew once for the whole page. Keep the current image and camera until
        // the new descriptor replaces it; obsolete consumers then abort normally.
        if (mapData.value?.mapId === data.mapId) {
          if (!mapRecovery) {
            const renewal = loadMap(true);
            mapRecovery = renewal;
            void renewal.finally(() => {
              if (mapRecovery === renewal) mapRecovery = null;
            });
          }
          await mapRecovery;
        }
        signal.throwIfAborted();
        if (mapData.value?.mapId === data.mapId) throw e;
        throw new DOMException("地图会话已更新", "AbortError");
      }
    },
    signal,
  );
}
async function load() {
  if (metadataLoading.value) return;
  const signal = controller.signal;
  metadataLoading.value = true;
  loaded.value = false;
  await attempt(async () => {
    status.value = await api("status");
    await Promise.all([
      (async () => {
        players.value = result(await wait(await api("players")));
      })(),
      (async () => {
        catalog.value = result(await wait(await api("catalog"))).rows;
      })(),
    ]);
    if (!query.value) queryPending.value = true;
    loaded.value = true;
  });
  if (!signal.aborted) metadataLoading.value = false;
}
// A new server, token or permission context invalidates every late response.
watch(
  () => [host.state.serverId, host.state.token, canBrowse.value],
  () => {
    clearScheduledQuery();
    controller.abort();
    controller = new AbortController();
    players.value = [];
    catalog.value = [];
    query.value = null;
    mapData.value = null;
    chestPlace.value = null;
    mapLoading.value = false;
    mapError.value = "";
    events.value = [];
    plan.value = null;
    forces.value = {};
    bounds.value = null;
    operation.value = null;
    error.value = "";
    notice.value = "";
    status.value = null;
    retentionDays.value = 10;
    maxDatabaseSizeMB.value = 1024;
    chestDays.value = 30; chestLimit.value = 128; pruneDomain.value = "";
    retentionSaving.value = false;
    retentionMessage.value = "";
    settingsOpen.value = false;
    retrying.value = false;
    retryMessage.value = "";
    loaded.value = false;
    metadataLoading.value = false;
    loadingMore.value = false;
    current.value = null;
    selectedIds.value = null;
    chestSelection.value = [];
    isolatedAccount = null;
    filters.value = defaults();
    appliedFilters.value = null;
    focus.value = null;
    next.value = null;
    previewError.value = "";
    previewing.value = false;
    running.value = false;
    busy.value = false;
    if (host.state.serverId && host.state.token && canBrowse.value) {
      load();
      loadMap();
    }
  },
  { immediate: true },
);
watch(canRollback, (allowed) => {
  if (!allowed) {
    clearRegion();
    clearScheduledQuery();
    controller.abort();
    controller = new AbortController();
    retentionSaving.value = false;
    retrying.value = false;
    retryMessage.value = "";
    plan.value = null;
    forces.value = {};
    operation.value = null;
    busy.value = false;
    previewing.value = false;
    running.value = false;
    metadataLoading.value = false;
    mapLoading.value = false;
    if (canBrowse.value) {
      if (!loaded.value) load();
      if (!mapData.value) loadMap();
      else mapData.value = bindMap(mapData.value, controller.signal);
    }
  }
});
watch(canManage, (allowed) => { if (!allowed) { retryMessage.value = ""; pruneDomain.value = ""; } });
watch(settingsOpen, open => { if (!open) pruneDomain.value = ""; });
onUnmounted(() => {
  clearScheduledQuery();
  controller.abort();
});
fetch("/plugins/data-items/client/ID.json")
  .then((r) => (r.ok ? r.json() : {}))
  .then((r) => {
    dictionary.value = r.dict || r;
  })
  .catch(() => {});
async function submit() {
  clearTimeout(queryTimer);
  if (busy.value || running.value || !loaded.value) {
    queryPending.value = true;
    return;
  }
  queryPending.value = false;
  const submittedKey = filterKey();
  const originalWorld = query.value?.world;
  // A time/player change reopens the whole investigation, never the last
  // individual edit inspected inside it. Domain/server changes reset query.
  const keepArea = useWorldReview.value && query.value?.markSize && !worldMismatch.value
    ? region.value?.area || ((regionPending.value || regionError.value) && bounds.value)
    : null;
  const signal = controller.signal;
  busy.value = true;
  await attempt(async () => {
    const snapshot = JSON.parse(JSON.stringify(filters.value));
    const now = host.previewTime ?? Date.now(),
      midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    const start =
        snapshot.time === "custom"
          ? new Date(snapshot.from).getTime()
          : snapshot.time === "today"
            ? midnight.getTime()
            : now - ({ "5m": 300000, "15m": 900000, "30m": 1800000, hour: 3600000, "3h": 10800000, "6h": 21600000, day: 86400000, week: 604800000 }[snapshot.time] || 3600000),
      end = snapshot.time === "custom" ? new Date(snapshot.to).getTime() : now;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end)
      throw new Error("请选择有效时间范围");
    plan.value = null;
    forces.value = {};
    if (keepArea) {
      areaReview.value?.returnToArea();
      clearRegion();
      select(keepArea);
      regionPending.value = true;
    } else {
      bounds.value = null;
      query.value = null;
    }
    focus.value = null;
    events.value = [];
    operation.value = null;
    current.value = null;
    selectedIds.value = null;
    chestSelection.value = [];
    next.value = null;
    loadingMore.value = false;
    const data = result(
      await wait(
        await api("query", {
          method: "POST",
          json: {
            domain: snapshot.domain,
            items:
              snapshot.domain === "chest"
                ? snapshot.blocks.map((key) => Number(key.split(":")[1]))
                : [],
            itemMode: snapshot.blockMode,
            accounts: snapshot.accounts,
            from: start,
            to: end,
            blocks: (snapshot.domain === "chest" ? [] : snapshot.blocks).map(
              (key) => {
                const row = runtimeBlocks.value.find((r) => r.key === key);
                if (!row) throw new Error("方块目录已变化，请重新选择");
                return row.tile >= 0
                  ? { tile: row.tile, style: row.style }
                  : { wall: row.wall };
              },
            ),
            actions: snapshot.actions,
            accountMode: snapshot.accountMode,
            blockMode: snapshot.blockMode,
            actionMode: snapshot.actionMode,
            match: snapshot.match,
            ignoreWorld:
              snapshot.domain === "map" && snapshot.ignoreWorld !== false,
          },
        }),
        true,
      ),
    );
    if (submittedKey !== filterKey()) return;
    const chest = snapshot.domain === "chest";
    if (chest && originalWorld && data.world !== originalWorld) chestPlace.value = null;
    const scoped = chest ? await chestQueryAt(data, chestPlace.value) : data;
    if (submittedKey !== filterKey()) return;
    const resume = keepArea && regionPending.value && data.world === originalWorld && data.markSize &&
      (!mapData.value?.world || data.world === mapData.value.world);
    query.value = scoped;
    if (resume) selectWorldSelection({ bounds: keepArea, area: true, resume: true });
    else if (keepArea) {
      select(null);
      leaveInvestigation();
    }
    events.value = [...scoped.events.rows];
    next.value = scoped.events.next;
    appliedFilters.value = JSON.stringify({ ...snapshot, search: "" });
    if (events.value.length) current.value = events.value[0];
    notice.value =
      filters.value.domain === "chest"
        ? `找到 ${data.total} 组箱子记录，共 ${data.editTotal ?? data.total} 次操作。已更新地图标记。`
        : `找到 ${data.total} 次编辑。已更新地图标记，底图保持进入页面时的状态。`;
  });
  if (!signal.aborted) {
    if (keepArea && regionPending.value && error.value) {
      regionPending.value = false;
      regionError.value = error.value;
    }
    busy.value = false;
    if (queryPending.value) scheduleQuery();
  }
}
function select(value) {
  if (running.value) return;
  selectionRevision++;
  previewError.value = "";
  bounds.value = value;
  plan.value = null;
  confirmItems.value = false;
  forces.value = {};
  selectedConflict.value = null;
  selectedIds.value = null;
  chestSelection.value = [];
}
function selectWorldSelection(value) {
  if (running.value) return;
  select(value?.bounds || null);
  if (value?.inspectOnly) return;
  if (value?.eventIds?.length) {
    if (regionPending.value || regionError.value) clearRegion();
    setRecords(value.eventIds);
    return;
  }
  if (!value?.area) {
    if (!value) leaveInvestigation();
    if (region.value || regionPending.value || regionError.value) clearRegion();
    return;
  }
  clearRegion();
  const original = query.value, revision = regionRevision;
  if (!original?.markSize || worldMismatch.value) {
    if (!original?.markSize) error.value = "请更新 History 至 2.9.0 后再框选，旧版仅提供单页数据";
    regionError.value = "需配套 History 2.9.0 及同一世界的查询，请刷新";
    return;
  }
  regionPending.value = true;
  regionTimer = setTimeout(async () => {
    try {
      const ticket = await api("area", { method: "POST", json: { queryId: original.queryId, bounds: value.bounds } });
      if (revision !== regionRevision) return;
      const data = result(await wait(ticket));
      if (revision !== regionRevision) return;
      if (data.world !== original.world || data.upper !== original.upper ||
          !["x", "y", "width", "height"].every(k => data.area?.[k] === value.bounds[k]))
        throw new Error("选区结果与原查询不一致，请重新查询");
      region.value = data;
    } catch (e) {
      if (revision === regionRevision && e.name !== "AbortError") regionError.value = e.message;
    } finally {
      if (revision === regionRevision) regionPending.value = false;
    }
    if (revision === regionRevision && value.preview && region.value?.total)
      await preview();
  }, value.resume ? 0 : 100);
}
// Only discard the read-only preview ticket. Never cancel the applied
// rollback task whose ID is needed to generate a subsequent undo.
const previewTickets = new WeakMap();
async function readPreview(ticket) {
  const data = result(await wait(ticket));
  previewTickets.set(data, ticket.taskId);
  return data;
}
function discardPreview(data) {
  const taskId = previewTickets.get(data);
  if (taskId) api("cancel", { method:"POST", json:{taskId} }).catch(() => {});
}
function closePreview() {
  if (running.value) return;
  discardPreview(plan.value);
  plan.value = null;
  selectedConflict.value = null;
  forces.value = {};
}
async function preview() {
  if (
    !canRollback.value ||
    !rollbackBounds.value ||
    (useChestReview.value && !chestSelection.value.length) ||
    (useWorldReview.value && (worldBlock.value || (!areaSelection.value && !selectedIds.value?.length))) ||
    (areaSelection.value && !region.value.total) ||
    busy.value ||
    running.value ||
    dirty.value ||
    (needsItemConfirmation.value && !confirmItems.value)
  )
    return;
  const signal = controller.signal,
    revision = selectionRevision;
  previewError.value = "";
  if (areaSelection.value) {
    const data = region.value;
    const b = bounds.value;
    if (data.total > 8192 || data.changes > 32768 || b.width * b.height > 1000000 ||
        data.marks?.length > 4096) {
      showPartitions("超出单次上限，请缩小范围");
      return;
    }
  }
  previewing.value = true;
  busy.value = true;
  await attempt(async () => {
    const data = await readPreview(
        await api("preview", {
          method: "POST",
          json: {
            queryId: region.value?.queryId || query.value.queryId,
            bounds: rollbackBounds.value,
            ...(chestSelection.value.length
              ? chestPayload()
              : selectedIds.value
                ? filters.value.domain === "chest" && events.value
                    .filter((e) => selectedIds.value.includes(e.id))
                    .every((e) => e.groupId)
                  ? { groupIds: selectedIds.value }
                  : { eventIds: selectedIds.value }
                : {}),
          },
        }),
    );
    if (revision !== selectionRevision || (useWorldReview.value && worldMismatch.value)) {
      discardPreview(data);
      return;
    }
    const ids = new Set(selectedIds.value);
    const actors = [...new Set(mapRows.value.filter(r => ids.has(r.id)).map(r => r.player || "世界变化"))];
    previewContext.value = areaSelection.value
      ? investigation.value
      : useWorldReview.value
        ? actors.slice(0,3).join("、") + (actors.length>3 ? " 等 "+actors.length+" 位" : "") + " · " + ids.size + " 条记录"
        : "";
    if (useChestReview.value) {
      const groups = new Set(chestSelection.value.map(p => p.groupId));
      const players = [...new Set(events.value.filter(e => groups.has(e.groupId)).map(e => e.player || "未知来源"))];
      previewContext.value = players.slice(0, 3).join("、") +
        (players.length > 3 ? " 等 " + players.length + " 位" : "") + " · " + chestSelection.value.length + " 条已选修改";
    }
    plan.value = data;
    forces.value = {};
    selectedConflict.value = data.conflicts[0] || null;
    if (!useWorldReview.value && !useChestReview.value) setTimeout(
      () =>
        document
          .querySelector(".history-page .preview")
          ?.scrollIntoView?.({ block: "start", behavior: "smooth" }),
      0,
    );
  });
  if (!signal.aborted) {
    busy.value = false;
    if (revision === selectionRevision) {
      previewError.value = error.value;
      if (areaSelection.value && /超过|选中记录过多|一次回退最多|选区无效或过大/.test(error.value)) {
        showPartitions(error.value);
      }
    }
    previewing.value = false;
  }
}
function allForces(event) {
  forces.value = event.target.checked
    ? Object.fromEntries(
        plan.value.conflicts
          .filter((c) => c.canForce)
          .map((c) => [c.id, c.version]),
      )
    : {};
}
const chestDemo = computed(() => !!(host.previewOnly && host.simulateChest && useChestReview.value && plan.value?.id === "sample-only"));
async function simulateChest() {
  if (!chestDemo.value || !canRollback.value || host.chestDemoState.restored || !confirmItems.value ||
    !readyCount.value || busy.value || running.value || dirty.value) return;
  await attempt(async () => {
    host.simulateChest();
    closePreview();
    filters.value = defaults("chest");
    await submit();
  });
}
async function execute() {
  if (
    !canRollback.value ||
    host.previewOnly || !readyCount.value ||
    (useWorldReview.value && !!worldBlock.value) ||
    running.value ||
    busy.value ||
    dirty.value ||
    (needsItemConfirmation.value && !confirmItems.value)
  )
    return;
  const signal = controller.signal;
  running.value = true;
  operation.value = null;
  const requestId = randomId().replaceAll("-", "");
  await attempt(async () => {
    const ticket = await api("execute", {
      method: "POST",
      json: {
        planId: plan.value.id,
        force: forces.value,
        requestId,
        confirmItems: confirmItems.value,
      },
    });
    operation.value = { taskId: ticket.taskId, state: "queued" };
    const changedCells = plannedCellCount.value;
    const job = await wait(ticket, true);
    operation.value = { ...job, taskId: ticket.taskId };
    plan.value = null;
    forces.value = {};
    notice.value = `回退状态：${stateName(job.state)}；已执行 ${job.result?.applied ?? job.done ?? 0} 组。${job.error || ""}`;
    if (useChestReview.value && job.result?.applied) chestSelection.value = [];
    if (job.result?.bounds) focus.value = job.result.bounds;
    if (useWorldReview.value && job.result?.applied) {
      await loadMap(true);
      if (host.exercise && job.state === "completed") notice.value =
        "演练回档完成 · 已修改 " + changedCells + " 格";
    }
  });
  if (!signal.aborted) running.value = false;
}
async function cancel() {
  if (!canRollback.value || !operation.value) return;
  await attempt(async () => {
    await api("cancel", {
      method: "POST",
      json: { taskId: operation.value.taskId },
    });
    notice.value = "已请求取消，当前组完成后停止后续执行";
  });
}
async function undo() {
  if (!canRollback.value || busy.value || running.value) return;
  const signal = controller.signal;
  busy.value = true;
  await attempt(async () => {
    plan.value = await readPreview(await api("undo", {
      method: "POST", json: { taskId: operation.value.taskId },
    }));
    forces.value = {};
    selectedConflict.value = plan.value.conflicts[0] || null;
    previewContext.value = "撤销上一次回档";
    notice.value =
      "已生成撤销预览，请检查冲突后执行。地图保持进入页面时的图像。";
  });
  if (!signal.aborted) busy.value = false;
}
async function more() {
  if (loadingMore.value || next.value === null || !query.value) return;
  const signal = controller.signal,
    queryId = query.value.queryId;
  loadingMore.value = true;
  await attempt(async () => {
    const page = await api(
      `events?queryId=${query.value.queryId}&offset=${next.value}`,
    );
    if (query.value?.queryId !== queryId) return;
    events.value.push(...page.rows);
    next.value = page.next;
  });
  if (!signal.aborted && query.value?.queryId === queryId)
    loadingMore.value = false;
}
function stateName(state) {
  return (
    {
      completed: "完成",
      failed: "失败",
      conflict: "遇到新冲突，已停止",
      cancelled: "已取消",
      "needs-review": "需要人工检查",
    }[state] || state
  );
}
function date(value) {
  return new Date(value).toLocaleString();
}
function look(event, selectRecord = true) {
  if (running.value) return;
  current.value = event;
  focus.value = { ...event.bounds, cells: event.cells };
  if (selectRecord) {
    setRecords([event.id]);
  }
}
function readSlot(raw) {
  if (!raw || raw === "0") return { type:0, stack:0, prefix:0 };
  const v = JSON.parse(raw);
  return { type:v.Type, stack:v.Stack, prefix:v.Prefix || 0 };
}
// Use the server's current state and accepted units, including any forced
// conflicts. Recompute the affected slots and net impact together.
const chestRestores = computed(() => {
  const rows = [];
  if (plan.value?.domain !== "chest") return rows;
  for (const unit of plan.value.units) {
    if (unit.conflictId && !forces.value[unit.conflictId]) continue;
    for (const {before, after} of unit.changes) {
      const {x, y} = before;
      const current = unit.observed?.find(s => s.x === x && s.y === y)?.fields || before.fields;
      for (const [field, target] of Object.entries(after.fields)) {
        if (!field.startsWith("slot:") || before.fields[field] === target) continue;
        rows.push({x, y, slot:Number(field.slice(5)), now:readSlot(current[field]), target:readSlot(target)});
      }
    }
  }
  return rows;
});
const itemImpact = computed(() => {
  const sums = new Map();
  for (const row of chestRestores.value) {
    for (const [item, sign] of [[row.now,-1],[row.target,1]]) {
      if (!item.type) continue;
      const key = `${item.type}:${item.prefix}`;
      if (!sums.has(key)) sums.set(key, { type:item.type, prefix:item.prefix, count:0 });
      sums.get(key).count += sign * item.stack;
    }
  }
  return [...sums.values()].filter(i => i.count);
});
const needsItemConfirmation = computed(() => chestRestores.value.length > 0);
watch(
  [plan, () => Object.keys(forces.value)],
  () => { confirmItems.value = false; },
);
function slotState(c) {
  return Object.entries(c?.fields || {})
    .filter(([k]) => k.startsWith("slot:"))
    .map(([key, value]) => ({
      slot: Number(key.slice(5)),
      item: readSlot(value),
    }));
}
function conflictBlock(c) {
  return describeBlock(
    catalog.value,
    dictionary.value,
    c?.fields?.active === "1" ? Number(c.fields.type) : -1,
    Number(c?.fields?.style || 0),
    Number(c?.fields?.wall || 0),
  );
}
const fieldNames = {
  name: "箱名",
  capacity: "箱子容量",
  shape: "箱子结构/锁",
  container: "箱子实例",
  exists: "箱子存在",
  active: "存在方块",
  type: "方块 ID",
  wall: "墙 ID",
  frameX: "横帧",
  frameY: "纵帧",
  style: "家具样式",
  object: "物体范围",
  paint: "涂色",
  wallPaint: "墙涂色",
  slope: "斜坡",
  half: "半砖",
  red: "红线",
  blue: "蓝线",
  green: "绿线",
  yellow: "黄线",
  actuator: "制动器",
  inactive: "虚化",
  liquid: "液体量",
  liquidType: "液体种类",
  invisible: "隐形",
  bright: "发光",
  wallInvisible: "墙隐形",
  wallBright: "墙发光",
  chest: "箱子内容",
  sign: "告示牌文字",
  entity: "实体数据",
};
const planChanges = computed(() =>
  useWorldReview.value && plan.value ? rollbackRows(plan.value, forces.value) : [],
);
const plannedCellCount = computed(() => planChanges.value.filter(c => !c.skipped).length);
function stateAt(rows, cell) {
  return rows?.find((c) => c.x === cell.x && c.y === cell.y);
}
function differences(cell) {
  const before = stateAt(selectedConflict.value?.expected, cell)?.fields || {};
  return (
    [...new Set([...Object.keys(before), ...Object.keys(cell.fields)])]
      .filter((k) => (before[k] || "0") !== (cell.fields[k] || "0"))
      .map(
        (k) =>
          fieldNames[k] ||
          (k.startsWith("slot:") ? `槽 ${Number(k.slice(5)) + 1}` : k),
      )
      .join("、") || "状态相同，存在后续编辑记录"
  );
}
</script>
<template>
  <div
    class="history-page hd-gallery hc-production ha-production"
    :class="{
      'chest-review-page': useChestReview,
      'world-review-page': useWorldReview,
    }"
  >
    <header class="hd-gallery-head">
      <div>
        <h2>
          {{ filters.domain === "chest" ? "箱子操作历史" : "地图编辑历史" }}
        </h2>
        <div class="hd-tags" aria-label="日志类型">
          <button
            type="button"
            :disabled="busy || running"
            :aria-pressed="filters.domain === 'map'"
            @click="changeDomain('map')"
          >
            <HistoryIcon name="map" />地图编辑</button
          ><button
            type="button"
            :disabled="busy || running"
            :aria-pressed="filters.domain === 'chest'"
            @click="changeDomain('chest')"
          >
            <HistoryIcon name="chest" />箱子日志
          </button>
        </div>
      </div>
      <HistoryFilters ref="queryPanel" v-bind="queryTools" v-on="queryEvents" />
      <div class="hc-header-actions">
        <button ref="settingsButton" type="button" aria-label="设置与诊断" title="设置与诊断" aria-haspopup="dialog" :aria-expanded="settingsOpen" @click="openSettings"><HistoryIcon name="settings" /><span>设置与诊断</span></button>
        <span class="health" :class="{ bad: status && (!status.healthy || status.lastProbeError || status.stopped || status.writerAlive === false) }">{{ healthLabel }}</span>
      </div>
    </header>
    <div v-if="settingsOpen" class="history-settings-backdrop" @click.self="closeSettings">
      <section ref="settingsPanel" class="history-settings-panel" role="dialog" aria-modal="true" aria-labelledby="history-settings-title" tabindex="-1" @keydown="panelKeys">
        <header><h3 id="history-settings-title">历史设置与诊断</h3><button type="button" aria-label="关闭设置与诊断" @click="closeSettings">关闭</button></header>
        <nav class="settings-sections" aria-label="设置分类" v-if="status?.retention">
          <button type="button" :aria-pressed="settingsSection === 'storage'" @click="settingsSection = 'storage'">记录与存储</button>
          <button type="button" :aria-pressed="settingsSection === 'diagnostics'" @click="settingsSection = 'diagnostics'">运行诊断</button>
        </nav>
    <form v-if="status?.retention" v-show="settingsSection === 'storage'" class="history-retention" @submit.prevent="saveRetention">
      <div v-if="splitStorage && canManage" class="history-presets">
        <button type="button" v-for="[name, mapMB, boxMB] in presets" :key="name" :disabled="retentionSaving"
          @click="maxDatabaseSizeMB = mapMB; chestLimit = boxMB; retentionMessage = '容量预设尚未保存'">{{ name }}</button>
      </div>
      <strong v-if="splitStorage" class="storage-title">世界编辑</strong>
      <div class="history-setting-field">
        <label for="history-retention-days">记录自动清除时间</label>
        <div><input v-if="canManage" id="history-retention-days" v-model="retentionDays" type="number" min="1" max="3650" step="1" :disabled="retentionSaving" aria-label="记录保留天数" /><span v-else>{{ status.retention.retentionDays }}</span><span>天</span></div>
      </div>
      <div class="history-setting-field">
        <label for="history-max-database-size">数据库上限</label>
        <div><input v-if="canManage" id="history-max-database-size" v-model="maxDatabaseSizeMB" type="number" min="1" max="1048576" step="1" :disabled="retentionSaving" aria-label="数据库最大大小 MB" /><span v-else>{{ status.retention.maxDatabaseSizeMB ?? 1024 }}</span><span>MB</span></div>
        <small v-if="!splitStorage">1024 MB = 1 GB</small>
      </div>
      <span v-if="!splitStorage && status.retention.storage">当前主库 {{ (status.retention.storage.databaseBytes / 1048576).toFixed(1) }} MB</span>
      <template v-if="splitStorage">
        <strong class="storage-title">箱子记录</strong>
        <div class="history-setting-field">
          <label for="history-chest-days">记录自动清除时间</label>
          <div><input v-if="canManage" id="history-chest-days" v-model="chestDays" type="number" min="1" max="3650" step="1" :disabled="retentionSaving" aria-label="箱子保留天数" /><span v-else>{{ status.retention.chest.retentionDays }}</span> 天</div>
        </div>
        <div class="history-setting-field">
          <label for="history-chest-size">数据库上限</label>
          <div><input v-if="canManage" id="history-chest-size" v-model="chestLimit" type="number" min="1" max="1048576" step="1" :disabled="retentionSaving" aria-label="箱子数据库最大大小 MB" /><span v-else>{{ status.retention.chest.maxDatabaseSizeMB }}</span> MB</div>
        </div>
        <div class="storage-usage" v-for="[domain, name, info] in [['map', '地图', status.retention], ['chest', '箱子', status.retention.chest]]" :key="domain">
          <template v-if="info.storage">
            <span>{{ name }}已用 {{ (info.storage.usedBytes / 1048576).toFixed(1) }} / {{ info.maxDatabaseSizeMB }} MB</span>
            <progress :aria-label="name + '空间使用量'" :value="info.storage.usedBytes" :max="info.maxDatabaseSizeMB * 1048576"></progress>
            <details class="storage-details"><summary>空间明细</summary>
            <small>主文件 {{ (info.storage.databaseBytes / 1048576).toFixed(1) }} MB · 临时日志 {{ ((info.storage.journalBytes || 0) / 1048576).toFixed(1) }} MB</small>
            <small v-if="Number.isFinite(info.storage.recentPayloadBytes)">近 7 个 UTC 日新增正文 {{ (info.storage.recentPayloadBytes / 1048576).toFixed(2) }} MB</small>
            <small>{{ info.storage.oldestTime ? '最早记录 ' + date(info.storage.oldestTime) : '暂无记录' }} · 本次运行已按时间/容量清理 {{ info.deletedRecords || 0 }} / {{ info.capacityDeletedRecords || 0 }} 条</small></details>
          </template>
          <button type="button" v-if="canManage && pruneDomain !== domain" :disabled="retentionSaving" @click="pruneDomain = domain">清理{{ name }}过期记录</button>
          <div v-else-if="canManage" role="alert">
            将删除此服全部世界超过 {{ info.retentionDays }} 天的{{ name }}记录，按已保存设置执行，无法撤销。
            <button type="button" @click="pruneExpired(domain)">确认清理</button>
            <button type="button" @click="pruneDomain = ''">取消</button>
          </div>
        </div>
        <small>已设总上限 {{ status.retention.maxDatabaseSizeMB + status.retention.chest.maxDatabaseSizeMB }} MB。两库独立清理。已用空间达到 85% 时会提前清理至约 70%。降低上限或缩短天数可能提前删除记录，保存后生效。</small>
      </template>
      <button v-if="canManage" type="submit" :disabled="retentionSaving">{{ retentionSaving ? "保存中…" : "保存清理设置" }}</button>
      <details class="storage-details"><summary>自动清理规则</summary><small>世界自身编辑不入库。超期或接近上限时优先删除最旧记录；查询、回退和待复核证据受保护，空间不足会报错并锁定回退。数据库在后台收缩，迁移保留的旧库和临时日志单独占用空间。删除后无法恢复。</small></details>
      <span v-if="retentionMessage" role="status">{{ retentionMessage }}</span>
      <span v-if="status.retention.error" role="alert">自动清理失败：{{ status.retention.error }}</span>
    </form>
    <div v-show="settingsSection === 'diagnostics' || !status?.retention" class="history-diagnostics">
    <p v-if="auditMessage" class="message bad history-audit-gap" role="status">{{ auditMessage }}</p>
    <p v-if="status?.currentError" class="message bad history-current-fault" role="alert">
      本次运行的新故障<span v-if="status.currentFaultAt">（{{ date(status.currentFaultAt) }}）</span>：{{ status.currentError }}
    </p>
    <p v-if="status?.version" class="message history-runtime" role="status">
      游戏服 History.dll {{ status.version }} · 写入队列 {{ status.queued ?? "未知" }}<span v-if="status.queueCapacity"> / {{ status.queueCapacity }}</span>
      · 写入线程：{{ writerLabel }}<span v-if="Number.isInteger(status.writtenEvents)"> · 本次已提交 {{ status.writtenEvents }} 条</span>
      <span v-if="status.lastWriteCompletedAt"> · 最近完成写入：{{ date(status.lastWriteCompletedAt) }}</span>
    </p>

        <p v-if="status?.lastProbeAt" class="message history-last-probe" role="status">最近检测：{{ date(status.lastProbeAt) }} · {{ status.lastProbeError || "写入检测通过" }}</p>
        <div class="history-retry-actions">
          <button type="button" :disabled="retrying" @click="refreshStatus()">刷新状态</button>
          <button v-if="canManage && status?.auditRecovery" type="button" :disabled="retrying" @click="refreshStatus(true)">{{ retrying ? "恢复中…" : "刷新并恢复使用" }}</button>
        </div>
        <details class="storage-details"><summary>恢复说明</summary><p class="message">刷新恢复会重试空间清理并提交数据库写入。成功后清除异常提示并解除回退锁定，立即恢复正常使用；旧故障归档，已有记录保留，原预览需重新生成。若仍有写入错误，会显示实际原因。</p></details>
        <p v-if="!status?.auditRecovery" class="message">请将游戏服 History.dll 更新至 2.7.2，才能刷新清除异常并恢复使用。</p>
        <p v-if="retryMessage" class="message history-retry-result" role="status">{{ retryMessage }}</p>
    </div>
      </section>
    </div>
    <p v-if="error" class="message bad" role="alert">{{ error }}</p>
    <p v-if="mapError && mapData" class="message bad" role="alert">
      地图刷新失败：{{ mapError }}
    </p>
    <div v-if="auditMessage || status?.currentError || status?.lastProbeError || status?.retention?.error" class="history-health-summary" role="status">
      <span>{{ status?.currentError ? "当前审计写入发生故障" : status?.lastProbeError ? "数据库写入检测未通过" : status?.retention?.error ? "历史自动清理失败" : "存在历史审计缺口，回退已锁定" }}</span>
      <button type="button" @click="openSettings('diagnostics')">查看详情与重试</button>
    </div>
    <p v-if="waitingForGame" class="message" role="status">
      游戏服主循环已
      {{ Math.floor(status.tickAgeMs / 1000) }}
      秒未推进，地图和方块目录任务正在等待游戏服恢复。
    </p>
    <p v-else-if="metadataLoading" class="message" role="status">
      正在读取游戏服玩家和方块目录…
    </p>
    <p v-if="useWorldReview && worldMismatch" class="message bad" role="alert">{{ worldBlock }}</p>
    <p v-if="notice && ((!useWorldReview && !useChestReview) || operation)" class="message" role="status">
      {{ notice }}
    </p>
    <button v-if="useWorldReview && operation?.result?.canUndo && canRollback" class="history-undo"
      :disabled="busy || running" @click="undo">预览撤销本次回退</button>
    <div
      ref="workspace"
      class="hd-workspace"
      :style="{
        '--ha-height': workspaceHeight,
        '--ha-map-share': mapShare + '%',
      }"
    >
      <main class="hc-main">
        <p
          v-if="dirty || queryPending"
          class="message hc-pending"
          role="status"
        >
          筛选条件已更新，正在自动刷新记录和地图标记…
        </p>
        <div v-if="query && !useWorldReview && !useChestReview" class="hd-result-bar">
          <span
            ><strong>{{ query.total }}</strong
            >{{ filters.domain === "chest" ? "组箱子记录" : "次编辑" }}
            <small
              >· {{ query.editTotal ?? query.total }} 次操作 · 已加载
              {{ events.length }} {{ filters.domain === "chest" ? "组" : "条"
              }}{{
                bounds ? ` · 选区内已加载 ${visibleEvents.length} 条` : ""
              }}</small
            ></span
          ><small>{{
            filters.domain === "chest"
              ? `按玩家、箱子和日期分组 · 每 200 次操作分段`
              : "查询仅更新记录和地图标记"
          }}</small>
        </div>
        <p
          v-if="query && query.total === 0 && !busy && !bounds && !useChestReview"
          class="message hc-empty-query"
          role="status"
        >
          当前范围内没有记录，请调整时间或筛选条件。
          <button
            v-if="filters.time !== 'week'"
            type="button"
            @click="changeFilters({ ...filters, time: 'week' })"
          >
            查看近 7 天
          </button>
        </p>
        <WorldEditReview
          ref="areaReview"
          v-if="useWorldReview"
          :rows="worldMismatch ? [] : mapRows"
          :total="browsing?.total"
          :region="region"
          :query-id="query?.queryId"
          :landmark-hint="host.landmarkHint"
          :investigation="investigation"
          :blocks="runtimeBlocks"
          :locate-block="!host.previewOnly && (host.exercise || status?.mapLocator) && query?.filter ? locateBlock : null"
          :filters="filters"
          @isolate="isolatePlayer"
          @refine="refineInvestigation"
          @restore="select(region?.area || null)"
          @retry="submit"
          :region-pending="regionPending"
          :region-error="regionError"
          :preview-error="previewError"
          :offset="mapPage?.offset || 0"
          :global-total="query?.total"
          @page="browsePage"
          :map-data="mapView"
          :next="query?.markSize ? (mapPage || browsing?.events)?.next : next"
          :loading-more="loadingMore"
          :bounds="rollbackBounds"
          :can-rollback="canRollback"
          :disabled="!!worldBlock"
          :disabled-reason="worldBlock"
          :previewing="previewing"
          external-world-filter
          :ignore-world="filters.ignoreWorld !== false"
          @update:ignore-world="
            changeFilters({ ...filters, ignoreWorld: $event })
          "
          @selection="selectWorldSelection"
          @preview="preview"
          @more="more"
        />
        <ChestReview
          v-else-if="useChestReview"
          ref="chestViewer"
          :map-first="true"
          :sites="chestRoot?.chestSites"
          :spawn="chestRoot?.spawn"
          :actors="chestActors"
          :items="runtimeBlocks"
          :scope="chestScope"
          @search-world="searchWorld"
          :place="chestPlace"
          :map-mismatch="worldMismatch"
          :demo-state="host.chestDemoState"
          @browse-location="browseChests"
          @reset-demo="host.resetChestDemo?.()"
          :can-query-item="!filters.blocks.length"
          :wider-range="['week','custom'].includes(filters.time) ? '' : filters.time === 'day' ? '近 7 天' : '近 24 小时'"
          @widen="changeFilters({...filters, time:filters.time === 'day' ? 'week' : 'day'})"
          @query-item="changeFilters({...filters, blocks:['item:' + $event], blockMode:'include'})"
          :edit-total="query?.editTotal"
          :rows="visibleEvents"
          :current="current"
          :map-data="mapView"
          :selected="chestSelection"
          :dictionary="dictionary"
          :catalog="catalog"
          :disabled="busy || running || dirty || queryPending"
          :can-rollback="
            canRollback && !host.chestDemoState?.restored &&
            status?.chestSlotSelection === true &&
            status?.chestSlotProxy === true
          "
          :loading-more="loadingMore"
          :next="next"
          :total="query?.total || 0"
          :map-loading="mapLoading"
          :map-error="mapError"
          :conflicts="plan?.conflicts || []"
          @focus="look($event, false)"
          @selection="setChestSelection"
          @preview="preview"
          @more="more"
          @retry-map="loadMap"
        />
        <div v-else class="ha-split" :class="{ 'is-resizing': resizing }">
          <section class="ha-records" aria-label="编辑记录">
            <div class="hd-panel-title">
              <div>
                <h3>
                  {{ filters.domain === "chest" ? "箱子日记录" : "编辑记录" }}
                  <small v-if="query"
                    >{{ query.total }}
                    {{ filters.domain === "chest" ? "组" : "条" }}</small
                  >
                </h3>
                <small>点击定位地图 · 勾选后预览回退</small>
              </div>
            </div>
            <div
              v-if="query"
              class="hd-selection-bar"
              :class="{ 'selection-bar': canRollback }"
            >
              <div>
                <strong>{{
                  selectedIds
                    ? `已选择 ${selectedIds.length} ${filters.domain === "chest" ? "组箱子记录" : "条编辑"}`
                    : bounds
                      ? "地图框选区域"
                      : "点击记录或框选地图"
                }}</strong
                ><small v-if="rollbackBounds"
                  >{{ rollbackBounds.x }}, {{ rollbackBounds.y }} ·
                  {{ rollbackBounds.width }} ×
                  {{ rollbackBounds.height }} 格</small
                >
              </div>
              <div>
                <button
                  v-if="rollbackBounds"
                  type="button"
                  :disabled="running"
                  @click="select(null)"
                >
                  取消选择</button
                ><button
                  v-if="canRollback"
                  type="button"
                  class="hd-primary"
                  :disabled="
                    !rollbackBounds ||
                    busy ||
                    running ||
                    dirty ||
                    !status?.healthy
                  "
                  @click="preview"
                >
                  预览回退
                </button>
              </div>
            </div>

            <div class="ha-record-scroll">
              <table
                v-if="query && visibleEvents.length"
                class="ha-record-table"
              >
                <thead>
                  <tr>
                    <th v-if="canRollback">
                      <input
                        type="checkbox"
                        aria-label="选择全部已加载记录"
                        :checked="
                          visibleEvents.length > 0 &&
                          visibleEvents.every((e) =>
                            selectedIds?.includes(e.id),
                          )
                        "
                        :disabled="busy || running || dirty"
                        @change="checkAll"
                      />
                    </th>
                    <th>时间／玩家</th>
                    <th>编辑内容／位置</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="e in visibleEvents"
                    :key="e.id"
                    :class="{
                      active: current?.id === e.id,
                      checked: selectedIds?.includes(e.id),
                    }"
                    @click="look(e, false)"
                  >
                    <td v-if="canRollback" @click.stop>
                      <input
                        type="checkbox"
                        :aria-label="`选择编辑 ${e.id}`"
                        :checked="!!selectedIds?.includes(e.id)"
                        :disabled="busy || running || dirty"
                        @change="checkRecord(e)"
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        class="ha-record-link"
                        :aria-label="`定位编辑 ${e.id}`"
                        :disabled="running"
                        @click.stop="look(e, false)"
                      >
                        <time v-if="e.groupId"
                          >{{ e.day }}<br />{{ e.firstClock }}–{{
                            e.lastClock
                          }}</time
                        ><time v-else>{{
                          new Date(e.time).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        }}</time
                        ><strong>{{ e.player }}</strong
                        ><small v-if="e.groupId"
                          >{{ e.eventCount }} 次操作 ·
                          {{
                            e.chest?.[0]?.afterName ||
                            e.chest?.[0]?.beforeName ||
                            "未命名箱子"
                          }}</small
                        ><small v-else
                          >{{ new Date(e.time).toLocaleDateString() }} · #{{
                            e.id
                          }}</small
                        >
                      </button>
                    </td>
                    <td>
                      <div class="ha-record-blocks">
                        <span class="ha-action">{{ displayAction(e) }}</span
                        ><BlockLabel
                          v-for="b in eventBlocks(e).slice(0, 2)"
                          :key="b.key"
                          :block="b"
                        /><small v-if="eventBlocks(e).length > 2"
                          >+{{ eventBlocks(e).length - 2 }} 种</small
                        ><small>{{
                          e.domain === "chest"
                            ? (e.chest || []).reduce(
                                (n, c) => n + (c.slots?.length || 0),
                                0,
                              ) + " 槽变化"
                            : e.count + " 格"
                        }}</small>
                      </div>
                      <small class="ha-coordinates"
                        >{{ e.bounds.x }}, {{ e.bounds.y }} ·
                        {{ e.bounds.width }} × {{ e.bounds.height }}</small
                      >
                    </td>
                    <td>
                      <span :class="{ bad: eventConflict(e) }">{{
                        eventConflict(e) ? "有冲突" : "已记录"
                      }}</span>
                    </td>
                  </tr>
                </tbody>
              </table>
              <div v-else class="hd-empty hc-welcome">
                <h3>
                  {{
                    busy
                      ? "正在查询编辑记录"
                      : query
                        ? "没有匹配的编辑记录"
                        : "点击玩家或方块标签，自动筛选编辑活动"
                  }}
                </h3>
                <p>
                  {{
                    bounds
                      ? "框选区域内暂未加载到记录，可取消选区或加载更多。"
                      : "点击标签自动更新记录和标记，支持多选或排除。"
                  }}
                </p>
                <p v-if="loaded && !players.length">
                  目前没有玩家编辑记录。成功编辑后，刷新玩家目录即可查询。
                </p>
                <p>仅包含 History 启用后实际成功的编辑。</p>
                <p v-if="busy">{{ progress }}</p>
              </div>
              <button
                v-if="query && next !== null"
                type="button"
                class="hc-load-more"
                :disabled="loadingMore || busy"
                @click="more"
              >
                {{
                  loadingMore
                    ? "正在加载…"
                    : `加载更多记录（已加载 ${events.length} / ${query.total}）`
                }}
              </button>
            </div>
            <footer class="ha-record-foot">
              已加载 {{ events.length }} 条<span>{{
                bounds ? `当前选区 ${visibleEvents.length} 条` : "列表独立滚动"
              }}</span>
            </footer>
          </section>
          <div
            class="ha-divider"
            role="separator"
            aria-label="调整列表与地图宽度"
            aria-orientation="vertical"
            :aria-valuenow="Math.round(mapShare)"
            aria-valuemin="35"
            aria-valuemax="65"
            tabindex="0"
            @pointerdown="beginResize"
            @pointermove="resize"
            @pointerup="resizing = false"
            @pointercancel="resizing = false"
            @lostpointercapture="resizing = false"
            @keydown="resizeKey"
          >
            <span />
          </div>
          <div role="region" class="ha-map-column" aria-label="地图与编辑详情">
            <section class="hc-map-area" aria-label="编辑活动地图">
              <HistoryMap
                v-if="mapView"
                :query="mapView"
                :bounds="rollbackBounds"
                :conflicts="plan?.conflicts || []"
                :focus="focus"
                @select="select"
                @locate="locateMark"
                @conflict="
                  selectedConflict = $event;
                  focus = $event.bounds;
                "
              />
              <div v-else class="hd-empty hc-map-state" role="status">
                <template v-if="mapLoading">正在获取进入页面时的地图…</template>
                <template v-else-if="mapError">
                  <p class="bad">地图获取失败：{{ mapError }}</p>
                  <button type="button" @click="loadMap">重试获取地图</button>
                </template>
                <template v-else>等待获取地图</template>
              </div>
              <p v-if="mapData" class="hc-filter-help">
                底图 {{ date(mapData.map.started) }} ·
                {{
                  mapData.snapshot
                    ? "放大后自动加载可见区块。"
                    : "当前服务仅提供截图，更新 Base.dll 可启用详细图格。"
                }}
              </p>
            </section>
            <div class="hd-context">
              <TerrainReview
                v-if="query"
                :rows="visibleEvents"
                :map-data="mapData"
                :next="next"
                :current="current"
                @locate="focus = $event"
              />
              <div v-if="current" class="hd-detail">
                <div class="hd-panel-title">
                  <h3>
                    {{ current.player }} · {{ displayAction(current) }} ·
                    {{ current.count }}
                    {{ current.domain === "chest" ? "只箱子" : "格" }}
                  </h3>
                  <span class="hd-mono">{{
                    current.groupId
                      ? `${current.day} · ${current.eventCount} 次操作`
                      : `#${current.id}`
                  }}</span>
                </div>
                <dl>
                  <div>
                    <dt>时间</dt>
                    <dd>
                      {{
                        current.groupId
                          ? `${current.day} ${current.firstClock}–${current.lastClock}（服务器时间）`
                          : date(current.time)
                      }}
                    </dd>
                  </div>
                  <div>
                    <dt>坐标</dt>
                    <dd>
                      {{ current.bounds.x }}, {{ current.bounds.y }} ·
                      {{ current.bounds.width }} × {{ current.bounds.height }}
                    </dd>
                  </div>
                  <div>
                    <dt>来源</dt>
                    <dd>
                      {{
                        current.source === "mixed"
                          ? "混合来源"
                          : current.source === "player"
                            ? "玩家编辑"
                            : current.source === "world"
                              ? "世界变化"
                              : "审计回退"
                      }}
                    </dd>
                  </div>
                </dl>
                <ChestChanges
                  v-if="current.domain === 'chest'"
                  :rows="current.chest"
                  :dictionary="dictionary"
                  :catalog="catalog"
                />
                <div v-if="current.cells?.length" class="ha-quick-change">
                  <BlockLabel
                    v-if="current.domain !== 'chest'"
                    :block="cellSide(current.cells[0], 'before')"
                  /><span v-if="current.domain !== 'chest'">→</span
                  ><BlockLabel
                    v-if="current.domain !== 'chest'"
                    :block="cellSide(current.cells[0], 'after')"
                  />
                  <button
                    v-if="canRollback && current.reversible !== false"
                    :disabled="busy || running || dirty || !status?.healthy"
                    @click="
                      look(current);
                      preview();
                    "
                  >
                    {{
                      current.groupId
                        ? `预览此组 ${current.eventCount} 次操作回退`
                        : "预览此条回退"
                    }}
                  </button>
                </div>
                <div
                  v-if="canRollback && currentGroup"
                  class="hd-session-actions"
                >
                  <button
                    :disabled="busy || running || dirty || !status?.healthy"
                    @click="
                      selectGroup(currentGroup);
                      preview();
                    "
                  >
                    预览同组 {{ currentGroup.rows.length }} 条回退
                  </button>
                </div>
                <details
                  v-if="current.domain !== 'chest'"
                  class="ha-cell-details"
                >
                  <summary>
                    查看逐格变化与记录字段（{{ current.cells?.length || 0 }}
                    格）
                  </summary>
                  <div class="hc-changes">
                    <div
                      v-for="c in (current.cells || []).slice(0, 100)"
                      :key="`${c.x},${c.y}`"
                      class="hc-cell-change"
                    >
                      <button
                        type="button"
                        class="hd-text-button hd-mono"
                        @click="focus = { x: c.x, y: c.y, width: 1, height: 1 }"
                      >
                        {{ c.x }}, {{ c.y }}
                      </button>
                      <div class="hd-change">
                        <div>
                          <small>修改前</small
                          ><BlockLabel
                            :block="cellSide(c, 'before')"
                          /><BlockLabel
                            v-if="c.before >= 0 && c.beforeWall > 0"
                            :block="
                              describeBlock(
                                catalog,
                                dictionary,
                                -1,
                                0,
                                c.beforeWall,
                              )
                            "
                          />
                        </div>
                        <span>→</span>
                        <div>
                          <small>修改后</small
                          ><BlockLabel
                            :block="cellSide(c, 'after')"
                          /><BlockLabel
                            v-if="c.after >= 0 && c.afterWall > 0"
                            :block="
                              describeBlock(
                                catalog,
                                dictionary,
                                -1,
                                0,
                                c.afterWall,
                              )
                            "
                          />
                        </div>
                      </div>
                      <small class="hc-filter-help"
                        >记录字段：{{
                          (c.fields || [])
                            .map((f) => fieldNames[f] || f)
                            .join("、") || "方块状态"
                        }}</small
                      >
                    </div>
                  </div>
                  <p v-if="current.cells?.length > 100">
                    此处列出前 100 格，地图定位包含此编辑的完整范围。
                  </p>
                </details>
                <p class="hc-filter-help">
                  当前冲突状态需在回退预览中校验，查询记录不代表可直接覆盖。
                </p>
              </div>
              <div v-else class="hd-empty">选择活动或点击地图标记查看详情</div>
            </div>
          </div>
        </div>
      </main>
    </div>
    <RollbackPreview v-if="partitions && canRollback && useWorldReview" modal
      class="history-simple-plan history-partition-plan" @close="partitions = null">
      <section class="history-parts">
        <strong>完整选区 · {{ partitions.total }} 条记录 · {{ partitions.changes }} 格次</strong>
        <p>{{ partitions.reason }}</p>
        <label v-if="partitions.parts.length">
          选择分区 · 共 {{ partitions.parts.length }} 个有编辑的区域
          <select v-model="partIndex" aria-label="选择分区">
            <option v-for="({ bounds:b, count }, i) in partitions.parts" :key="i" :value="i">
              {{ i + 1 }} · ({{ b.x }}, {{ b.y }}) · {{ b.width }} × {{ b.height }} 格 · {{ count }} 格次
            </option>
          </select>
        </label>
        <p v-else>此处已无法继续分区，请缩短时间或筛选玩家。</p>
      </section>
      <template #actions>
        <div class="execute">
          <strong>仅预览所选分区</strong>
          <button v-if="partitions.parts.length" :disabled="!!worldBlock" @click="previewPart">预览此分区</button>
        </div>
      </template>
    </RollbackPreview>
    <RollbackPreview
      v-if="plan && canRollback"
      :modal="useWorldReview || useChestReview"
      :class="{ 'history-visual-plan': useWorldReview, 'history-simple-plan': useWorldReview || useChestReview, 'chest-plan': useChestReview }"
      :context="useWorldReview || useChestReview ? previewContext : ''"
      :running="running"
      @close="closePreview"
    >
      <p v-if="useWorldReview && (error || worldBlock)" class="bad" role="alert">{{ error || worldBlock }}</p>
      <p v-else-if="useChestReview && error" class="bad" role="alert">{{ error }}</p>

      <RollbackComparison ref="comparison" :selection="areaSelection ? rollbackBounds : null" :replay="!!host.previewOnly && !!host.previewTime" v-if="useWorldReview && planChanges.length && !worldMismatch" :key="plan.id" :map="mapData" :rows="planChanges" :conflict="selectedConflict" />
      <div v-if="!useWorldReview" class="rollback-overview" aria-label="回退预览统计">
        <div><strong>{{ plan.units.length }}</strong><span>组编辑</span></div>
        <div :class="{ 'has-conflicts': plan.conflicts.length }"><strong>{{ plan.conflicts.length }}</strong><span>处冲突</span></div>
        <div :class="{ 'has-forces': chosen }"><strong>{{ chosen }}</strong><span>处强制覆盖</span></div>
      </div>
      <div v-if="useChestReview && chestRestores.length" class="chest-targets" aria-label="箱子回退明细">
        <div class="chest-target-head"><span>箱子位置与槽位</span><span>{{ host.previewOnly ? "示例现状" : "当前物品" }}</span><span>回退后</span></div>
        <div v-for="r in chestRestores" :key="r.x + ',' + r.y + ':' + r.slot">
          <span>X {{ r.x }}　Y {{ r.y }} · 第 {{ r.slot + 1 }} 格</span>
          <span><BlockLabel :block="itemLabel(r.now)" /><small v-if="r.now.prefix">前缀 {{ r.now.prefix }}</small></span>
          <span><BlockLabel :block="itemLabel(r.target)" /><small v-if="r.target.prefix">前缀 {{ r.target.prefix }}</small></span>
        </div>
      </div>
      <p v-if="!useWorldReview && !host.previewOnly" class="muted rollback-explanation">
        {{
          plan.domain === "chest"
            ? "只恢复已选槽位，结构和容量变化按整条操作处理。未选择覆盖的冲突会跳过。预览有效期"
            : "每次编辑及重叠家具作为整体处理。没有选择的冲突会跳过；跨选区的物体需要扩大选区。预览有效期"
        }}
        10 分钟。
      </p>
      <MapConflicts v-if="useWorldReview && plan.conflicts.length" :key="plan.id"
        :conflicts="plan.conflicts" :forces="forces" :chosen="chosen" :skipped="planChanges.length-plannedCellCount" :selected="selectedConflict?.id"
        :disabled="busy || running || dirty || host.previewOnly"
        @locate="selectedConflict = $event; comparison?.locateConflict($event)" @force="chooseForce" />
      <div v-if="!useWorldReview && plan.conflicts.length" class="rollback-conflict-toolbar">
        <strong>逐项核对冲突</strong>
      <label v-if="plan.conflicts.some((c) => c.canForce)" class="check"
        ><input
          type="checkbox"
          :checked="chosen > 0 && chosen === plan.conflicts.filter((c) => c.canForce).length"
          :indeterminate.prop="chosen > 0 && chosen < plan.conflicts.filter((c) => c.canForce).length"
          :disabled="busy || running || dirty"
          @change="allForces"
        />选择所有可强制覆盖的冲突</label
      >
      </div>
      <div v-if="!useWorldReview && plan.conflicts.length" class="conflict-layout">
        <ul class="conflicts" aria-label="冲突列表">
          <li
            v-for="c in plan.conflicts"
            :key="c.id"
            :class="{ active: selectedConflict?.id === c.id }"
          >
            <button
              class="conflict-link"
              :aria-pressed="selectedConflict?.id === c.id"
              @click="selectedConflict = c; focus = c.bounds"
            >
              ({{ c.bounds.x }}, {{ c.bounds.y }}) · {{ c.bounds.width }} × {{ c.bounds.height }} 格
              <small>{{ c.reason }}</small>
            </button>
            <label class="check"
              ><input
                type="checkbox"
                :checked="!!forces[c.id]"
                :disabled="!c.canForce || busy || running || dirty"
                @change="
                  $event.target.checked
                    ? (forces[c.id] = c.version)
                    : delete forces[c.id]
                "
              />{{ c.canForce ? "强制覆盖" : "暂不可执行" }}</label
            >
          </li>
        </ul>
        <div v-if="selectedConflict" class="conflict-detail">
          <h4>冲突图格</h4>
          <p>{{ selectedConflict.reason }}</p>
          <details class="cell-table" :open="!useWorldReview">
            <summary>核对当前状态与回退目标</summary>
            <table>
              <thead>
                <tr>
                  <th>坐标</th>
                  <th>当前状态</th>
                  <th>回退目标</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="c in selectedConflict.cells ||
                  selectedConflict.current"
                  :key="c.key"
                  @click="focus = { x: c.x, y: c.y, width: 1, height: 1 }"
                >
                  <td>
                    <button
                      type="button"
                      v-if="!useWorldReview"
                      class="hc-conflict-cell"
                      :aria-label="`定位冲突格 ${c.x}, ${c.y}`"
                      @click="focus = { x: c.x, y: c.y, width: 1, height: 1 }"
                    >
                      !
                    </button>
                    {{ c.x }}, {{ c.y }}
                  </td>
                  <td>
                    <template v-if="plan.domain === 'chest'"
                      ><div v-for="s in slotState(c)" :key="s.slot">
                        槽 {{ s.slot + 1 }}：<BlockLabel
                          :block="itemLabel(s.item)"
                        />
                      </div>
                      <small v-if="c.fields.name"
                        >箱名：{{ c.fields.name }}</small
                      ></template
                    ><BlockLabel v-else :block="conflictBlock(c)" /><small
                      class="field-diff"
                      >{{ differences(c) }}</small
                    >
                  </td>
                  <td>
                    <template v-if="plan.domain === 'chest'"
                      ><div
                        v-for="s in slotState(
                          stateAt(selectedConflict.target, c),
                        )"
                        :key="s.slot"
                      >
                        槽 {{ s.slot + 1 }}：<BlockLabel
                          :block="itemLabel(s.item)"
                        />
                      </div>
                      <small>{{
                        stateAt(selectedConflict.target, c)?.fields?.name
                      }}</small></template
                    ><BlockLabel
                      v-else-if="stateAt(selectedConflict.target, c)"
                      :block="
                        conflictBlock(stateAt(selectedConflict.target, c))
                      "
                    /><span v-else>保持当前</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </details>
          <p
            v-for="e in selectedConflict.later.slice(0, 20)"
            :key="e.id"
            class="muted"
          >
            后续编辑 #{{ e.id }} · {{ e.player }} · {{ date(e.time) }}
          </p>
        </div>
      </div>
      <section v-else-if="useWorldReview && !plan.units.length" class="history-changes">
        <strong>没有需要回档的改动</strong>

      </section>
      <div v-else-if="!useWorldReview && host.previewOnly" class="rollback-no-conflicts" role="status">
        <p>{{ chestDemo ? "本次演示只修改页面中的示例箱子，不检查实际冲突。刷新即可重置。" : "本地示例仅展示回退效果，不检查实际冲突，无法执行回退。" }}</p>
      </div>
      <div v-else-if="!useWorldReview" class="rollback-no-conflicts" role="status">
        <strong>{{ useChestReview ? "所选记录未发现冲突" : "选区内未发现冲突" }}</strong>
        <p v-if="!useChestReview">请核对选区与编辑组数。确认执行后才会修改世界。</p>
      </div>
      <div v-if="plan.domain === 'chest'" class="message">
        <strong>仅恢复箱子内容，不追改玩家背包或追回已流转物品。</strong>
        <div v-for="i in itemImpact" :key="`${i.type}:${i.prefix}`">
          {{ i.count > 0 ? "增加" : "删除" }}：<BlockLabel
            :block="itemLabel({ ...i, stack: Math.abs(i.count) })"
          />
        </div>
        <label v-if="needsItemConfirmation && (!host.previewOnly || chestDemo)" class="check"
          ><input
            type="checkbox"
            v-model="confirmItems"
          />{{ chestDemo ? "已核对物品和数量，确认在示例箱子中模拟回退" : "我确认本次箱子内容恢复及物品增删影响（整理可能只改变槽位，净增减为零）。" }}</label
        >
      </div>
      <template #actions><div class="execute">
        <strong v-if="useWorldReview" role="status">
          <template v-if="host.previewOnly">只读回放</template>
          <template v-else-if="!readyCount">没有可执行的改动</template>
          <template v-else>
            <span v-if="chosen" class="bad">强制覆盖 {{ chosen }} 组 · </span>
            {{ running ? "正在回档…" : "将修改 " + plannedCellCount + " 格" }}
          </template>
        </strong>
        <strong v-else-if="chestDemo">本地演示 · {{ readyCount }} 个槽位</strong>
        <strong v-else-if="host.previewOnly">只读预览</strong>
        <strong v-else>将执行 {{ readyCount }} 组，跳过 {{ plan.units.length-readyCount }} 组。{{ chosen ? "所选冲突将覆盖当前对应修改。" : "" }}</strong>
        <button v-if="chestDemo" class="danger" :disabled="!confirmItems || !readyCount || dirty || busy || running"
          @click="simulateChest">确认模拟回退</button>
        <button v-else class="danger"
          :disabled="
            host.previewOnly || !readyCount ||
            (useWorldReview && !!worldBlock) ||
            running ||
            busy ||
            dirty ||
            (needsItemConfirmation && !confirmItems)
          "
          @click="execute"
        >
          {{ host.exercise ? "确认演练回档" : useWorldReview ? "确认回档" : "确认执行" }}{{ chosen && !useWorldReview ? "（含强制覆盖）" : "" }}
        </button>
      </div></template>
    </RollbackPreview>
    <section v-if="operation && canRollback" class="panel">
      <h3>回退任务</h3>
      <code>{{ operation.taskId }}</code>
      <p>{{ running ? `执行中 ${progress}` : stateName(operation.state) }}</p>
      <p v-if="operation.error" class="bad">{{ operation.error }}</p>
      <button v-if="running" @click="cancel">取消后续执行</button
      ><button
        v-else-if="operation.result?.canUndo && !useWorldReview"
        :disabled="busy"
        @click="undo"
      >
        预览撤销本次回退
      </button>
    </section>
  </div>
</template>

<style scoped>
.history-demo-link {
  display: inline-block;
  margin-top: 8px;
  color: var(--accent);
  font-size: 12px;
  text-decoration: none;
}
.history-demo-link:hover {
  text-decoration: underline;
}
.history-page {
  max-width: 1400px;
  margin: 0 auto;
  display: grid;
  gap: 18px;
}
.history-page header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 20px;
  align-items: center;
}
.history-page header > div {
  flex: 1;
  min-width: 200px;
}
.field-diff {
  display: block;
  color: var(--danger);
  font-size: 11px;
  margin-top: 5px;
}
.history-page h2 {
  margin: 0;
  font-size: 24px;
}
.history-page h3 {
  margin: 0 0 12px;
  font-size: 16px;
}
.history-page h4 {
  margin: 0 0 10px;
}
.history-page p {
  margin: 8px 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.65;
}
.health {
  display:inline-flex; align-items:center; gap:6px; order:-1; font-size:12px;
  color: var(--ok);
  padding: 5px 8px;
  white-space: nowrap;
}
.health::before { content:""; width:7px; height:7px; border-radius:50%; background:currentColor; }
.history-page .bad {
  color: var(--danger);
}
.message {
  padding: 10px 14px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
}
.filters,
.panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 20px;
}
.filters {
  display: grid;
  grid-template-columns: 1.2fr 1fr 1fr;
  gap: 16px;
}
.filters label {
  display: flex;
  flex-direction: column;
  gap: 7px;
  color: var(--muted);
  font-size: 12px;
}
.history-page input,
.history-page select {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  background: var(--input);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 9px;
  font: inherit;
}
.history-page button {
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--surface-raised);
  color: var(--text);
  padding: 9px 14px;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
}
.history-page button:disabled {
  opacity: 0.45;
  cursor: default;
}
.history-page button.primary {
  background: var(--primary);
  color: white;
}
.query-button {
  grid-column: 3;
  align-self: end;
  min-height: 38px;
}
.ids {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.query-meta,
.selection-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: var(--muted);
  font-size: 12px;
  flex-wrap: wrap;
}
.selection-bar {
  padding: 12px 16px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
}
.history-page .check {
  display: flex;
  gap: 8px;
  align-items: center;
  font-size: 12px;
  color: var(--muted);
}
.check input {
  width: auto;
}
.conflict-layout {
  display: grid;
  grid-template-columns: minmax(220px, 1fr) 2fr;
  gap: 20px;
  margin: 16px 0;
}
.conflicts {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 370px;
  overflow: auto;
}
.conflicts li {
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  margin-bottom: 8px;
}
.conflicts li.active {
  border-color: var(--danger);
}
.history-page .conflict-link {
  display: block;
  background: none;
  border: 0;
  color: var(--text);
  padding: 8px 0 0;
  text-align: left;
}
.conflict-link small {
  display: block;
  color: var(--danger);
  line-height: 1.5;
  margin-top: 6px;
}
.conflict-detail {
  min-width: 0;
}
.cell-table {
  max-height: 230px;
  overflow: auto;
}
.history-page table {
  border-collapse: collapse;
  width: 100%;
  font-size: 11px;
  text-align: left;
}
.history-page th,
.history-page td {
  padding: 8px;
  border-bottom: 1px solid var(--border);
}
.history-page td:first-child {
  white-space: nowrap;
  font-family: var(--mono);
}
.execute {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  border-top: 1px solid var(--border);
  padding-top: 16px;
  font-size: 12px;
}
.history-page .danger {
  background: var(--danger);
  color: var(--bg);
}
.events {
  max-height: 420px;
  overflow: auto;
  margin-bottom: 12px;
}
.history-page .event {
  display: grid;
  grid-template-columns: 70px 1fr 160px;
  align-items: center;
  width: 100%;
  background: none;
  border: 0;
  border-bottom: 1px solid var(--border);
  border-radius: 0;
  text-align: left;
  padding: 14px 4px;
}
.event:hover {
  background: var(--input);
}
.event small {
  display: block;
  color: var(--muted);
  font-size: 11px;
  margin-top: 4px;
}
.event-id {
  font-family: var(--mono);
  color: var(--accent);
}
.empty {
  padding: 60px 30px;
  text-align: center;
  color: var(--muted);
}
.muted {
  color: var(--muted);
}
@media (max-width: 850px) {
  .filters {
    grid-template-columns: 1fr 1fr;
  }
  .query-button {
    grid-column: auto;
  }
  .conflict-layout {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 550px) {
  .filters {
    grid-template-columns: 1fr;
  }
  .event {
    grid-template-columns: 50px 1fr !important;
  }
  .event > span:last-child {
    grid-column: 2;
  }
  .execute {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>

<style scoped>
.history-changes { min-height:0; flex:none; }
.history-changes p { font-size:13px; color:var(--muted); line-height:1.6; margin:3px 0; }
.history-plan-context { margin:0; font-size:13px; overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
.history-undo { margin-bottom: 12px; }
.history-page.world-review-page {
  gap: 8px;
}
.world-review-page :deep(.we-workspace button) {
  min-height: 0;
}
.world-review-page :deep(.terrain-review.compact > p) {
  margin: 0;
  font-size: 11px;
  line-height: 1.3;
}
.world-review-page .hd-workspace {
  height: auto !important;
  min-height: 0;
  gap: 8px;
}
.world-review-page .hc-main {
  overflow: visible;
  min-height: 0;
}

</style>

<style scoped>
.history-retention { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 12px 0; padding: 12px; border: 1px solid var(--border); border-radius: 8px; }
.history-retention input { width: 88px; min-width: 0; }
.history-retention small { flex: 1 1 280px; color: var(--muted-foreground); }
</style>

<style scoped>
.history-settings-backdrop { position: fixed; inset: 0; z-index: 120; background: #070d17b8; display: flex; justify-content: flex-end; }
.history-settings-panel { width: min(560px, 100%); height: 100%; box-sizing: border-box; overflow: auto; padding: 20px; background: var(--surface-solid, #151d2a); overscroll-behavior: contain; border-left: 1px solid var(--border); box-shadow: -12px 0 40px #0005; }
.history-settings-panel > header, .history-retry-actions, .history-health-summary { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.history-settings-panel > header { position:sticky; top:-20px; z-index:2; background:var(--surface-solid); padding:16px 0; margin-top:-16px; border-bottom:1px solid var(--border); }
.history-settings-panel > header h3 { margin: 0; font-size:18px; }
.history-settings-panel .history-retention { background:var(--input); border-radius:12px; padding:16px; }
.history-settings-panel .storage-title { color:var(--accent); }
.history-settings-backdrop { backdrop-filter:blur(3px); }
.history-settings-panel .message { overflow-wrap: anywhere; }
.history-settings-panel .history-retention { margin: 16px 0; gap: 16px; }
.history-presets, .storage-title, .storage-usage { flex: 1 1 100%; min-width: 0; }
.history-presets { display: flex; flex-wrap: wrap; gap: 6px; }
.storage-usage { display: grid; gap: 6px; justify-items: start; border-top: 1px solid var(--border); padding-top: 10px; }
.storage-usage progress { width: 100%; height: 8px; accent-color: var(--primary); }
.history-setting-field { flex: 1 1 116px; min-width: 0; display: grid; gap: 6px; align-self: start; }
.history-retention .history-setting-field input { width: 78px; box-sizing: border-box; }
.history-setting-field > div { display: flex; align-items: center; gap: 8px; }
.history-setting-field label { font-size: 12px; color: var(--muted); }
.history-settings-panel .history-retention small { flex-basis: 100%; line-height: 1.5; }
.history-health-summary { padding: 6px 10px; font-size: 12px; color: var(--warning, #e8ba74); border: 1px solid var(--border); border-radius: 6px; }
.history-health-summary button { padding: 4px 8px; flex-shrink: 0; }
</style>

<style src="./history-theme.css"></style>
