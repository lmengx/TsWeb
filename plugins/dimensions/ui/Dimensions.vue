<script setup>
import { policySections } from './policy-sections.js'
import DimensionIcon from './DimensionIcon.vue'
import DimensionSelect from './DimensionSelect.vue'
import { computed, ref, reactive, onMounted, onUnmounted } from 'vue'
import { useHost, useDirtyGuard } from '@tsweb/client'
import ProcessPanel from './ProcessPanel.vue'
import ConsolePanel from './ConsolePanel.vue'
import ConfigEditor from './ConfigEditor.vue'
import AccountsPanel from './AccountsPanel.vue'
import ConfirmationDialog from './ConfirmationDialog.vue'
import WorldWizard from './WorldWizard.vue'
import WorldCard from './WorldCard.vue'
import EntryServices from './EntryServices.vue'
import MainCityCard from './MainCityCard.vue'
import './theme.css'
import { maintenanceActive, maintenanceDefaults } from '../maintenance.js'
import { targetStatus } from './target-status.js'
const host = useHost()
const config = ref(null), servers = ref([]), snapshot = ref(null), editor = ref(null)
const wizard = ref(false), admissionDirty = ref(false)
const initialIssues = ref(null)
const loading = ref(true), saving = ref(false), error = ref(''), editorError = ref(''), statusError = ref(''), message = ref('')
const tab = ref('players'), selected = reactive({}), busySessions = reactive({}), confirmation = ref(null)
const logs = ref([]), logCursor = ref(0), logLoaded = ref(false), logError = ref(''), logTruncated = ref(false), logEpoch = ref(0)
const controllers = new Set()
let alive = true, timer, polling = false, generation = 0
const dirty = computed(() => !!editor.value && JSON.stringify(editor.value.config) !== editor.value.baseline)
useDirtyGuard(() => dirty.value || admissionDirty.value || wizard.value)
const sessions = computed(() => snapshot.value?.sessions || [])
const targets = computed(() => config.value?.targets || [])
const targetIssues = computed(() => snapshot.value?.targetIssues ?? initialIssues.value ?? targets.value.flatMap(row => {
  const server = servers.value.find(server => server.id === row.serverId)
  return !server ? [{ id: row.id, reason: 'missing', message: '管理服务器已删除，可移除此残留配置' }] : server.enabled === false ? [{ id: row.id, reason: 'disabled', message: '管理服务器已停用，请先在服务器管理中启用' }] : []
}))
const healthFor = row => {
  const issue = targetIssues.value.find(i => i.id === row.id)
  const health = targetStatus(row, { runtime: snapshot.value?.runtime, bridge: snapshot.value?.bridges?.[row.id], issue })
  return issue?.reason === 'changed' ? { ...health, label: '管理绑定已变更' } : health
}
const availableTargets = computed(() => targets.value.filter(row => healthFor(row).code === 'ready'))
const workspaces = [
  { id: 'players', label: '世界总览', icon: 'worlds' },
  { id: 'sessions', label: '玩家连接', icon: 'people' },
  { id: 'accounts', label: '中心账号', icon: 'account' },
  { id: 'logs', label: '运行日志', icon: 'logs' },
  { id: 'events', label: '操作记录', icon: 'history' },
]
const policyDetails = computed(() => ({
  accounts: config.value.identity?.enabled ? '已启用中心账号' : '使用原有登录规则',
  login: '密码、UUID 与 QQ',
  archives: (config.value.identity?.archiveGroups?.length || 0) + ' 个存档组',
  channels: (config.value.identity?.channels?.length || 0) + ' 个频道',
}))
const showServices = ref(false)
const worldFilter = ref('all'), worldQuery = ref('')
function toggleMaintenanceFilter() {
  worldQuery.value = ''
  worldFilter.value = worldFilter.value === 'maintenance' ? 'all' : 'maintenance'
}
function clearFilters() {
  worldFilter.value = 'all'
  worldQuery.value = ''
}
const worldCards = computed(() => targets.value.map(row => ({ row, health: healthFor(row), maintenance: maintenanceActive(row) })))
const maintenanceTargets = computed(() => worldCards.value.filter(card => card.maintenance).map(card => card.row))
const worldFilters = computed(() => [
  { id: 'all', label: '全部世界', count: targets.value.length },
  { id: 'ready', label: '可接入', count: availableTargets.value.length },
  { id: 'maintenance', label: '维护中', count: maintenanceTargets.value.length },
  { id: 'attention', label: '待处理', count: worldCards.value.filter(card => !['ready', 'maintenance', 'disabled'].includes(card.health.code)).length },
])
const visibleWorldCards = computed(() => {
  const query = worldQuery.value.trim().toLowerCase()
  return worldCards.value.filter(({ row, health, maintenance }) => {
    if (query && ![row.name, '/' + row.command, row.host + ':' + row.port].some(value => value?.toLowerCase().includes(query))) return false
    if (worldFilter.value === 'maintenance') return maintenance
    if (worldFilter.value === 'attention') return !['ready', 'maintenance', 'disabled'].includes(health.code)
    return worldFilter.value === 'all' || health.code === worldFilter.value
  })
})
const channelsFor = id => (config.value?.identity?.channels || []).filter(channel => channel.members?.some(member => member.targetId === id)).length
const maintenanceSummary = row => row.maintenance?.until ? '预计 ' + new Date(row.maintenance.until).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) + ' 结束' : '由管理员手动结束'
const missingTargets = computed(() => targets.value.filter(row => targetIssues.value.some(issue => issue.id === row.id && issue.reason === 'missing')))
const issueFor = id => targetIssues.value.find(issue => issue.id === id)
const configConflict = computed(() => snapshot.value?.revision !== undefined && snapshot.value.revision !== config.value?.revision)
const modalOpen = computed(() => !!editor.value || wizard.value || !!confirmation.value)
const startBlocked = computed(() => !edition.standalone && targetIssues.value.some(issue => targets.value.some(row => row.id === issue.id && row.enabled)) ? '请先处理已删除或停用的管理服务器，再启动中转。' : !targets.value.some(row => row.enabled && row.entry) || !config.value?.fallbackId ? '请先添加世界，并在入口编辑中配置默认世界和备用大厅。' : '')
const switchTargets = computed(() => targets.value.filter(row => row.enabled && !issueFor(row.id) && (snapshot.value?.bridges?.[row.id]?.ready || maintenanceActive(row))))
const targetName = id => targets.value.find(row => row.id === id)?.name || '未知子服'
const phase = computed(() => ({ running: '运行中', stopped: '已停止', starting: '启动中', stopping: '停止中', waiting: '等待子服', retrying: '恢复中', error: '运行异常' })[snapshot.value?.runtime?.phase] || '尚未连接')
const transferText = session => session.maintenanceTargetId ? (session.connected ? '维护等待 · 结束后自动返回' : '正在载入维护世界') : session.mainCity ? (session.authenticationState === 'authenticated' ? '主城 · 已验证中心账号' : '主城 · 等待账号验证') : session.verifying ? '隔离世界 · 等待验证码' : session.transfer?.result === 'completed' ? '出生已确认' : session.transfer?.playerSpawnSelfSeen ? '49 已到，客户端出生未确认' : session.connected ? '已接入，等待出生确认' : '连接中'
const eventNames = { 'config.saved': '保存配置', 'switch.requested': '发起切服', switching: '正在切服', joined: '玩家进入', left: '玩家离开', fallback: '转往备用大厅', kick: '结束连接', 'process.start': '启动进程', 'process.stop': '停止进程', 'process.restart': '重启进程', 'maintenance.entered': '转入维护世界', 'maintenance.waiting': '维护等待', 'maintenance.rejected': '维护拒绝切服', 'maintenance.returning': '维护结束自动返回' }
Object.assign(eventNames, {
  'entry.started': '入口已启动', 'entry.paused': '入口已暂停', heartbeat: '运行心跳',
  'bridge.synced': '桥接已同步', 'bridge.unavailable': '桥接不可用', 'bridge.syncDeferred': '等待桥接同步',
  'bridge.revokeDeferred': '等待撤销旧绑定', 'bridge.revoked': '旧绑定已撤销',
})
function formatLog(row) {
  if (!edition.standalone || !row.message?.startsWith('{')) return row
  let event
  try { event = JSON.parse(row.message) } catch { return row }
  if (!Object.hasOwn(eventNames, event.type)) return row
  const warning = ['bridge.unavailable', 'bridge.syncDeferred', 'bridge.revokeDeferred'].includes(event.type)
  return { ...row, level: warning && row.level === 'info' ? 'warn' : row.level, message: eventNames[event.type] + ' · ' + row.message }
}
const edition = defineProps({ standalone: Boolean })
const pendingRevocations = computed(() => snapshot.value?.pendingRevocations ?? snapshot.value?.runtime?.pendingRevocations ?? 0)
const atCapacity = computed(() => targets.value.length >= 32 && (!edition.standalone || targets.value.every(t => t.enabled)))
const wizardServers = computed(() => {
  if (!edition.standalone) return servers.value
  const staged = targets.value.filter(t => !t.enabled && !issueFor(t.id) && !servers.value.some(s => s.id === t.serverId && s.enabled === false))
  const unbound = targets.value.length < 32 ? servers.value.filter(s => !targets.value.some(t => t.serverId === s.id)) : []
  return [...staged.map(t => ({ ...t, id: t.serverId, enabled: true, staged: true })), ...unbound]
})
async function refreshServers() {
  if (!edition.standalone) return
  const current = generation
  try {
    const data = await request('servers')
    if (alive && current === generation) servers.value = data.servers
  } catch (err) {
    if (alive && err.name !== 'AbortError') error.value = err.message
  }
}
async function request(url, options = {}) {
  if(edition.standalone && url==='status') url='workspace'
  const controller = new AbortController(); controllers.add(controller)
  try { return await host.api('/api/dimensions/' + url, { ...options, signal: controller.signal }) }
  finally { controllers.delete(controller) }
}
async function load() {
  const current = ++generation; loading.value = true; error.value = ''
  try {
    const [saved, choices] = await Promise.all([request('config'), request('servers')])
    if (!alive || current !== generation) return
    config.value = saved.config; servers.value = choices.servers; initialIssues.value = saved.targetIssues ?? null
    await refresh()
  } catch (err) { if (alive && err.name !== 'AbortError') error.value = err.message }
  finally { if (alive && current === generation) loading.value = false }
}
async function refresh() {
  if (polling || !alive) return
  polling = true
  const current = generation, revision = config.value?.revision
  try { await Promise.all([refreshLogs(), (async () => { const data = await request('status'); if (alive && current === generation && revision === config.value?.revision && (!Number.isSafeInteger(data.revision) || data.revision >= config.value.revision)) { snapshot.value = data; statusError.value = data.error || '' } })()]) }
  catch (err) { if (alive && err.name !== 'AbortError') statusError.value = err.message }
  finally { polling = false }
}
async function refreshLogs() {
  try {
    const data = await request(`logs?after=${logCursor.value}&limit=200`)
    if (!alive) return
    if (Number.isSafeInteger(data.cursor) && data.cursor < logCursor.value) { logs.value = []; logCursor.value = 0; logEpoch.value++; return }
    const byId = new Map([...logs.value, ...(data.logs || []).map(formatLog)].map(row => [row.id, row]))
    logs.value = [...byId.values()].sort((a, b) => a.id - b.id).slice(-400)
    logCursor.value = data.cursor || logCursor.value; logLoaded.value = true; logError.value = ''; logTruncated.value = !!data.truncated
  } catch (err) { if (alive && err.name !== 'AbortError') logError.value = err.message }
}
function openEditor(kind, id = '') {
  const targetId = kind === 'target' ? id : ''
  const initialSection = kind === 'identity' ? id : ''
  if (saving.value || !config.value || editor.value || wizard.value) return
  const draft = JSON.parse(JSON.stringify(config.value))
  draft.captchaWorld ??= { source: 'builtin', assetId: '', spawnX: null, spawnY: null }
  const edited = kind === 'target' && draft.targets.find(row => row.id === targetId)
  if (edited) edited.maintenance ??= maintenanceDefaults()
  if (kind === 'target') refreshServers()
  editor.value = { kind, standalone: edition.standalone, targetId, initialSection, config: draft, baseline: JSON.stringify(draft), isNew: false }
  editorError.value = ''
  admissionDirty.value = false
}
function addTarget() {
  if (saving.value || modalOpen.value || configConflict.value || atCapacity.value) return
  refreshServers()
  wizard.value = true
}
function openCitySettings() {
  if (saving.value) return
  if (editor.value?.kind === 'identity') { editor.value.kind = 'mainCity'; editor.value.returnToIdentity = true }
  else openEditor('mainCity')
}
async function worldAdded(job) { clearFilters(); config.value = job.config; wizard.value = false; message.value = job.message; await refresh() }
function cancelEditor() { if (!saving.value) { editor.value = null; editorError.value = ''; admissionDirty.value = false } }
function closeEditor() {
  if (saving.value) return
  if (!dirty.value && !admissionDirty.value) return cancelEditor()
  confirmation.value = { type: 'discard', title: '放弃本次修改？', text: '未保存的修改将被丢弃，已保存的入口和子服配置不变。' }
}
function reloadEditor() {
  if (saving.value) return
  confirmation.value = { type: 'reload', title: '重新读取配置？', text: '放弃本次编辑并读取最新配置。' }
}
async function saveEditor(candidate = editor.value?.config, maintenanceTransfers) {
  if (saving.value || !candidate) return
  if (admissionDirty.value) { editorError.value = '请先保存子服人数策略，再保存世界配置；人数策略使用单独的保存按钮。'; return }
  if (!maintenanceTransfers) {
    const enabling = candidate.targets.filter(row => row.enabled && maintenanceActive(row) && !maintenanceActive(targets.value.find(old => old.id === row.id)))
    if (enabling.length) {
      saving.value = true
      try { const status = await request('status'); if (!alive) return; snapshot.value = status }
      catch (err) { if (alive) editorError.value = '无法核对在线玩家：' + err.message; return }
      finally { if (alive) saving.value = false }
      const rows = enabling.map(row => ({ targetId: row.id, name: row.name, count: sessions.value.filter(session => session.targetId === row.id && !session.maintenanceTargetId).length, destinationId: 'maintenance', destinations: candidate.targets.filter(target => target.id !== row.id && target.enabled && !maintenanceActive(target) && snapshot.value?.bridges?.[target.id]?.ready) })).filter(row => row.count || snapshot.value?.population?.some(p => p.id === row.targetId && p.online > 0))
      if (rows.length) { confirmation.value = { type: 'maintenance', title: '开启维护并处理在线玩家', text: '请选择各子服中转玩家的去向。默认进入维护世界，维护结束后自动返回；转到其他真实世界或保留在线的玩家不自动召回。直连玩家无法由维度转移。取消则不保存维护状态。', candidate: JSON.parse(JSON.stringify(candidate)), rows }; return }
    }
  }
  saving.value = true; error.value = ''; editorError.value = ''; message.value = ''
  try {
    const payload = JSON.parse(JSON.stringify(candidate)); if (maintenanceTransfers) payload.maintenanceTransfers = maintenanceTransfers
    if (edition.standalone && editor.value?.probePassword) {
      if (payload.targets.some(t => t.id === editor.value.targetId)) payload.password = editor.value.probePassword
      editor.value.probePassword = ''
    }
    const data = await request('config', { method: 'PUT', json: payload })
    if (!alive) return
    config.value = data.config; editor.value = null; admissionDirty.value = false
    snapshot.value = { ...snapshot.value, revision: data.config.revision, runtime: data.runtime }
    message.value = edition.standalone && data.runtime.phase === 'stopped' ? '配置已保存，入口已暂停。可在维度代理中恢复入口。' : data.runtime.phase === 'running' ? '配置已保存并应用' : data.runtime.phase === 'error' ? '配置已保存，应用失败，请查看运行状态' : data.config.enabled ? '配置已保存，等待子服完成对接后自动启动' : '配置已保存，中转已停止；点击启动进程即可开启入口'
    const failures = data.maintenanceTransfer?.results?.filter(row => row.error) || []
    if (data.maintenanceTransfer?.error || failures.length) error.value = '维护配置已保存，但部分转移未完成：' + (data.maintenanceTransfer.error || failures.map(row => row.error).join('；'))
    await refresh()
  } catch (err) { if (alive && err.name !== 'AbortError') { if (editor.value) editorError.value = err.message; else error.value = err.message } }
  finally { if (alive) saving.value = false }
}
function toggleCaptcha(event) {
  const enabled = event.target.checked
  event.target.checked = !!config.value.captchaEnabled
  if (saving.value || editor.value || wizard.value) return
  return saveEditor({ ...config.value, captchaEnabled: enabled })
}
function removeTarget() {
  if (saving.value || !editor.value) return
  const row = editor.value.config.targets.find(row => row.id === editor.value.targetId)
  if (!row) return
  const missing = issueFor(row.id)?.reason === 'missing'
  if (!missing && editor.value.config.enabled && editor.value.config.fallbackId === row.id) { editorError.value = '请先在入口编辑中选择其他备用大厅，再移除此子服。'; return }
  if (!missing && editor.value.config.enabled && row.entry && !editor.value.config.targets.some(t => t.id !== row.id && t.enabled && t.entry)) { editorError.value = '请先在入口编辑中设置其他默认世界，再移除此子服。'; return }
  const candidate = removalCandidate(editor.value.config, [row.id])
  if (!candidate) return
  confirmation.value = { type: 'remove', candidate, stopsProxy: editor.value.config.enabled && !candidate.enabled, title: `移除子服 · ${row.name}`, text: removalText(candidate, editor.value.config, '保存后将移除此路由并撤销子服配对；该游戏服务器仍独立运行。') }
}
function removalCandidate(source, ids) {
  const candidate = JSON.parse(JSON.stringify(source))
  const city = candidate.identity.mainCity
  if (ids.includes(city.targetId)) {
    if (city.enabled && !city.virtual) {
      const notice = '要移除的子服正在用作真实主城，请先在主城设置中改用其他子服或虚拟主城。'
      if (editor.value) editorError.value = notice
      else error.value = notice
      return null
    }
    city.targetId = ''
  }
  for (const channel of candidate.identity.channels) {
    channel.members = channel.members.filter(member => !ids.includes(member.targetId))
  }
  candidate.targets = candidate.targets.filter(row => !ids.includes(row.id))
  if (ids.includes(candidate.fallbackId)) candidate.fallbackId = ''
  if (!candidate.fallbackId || !candidate.targets.some(row => row.enabled && row.entry)) candidate.enabled = false
  return candidate
}
function removalText(candidate, source, text) {
  const removed = source.targets.filter(row => !candidate.targets.some(t => t.id === row.id))
  if (source.identity.channels.some(c => c.members.some(m => removed.some(row => row.id === m.targetId)))) {
    text += ' 同时移除这些子服在聊天频道中的成员设置，保留频道和其他成员。'
  }
  if (edition.standalone) {
    text += ' 请在相关子服无人并完成交档后操作。如原子服暂时不可达，将保留撤销任务。'
    return text + (source.enabled && !candidate.enabled ? ' 同时暂停游戏入口，请重新配置默认世界和备用大厅后恢复。' : ' 其他世界配置保留。')
  }
  return text + (source.enabled && !candidate.enabled ? ` 此操作会同时停用中转并断开当前 ${sessions.value.length} 个连接；请重新配置默认世界和备用大厅后手动启动。` : ' 其他世界配置保留。')
}
function cleanMissing() {
  if (saving.value || modalOpen.value || configConflict.value || !missingTargets.value.length) return
  const candidate = removalCandidate(config.value, missingTargets.value.map(row => row.id))
  if (!candidate) return
  confirmation.value = { type: 'cleanup', candidate, stopsProxy: config.value.enabled && !candidate.enabled, title: '清理失效子服', text: removalText(candidate, config.value, `将移除 ${missingTargets.value.length} 个已删除管理服务器的路由：${missingTargets.value.map(row => row.name).join('、')}。此操作不删除游戏文件或其他服务器。`) }
}
function processAction(action, fromEditor = false) {
  if (saving.value || wizard.value || (modalOpen.value && !fromEditor) || (dirty.value && !fromEditor) || configConflict.value) return
  if (action === 'start' && startBlocked.value) { error.value = startBlocked.value; return }
  if (action === 'start') return runControl(action)
  if (edition.standalone && action === 'stop') {
    confirmation.value = { type: 'process', action, fromEditor, title: '暂停游戏入口', text: '请等待玩家离开和交档完成。暂停后中心账号、桥接同步、子服及已配置的直连继续运行。' }
    return
  }
  confirmation.value = { type: 'process', action, fromEditor, title: action === 'restart' ? '重启维度进程' : '停止维度进程', text: `此操作会断开当前 ${sessions.value.length} 个中转连接。${action === 'restart' ? '入口将在重启后重新监听，玩家需要重新连接。' : '入口将关闭，直到再次启动进程。'}游戏子服继续运行。` }
}
async function runControl(action, fromEditor = false) {
  saving.value = true; error.value = ''; editorError.value = ''; message.value = ''
  try {
    const data = await request('process/' + action, { method: 'POST', json: { revision: config.value.revision, confirm: action !== 'start' } })
    if (!alive) return
    snapshot.value = data; config.value = data.config
    if (fromEditor && editor.value) {
      editor.value.config.revision = data.config.revision; editor.value.config.enabled = data.config.enabled
      editor.value.baseline = JSON.stringify(data.config)
    }
    message.value = action === 'stop' ? (edition.standalone ? '入口已暂停，账号与子服继续同步' : '维度进程已停止，游戏子服继续运行') : data.runtime.phase === 'running' ? (action === 'restart' ? '维度进程已重启' : '维度进程已启动') : '请求已保存，正在等待子服对接，请查看进程状态'
    await refreshLogs()
  } catch (err) { if (alive && err.name !== 'AbortError') { if (fromEditor) editorError.value = err.message; else error.value = err.message } }
  finally { if (alive) saving.value = false }
}
async function reconcile() {
  if (saving.value || modalOpen.value || configConflict.value) return
  saving.value = true; error.value = ''
  try { const data = await request('reconcile', { method: 'POST', json: {} }); if (alive) snapshot.value = data }
  catch (err) { if (alive && err.name !== 'AbortError') error.value = err.message }
  finally { if (alive) saving.value = false }
}
async function switchPlayer(session) {
  if (!selected[session.id] || busySessions[session.id]) return
  if (!switchTargets.value.some(row => row.id === selected[session.id])) { statusError.value = '目标子服已不可用，请重新选择'; return }
  busySessions[session.id] = true; statusError.value = ''; message.value = ''
  try {
    const result = await request('switch', { method: 'POST', json: { sessionId: session.id, targetId: selected[session.id] } })
    if (alive) message.value = result.rejected ? result.message : result.maintenance ? '已请求转入维护世界，请查看玩家连接状态' : result.result === 'completed' ? '玩家已到达目标子服，客户端出生已确认' : '目标子服已接入，客户端出生尚未确认，请核对玩家状态'
  } catch (err) { if (alive && err.name !== 'AbortError') statusError.value = err.message }
  finally { if (alive) { delete busySessions[session.id]; await refresh() } }
}
async function confirmAction() {
  const action = confirmation.value
  if (!action || saving.value) return
  confirmation.value = null
  if (action.type === 'discard') return cancelEditor()
  if (action.type === 'reload') { cancelEditor(); return load() }
  if (action.type === 'maintenance') return saveEditor(action.candidate, action.rows.map(({ targetId, destinationId }) => ({ targetId, destinationId })))
  if (action.type === 'process') return runControl(action.action, action.fromEditor)
  if (action.type === 'remove' || action.type === 'cleanup') return saveEditor(action.candidate)
  const id = action.id; busySessions[id] = true
  try { await request('kick', { method: 'POST', json: { sessionId: id } }); if (alive) message.value = '已结束玩家连接' }
  catch (err) { if (alive && err.name !== 'AbortError') statusError.value = err.message }
  finally { if (alive) { delete busySessions[id]; await refresh() } }
}
onMounted(() => { load(); timer = setInterval(refresh, 2000) })
onUnmounted(() => { alive = false; generation++; clearInterval(timer); for (const controller of controllers) controller.abort() })
</script>

<template>
  <main class="dimensions" data-layout="topology">
    <header class="heading">
      <div class="page-brand">
        <span class="brand-icon"><DimensionIcon name="layers" /></span>
        <h1>维度多服中转</h1>
      </div>
      <div class="heading-actions">
        <button type="button" :disabled="loading || saving || modalOpen || configConflict" @click="reconcile">
          <DimensionIcon name="sync" />
          重新对接
        </button>
        <button
          type="button"
          class="settings-button"
          :disabled="!config || saving || modalOpen || configConflict"
          data-action="identity-settings"
          @click="openEditor('identity')"
        >
          <DimensionIcon name="settings" />
          中心设置
        </button>
      </div>
    </header>
    <nav v-if="config" class="workspace-tabs" aria-label="维度工作区">
      <button
        v-for="item in workspaces"
        :key="item.id"
        type="button"
        :aria-current="tab === item.id ? 'page' : undefined"
        :data-workspace="item.id"
        @click="tab = item.id"
      >
        <DimensionIcon :name="item.icon" />
        {{ item.label }}
        <span v-if="item.id === 'sessions'">{{ sessions.length }}</span>
      </button>
      <span class="sync-state" :class="{ stale: statusError || !snapshot }">
        {{ statusError ? '同步异常' : snapshot ? '实时同步' : '正在同步' }}
      </span>
    </nav>
    <p v-if="error" role="alert" class="notice danger">
      {{ error }}
      <button v-if="!config" type="button" @click="load">重新读取</button>
    </p>
    <p v-if="message" role="status" class="notice success">{{ message }}</p>
    <div v-if="loading" class="empty">正在读取中转配置…</div>
    <template v-else-if="config">
      <AccountsPanel
        v-if="tab === 'accounts'"
        :request="request"
        :targets="targets"
        :disabled="saving || modalOpen || configConflict"
      />
      <section
        v-show="tab === 'players' || tab === 'logs'"
        class="operations-grid"
        :class="{ 'compact-runtime': tab === 'players' }"
        aria-label="运行总览"
      >
        <ProcessPanel
          :available="availableTargets.length"
          :compact="tab === 'players'"
          :runtime="snapshot?.runtime"
          :config="config"
          :standalone="edition.standalone"
          :connections="snapshot?.runtime?.connections ?? sessions.length"
          :busy="saving || modalOpen || configConflict"
          :start-blocked="startBlocked"
          :dirty="dirty"
          @control="processAction"
          @edit="openEditor('entry')"
        />
        <ConsolePanel
          v-show="tab === 'logs'"
          :key="logEpoch"
          :logs="logs"
          :loaded="logLoaded"
          :error="logError"
          :truncated="logTruncated"
        />
      </section>
      <p v-if="snapshot?.runtime?.error || statusError" role="alert" class="notice danger">
        {{ statusError || snapshot.runtime.error }}
      </p>
      <p v-if="edition.standalone && pendingRevocations" role="status" class="notice warning">
        仍有 {{ pendingRevocations }} 个旧绑定等待撤销。请确认原子服可以连接，再重试对接。
        <button type="button" data-action="retry-revocations" :disabled="saving || modalOpen || configConflict" @click="reconcile">重试对接</button>
      </p>
      <p v-if="configConflict" role="alert" class="notice warning">
        配置已被其他管理员更新，请重新读取后继续。
        <button type="button" :disabled="modalOpen || saving" @click="load">重新读取</button>
      </p>
      <section
        v-if="targetIssues.length && tab === 'players'"
        class="notice warning recovery-notice"
        aria-label="子服配置异常"
      >
        <div>
          <strong>有 {{ targetIssues.length }} 个子服需要处理</strong>
          <p>
            已删除的管理服务器不会自动恢复。可以逐个编辑、移除，也可以一次清理全部残留；暂时停用的服务器请先重新启用。
          </p>
          <ul>
            <li v-for="issue in targetIssues" :key="issue.id">{{ targetName(issue.id) }}：{{ issue.message }}</li>
          </ul>
        </div>
        <button
          v-if="missingTargets.length"
          type="button"
          data-action="cleanup-missing"
          :disabled="saving || modalOpen || configConflict"
          @click="cleanMissing"
        >
          清理失效子服（{{ missingTargets.length }}）
        </button>
      </section>
      <section
        v-if="tab === 'players'"
        class="world-overview"
        :class="{ 'show-services': showServices }"
        aria-label="世界路由"
      >
        <div class="overview-switch" role="group" aria-label="总览分类">
          <button type="button" :aria-pressed="!showServices" @click="showServices = false">世界与路由</button>
          <button type="button" :aria-pressed="showServices" @click="showServices = true">服务配置</button>
        </div>
        <section class="service-rail" aria-label="服务配置">
          <h2>入口与接待</h2>
          <EntryServices
            :config="config"
            :runtime="snapshot?.runtime"
            :phase="phase"
            :sessions="sessions"
            :disabled="saving || modalOpen || configConflict"
            @entry="openEditor('entry')"
            @captcha="openEditor('captcha')"
            @toggle-captcha="toggleCaptcha"
          />
          <MainCityCard
            :config="config"
            :sessions="sessions"
            :disabled="saving || modalOpen || configConflict"
            @settings="openCitySettings"
          />
          <h2>身份与互通</h2>
          <div class="policy-links">
            <button
              v-for="item in policySections"
              :key="item.id"
              :data-policy-link="item.id"
              type="button"
              :disabled="saving || modalOpen || configConflict"
              @click="openEditor('identity', item.id)"
            >
              <DimensionIcon :name="item.icon" />
              {{ item.title }}
              <small>{{ policyDetails[item.id] }}</small>
              <DimensionIcon name="next" />
            </button>
          </div>
        </section>
        <div class="world-directory">
          <header class="world-overview-heading">
            <h2>
              世界与路由
              <span class="world-count">{{ targets.length }}</span>
            </h2>
            <label class="world-search">
              <DimensionIcon name="search" />
              <input v-model="worldQuery" type="search" aria-label="搜索世界" placeholder="名称、指令或地址" />
            </label>
            <button
              type="button"
              data-action="add"
              :disabled="saving || modalOpen || configConflict || atCapacity"
              @click="addTarget"
            >
              <DimensionIcon name="plus" />
              添加世界
            </button>
          </header>
          <section v-if="maintenanceTargets.length" class="maintenance-banner" aria-label="维护提醒" role="status">
            <span class="maintenance-banner-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="m14 6 4 4m-9 4-5 5 1 1 5-5M14 3a6 6 0 0 0-7 8l6 6a6 6 0 0 0 8-7l-4 4-5-5 4-4Z" />
              </svg>
            </span>
            <div class="maintenance-banner-copy">
              <strong>{{ maintenanceTargets.length }} 个世界正在维护</strong>
              <span>
                {{ maintenanceTargets.map((row) => row.name).join('、') }} ·
                {{
                  maintenanceTargets.length === 1
                    ? maintenanceSummary(maintenanceTargets[0])
                    : '新进入请求按各服维护策略处理'
                }}
              </span>
            </div>
            <button
              type="button"
              data-action="filter-maintenance"
              @click="toggleMaintenanceFilter"
            >
              {{ worldFilter === 'maintenance' ? '查看全部世界' : '仅看维护世界' }}
              <span aria-hidden="true">→</span>
            </button>
          </section>
          <div class="world-list-toolbar">
            <nav class="world-filters" aria-label="按世界状态筛选">
              <button
                v-for="filter in worldFilters"
                :key="filter.id"
                type="button"
                :data-world-filter="filter.id"
                :aria-pressed="worldFilter === filter.id"
                :class="{
                  active: worldFilter === filter.id,
                  'filter-maintenance': filter.id === 'maintenance' && filter.count > 0,
                }"
                @click="worldFilter = filter.id"
              >
                {{ filter.label }}
                <span>{{ filter.count }}</span>
              </button>
            </nav>
            <span v-if="worldFilter !== 'all' || worldQuery.trim()" class="world-list-caption">
              {{ visibleWorldCards.length }} 个世界
            </span>
          </div>
          <TransitionGroup
            name="world-list"
            tag="div"
            type="transition"
            class="world-cards topology-branches"
            aria-live="polite"
          >
            <WorldCard
              v-for="card in visibleWorldCards"
              :key="card.row.id"
              :row="card.row"
              :health="card.health"
              :maintenance="card.maintenance"
              :population="snapshot?.population?.find((p) => p.id === card.row.id)?.online"
              :connections="sessions.filter((session) => session.targetId === card.row.id).length"
              :center-enabled="config.identity?.enabled === true"
              :archive="
                config.identity?.enabled && card.row.archiveGroupId
                  ? config.identity?.archiveGroups?.find((g) => g.id === card.row.archiveGroupId)?.name || '共享存档'
                  : ''
              "
              :channels="channelsFor(card.row.id)"
              :fallback="card.row.id === config.fallbackId"
              :disabled="saving || modalOpen"
              :issue="issueFor(card.row.id)"
              @edit="openEditor('target', card.row.id)"
            />
            <div v-if="!visibleWorldCards.length" key="empty" class="empty world-filter-empty">
              {{
                targets.length
                  ? worldQuery.trim()
                    ? '没有匹配的世界。'
                    : '当前没有符合该状态的世界。'
                  : '还没有世界，点击“添加世界”开始部署与连接验证。'
              }}
              <button v-if="targets.length" type="button" @click="clearFilters">查看全部世界</button>
            </div>
          </TransitionGroup>
        </div>
      </section>
      <section v-if="tab === 'players' || tab === 'sessions'" class="panel">
        <div class="panel-title">
          <div>
            <h2>
              玩家连接
              <span class="world-count">{{ sessions.length }}</span>
            </h2>
            <p>这里只显示通过中转入口进入的玩家。</p>
          </div>
          <button type="button" @click="refresh">
            <DimensionIcon name="sync" />
            刷新
          </button>
        </div>
        <div v-if="!sessions.length" class="empty">当前没有玩家连接。</div>
        <div v-else class="sessions">
          <article v-for="session in sessions" :key="session.id" class="session">
            <div>
              <strong>{{ session.name || '正在握手' }}</strong>
              <span>{{ session.ip }}</span>
            </div>
            <div>
              <strong>
                {{
                  session.maintenanceTargetId
                    ? targetName(session.maintenanceTargetId) + ' · 维护世界'
                    : session.mainCity
                      ? '主城世界'
                      : session.verifying
                        ? '隔离验证世界'
                        : targetName(session.targetId)
                }}
              </strong>
              <span>{{ transferText(session) }}</span>
            </div>
            <div class="session-actions">
              <DimensionSelect v-model="selected[session.id]" :disabled="busySessions[session.id] || session.verifying">
                <option :value="undefined">选择目标子服</option>
                <option v-for="row in switchTargets" :key="row.id" :value="row.id">{{ row.name }}</option>
              </DimensionSelect>
              <button
                type="button"
                :disabled="!selected[session.id] || busySessions[session.id] || !session.connected"
                @click="switchPlayer(session)"
              >
                {{ busySessions[session.id] ? '处理中…' : '切服' }}
              </button>
              <button
                type="button"
                class="text-danger"
                :disabled="busySessions[session.id]"
                @click="
                  confirmation = {
                    type: 'kick',
                    id: session.id,
                    title: '结束连接',
                    text: `确认断开 ${session.name || '此玩家'} 的连接？`,
                  }
                "
              >
                断开
              </button>
            </div>
          </article>
        </div>
      </section>
      <section v-if="tab === 'events'" class="panel">
        <h2>最近操作</h2>
        <div v-if="!snapshot?.events?.length" class="empty">暂无操作记录。</div>
        <ol v-else class="events">
          <li v-for="(event, index) in snapshot.events" :key="index">
            <time>{{ new Date(event.at).toLocaleString() }}</time>
            <span>{{ Object.hasOwn(eventNames, event.type) ? eventNames[event.type] : event.type || '状态变化' }}</span>
            <span>{{ event.targetId ? targetName(event.targetId) : event.actor || '' }}</span>
          </li>
        </ol>
      </section>
    </template>
    <ConfigEditor
      v-if="editor"
      :editor="editor"
      :servers="servers"
      :issues="targetIssues"
      :runtime="snapshot?.runtime"
      :snapshot="snapshot"
      :busy="saving || confirmation?.type === 'maintenance'"
      :dirty="dirty"
      :error="editorError"
      :request="request"
      @main-city="openCitySettings"
      @identity="editor.kind = 'identity'"
      @admission-dirty="admissionDirty = $event"
      @refresh="refresh"
      @save="saveEditor()"
      @cancel="cancelEditor"
      @close="closeEditor"
      @stop="processAction('stop', true)"
      @remove="removeTarget"
      @reload="reloadEditor"
    />
    <WorldWizard
      v-if="wizard"
      :standalone="edition.standalone"
      :servers="wizardServers"
      :empty-registry="!targets.length"
      :identity-enabled="config.identity?.enabled !== false"
      :archive-groups="config.identity?.archiveGroups || []"
      :targets="edition.standalone ? targets.filter(t=>t.enabled) : targets"
      :revision="config.revision"
      :request="request"
      @close="wizard = false"
      @complete="worldAdded"
    />
    <ConfirmationDialog
      v-if="confirmation"
      :confirmation="confirmation"
      @cancel="confirmation = null"
      @confirm="confirmAction"
    />
  </main>
</template>

<style scoped src="./workspace.css"></style>
<style scoped src="./world-overview.css"></style>
