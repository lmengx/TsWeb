<script setup>
import { ref, shallowRef, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useHost } from '@tsweb/client'
import { availableSteps, createInitSession } from './flow.js'
const props = defineProps({ show: Boolean, serverId: { type: String, required: true }, serverName: String, localRestartId: String, firstStep: String })
const emit = defineEmits(['close', 'completed', 'skip'])
const host = useHost()
const steps = shallowRef([]), excluded = ref([]), drafts = ref({}), loaded = ref({})
const index = ref(0), loading = ref(false), error = ref(''), saving = ref(false)
const operationBusy = ref(false), attempted = ref(false), armed = ref(false), results = ref([]), finalResult = ref(null), dialog = ref(null)
const recoveryKey = ref(''), recoveryError = ref('')
const restarting = ref(false), restarted = ref(false), restartError = ref(''), restartMessage = ref('')
const busy = computed(() => saving.value || operationBusy.value || restarting.value)
const current = computed(() => recoveryKey.value ? steps.value.find(step => step.key === recoveryKey.value) : steps.value[index.value])
const context = computed(() => ({ values: drafts.value, firstVisit: !!props.firstStep }))
const registrySteps = () => (host.registry?.initSteps || []).filter(step => !props.firstStep || step.key === props.firstStep)
const ready = computed(() => current.value && (!current.value.validate ||
  current.value.validate(drafts.value[current.value.key], loaded.value[current.value.key]?.data)))
// Switching the selected server re-imports every client plugin, which empties
// this registry and refills it a moment later. That gap is not a flow change.
const reconciling = () => host.state?.pluginsReconciling === true
// The registry is reconciled while plugins load and may replace equivalent
// step objects (including translated titles/order metadata). Only the stable
// step identity determines whether an open session is still valid.
const stepSignature = (items = registrySteps()) => items.map(step => step.key || `${step.owner || ''}:${step.id || ''}`).sort().join('|')
const stepSetCompatible = (expected, actual) => {
  const current = new Set(String(actual || '').split('|').filter(Boolean))
  return String(expected || '').split('|').filter(Boolean).every(key => current.has(key))
}
let controller, session, sessionSignature = '', generation = 0, previousFocus
const advance = () => {
  if (busy.value) return
  if (recoveryKey.value) {
    const step = current.value
    if (step.validate && !step.validate(drafts.value[step.key], loaded.value[step.key]?.data)) {
      recoveryError.value = `请完成「${step.title}」的选择`; return
    }
    recoveryKey.value = ''; recoveryError.value = ''; armed.value = false; return
  }
  if (!attempted.value) { index.value = Math.min(index.value + 1, steps.value.length); armed.value = false }
}
const previous = () => { if (!busy.value && !attempted.value) { index.value = Math.max(index.value - 1, 0); armed.value = false } }
async function load() {
  if (busy.value) return
  controller?.abort(); controller = new AbortController()
  const signal = controller.signal, revision = ++generation, target = props.serverId
  loading.value = true; error.value = ''; attempted.value = armed.value = false
  index.value = 0; results.value = []; finalResult.value = null; drafts.value = {}; loaded.value = {}
  sessionSignature = ''
  recoveryKey.value = ''; recoveryError.value = ''
  restarted.value = false; restartError.value = ''; restartMessage.value = ''
  try {
    // A re-import in flight would hand this wizard a half-rebuilt step list.
    // Wait for it so the captured definitions are the finished set; a new pass
    // may start while waiting, so re-check a couple of times instead of once.
    for (let attempt = 0; attempt < 3 && reconciling(); attempt++) await host.whenPluginsSettled?.()
    if (revision !== generation) return
    const access = await host.api('/api/ui/context', { method: 'POST', json: { serverId: target }, signal })
    signal.throwIfAborted()
    if (revision !== generation) return
    if (access.schema !== 1 || access.serverId !== target || !access.actions) throw new Error('初始化权限上下文无效，请重新检查')
    const definitions = [...registrySteps()]
    steps.value = availableSteps(definitions, access.actions)
    excluded.value = definitions.filter(step => !steps.value.includes(step)).map(step => step.title)
    const initialSignature = stepSignature(definitions)
    sessionSignature = initialSignature
    // createInitSession（./flow.js）是宿主无关的通用流程编排，api 由调用方注入。
    // 这里注入一个只做直传的箭头函数，而不是 `host.api` 这个函数值：后者会让契约闸门
    // （plugins/task-scheduler/test/api-contract.test.mjs）连一个真实调用点都看不到。
    session = createInitSession((endpoint, options) => host.api(endpoint, options), target, signal, steps.value, {
      // Plugin manager may recreate equivalent step objects while a package is
      // being reconciled. Compare their stable declarations instead of object
      // identity, otherwise every initialization attempt is falsely cancelled.
      isActive: () => revision === generation && (reconciling() || stepSetCompatible(initialSignature, stepSignature())),
    })
    const data = await session.load(context.value)
    if (revision !== generation) return
    loaded.value = data; drafts.value = Object.fromEntries(Object.entries(data).map(([key, item]) => [key, item.draft]))
  } catch (err) { if (revision === generation && err.name !== 'AbortError') error.value = err.message }
  finally { if (revision === generation) loading.value = false }
}
async function run(operation) {
  if (busy.value || (attempted.value && !recoveryKey.value) || !current.value) return
  operationBusy.value = true
  try { return await session.run(current.value.key, operation, context.value) }
  finally { operationBusy.value = false }
}
async function reloadFailed(key) {
  if (busy.value || recoveryKey.value || !results.value.some(result => result.key === key && !result.ok)) return
  operationBusy.value = true
  const revision = generation
  try {
    const item = await session.reload(key, context.value)
    if (revision !== generation) return
    loaded.value[key] = item; drafts.value[key] = item.draft
    recoveryKey.value = key; recoveryError.value = ''; armed.value = false
  } catch (err) {
    if (revision === generation && err.name !== 'AbortError')
      results.value = results.value.map(result => result.key === key ? { ...result, error: err.message } : result)
  } finally { operationBusy.value = false }
}
async function submit() {
  if (busy.value || error.value || loading.value || recoveryKey.value) return
  if (props.firstStep && (!ready.value || attempted.value)) return
  if (!props.firstStep && !armed.value) { armed.value = true; return }
  saving.value = attempted.value = true
  try {
    finalResult.value = await session.save(drafts.value, context.value, value => { results.value = value })
    if (props.firstStep && finalResult.value.success) emit('completed', finalResult.value)
  }
  catch (err) { if (err.name !== 'AbortError') error.value = err.message }
  finally { saving.value = false }
}
async function restartLocal() {
  if (busy.value || restarted.value || !finalResult.value?.success || !finalResult.value.needsRestart || !props.localRestartId) return
  const revision = generation
  restarting.value = true; restartError.value = ''
  try {
    const result = await host.api('/api/setup/local-restart', { method: 'POST', json: { restartId: props.localRestartId }, signal: controller.signal })
    if (revision !== generation || controller.signal.aborted) return
    if (result.success !== true) throw new Error(result.error || '重启未完成')
    restarted.value = true; restartMessage.value = result.message
    finalResult.value = { ...finalResult.value, restartRequested: true }
  } catch (err) { if (revision === generation && err.name !== 'AbortError') restartError.value = err.message }
  finally { if (revision === generation) restarting.value = false }
}
const close = () => { if (!busy.value) emit('close') }
// 底栏的"确认完成"只在能提交时出现：步骤走完、没有正在重新读取的步骤、也没有读取失败
const canSubmit = computed(() =>
  !loading.value && !error.value && !finalResult.value?.success && !!steps.value.length && index.value === steps.value.length && !recoveryKey.value,
)
const guard = () => !busy.value
function key(event) {
  if (!props.show || event.key !== 'Tab' || !dialog.value) return
  const nodes = [...dialog.value.querySelectorAll('button,input,[tabindex="0"]')].filter(node => !node.disabled && !node.closest('[inert]'))
  if (!nodes.length) { event.preventDefault(); return }
  const first = nodes[0], last = nodes.at(-1)
  if (event.shiftKey && (document.activeElement === first || !dialog.value.contains(document.activeElement))) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && (document.activeElement === last || !dialog.value.contains(document.activeElement))) { event.preventDefault(); first.focus() }
}
watch(() => [props.show, props.serverId], async ([show]) => {
  ++generation; controller?.abort()
  if (show) { await load(); await nextTick(); dialog.value?.focus() }
}, { immediate: true })
function judgeFlowChange() {
  if (!props.show || !session || finalResult.value?.success) return
  // Plugin reconciliation may append newly available steps. That does not
  // invalidate the open session; only removal of a step already loaded here
  // is a real incompatibility.
  const expected = sessionSignature
  if (!expected || stepSetCompatible(expected, stepSignature())) return
  ++generation; controller?.abort(); loading.value = false
  error.value = '插件初始化流程已变化，请重新检查。已提交的设置不会撤销。'
}
watch(stepSignature, () => {
  // The registry is emptied while plugins reload; judge once that window closes.
  if (reconciling()) return
  judgeFlowChange()
})
watch(reconciling, now => { if (!now) judgeFlowChange() })
onMounted(() => { previousFocus = document.activeElement; host.leaveGuards?.add(guard); document.addEventListener('keydown', key) })
onUnmounted(() => { ++generation; controller?.abort(); host.leaveGuards?.delete(guard); document.removeEventListener('keydown', key); previousFocus?.focus?.() })
</script>

<template>
  <Teleport to="#tsweb-overlays">
    <div v-if="show" class="init-mask">
      <div ref="dialog" class="init-modal" role="dialog" aria-modal="true" aria-label="初始化插件设置" tabindex="-1">
        <div class="init-head"><div><h3>{{ firstStep ? '首次设置' : '初始化插件设置' }}</h3>
          <p class="init-sub">服务器：{{ serverName || serverId }}<span v-if="!firstStep && !loading && !error && steps.length && !finalResult?.success" class="init-progress">第 {{ Math.min(index + 1, steps.length) }} / {{ steps.length }} 步</span></p></div>
          <button class="icon-btn" :disabled="busy" @click="close">{{ firstStep ? '稍后设置' : attempted ? '关闭' : '跳过' }}</button></div>
        <div v-if="loading || error" class="init-body" role="status">
          <p v-if="loading">正在读取已注册插件的初始化配置…</p>
          <template v-else><p class="load-error">{{ error }}</p><button class="btn primary" :disabled="busy" @click="load">重新检查</button></template>
        </div>
        <div v-else-if="finalResult?.success" class="init-body" role="status">
          <div class="screen-title">{{ results.length ? '初始化设置已保存' : '初始化检查完成' }}</div>
          <p v-if="restarted" class="screen-note" role="status">{{ restartMessage || '游戏服已重新启动，等待连接恢复。' }}</p>
          <p v-else-if="localRestartId && finalResult.needsRestart" class="screen-note restart-note">部分设置需要重启后生效。可向独立控制台发送保存退出命令，最多等待 120 秒；共享控制台或选世界界面请使用原启动器，面板不会强制结束进程。</p>
          <p v-else-if="localRestartId" class="screen-note">设置已保存，无需重启游戏服。</p>
          <p v-else-if="finalResult.needsRestart" class="screen-note restart-note">部分设置需要重启游戏服后生效，请自行安排重启。</p>
          <ul class="result-list"><li v-for="result in results" :key="result.key">{{ result.label }}：已保存</li></ul>
          <p v-if="restartError" class="load-error" role="alert">{{ restartError }}</p>
          <div class="final-actions">
            <button v-if="localRestartId && finalResult.needsRestart && !restarted" class="btn primary" :disabled="busy" @click="restartLocal">{{ restarting ? '正在保存并重启…' : '一键重启游戏服' }}</button>
            <button class="btn" :class="{ primary: !localRestartId || !finalResult.needsRestart || restarted }" :disabled="busy" @click="emit('completed', finalResult)">{{ localRestartId && finalResult.needsRestart && !restarted ? '稍后重启，完成' : '完成' }}</button>
          </div>
        </div>
        <div v-else class="init-body">
          <p v-if="excluded.length" class="screen-note">当前账号无配置权限，已跳过：{{ excluded.join('、') }}。</p>
          <template v-if="!steps.length"><p>当前没有可用的插件初始化步骤。</p><button class="btn primary" @click="close">关闭</button></template>
          <template v-else>
            <p v-if="recoveryKey" class="screen-note">已重新读取此步骤，请确认选择后再重试。其他已保存步骤不会重复提交。</p>
            <p v-if="recoveryError" role="alert" class="load-error">{{ recoveryError }}</p>
            <div :inert="busy || (attempted && !recoveryKey) ? '' : null">
              <template v-if="current">
                <div class="screen-head">
                  <span v-if="!firstStep" class="screen-step">第 {{ Math.min(index + 1, steps.length) }} 步</span>
                  <div class="screen-title">{{ current.title }}</div>
                </div>
                <component :is="current.component" :key="current.key" v-model="drafts[current.key]" :data="loaded[current.key]?.data"
                  :context="context" :disabled="busy" :run="run" @next="advance" />
              </template>
              <template v-else><div class="screen-title">确认初始化设置</div>
                <p class="screen-note">仅提交以下已安装插件声明的设置；即时操作已在所属步骤明确说明。</p>
                <ul class="result-list"><li v-for="step in steps" :key="step.key">{{ step.title }}</li></ul>
              </template>
            </div>
            <ul v-if="results.length" class="result-list" aria-live="polite"><li v-for="result in results" :key="result.key" :class="{ 'load-error': !result.ok }">
              {{ result.label }}：{{ result.ok ? '已保存' : result.error }}
              <button v-if="!result.ok && steps.find(step => step.key === result.key)?.load" class="btn ghost reload-step" :disabled="busy || !!recoveryKey" @click="firstStep ? load() : reloadFailed(result.key)">重新读取并确认</button>
            </li></ul>
            <p v-if="!firstStep && attempted && !saving && !recoveryKey" class="screen-note">部分设置未保存，重试只提交失败项；配置冲突时可单独重新读取并确认。</p>
          </template>
        </div>
        <!-- 成功屏自己带「完成 / 一键重启」按钮，底栏此时没有可做的事：整条收起，别留一条空栏 -->
        <div v-if="firstStep && !loading && !error && current && !attempted" class="init-foot">
          <button class="btn ghost" :disabled="busy" @click="emit('skip')">保留原设置，不再提示</button>
          <button class="btn primary" :disabled="busy || !ready" @click="submit">保存并继续</button>
        </div>
        <div v-else-if="!firstStep && !finalResult?.success" class="init-foot">
          <button v-if="index > 0 && !error" class="btn ghost" :disabled="busy || attempted" @click="previous">上一步</button>
          <span v-else class="init-foot-note">{{ loading ? '正在读取配置…' : error ? '读取失败' : steps.length ? '按步骤逐项确认' : '' }}</span>
          <button v-if="canSubmit" class="vote-card done-card" :disabled="busy" @click="submit">
            <svg class="card-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l3 3 5-6"/></svg>
            <span class="card-title">{{ saving ? '提交中…' : armed ? (attempted ? '再次点击确认重试' : '再次点击确认完成') : attempted ? '重试失败项' : '确认完成初始化' }}</span>
            <span class="card-desc">将以上选择应用到服务器</span>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.login-option { display: flex; align-items: flex-start; gap: 10px; padding: 4px 0 8px; cursor: pointer; }
.login-option input { margin: 4px 0 0; accent-color: var(--accent-primary); flex-shrink: 0; }
.login-option strong { display: block; color: var(--text-primary); font-size: .86rem; }
.login-option small { display: block; color: var(--text-muted); font-size: .76rem; line-height: 1.6; margin-top: 4px; }
.load-error, .perm-msg { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--danger); }
.result-list { padding-left: 20px; font-size: .82rem; line-height: 1.8; overflow-wrap: anywhere; }
.final-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 20px; }
.final-actions .btn:disabled { opacity: .45; cursor: not-allowed; }
.restart-note { margin: 16px 0; color: var(--warn); line-height: 1.6; }
.done-card { width: 100%; font: inherit; }
.init-modal:focus { outline: none; }
.vote-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.vote-card:disabled { opacity: .6; cursor: wait; }
.init-mask {
  position: fixed; inset: 0;
  background: rgba(10, 12, 22, 0.66);
  backdrop-filter: blur(22px) saturate(1.15);
  -webkit-backdrop-filter: blur(22px) saturate(1.15);
  z-index: 9000;
  display: flex; align-items: center; justify-content: center;
  padding: 24px;
}
.init-modal {
  width: 560px; max-width: calc(100vw - 48px);
  max-height: calc(100vh - 96px);
  background: var(--bg-card);
  border: 1px solid var(--border-light);
  border-radius: 18px;
  box-shadow: 0 30px 90px rgba(0, 0, 0, 0.6);
  display: flex; flex-direction: column;
  overflow: hidden;
}

.init-head {
  display: flex; align-items: flex-start; justify-content: space-between;
  padding: 20px 24px 12px;
  border-bottom: 1px solid var(--border-color);
}
.init-head h3 { margin: 0; font-size: 1.15rem; color: var(--text-primary); }
.init-sub { margin: 5px 0 0; font-size: .78rem; color: var(--text-muted); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.init-progress {
  display: inline-flex; align-items: center; height: 18px; padding: 0 7px; border-radius: 9px;
  background: color-mix(in srgb, var(--accent-primary, var(--accent)) 14%, transparent);
  color: var(--accent-primary, var(--accent)); font-size: .7rem; font-weight: 500;
}
/* 动作区固定在底栏：左"上一步"、右"确认完成"，不再随步骤内容上下漂移 */
.init-foot-note { font-size: .76rem; color: var(--text-muted); }
.init-foot .done-card {
  width: auto; max-width: 320px; min-width: 0;
  flex-direction: row; align-items: center; gap: 9px;
  padding: 9px 16px; border-radius: 11px;
  background: color-mix(in srgb, var(--accent-primary, var(--accent)) 16%, var(--bg-tertiary));
  border-color: var(--accent-primary, var(--accent));
}
.init-foot .done-card .card-icon { width: 20px; height: 20px; flex: none; }
.init-foot .done-card .card-title { font-size: .85rem; font-weight: 600; }
.init-foot .done-card .card-desc { font-size: .68rem; opacity: .78; }
.screen-head { display: flex; align-items: center; gap: 9px; margin-bottom: 12px; flex-wrap: wrap; }
.screen-step {
  display: inline-flex; align-items: center; height: 19px; padding: 0 8px; border-radius: 9px;
  background: color-mix(in srgb, var(--accent-primary, var(--accent)) 13%, transparent);
  color: var(--accent-primary, var(--accent)); font-size: .7rem; font-weight: 500;
}
.screen-head .screen-title { margin-bottom: 0; }
.icon-btn {
  border: 1px solid var(--border-color); background: var(--bg-tertiary); color: var(--text-muted);
  font-size: .82rem; padding: 6px 16px; border-radius: 8px; cursor: pointer;
  transition: all .18s ease; flex-shrink: 0;
}
.icon-btn:hover { color: var(--text-primary); border-color: var(--border-light); }

.init-body { flex: 1; overflow-y: auto; padding: 20px 24px 24px; }
.screen-title { font-size: 1.08rem; font-weight: 700; color: var(--text-primary); }
.vote-hint { font-size: .76rem; color: var(--text-muted); margin: 6px 0 18px; }
.screen-note { font-size: .8rem; color: var(--text-muted); margin-bottom: 8px; }

.vote-list { display: flex; flex-direction: column; gap: 12px; }

/* 投票卡片（两段式：单击选中变蓝实底，再点一次确认进入下一步） */
.vote-card {
  position: relative;
  display: flex; flex-direction: column; gap: 5px;
  padding: 16px 18px;
  background: var(--bg-tertiary);
  border: 1.5px solid var(--border-color);
  border-radius: 14px;
  cursor: pointer;
  user-select: none;
  transition: transform .16s ease, border-color .16s ease, box-shadow .16s ease, background .16s ease, color .16s ease;
  text-align: left;
}
.vote-card:hover {
  transform: translateY(-1px);
  border-color: var(--border-light);
}
/* 选中态：项目主题色描边 + 淡背景（不变蓝/不变白字），带轻量弹跳动画 */
.vote-card.picked {
  border-color: var(--accent-primary);
  background: color-mix(in srgb, var(--accent-primary) 9%, var(--bg-tertiary));
  box-shadow: 0 0 0 1.5px var(--accent-primary), 0 8px 24px rgba(99, 102, 241, .14);
  animation: cardPop .25s ease;
}
@keyframes cardPop {
  0% { transform: scale(.985); }
  55% { transform: scale(1.012); }
  100% { transform: scale(1); }
}
.vote-card.danger:not(.picked) {
  border-color: rgba(239, 68, 68, .65);
  background: color-mix(in srgb, rgba(239, 68, 68, .07), var(--bg-tertiary));
}
.vote-card.danger.picked {
  border-color: #ef4444;
  background: color-mix(in srgb, rgba(239, 68, 68, .13), var(--bg-tertiary));
  box-shadow: 0 0 0 1.5px #ef4444, 0 8px 24px rgba(239, 68, 68, .15);
  animation: cardPop .25s ease;
}
.card-icon { width: 26px; height: 26px; color: var(--accent-primary); margin-bottom: 4px; }
.card-title {
  font-size: .98rem; font-weight: 700; color: var(--text-primary);
  display: flex; align-items: center; gap: 8px;
  padding-right: 4px;
}
.card-desc { font-size: .82rem; color: var(--text-muted); line-height: 1.6; }
.card-subs { margin: 2px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
.card-subs li {
  font-size: .78rem; color: var(--text-secondary, var(--text-muted));
  padding-left: 16px; position: relative; line-height: 1.5;
}
.card-subs li::before {
  content: ''; position: absolute; left: 2px; top: 8px;
  width: 5px; height: 5px; border-radius: 50%;
  background: var(--accent-primary); opacity: .75;
}
.card-state { font-size: .76rem; color: var(--accent-primary); }

/* 选中确认徽标（仅屏 1 玩家群体卡使用，投票同款 confirm-hint：再点一次确认） */
.confirm-hint {
  align-self: flex-start;
  color: #2563eb;
  font-size: .72rem;
  font-weight: 800;
  background: rgba(59, 130, 246, 0.12);
  border: 1px solid rgba(59, 130, 246, 0.35);
  padding: 3px 10px;
  border-radius: 6px;
  white-space: nowrap;
  animation: cdTick .3s ease;
  margin-top: 2px;
}
@keyframes cdTick {
  0% { transform: scale(.8); opacity: 0; }
  100% { transform: scale(1); opacity: 1; }
}

/* 红色动态「危险」徽标（仅红框选项被选中时，出现在标题右侧） */
.danger-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #ef4444;
  font-size: .72rem;
  font-weight: 800;
  background: rgba(239, 68, 68, .1);
  border: 1.5px solid rgba(239, 68, 68, .55);
  padding: 1px 10px;
  border-radius: 999px;
  white-space: nowrap;
  animation: dangerBlink 1.1s ease-in-out infinite, badgeIn .38s cubic-bezier(0.34, 1.56, 0.64, 1) both;
  flex-shrink: 0;
}
.danger-pulse {
  width: 7px; height: 7px;
  border-radius: 50%;
  background: #ef4444;
  box-shadow: 0 0 0 0 rgba(239, 68, 68, .6);
  animation: dangerPulse 1.1s ease-in-out infinite;
  flex-shrink: 0;
}
@keyframes badgeIn {
  0% { opacity: 0; transform: translateX(-6px) scale(.7); }
  100% { opacity: 1; transform: translateX(0) scale(1); }
}
@keyframes dangerPulse {
  0% { box-shadow: 0 0 0 0 rgba(239, 68, 68, .55); }
  70% { box-shadow: 0 0 0 6px rgba(239, 68, 68, 0); }
  100% { box-shadow: 0 0 0 0 rgba(239, 68, 68, 0); }
}
@keyframes dangerBlink {
  0%, 100% { border-color: rgba(239, 68, 68, .55); background: rgba(239, 68, 68, .1); }
  50% { border-color: rgba(239, 68, 68, 1); background: rgba(239, 68, 68, .22); }
}

/* 关键文本标红：v-html 注入的内容不受 scoped 约束，需 :deep() 才能命中；
   仅在该危险选项被选中（hl-on）时，描述内 .hl 词条标红加粗，带扫光进场动画 */
.card-desc :deep(.hl) { color: inherit; font-weight: inherit; }
.vote-card.hl-on .card-desc :deep(.hl) {
  color: #dc2626;
  font-weight: 800;
  text-decoration: underline;
  text-decoration-color: rgba(220, 38, 38, .45);
  text-underline-offset: 3px;
  animation: hlIn .5s ease both;
  position: relative;
}
@keyframes hlIn {
  0% { opacity: .4; text-shadow: 0 0 0 transparent; }
  45% { color: #ef4444; text-shadow: 0 0 14px rgba(239, 68, 68, .8); }
  70% { text-shadow: 0 0 0 transparent; }
  100% { opacity: 1; }
}

/* 徽标 */
.mini-badge {
  align-self: flex-start;
  font-size: .64rem; font-weight: 800; letter-spacing: .04em;
  padding: 2px 9px; border-radius: 999px; line-height: 1.6;
}
.mini-badge.green { background: rgba(34, 197, 94, .15); color: #4ade80; border: 1px solid rgba(34, 197, 94, .35); }
.mini-badge.gray { background: rgba(148, 163, 184, .15); color: #94a3b8; border: 1px solid rgba(148, 163, 184, .3); }
.mini-badge.flow {
  color: #fff;
  background: linear-gradient(90deg, #4f46e5, #7c3aed, #d946ef, #f472b6, #f59e0b, #4f46e5);
  background-size: 300% 100%;
  animation: flow 3.2s linear infinite;
  border: none;
}
@keyframes flow {
  0% { background-position: 0% 50%; }
  100% { background-position: 300% 50%; }
}
.mini-tag {
  font-size: .62rem; font-weight: 700;
  padding: 1px 8px; border-radius: 999px;
  background: var(--border-color); color: var(--text-muted);
  white-space: nowrap;
}
.mini-tag.ok { background: rgba(34, 197, 94, .15); color: #4ade80; }

/* 快速权限 */
.perm-card {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  cursor: default;
}
.perm-card:hover { transform: none; border-color: var(--border-color); }
.perm-card.done { border-color: rgba(34, 197, 94, .55); }
.perm-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.perm-msg { font-size: .8rem; color: var(--text-muted); }
.perm-add-btn {
  flex-shrink: 0;
  border: none;
  border-radius: 10px;
  cursor: pointer;
  font-size: .86rem;
  font-weight: 700;
  padding: 9px 22px;
  color: #fff;
  background: linear-gradient(135deg, var(--accent-primary), #4f46e5);
  box-shadow: 0 2px 10px rgba(99, 102, 241, .3);
  transition: opacity .18s ease, transform .12s ease;
  white-space: nowrap;
}
.perm-add-btn:hover:not(:disabled) { opacity: .9; transform: translateY(-1px); }
.perm-add-btn:active:not(:disabled) { transform: translateY(0); }
.perm-add-btn:disabled { cursor: not-allowed; opacity: .55; box-shadow: none; }
.perm-add-btn.done {
  background: rgba(34, 197, 94, .14);
  color: #4ade80;
  box-shadow: none;
}

/* 完成卡 */
.done-card {
  margin-top: 6px;
  border-style: dashed;
  border-color: var(--border-light);
  cursor: pointer;
}
.done-card.picked { border-style: solid; }
.done-card .card-title { padding-right: 0; }

/* 底部动作栏：左"上一步"，右"确认完成" */
.init-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  flex: none; min-height: 58px;
  padding: 9px 24px;
  border-top: 1px solid var(--border-color);
  background: var(--bg-card);
}
.btn {
  border: none; border-radius: 9px; cursor: pointer;
  padding: 8px 18px; font-size: .86rem; font-weight: 600;
  transition: all .18s ease;
}
.btn.ghost { background: transparent; border: 1px solid var(--border-color); color: var(--text-muted); }
.btn.ghost:hover { border-color: var(--accent-primary); color: var(--accent-primary); background: rgba(99, 102, 241, .05); }
.btn.ghost:disabled, .btn.primary:disabled { opacity: .45; cursor: not-allowed; }
.btn.primary {
  background: linear-gradient(135deg, var(--accent-primary), #4f46e5); color: #fff;
  box-shadow: 0 2px 8px rgba(99, 102, 241, .3);
}

/* 跳过权限确认 */
.confirm-mask {
  position: fixed; inset: 0; z-index: 9600;
  background: rgba(8, 10, 18, .6);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  display: flex; align-items: center; justify-content: center;
  padding: 24px;
}
.confirm-box {
  width: 430px; max-width: 100%;
  background: var(--bg-card);
  border: 1px solid var(--border-light);
  border-radius: 16px;
  padding: 24px;
  box-shadow: 0 24px 70px rgba(0, 0, 0, .5);
}
.confirm-title { font-size: 1rem; font-weight: 700; color: var(--text-primary); margin-bottom: 10px; }
.confirm-text {
  font-size: .86rem; color: var(--text-muted); line-height: 1.7;
  margin: 0 0 20px;
}
.confirm-actions { display: flex; justify-content: flex-end; gap: 10px; }
</style>
