<script setup>
import { h, nextTick, onMounted, provide, ref } from 'vue'
import Dimensions from '../Dimensions.vue'
import { maintenanceDefaults } from '../../maintenance.js'
const mode = ref('ready'), light = ref(false), epoch = ref(0), notice = ref(''), calls = []
const modes = [{ id: 'ready', label: '正常接入' }, { id: 'degraded', label: '管理异常' }, { id: 'stopped', label: '入口停止' }, { id: 'maintenance', label: '维护中' }, { id: 'disabled', label: '路由停用' }, { id: 'missing', label: '绑定失效' }]
function fresh() {
  const config = structuredClone(__TARGET_DEMO_CONFIG__); config.enabled = true; config.listenPort = 17777; config.fallbackId = 'hall'; config.identity.enabled = true
  config.identity.archiveGroups = [{ id: 'season', name: '赛季共享存档' }, { id: 'build', name: '建筑共享存档' }]
  config.identity.channels = [{ id: 'public', name: '公共频道', members: [{ targetId: 'kh', prefix: '[开荒] ', suffix: '' }, { targetId: 'hall', prefix: '[主城] ', suffix: '' }] }, { id: 'season-chat', name: '赛季聊天', members: [{ targetId: 'kh', prefix: '', suffix: '' }] }]
  config.targets = [{ id: 'hall', name: '主城', command: 'lobby', serverId: 'hall-server', host: '127.0.0.1', port: 7777, enabled: true, entry: true, hidden: false, archiveGroupId: '', allowDirect: false, backupUsers: false, maintenance: maintenanceDefaults() }, { id: 'kh', name: '开荒服', command: 'survival', serverId: 'kh-server', host: '127.0.0.1', port: 7778, enabled: true, entry: false, hidden: false, archiveGroupId: 'season', allowDirect: false, backupUsers: false, maintenance: maintenanceDefaults() }, { id: 'build-world', name: '建筑服', command: 'build', serverId: 'build-server', host: '127.0.0.1', port: 7779, enabled: true, entry: false, hidden: false, archiveGroupId: 'build', allowDirect: true, backupUsers: true, maintenance: maintenanceDefaults() }]
  config.targets[2].maintenance = { ...maintenanceDefaults(), enabled: true, mode: 'world', message: '正在升级建筑模组与同步世界存档，请在维护世界稍候。' }
  config.targets.push(...[{ id: 'adventure', name: '冒险世界', command: 'adventure', port: 7780, archiveGroupId: 'season' }, { id: 'event', name: '活动服', command: 'event', port: 7781, archiveGroupId: '' }, { id: 'classic', name: '经典服', command: 'classic', port: 7782, archiveGroupId: '', enabled: false }].map(item => ({ host: '127.0.0.1', serverId: item.id + '-server', enabled: true, entry: false, hidden: false, allowDirect: false, backupUsers: false, maintenance: maintenanceDefaults(), ...item })))
  return config
}
let saved
try { saved = JSON.parse(localStorage.getItem('dimensions-target-demo-config')) || fresh() } catch { saved = fresh() }
let limits = { revision: 'demo-revision-1', maxSlots: 40, reservedSlots: 5, serverFullReason: '服务器已满，请稍后再来。' }
function servers() { return saved.targets.filter(row => mode.value !== 'missing' || row.id !== 'kh').map(row => ({ id: row.serverId, name: row.name + '管理服务器' })) }
function snapshot() {
  const bridges = Object.fromEntries(saved.targets.map(t => [t.id, { ready: true, version: '1.2.10', checkedAt: Date.now() }]))
  if (mode.value === 'degraded') bridges.kh = { ...bridges.kh, degraded: true, error: '管理接口请求超时，保留既有可信对接。' }
  if (mode.value === 'missing') bridges.kh = { ready: false, error: '原管理服务器已删除。' }
  return { revision: saved.revision, runtime: { phase: mode.value === 'stopped' ? 'stopped' : 'running', pid: mode.value === 'stopped' ? null : 20336, appliedRevision: saved.revision }, bridges, population: mode.value === 'degraded' || mode.value === 'missing' ? [] : [{ id: 'hall', online: 3, checkedAt: Date.now() }, { id: 'kh', online: 24, checkedAt: Date.now() }, { id: 'build-world', online: 7, checkedAt: Date.now() }, { id: 'adventure', online: 12, checkedAt: Date.now() }, { id: 'event', online: 0, checkedAt: Date.now() }], sessions: Array.from({ length: 8 }, (_, i) => ({ id: 'demo-' + i, name: '演示玩家' + (i + 1), targetId: 'kh', connected: true, transfer: { result: 'completed' } })), events: [], targetIssues: mode.value === 'missing' ? [{ id: 'kh', reason: 'missing', message: '管理服务器已删除，可移除此残留配置' }] : [] }
}
const host = { state: { disposing: [] }, leaveGuards: new Set(), api: async (url, options = {}) => {
  calls.push({ url, method: options.method || 'GET' })
  if (url.endsWith('/config') && options.method === 'PUT') { saved = structuredClone(options.json); saved.revision++; localStorage.setItem('dimensions-target-demo-config', JSON.stringify(saved)); notice.value = '演示配置已保存在此浏览器'; return { config: structuredClone(saved), runtime: snapshot().runtime } }
  if (url.endsWith('/config')) return { config: structuredClone(saved), targetIssues: snapshot().targetIssues }
  if (url.endsWith('/servers')) return { servers: servers() }
  if (url.endsWith('/status') || url.endsWith('/reconcile')) return snapshot()
  if (url.includes('/logs?')) return { logs: [], cursor: 0 }
  if (url.includes('/admission')) { if (options.method === 'POST') { limits = { ...options.json, revision: 'demo-revision-' + Date.now() }; notice.value = '演示人数策略已保存'; return { ...limits, effective: limits } } return structuredClone(limits) }
  if (url.endsWith('/qq-groups')) return { groups: [] }
  if (url.endsWith('/maintenance-worlds') || url.endsWith('/main-city-worlds') || url.endsWith('/captcha-worlds')) return { assets: [] }
  if (url.endsWith('/accounts')) return { accounts: [], mappings: [] }
  throw new Error('此本地演示不执行该操作。')
} }
provide(Symbol.for('tsweb.vue.host'), host)
async function openTarget() { await nextTick(); await new Promise(r => setTimeout(r, 80)); document.querySelector('[data-target="kh"]')?.click() }
async function scenario(value) {
  const editing = !!document.querySelector('.target-workspace')
  mode.value = value; notice.value = ''; saved = fresh()
  if (value === 'disabled') saved.targets[1].enabled = false
  if (value === 'maintenance') { saved.targets[1].maintenance.enabled = true; saved.targets[1].maintenance.mode = 'world'; saved.targets[1].maintenance.message = '赛季更新维护中，请在维护世界稍作等候。' }
  epoch.value++; if (editing) await openTarget()
}
function theme() { light.value = !light.value; document.documentElement.dataset.theme = light.value ? 'light' : 'dark' }
async function reset() { localStorage.removeItem('dimensions-target-demo-config'); await scenario('ready') }
function homepage() { epoch.value++ }
onMounted(() => { if (location.hash === '#editor') openTarget() })
</script>
<template>
  <div class="target-demo">
    <header class="demo-toolbar"><div class="demo-brand"><span class="demo-dot" /><strong>维度 · 主页与子服</strong><span class="demo-label">本地审核</span></div><div class="demo-scenarios" aria-label="演示场景"><button v-for="item in modes" :key="item.id" :data-scenario="item.id" :class="{ active: mode === item.id }" @click="scenario(item.id)">{{ item.label }}</button></div><div class="demo-tools"><button @click="theme">{{ light ? '深色' : '浅色' }}</button><button data-demo-action="home" @click="homepage">主页总览</button><button data-demo-action="reopen" @click="openTarget">打开子服</button><button data-demo-action="reset" @click="reset">重置</button></div></header>
    <div class="demo-context"><span>TSWEB / 服务器设置 / 维度</span><p>交互演示 · 所有数据均为本地模拟，修改只保存在当前浏览器</p><span v-if="notice" class="demo-notice">{{ notice }}</span></div>
    <Dimensions :key="epoch" />
  </div>
</template>
<style>
html{color-scheme:dark}html[data-theme=light]{color-scheme:light}body{margin:0;background:light-dark(#edf2f6,#070f18);font-family:Inter,'Microsoft YaHei UI','Microsoft YaHei',system-ui,sans-serif}.target-demo{padding:105px 28px 35px}.demo-toolbar{box-sizing:border-box;position:fixed;top:0;left:0;right:0;z-index:20000;height:66px;padding:0 25px;display:flex;align-items:center;gap:25px;border-bottom:1px solid light-dark(#d4dfe7,#263847);background:light-dark(#f8fafc,#0b1723);color:light-dark(#223548,#e6edf3)}.demo-brand{display:flex;align-items:center;gap:9px;white-space:nowrap}.demo-brand strong{font-size:12px;font-weight:500}.demo-dot{width:6px;height:6px;border-radius:50%;background:#56d6c5}.demo-label{font-size:9px;color:light-dark(#18776e,#56d6c5);border:1px solid light-dark(#bcd7d4,#284f50);border-radius:5px;padding:4px 6px}.demo-scenarios{display:flex;gap:4px;align-items:center;margin:auto}.demo-toolbar button{font:inherit;font-size:10px;background:transparent;color:light-dark(#53697b,#92a8b9);padding:8px 10px;border:1px solid transparent;border-radius:6px;cursor:pointer;white-space:nowrap}.demo-toolbar button.active{color:light-dark(#16756e,#56d6c5);background:light-dark(#e5f1ee,#13302f);border-color:light-dark(#b6d6cf,#285253)}.demo-toolbar button:hover{background:light-dark(#e7edf2,#172b3a)}.demo-tools{display:flex;gap:4px;white-space:nowrap}.demo-tools button{border-color:light-dark(#d4dfe7,#293c4c);font-size:9px}.demo-context{max-width:1480px;margin:0 auto 22px;color:light-dark(#567084,#92a8b9);font-size:10px}.demo-context>span:first-child{letter-spacing:.6px}.demo-context p{font-size:11px;margin-top:9px}.demo-notice{color:#56d6c5}.tsweb-ui .ui-backdrop:has(.target-shell){padding-top:80px;padding-bottom:16px}.tsweb-ui .ui-modal:has(>.target-shell){height:min(860px,calc(100dvh - 110px));max-height:calc(100dvh - 110px)}@media(max-width:1100px){.demo-toolbar{gap:10px;padding:0 14px}.demo-brand strong{font-size:11px}.demo-toolbar button{padding:8px 6px;font-size:9px}.demo-label{display:none}}@media(max-width:720px){.target-demo{padding:116px 10px 20px}.demo-toolbar{height:93px;flex-wrap:wrap;gap:0;align-content:center;justify-content:space-between;padding:9px 12px}.demo-brand{height:30px}.demo-tools button{padding:5px 6px}.demo-scenarios{order:3;flex-basis:100%;margin:7px 0 0;overflow:auto;justify-content:space-between}.demo-scenarios button{flex-shrink:0;padding:7px 6px}.tsweb-ui .ui-backdrop:has(.target-shell){padding:103px 6px 6px}.tsweb-ui .ui-modal:has(>.target-shell){height:calc(100dvh - 116px);max-height:calc(100dvh - 116px)}}
</style>
