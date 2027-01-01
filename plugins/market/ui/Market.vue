<script setup>
import { reactive, ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue';
import { useHost, useResource, UiResource, UiModal } from '@tsweb/client';
import MarketTaskPage from './MarketTaskPage.vue';
import MarketUpdateStatus from './MarketUpdateStatus.vue';
import { useMarketTasks } from './use-market-tasks.js';
import MarketPluginArt from './MarketPluginArt.vue';
import MarketLandscape from './MarketLandscape.vue';
import MarketCoreArt from './MarketCoreArt.vue';
import MarketCore from './MarketCore.vue';
import MarketDeployment from './MarketDeployment.vue';
import MarketIcon from './MarketIcon.vue';
import MarketPager from './MarketPager.vue';
import MarketAbout from './MarketAbout.vue';
import MarketUpdateButton from './MarketUpdateButton.vue';
import MarketScheduleDialog from './MarketScheduleDialog.vue';
import { presentation, packageSize } from './presentation.js';

const host = useHost();
const pageSize = 12;
function followPointer(event) {
  if (event.pointerType === 'touch' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const card = event.currentTarget;
  const rect = card.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  card.style.setProperty('--mx', x);
  card.style.setProperty('--my', y);
}
const coreExpanded = ref(true);
const marketHeading = ref(null);
async function changePage(value) {
  if (tab.value === 'installed') { instPage.value = value; deployPanel.value = ''; }
  else page.value = value;
  await nextTick();
  marketHeading.value?.scrollIntoView?.({ block: 'start' });
}
const tabs = [
  { id: 'browse', title: '全部插件' },
  { id: 'favorites', title: '我的收藏' },
  { id: 'installed', title: '已安装' },
  { id: 'core', title: '核心组件' },
];
const sortOptions = ['推荐排序', '最近发布', '名称排序', '更新优先'];
const sort = ref(sortOptions[0]);
const query = ref(''), tag = ref(''), tab = ref('browse'), page = ref(1);
const busy = ref(''), favoriteBusy = ref(''), detail = ref(null);
/** 市场自身 / 核心件的更新确认：说明特殊生效影响。 */
const confirmAction = ref(null);
/** 缺依赖确认：安装/更新前若本机缺依赖，先弹窗列出、确认后由服务端先装依赖 */
const depPrompt = ref(null);
const submittedTask = ref(null);
const settings = ref({ experimentalEnabled: false, scheduledUpdatesEnabled: false });
const settingsSaving = ref(false), settingsError = ref('');
const scheduleTarget = ref(null), scheduleBusy = ref(false), scheduleError = ref('');
const canSchedule = computed(() => settings.value.experimentalEnabled && settings.value.scheduledUpdatesEnabled);
onMounted(async () => {
  try { const value = await host.api('/api/market/settings'); if (!disposed) settings.value = value; }
  catch (error) { if (!disposed) settingsError.value = error.message || '市场信息读取失败'; }
});
async function saveSettings(patch) {
  if (settingsSaving.value) return;
  settingsSaving.value = true; settingsError.value = '';
  try {
    const value = await host.api('/api/market/settings', { method: 'POST', json: patch });
    if (disposed) return;
    settings.value = value;
    host.state.notice = patch.experimentalEnabled === true ? '实验性功能已开启' : '设置已保存';
    if (Object.hasOwn(patch, 'marketUrl')) await refreshCatalog();
  } catch (error) { if (!disposed) settingsError.value = error.message || '设置保存失败'; }
  finally { settingsSaving.value = false; }
}
function openSchedule(plugin) {
  if (!canSchedule.value || taskBlocked(plugin.name)) return;
  const entry = catalog.value.find(value => value.name === plugin.name) || { ...plugin, version: plugin.marketVersion || plugin.version };
  if (entry.compatible === false) return;
  detail.value = null; scheduleError.value = ''; scheduleTarget.value = entry;
}
async function confirmSchedule(options) {
  if (scheduleBusy.value || !scheduleTarget.value) return;
  scheduleBusy.value = true; scheduleError.value = '';
  const plugin = scheduleTarget.value;
  try {
    await enqueueTask(plugin, 'update', options.installDeps, options);
    submittedTask.value = { name: plugin.name, title: plugin.title || plugin.name, action: 'update' };
    scheduleTarget.value = null;
  } catch (error) {
    scheduleError.value = error.message || '预约失败';
    if (error.code === 'missing-deps') scheduleTarget.value = { ...plugin, missingDeps: error.deps || [] };
  } finally { scheduleBusy.value = false; }
}

/* ── 「已安装」页签 ──────────────────────────────────────────────
 * 列表来自 GET /api/market/installed（登记表 + 市场版本 + 每台服的下发状态）。
 * 它与「全部插件」是两套语义：那边是"能从市场装什么"，这边是"本机装了什么、在各服推到哪"。
 */
const installed = ref(null), installedLoading = ref(false), installedError = ref('');
const instQuery = ref(''), instFilter = ref('all'), instPage = ref(1);
const coreQuery = ref('');
const searchInput = ref(null);
const searchable = computed(() => tab.value !== 'tasks' && tab.value !== 'about');
const searchLabel = computed(() => tab.value === 'installed' ? '搜索已安装插件' : tab.value === 'core' ? '搜索核心组件' : '搜索插件');
const searchText = computed({
  get: () => tab.value === 'installed' ? instQuery.value : tab.value === 'core' ? coreQuery.value : query.value,
  set(value) {
    if (tab.value === 'installed') instQuery.value = value;
    else if (tab.value === 'core') coreQuery.value = value;
    else query.value = value;
  },
});
const searchScope = computed(() => {
  if (!searchable.value || !searchText.value.trim()) return '';
  if (tab.value === 'installed') return '已安装插件';
  if (tab.value === 'core') return '核心组件';
  return [tab.value === 'favorites' && '我的收藏', tag.value].filter(Boolean).join(' · ');
});
function searchAll(term) {
  tab.value = 'browse';
  tag.value = '';
  query.value = term;
  nextTick(() => searchInput.value?.focus());
}
function clearSearch(event) {
  if (event.isComposing) return;
  searchText.value = '';
  searchInput.value?.focus();
}
function focusSearch(event) {
  if (event.key !== '/' || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
      !searchInput.value || event.target?.isContentEditable || event.target?.closest?.('input, textarea, select, [role="textbox"]') ||
      document.querySelector('[role="dialog"], dialog[open]')) return;
  event.preventDefault();
  searchInput.value.focus();
  searchInput.value.select();
}
onMounted(() => document.addEventListener('keydown', focusSearch));
onUnmounted(() => document.removeEventListener('keydown', focusSearch));
/** 正在展开「分服管理」面板的插件名（同一时刻只开一个） */
const deployPanel = ref('');
const deploySaving = ref(''), deployFailure = ref(null), releasePanel = ref('');
const justSaved = ref('');
/** 正在操作（启用/禁用/下发/卸载）的插件名，用来禁用按钮 */
const instBusy = ref('');
/** 卸载二次确认 */
const uninstallTarget = ref(null);
let disposed = false, installedRequest = 0, installedReading = false;
const installedTimer = setInterval(() => {
  if (tab.value === 'installed' && !installedReading && !instBusy.value) loadInstalled(true);
}, 4000);
onUnmounted(() => { disposed = true; installedRequest++; clearInterval(installedTimer); });
// 市场接口已包含本机版本和来源。使用市场的全局授权即可浏览，无需插件管理页的权限。
const { data, loading, error, refresh } = useResource(signal => host.api('/api/market/list', { signal }));
/**
 * 面板上的「刷新」= 强制刷新市场索引（绕过服务端 10 分钟缓存）。
 *
 * 之前按钮只调 useResource.refresh()，也就是重拉 /api/market/list——服务端仍吃缓存索引，
 * 于是"市场发了新版、页面刷新了也看不到新版本"。这里先打 /api/market/refresh 再重拉列表。
 */
const refreshing = ref(false);
// 进入过已安装后，页签徽标和关于页的可更新数来自已安装快照。
async function refreshCatalog() {
  await Promise.all([refresh(), (installed.value || installedReading) && loadInstalled(true)]);
}
async function reloadIndex() {
  if (refreshing.value || loading.value || busy.value) return;
  refreshing.value = true;
  try {
    await host.api('/api/market/refresh', { method: 'POST' });
    await refreshCatalog();
  } catch (err) {
    if (!disposed) host.state.notice = err.message || '刷新索引失败';
  } finally {
    refreshing.value = false;
  }
}
/** 索引新鲜度文案：显示"什么时候、从哪个镜像"拉的，方便判断看到的是不是旧索引 */
const indexFreshness = computed(() => {
  const updated = data.value?.indexUpdated;
  if (!updated) return '';
  const at = new Date(updated);
  if (!Number.isFinite(at.getTime())) return '';
  const stamp = at.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const mirror = data.value?.indexMirror ? ` · ${data.value.indexMirror}` : '';
  return `索引 ${stamp}${mirror}`;
});
const catalog = computed(() => (data.value?.plugins || []).map(p => ({
  ...p, ...presentation(p), name: p.name,
})));
// 核心组件有专门的更新确认流程，独立展示，不占普通插件的分页名额。
const hostPlugins = computed(() => catalog.value.filter(p => p.self || p.core || p.hostUi));
const listPlugins = computed(() => catalog.value.filter(p => !p.self && !p.core && !p.hostUi));
const tags = computed(() => [...new Set(listPlugins.value.flatMap(p => p.tags || []))]);
const matches = (p, term) => [p.title, p.name, p.summary, p.description, authorName(p.author), ...(p.tags || [])]
  .join(' ').toLowerCase().includes(term.trim().toLowerCase());
const shortcuts = computed(() => ['维度', '反作弊', '地图', 'QQ'].filter(word => listPlugins.value.some(p => matches(p, word))));
const visibleCore = computed(() => {
  if (tab.value === 'core') return hostPlugins.value.filter(p => matches(p, coreQuery.value));
  if (tab.value !== 'browse' || tag.value || !query.value.trim()) return [];
  return hostPlugins.value.filter(p => matches(p, query.value));
});
const filtered = computed(() => {
  if (tab.value === 'core') return [];
  const results = listPlugins.value.filter(p =>
    (tab.value !== 'favorites' || p.favorite) &&
    (!tag.value || p.tags?.includes(tag.value)) && matches(p, query.value));
  if (sort.value === '最近发布') results.sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0));
  if (sort.value === '名称排序') results.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  if (sort.value === '更新优先') results.sort((a, b) => Number(!!b.hasUpdate) - Number(!!a.hasUpdate));
  return results;
});
watch(tags, values => { if (tag.value && !values.includes(tag.value)) tag.value = ''; });
const shown = computed(() => filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize));
const selectedDetail = computed(() => catalog.value.find(p => p.name === detail.value));
watch([query, tag, tab, sort], () => { page.value = 1; });
watch(() => filtered.value.length, n => { page.value = Math.min(page.value, Math.max(1, Math.ceil(n / pageSize))); });
function authorName(author) { return typeof author === 'string' ? author : author?.name || ''; }
function publishedDate(value) {
  if (!value || !Number.isFinite(new Date(value).getTime())) return '';
  return new Date(value).toLocaleDateString('zh-CN');
}

/**
 * 市场自身与核心件（base）的"更新影响"。
 *
 * 更新说明直接展示在卡片中；这两类还需要确认生效影响：
 *   - 市场自身：它正在被替换，页面里的旧界面不会自己变新；
 *   - base：它的 C# 半是游戏服上的核心件，更新会重新同步 Base.dll，而接收端不随插件走。
 * 详情与确认框使用相同的影响说明。
 */
const SELF_EFFECTS = [
  '服务端半：热重载后立即生效，插件管理入口不中断',
  '前端半：当前页面仍是更新前加载的旧界面，刷新页面后加载新界面',
  '更新任务按顺序执行，市场自身更新后仍保留待执行队列',
];
const CORE_EFFECTS = [
  '面板半：刷新页面后加载新界面，刷新前仍按旧界面显示',
  '游戏服：Base.dll 会按哈希自动同步，世界启动向导 / 控制台 / 玩家管理都依赖它',
  '接收端（TsWebHost）不随插件更新提升，落后时按发行包升级',
  '其它插件与已保存数据不受影响',
];
/** 宿主前端通过专用投放通道生效。 */
const HOST_UI_EFFECTS = [
  '通过前端投放通道，仅替换面板 public/ 静态资源',
  '保留正在运行的 Web 后端；刷新页面后加载新界面',
  '投放前校验完整性并备份，投放失败恢复旧前端',
];
const effectsOf = (plugin) => (plugin?.self ? SELF_EFFECTS : plugin?.core ? CORE_EFFECTS : plugin?.hostUi ? HOST_UI_EFFECTS : []);
const confirmTitle = (plugin) => (plugin?.self ? '更新插件市场' : plugin?.core ? '更新基础功能（核心件）' : plugin?.hostUi ? '投放宿主前端' : '更新插件');
const updateLabel = plugin => taskLabel(plugin);
async function favorite(p) {
  if (favoriteBusy.value || busy.value) return;
  favoriteBusy.value = p.name;
  try {
    await host.api('/api/market/favorite', { method: 'POST', json: { name: p.name, favorite: !p.favorite } });
    if (!disposed) {
      // Update the acknowledged favorite in place so the grid and keyboard focus survive.
      const plugins = (data.value?.plugins || []).map(entry =>
        entry.name === p.name ? { ...entry, favorite: !p.favorite } : entry);
      data.value = { ...data.value, plugins };
      justSaved.value = p.favorite ? '' : p.name;
    }
  } catch (err) { if (!disposed) host.state.notice = err.message; }
  finally { favoriteBusy.value = ''; }
}
async function execute(p, action) {
  if (busy.value || taskBlocked(p.name) || p.compatible === false || !['install', 'update'].includes(action)) return;
  if (p.missingDeps?.length) { depPrompt.value = { plugin: p, action }; return; }
  if (action === 'update' && (p.self || p.core || p.hostUi)) { confirmAction.value = { plugin: p, action }; return; }
  await run(p, action);
}
async function run(p, action, withDeps = false) {
  if (busy.value || taskBlocked(p.name)) return;
  busy.value = p.name;
  try {
    await enqueueTask(p, action, withDeps);
    confirmAction.value = null; depPrompt.value = null; detail.value = null;
    submittedTask.value = { name: p.name, title: p.title || p.name, action };
  } catch (err) {
    if (err.code === 'missing-deps') depPrompt.value = { plugin: { ...p, missingDeps: err.deps || [] }, action };
    else host.state.notice = err.message || `${action === 'install' ? '安装' : '更新'}失败`;
  } finally { busy.value = ''; }
}


/* ══════════════ 「已安装」页签 ══════════════ */

/** 已安装列表 + 各服状态（进入页签才拉，浏览市场时不多一次请求） */
async function loadInstalled(quiet = false) {
  if (disposed) return;
  const request = ++installedRequest;
  installedReading = true;
  if (!quiet) installedLoading.value = true;
  try {
    const result = await host.api('/api/market/installed');
    if (disposed || request !== installedRequest) return;
    installed.value = result;
    installedError.value = '';
  } catch (err) {
    if (!disposed && request === installedRequest) installedError.value = err.message || '读取已安装插件失败';
  } finally {
    if (!disposed && request === installedRequest) {
      installedLoading.value = false;
      installedReading = false;
    }
  }
}
watch(tab, (value) => {
  // 每次进入都重拉：别处（已安装插件页/终端）刚改过状态时，这里不能拿着旧快照
  if (value === 'installed' && !installedLoading.value) loadInstalled();
});

function activationLabel(item) {
  if (item.removing) return '等待撤下';
  if (item.enabled) return '已启用';
  if (!item.requestedEnabled) return '已禁用';
  if (item.backendState === 'waiting') return '等待依赖';
  if (item.backendState === 'failed') return '启用失败';
  if (item.backendState === 'missing') return '后端缺失';
  return item.pending || item.backendState === 'initializing' ? '初始化中' : '尚未就绪';
}
function toggleLabel(item) {
  if (!item.requestedEnabled) return '启用';
  return item.enabled ? '禁用' : '取消启用';
}

/** 卡片展示对象：补中文名/图标/简述；version 指向市场版本（更新提示读它） */
const instItems = computed(() => (installed.value?.items || []).map((item) => ({
  ...item,
  ...(presentation(item) || {}),
  name: item.name,
  version: item.marketVersion || item.version,
  currentVersion: item.currentVersion || item.version,
  installedVersion: item.currentVersion || item.version,
  requestedEnabled: item.requestedEnabled ?? item.enabled,
  installed: true,
})));
const instServers = computed(() => installed.value?.servers || []);
const instFiltered = computed(() => instItems.value.filter((item) => {
  if (instFilter.value === 'dll' && !item.hasDll) return false;
  if (instFilter.value === 'on' && !item.enabled) return false;
  if (instFilter.value === 'off' && (item.requestedEnabled || item.removing)) return false;
  if (instFilter.value === 'unready' && (!item.requestedEnabled || item.enabled)) return false;
  if (instFilter.value === 'upd' && !item.hasUpdate) return false;
  const text = `${item.title || ''} ${item.name} ${item.summary || ''} ${item.description || ''}`.toLowerCase();
  return text.includes(instQuery.value.trim().toLowerCase());
}));
const instShown = computed(() => instFiltered.value.slice((instPage.value - 1) * pageSize, instPage.value * pageSize));
const instPinned = computed(() => instShown.value.filter((item) => item.hasUpdate));
const instRest = computed(() => instShown.value.filter((item) => !item.hasUpdate));
/**
 * 本页要渲染的行：分区标题 + 卡片交替。
 * 分区标题塞在同一个 grid 里（`grid-column: 1 / -1`），这样"可更新置顶"不必拆成两个 grid。
 */
const instRows = computed(() => {
  const rows = [];
  if (instPinned.value.length) {
    rows.push({ kind: 'head', id: 'pin', label: `可更新 · ${instPinned.value.length}`, note: '' });
    for (const item of instPinned.value) rows.push({ kind: 'item', id: item.name, item });
  }
  if (instRest.value.length) {
    rows.push({ kind: 'head', id: 'rest', label: instPinned.value.length ? '已是最新' : '全部', note: `· ${instRest.value.length}` });
    for (const item of instRest.value) rows.push({ kind: 'item', id: item.name, item });
  }
  return rows;
});
const instPages = computed(() => Math.max(1, Math.ceil(instFiltered.value.length / pageSize)));
const instUpdatable = computed(() => installed.value?.updatable ?? instItems.value.filter((i) => i.hasUpdate).length);
/**
 * 页签徽标 = 可更新数量。
 * 已加载「已安装」数据后以它为准（"已安装且有更新"）；未加载时用市场列表的近似值
 * （`list()` 的 hasUpdate 本来就只对已安装的插件成立），这样不进页签也能看到徽标。
 */
const marketUpdatable = computed(() => (installed.value ? instUpdatable.value : catalog.value.filter(p => p.hasUpdate).length));
/** 分页按钮角标：这一页里有几个可更新 */
function pageBadge(pageNo) {
  return instFiltered.value.slice((pageNo - 1) * pageSize, pageNo * pageSize).filter((i) => i.hasUpdate).length;
}
watch([instQuery, instFilter], () => { instPage.value = 1; deployPanel.value = ''; });
watch(() => instFiltered.value.length, (n) => {
  instPage.value = Math.min(instPage.value, Math.max(1, Math.ceil(n / pageSize)));
});

function serverEnabled(item, serverId) { return item.sync?.[serverId]?.excluded !== true; }
function openDeploy(item) {
  if (deployPanel.value === item.name) { deployPanel.value = ''; return; }
  deployPanel.value = item.name;
}

/** 统一收尾：刷新已安装列表 + 市场列表（页签徽标跟着变）+ 宿主插件状态 */
async function afterInstalledChange() {
  await Promise.all([loadInstalled(), refresh()]);
  try { await host.syncPlugins(); } catch { /* 同步失败不影响已完成的动作 */ }
}

async function toggleEnabled(item, enable = !item.requestedEnabled) {
  if (instBusy.value) return;
  instBusy.value = item.name;
  try {
    const result = await host.api('/api/market/enable', { method: 'POST', json: { name: item.name, enabled: enable } });
    await afterInstalledChange();
    const current = result.ready == null ? instItems.value.find(p => p.name === item.name) : result;
    if (current) host.state.notice = `${item.title || item.name} ${activationLabel(current)}`;
  } catch (err) {
    host.state.notice = err.message || `${enable ? '启用' : '禁用'}失败`;
    await loadInstalled(true);
  } finally { instBusy.value = ''; }
}

/** 已安装页的更新：宿主前端走投放通道，其余走注册表更新，成功后刷新已安装列表 */
async function updateInstalled(item) { await execute(item, 'update'); }

async function setServerEnabled(item, server, event) {
  const enabled = event.target.checked;
  // Keep the last saved intent visible until the request has been accepted.
  event.target.checked = serverEnabled(item, server.id);
  if (instBusy.value || taskBlocked(item.name)) return;
  instBusy.value = item.name;
  deploySaving.value = server.id;
  deployFailure.value = null;
  installedRequest++;
  installedLoading.value = false;
  installedReading = false;
  try {
    const result = await host.api(`/api/market/${enabled ? 'deploy' : 'undeploy'}`, {
      method: 'POST', headers: { 'x-server-id': server.id },
      json: enabled ? { name: item.name, serverIds: [server.id] } : { name: item.name, serverId: server.id },
    });
    const failure = result.failed?.find(f => f.serverId === server.id);
    if (failure) throw new Error(failure.error || '服务器启用失败');
    if (disposed) return;
    const saved = installed.value?.items.find(p => p.name === item.name);
    if (saved) {
      saved.sync ||= {};
      saved.sync[server.id] = { ...saved.sync[server.id], excluded: !enabled, phase: 'queued' };
    }
    const waiting = !server.connected || server.enabled === false;
    if (enabled && !item.enabled) host.state.notice = `${server.name} 分服设置已保存，待插件全局启用并就绪后同步`;
    else if (waiting) host.state.notice = `${server.name}：${item.title || item.name} 待服务器连接后${enabled ? '同步' : '卸载 DLL'}`;
    await loadInstalled(true);
  } catch (err) {
    if (!disposed) deployFailure.value = {
      name: item.name, id: server.id, message: err.message || '请求失败，请重试',
    };
  } finally { instBusy.value = ''; deploySaving.value = ''; }
}

async function confirmUninstallNow() {
  const item = uninstallTarget.value;
  if (!item || instBusy.value) return;
  instBusy.value = item.name;
  try {
    await host.api('/api/market/uninstall', { method: 'POST', json: { name: item.name } });
    uninstallTarget.value = null;
    host.state.notice = item.hasDll || Object.keys(item.sync || {}).length
      ? `${item.title || item.name} 卸载已提交，宿主将核对各服的撤下结果（数据保留）`
      : `${item.title || item.name} 已卸载（数据保留）`;
    await afterInstalledChange();
  } catch (err) {
    host.state.notice = err.message || '卸载失败';
  } finally { instBusy.value = ''; }
}

const tasks = useMarketTasks(host, () => Promise.all([refresh(), loadInstalled(true)]));
const taskView = reactive(tasks);
const { taskBlocked, taskLabel, taskActive, taskSummaryPercent, runningTasks, enqueueTask, recentlyCompleted } = tasks;
const showCompletion = computed(() => recentlyCompleted.value.size > 0 && !taskActive.value && !tasks.taskWaiting.value.length);
const taskTitle = computed(() => showCompletion.value ? `${recentlyCompleted.value.size} 项已安装` : '更新任务');

</script>

<template>
  <div class="market-page">
    <header ref="marketHeading" class="market-heading"
      :class="{ 'is-searching': searchable && searchText.trim(), 'is-compact': !searchable }">
      <MarketLandscape v-if="searchable" />
      <div class="market-heading-title">
        <h1>插件市场</h1>
        <span v-if="searchable && data">{{ tab === 'core' ? hostPlugins.length + ' 个核心组件' : listPlugins.length + ' 款插件' }}</span>
      </div>
      <div v-if="searchable" class="market-search-area">
        <div class="market-search" role="search" @click.self="searchInput?.focus()">
          <MarketIcon name="search" />
          <input ref="searchInput" v-model="searchText" type="search" autocomplete="off" aria-keyshortcuts="/"
            :placeholder="searchLabel === '搜索插件' ? '搜索插件、功能或关键词' : searchLabel"
            :aria-label="searchLabel" @keydown.esc="clearSearch" @keydown.enter="!$event.isComposing && searchInput.blur()" />
          <button v-if="searchText" type="button" class="market-search-clear" aria-label="清空搜索" @click="clearSearch">
            <MarketIcon name="close" />
          </button>
          <kbd v-else aria-hidden="true">/</kbd>
        </div>
        <div v-if="shortcuts.length" class="market-quick">
          <span>快捷搜索</span>
          <button v-for="term in shortcuts" :key="term" @click="searchAll(term)">{{ term }}</button>
        </div>
      </div>
    </header>
    <div class="market-nav">
      <div class="market-tabs" aria-label="插件范围">
        <button v-for="item in tabs" :key="item.id" :aria-pressed="tab === item.id" @click="tab = item.id">
          {{ item.title }}
          <span v-if="item.id === 'installed' && marketUpdatable" class="tab-badge" :title="marketUpdatable + ' 项可更新'">{{ marketUpdatable }}</span>
        </button>
      </div>
      <div class="market-heading-actions market-catalog-tools">
        <MarketUpdateStatus :queue="taskView" :submitted="submittedTask" :show-summary="tab !== 'tasks'" @dismiss="submittedTask = null" @tasks="tab = 'tasks'" />
        <button class="market-about-link" :aria-pressed="tab === 'about'" aria-label="关于" title="关于与设置" @click="tab = 'about'">
          <MarketIcon name="info" /><span>关于</span>
        </button>
        <button class="market-refresh" :aria-busy="refreshing || loading" aria-label="刷新索引"
          :title="indexFreshness ? '刷新索引 · ' + indexFreshness : '刷新索引'" :disabled="loading || refreshing || !!busy" @click="reloadIndex">
          <MarketIcon name="refresh" />
        </button>
        <button class="market-task-link" :class="{ 'is-current': tab === 'tasks', 'is-complete': showCompletion }"
          :title="taskTitle" :aria-label="showCompletion ? taskTitle + '，查看更新任务' : '更新任务'"
          :aria-pressed="tab === 'tasks'" :aria-current="tab === 'tasks' ? 'page' : undefined" @click="tab = 'tasks'">
          <span v-if="tab !== 'tasks' && taskActive" class="queue-mini-ring" :class="{ 'is-indeterminate': taskSummaryPercent === null }" role="progressbar" aria-label="当前更新任务进度" :aria-valuenow="taskSummaryPercent === null ? undefined : taskSummaryPercent" aria-valuemin="0" aria-valuemax="100"><svg class="queue-arc" viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="19" class="queue-track"/><circle cx="22" cy="22" r="19" class="queue-fill" stroke-dasharray="119.38" :stroke-dashoffset="119.38 * (1 - (taskSummaryPercent ?? 25) / 100)"/></svg><MarketIcon name="download"/></span>
          <MarketIcon v-else :name="showCompletion ? 'check' : 'download'"/>
          <span class="market-task-label" aria-live="polite">{{ taskTitle }}</span>
          <span v-if="runningTasks.length" class="queue-task-count">{{ runningTasks.length }}</span>
        </button>
      </div>
    </div>
    <p v-if="data?.configError" class="error" role="alert">{{ data.configError }}</p>
    <p v-if="searchScope" class="market-search-scope">
      在{{ searchScope }}中搜索
      <button @click="searchAll(searchText)">搜索全部插件</button>
    </p>

    <!-- ════════ 已安装 ════════ -->
    <MarketTaskPage v-if="tab === 'tasks'" @browse="query = ''; tag = ''; tab = 'browse'" :queue="taskView" @detail="detail = $event" />
    <MarketAbout v-else-if="tab === 'about'" :updatable="marketUpdatable" :settings="{ ...settings, installedCount: installed?.items?.length ?? settings.installedCount, indexUpdated: data?.indexUpdated || settings.indexUpdated }" :saving="settingsSaving" :error="settingsError" @save="saveSettings" />
    <template v-else-if="tab === 'installed'">
      <div class="market-toolbar">
        <div class="market-tags" aria-label="已安装筛选">
          <button :aria-pressed="instFilter === 'all'" @click="instFilter = 'all'">全部</button>
          <button :aria-pressed="instFilter === 'on'" @click="instFilter = 'on'">已启用</button>
          <button :aria-pressed="instFilter === 'unready'" @click="instFilter = 'unready'">未就绪</button>
          <button :aria-pressed="instFilter === 'off'" @click="instFilter = 'off'">已禁用</button>
          <button :aria-pressed="instFilter === 'dll'" @click="instFilter = 'dll'">支持分服</button>
          <button :aria-pressed="instFilter === 'upd'" @click="instFilter = 'upd'">可更新</button>
        </div>
        <p class="market-result" role="status" aria-live="polite">
          <strong>{{ instFiltered.length }}</strong> 个插件
        </p>
      </div>

      <p v-if="installedError" class="error" role="alert">
        {{ installedError }}
        <button class="secondary" @click="loadInstalled()">重新读取</button>
      </p>
      <p v-if="installedLoading && !installed" class="ui-loading" role="status">正在读取已安装插件…</p>

      <template v-if="installed">
        <div class="market-grid inst-list">
          <template v-for="(row, i) in instRows" :key="row.id">
            <div v-if="row.kind === 'head'" class="inst-sec">
              <span>{{ row.label }}</span>
              <em v-if="row.note">{{ row.note }}</em>
            </div>
            <article v-else class="inst-card" :class="{ 'is-expanded': deployPanel === row.item.name, 'is-off': !row.item.enabled, 'is-complete': recentlyCompleted.has(row.item.name) }"
              :data-installed="row.item.name" :data-tone="row.item.hostUi ? 'blue' : row.item.self ? 'jade' : row.item.tone"
              :style="{ '--phase': -i * 1.37 + 's', '--offset': -i * 1.37 + 's' }">
              <div class="market-card-head">
                <div class="inst-art">
                  <MarketCoreArt v-if="row.item.hostUi || row.item.self || row.item.core" :kind="row.item.name"/>
                  <MarketPluginArt v-else :icon="row.item.icon" :active="taskActive?.name === row.item.name" />
                </div>
                <div class="market-identity">
                  <div class="inst-title" :title="row.item.summary || row.item.description">
                    {{ row.item.title }}
                    <span v-if="row.item.hostUi" class="market-flag is-hostui">前端</span>
                    <span v-else-if="row.item.self" class="market-flag is-self">市场自身</span>
                    <span v-else-if="row.item.core" class="market-flag is-core">核心件</span>
                    <span class="inst-state" :class="{ 'is-pending': row.item.requestedEnabled && !row.item.enabled }">{{ activationLabel(row.item) }}</span>
                  </div>
                  <div class="market-subtitle">
                    <span>v{{ row.item.currentVersion }}</span>
                    <button v-if="row.item.hasUpdate" class="inst-notes" :aria-expanded="releasePanel === row.item.name"
                      @click="releasePanel = releasePanel === row.item.name ? '' : row.item.name">
                      → v{{ row.item.marketVersion }} <span>{{ releasePanel === row.item.name ? '收起说明' : '版本说明' }}</span><MarketIcon name="chevron"/>
                    </button>
                    <span v-else-if="row.item.name !== row.item.title">{{ row.item.name }}</span>
                  </div>
                  <div v-if="row.item.requestedEnabled && !row.item.enabled && row.item.error" class="inst-error" role="status">{{ row.item.error }}</div>
                </div>
              </div>
              <div class="inst-actions">
                <MarketUpdateButton v-if="row.item.hasUpdate" button-class="inst-update" :enabled="canSchedule" :disabled="!!instBusy || busy === row.item.name || taskBlocked(row.item.name)" :label="taskLabel(row.item)" @update="updateInstalled(row.item)" @schedule="openSchedule(row.item)"><MarketIcon name="upgrade"/></MarketUpdateButton>
                <button v-if="row.item.requestedEnabled && ['failed', 'missing'].includes(row.item.backendState)" class="inst-enable"
                  :disabled="!!instBusy || taskBlocked(row.item.name)" @click="toggleEnabled(row.item, true)">重试启用</button>
                <button v-if="!row.item.removing" :class="row.item.requestedEnabled ? 'secondary' : 'inst-enable'" :disabled="!!instBusy || taskBlocked(row.item.name)"
                  @click="toggleEnabled(row.item)" :aria-label="toggleLabel(row.item) + row.item.title">
                  <MarketIcon name="power"/>
                  {{ instBusy === row.item.name && !deploySaving ? '处理中…' : toggleLabel(row.item) }}
                </button>
                <button v-if="row.item.canUninstall" class="inst-uninstall" :disabled="!!instBusy || taskBlocked(row.item.name)"
                  @click="uninstallTarget = row.item" :aria-label="'卸载' + row.item.title"><MarketIcon name="trash"/>卸载</button>
              </div>
              <section v-if="row.item.hasUpdate" :hidden="releasePanel !== row.item.name" class="market-release-notes market-release-preview">
                <h3>v{{ row.item.marketVersion }} 更新说明</h3>
                <p>{{ row.item.releaseNotes?.trim() || '该版本尚未提供更新说明。' }}</p>
              </section>
              <MarketDeployment v-if="row.item.hasDll" :item="row.item" :servers="instServers"
                :expanded="deployPanel === row.item.name" :locked="!!instBusy || taskBlocked(row.item.name)"
                :saving="instBusy === row.item.name ? deploySaving : ''"
                :failure="deployFailure?.name === row.item.name ? deployFailure : null"
                @toggle="openDeploy(row.item)" @change="(server, event) => setServerEnabled(row.item, server, event)" />
              <span v-else class="panel-only"><MarketIcon name="panel"/>仅面板</span>
            </article>
          </template>
        </div>

        <div v-if="!instFiltered.length" class="market-empty">
          <MarketIcon name="search" />
          <p>没有匹配的已安装插件。</p>
          <button @click="instQuery = ''; instFilter = 'all'">查看全部</button>
        </div>

        <!-- 分页：页码上带"本页可更新"角标 -->
        <div v-if="instFiltered.length && (instPages > 1 || pageBadge(1))" class="market-pager inst-pager">
          <button v-for="n in instPages" :key="n" class="inst-pg" :aria-current="n === instPage ? 'page' : undefined"
            @click="changePage(n)">
            {{ n }}<span v-if="pageBadge(n)" class="inst-pg-badge">{{ pageBadge(n) }}</span>
          </button>
        </div>
      </template>
    </template>

    <UiResource v-else :loading="loading && !data" :error="error" @retry="refresh">
      <div v-if="tab !== 'core'" class="market-toolbar market-browse-tools">
        <p class="market-result" role="status" aria-live="polite">{{ query.trim() ? '找到 ' : '' }}{{ filtered.length + visibleCore.length }} 个插件</p>
        <label class="market-picker">
          <MarketIcon name="settings" /><span>{{ tag || '全部分类' }}</span><MarketIcon name="chevron" />
          <select v-model="tag" class="market-category" aria-label="选择分类">
            <option value="">全部分类</option>
            <option v-for="item in tags" :key="item" :value="item">{{ item }}</option>
          </select>
        </label>
        <label class="market-picker">
          <MarketIcon name="sort" /><span>{{ sort }}</span><MarketIcon name="chevron" />
          <select v-model="sort" class="market-sort" aria-label="排序">
            <option v-for="item in sortOptions" :key="item">{{ item }}</option>
          </select>
        </label>
      </div>
      <MarketCore v-if="visibleCore.length" v-model:expanded="coreExpanded" :plugins="visibleCore"
        :queue="taskView" :busy="!!busy" :can-schedule="canSchedule" :refreshing="refreshing || loading"
        @detail="detail = $event" @update="execute($event, 'update')" @schedule="openSchedule" />
      <div v-else-if="tab === 'core'" class="market-empty">
        <MarketIcon name="search" />
        <p>{{ coreQuery.trim() ? '没有匹配的核心组件。' : '当前索引没有核心组件。' }}</p>
        <button v-if="coreQuery" @click="coreQuery = ''">查看全部核心组件</button>
      </div>
      <div v-if="shown.length" class="market-grid">
        <article v-for="(plugin, i) in shown" :key="plugin.name" class="market-card"
          :class="{ 'is-complete': recentlyCompleted.has(plugin.name) }"
          :data-plugin="plugin.name" :data-tone="plugin.tone" :style="{ '--phase': -i * 1.37 + 's' }"
          @pointermove="followPointer">
          <MarketPluginArt :icon="plugin.icon" :active="taskActive?.name === plugin.name"/>
          <div class="market-identity">
            <button class="market-title market-detail-link" :aria-label="'查看' + plugin.title + '详情'" @click="detail = plugin.name">{{ plugin.title }}</button>
            <span v-if="plugin.tags?.length || plugin.bundled || plugin.name !== plugin.title" class="market-subtitle">
              {{ plugin.tags?.join(' · ') || (plugin.bundled ? '内置插件' : plugin.name) }}
            </span>
            <span v-if="plugin.missingDeps?.length" class="market-flag is-dep" :title="'需要先安装依赖：' + plugin.missingDeps.map(d => d.name).join('、')">需依赖 {{ plugin.missingDeps.length }}</span>
          </div>
          <button class="market-star" :class="{ saved: plugin.favorite, 'just-saved': justSaved === plugin.name }" @animationend="justSaved = ''" :aria-label="(plugin.favorite ? '取消收藏' : '收藏') + plugin.title" :aria-pressed="!!plugin.favorite" :disabled="!!favoriteBusy || !!busy" @click="favorite(plugin)"><MarketIcon name="star" /></button>
          <div class="market-summary">
            <span v-if="plugin.hasUpdate" class="market-release-preview">
              <b>v{{ plugin.version }} 更新说明</b> {{ plugin.releaseNotes?.trim() || '该版本尚未提供更新说明。' }}
            </span>
            <span v-else class="market-description">{{ plugin.summary || plugin.description || '暂无介绍' }}</span>
            <p v-if="plugin.compatibilityError" class="error" role="status">{{ plugin.compatibilityError }}</p>
          </div>
          <div class="market-card-footer">
            <div class="market-meta">
              <span :title="'市场版本：' + (plugin.version || '未知')">{{ plugin.version ? 'v' + plugin.version : '未知版本' }}</span>
              <span v-if="packageSize(plugin.size)" title="安装包大小">{{ packageSize(plugin.size) }}</span>
            </div>
            <div class="market-card-actions">
              <span v-if="plugin.removing" class="market-installed">等待撤下</span>
              <span v-else-if="plugin.installed" class="market-installed">
                <MarketIcon name="check" />{{ recentlyCompleted.has(plugin.name) ? '已完成' : plugin.hasUpdate && plugin.installedVersion ? '已装 ' + plugin.installedVersion : '已安装' }}
              </span>
              <button v-if="!plugin.installed" class="market-install" :disabled="!!busy || plugin.compatible === false || taskBlocked(plugin.name)" @click="execute(plugin, 'install')"><MarketIcon name="download" />{{ taskLabel(plugin, '安装') }}</button>
              <MarketUpdateButton v-else-if="plugin.hasUpdate" :enabled="canSchedule" :disabled="!!busy || plugin.compatible === false || taskBlocked(plugin.name)" :label="updateLabel(plugin)" @update="execute(plugin, 'update')" @schedule="openSchedule(plugin)"><MarketIcon name="upgrade"/></MarketUpdateButton>
            </div>
          </div>
        </article>
      </div>
      <div v-if="tab !== 'core' && !filtered.length && !visibleCore.length" class="market-empty"><MarketIcon name="search" /><p>没有匹配的插件。</p><button @click="searchAll('')">查看全部插件</button></div>
      <MarketPager v-if="filtered.length > pageSize" :page="page" @update:page="changePage" :total="filtered.length" :size="pageSize" />
      <p v-if="indexFreshness" class="market-index-line">{{ indexFreshness }}</p>
    </UiResource>

    <UiModal v-if="selectedDetail" :title="selectedDetail.title" @close="detail = null">
      <div class="market-plugin-detail">
        <div class="market-detail-heading">
          <span class="market-icon" :data-tone="selectedDetail.tone"><MarketIcon :name="selectedDetail.icon" /></span>
          <span class="market-name">{{ selectedDetail.name }} · v{{ selectedDetail.version }}</span>
        </div>
        <p>{{ selectedDetail.description || selectedDetail.summary || '暂无介绍' }}</p>
        <section v-if="selectedDetail.releaseNotes?.trim() || selectedDetail.hasUpdate" class="market-release-notes" aria-label="版本更新说明">
          <h3>v{{ selectedDetail.version }} 更新说明</h3>
          <p>{{ selectedDetail.releaseNotes?.trim() || '该版本尚未提供更新说明。' }}</p>
        </section>
        <dl>
          <div><dt>分类</dt><dd>{{ (selectedDetail.tags || []).join(' / ') || '未分类' }}</dd></div>
          <div v-if="authorName(selectedDetail.author)"><dt>作者</dt><dd>{{ authorName(selectedDetail.author) }}</dd></div>
          <div v-if="packageSize(selectedDetail.size)"><dt>安装包</dt><dd>{{ packageSize(selectedDetail.size) }}</dd></div>
          <div v-if="publishedDate(selectedDetail.publishedAt)"><dt>发布时间</dt><dd>{{ publishedDate(selectedDetail.publishedAt) }}</dd></div>
          <div v-if="selectedDetail.installedVersion"><dt>已安装版本</dt><dd>{{ selectedDetail.installedVersion }}</dd></div>
        </dl>
        <ul v-if="effectsOf(selectedDetail).length" class="market-effects">
          <li v-for="line in effectsOf(selectedDetail)" :key="line">{{ line }}</li>
        </ul>
        <div class="actions">
          <span v-if="selectedDetail.removing" class="market-installed">等待撤下</span>
          <span v-else-if="selectedDetail.installed" class="market-installed"><MarketIcon name="installed" />已安装</span>
          <button v-if="!selectedDetail.installed" class="primary" :disabled="!!busy || selectedDetail.compatible === false || taskBlocked(selectedDetail.name)" @click="execute(selectedDetail, 'install')">{{ taskLabel(selectedDetail, '安装') }}</button>
          <MarketUpdateButton v-else-if="selectedDetail.hasUpdate" button-class="primary" :enabled="canSchedule" :disabled="!!busy || selectedDetail.compatible === false || taskBlocked(selectedDetail.name)" :label="updateLabel(selectedDetail)" @update="execute(selectedDetail, 'update')" @schedule="openSchedule(selectedDetail)" />
        </div>
      </div>
    </UiModal>
    <UiModal v-if="confirmAction" :title="confirmTitle(confirmAction.plugin)" @close="confirmAction = null">
      <div class="market-confirm">
        <p class="market-confirm-target">{{ confirmAction.plugin.title }} · v{{ confirmAction.plugin.installedVersion || '未知' }} → v{{ confirmAction.plugin.version }}</p>
        <section class="market-release-notes" aria-label="版本更新说明">
          <h3>v{{ confirmAction.plugin.version }} 更新说明</h3>
          <p>{{ confirmAction.plugin.releaseNotes?.trim() || '该版本尚未提供更新说明。' }}</p>
        </section>
        <ul v-if="effectsOf(confirmAction.plugin).length" class="market-effects">
          <li v-for="line in effectsOf(confirmAction.plugin)" :key="line">{{ line }}</li>
        </ul>
        <div class="actions">
          <button class="secondary" @click="confirmAction = null">取消</button>
          <button class="primary" :disabled="!!busy" @click="run(confirmAction.plugin, confirmAction.action)">{{ busy ? '提交中…' : confirmAction.plugin.hostUi ? '投放前端' : '更新' }}</button>
        </div>
      </div>
    </UiModal>
    <UiModal v-if="uninstallTarget" title="卸载插件" @close="uninstallTarget = null">
      <div class="market-confirm">
        <p class="market-confirm-target">{{ uninstallTarget.title || uninstallTarget.name }} · v{{ uninstallTarget.currentVersion }}</p>
        <p class="market-deps-intro">
          卸载将停用插件并撤下各服的 DLL，<strong>配置与数据保留</strong>。
          <template v-if="uninstallTarget.requires?.length">它的依赖（{{ uninstallTarget.requires.join('、') }}）不受影响。</template>
        </p>
        <div class="actions">
          <button class="secondary" @click="uninstallTarget = null">取消</button>
          <button class="inst-danger" :disabled="!!instBusy" @click="confirmUninstallNow">
            {{ instBusy === uninstallTarget.name ? '卸载中…' : '确认卸载' }}
          </button>
        </div>
      </div>
    </UiModal>
    <UiModal v-if="depPrompt" title="需要先下载依赖" @close="depPrompt = null">
      <div class="market-confirm">
        <p class="market-confirm-target">{{ depPrompt.plugin.title }} · {{ depPrompt.action === 'install' ? '安装' : '更新到' }} v{{ depPrompt.plugin.version }}</p>
        <section v-if="depPrompt.action === 'update'" class="market-release-notes" aria-label="版本更新说明">
          <h3>v{{ depPrompt.plugin.version }} 更新说明</h3>
          <p>{{ depPrompt.plugin.releaseNotes?.trim() || '该版本尚未提供更新说明。' }}</p>
        </section>
        <ul v-if="depPrompt.action === 'update' && effectsOf(depPrompt.plugin).length" class="market-effects">
          <li v-for="line in effectsOf(depPrompt.plugin)" :key="line">{{ line }}</li>
        </ul>
        <p class="market-deps-intro">将先安装以下依赖，再{{ depPrompt.action === 'install' ? '安装' : '更新' }}此插件：</p>
        <ul class="market-deps">
          <li v-for="dep in depPrompt.plugin.missingDeps" :key="dep.name">
            <b>{{ dep.name }}</b>
            <span v-if="dep.version">v{{ dep.version }}</span>
            <span v-if="packageSize(dep.size)" class="market-dep-size">{{ packageSize(dep.size) }}</span>
          </li>
        </ul>
        <div class="actions">
          <button class="secondary" @click="depPrompt = null">取消</button>
          <button class="primary" :disabled="!!busy" @click="run(depPrompt.plugin, depPrompt.action, true)">{{ busy ? '提交中…' : depPrompt.action === 'install' ? '安装' : '更新' }}</button>
        </div>
      </div>
    </UiModal>
    <MarketScheduleDialog v-if="scheduleTarget" :plugin="scheduleTarget" :busy="scheduleBusy" :error="scheduleError" @close="scheduleTarget = null" @confirm="confirmSchedule" />
  </div>
</template>

<style scoped>
.market-page {
  container: market / inline-size;
  --market-line: color-mix(in srgb, var(--border) 70%, var(--border-light));
  --market-tint: color-mix(in srgb, var(--primary) 10%, var(--surface-solid));
  --market-shadow: 0 2px 4px #12133904, 0 5px 16px #12133903;
  min-width: 0; max-width: 1220px; margin: 0 auto; padding-bottom: 24px;
}
.market-heading {
  position: relative; isolation: isolate; overflow: hidden; scroll-margin-top: 12px;
  display: flex; flex-direction: column; justify-content: center; gap: 16px;
  min-height: 235px; padding: 26px 4%; border-radius: 21px; background: #231947; color: #fff;
  box-shadow: var(--market-shadow);
}
.market-heading-title, .market-search-area { position: relative; }
.market-heading-title { display: flex; align-items: center; gap: 14px; }
.market-heading h1 { margin: 0; font-size: 32px; line-height: 1.35; font-weight: 700; letter-spacing: .025em; text-shadow: 0 2px 5px #251d4a55; }
.market-heading-title span { font-size: 13px; color: #ddd8ff; border-left: 1px solid #ffffff48; padding-left: 14px; margin-top: 5px; }
.market-heading.is-compact { min-height: 0; padding: 0; background: none; box-shadow: none; color: var(--text); }
.market-heading.is-compact h1 { font-size: 25px; text-shadow: none; }
.market-search-area { width: min(56%, 560px); }
.market-search {
  display: flex; align-items: center; gap: 10px; height: 54px; padding: 0 10px 0 18px;
  border: 1px solid #fffe; border-radius: 14px; color: #766b92; background: #fffcff;
  box-shadow: 0 7px 28px #0d063b4d; cursor: text; color-scheme: light;
}
.market-search:focus-within { box-shadow: 0 0 0 4px #c1acff5c; }
.market-search > svg { flex: none; width: 22px; height: 22px; color: #7455ce; pointer-events: none; }
.market-search input {
  flex: 1; width: 0; height: 100%; padding: 0; border: 0; background: transparent;
  color: #1a1532; font-size: 16px; caret-color: #7455ce;
}
.market-search input::placeholder { color: #807893; }
.market-search input:focus { outline: 0; box-shadow: none; }
.market-search input::-webkit-search-cancel-button { display: none; }
.market-search kbd {
  display: grid; place-items: center; width: 22px; height: 22px; border: 1px solid #dfd8ef; border-radius: 5px;
  font: 13px var(--mono); color: #786ca1; background: #eeeafa; pointer-events: none;
}
.market-search:focus-within kbd { visibility: hidden; }
.market-search .market-search-clear {
  display: grid; place-items: center; padding: 0; width: 34px; height: 34px; border: 0; background: transparent;
}
.market-search-clear:hover:not(:disabled) { color: #6643c1; background: #eae5fb; }
.market-quick { display: flex; align-items: center; flex-wrap: wrap; gap: 9px; margin-top: 14px; color: #e3dcff; font-size: 12px; }
.is-searching .market-quick { visibility: hidden; }
.market-quick button { color: white; padding: 4px 12px; border-radius: 20px; background: #ffffff12; border: 1px solid #ffffff25; }
.market-quick button:hover:not(:disabled) { background: #ffffff36; border-color: #ffffff40; }
.market-search-scope { font-size: 13px; color: var(--muted); margin: 14px 0 0; overflow-wrap: anywhere; }
.market-search-scope button { border: 0; padding: 4px; margin-left: 5px; color: var(--accent); background: transparent; }
.market-heading-actions, .market-nav, .market-tabs, .market-toolbar, .market-tags {
  display: flex; align-items: center; gap: 10px;
}
.market-nav, .market-toolbar { justify-content: space-between; }
.market-index-line { margin: 20px 0 0; font-size: 12px; color: var(--subtle); text-align: center; overflow-wrap: anywhere; }
.market-heading-actions { margin-left: auto; }
.market-heading-actions > button {
  display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 37px;
  padding: 5px 13px; border: 1px solid var(--border); border-radius: 10px;
  background: var(--surface-solid); white-space: nowrap; font-size: 13px;
}
.market-heading-actions > button > svg { width: 16px; height: 16px; }
.market-heading-actions .market-refresh { width: 37px; padding: 0; color: var(--muted); }
.market-heading-actions .market-about-link { color: var(--muted); padding: 0 8px; border-color: transparent; background: transparent; }
.market-heading-actions > button:hover:not(:disabled), .market-heading-actions > button[aria-pressed=true] {
  background: var(--market-tint); color: var(--accent); border-color: color-mix(in srgb,var(--accent) 32%, var(--border));
}
.market-nav { margin: 14px 0 0; padding-bottom: 6px; border-bottom: 1px solid var(--border); flex-wrap: wrap; }
.market-tabs { gap: 24px; }
.market-tabs button {
  display: inline-flex; align-items: center; gap: 7px; white-space: nowrap; position: relative;
  height: 48px; border: 0; padding: 0 2px; color: var(--muted); background: transparent; font-size: 14px;
}
.market-tabs button:hover:not(:disabled), .market-tabs button[aria-pressed="true"] { background: transparent; color: var(--accent); }
.market-tabs button[aria-pressed="true"] { font-weight: 650; }
.market-tabs button[aria-pressed="true"]::after {
  content: ""; position: absolute; inset: auto 0 0; height: 3px; border-radius: 4px; background: currentColor;
}
.tab-badge {
  display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 5px;
  border-radius: 6px; background: var(--market-tint); color: var(--accent); font-size: 11px; font-weight: 650;
}
@media (prefers-reduced-motion: no-preference) {
  .market-search { transition: box-shadow .18s; }
  .market-refresh[aria-busy=true] svg { animation: market-spin 1.1s linear infinite; }
  @keyframes market-spin { to { transform: rotate(360deg); } }
}

.market-detail-link::after { content: ""; position: absolute; inset: 0; border-radius: 16px; }
.market-toolbar { gap: 14px; margin: 12px 0; flex-wrap: wrap; }
.market-browse-tools .market-result { margin: 0 auto 0 0; }
.market-toolbar .market-picker {
  display: inline-flex; position: relative; align-items: center; gap: 6px;
  min-height: 36px; margin: 0; padding: 0 4px; font-size: 13px; color: var(--muted); border-radius: 6px;
}
.market-picker:hover { color: var(--accent); }
.market-picker:focus-within { outline: 2px solid var(--accent); outline-offset: 1px; }
.market-picker span { max-width: 20cqw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.market-picker svg { width: 16px; height: 16px; }
.market-picker svg:last-of-type { width: 14px; transform: rotate(90deg); }
.market-picker select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.market-host + .market-grid { margin-top: 18px; }
.market-tags { flex-wrap: wrap; gap: 5px; }
.market-tags button { border: 0; padding: 6px 13px; font-size: 13px; border-radius: 9px; color: var(--muted); background: transparent; }
.market-tags button:hover:not(:disabled) { color: var(--accent); background: var(--market-tint); }
.market-tags button[aria-pressed="true"], .market-tags button[aria-pressed="true"]:hover:not(:disabled) {
  background: var(--text); color: var(--surface-solid); font-weight: 600;
}
.market-result { margin: 0 0 0 auto; font-size: 13px; color: var(--muted); white-space: nowrap; }
.market-result strong { font-weight: 600; color: var(--text); }

.queue-task-count{display:grid;place-items:center;min-width:18px;height:18px;padding:0 4px;border-radius:5px;background:var(--surface-raised);color:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}
.market-task-link.is-current .queue-task-count{background:var(--primary);color:#fff}
.queue-mini-ring{width:25px;height:25px;position:relative;display:grid;place-items:center;color:var(--accent);flex:none}
.queue-mini-ring svg.queue-arc{position:absolute;inset:0;width:100%;height:100%;transform:rotate(-90deg)}
.queue-mini-ring>svg:not(.queue-arc){width:12px;height:12px}
.queue-arc circle{fill:none;stroke-width:3}.queue-track{stroke:color-mix(in srgb,var(--text) 8%,transparent)}.queue-fill{stroke:var(--accent);stroke-linecap:round;transition:stroke-dashoffset .3s linear}
.is-indeterminate .queue-fill{animation:queue-spin 1.1s linear infinite;transform-origin:22px 22px}@keyframes queue-spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.is-indeterminate .queue-fill{animation:none}.queue-fill,.market-task-link{transition:none}}
/* ── 已安装页签 ── */
.market-grid.inst-list { grid-template-columns: minmax(0,1fr); gap: 12px; }
.inst-sec { display: flex; align-items: center; gap: 6px; margin: 5px 0 0; font-size: 14px; font-weight: 600; }
.inst-sec em { font-style: normal; color: var(--subtle); }
.inst-sec::after { content: ""; flex: 1; height: 1px; margin-left: 8px; background: var(--border); }
.inst-card {
  position: relative; isolation: isolate; display: grid; align-items: center; min-width: 0;
  grid-template-columns: minmax(0,1.2fr) minmax(306px,1fr) minmax(283px,.96fr);
  grid-template-areas: "identity targets actions"; gap: 0 18px; padding: 0 20px 0 10px;
  border: 1px solid color-mix(in srgb,var(--glow) 19%,var(--market-line)); border-radius: 16px;
  background: radial-gradient(ellipse 235px 129px at 2% 28px,color-mix(in srgb,var(--glow) 20%,transparent),transparent),var(--surface-solid);
  box-shadow: var(--market-shadow);
}
.inst-card::before {
  content: ""; position: absolute; inset: 0 auto auto 0; width: 224px; height: 100px;
  max-height: 100%; border-radius: inherit; pointer-events: none; z-index: -1;
  background: radial-gradient(color-mix(in srgb,var(--glow) 31%,transparent) .8px, transparent 1px) 0 0/11px 11px;
  mask-image: radial-gradient(ellipse at top left, black 15%,transparent 76%);
}
.inst-card:is(.is-expanded,:hover,:focus-within) {
  border-color: color-mix(in srgb,var(--glow) 55%,var(--market-line));
  box-shadow: 0 6px 22px color-mix(in srgb,var(--glow) 9%,transparent);
}
.inst-card .market-card-head { grid-area: identity; min-width: 0; min-height: 98px; padding-block: 8px; gap: 12px; }
.inst-art { width: 84px; flex: none; pointer-events: none; }
.inst-card.is-off .inst-art { filter: grayscale(.85); opacity: .75; }
.inst-title { display: flex; flex-wrap: wrap; gap: 6px 9px; align-items: center; font-size: 16px; font-weight: 650; overflow-wrap: anywhere; }
.inst-state { font-size: 11px; font-weight: 500; color: var(--ok); display: inline-flex; align-items: center; gap: 5px; }
.inst-state::before { content: ""; width: 6px; height: 6px; background: currentColor; border-radius: 50%; }
.is-off .inst-state { color: var(--subtle); }
.inst-state.is-pending { color: var(--accent); }
.inst-error { color: var(--danger, #c33c41); font-size: 13px; overflow-wrap: anywhere; margin-top: 5px; }
.inst-card .market-subtitle { display: flex; align-items: center; gap: 3px 7px; flex-wrap: wrap; margin-top: 5px; }
.inst-card .inst-notes { padding: 0; border: 0; background: transparent; display: inline-flex; align-items: center; flex-wrap: wrap; gap: 3px; color: var(--accent); font-size: 12px; overflow-wrap: anywhere; }
.inst-notes span { margin-left: 5px; }
.inst-notes svg { width: 12px; height: 12px; transform: rotate(90deg); }
.inst-notes[aria-expanded=true] svg { transform: rotate(-90deg); }
.inst-card .inst-notes:hover:not(:disabled) { background: transparent; text-decoration: underline; }
.inst-card:has(.market-update-more[aria-expanded=true]) { z-index: 3; }
.inst-actions { grid-area: actions; display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; align-items: center; }
.inst-actions > button, .panel-only { display: inline-flex; gap: 7px; align-items: center; font-size: 13px; }
.inst-actions > button {
  justify-content: center; min-height: 36px; padding: 6px 13px; border-radius: 10px; font-weight: 550;
  box-shadow: inset 0 1px 0 light-dark(#ffffffe0,#ffffff0c),0 1px 3px #06071908;
}
.inst-actions svg, .panel-only svg { width: 16px; height: 16px; stroke-width: 1.9; }
.inst-actions .secondary { background: linear-gradient(var(--surface-raised),var(--surface-solid)); border-color: var(--border); }
.inst-actions .secondary:hover:not(:disabled) { color: var(--text); border-color: var(--subtle); }
.inst-actions .inst-enable { color: var(--ok); background: color-mix(in srgb,var(--ok) 9%,transparent); border: 1px solid color-mix(in srgb,var(--ok) 28%,transparent); }
.inst-actions .inst-enable:hover:not(:disabled) { background: color-mix(in srgb,var(--ok) 16%,transparent); }
.inst-actions .inst-uninstall {
  color: light-dark(#b93752,#ff9aaa); border: 1px solid light-dark(#e652702e,#ff789431);
  background: linear-gradient(130deg,#f65c7918,#f65c790c);
}
.inst-actions .inst-uninstall:hover:not(:disabled) { color: light-dark(#9d1a36,#ffc6ce); background: #f65c7929; border-color: #f65c7966; }
@media (prefers-reduced-motion:no-preference) {
  .inst-actions > button, .inst-actions :deep(.market-update-group) { transition: transform .2s, border-color .2s; }
  .inst-actions > button:hover:not(:disabled), .inst-actions :deep(.market-update-group:hover:has(.inst-update:enabled)) { transform: translateY(-1px); }
  .inst-actions .market-update-group:hover:has(:enabled) svg { animation: arrow-lift .65s ease; }
  @keyframes arrow-lift { 40% { transform: translateY(-3px); } 70% { transform: translateY(1px); } }
}
.inst-card .panel-only { grid-area: targets; color: var(--subtle); padding-left: 19px; }
.inst-card .market-release-preview[hidden] { display: none; }
.inst-card .market-release-preview { grid-column: 1 / -1; margin: 0 0 14px 10px; font-size: 13px; background: var(--market-tint); padding: 12px 16px; border-radius: 10px; }
.inst-card .market-release-preview h3 { color: var(--accent); }
@media (prefers-reduced-motion:no-preference) {
  .inst-card, .inst-art, .inst-notes svg { transition: transform .32s ease, border-color .24s, box-shadow .24s; }
  .inst-card:hover .inst-art { transform: scale(1.08) translateY(-1px); }
}
@container market (max-width: 930px) {
  .inst-card { grid-template-areas: "identity actions" "targets targets"; grid-template-columns: minmax(0,1fr) auto; padding: 0 14px 12px; gap: 0 8px; }
  .inst-card .panel-only { display: none; }
  .inst-card .market-card-head { min-height: 84px; gap: 9px; }
  .inst-art { width: 70px; margin-left: -6px; }
  .inst-card .market-release-preview { margin: 10px 0 0; }
}
@container market (max-width: 580px) {
  .inst-card { grid-template-areas: "identity" "actions" "targets"; grid-template-columns: minmax(0,1fr); }
  .inst-card .market-card-head { min-height: 88px; }
  .inst-card .inst-title { font-size: 15px; }
  .inst-actions { justify-content: flex-start; gap: 6px; }
  .inst-actions button { min-height: 36px; padding-inline: 8px; }
  .inst-actions .inst-uninstall { margin-left: auto; }
  .inst-actions :deep(.inst-update) { padding-inline: 10px; }
  .inst-card :deep(.inst-deploy-btn) { margin-top: 12px; }
}
@media(prefers-reduced-motion:no-preference) {
  .market-page .market-refresh[aria-busy=true] svg { animation: market-spin 1s linear infinite; }
  .market-install:hover:not(:disabled) svg { animation: download .8s ease; }
  .market-star:active svg { transform: scale(.75); }
  .market-star.just-saved svg { animation: favorite-pop .55s ease-out; }
  .market-star.just-saved::before {
    content: ""; position: absolute; width: 4px; height: 4px; border-radius: 50%; opacity: 0;
    box-shadow: 0 -17px, 15px -9px, 15px 9px, 0 17px, -15px 9px, -15px -9px;
    animation: sparks .55s ease-out;
  }
  @keyframes market-spin { to { transform: rotate(360deg); } }
  @keyframes download { 30%,65% { transform: translateY(3px); } 45%,80% { transform: translateY(-2px); } }
  @keyframes favorite-pop { 0% { transform: scale(.5) rotate(-28deg); } 42% { transform: scale(1.42) rotate(12deg); } 75% { transform: scale(.92); } }
  @keyframes sparks { 0% { opacity: 1; transform: scale(.42); } 100% { opacity: 0; transform: scale(1.4); } }
}
.inst-danger { background: var(--danger, #e0533d); border: 1px solid transparent; color: #fff; font-weight: 600; padding: 7px 14px; border-radius: 7px; }
.inst-pager { display: flex; align-items: center; justify-content: center; gap: 8px; margin-top: 16px; }
.inst-pg { position: relative; min-width: 30px; height: 30px; padding: 0 9px; border-radius: 7px;
  border: 1px solid var(--border); background: transparent; color: var(--muted); font-size: 12px; font-family: var(--mono); }
.inst-pg[aria-current="page"] { background: color-mix(in srgb, var(--accent) 16%, transparent); border-color: var(--accent); color: var(--accent); }
.inst-pg-badge { position: absolute; top: -6px; right: -6px; min-width: 15px; height: 15px; padding: 0 4px; border-radius: 8px;
  background: var(--accent); color: var(--surface-solid); font-size: 10px; font-weight: 700; display: grid; place-items: center; }

.market-grid {
  display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 14px;
}
.market-card, .inst-card, .market-page :deep(.market-tone) { --glow: #9571ff; --ink: #5734c2; --ice: #e1d7ff; }
.market-card {
  position: relative; isolation: isolate; min-width: 0; display: grid; align-items: center;
  grid-template-columns: 114px minmax(0, 1fr) auto; grid-template-rows: auto minmax(44px, 1fr) auto;
  grid-template-areas: 'art identity star' 'art summary summary' 'art footer footer';
  gap: 8px 18px; padding: 18px 20px 17px 16px;
  border: 1px solid color-mix(in srgb, var(--glow) 23%, var(--border)); border-radius: 18px;
  background: linear-gradient(104deg, color-mix(in srgb, var(--glow) 15%, var(--surface-solid)), var(--surface-solid) 65%);
}
:is(.market-card,.inst-card)[data-tone=blue], .market-page :deep(.market-tone[data-tone=blue]) { --glow: #469fff; --ink: #2044b4; --ice: #c9ebff; }
:is(.market-card,.inst-card)[data-tone=jade], .market-page :deep(.market-tone[data-tone=jade]) { --glow: #22c6a5; --ink: #006664; --ice: #adffeb; }
:is(.market-card,.inst-card)[data-tone=ocean], .market-page :deep(.market-tone[data-tone=ocean]) { --glow: #2abddd; --ink: #006597; --ice: #c7faff; }
:is(.market-card,.inst-card)[data-tone=rose], .market-page :deep(.market-tone[data-tone=rose]) { --glow: #f66d92; --ink: #b82458; --ice: #ffdbea; }
:is(.market-card,.inst-card)[data-tone=amber], .market-page :deep(.market-tone[data-tone=amber]) { --glow: #ffa338; --ink: #cc5112; --ice: #ffeba9; }
:is(.market-card,.inst-card)[data-tone=slate], .market-page :deep(.market-tone[data-tone=slate]) { --glow: #95a5ce; --ink: #43517e; --ice: #e1ebff; }
.market-page :deep(.market-surface) {
  position: relative; isolation: isolate; min-width: 0; border-radius: 16px;
  border: 1px solid color-mix(in srgb,var(--glow) 22%,var(--market-line));
  background: radial-gradient(ellipse var(--spread, 52%) 138% at var(--spot, 95%) 24%,color-mix(in srgb,var(--glow) 18%,transparent),transparent),
    var(--surface-solid);
  box-shadow: var(--market-shadow);
}
.market-page :deep(.market-surface::before) {
  content: ""; position: absolute; z-index: -1; inset: 0; border-radius: inherit; pointer-events: none;
  background: radial-gradient(color-mix(in srgb,var(--glow) 32%,transparent) .8px, transparent 1px) 0 0/12px 12px;
  mask-image: radial-gradient(ellipse var(--spread, 52%) 116% at var(--spot, 95%) 24%,#000,transparent);
}
.market-card:hover { border-color: var(--glow); }
.market-card:focus-within { border-color: var(--accent); }
.market-card .plugin-art { grid-area: art; pointer-events: none; }
@media (hover: hover) and (prefers-reduced-motion: no-preference) {
  .market-card { transition: border-color .24s, box-shadow .24s; }
  .market-card::after {
    content: ""; position: absolute; inset: 0; border-radius: inherit; z-index: -1; pointer-events: none;
    background: radial-gradient(140px at calc(var(--mx,.5)*100%) calc(var(--my,.5)*100%),color-mix(in srgb,var(--glow) 13%,transparent),transparent);
    opacity: 0; transition: opacity .3s;
  }
  .market-card:hover::after { opacity: 1; }
  .market-card .plugin-art { transition: transform .32s ease-out; }
  .market-card:hover .plugin-art {
    transform: perspective(340px) translate(calc((var(--mx,.5) - .5)*12px),calc((var(--my,.5) - .5)*8px))
      rotateY(calc((var(--mx,.5) - .5)*24deg)) rotateX(calc((.5 - var(--my,.5))*18deg)) scale(1.075);
  }
  .market-card:hover :deep(.glyph) { animation: icon-pulse .8s ease; }
  @keyframes icon-pulse { 40% { transform: scale(.86) rotate(-7deg); } 70% { transform: scale(1.08); } }
}
.market-card .market-star, .market-card .market-flag, .market-card-actions { position: relative; z-index: 1; }
.market-card:has(.market-update-more[aria-expanded="true"]) { z-index: 2; }
.market-card-head, .market-detail-heading { display: flex; align-items: center; gap: 13px; }
.market-icon {
  --top: #9986fa; --bottom: #5949d5;
  width: 46px; height: 46px; flex: none; display: grid; place-items: center;
  color: #fff; border: 0; padding: 0; border-radius: 13px;
  background: radial-gradient(ellipse at 25% -8%, #ffffff40, transparent 60%), linear-gradient(145deg, var(--top), var(--bottom) 88%);
  box-shadow: inset 0 1px 1px #ffffff54, inset 0 -1px 1px #15163d18, 0 4px 10px color-mix(in srgb,var(--bottom) 18%,transparent);
}
.market-icon[data-tone="blue"] { --top: #52abfe; --bottom: #3061de; }
.market-icon[data-tone="ocean"] { --top: #36bed8; --bottom: #09779f; }
.market-icon[data-tone="jade"] { --top: #30cfa7; --bottom: #07846e; }
.market-icon[data-tone="rose"] { --top: #fa879b; --bottom: #d04165; }
.market-icon[data-tone="amber"] { --top: #ffb34c; --bottom: #e47321; }
.market-icon[data-tone="slate"] { --top: #8595b8; --bottom: #4c5979; }
.market-icon svg { width: 25px; height: 25px; stroke-width: 1.75; }
.market-identity { flex: 1; min-width: 0; }
.market-card .market-identity { grid-area: identity; display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; }
.market-card .market-title {
  display: block; min-width: 0; border: 0; padding: 0; background: transparent; text-align: left; border-radius: 3px;
  font-size: 18px; line-height: 1.5; font-weight: 650; overflow-wrap: anywhere;
}
.market-subtitle { margin-top: 2px; color: var(--subtle); font-size: 12px; overflow-wrap: anywhere; }
.market-card .market-subtitle {
  margin: 0; padding: 3px 8px; border-radius: 6px; font-size: 11px;
  color: color-mix(in srgb, light-dark(var(--ink), var(--glow)) 68%, var(--text));
  background: color-mix(in srgb, var(--glow) 11%, transparent);
}
.market-card .market-star {
  grid-area: star; justify-self: end; display: grid; place-items: center;
  width: 30px; height: 30px; padding: 0; color: var(--subtle); border: 0; background: transparent;
}
.market-star svg { width: 17px; height: 17px; }
.market-card .market-star.saved { color: light-dark(#e69a10, #ffca52); }
.market-star.saved svg { fill: currentColor; }
.market-card .market-star:hover:not(:disabled) { color: light-dark(#c47c00, #ffca52); background: color-mix(in srgb,#fbbf24 12%,transparent); }
.market-card .market-summary { grid-area: summary; min-width: 0; align-self: start; color: var(--muted); font-weight: 400; }
.market-summary .error { margin: 5px 0 0; overflow-wrap: anywhere; }
.market-card .market-title:hover:not(:disabled) { background: transparent; color: var(--accent); }
.market-description, .market-summary .market-release-preview {
  font-size: 13px; line-height: 1.7; color: inherit; overflow-wrap: anywhere;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.market-summary .market-release-preview b { font-weight: 600; color: var(--accent); margin-right: 4px; }
.market-card-footer {
  grid-area: footer; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0;
}
.market-meta, .market-card-actions, .market-installed, .market-card .market-install { display: inline-flex; align-items: center; gap: 6px; }
.market-meta { font-size: 12px; color: var(--subtle); flex-wrap: wrap; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; gap: 10px; }
.market-meta span + span::before { content: "·"; margin-right: 10px; }
.market-card-actions { margin-left: auto; flex-wrap: wrap; justify-content: flex-end; gap: 10px; }
.market-installed {
  --tick: light-dark(white,#073329);
  min-height: 28px; gap: 5px; padding: 3px 10px 3px 7px; border-radius: 99px;
  font-size: 12px; color: light-dark(#057254,#72e8bc); font-weight: 600; white-space: nowrap;
  background: linear-gradient(110deg,#10bd8b20,#10bd8b10),var(--surface-solid);
  border: 1px solid light-dark(#07997238,#45eab942);
  box-shadow: inset 0 1px 0 light-dark(#ffffffab,#ffffff09);
}
.market-installed svg { width: 16px; height: 16px; }
.market-card .market-installed {
  padding: 0; min-height: 32px; border: 0; background: transparent; box-shadow: none;
  font-size: 13px; font-weight: 500; color: var(--ok);
}
@media (prefers-reduced-motion:no-preference) {
  .market-card:hover .market-installed :deep(path) { stroke-dasharray: 14; animation: check-in .55s ease-out; }
  @keyframes check-in { from { stroke-dashoffset: 14; } }
}
.market-card .market-install {
  background: var(--market-tint); color: var(--accent); font-weight: 500;
  justify-content: center; font-size: 13px; min-width: 78px; min-height: 32px; padding: 5px 12px; border-radius: 18px; border: 0;
}
.market-install svg, .market-card-actions :deep(.market-update svg) { width: 16px; height: 16px; }
.market-card .market-install:hover:not(:disabled) { background: var(--primary); color: white; }
.market-card-actions :deep(.market-update) {
  --update-fill: var(--primary); display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  min-width: 78px; border-radius: 18px; font-weight: 500;
}
.market-card-actions :deep(.market-update-more) { border-radius: 0 18px 18px 0; }
@container market (max-width: 1020px) {
  .market-card { grid-template-columns: 86px minmax(0, 1fr) auto; gap: 9px 11px; }
}
@container market (max-width: 840px) {
  .market-grid { grid-template-columns: minmax(0, 1fr); }
}
@container market (max-width: 590px) {
  .market-card {
    grid-template-columns: 70px minmax(0, 1fr) auto; grid-template-rows: auto auto auto;
    grid-template-areas: 'art identity star' 'art summary summary' 'footer footer footer';
    gap: 7px 12px; padding: 15px 13px 13px;
  }
  .market-card .market-identity { gap: 5px; }
  .market-card .market-title { font-size: 16px; }
  .market-card .market-subtitle { display: none; }
  .market-meta { padding-left: 6px; }
}
.market-empty { margin-top: 28px; padding: 52px 10px; text-align: center; color: var(--muted); }
.market-empty > svg { width: 32px; height: 32px; color: var(--subtle); }
.market-flag { display: inline-flex; align-items: center; padding: 1px 6px; border: 1px solid var(--border); border-radius: 4px; font-size: 10px; line-height: 1.6; color: var(--muted); white-space: nowrap; }
.market-flag.is-self { border-color: color-mix(in srgb, var(--accent) 45%, var(--border)); color: var(--accent); }
.market-flag.is-core { border-color: color-mix(in srgb, var(--ok) 45%, var(--border)); color: var(--ok); }
.market-flag.is-hostui { border-color: color-mix(in srgb, var(--info, #38bdf8) 45%, var(--border)); color: var(--info, #38bdf8); }
.market-flag.is-dep { border-color: color-mix(in srgb, var(--warn, #b8860b) 45%, var(--border)); color: var(--warn, #b8860b); }
.market-deps-intro { margin: 8px 0 0; font-size: 12px; line-height: 1.8; color: var(--muted); }
.market-deps { margin: 10px 0 0; padding: 0; list-style: none; }
.market-deps li { display: flex; align-items: center; gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--border-light); font-size: 13px; }
.market-deps li:last-child { border-bottom: 0; }
.market-deps b { font-weight: 500; }
.market-deps li > span { color: var(--muted); font-size: 12px; }
.market-dep-size { margin-left: auto; }
.market-effects { margin: 7px 0 0; padding-left: 18px; color: var(--muted); font-size: 12px; line-height: 1.8; }
.market-confirm-target { margin: 0 0 4px; color: var(--muted); font: 12px/1.6 var(--mono); overflow-wrap: anywhere; }
.market-confirm .actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 22px; }
.market-name { color: var(--muted); font: 12px/1.6 var(--mono); overflow-wrap: anywhere; }
.market-plugin-detail > p { line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--muted); }
.market-release-notes { margin: 18px 0; padding-top: 14px; border-top: 1px solid var(--border-light); }
.market-release-notes h3 { margin: 0 0 7px; font-size: 13px; font-weight: 600; }
.market-release-notes p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--text); font-size: 13px; line-height: 1.75; }
.market-plugin-detail dl { display: flex; gap: 28px; flex-wrap: wrap; margin: 24px 0; }
.market-plugin-detail dt { color: var(--muted); font-size: 12px; }
.market-plugin-detail dd { margin: 5px 0 0; overflow-wrap: anywhere; }
.market-page :deep(.is-complete:is(.market-card, .inst-card, .market-host-card)) {
  border-color: var(--ok); box-shadow: 0 0 0 2px color-mix(in srgb, var(--ok) 14%, transparent);
}
.market-card.is-complete .market-installed, .market-heading-actions .market-task-link.is-complete {
  color: var(--ok); border-color: color-mix(in srgb, var(--ok) 36%, var(--border));
  background: color-mix(in srgb, var(--ok) 12%, transparent);
}
.market-card.is-complete .market-installed { padding: 0 12px; }
@container market (max-width: 810px) {
  .market-tags { gap: 3px; }
  .market-tags button { padding: 6px 9px; }
  .market-tabs { gap: 16px; }
  .market-heading-actions { gap: 6px; }
  .market-about-link span { display: none; }
  .market-quick { gap: 7px; }
  .market-quick button { padding-inline: 9px; }
}
@container market (max-width: 620px) {
  .market-heading { min-height: 186px; padding: 18px; border-radius: 16px; justify-content: space-between; }
  .market-heading h1 { font-size: 26px; }
  .market-heading-title { align-items: start; flex-direction: column; gap: 5px; }
  .market-heading-title span { margin: 0; border: 0; padding: 0; font-size: 12px; }
  .market-search-area { width: 100%; }
  .market-search { height: 45px; padding-left: 13px; border-radius: 12px; }
  .market-search kbd, .market-quick { display: none; }
  .market-heading.is-searching { min-height: 0; padding: 0; background: none; box-shadow: none; overflow: visible; }
  .market-heading.is-searching :is(.night-sky,.market-heading-title) { display: none; }
  .market-nav { gap: 4px; margin-top: 9px; padding-bottom: 4px; }
  .market-tabs { gap: 12px; }
  .market-tabs button { height: 40px; padding: 0; font-size: 13px; gap: 3px; }
  .market-heading-actions { gap: 3px; }
  .market-heading-actions > button, .market-heading-actions .market-refresh, .market-heading-actions .market-about-link {
    min-width: 31px; width: auto; padding: 0; min-height: 34px; background: transparent; border: 0; gap: 3px;
  }
  .market-task-link:not(.is-complete) .market-task-label { display: none; }
  .market-task-link.is-complete .market-task-label { font-size: 12px; padding-right: 4px; }
  .market-tags button { font-size: 12px; }
  .market-toolbar { gap: 6px; margin: 9px 0 12px; }
  .market-toolbar .market-picker { font-size: 12px; gap: 4px; padding: 0; }
  .market-result { font-size: 12px; }
}
@container market (max-width: 420px) {
  .market-tabs { gap: 9px; }
  .market-tabs button { font-size: 12px; }
  .market-heading-actions { gap: 0; }
  .market-heading-actions > button, .market-heading-actions .market-refresh, .market-heading-actions .market-about-link {
    min-width: 29px;
  }
  .market-task-label, .queue-mini-ring ~ .queue-task-count { display: none; }
  .market-tags button { padding: 6px 8px; }
}
@container market (max-width: 360px) {
  .market-tabs { gap: 7px; }
  .tab-badge { min-width: 14px; height: 16px; font-size: 10px; padding-inline: 3px; }
  .market-picker svg:first-child { display: none; }
  .market-picker span { max-width: 19cqw; }
}
@container market (max-width: 310px) {
  .market-tabs .tab-badge { display: none; }
}
</style>
