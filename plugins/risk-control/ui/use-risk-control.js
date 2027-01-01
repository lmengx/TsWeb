import { ref, computed, watch, onUnmounted } from 'vue';

export const TARGETS = [
  { key: 'all', label: '所有玩家', hint: '全部玩家（含未登录）' },
  { key: 'proxy', label: '海外/代理玩家', hint: '海外、非允许运营商及代理特征；属于网络归属推断' },
  { key: 'register-under-1h', label: '注册不足1小时', hint: '已登录账号注册时间不足 60 分钟' },
  { key: 'playtime-under-1h', label: '游玩不足1小时', hint: '已登录玩家累计游玩时间不足 60 分钟' },
  { key: 'not-logged-in', label: '未登录玩家', hint: '尚未登录账号；仅支持禁言或踢出' },
];
export const targetLabels = keys => keys.map(k => TARGETS.find(t => t.key === k)?.label || k).join('、') || '未选择群体';
export const sameTargets = (a, b) => [...a].sort().join(',') === [...b].sort().join(',');
const clone = x => JSON.parse(JSON.stringify(x));

export function useRiskControl(host) {
  const config = ref(null), snapshot = ref(null), settings = ref(null);
  const settingsBase = ref(null), settingsRevision = ref(''), settingsConflict = ref(false);
  const selected = ref([]), expanded = ref(''), loading = ref(false), busy = ref('');
  const error = ref(''), listError = ref(''), success = ref(''), kickConfirm = ref(false);
  const currentServer = () => host.state.serverId;
  const settingsOf = c => ({ qqBindExempt: c.qqBindExempt, exemptGroups: clone(c.exemptGroups), proxy: clone(c.proxy) });
  const settingsDirty = computed(() => !!settingsBase.value && JSON.stringify(settings.value) !== JSON.stringify(settingsBase.value));
  function resetSettings() {
    if (!config.value) return;
    settings.value = settingsOf(config.value); settingsBase.value = settingsOf(config.value);
    settingsRevision.value = config.value.revision; settingsConflict.value = false;
  }
  function acceptConfig(next, saved = false) {
    const dirty = settingsDirty.value;
    const unchanged = JSON.stringify(settingsOf(next)) === JSON.stringify(settingsBase.value);
    config.value = next;
    if (saved || !dirty) resetSettings();
    else if (!settingsConflict.value && unchanged) settingsRevision.value = next.revision;
    else settingsConflict.value = true;
  }
  const players = computed(() => snapshot.value?.players || []);
  const hitPlayers = key => players.value.filter(p => p.targets?.includes(key));
  const hits = computed(() => players.value.filter(p => selected.value.some(t => p.targets?.includes(t))));
  const affected = computed(() => hits.value.filter(p => !p.protectedPlayer));
  const entryUnsupported = computed(() => selected.value.includes('not-logged-in') && !selected.value.includes('all'));
  const stale = computed(() => !!config.value && snapshot.value?.revision !== config.value.revision);
  const canWrite = computed(() => !!config.value && !loading.value && !busy.value);
  const canAct = computed(() => canWrite.value && !!snapshot.value && !stale.value && !listError.value);
  let epoch = 0, alive = true, timer, readController, writeController;
  const valid = (n, server) => alive && n === epoch && server === currentServer();
  const cancelTimer = () => clearTimeout(timer);
  function schedule() {
    cancelTimer();
    if (alive && currentServer()) timer = setTimeout(refreshPlayers, snapshot.value?.players?.some(p => p.proxyStatus === 'pending') ? 2000 : 5000);
  }
  async function refreshPlayers() {
    cancelTimer();
    if (!alive || !currentServer() || busy.value) { schedule(); return; }
    const n = epoch, server = currentServer();
    readController?.abort(); const controller = readController = new AbortController();
    try {
      const data = await host.api('/api/risk-control/players', { signal: controller.signal });
      if (!valid(n, server) || controller.signal.aborted) return;
      snapshot.value = data; listError.value = '';
      if (data.revision !== config.value?.revision) {
        kickConfirm.value = false;
        const result = await host.api('/api/risk-control/config', { signal: controller.signal });
        if (!valid(n, server) || controller.signal.aborted) return;
        acceptConfig(result.config);
      }
    } catch (err) {
      if (valid(n, server) && !controller.signal.aborted) { listError.value = '名单刷新失败：' + err.message; kickConfirm.value = false; }
    } finally { if (valid(n, server) && !controller.signal.aborted) schedule(); }
  }
  async function load() {
    const n = ++epoch, server = currentServer(); cancelTimer();
    readController?.abort(); writeController?.abort();
    config.value = null; settings.value = null; snapshot.value = null; selected.value = []; expanded.value = '';
    settingsBase.value = null; settingsRevision.value = ''; settingsConflict.value = false;
    kickConfirm.value = false; error.value = ''; listError.value = ''; success.value = ''; busy.value = '';
    if (!server) { loading.value = false; return; }
    loading.value = true;
    const controller = readController = new AbortController();
    try {
      const result = await host.api('/api/risk-control/config', { signal: controller.signal });
      if (!valid(n, server) || controller.signal.aborted) return;
      acceptConfig(result.config);
    } catch (err) { if (valid(n, server) && !controller.signal.aborted) error.value = err.message; }
    finally { if (valid(n, server)) loading.value = false; }
    if (valid(n, server) && config.value) await refreshPlayers();
  }
  async function perform(kind, url, json) {
    if (!alive || !config.value || busy.value || !currentServer()) return false;
    const n = epoch, server = currentServer();
    busy.value = kind; success.value = ''; error.value = ''; cancelTimer();
    readController?.abort();
    const controller = writeController = new AbortController();
    try {
      const result = await host.api(url, { method: 'POST', json, signal: controller.signal });
      if (!valid(n, server) || controller.signal.aborted) return false;
      if (result.config) {
        acceptConfig(result.config, kind === 'settings');
      }
      success.value = kind === 'kick' ? `已踢出 ${result.kicked} 人，保护 ${result.skipped} 人，失败 ${result.failed} 人`
        : kind === 'refresh' ? '已开始重新检测' : '配置已保存并生效';
      return true;
    } catch (err) {
      if (valid(n, server) && !controller.signal.aborted) error.value = '操作失败：' + err.message;
      return false;
    } finally {
      if (valid(n, server)) { busy.value = ''; kickConfirm.value = false; await refreshPlayers(); }
    }
  }
  async function setRule(key, enabled) {
    if (enabled ? !canAct.value : !canWrite.value) return;
    if (enabled && (!selected.value.length || key === 'blockEnter' && entryUnsupported.value)) {
      error.value = !selected.value.length ? '请先选择玩家群体' : '未登录群体仅支持禁言或踢出'; return;
    }
    const targets = enabled ? selected.value.filter(t => key !== 'blockEnter' || t !== 'not-logged-in') : config.value[key].targets;
    return perform(key, '/api/risk-control/config', { revision: config.value.revision, patch: { [key]: { enabled, targets } } });
  }
  function confirmKick() {
    if (!canAct.value || !affected.value.length || !selected.value.length) return;
    kickConfirm.value = true;
  }
  async function executeKick() {
    if (!kickConfirm.value || !canAct.value) return;
    return perform('kick', '/api/risk-control/kick', { revision: config.value.revision, targets: [...selected.value], confirmed: true });
  }
  const saveSettings = () => {
    if (!canAct.value || !settingsDirty.value || settingsConflict.value) return false;
    return perform('settings', '/api/risk-control/config', { revision: settingsRevision.value, patch: clone(settings.value) });
  };
  const refreshProxy = () => perform('refresh', '/api/risk-control/proxy/refresh', {});
  watch(selected, () => { kickConfirm.value = false; }, { deep: true });
  watch(() => [currentServer(), host.state.token], load, { immediate: true, flush: 'sync' });
  onUnmounted(() => { alive = false; epoch++; cancelTimer(); readController?.abort(); writeController?.abort(); });
  return { config, settings, settingsDirty, settingsConflict, resetSettings, snapshot, selected, expanded, loading, busy, error, listError, success,
    players, hitPlayers, hits, affected, canAct, canWrite, entryUnsupported, stale, kickConfirm, load, refreshPlayers,
    setRule, confirmKick, executeKick, saveSettings, refreshProxy };
}
