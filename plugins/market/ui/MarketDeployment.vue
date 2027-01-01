<script setup>
import { computed, ref, useId } from 'vue';
import MarketServerArt from './MarketServerArt.vue';
import MarketIcon from './MarketIcon.vue';

const props = defineProps({
  item: { type: Object, required: true },
  servers: { type: Array, required: true },
  expanded: Boolean, locked: Boolean, saving: String, failure: Object,
});
defineEmits(['toggle', 'change']);
const panelId = useId();
const query = ref('');
const filter = ref('all');

/** 某台服务器上该插件的下发状态 → 档位与文案 */
function serverState(item, server) {
  const serverId = server.id;
  const sync = item.sync?.[serverId];
  const excluded = sync?.excluded === true;
  const raw = (item.servers || {})[serverId];
  const offline = !server.connected || server.enabled === false;
  if (!excluded && !item.enabled) {
    if (item.requestedEnabled) return { key: 'pending', label: '待后端就绪' };
    if (offline) return { key: 'offline', label: '全局禁用 · 待连接核对' };
    if (sync?.phase === 'unloaded' && sync.inventoryKnown === true) return { key: 'unloaded', label: '全局禁用 · 已卸载' };
    if (['error', 'retry', 'blocked'].includes(sync?.phase)) return { key: 'failed', label: '全局禁用 · 卸载失败' };
    return { key: 'pending', label: '全局禁用 · 待卸载确认' };
  }
  if (offline) return { key: 'offline', label: excluded ? '已禁用 · 待连接卸载' : '已启用 · 待连接同步' };
  if (sync?.phase === 'unloaded' && sync.inventoryKnown === true) return { key: 'unloaded', label: excluded ? '已禁用 · 已卸载' : '已撤下' };
  if (['error', 'retry', 'blocked'].includes(sync?.phase)) return { key: 'failed', label: excluded ? '已禁用 · 卸载失败' : '同步失败' };
  if (excluded) return { key: 'pending', label: '已禁用 · 待卸载确认' };
  if (sync?.phase === 'synced' && sync.inventoryKnown !== false) return { key: 'loaded', label: '已加载' };
  if (sync?.phase === 'staged') return { key: 'pending', label: '等待世界启动' };
  if (sync?.phase === 'applying') return { key: 'pending', label: '同步中' };
  if (['queued', 'checking', 'waiting'].includes(sync?.phase)) return { key: 'pending', label: '待同步确认' };
  if (!raw) return { key: 'never', label: '未下发' };
  if (raw === 'loaded') return { key: 'loaded', label: '已加载' };
  if (raw === 'pending') return { key: 'pending', label: '待重启' };
  if (raw === 'unloaded') return { key: 'unloaded', label: '已撤下' };
  if (typeof raw === 'string' && raw.startsWith('error')) return { key: 'failed', label: '失败' };
  return { key: 'never', label: String(raw) };
}

// The switch represents saved targeting. Only the receiver's inventory confirms a load or unload.
const rows = computed(() => props.servers.map(server => {
  const state = serverState(props.item, server);
  const sync = props.item.sync?.[server.id];
  const enabled = sync?.excluded !== true;
  const saving = props.saving === server.id;
  const raw = props.item.servers?.[server.id];
  const reason = sync?.error || (typeof raw === 'string' && raw.startsWith('error:') ? raw.slice(6).trim() : '');
  const error = props.failure?.id === server.id ? props.failure.message : state.key === 'failed' && reason;
  const settled = state.key === (enabled && props.item.enabled ? 'loaded' : 'unloaded');
  return { server, enabled, ...state, online: !!server.connected && server.enabled !== false, error, saving, issue: !settled || !!error,
    moving: saving || (state.key === 'pending' && ['queued','checking','applying'].includes(sync?.phase)) };
}));
const loaded = computed(() => rows.value.filter(row => row.key === 'loaded'));
const issues = computed(() => rows.value.filter(row => row.issue));
const summary = computed(() => {
  const groups = new Map();
  for (const row of issues.value) {
    const label = row.error ? '失败' : row.label.split(' · ').at(-1);
    groups.set(label, (groups.get(label) || 0) + 1);
  }
  return [...groups].map(([label, n]) => n > 1 ? n + ' ' + label : label).join(' · ');
});
const groups = computed(() => ({
  all: rows.value, issues: issues.value, loaded: loaded.value,
  disabled: rows.value.filter(row => !row.enabled),
}));
const filters = { all: '全部服务器', issues: '待处理', loaded: '已加载', disabled: '已禁用' };
const visible = computed(() => {
  const needle = query.value.trim().toLowerCase();
  return groups.value[filter.value].filter(row => !needle || row.server.name.toLowerCase().includes(needle));
});
</script>

<template>
  <button class="inst-deploy-btn" :aria-expanded="expanded" :aria-controls="expanded ? panelId : undefined"
    :disabled="locked || !servers.length" @click="$emit('toggle')">
    <span class="deploy-ring" aria-hidden="true">
      <svg viewBox="0 0 40 40" fill="none" stroke-width="3.5">
        <circle cx="20" cy="20" r="17" stroke="var(--border)"/>
        <circle v-if="loaded.length" cx="20" cy="20" r="17" stroke="var(--ok)" stroke-linecap="round"
          pathLength="100" stroke-dasharray="100" :stroke-dashoffset="100 - 100 * loaded.length / servers.length"/>
      </svg>
      <MarketIcon name="server"/>
    </span>
    <span class="deploy-stats">
      <span class="deploy-count">{{ servers.length ? loaded.length + '/' + servers.length + ' 已加载' : '暂无可管理的服务器' }}</span>
      <span v-if="summary" class="deploy-summary" :title="summary">{{ expanded ? issues.length + ' 台需关注' : summary.replaceAll('等待世界启动', '待启动') }}</span>
    </span>
    <span class="deploy-title"><MarketIcon name="branch"/><span><span v-if="expanded" class="sr-fold">收起</span>分服管理</span><MarketIcon name="chevron"/></span>
  </button>
  <section v-if="expanded" :id="panelId" class="inst-deploy" :aria-label="item.title + '分服管理'">
    <header>
      <div class="deploy-filters" role="group" aria-label="服务器筛选">
        <button v-for="(label, key) in filters" :key="key" :aria-pressed="filter === key" @click="filter = key">
          {{ label }} <b>{{ groups[key].length }}</b>
        </button>
      </div>
      <label v-if="servers.length > 5 || query" class="server-search">
        <MarketIcon name="search"/><input type="search" v-model="query" aria-label="搜索服务器" placeholder="搜索服务器">
      </label>
    </header>
    <div class="deploy-list">
      <div v-for="(row,i) in visible" :key="row.server.id" class="inst-pick" :data-state="row.key"
        :class="{ 'has-failed': row.error, 'is-moving': row.moving }" :style="{ '--delay': -i * .4 + 's' }">
        <MarketServerArt :online="row.online" :moving="row.moving"/>
        <div class="server-name">
          <strong>{{ row.server.name }}</strong>
          <span class="connection" :class="{ online: row.online }">
            {{ row.server.enabled === false ? '已停用' : row.server.connected ? '在线' : '离线' }}
          </span>
        </div>
        <div class="receipt" aria-live="polite">
          <span v-if="row.saving" class="status saving">正在保存</span>
          <span v-else :key="row.label" class="status">
            <MarketIcon :name="row.key === 'loaded' ? 'check' : row.key === 'failed' ? 'info' : row.key === 'pending' || row.key === 'offline' ? 'clock' : 'box'" />
            {{ row.label }}
          </span>
        </div>
        <label class="switch" :title="row.enabled ? '关闭此服下发' : '向此服下发'">
          <input type="checkbox" role="switch" :aria-label="row.server.name + '：启用' + (item.title || item.name)"
            :checked="row.enabled" :disabled="locked || item.removing" @change="$emit('change', row.server, $event)" />
          <span aria-hidden="true"></span>
        </label>
        <span v-if="row.moving" class="transmission" :class="{ reverse: row.saving ? row.enabled : !row.enabled }" aria-hidden="true"/>
        <span v-if="row.error" class="receipt-error" role="alert">{{ row.error }}</span>
      </div>
      <p v-if="!visible.length" class="deploy-empty">{{ query ? '没有匹配的服务器' : filter === 'issues' ? '没有待处理的服务器' : '该状态下暂无服务器' }}</p>
    </div>
    <footer><MarketIcon name="info"/>分服管理保存各服偏好。全局禁用会撤下所有服的 DLL，重新启用并就绪后仅向勾选的服同步。离线服重连后执行。</footer>
  </section>
</template>

<style scoped>
button.inst-deploy-btn {
  grid-area: targets; display: flex; gap: 12px; align-items: center; min-width: 0;
  padding: 10px 10px 10px 14px; border-radius: 13px; text-align: left; background: linear-gradient(100deg,var(--surface-raised),color-mix(in srgb,var(--primary) 4%,var(--surface-solid)));
  border: 1px solid var(--market-line);
}
button.inst-deploy-btn[aria-expanded=true], button.inst-deploy-btn:hover:not(:disabled) {
  background: var(--market-tint); border-color: color-mix(in srgb,var(--accent) 25%,var(--market-line));
}
.deploy-ring { flex: none; position: relative; display: grid; place-items: center; color: var(--muted); }
.deploy-ring svg:first-child { width: 38px; height: 38px; transform: rotate(-90deg); }
.deploy-ring svg:last-child { position: absolute; width: 17px; height: 17px; }
.deploy-stats { min-width: 0; display: grid; gap: 2px; }
.deploy-count, .deploy-summary { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.deploy-count { color: var(--text); font-size: 13px; font-weight: 550; }
.deploy-summary { color: var(--warn); font-weight: 400; font-size: 12px; }
.deploy-title {
  display: inline-flex; gap: 7px; align-items: center; margin-left: auto; flex: none; min-height: 36px;
  font-size: 13px; font-weight: 600; color: light-dark(#5040bf,#c4baff); padding: 6px 10px 6px 12px;
  border: 1px solid light-dark(#7058e83b,#998dff4a); border-radius: 10px;
  background: linear-gradient(120deg,#8270fa24,#8270fa11);
  box-shadow: inset 0 1px 0 light-dark(#ffffffbb,#ffffff0c);
}
.deploy-title svg:first-child { width: 16px; height: 16px; }
.deploy-title svg:last-child { width: 14px; height: 14px; transform: rotate(90deg); }
.inst-deploy-btn:hover:not(:disabled) .deploy-title { background-color: #8270fa1c; }
.inst-deploy-btn[aria-expanded=true] .deploy-title {
  color: white; border-color: transparent; background: linear-gradient(120deg,#7161ed,#5944c7);
  box-shadow: inset 0 1px 0 #ffffff30,0 3px 9px #5135ba26;
}
[aria-expanded=true] .deploy-title svg:last-child { transform: rotate(-90deg); }
.sr-fold { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.inst-deploy {
  grid-column: 1 / -1; min-width: 0; margin: 0 0 0 10px; padding: 16px 0;
  border-top: 1px solid var(--market-line);
}
.inst-deploy header, .deploy-filters, .inst-deploy footer, .server-name, .connection, .status, .server-search {
  display: flex; align-items: center; gap: 8px;
}
.inst-deploy header { flex-wrap: wrap; justify-content: space-between; margin-bottom: 14px; }
.deploy-filters { gap: 3px; flex-wrap: wrap; padding: 3px; border-radius: 11px; background: var(--surface-raised); }
.deploy-filters button { padding: 6px 12px; border-radius: 8px; background: transparent; border: 0; font-size: 12px; color: var(--muted); }
.deploy-filters button[aria-pressed=true] { background: var(--surface-solid); box-shadow: 0 1px 4px #16173714; color: var(--text); }
.deploy-filters b { margin-left: 4px; color: var(--accent); font-weight: 600; font-variant-numeric: tabular-nums; }
.inst-deploy .server-search { margin: 0; padding: 0 10px; border: 1px solid var(--border); border-radius: 10px; color: var(--subtle); min-width: 0; }
.server-search input { flex: 1; min-width: 0; font-size: 13px; min-height: 34px; padding: 0; background: transparent; border: 0; color: var(--text); }
.server-search input:focus { box-shadow: none; outline: none; }
.server-search:focus-within { border-color: var(--accent); }
.deploy-list { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 12px; }
.inst-pick {
  --state: var(--muted); --lamp: #96a5c2;
  position: relative; min-width: 0; display: grid; align-content: center; align-items: center;
  grid-template-columns: 60px minmax(0,1fr) 44px; grid-template-areas: "art name toggle" "art status toggle";
  gap: 0 10px; padding: 12px 15px 12px 10px; border-radius: 13px; overflow: hidden;
  border: 1px solid color-mix(in srgb,var(--lamp) 22%,var(--market-line));
  background: radial-gradient(ellipse 160px 120px at 0 20%,color-mix(in srgb,var(--lamp) 15%,transparent),transparent),
    color-mix(in srgb,var(--lamp) 3%,var(--surface-solid));
}
.inst-pick[data-state=loaded] { --state: var(--ok); --lamp: #25c6a4; }
.inst-pick[data-state=pending] { --state: var(--warn); --lamp: #f5a13c; }
.inst-pick[data-state=failed], .inst-pick.has-failed { --state: var(--danger); --lamp: #fc637f; }
.inst-pick.is-moving { --lamp: #8287ff; }
.inst-pick:hover, .inst-pick:focus-within { border-color: color-mix(in srgb,var(--lamp) 65%,var(--border)); }
.rack { grid-area: art; }
.server-name { grid-area: name; min-width: 0; overflow-wrap: anywhere; align-self: end; flex-wrap: wrap; gap: 3px 10px; }
.server-name strong { font-size: 14px; font-weight: 600; }
.inst-deploy footer svg, .server-search svg, .status svg { width: 15px; height: 15px; flex: none; }
.connection, .inst-deploy footer, .deploy-empty { color: var(--subtle); font-size: 12px; }
.connection { gap: 5px; font-size: 11px; }
.connection::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.connection.online { color: var(--ok); }
.connection.online::before { box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 10%,transparent); }
.receipt { grid-area: status; align-self: start; padding-top: 5px; min-width: 0; font-size: 12px; overflow-wrap: anywhere; }
.status { gap: 5px; color: var(--state); }
.saving { color: var(--accent); }
.receipt-error { grid-column: 1/-1; color: var(--danger); overflow-wrap: anywhere; font-size: 12px; margin: 5px; }
.transmission { position: absolute; inset: auto 0 0; height: 3px; background: var(--market-tint); }
.transmission::before { content: ""; display: block; width: 40%; height: 100%; background: linear-gradient(90deg, transparent, var(--accent)); }
.transmission.reverse { transform: scaleX(-1); }
.switch { grid-area: toggle; }
.inst-pick .switch { display: grid; place-items: center; margin: 0; justify-content: center; min-height: 44px; position: relative; }
.inst-pick .switch input[type=checkbox] { position: absolute; inset: 0; margin: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.switch span { display: block; width: 38px; height: 22px; border-radius: 22px; background: var(--subtle); pointer-events: none; }
.switch span::before { content: ""; display: block; width: 16px; height: 16px; border-radius: 50%; background: white; margin: 3px; box-shadow: 0 1px 3px #0a102233; }
.switch input:checked + span { background: var(--primary); }
.switch input:checked + span::before { transform: translateX(16px); }
.switch input:disabled + span { opacity: .6; }
.switch input:focus-visible + span { outline: 2px solid var(--accent); outline-offset: 3px; }
.inst-deploy footer { padding-top: 13px; line-height: 1.6; }
.deploy-empty { grid-column: 1/-1; text-align: center; padding: 14px; }
@media(prefers-reduced-motion:no-preference) {
  .transmission::before { animation: send 1s linear infinite; }
  .switch span { transition: background .2s; }
  .switch span::before { transition: transform .28s cubic-bezier(.2,.88,.3,1.38); }
  .deploy-ring circle { transition: stroke-dashoffset .5s ease; }
  .deploy-title svg:last-child, .rack { transition: transform .32s ease; }
  .deploy-title { transition: background .2s, box-shadow .2s, color .2s; }
  .inst-pick:hover .rack { transform: translateY(-2px) scale(1.06); }
  .inst-pick { transition: border-color .24s; }
  .status svg { animation: receipt .45s ease-out; }
  .inst-pick[data-state="loaded"] .status svg { stroke-dasharray: 65; animation: draw .6s ease-out; }
  @keyframes send { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
  @keyframes receipt { from { opacity: 0; transform: scale(.5); } }
  @keyframes draw { from { stroke-dashoffset: 65; } }
}
@container market (931px <= width <= 1310px) {
  button.inst-deploy-btn { gap: 8px; padding: 10px; }
  .deploy-title { padding-inline: 8px; gap: 5px; }
  .deploy-summary { font-size: 11.5px; }
}
@container market (min-width: 1390px) {
  .deploy-list { grid-template-columns: repeat(4,minmax(0,1fr)); }
}
@container market (max-width: 930px) {
  .inst-deploy { margin: 12px 0 0; padding: 12px 0 0; }
  .deploy-list { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 10px; }
}
@container market (max-width: 675px) {
  .deploy-list { grid-template-columns: minmax(0,1fr); gap: 8px; }
  .inst-pick { grid-template-columns: 50px minmax(0,1fr) 44px; gap: 0 8px; padding: 10px; }
  .server-search { width: 100%; }
  .server-search input { font-size: 16px; }
  .inst-deploy footer { align-items: flex-start; }
  .deploy-filters { width: 100%; }
  .deploy-filters button { flex: 1; padding-inline: 4px; white-space: nowrap; }
}
@container market (max-width: 410px) {
  .deploy-filters { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); }
  button.inst-deploy-btn { padding: 8px; gap: 7px; }
  .deploy-title, .deploy-count { font-size: 12px; }
  .deploy-summary { font-size: 11px; }
  .deploy-title { gap: 4px; padding-inline: 8px; }
  .deploy-title svg:first-child { display: none; }
  .deploy-ring svg:first-child { width: 32px; height: 32px; }
}
</style>
