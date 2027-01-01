<script setup>
import { computed, ref, watch, nextTick, onMounted, onUnmounted } from "vue";
import {
  useHost,
  useResource,
  UiResource,
} from "@tsweb/client";
import PluginIcon from '../ui/PluginIcon.vue';
import PluginDialog from '../ui/PluginDialog.vue';
import UiScrollArea from '../ui/UiScrollArea.vue';
import { presentation } from '../core/plugin-presentation.js';
import { createPluginListMotion } from '../core/plugin-list-motion.js';
const host = useHost(),
  busy = ref(""),
  deploy = ref(null),
  selected = ref([]),
  initialSelected = ref([]),
  serversLoading = ref(false),
  serversError = ref(""),
  deployErrors = ref([]),
  query = ref(''),
  activeName = ref(''),
  uninstall = ref(null),
  actionError = ref(''),
  uploading = ref(false),
  fileInput = ref(null),
  browser = ref(null);
const { data, loading, error } = useResource(signal => host.api('/api/plugins', { signal }));
const motion = createPluginListMotion();
const protectedNames = new Set(['accounts', 'servers', 'web', 'data-items', 'data-projectiles', 'base', 'market']);
const canUninstall = plugin => plugin.source !== 'builtin' && !protectedNames.has(plugin.name);
const title = plugin => presentation(plugin).title;
const isEnabled = plugin => !!plugin.enabled && !plugin.removing;
const plugins = computed(() => data.value?.plugins || []);
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return plugins.value.filter(plugin => `${title(plugin)} ${plugin.name} ${plugin.description || ''} ${presentation(plugin).summary || ''}`.toLowerCase().includes(q));
});
const groups = computed(() => [
  { id: 'enabled', title: '已启用', icon: 'check', items: filtered.value.filter(isEnabled) },
  { id: 'inactive', title: '未启用', icon: 'pause', items: filtered.value.filter(plugin => !isEnabled(plugin)) },
]);
const activePlugin = computed(() => filtered.value.find(plugin => plugin.name === activeName.value) || filtered.value[0]);
watch(filtered, async () => {
  const previous = motion.measure(browser.value);
  if (!filtered.value.some(plugin => plugin.name === activeName.value)) activeName.value = filtered.value[0]?.name || '';
  await nextTick();
  const previousGroup = previous.get(activeName.value)?.group;
  if (previousGroup && previousGroup !== (activePlugin.value && isEnabled(activePlugin.value) ? 'enabled' : 'inactive')) revealSelection();
  if (active) motion.play(browser.value, previous);
});
function revealSelection() {
  const row = [...browser.value?.querySelectorAll('[data-plugin]') || []].find(el => el.dataset.plugin === activeName.value);
  const list = row?.closest('.scroll-viewport');
  if (!list) return;
  const bounds = list.getBoundingClientRect(), target = row.getBoundingClientRect();
  if (target.top < bounds.top + 3) list.scrollTop += target.top - bounds.top - 3;
  else if (target.bottom > bounds.bottom - 3) list.scrollTop += target.bottom - bounds.bottom + 3;
}
watch(activeName, async () => { await nextTick(); revealSelection(); });
function pluginState(plugin) {
  if (plugin.removing) return plugin.retiredBy ? '旧版插件退役中' : '撤下中';
  if (plugin.missing) return '文件缺失';
  if (plugin.fileIssue) return plugin.fileIssue.code === 'missing-dll' ? 'DLL 缺失' : '文件异常';
  if (plugin.backendState === 'waiting') return '等待依赖服务';
  if (plugin.backendState === 'initializing') return '后端初始化中';
  if (plugin.backendState === 'failed') return '后端初始化失败';
  if (plugin.requestedEnabled && !plugin.enabled) return '后端未就绪';
  if (plugin.enabled) return plugin.backendLoaded === false ? '后端未加载' : '已启用';
  return '未启用';
}
const hasIssue = plugin => plugin.removing || plugin.missing || plugin.fileIssue || plugin.error || ((plugin.requestedEnabled ?? plugin.enabled) && plugin.backendLoaded === false);
const servers = computed(() => host.state.servers.filter(server => server.enabled !== false));
const targets = computed(() => servers.value.filter(server => selected.value.includes(server.id)));
watch(servers, values => {
  const ids = new Set(values.map(server => server.id));
  selected.value = selected.value.filter(id => ids.has(id));
});
let dialogGeneration = 0;
const syncLabels = { queued: '等待同步', waiting: '等待连接', checking: '核对哈希', applying: '应用中', staged: '已部署，等待世界启动（插件未声明可提前加载）', synced: '已同步', retry: '失败重试', error: '同步失败', blocked: '等待修复本地文件', unloaded: '已撤下' };
const globallyDisabled = plugin => (plugin.requestedEnabled ?? plugin.enabled) === false;
const withdrawingFrom = (plugin, status) => plugin.removing || globallyDisabled(plugin) || !plugin.dlls?.length || status.excluded;
function targetHashText(plugin, status) {
  if (withdrawingFrom(plugin, status)) return '撤下游戏服插件';
  if (status.desiredUnavailable) return '无法计算';
  return status.desiredHash?.slice(0, 12) || '待核对';
}
function runningHashText(status) {
  if (status.runningHash) return status.runningHash.slice(0, 12);
  return status.inventoryKnown === true || ['synced', 'unloaded'].includes(status.phase) ? '未加载' : '未核对';
}
function syncRows(plugin) {
  return Object.entries(plugin.sync || {}).map(([id, status]) => ({
    id, ...status, name: host.state.servers.find(s => s.id === id)?.name || id,
  }));
}
const deploymentSummaries = computed(() => Object.fromEntries(plugins.value.map(plugin => {
  const rows = syncRows(plugin), hasDll = !!plugin.dlls?.length;
  if (!hasDll && !rows.length) return [plugin.name, null];
  const withdrawing = status => withdrawingFrom(plugin, status);
  const complete = status => status.phase === (withdrawing(status) ? 'unloaded' : 'synced');
  const pending = rows.filter(status => !complete(status));
  const completed = rows.length - pending.length;
  const remaining = pending.length ? pending : rows;
  const withdrawalsOnly = remaining.length ? remaining.every(withdrawing) : plugin.removing || !hasDll;
  const operation = withdrawalsOnly ? '撤下' : remaining.every(status => !withdrawing(status)) ? '下发' : '同步';
  let text, tone = 'pending';
  if (!rows.length && globallyDisabled(plugin) && !plugin.removing) { text = '全局停用'; tone = 'muted'; }
  else if (plugin.requestedEnabled && !plugin.enabled && hasDll && (!rows.length || !withdrawalsOnly)) text = '待后端就绪';
  else if (!rows.length) { text = `等待${operation}`; tone = 'muted'; }
  else if (!pending.length) {
    const targets = rows.filter(status => !withdrawing(status));
    text = targets.length ? `已同步 ${targets.length}/${targets.length}` : `已撤下 ${rows.length}/${rows.length}`;
    tone = targets.length ? 'synced' : 'muted';
  } else {
    const issue = pending.find(status => status.phase === 'blocked')
      || pending.find(status => status.phase === 'error' || (status.error && status.phase !== 'retry'))
      || pending.find(status => status.phase === 'retry');
    if (issue) {
      text = issue.phase === 'blocked' ? '等待修复' : issue.phase === 'retry' ? '失败重试' : `${operation}失败`;
      tone = 'failed';
    } else if (pending.some(status => status.phase === 'applying')) text = `${operation}中`;
    else if (pending.some(status => status.phase === 'staged')) text = '已部署，等待世界启动（插件未声明可提前加载）';
    else if (pending.some(status => status.phase === 'waiting')) text = '等待连接';
    else if (pending.some(status => status.phase === 'checking')) text = '核对哈希';
    else text = `等待${operation}`;
    text += ` ${completed}/${rows.length}`;
  }
  return [plugin.name, { text, tone, detail: rows.map(status => `${status.name}：${syncLabels[status.phase] || status.phase || '待核对'}${status.error ? `（${status.error}）` : status.activationReason ? `（${status.activationReason}）` : ''}`).join('\n') || text }];
})));
let refreshTimer;
let active = false;
let requestVersion = 0;
let pollController;
async function reload() {
  const version = ++requestVersion;
  pollController?.abort();
  pollController = new AbortController();
  try {
    const next = await host.api('/api/plugins', { signal: pollController.signal });
    if (active && version === requestVersion) { data.value = next; error.value = ''; }
  } catch (err) {
    if (active && version === requestVersion && err.name !== 'AbortError') error.value = err.message;
  }
}
onMounted(() => {
  active = true;
  refreshTimer = setInterval(async () => {
    if (loading.value || busy.value || uploading.value) return;
    await reload();
  }, 4000);
});
onUnmounted(() => { active = false; requestVersion++; pollController?.abort(); clearInterval(refreshTimer); motion.cancel(); });
function selectCurrentServer(plugin) {
  const excluded = new Set(Object.entries(plugin?.sync || {})
    .filter(([, status]) => status?.excluded)
    .map(([id]) => id));
  selected.value = servers.value.filter(server => !excluded.has(server.id)).map(server => server.id);
  initialSelected.value = [...selected.value];
}
async function openDeployment(plugin) {
  if (busy.value || uploading.value) return;
  deploy.value = plugin;
  serversError.value = "";
  deployErrors.value = [];
  selectCurrentServer(plugin);
  const generation = ++dialogGeneration;
  if (host.state.servers.length) return;
  serversLoading.value = true;
  try {
    await host.refreshServers();
    if (generation === dialogGeneration) selectCurrentServer(plugin);
  } catch (err) {
    if (generation === dialogGeneration) serversError.value = err.message;
  } finally {
    if (generation === dialogGeneration) serversLoading.value = false;
  }
}
function closeDeployment() {
  if (busy.value) return;
  dialogGeneration++;
  serversLoading.value = false;
  deploy.value = null;
}
async function deploySelected() {
  if (!deploy.value || busy.value || serversLoading.value || serversError.value) return;
  const plugin = deploy.value;
  const desired = new Set(selected.value);
  const previous = new Set(initialSelected.value);
  const destinations = servers.value.filter(server => desired.has(server.id) !== previous.has(server.id));
  if (!destinations.length) { closeDeployment(); return; }
  busy.value = plugin.name;
  deployErrors.value = [];
  const failed = [];
  let sent = 0;
  try {
    // The backend accepts one serverId per request. Keep successful targets out of retries.
    for (const server of destinations) {
      try {
        const enable = desired.has(server.id);
        await host.api(`/api/plugins/${encodeURIComponent(plugin.name)}/${enable ? 'deploy' : 'undeploy'}`, {
          method: "POST", json: { serverId: server.id },
        });
        sent++;
        initialSelected.value = initialSelected.value.filter(id => id !== server.id);
        if (enable) initialSelected.value.push(server.id);
      } catch (err) {
        failed.push(server.id);
        deployErrors.value.push({ id: server.id, name: server.name || server.host || server.id, message: err.message });
      }
    }
    // Keep the draft visible when one server fails; the next save retries only the changed rows.
    selected.value = [...desired];
    host.state.notice = `已更新 ${sent} 台服务器的生效范围${failed.length ? `，${failed.length} 台失败，请重试` : ""}`;
    if (!failed.length) closeAfterDeployment();
    await reload();
  } finally { busy.value = ""; }
}
function closeAfterDeployment() {
  dialogGeneration++;
  deploy.value = null;
}
async function run(plugin, action, json) {
  if (busy.value || uploading.value) return;
  if (action === 'delete' && !canUninstall(plugin)) return;
  requestVersion++;
  pollController?.abort();
  busy.value = plugin.name;
  actionError.value = '';
  try {
    await host.action(() =>
      host.api(
        `/api/plugins/${encodeURIComponent(plugin.name)}${action === "delete" ? "" : "/" + action}`,
        { method: action === "delete" ? "DELETE" : "POST", json },
      ),
    );
    await host.syncPlugins();
    await reload();
    deploy.value = null;
    uninstall.value = null;
  } catch (err) {
    actionError.value = err.message;
  } finally {
    busy.value = "";
  }
}
function togglePlugin(plugin, event) {
  // Keep the switch controlled until the server confirms the change.
  event.target.checked = plugin.requestedEnabled ?? isEnabled(plugin);
  run(plugin, (plugin.requestedEnabled ?? plugin.enabled) ? 'disable' : 'enable');
}
async function upload(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (busy.value || uploading.value) { event.target.value = ''; return; }
  uploading.value = true;
  requestVersion++;
  pollController?.abort();
  actionError.value = '';
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let raw = "";
    for (let i = 0; i < bytes.length; i += 8192)
      raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
    await host.action(() =>
      host.api("/api/plugins/install", {
        method: "POST",
        json: { tgzBase64: btoa(raw) },
      }),
    );
    await host.syncPlugins();
    await reload();
  } catch (err) {
    actionError.value = err.message;
  } finally {
    uploading.value = false;
    event.target.value = "";
  }
}
function closeUninstall() { if (!busy.value) uninstall.value = null; }
</script>
<template>
  <section class="installed-page" v-bind="$attrs">
    <header class="installed-heading">
      <h1>已安装插件</h1>
      <div class="installed-actions">
        <button :disabled="loading || !!busy || uploading" @click="reload"><PluginIcon name="refresh" />刷新</button>
        <button class="primary" :disabled="loading || !!busy || uploading" @click="fileInput.click()"><PluginIcon name="box" />{{ uploading ? '正在导入…' : '导入插件' }}</button>
        <input ref="fileInput" type="file" accept=".tgz" aria-label="选择插件包" hidden @change="upload" />
      </div>
    </header>
    <div class="installed-panel">
      <div class="installed-toolbar">
        <label class="installed-search"><PluginIcon name="search" /><input v-model="query" type="search" placeholder="搜索已安装插件" aria-label="搜索插件" /></label>
        <span class="installed-results" role="status" aria-live="polite">{{ filtered.length }} 个插件</span>
      </div>
      <p v-if="actionError && !uninstall" class="error" role="alert">{{ actionError }}</p>
      <UiResource :loading="loading && !data" :error="error" @retry="reload">
        <div class="installed-workspace">
          <div ref="browser" class="installed-browser" aria-label="按启用状态浏览插件">
            <section v-for="group in groups" :key="group.id" class="installed-group" :data-group="group.id" :aria-label="group.title + '插件'">
              <h2><PluginIcon :name="group.icon" />{{ group.title }}<span class="installed-count">{{ group.items.length }}</span></h2>
              <UiScrollArea class="installed-scroll" :label="group.title + '插件列表'"><div class="installed-list">
                <button v-for="plugin in group.items" :key="plugin.name" class="installed-choice" :data-plugin="plugin.name"
                  :aria-pressed="activePlugin?.name === plugin.name" @click="activeName = plugin.name">
                  <span class="installed-icon"><PluginIcon :name="presentation(plugin).icon" /></span>
                  <span class="installed-identity">
                    <span class="installed-title">{{ title(plugin) }}</span><span class="installed-package">{{ plugin.name }}</span>
                    <span v-if="deploymentSummaries[plugin.name]" class="installed-deployment" :class="deploymentSummaries[plugin.name].tone" :title="deploymentSummaries[plugin.name].detail"><PluginIcon name="download" />{{ deploymentSummaries[plugin.name].text }}</span>
                    <span v-if="hasIssue(plugin)" class="installed-issue">{{ pluginState(plugin) }}</span>
                  </span>
                </button>
                <p v-if="!group.items.length" class="installed-empty">{{ query.trim() ? '此分组暂无匹配插件' : '此分组暂无插件' }}</p>
              </div></UiScrollArea>
            </section>
          </div>
          <div class="installed-detail-area">
            <Transition name="plugin-detail" mode="out-in">
              <section v-if="activePlugin" :key="activePlugin.name" class="installed-detail" :data-detail="activePlugin.name" aria-label="选中插件详情">
                <div class="installed-detail-heading"><span class="installed-icon"><PluginIcon :name="presentation(activePlugin).icon" /></span><div><h2>{{ title(activePlugin) }}</h2><div class="installed-package">{{ activePlugin.name }}</div></div></div>
                <p v-if="presentation(activePlugin).summary || activePlugin.description" class="installed-description">{{ presentation(activePlugin).summary || activePlugin.description }}</p>
                <dl class="installed-facts">
                  <div><dt>已安装版本</dt><dd>{{ activePlugin.version || '未知版本' }}</dd></div>
                  <div><dt>运行状态</dt><dd>
                    <label class="installed-toggle">
                      <input type="checkbox" role="switch" :aria-label="'启用' + title(activePlugin)" :checked="activePlugin.requestedEnabled ?? isEnabled(activePlugin)" :disabled="!!busy || uploading || activePlugin.removing"
                        @change="togglePlugin(activePlugin, $event)" />
                      <span>{{ busy === activePlugin.name ? '处理中…' : pluginState(activePlugin) }}</span>
                    </label>
                  </dd></div>
                </dl>
                <div v-if="hasIssue(activePlugin)" class="plugin-state" role="status">
                  {{ pluginState(activePlugin) }}
                  <small v-if="activePlugin.fileIssue" class="error file-issue">{{ activePlugin.fileIssue.message }}</small>
                  <small v-if="activePlugin.error" class="error">{{ activePlugin.error }}</small>
                  <button v-if="(activePlugin.requestedEnabled ?? activePlugin.enabled) && activePlugin.backendLoaded === false && !activePlugin.removing" :disabled="!!busy || uploading" @click="run(activePlugin, 'enable')">重新启用</button>
                </div>
                <div class="installed-scope-heading"><h3>生效范围</h3><button v-if="activePlugin.dlls?.length && !activePlugin.removing" class="installed-text-button" :disabled="!!busy || uploading" @click="openDeployment(activePlugin)">编辑范围</button></div>
                <div class="sync-status">
                  <p v-if="!activePlugin.dlls?.length && !syncRows(activePlugin).length" class="muted">仅在宿主运行，无需下发到游戏服。</p>
                  <p v-else-if="!syncRows(activePlugin).length" class="muted">{{ deploymentSummaries[activePlugin.name]?.text }}</p>
                  <template v-else>
                    <p class="installed-sync-summary" aria-live="polite">{{ deploymentSummaries[activePlugin.name]?.text }}</p>
                    <details v-for="status in syncRows(activePlugin)" :key="status.id" class="sync-server">
                      <summary><span>{{ status.name }}</span><span class="installed-sync-phase" :class="{ synced: status.phase === 'synced', failed: ['error', 'retry', 'blocked'].includes(status.phase) }">{{ syncLabels[status.phase] || status.phase }}</span></summary>
                      <small :title="status.desiredHash || ''">目标哈希：{{ targetHashText(activePlugin, status) }}</small>
                      <small :title="status.runningHash || ''">{{ status.inventoryKnown === false && status.runningHash ? '上次运行哈希' : '运行哈希' }}：{{ runningHashText(status) }}</small>
                      <small v-if="status.error" class="error">{{ status.error }}</small>
                    </details>
                  </template>
                </div>
                <div class="installed-management">
                  <p v-if="activePlugin.removing" class="muted">等待所有目标服务器确认撤下</p>
                  <template v-else-if="!canUninstall(activePlugin)"><p>此插件不支持卸载。</p><span class="installed-protected"><PluginIcon name="lock" />受保护</span></template>
                  <template v-else><p>卸载会移除插件，保留已保存的配置和数据。</p><button class="danger" :disabled="!!busy || uploading" @click="uninstall = activePlugin; actionError = ''">卸载</button></template>
                </div>
              </section>
              <p v-else key="empty" class="installed-empty">{{ query.trim() ? '没有匹配的插件' : '暂无已安装插件' }}</p>
            </Transition>
          </div>
        </div>
      </UiResource>
    </div>
  </section>
  <PluginDialog :item="deploy" :title="deploy ? '服务器生效范围：' + title(deploy) : ''" :busy="!!busy" @close="closeDeployment">
    <template #default="{ item }">
    <p class="muted">全局启用且后端就绪后，插件会自动同步到勾选的服务器。取消勾选会撤下该服的 DLL。全局停用会撤下所有服的 DLL，并保留勾选范围。</p>
    <p v-if="serversLoading" role="status">正在加载服务器…</p>
    <div v-else-if="serversError" class="error" role="alert">
      {{ serversError }}<button @click="openDeployment(item)">重试</button>
    </div>
    <div v-else class="deployment-servers">
      <label v-for="server in servers" :key="server.id" class="server-choice">
        <input v-model="selected" type="checkbox" :value="server.id" :disabled="!!busy" />
        <span>{{ server.name || server.host || server.id }}</span>
        <small v-if="server.id === host.state.serverId" class="muted">当前服务器</small>
      </label>
      <p v-if="!servers.length" class="muted">没有可配置的服务器，请先添加或启用服务器。</p>
      <p v-else class="muted">已选择 {{ targets.length }} 台服务器。未选择的服务器会撤下插件。</p>
    </div>
    <ul v-if="deployErrors.length" class="error" role="alert">
      <li v-for="failure in deployErrors" :key="failure.id">{{ failure.name }}：{{ failure.message }}</li>
    </ul>
    <footer class="deployment-actions">
      <button :disabled="!!busy" @click="closeDeployment">取消</button>
      <button class="primary confirm-deployment"
        :disabled="!!busy || serversLoading || !!serversError"
        @click="deploySelected">
        {{ busy ? "正在保存…" : "保存生效范围" }}
      </button>
    </footer></template>
  </PluginDialog>
  <PluginDialog :item="uninstall" title="卸载插件" :busy="!!busy" @close="closeUninstall">
    <template #default="{ item }">
      <h3>卸载「{{ title(item) }}」？</h3><p class="muted">插件将停止运行并被移除，已保存的配置和数据会保留。</p>
      <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>
      <footer class="deployment-actions"><button :disabled="!!busy" @click="closeUninstall">取消</button><button class="danger confirm-uninstall" :disabled="!!busy" @click="run(item, 'delete')">{{ busy ? '正在卸载…' : '确认卸载' }}</button></footer>
    </template>
  </PluginDialog>
</template>

<style scoped>
.installed-page { display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; height: 100%; overflow: hidden; }
.installed-heading { display: flex; flex-shrink: 0; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 14px; margin-bottom: 24px; }
.installed-heading h1 { margin: 0; font-size: 28px; line-height: 1.25; font-weight: 680; }
.installed-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.installed-actions button { display: inline-flex; align-items: center; gap: 7px; font-size: 13px; }
.installed-panel { display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; overflow: hidden; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface-solid); padding: 22px; }
.installed-toolbar { display: flex; flex-shrink: 0; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px; margin-bottom: 24px; }
.installed-search { display: flex; align-items: center; gap: 9px; width: min(310px,100%); margin: 0; padding: 0 12px; border: 1px solid var(--border); border-radius: 7px; color: var(--muted); background: var(--input); }
.installed-search input { width: 100%; min-width: 0; padding: 10px 0; border: 0; background: transparent; font-size: 14px; }
.installed-search:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
.installed-results { font-size: 12px; color: var(--muted); }
.installed-workspace { display: grid; flex: 1; min-height: 0; grid-template-columns: minmax(0,1.45fr) minmax(260px,1fr); grid-template-rows: minmax(0,1fr); gap: 22px; }
.installed-browser { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); grid-template-rows: minmax(0,1fr); gap: 16px; min-width: 0; min-height: 0; position: relative; isolation: isolate; }
.installed-group { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.installed-group+.installed-group { border-left: 1px solid var(--border); padding-left: 16px; }
.installed-group>h2 { display: flex; flex-shrink: 0; align-items: center; gap: 7px; margin: 0 0 12px; color: var(--text); font-weight: 500; font-size: 13px; }
.installed-group>h2>svg { color: var(--muted); flex: none; width: 16px; height: 16px; }
.installed-group[data-group="enabled"]>h2>svg { color: var(--ok); }
.installed-count { margin-left: auto; background: var(--surface-raised); color: var(--muted); border-radius: 5px; min-width: 22px; padding: 1px 5px; text-align: center; font-size: 11px; font-variant-numeric: tabular-nums; }
.installed-scroll { flex: 1; min-height: 0; }
.installed-list { display: flex; flex-direction: column; gap: 5px; padding: 3px 4px; }
.installed-list>* { flex-shrink: 0; }
.installed-detail-area { scrollbar-width: thin; scrollbar-color: color-mix(in srgb,var(--muted) 45%,transparent) transparent; }
.installed-detail-area::-webkit-scrollbar { width: 6px; }
.installed-detail-area::-webkit-scrollbar-thumb { background: color-mix(in srgb,var(--muted) 45%,transparent); border-radius: 6px; }
.installed-detail-area::-webkit-scrollbar-thumb:hover { background: var(--accent); }
.installed-choice { position: relative; width: 100%; display: flex; align-items: center; gap: 9px; padding: 12px 8px; border: 1px solid transparent; border-radius: 7px; text-align: left; background: transparent; transition: background-color .18s ease,border-color .18s ease; }
.installed-choice:hover:not(:disabled) { background: var(--surface-raised); border-color: var(--border); }
.installed-choice[aria-pressed="true"],.installed-choice[aria-pressed="true"]:hover:not(:disabled) { background: color-mix(in srgb,var(--primary) 12%,var(--surface-solid)); border-color: color-mix(in srgb,var(--accent) 13%,var(--border)); }
.installed-choice[aria-pressed="true"] .installed-icon { color: var(--accent); background: var(--surface-solid); }
.installed-icon { display: inline-grid; place-items: center; flex: none; width: 31px; height: 33px; border-radius: 7px; background: var(--surface-raised); color: var(--muted); }
.installed-icon svg { width: 18px; height: 18px; }
.installed-identity { min-width: 0; flex: 1; }
.installed-title { display: block; font-size: 14px; font-weight: 500; overflow-wrap: anywhere; }
.installed-package { display: block; color: var(--muted); font-size: 11px; overflow-wrap: anywhere; margin-top: 3px; }
.installed-deployment { display: flex; align-items: center; gap: 4px; margin-top: 5px; color: var(--warn); font-size: 11px; font-weight: 400; overflow-wrap: anywhere; }
.installed-deployment>svg { width: 12px; height: 12px; flex: none; }
.installed-deployment.synced { color: var(--ok); }
.installed-deployment.failed { color: var(--danger); }
.installed-deployment.muted { color: var(--muted); }
.installed-issue { display: block; color: var(--warn); font-size: 11px; margin-top: 5px; }
.installed-empty { padding: 20px 8px; color: var(--muted); font-size: 12px; text-align: center; overflow-wrap: anywhere; }
.installed-detail-area { min-width: 0; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; padding: 8px 6px 12px 22px; border-left: 1px solid var(--border); }
.installed-detail { min-width: 0; }
.installed-detail-heading { display: flex; align-items: center; gap: 12px; }
.installed-detail-heading>div { min-width: 0; }
.installed-detail-heading h2 { margin: 0; font-size: 20px; font-weight: 500; overflow-wrap: anywhere; }
.installed-detail-heading .installed-icon { width: 44px; height: 44px; }
.installed-detail-heading .installed-icon svg { width: 22px; height: 22px; }
.installed-description { color: var(--muted); font-size: 13px; line-height: 1.85; overflow-wrap: anywhere; margin: 22px 0; }
.installed-facts { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; margin: 25px 0; }
.installed-facts dt { color: var(--muted); font-size: 12px; }
.installed-facts dd { margin: 7px 0 0; font-size: 13px; overflow-wrap: anywhere; }
.installed-toggle { display: inline-flex; align-items: center; gap: 7px; margin: 0; font-size: 12px; color: var(--muted); white-space: nowrap; }
.installed-toggle input[type="checkbox"] { appearance: none; width: 31px; height: 18px; min-height: 0; margin: 0; border: 0; border-radius: 12px; background: var(--border); padding: 0; flex: none; position: relative; transition: background-color .2s ease; }
.installed-toggle input:before { content: ''; position: absolute; left: 3px; top: 3px; width: 12px; height: 12px; border-radius: 50%; background: var(--surface-solid); transition: transform .2s cubic-bezier(.22,1,.36,1); }
.installed-toggle input:checked { background: var(--accent); }
.installed-toggle input:checked:before { transform: translateX(13px); }
.installed-toggle input:disabled { opacity: .5; }
.installed-scope-heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 26px 0 10px; }
.installed-scope-heading h3 { margin: 0; font-size: 13px; font-weight: 500; }
.installed-text-button { padding: 4px 0; border: 0; background: transparent; color: var(--accent); font-size: 12px; }
.installed-sync-summary { color: var(--muted); font-size: 11px; margin: 0 0 8px; }
.sync-server { padding: 12px 0; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
.sync-server summary { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-size: 12px; cursor: pointer; }
.sync-server summary>span:first-child { min-width: 0; }
.installed-sync-phase { color: var(--muted); flex: none; font-size: 11px; }
.installed-sync-phase.synced { color: var(--ok); }
.installed-sync-phase.failed { color: var(--danger); }
.sync-server small { display: block; color: var(--muted); margin-top: 8px; font-size: 11px; }
.sync-server small.error { color: var(--danger); }
.installed-management { border-top: 1px solid var(--border); margin-top: 28px; padding-top: 17px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 14px; }
.installed-management p { color: var(--muted); font-size: 11px; margin: 0; max-width: 230px; }
.installed-management button { font-size: 12px; }
.installed-protected { display: inline-flex; align-items: center; gap: 5px; color: var(--muted); font-size: 11px; }
.plugin-state { color: var(--warn); font-size: 12px; overflow-wrap: anywhere; }
.plugin-state button { margin-top: 8px; font-size: 12px; }
.plugin-detail-enter-active,.plugin-detail-leave-active { transition: opacity .14s ease,transform .14s ease; }
.plugin-detail-enter-from { opacity: 0; transform: translateY(7px); }
.plugin-detail-leave-to { opacity: 0; transform: translateY(-5px); }
.deployment-servers { display: grid; gap: 12px; margin: 16px 0; }
.server-choice { display: flex; align-items: center; gap: 10px; padding: 12px; border: 1px solid var(--border); border-radius: 10px; }
.server-choice input { width: 18px; height: 18px; accent-color: var(--accent); flex-shrink: 0; }
.server-choice span { flex: 1; overflow-wrap: anywhere; }
.deployment-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 12px; margin-top: 20px; }
.file-issue { display: block; max-width: 18rem; margin-top: 4px; overflow-wrap: anywhere; }
@media(max-width:950px) {
  .installed-workspace { grid-template-columns: minmax(0,1fr); grid-template-rows: minmax(0,1fr) minmax(0,1fr); gap: 24px; }
  .installed-detail-area { border-left: 0; border-top: 1px solid var(--border); padding: 24px 0 0; }
  .installed-detail { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap: 0 28px; }
  .installed-detail-heading,.installed-description,.installed-facts,.plugin-state { grid-column: 1; }
  .installed-scope-heading { grid-column: 2; grid-row: 1; margin: 0 0 10px; align-self: start; }
  .sync-status { grid-column: 2; grid-row: 2 / span 3; }
  .installed-management { grid-column: 1 / -1; }
}
@media(max-width:620px) {
  .installed-panel { padding: 15px; }
  .installed-heading h1 { font-size: 22px; }
  .installed-search { width: 100%; }
  .installed-search input { font-size: 16px; }
  .installed-browser { gap: 10px; }
  .installed-group+.installed-group { padding-left: 10px; }
  .installed-group>h2 { gap: 5px; font-size: 12px; }
  .installed-choice { gap: 6px; padding: 10px 5px; }
  .installed-choice .installed-icon { width: 24px; height: 29px; }
  .installed-choice .installed-title { font-size: 13px; }
  .installed-detail { display: block; }
  .installed-scope-heading { margin-top: 26px; }
}
@media(pointer:coarse) { .installed-page button,.installed-toggle { min-height: 44px; } }
@media(prefers-reduced-motion:reduce) {
  .installed-choice,.installed-toggle input,.installed-toggle input:before,.plugin-detail-enter-active,.plugin-detail-leave-active { transition: none; }
  .plugin-detail-enter-from,.plugin-detail-leave-to { transform: none; }
}
</style>
