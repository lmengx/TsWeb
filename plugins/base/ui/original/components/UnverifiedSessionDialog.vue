<script setup>
import UiSelect from "../../../../../client/ui/UiSelect.vue";
import { computed, ref, watch } from 'vue'
import { useHost } from '@tsweb/client'
import { usePlayerApi } from '../utils/api.js'
import BaseDialog from './BaseDialog.vue'
const host = useHost(), api = usePlayerApi()
const props = defineProps({ show: Boolean, player: Object, error: String })
const emit = defineEmits(['close', 'refresh', 'account', 'changed'])
const selected = ref(null), message = ref(''), confirmed = ref(false), kind = ref('uuid')
const busy = ref(false), result = ref(''), failure = ref('')
const banKinds = computed(() => [
  ...(props.player?.uuid ? [{ value: 'uuid', label: '当前连接 UUID' }] : []),
  ...(props.player?.ip ? [{ value: 'ip', label: '当前连接 IP（可能影响共享 IP 玩家）' }] : []),
])
let generation = 0
const owner = computed(() => ({ native: 'TShock 原生 / SSC', registration: '注册登录插件', 'qq-bind': 'QQ 登录', dimensions: '维度中心' }[props.player?.authentication?.owner] || '尚未识别'))
const operations = computed(() => (props.player?.operations || []).map(operation => {
  const permission = props.player?.source === 'dimensions' ? (operation.id === 'login' ? 'dimensions.player-sessions.login' : 'dimensions.player-sessions.action') : (operation.id === 'login' ? 'base.post.base.players.session.login' : 'base.post.base.players.session.action')
  const allowed = host.canAction(permission)
  return { ...operation, enabled: operation.enabled && allowed && !props.error, reason: !allowed ? '当前账号没有此操作权限' : props.error ? '会话状态未确认，请先刷新' : operation.reason }
}))
watch([() => props.show, () => host.state.serverId], () => {
  generation++; selected.value = null; confirmed.value = false; message.value = ''; failure.value = ''; result.value = ''; busy.value = false
})
function choose(operation) {
  selected.value = operation; confirmed.value = false; failure.value = ''; result.value = ''
  kind.value = props.player?.uuid ? 'uuid' : 'ip'
  message.value = operation.id === 'message' ? (props.player?.authentication?.owner === 'dimensions' ? '请按维度中心提示完成账号验证。' : '请先完成账号注册或登录。') : ''
}
async function execute() {
  const player = props.player, operation = selected.value
  if (!player || !operation?.enabled || busy.value) return
  if (['login', 'kick', 'ban'].includes(operation.id) && !confirmed.value) { failure.value = '请先确认当前连接身份与影响范围'; return }
  if (['message', 'kick', 'ban'].includes(operation.id) && !message.value.trim()) { failure.value = '请输入提示文本或操作原因'; return }
  const current = ++generation
  busy.value = true; failure.value = ''; result.value = ''
  try {
    const response = await api.post('/api/unverified/action', { source: player.source, index: player.index, sessionId: player.sessionId,
      action: operation.id, confirmed: confirmed.value, message: message.value, identifierKind: kind.value })
    const data = await response.json()
    if (current !== generation) return
    result.value = data.response || '操作请求已完成，请以刷新后的会话状态为准'
    selected.value = null
    emit('changed')
  } catch (error) { if (current === generation) failure.value = error.message }
  finally { if (current === generation) busy.value = false }
}
</script>

<template>
  <BaseDialog :show="show" title="玩家连接与验证" :close-disabled="busy" @close="$emit('close')">
    <p v-if="result" class="session-result" role="status">{{ result }}</p>
    <p v-if="failure" class="session-error" role="alert">{{ failure }}</p>
    <p v-if="error" role="alert">{{ error }}，请刷新后重试。</p>
    <template v-else-if="player">
      <h4 class="session-state">{{ player.feedback?.status || '状态待确认' }}</h4>
      <p class="session-status">{{ player.feedback?.meaning || '请等待认证组件返回状态。' }}</p>
      <dl class="session-fields">
        <dt>角色名</dt><dd>{{ player.nickname }}</dd>
        <dt>验证来源</dt><dd>{{ owner }}</dd>
        <dt>作用范围</dt><dd>{{ player.scope || '当前游戏服连接' }}</dd>
        <dt>对应账号</dt><dd>{{ player.accountName || (player.hasAccount === false ? '尚未注册' : '尚未确认') }}</dd>
        <dt>连接地址</dt><dd>{{ player.ip || '未提供' }}</dd>
        <dt>UUID</dt><dd>{{ player.uuid || '未提供' }}</dd>
        <dt>连接阶段</dt><dd>{{ player.stateText || '由入口代理管理' }}{{ player.state != null ? `（${player.state}）` : '' }}</dd>
        <dt>当前用户组</dt><dd>{{ player.group || '由认证来源决定' }}</dd>
        <dt v-if="player.index != null">会话槽位</dt><dd v-if="player.index != null">{{ player.index }}</dd>
      </dl>
      <div class="session-operations">
        <div v-for="operation in operations" :key="operation.id" class="session-operation">
          <button type="button" :disabled="!operation.enabled || busy" :class="{ danger: ['kick','ban'].includes(operation.id) }" @click="choose(operation)">{{ operation.label }}</button>
          <span>{{ operation.enabled ? operation.effect : operation.reason }}</span>
        </div>
      </div>
      <form v-if="selected" class="session-confirmation" @submit.prevent="execute">
        <h4>{{ selected.label }}：{{ player.nickname }}</h4><p>{{ selected.effect }}</p>
        <label v-if="selected.id === 'ban'">封禁标识
          <UiSelect v-model="kind" label="封禁标识" :options="banKinds" :disabled="busy" />
        </label>
        <p v-if="selected.id === 'ban'">不封禁同名账号。{{ player.source === 'dimensions' ? '作用于维度入口，不自动同步各子服封禁。' : '作用于当前游戏服，不自动同步维度入口或其他服。' }}</p>
        <label v-if="['message','kick','ban'].includes(selected.id)">{{ selected.id === 'message' ? '提示内容' : '操作原因' }}<textarea v-model="message" maxlength="300" rows="3" required /></label>
        <label v-if="['login','kick','ban'].includes(selected.id)" class="session-check"><input v-model="confirmed" type="checkbox">我已核对当前连接身份及操作范围</label>
        <button type="submit" :disabled="busy">{{ busy ? '处理中...' : '确认执行' }}</button>
        <button type="button" :disabled="busy" @click="selected = null">取消</button>
      </form>
      <p class="session-note">状态每 10 秒更新；一次性放行只对选中的连接生效，重新连接后仍按原规则验证。</p>
    </template>
    <p v-else-if="!result" role="status">该会话已结束、完成验证或进入下一阶段，请刷新查看。</p>
    <template #footer>
      <button type="button" :disabled="busy" @click="$emit('refresh')">刷新状态</button>
      <button v-if="!error && player?.accountName && player.source !== 'dimensions' && host.canFeature('base:player-detail')" type="button" :disabled="busy" @click="$emit('account', player.accountName)">查看账号</button>
      <button type="button" :disabled="busy" @click="$emit('close')">关闭</button>
    </template>
  </BaseDialog>
</template>

<style scoped>
.session-fields { display: grid; grid-template-columns: 80px minmax(0, 1fr); gap: 14px 18px; margin: 24px 0; }
.session-fields dt, .session-note { color: var(--text-muted); }
.session-fields dd { margin: 0; overflow-wrap: anywhere; color: var(--text-primary); }
.session-status { color: var(--text-primary); line-height: 1.7; }
.session-note { font-size: 13px; line-height: 1.7; }
button { border: 1px solid var(--border-color); border-radius: 8px; padding: 8px 14px; background: var(--bg-secondary); color: var(--text-primary); cursor: pointer; }
.session-state { margin: 0 0 8px; color: var(--text-primary); }
.session-operation { display: grid; grid-template-columns: 142px minmax(0,1fr); gap: 12px; align-items: start; margin: 12px 0; }
.session-operation span { font-size: 12px; line-height: 1.7; color: var(--text-muted); }
.session-confirmation { border: 1px solid var(--border-color); border-radius: 10px; padding: 14px; margin-top: 20px; }
.session-confirmation :deep(.ui-select) { width: 100%; margin-top: 6px; }
.session-confirmation :deep(.ui-select span) { white-space: normal; overflow-wrap: anywhere; }
.session-confirmation label { display: block; margin-bottom: 14px; color: var(--text-primary); font-size: 13px; }
textarea, select { box-sizing: border-box; width: 100%; padding: 10px; margin-top: 8px; background: var(--bg-primary); color: var(--text-primary); border: 1px solid var(--border-color); border-radius: 8px; }
.session-check input { margin-right: 8px; }.session-error { color: #ef4444; }.session-result { color: #16a34a; line-height: 1.7; }
button:disabled { opacity: .55; cursor: not-allowed; }.danger { color: #ef4444; }
@media(max-width:480px) { .session-operation { grid-template-columns: 1fr; gap: 4px; }.session-operation button { justify-self: start; } }
</style>
