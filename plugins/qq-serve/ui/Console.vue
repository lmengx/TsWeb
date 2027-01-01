<script setup>
/** QQ 分栏工作台：绑定列表 / 渠道配置 / 身份协同 / 消息渲染 / 运行日志。 */
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { useHost, useResource, useDirtyGuard } from '@tsweb/client'
import Bindings from '../bind/ui/Bindings.vue'
import Rendering from './Rendering.vue'
import Groups from './Groups.vue'
import OnebotBehavior from './OnebotBehavior.vue'
import { behaviorDefaults, normalizeBehavior } from '../onebot/behavior-config.js'
import OfficialBot from '../official/ui/OfficialBot.vue'
import './service.css'
import './console.css'

const host = useHost()
/**
 * 页签权限门（合并后必须按模块判断）。
 *
 * 合并前官方机器人、OneBot 是独立插件、独立页面：没有权限 = 页面不存在。
 * 合并后它们成了本控制台的页签，若不 gate，只有 qq-serve:settings 的管理员会看到
 * 页签、点进去全是 403。另外这些页签的接口属于各自的模块，所以数据请求也一并 gate，
 * 避免打开页面就打出无谓的 403。
 */
const canConnect = computed(() => host.canFeature?.('qq-serve:settings') ?? true)
const canBindings = computed(() => host.canFeature?.('qq-bind:qq-bind') ?? true)
const canOfficial = computed(() => host.canFeature?.('qq-official:manage') ?? true)
const canOnebot = computed(() => host.canFeature?.('onebot-bridge:settings') ?? true)
const canRendering = computed(() => host.canFeature?.('qq-serve:rendering') ?? true)
const canGroups = computed(() => host.canFeature?.('qq-serve:groups') ?? true)

const tab = ref(canBindings.value ? 'bindings' : 'channels')
const notice = ref(''), error = ref(''), busy = ref(false)
const summary = ref(null)
/** 官方机器人页签首次打开才挂载（OfficialBot 自带 3 秒轮询与日志），之后保持挂载，切页签不丢草稿。 */
const officialVisited = ref(false)
const channel = ref(canOfficial.value ? 'official' : 'onebot')
const testResult = ref(null), testing = ref(false)
let testController, mutationController, testEpoch = 0, alive = true

let noticeTimer
onUnmounted(() => { alive = false; clearTimeout(noticeTimer); testController?.abort(); mutationController?.abort(); onebot.value.accessToken = ''; onebot.value.webhookToken = '' })

const { data: status, loading, error: statusError, refresh: refreshStatus } =
  useResource(signal => host.api('/api/qq-serve/status', { signal }))
const { data: serveConfig, error: configError, refresh: refreshServe } = useResource(signal =>
  canConnect.value ? host.api('/api/qq-serve/config', { signal }) : Promise.resolve(null))
const { data: identity, refresh: refreshIdentity } = useResource(signal =>
  canOfficial.value ? host.api('/api/qq-official/identity', { signal }) : Promise.resolve(null))

watch(statusError, value => { if (value) error.value = '接入状态读取失败，请重试。' })
watch(configError, value => { if (value) error.value = 'QQ 服务配置读取失败，请重试。' })

const modeNames = { official: '官方机器人', onebot: 'OneBot 机器人', hybrid: '混合（官方 + OneBot）' }
const modes = [
  ['official', '官方机器人', '只用官方 bot：身份是 OpenID，拿不到 QQ 号'],
  ['onebot', 'OneBot 机器人', '只用框架机器人：身份是真实 QQ 号'],
  ['hybrid', '混合（官方 + OneBot）', '官方为主、OneBot 辅助获取 QQ 号'],
]
const mode = computed(() => serveConfig.value?.mode || status.value?.mode || '')
const isHybrid = computed(() => mode.value === 'hybrid')

const failures = computed(() => Object.entries(status.value?.failures || {})
  .map(([name, message]) => ({ name: name === 'official' ? '官方机器人' : name === 'onebot' ? 'OneBot' : name, message })))

const adapters = computed(() => {
  const of = status.value?.adapters?.official
  const ob = status.value?.adapters?.onebot
  // "未配置"（没填凭据）要和"未连接"（填了但连不上）分开说，否则新装部署永远显示"未连接"，看着像坏了
  const official = !of ? '未加载' : of.connected ? '已连接' : of.configured === false ? '未配置' : '未连接'
  const onebot = !ob ? '未加载'
    : ob.connected ? `已连接 · ${ob.qq || ''}`
      : ob.connecting ? '正在连接'
        : ob.configured === false ? '未配置' : '未连接'
  return {
    official: { label: official, tone: of?.connected ? 'ok' : (of ? 'warn' : 'muted'), detail: of?.appId || '' },
    onebot: { label: onebot, tone: ob?.connected ? 'ok' : (ob ? 'warn' : 'muted'), detail: ob?.error || '' },
  }
})

const collab = computed(() => identity.value?.collab || {})
const commands = computed(() => identity.value?.catalog || [])
const commandConf = computed(() => identity.value?.commands || {})
const discovered = computed(() => identity.value?.groups || [])
const groupsByDomain = computed(() => {
  const map = new Map()
  for (const item of commands.value) {
    if (!map.has(item.group)) map.set(item.group, [])
    map.get(item.group).push(item)
  }
  return [...map.entries()].map(([group, list]) => ({ group, list }))
})
const coverage = computed(() => summary.value?.total ? Math.round(summary.value.complete / summary.value.total * 100) : 0)

/* ── OneBot 连接与身份补全（唯一编辑点在本页签） ── */
const onebot = ref({ endpoint: '', botQq: '', accessToken: '', webhookToken: '', allowTransfer: true, behavior: behaviorDefaults() })
watch(() => [onebot.value.endpoint, onebot.value.botQq, onebot.value.accessToken], () => { testEpoch++; testController?.abort(); testing.value = false; testResult.value = null })
let onebotLoaded = false
const onebotBaseline = ref('')
const onebotSnapshot = () => JSON.stringify(onebot.value)
useDirtyGuard(() => onebotLoaded && onebotSnapshot() !== onebotBaseline.value)
watch(serveConfig, config => {
  if (!config || onebotLoaded) return
  onebot.value = {
    endpoint: config.onebot?.endpoint || '',
    botQq: config.onebot?.botQq || '',
    accessToken: '',
    webhookToken: '',
    allowTransfer: config.onebot?.allowTransfer !== false,
    behavior: normalizeBehavior(config.onebot?.behavior),
  }
  onebotLoaded = true
  onebotBaseline.value = onebotSnapshot()
}, { immediate: true })

const TRIGGER_OPTIONS = [['menu', '用户发「菜单」时'], ['any', '任意指令时'], ['private', '仅私聊时']]
const triggerList = () => {
  const list = collab.value.autoTransferTrigger
  return Array.isArray(list) && list.length > 0 ? list : ['menu']
}

function openTab(next) {
  if (next === 'channels' && channel.value === 'official') officialVisited.value = true
  tab.value = next
}

async function jumpToOfficialSection(id) {
  channel.value = 'official'; officialVisited.value = true
  await nextTick()
  document.getElementById(id)?.scrollIntoView({ block: 'start' })
}

/** 模式切换前的缺项检查：与后端 validateMode 同一套要求，避免"点了才报 400" */
function missingFor(target) {
  const config = serveConfig.value
  if (!config) return 'QQ 服务配置'
  const needOfficial = target !== 'onebot', needOnebot = target !== 'official'
  if (needOfficial) {
    if (!/^\d{1,32}$/.test(String(config.official?.appId || '').trim())) return '官方机器人 AppID'
    if (!config.official?.hasSecret) return '官方机器人 AppSecret'
  }
  if (needOnebot) {
    let endpoint
    try { endpoint = new URL(String(config.onebot?.endpoint || '').trim()) } catch {}
    if (!endpoint || !['http:', 'https:', 'ws:', 'wss:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) return '有效的 OneBot Endpoint'
    const botQq = String(config.onebot?.botQq || '').trim()
    if (botQq && !/^\d{5,15}$/.test(botQq)) return '有效的 OneBot QQ 号'
  }
  return ''
}

function flash(text) {
  notice.value = text
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { notice.value = '' }, 2500)
}

/**
 * 所有写操作统一走这里。必须用 json 而不是 body：
 * host.api 只在 json 分支设置 Content-Type，用 body 传对象时后端 express.json() 读成空对象，
 * 表现成"点了保存、提示成功、实际没改"。
 */
async function post(path, body) {
  if (busy.value) return null
  error.value = ''; notice.value = ''; busy.value = true
  const token = host.state.token, pending = new AbortController()
  mutationController = pending
  try {
    const result = await host.api(path, { method: 'POST', json: body, signal: pending.signal })
    return alive && !pending.signal.aborted && token === host.state.token ? result : null
  } catch (cause) {
    if (alive && !pending.signal.aborted && token === host.state.token) error.value = cause?.message || '保存失败'
    return null
  } finally { if (mutationController === pending) { mutationController = null; busy.value = false } }
}

async function chooseMode(next) {
  if (!next || next === mode.value || busy.value) return
  const missing = missingFor(next)
  if (missing) { error.value = `无法切换到${modeNames[next]}：请先配置${missing}（请在「渠道配置」选择对应渠道）。`; return }
  const saved = await post('/api/qq-serve/config', { mode: next })
  if (!saved) return
  await Promise.all([refreshServe(), refreshStatus()])
  flash(`已切换到${modeNames[next]}`)
}

async function saveOnebot() {
  if (busy.value || !onebotLoaded) return
  let behavior
  try { behavior = normalizeBehavior(onebot.value.behavior) } catch (cause) { error.value = cause.message; return }
  const patch = {
    behavior,
    endpoint: onebot.value.endpoint.trim(),
    botQq: onebot.value.botQq.trim(),
    allowTransfer: onebot.value.allowTransfer,
    ...(onebot.value.accessToken.trim() ? { accessToken: onebot.value.accessToken.trim() } : {}),
    ...(onebot.value.webhookToken.trim() ? { webhookToken: onebot.value.webhookToken.trim() } : {}),
  }
  const saved = await post('/api/qq-serve/config', { onebot: patch })
  if (!saved) return
  onebot.value.accessToken = ''; onebot.value.webhookToken = ''
  onebotLoaded = false
  await Promise.all([refreshServe(), refreshStatus()])
  flash('OneBot 设置已保存')
}


async function testOnebot() {
  if (testing.value || busy.value) return
  const current = ++testEpoch, token = host.state.token
  testController?.abort()
  const pending = new AbortController(); testController = pending
  testing.value = true; testResult.value = null
  try {
    const result = await host.api('/api/qq-serve/test', { method: 'POST', signal: pending.signal,
      json: { provider: 'onebot', onebot: { endpoint: onebot.value.endpoint.trim(), botQq: onebot.value.botQq.trim(),
        ...(onebot.value.accessToken.trim() ? { accessToken: onebot.value.accessToken.trim() } : {}) } } })
    if (alive && current === testEpoch && token === host.state.token && !pending.signal.aborted) testResult.value = result
  } catch (cause) {
    if (alive && current === testEpoch && token === host.state.token && !pending.signal.aborted) testResult.value = { ok: false, message: cause.message || '测试失败，请重试。' }
  } finally { if (current === testEpoch) testing.value = false }
}
watch(() => host.state.token, () => {
  testEpoch++; testController?.abort(); testing.value = false; testResult.value = null
  mutationController?.abort(); mutationController = null; busy.value = false
  onebot.value = { endpoint: '', botQq: '', accessToken: '', webhookToken: '', allowTransfer: true, behavior: behaviorDefaults() }; onebotLoaded = false; onebotBaseline.value = ''; summary.value = null
  serveConfig.value = null; identity.value = null; status.value = null
  void refreshServe(); void refreshIdentity(); void refreshStatus()
})
watch(channel, value => { if (value === 'official') officialVisited.value = true })

async function saveCollab(patch) {
  const saved = await post('/api/qq-official/identity', { collab: { ...collab.value, ...patch } })
  if (saved) { await refreshIdentity(); flash('已保存') }
}

function toggleTrigger(value, checked) {
  const set = new Set(triggerList())
  if (checked) set.add(value); else set.delete(value)
  const next = [...set]
  void saveCollab({ autoTransferTrigger: next.length > 0 ? next : ['menu'] })
}

async function saveCommand(id, patch) {
  const next = { ...commandConf.value, [id]: { ...commandConf.value[id], ...patch } }
  const saved = await post('/api/qq-official/identity', { commands: next })
  if (saved) { await refreshIdentity(); flash('已保存') }
}

async function refreshAll() {
  error.value = ''
  try {
    await Promise.all([
      refreshStatus(),
      canConnect.value ? refreshServe() : null,
      canOfficial.value ? refreshIdentity() : null,
    ])
  } catch { error.value = '读取失败，请重试' }
}
</script>

<template>
  <main class="qq-service">
    <header class="qs-heading">
      <div>
        <span class="qs-eyebrow">玩家身份与机器人接入</span>
        <h1>QQ 控制台 <span class="qs-tag">qq_serve</span></h1>
        <p>管理绑定台账，在统一工作台配置机器人、身份协同与消息渲染。</p>
      </div>
      <div class="qs-current">
        <span class="qs-dot accent"></span>
        <div>{{ modeNames[mode] || '正在读取模式…' }}<small>三种模式共用同一份台账</small></div>
      </div>
    </header>

    <nav class="qs-tabs" role="tablist" aria-label="QQ 控制台">
      <button v-if="canBindings" id="qs-bindings-tab" role="tab" :aria-selected="tab === 'bindings'" @click="openTab('bindings')">绑定列表</button>
      <button v-if="canConnect || canOfficial || canOnebot" id="qs-channels-tab" role="tab" :aria-selected="tab === 'channels'" @click="openTab('channels')">渠道配置</button>
      <button v-if="canGroups" id="qs-groups-tab" role="tab" :aria-selected="tab === 'groups'" @click="openTab('groups')">群管理</button>
      <button v-if="canOfficial" id="qs-identity-tab" role="tab" :aria-selected="tab === 'identity'" @click="openTab('identity')">身份协同</button>
      <button v-if="canRendering" id="qs-rendering-tab" role="tab" :aria-selected="tab === 'rendering'" @click="openTab('rendering')">消息渲染</button>
      <button v-if="canOfficial || canConnect" id="qs-logs-tab" role="tab" :aria-selected="tab === 'logs'" @click="openTab('logs')">运行日志</button>
      <!-- 错误优先于成功提示：曾经 notice 显示 2.5 秒期间会把 error 挡掉，报错像没发生一样 -->
      <small v-if="error" class="qs-warn" role="alert">{{ error }}</small>
      <small v-else-if="notice" class="qs-flash">{{ notice }}</small>
    </nav>

    <!-- 2 绑定列表 -->
    <section v-show="canBindings && tab === 'bindings'" id="qs-bindings" class="qs-pane" role="tabpanel" aria-labelledby="qs-bindings-tab">
      <Bindings v-if="canBindings" embedded @summary="summary = $event" />
    </section>

    <!-- 渠道配置：唯一的模式切换入口与两种接入配置 -->
    <section v-if="canGroups && tab === 'groups'" id="qs-groups" class="qs-pane" role="tabpanel" aria-labelledby="qs-groups-tab"><Groups /></section>
    <section v-show="tab === 'channels'" id="qs-channels" class="qs-pane" role="tabpanel" aria-labelledby="qs-channels-tab">
      <h2>运行模式 <button class="qs-text-button" :disabled="loading || busy" @click="refreshAll">刷新</button></h2>
      <p class="qs-hint">三种模式共用同一份绑定台账，切换不会清空或重建记录。缺少所需配置时不允许切换。</p>
      <div class="qs-modes">
        <label v-for="item in modes" :key="item[0]" :class="['qs-mode-card', { selected: mode === item[0] }]">
          <input type="radio" name="qq-mode" :value="item[0]" :checked="mode === item[0]" :disabled="busy || !canConnect"
            @change="chooseMode(item[0])" />
          <span>
            <strong>{{ item[1] }}<em v-if="mode === item[0]">当前</em></strong>
            <small>{{ item[2] }}</small>
          </span>
        </label>
      </div>

      <div class="qs-workspace">
        <nav class="qs-channel-nav" aria-label="渠道选择">
          <button v-if="canOfficial" id="qs-official-tab" :aria-pressed="channel === 'official'" @click="channel = 'official'; officialVisited = true"><strong>官方机器人</strong><small>{{ adapters.official.label }}</small></button>
          <button v-if="canOnebot" id="qs-onebot-tab" :aria-pressed="channel === 'onebot'" @click="channel = 'onebot'"><strong>OneBot</strong><small>{{ adapters.onebot.label }}</small></button>
          <div v-if="canOfficial && officialVisited && channel === 'official'" class="qs-channel-shortcuts" aria-label="官方机器人配置快捷入口">
            <button type="button" data-testid="menu-settings-shortcut" @click="jumpToOfficialSection('official-menu-settings')">菜单与按钮</button>
            <button type="button" @click="jumpToOfficialSection('official-command-settings')">菜单与指令开关</button>
          </div>
          <p>凭据 → 测试 → 行为 → 高级设置</p>
        </nav>
        <div class="qs-channel-content">
    <!-- 3 官方机器人：凭据与富文本设置交给 OfficialBot，本页只补指令开关 -->
    <section v-if="canOfficial && officialVisited" v-show="channel === 'official'" id="qs-official" class="qs-pane" role="tabpanel" aria-labelledby="qs-official-tab">
      <OfficialBot embedded view="config" @saved="refreshServe(); refreshStatus()" />

      <h2 id="official-command-settings">菜单与业务指令开关</h2>
      <p class="qs-hint">关闭后用户发该指令会收到「已被管理员关闭」；场景可选群 / 私聊 / 都允许，敏感指令场景锁定。</p>
      <div v-for="group in groupsByDomain" :key="group.group" class="qs-group">
        <h3>{{ group.group }}</h3>
        <div class="table-scroll">
          <table class="qs-table">
            <thead><tr><th>指令</th><th class="qs-col-flag">启用</th><th class="qs-col-wide">场景</th></tr></thead>
            <tbody>
              <tr v-for="item in group.list" :key="item.id">
                <td>{{ item.name }} <code>{{ item.id }}</code></td>
                <td class="qs-col-flag">
                  <input type="checkbox" :checked="commandConf[item.id]?.enabled === true" :disabled="busy"
                    :aria-label="'启用 ' + item.name" @change="saveCommand(item.id, { enabled: $event.target.checked })" />
                </td>
                <td class="qs-col-wide">
                  <select v-if="!item.locked" :value="commandConf[item.id]?.scene || item.scene" :disabled="busy"
                    :aria-label="item.name + ' 场景'" @change="saveCommand(item.id, { scene: $event.target.value })">
                    <option value="both">群 + 私聊</option>
                    <option value="group">仅群</option>
                    <option value="private">仅私聊</option>
                  </select>
                  <span v-else class="qs-muted">{{ (commandConf[item.id]?.scene || item.scene) === 'private' ? '仅私聊（锁定）' : '仅群（锁定）' }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <p v-if="!groupsByDomain.length" class="qs-hint">暂无指令目录。请刷新状态，检查是否具有官方机器人管理权限。</p>
    </section>

    <!-- OneBot：连接认证、草稿测试、迁移行为与群映射 -->
    <section v-show="canOnebot && channel === 'onebot'" id="qs-onebot" class="qs-pane" role="tabpanel" aria-labelledby="qs-onebot-tab">
      <h2>连接与认证</h2>
      <p class="qs-hint">OneBot 11 的 HTTP/WS 端点与鉴权。密钥留空表示保持原值，只在服务端保存。</p>
      <div class="qs-field-grid">
        <label>Endpoint<input v-model="onebot.endpoint" data-testid="onebot-endpoint" placeholder="http://127.0.0.1:5700 或 ws://…" :disabled="busy" /></label>
        <label>机器人 QQ<input v-model="onebot.botQq" data-testid="onebot-qq" inputmode="numeric" placeholder="用于校验连接身份" :disabled="busy" /></label>
        <label>Access Token<input v-model="onebot.accessToken" data-testid="onebot-token" type="password" autocomplete="new-password"
          :placeholder="serveConfig?.onebot?.hasAccessToken ? '已设置，留空保持' : '未设置'" :disabled="busy" /></label>
        <label>Webhook Token<input v-model="onebot.webhookToken" data-testid="onebot-webhook" type="password" autocomplete="new-password"
          :placeholder="serveConfig?.onebot?.hasWebhookToken ? '已设置，留空保持' : '可选'" :disabled="busy" /></label>
      </div>

      <section class="qs-connection-check">
        <div><h3>连接测试</h3><p class="qs-hint">使用当前草稿验证 API 与在线状态，不保存配置、不启停连接、不发送消息。</p></div>
        <button type="button" data-testid="onebot-test" :disabled="testing || busy || !canConnect" @click="testOnebot">{{ testing ? '正在测试…' : '测试连接' }}</button>
        <p v-if="testResult" role="status" :class="testResult.ok ? 'qs-flash' : 'qs-warn'">{{ testResult.message }}</p>
      </section>
      <p class="qs-hint">实际连接：<strong>{{ adapters.onebot.label }}</strong> · 保存配置后由当前运行模式决定是否接入。<button class="qs-text-button" :disabled="busy" @click="refreshStatus">刷新状态</button></p>
      <OnebotBehavior v-model="onebot.behavior" :disabled="busy || !serveConfig" :mode="mode" />
      <h2>消息与迁移行为</h2>

      <p class="qs-hint">混合模式下官方端负责交互，OneBot 用真实 QQ 号补全身份。请在「群管理」按 QQ 群号启用；两端群映射全自动建立，无需手工填写。</p>
      <div class="qs-field-grid">
        <label class="qs-check-wide">
          <input v-model="onebot.allowTransfer" data-testid="onebot-transfer" type="checkbox" :disabled="busy" />允许旧用户绑定转移
        </label>
      </div>
      <div class="qs-actions ob-save-actions"><span role="status">{{ onebotLoaded && onebotSnapshot() !== onebotBaseline ? '有未保存的更改' : '设置已与服务端同步' }}</span><button type="button" class="primary" :disabled="busy || !serveConfig" @click="saveOnebot" data-testid="onebot-save">{{ busy ? '正在保存…' : '保存 OneBot 设置' }}</button></div>

    </section>
        </div>
      </div>
    </section>
    <section v-if="canOfficial" v-show="tab === 'identity'" id="qs-identity" class="qs-pane" role="tabpanel" aria-labelledby="qs-identity-tab">
      <h2>身份协同<span v-if="!isHybrid" class="qs-muted">（当前模式不使用，仅混合模式生效）</span></h2>
      <p v-if="!canOfficial" class="qs-hint qs-warn">协同开关归属「QQ 官方机器人管理」权限模块，当前账号无权查看或修改。</p>
      <template v-else>
        <div class="qs-toggle-list">
          <label>
            <input type="checkbox" :checked="collab.observation !== false" :disabled="!isHybrid || busy"
              @change="saveCollab({ observation: $event.target.checked })" />
            <span><strong>提供消息观测</strong><small>关闭后下面三项全部失效</small></span>
          </label>
          <label>
            <input type="checkbox" :checked="collab.assistQq !== false" :disabled="!isHybrid || busy"
              @change="saveCollab({ assistQq: $event.target.checked })" />
            <span><strong>注册/绑定时辅助获取 QQ 号</strong><small>用 OneBot 观测反查 QQ（默认启用）</small></span>
          </label>
          <label>
            <input type="checkbox" :checked="collab.autoTransfer === true" :disabled="!isHybrid || busy"
              @change="saveCollab({ autoTransfer: $event.target.checked })" />
            <span><strong>自动转移旧用户</strong><small>已绑定 QQ 但未接入官方 openid 的老用户自动补绑（默认禁用）</small></span>
          </label>
          <label>
            <input type="checkbox" :checked="collab.writeBackLedger !== false" :disabled="!isHybrid || busy"
              @change="saveCollab({ writeBackLedger: $event.target.checked })" />
            <span><strong>身份回写台账</strong><small>把 openid 合并进绑定记录（面板显示为「齐全」）</small></span>
          </label>
        </div>
        <dl class="qs-kv">
          <dt>自动转移触发时机</dt>
          <dd>
            <label v-for="opt in TRIGGER_OPTIONS" :key="opt[0]" class="qs-check">
              <input type="checkbox" :checked="triggerList().includes(opt[0])" :disabled="!isHybrid || busy || collab.autoTransfer !== true"
                @change="toggleTrigger(opt[0], $event.target.checked)" />{{ opt[1] }}
            </label>
          </dd>
          <dt>群对应确认条数</dt>
          <dd>
            <input type="number" class="qs-number" min="3" max="10" :value="collab.groupConfirmations || 5" :disabled="!isHybrid || busy"
              @change="saveCollab({ groupConfirmations: Number($event.target.value) })" />
            条连续一致后确认并落盘
          </dd>
          <dt>观测窗口 / 等待超时</dt>
          <dd>
            <input type="number" class="qs-number" min="500" max="20000" step="500" :value="collab.windowMs || 5000" :disabled="!isHybrid || busy"
              @change="saveCollab({ windowMs: Number($event.target.value) })" /> 毫秒窗口
            <input type="number" class="qs-number" min="200" max="10000" step="100" :value="collab.awaitMs || 2000" :disabled="!isHybrid || busy"
              @change="saveCollab({ awaitMs: Number($event.target.value) })" /> 毫秒等待
          </dd>
          <dt>竞争时静默</dt><dd class="qs-muted">固定启用（不可关闭）</dd>
          <dt>指令生效范围</dt>
          <dd>
            <span :class="['qs-badge', mode === 'onebot' ? 'ok' : 'muted']">业务指令{{ mode === 'onebot' ? '生效' : '不生效（仅 OneBot 单模式）' }}</span>
            <span :class="['qs-badge', isHybrid ? 'ok' : 'muted']">绑定转移 {{ isHybrid ? '生效' : '不生效（仅混合模式）' }}</span>
          </dd>
        </dl>
      </template>
      <h2>连接状态 <button type="button" class="qs-text-button" :disabled="loading || busy" @click="refreshAll">刷新</button></h2>
      <div class="qs-stats">
        <div class="qs-stat">
          <span>官方机器人</span>
          <strong><span :class="['qs-badge', adapters.official.tone]">{{ adapters.official.label }}</span></strong>
          <small>{{ adapters.official.detail || '未填写 AppID' }}</small>
        </div>
        <div class="qs-stat">
          <span>OneBot 机器人</span>
          <strong><span :class="['qs-badge', adapters.onebot.tone]">{{ adapters.onebot.label }}</span></strong>
          <small>{{ adapters.onebot.detail || '未填写 Endpoint' }}</small>
        </div>
        <div class="qs-stat">
          <span>身份协同</span>
          <strong>{{ isHybrid ? (collab.assistQq ? '已启用' : '已禁用') : '不适用' }}</strong>
          <small>{{ isHybrid ? `自动转移 ${collab.autoTransfer ? '开' : '关'}` : '仅混合模式生效' }}</small>
        </div>
      </div>
      <dl v-if="failures.length" class="qs-kv">
        <template v-for="item in failures" :key="item.name">
          <dt class="qs-warn">接入未就绪 · {{ item.name }}</dt><dd class="qs-warn">{{ item.message }}</dd>
        </template>
      </dl>

      <h2>身份覆盖</h2>
      <template v-if="summary">
        <div class="qs-coverage-line">
          <strong>{{ coverage }}%</strong>
          <progress :value="coverage" max="100" aria-label="完整身份覆盖率"></progress>
        </div>
        <div class="qs-stats">
          <div class="qs-stat"><span>已补全</span><strong>{{ summary.complete }}</strong></div>
          <div class="qs-stat"><span>仅 OpenID</span><strong>{{ summary.official }}</strong></div>
          <div class="qs-stat"><span>仅 QQ</span><strong>{{ summary.qq }}</strong></div>
          <div class="qs-stat"><span>未关联身份</span><strong>{{ summary.empty || 0 }}</strong></div>
        </div>
      </template>
      <p v-else class="qs-hint">绑定台账读取后显示覆盖率。</p>

      <dl class="qs-kv">
        <dt>已识别群</dt>
        <dd>
          <template v-if="discovered.length">{{ discovered.map(g => `${g.groupId}（确认 ${g.confirmations} 次）`).join('、') }}</template>
          <span v-else class="qs-muted">尚无已确认的群对应</span>
        </dd>
      </dl>
    </section>
    <section v-if="canOfficial && tab === 'logs'" id="qs-logs" class="qs-pane" role="tabpanel" aria-labelledby="qs-logs-tab">
      <OfficialBot embedded view="logs" />
    </section>
    <p v-else-if="tab === 'logs'" class="qs-hint">运行状态：官方 {{ adapters.official.label }} · OneBot {{ adapters.onebot.label }}。详细事件需官方机器人管理权限。</p>
    <!-- 5 消息渲染：qq-render 可选插件 -->
    <section v-if="canRendering && tab === 'rendering'" id="qs-rendering" class="qs-pane" role="tabpanel" aria-labelledby="qs-rendering-tab">
      <Rendering />
    </section>
  </main>
</template>
