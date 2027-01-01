<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useHost, useResource, useDirtyGuard } from '@tsweb/client'
const host = useHost()
// 既作为独立页（/b/qq-official）渲染，也作为 QQ 控制台的一个页签嵌入：
// embedded 只影响页头与留白，表单/轮询/权限行为完全一致。
const props = defineProps({ embedded: Boolean, view: { type: String, default: 'all' } })
const emit = defineEmits(['saved'])
const config = ref(null), baseline = ref(''), secret = ref(''), status = ref(null), logs = ref([])
const testResult = ref(null), testing = ref(false)
let testController, testEpoch = 0
watch(() => [config.value?.appId, secret.value], () => { testEpoch++; testController?.abort(); testing.value = false; testResult.value = null })
const busy = ref(false), operationError = ref(''), pollError = ref(''), success = ref('')
let alive = true, timer, polling = false, epoch = 0, controller
const dirty = computed(() => Boolean(config.value) && (JSON.stringify(config.value) !== baseline.value || Boolean(secret.value)))
const labels = { unconfigured: '等待配置', stopped: '已断开', connecting: '正在连接', connected: '在线', reconnecting: '正在重连', error: '连接失败' }
const stateLabel = computed(() => labels[status.value?.state] || '正在读取')
const menuState = computed(() => {
  if (!config.value?.replyEnabled) return '命令回复已关闭：机器人不会回复菜单'
  if (config.value.responseMode === 'text') return '当前为纯文本菜单：不会附带可点击按钮'
  if (config.value.keyboardMode === 'none') return '当前未附加按钮：菜单仅显示正文'
  return config.value.keyboardMode === 'template' ? '已启用平台模板按钮' : '已启用动态菜单与交互按钮'
})
function accept(value) {
  config.value = { responseMode: 'text', keyboardMode: 'none', markdownTemplateId: '', markdownTemplateKey: 'content', keyboardTemplateId: '', fallbackToText: true, welcomeEnabled: false, welcomeText: '欢迎加入本群！发送“菜单”查看功能。', autoApprove: false, ...value }
  baseline.value = JSON.stringify(config.value); secret.value = ''
  if (alive && !timer) timer = setInterval(poll, 3000)
}
const { loading, error, refresh } = useResource(async signal => {
  const token = host.state.token
  const values = await Promise.all([
    props.view === 'logs' ? Promise.resolve({}) : host.api('/api/qq-official/config', { signal }), host.api('/api/qq-official/status', { signal }),
    props.view === 'config' ? Promise.resolve({ rows: [] }) : host.api('/api/qq-official/logs', { signal }),
  ])
  if (!signal.aborted && alive && token === host.state.token) { accept(values[0]); status.value = values[1]; logs.value = values[2].rows || [] }
})
useDirtyGuard(() => dirty.value)
watch(() => host.state.token, () => {
  epoch++; controller?.abort(); testEpoch++; testController?.abort(); testing.value = false; testResult.value = null; secret.value = ''; config.value = null; baseline.value = ''; status.value = null; logs.value = []
  if (host.state.token) void refresh()
})
async function poll() {
  if (!alive || polling || busy.value || !config.value || error.value) return
  const current = epoch
  polling = true
  const pending = new AbortController()
  controller = pending
  try {
    const [state, events] = await Promise.all([
      host.api('/api/qq-official/status', { signal: pending.signal }),
      props.view === 'config' ? Promise.resolve({ rows: [] }) : host.api('/api/qq-official/logs', { signal: pending.signal }),
    ])
    if (alive && current === epoch && !pending.signal.aborted) { status.value = state; logs.value = events.rows || []; pollError.value = '' }
  } catch (e) {
    if (alive && current === epoch && e.name !== 'AbortError') {
      pollError.value = e.message
      if ([401, 403, 503].includes(e.status)) { secret.value = ''; config.value = null; status.value = null; logs.value = []; clearInterval(timer); timer = null }
    }
  } finally { polling = false; if (controller === pending) controller = null }
}
onMounted(() => { if (!timer) timer = setInterval(poll, 3000) })
onUnmounted(() => { alive = false; epoch++; clearInterval(timer); controller?.abort(); testController?.abort(); secret.value = '' })
async function operate(action) {
  if (busy.value || !config.value) return
  busy.value = true; operationError.value = ''; success.value = ''; epoch++; controller?.abort()
  const pending = new AbortController(); controller = pending
  try {
    if (action === 'save') {
      const { appId, autoConnect, replyEnabled, messagePreview, revision, responseMode, keyboardMode,
        markdownTemplateId, markdownTemplateKey, keyboardTemplateId, fallbackToText, welcomeEnabled, welcomeText, autoApprove } = config.value
      const next = await host.api('/api/qq-official/config', { method: 'POST', signal: pending.signal,
        json: { expectedRevision: revision, config: { appId, autoConnect, replyEnabled, messagePreview, responseMode, keyboardMode,
          markdownTemplateId, markdownTemplateKey, keyboardTemplateId, fallbackToText, welcomeEnabled, welcomeText, autoApprove,
          ...(secret.value.trim() ? { appSecret: secret.value.trim() } : {}) } } })
      if (alive && !pending.signal.aborted) { accept(next); emit('saved'); success.value = '配置已保存。正在运行的连接会应用新配置。' }
    } else {
      const next = await host.api(`/api/qq-official/${action}`, { method: 'POST', json: {}, signal: pending.signal })
      if (alive && !pending.signal.aborted) { status.value = next; success.value = action === 'start' ? '已提交连接请求，以实际在线状态为准。' : '机器人已断开。' }
    }
  } catch (e) {
    if (alive && e.name !== 'AbortError') operationError.value = e.message
  } finally {
    if (controller === pending) controller = null
    if (alive) { busy.value = false; void poll() }
  }
}
async function testDraft() {
  if (testing.value || busy.value || !config.value) return
  const current = ++testEpoch, token = host.state.token
  const pending = new AbortController(); testController = pending
  testing.value = true; testResult.value = null
  try {
    const result = await host.api('/api/qq-official/test', { method: 'POST', signal: pending.signal,
      json: { appId: config.value.appId.trim(), ...(secret.value.trim() ? { appSecret: secret.value.trim() } : {}) } })
    if (alive && current === testEpoch && token === host.state.token && !pending.signal.aborted) testResult.value = result
  } catch (cause) {
    if (alive && current === testEpoch && token === host.state.token && !pending.signal.aborted) testResult.value = { ok: false, message: cause.message || '测试失败，请重试。' }
  } finally { if (current === testEpoch) testing.value = false }
}
async function clearSecret() {
  if (busy.value || !config.value) return
  if (!confirm('清除已保存的 AppSecret？清除后机器人会断开，需要重新填写并保存才能连接。')) return
  busy.value = true; operationError.value = ''; success.value = ''; epoch++; controller?.abort()
  const pending = new AbortController(); controller = pending
  try {
    // clearSecret 必须显式传（后端会拒绝 appSecret:'' 的省略写法），且需带 revision 防覆盖。
    const next = await host.api('/api/qq-official/config', { method: 'POST', signal: pending.signal,
      json: { expectedRevision: config.value.revision, clearSecret: true, config: {} } })
    if (alive && !pending.signal.aborted) { accept(next); emit('saved'); success.value = '已清除保存的 AppSecret。' }
  } catch (e) {
    if (alive && e.name !== 'AbortError') operationError.value = e.message
  } finally {
    if (controller === pending) controller = null
    if (alive) { busy.value = false; void poll() }
  }
}
async function reload() {
  if (dirty.value && !confirm('重新读取会放弃未保存的修改，是否继续？')) return
  epoch++; controller?.abort(); operationError.value = ''; success.value = ''; await refresh()
}
const time = value => new Date(value).toLocaleTimeString('zh-CN', { hour12: false })
</script>

<template>
  <!-- 独立页时是 <main>；嵌进控制台页签时降级成 <div>，避免 <main> 套 <main> 的非法结构 -->
  <component :is="embedded ? 'div' : 'main'" class="official-page" :class="{ embedded }">
    <header class="heading"><div><h1 v-if="!embedded">QQ 官方机器人</h1><p>{{ view === 'logs' ? '官方机器人事件与回复诊断；实际在线状态以最新事件为准。' : '使用自己的机器人凭证，在当前面板中托管消息连接与响应。' }}</p></div><button class="button" :disabled="loading || busy" @click="reload">重新读取</button></header>
    <p v-if="loading && !config" class="notice" role="status">正在读取配置…</p>
    <p v-if="error || operationError || pollError" class="notice danger" role="alert">{{ error || operationError || pollError }}</p>
    <p v-if="success" class="notice" role="status">{{ success }}</p>
    <template v-if="config">
      <div v-if="view !== 'logs'" class="config-sections">
      <section class="card"><h2>连接与认证</h2><p>在 QQ 开放平台创建机器人，事件接入方式选择 WebSocket，然后填写该机器人的凭证。</p>
        <form @submit.prevent="operate('save')"><fieldset :disabled="busy">
          <div class="fields"><label>AppID<input v-model="config.appId" type="text" inputmode="numeric" autocomplete="off" maxlength="32" placeholder="填写自己的 AppID" /></label><label>AppSecret<input v-model="secret" type="password" autocomplete="new-password" maxlength="256" :placeholder="config.hasSecret ? '已保存，留空保持不变' : '填写自己的 AppSecret'" /><small>密钥仅保存在部署者的服务端数据目录，不会回传。更换 AppID 时需重新填写。<button v-if="config.hasSecret" type="button" class="link-button" data-testid="clear-secret" :disabled="busy" @click="clearSecret">清除已保存的密钥</button></small></label></div>
          <section class="connection-check">
            <div><h3>连接测试</h3><p class="hint">验证当前草稿凭据，不保存、不启停连接、不发送消息。认证成功不代表群消息权限已开通。</p></div>
            <button type="button" class="button" data-testid="official-test" :disabled="testing || busy" @click="testDraft">{{ testing ? '正在测试…' : '测试连接' }}</button>
            <p v-if="testResult" role="status" :class="['notice', { danger: !testResult.ok }]">{{ testResult.message }}</p>
          </section>
      <section class="connection-card">
        <div><span class="state" :class="{ online: status?.connected }">{{ stateLabel }}</span><p>{{ status?.appId ? `AppID ${status.appId}` : '尚未配置机器人' }}</p></div>
        <div class="connection-actions"><button type="button" class="button primary" :disabled="busy || dirty || !status?.configured || ['connecting','connected','reconnecting'].includes(status?.state)" @click="operate('start')">连接机器人</button><button type="button" class="button" :disabled="busy || !['connecting','connected','reconnecting','error'].includes(status?.state)" @click="operate('stop')">断开连接</button></div>
      </section>
      <p v-if="status?.lastError" class="notice danger">{{ status.lastError }}</p>
      <div class="metrics"><div><span>运行时间</span><strong>{{ status?.uptimeSeconds || 0 }} 秒</strong></div><div><span>接收消息</span><strong>{{ status?.messagesReceived || 0 }}</strong></div><div><span>已回复</span><strong>{{ status?.repliesSent || 0 }}</strong></div><div><span>恢复连接</span><strong>{{ status?.reconnects || 0 }}</strong></div></div>
          <h3 id="official-menu-settings">机器人菜单与按钮</h3>
          <p class="menu-state" data-testid="menu-state" role="status">{{ menuState }}</p>
          <p class="hint">带按钮的交互菜单需要「原生 Markdown + 自定义按钮」，或使用已获授权的模板。纯文本模式只有文字菜单。修改后点击本表单底部「保存配置」生效。</p>
          <p class="hint">QQ 单聊与群聊已开放原生 Markdown；模板与自定义按钮仍以平台实际授权为准。发送“菜单”打开服务器查询、我的信息与注册绑定等业务入口。</p>
          <p class="hint">群内免 @ 菜单：需要在 QQ 平台为机器人开启“接收所有消息”，平台才会推送 GROUP_MESSAGE_CREATE。程序已支持直接发送“菜单”，无需更改事件订阅位。当前累计收到全量群消息 {{ status?.fullGroupMessagesReceived || 0 }} 条；零条不代表功能已开通或未开通。</p>
          <div class="fields">
            <label>消息渲染<select v-model="config.responseMode" data-testid="response-mode" @change="config.responseMode === 'text' && (config.keyboardMode = 'none')"><option value="text">纯文本（兼容模式）</option><option value="markdown">原生 Markdown</option><option value="template">模板 Markdown</option></select></label>
            <label>消息按钮<select v-model="config.keyboardMode" data-testid="keyboard-mode" :disabled="config.responseMode === 'text'"><option value="none">不附加按钮</option><option value="custom">自定义按钮（动态菜单）</option><option value="template">平台按钮模板</option></select></label>
          </div>
          <div v-if="config.responseMode === 'template'" class="fields">
            <label>Markdown 模板 ID<input v-model="config.markdownTemplateId" data-testid="markdown-template-id" type="text" maxlength="128" required placeholder="QQ 开放平台审核通过的模板 ID" /></label>
            <label>模板正文参数名<input v-model="config.markdownTemplateKey" data-testid="markdown-template-key" type="text" maxlength="128" required placeholder="例如 content" /><small>通用正文填入此参数；业务插件也可返回多个 templateParams 参数。</small></label>
          </div>
          <div v-if="config.keyboardMode === 'template'" class="fields"><label>按钮模板 ID<input v-model="config.keyboardTemplateId" data-testid="keyboard-template-id" type="text" maxlength="128" required /><small>模板指令可填写 /menu、/help、/status。回调 data 使用 tsweb:menu、tsweb:help、tsweb:status；仅公开只读动作可使用固定回调。</small></label></div>
          <label class="option"><input v-model="config.fallbackToText" type="checkbox" />平台明确拒绝 Markdown / 按钮权限时回退纯文本</label>
          <p class="hint">自定义回调按钮仅原发起者可用，有效期 5 分钟；原菜单在翻页、查看状态后仍可操作。每个会话用户同一时间只处理一个按钮操作；正在处理时重复点击会确认收到并等待现有回复。平台模板的固定回调仅开放公开只读动作。回调完成 {{ status?.interactionsHandled || 0 }} / 收到 {{ status?.interactionsReceived || 0 }} 次，重复或频繁操作拦截 {{ status?.interactionsSuppressed || 0 }} 次，处理或回复失败 {{ status?.interactionsFailed || 0 }} 次，纯文本回退 {{ status?.richFallbacks || 0 }} 次。网络超时、审核中和限流不会自动重发。</p>
          <h3>消息与运行行为</h3>
          <label class="option"><input v-model="config.autoConnect" data-testid="auto-connect" type="checkbox" />面板启动、插件启用时自动连接</label>
          <label class="option"><input v-model="config.replyEnabled" data-testid="reply-enabled" type="checkbox" />启用插件中的命令回复</label>
          <label class="option"><input v-model="config.messagePreview" type="checkbox" />在本页面显示消息正文预览（最多 240 字，仅驻留内存）</label>
          <h3>群管理</h3>
          <label class="option"><input v-model="config.welcomeEnabled" type="checkbox" />机器人加入群后发送欢迎语</label>
          <label v-if="config.welcomeEnabled">欢迎语<input v-model="config.welcomeText" maxlength="500" type="text" placeholder="欢迎加入本群！发送“菜单”查看功能。" /></label>
          <label class="option"><input v-model="config.autoApprove" type="checkbox" />自动通过入群申请（机器人需为群管理员）</label>
          <p class="hint">自动审批仅处理机器人已收到“加入群”事件的群；需要 QQ 平台授予群管理员身份和入群申请权限。默认关闭。</p>
          <div class="save-row"><span>{{ dirty ? '有未保存的修改' : '配置已同步' }}</span><button type="submit" class="button primary" :disabled="busy || !dirty">{{ busy ? '正在处理…' : '保存配置' }}</button></div>
        </fieldset></form>
      </section>
      <section class="card"><h2>响应逻辑</h2><p>发送“菜单”打开入口；指令按钮可直接发送或填入输入框，回调按钮可翻页、刷新状态。私聊直接发送，群内 @机器人，也支持 / 前缀。</p><div class="commands"><div v-for="command in status?.commands || []" :key="command.name"><code>{{ command.name }}</code><span>{{ command.description }}</span></div></div><p class="hint">服务器查询：发送“服务器”选服，“服务器状态 序号”查看运行信息，“在线 序号”查看玩家。只发布启用服务器的只读游戏信息与玩家昵称，不显示主机地址、REST 凭据或玩家 IP。状态/在线数据由现有 servers 插件实时提供，查询失败会单独提示。</p><p class="hint">账号操作：群内发送“注册 角色名”或“绑定 角色名”，绑定需登录原游戏账号并输入验证码；成功后群内反馈，密码仅私信发送。私信失败可在私聊发送“领取密码”。账号逻辑在 account-commands.js 中，服务器查询在 server-commands.js 中；其他 Cordis 插件可注册命令和按钮动作。OpenID 不等于 QQ 号，按钮不会自动授予游戏服管理权限。</p></section>
      </div>
      <section v-if="view !== 'config'" class="card"><div class="log-heading"><h2>运行事件</h2><span>每 3 秒刷新 · 最近 200 条</span></div><p v-if="status?.runtime" class="hint">进程 {{ status.runtime.processId }} · 插件实例 {{ status.runtime.instance }}</p><div class="logs"><p v-if="!logs.length" class="hint">连接后，这里显示上线、收信和回复事件。</p><article v-for="entry in [...logs].reverse()" :key="entry.id" :class="{ failure: entry.type === 'error' || entry.phase === 'failure' || entry.phase === 'ack-failure' }"><time>{{ time(entry.at) }}</time><div><strong>{{ entry.text }}</strong><small v-if="entry.kind">{{ entry.kind === 'group' ? '群聊' : '单聊' }} · 用户 {{ entry.sender || '—' }}<template v-if="entry.group"> · 群 {{ entry.group }}</template></small><small v-if="entry.requestId">请求 {{ entry.requestId }} · 序号 {{ entry.msgSeq }} · 类型 {{ entry.msgType }} · 正文 {{ entry.markdownChars }} 字 · 引用 {{ entry.referenceFingerprint }}</small><small v-if="entry.reason">原因 {{ entry.reason }} · 按钮 {{ entry.buttonId || '—' }}<template v-if="entry.expectedButton"> · 预期 {{ entry.expectedButton }}</template></small><small v-if="entry.platformCode">平台码 {{ entry.platformCode }}</small><p v-if="entry.preview">{{ entry.preview }}</p></div></article></div></section>
    </template>
  </component>
</template>

<style scoped>
.menu-state{padding:12px 14px;border:1px solid var(--border);border-radius:8px;background:var(--surface-raised);color:var(--text)!important;font-weight:600}
.config-sections{display:grid;gap:16px;min-width:0}.connection-check{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;border:1px solid var(--border);background:var(--surface-raised);border-radius:10px;padding:16px;margin:18px 0}.connection-check>div{flex:1;min-width:180px}.connection-check h3{margin:0}.connection-check>.notice{width:100%}.connection-card{margin:16px 0}.connection-actions{flex-wrap:wrap}.official-page .card{border-radius:10px;padding:20px}.official-page .fields input,.official-page .fields select{background:var(--input);min-width:0}.official-page .fields{gap:14px 18px}.official-page .fields label{font-size:12px;font-weight:400;color:var(--muted)}.official-page .button{font-size:12.5px;border-radius:7px}.official-page .card h2{font-size:15px}

.official-page.embedded{max-width:none;margin:0;padding:0;gap:16px}
.link-button{margin-left:8px;padding:0;border:0;background:transparent;color:var(--accent,#2563eb);font:inherit;font-size:12px;text-decoration:underline;cursor:pointer}
.link-button:disabled{opacity:.45;cursor:not-allowed}
.fields select{font:inherit;color:inherit;background:var(--surface-solid);border:1px solid var(--border,#dbe2ea);border-radius:8px;padding:11px;width:100%;box-sizing:border-box}.card h3{font-size:15px;margin:24px 0 8px}
.official-page{max-width:1100px;margin:0 auto;padding:24px;display:grid;gap:20px;color:var(--text,#273548)}
.heading,.connection-card,.connection-actions,.save-row,.log-heading{display:flex;align-items:center;justify-content:space-between;gap:16px}.heading h1{margin:0;font-size:26px}.heading p,.card>p,.connection-card p{color:var(--muted,#718096);font-size:14px;line-height:1.7;margin:8px 0 0}.card,.connection-card,.metrics{border:1px solid var(--border,#e2e8f0);border-radius:16px;background:var(--surface-solid);padding:22px}.card h2{font-size:17px;margin:0 0 12px}.state{font-weight:600;display:inline-flex;align-items:center;gap:8px}.state:before{content:'';height:9px;width:9px;border-radius:50%;background:#94a3b8}.state.online:before{background:#16a34a}.button{font:inherit;font-size:14px;border:1px solid var(--border,#dbe2ea);background:var(--surface-solid);color:inherit;border-radius:9px;padding:9px 15px;cursor:pointer}.button.primary{background:var(--accent,#2563eb);border-color:transparent;color:#fff}.button:disabled{opacity:.45;cursor:not-allowed}.metrics{display:grid;grid-template-columns:repeat(4,1fr);gap:18px}.metrics span,.metrics strong{display:block}.metrics span{font-size:13px;color:var(--muted,#718096)}.metrics strong{font-size:23px;margin-top:8px}.fields{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin:20px 0}.fields label{display:grid;align-content:start;gap:9px;font-size:14px;font-weight:600}.fields input{font:inherit;color:inherit;background:var(--surface-solid);border:1px solid var(--border,#dbe2ea);border-radius:8px;padding:11px;width:100%;box-sizing:border-box}.fields small,.hint{font-weight:400;font-size:12px;color:var(--muted,#718096);line-height:1.7}fieldset{border:0;padding:0;margin:0;min-width:0}.option{display:flex;gap:10px;align-items:center;font-size:14px;margin:17px 0}.option input{accent-color:var(--accent,#2563eb)}.save-row{padding-top:18px;border-top:1px solid var(--border,#e2e8f0);font-size:13px;color:var(--muted,#718096)}.notice{margin:0;padding:12px 16px;border-radius:10px;background:var(--surface-raised);font-size:14px;overflow-wrap:anywhere}.danger{color:var(--danger);background:color-mix(in srgb,var(--danger) 9%,var(--surface-solid))}.commands{display:flex;gap:12px;flex-wrap:wrap;margin:18px 0}.commands>div{display:flex;gap:10px;align-items:center;padding:10px 14px;border:1px solid var(--border,#e2e8f0);border-radius:10px;font-size:13px}.commands code{color:var(--accent,#2563eb)}.log-heading span{font-size:12px;color:var(--muted,#718096)}.logs{max-height:380px;overflow:auto;overscroll-behavior:contain}.logs article{display:flex;gap:16px;padding:12px 0;border-bottom:1px solid var(--border,#e2e8f0);font-size:13px;overflow-wrap:anywhere}.logs time{color:var(--muted,#718096);font-variant-numeric:tabular-nums;flex-shrink:0}.logs strong{font-weight:500}.logs small{display:block;color:var(--muted,#718096);margin-top:5px}.logs p{margin:6px 0;white-space:pre-wrap}.logs .failure{color:var(--danger)}@media(max-width:650px){.official-page{padding:16px}.heading,.connection-card{align-items:flex-start;flex-direction:column}.fields{grid-template-columns:1fr}.metrics{grid-template-columns:repeat(2,1fr)}.connection-actions{flex-wrap:wrap}.log-heading{align-items:flex-start}}
</style>
