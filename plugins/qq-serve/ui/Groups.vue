<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useHost } from '@tsweb/client'
import './groups.css'

const host = useHost()
const snapshot = ref(null), loading = ref(false), busy = ref(false), error = ref(''), notice = ref('')
const page = ref('groups'), search = ref(''), query = ref(''), deleting = ref(null), updatedAt = ref(0)
const mode = computed(() => snapshot.value?.mode || '')
const modeNames = { official: '仅官方机器人', onebot: 'OneBot 模式', hybrid: '混合模式' }
const official = computed(() => mode.value === 'official')
const groups = computed(() => (snapshot.value?.groups || []).filter(row => official.value || !query.value || row.id === query.value))
const mappings = computed(() => snapshot.value?.mappings || [])
let alive = true, suspended = false, timer, controller, mutation, epoch = 0
const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
const time = value => value ? new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '尚无记录'

function schedule() {
  clearTimeout(timer)
  if (alive && !suspended && host.state.token && visible()) timer = setTimeout(() => { void load() }, 2000)
}
async function load(force = false) {
  if (!alive || !host.state.token || suspended || busy.value || (!force && !visible())) return
  clearTimeout(timer); controller?.abort()
  const current = ++epoch, token = host.state.token, pending = new AbortController()
  controller = pending; loading.value = true
  try {
    const value = await host.api(force ? '/api/qq-serve/groups/refresh' : '/api/qq-serve/groups', {
      signal: pending.signal, ...(force ? { method: 'POST', json: {} } : {}),
    })
    if (!alive || current !== epoch || token !== host.state.token || pending.signal.aborted) return
    snapshot.value = value; updatedAt.value = Date.now(); error.value = ''
  } catch (cause) {
    if (alive && current === epoch && token === host.state.token && !pending.signal.aborted) {
      error.value = cause.message || '读取群列表失败，请重试'
      if ([401, 403].includes(cause.status)) { suspended = true; snapshot.value = null; deleting.value = null; updatedAt.value = 0 }
    }
  } finally {
    if (current === epoch) { loading.value = false; controller = null; schedule() }
  }
}
async function post(url, json) {
  if (busy.value) return false
  clearTimeout(timer); controller?.abort(); ++epoch; loading.value = false
  const token = host.state.token, pending = new AbortController()
  mutation = pending; busy.value = true; error.value = ''; notice.value = ''
  try {
    const result = await host.api(url, { method: 'POST', json, signal: pending.signal })
    if (!alive || pending.signal.aborted || token !== host.state.token) return false
    snapshot.value = result; updatedAt.value = Date.now(); return true
  } catch (cause) {
    if (alive && !pending.signal.aborted && token === host.state.token) {
      error.value = cause.message || '保存失败，请重试'
      if ([401, 403].includes(cause.status)) { suspended = true; snapshot.value = null; deleting.value = null; updatedAt.value = 0 }
    }
    return false
  } finally {
    if (mutation === pending) { mutation = null; busy.value = false; schedule() }
  }
}
async function toggle(row) {
  const changed = await post('/api/qq-serve/groups/enabled', { mode: mode.value, id: row.id, enabled: !row.enabled })
  if (changed) notice.value = row.enabled ? '该群已停用业务。' : mode.value === 'hybrid' && !row.mappings?.some(item => item.confirmed)
    ? '已保存启用设置，系统自动完成映射后生效，无需手工填写或确认映射。' : '该群已启用。'
}
async function remove() {
  const target = deleting.value
  if (!target) return
  const ok = await post('/api/qq-serve/groups/mappings/delete', target === 'all' ? { all: true } : { id: target })
  if (ok) { deleting.value = null; notice.value = '映射、候选及旧观测已清除。群号启用设置保留，等待新的有效消息自动关联。' }
}
function lookup() { query.value = search.value.trim() }
function onVisibility() {
  clearTimeout(timer)
  if (visible()) void load()
  else { controller?.abort(); ++epoch; loading.value = false }
}
watch(() => host.state.token, () => {
  controller?.abort(); mutation?.abort(); clearTimeout(timer); ++epoch
  suspended = false; mutation = null; busy.value = false; loading.value = false; snapshot.value = null; deleting.value = null; notice.value = ''; error.value = ''; updatedAt.value = 0
  void load()
})
onMounted(() => { document.addEventListener('visibilitychange', onVisibility); void load() })
onUnmounted(() => {
  alive = false; ++epoch; clearTimeout(timer); controller?.abort(); mutation?.abort()
  document.removeEventListener('visibilitychange', onVisibility)
  snapshot.value = null
})
</script>

<template>
  <div class="qg-workspace" data-testid="group-management">
    <header class="qg-heading">
      <div><h2>群管理 <span class="qs-tag">{{ modeNames[mode] || '读取当前模式…' }}</span></h2><p class="qs-hint">跟随当前运行模式显示，运行模式仍在「渠道配置」中设置。</p></div>
      <button type="button" :disabled="loading || busy || suspended" data-testid="groups-refresh" @click="load(true)">{{ loading ? '正在刷新…' : '刷新群列表' }}</button>
    </header>
    <nav class="qg-tabs" role="tablist" aria-label="群管理">
      <button type="button" id="qg-enabled-tab" role="tab" aria-controls="qg-enabled" :aria-selected="page === 'groups'" @click="page = 'groups'">生效群</button>
      <button type="button" id="qg-mapping-tab" role="tab" aria-controls="qg-mapping" :aria-selected="page === 'mappings'" @click="page = 'mappings'">自动映射</button>
    </nav>
    <p v-if="error" class="qs-warn" role="alert">{{ error }}</p>
    <p v-if="notice" class="qs-flash" role="status">{{ notice }}</p>
    <section v-show="page === 'groups'" id="qg-enabled" role="tabpanel" aria-labelledby="qg-enabled-tab">
      <p class="qg-guidance">{{ official ? '查看群信息辨认目标群，然后直接启用；无需填写 QQ 群号或映射。' : mode === 'hybrid' ? '按 QQ 群号找到群并启用；官方映射由系统自动建立，关联完成后生效，OneBot 不重复回复。' : '按 QQ 群号找到群并启用；群号和成员 QQ 来自 OneBot，不需要官方映射。' }}</p>
      <form v-if="mode && !official" class="qg-search" @submit.prevent="lookup">
        <label for="qg-query">QQ 群号</label><input id="qg-query" v-model="search" inputmode="numeric" maxlength="15" placeholder="输入 QQ 群号" @input="!search && (query = '')" />
        <button type="submit" data-testid="groups-search">查找群</button><span class="qs-hint">从 OneBot 已加入和记录的群中查找</span>
      </form>
      <p v-if="!official && snapshot?.syncError" class="qs-warn" role="status">{{ snapshot.syncError }}</p>
      <p v-if="official" class="qs-hint">群消息每 2 秒自动更新，仅保留最近 10 分钟的预览。群名、人数按平台接口权限显示；群主仅在取得明确角色与昵称时展示。</p>
      <div class="qs-panel qg-list" :aria-busy="loading && !snapshot">
        <article v-for="row in groups" :key="row.id" class="qg-row" :data-group="row.id">
          <div class="qg-profile">
            <h3>{{ row.name || (official ? '未命名官方群' : '未取得群名') }} <span v-if="!row.joined" class="qs-warn">已退出</span></h3>
            <code>{{ row.id }}</code>
            <div class="qg-meta"><span>人数：{{ row.count ?? '未取得' }}</span><template v-if="official"><span>群主：{{ row.owner || '尚未取得' }}{{ row.owner ? '（来自群主消息）' : '' }}</span><span>记录入群：{{ time(row.joinedAt || row.firstSeenAt) }}</span></template></div>
            <p v-if="official && row.memo" class="qs-hint">{{ row.memo }}</p>
            <p v-if="official && row.infoState === 'denied'" class="qs-hint">当前机器人未取得群资料接口权限，仍可用消息辨认并启用。</p>
            <p v-else-if="official && row.infoState === 'error'" class="qs-hint">群资料暂时获取失败，已保留上次成功取得的信息。</p>
            <div v-if="official" class="qg-message">
              <span class="qs-hint">机器人最近实际收到的消息<span v-if="row.preview"> · {{ time(row.preview.at) }}<template v-if="row.preview.author"> · {{ row.preview.author }}</template></span></span>
              <p v-if="row.preview">{{ row.preview.text }}</p><p v-else>近 10 分钟暂无消息。可在目标群 @机器人 发一条你认得的消息。</p>
            </div>
          </div>
          <div class="qg-state">
            <strong :class="row.enabled && row.joined ? 'qs-flash' : 'qs-muted'">{{ !row.joined ? '已退出该群' : row.enabled ? mode === 'hybrid' && !row.mappings?.some(item => item.confirmed) ? '已启用 · 等待自动映射' : '已启用' : '未启用' }}</strong>
            <small v-if="mode === 'hybrid'">{{ row.mappings?.some(item => item.confirmed) ? '官方自动映射已确认' : row.mappings?.length ? `自动关联中 ${row.mappings[0].confirmations}/${row.mappings[0].required || 5}` : '等待双端有效消息自动关联' }}</small>
            <small v-else>{{ official ? '无需 QQ 群号或群映射' : 'OneBot 处理业务' }}</small>
          </div>
          <button type="button" :disabled="busy || (!row.joined && !row.enabled)" :class="{ primary: !row.enabled }" :aria-label="`${row.enabled ? '停用' : '启用'}群 ${row.id}`" @click="toggle(row)">{{ row.enabled ? '停用' : '启用' }}</button>
        </article>
        <p v-if="!groups.length" class="qg-empty">{{ !snapshot ? '正在读取群列表…' : query && !official ? '没有找到这个群号。请确认机器人已加入目标群，然后刷新群列表。' : official ? '尚未记录官方群。收到入群事件或群消息后会自动出现在这里。' : '暂无群记录，请检查 OneBot 连接并刷新群列表。' }}</p>
      </div>
      <p class="qs-hint qg-footnote">{{ official ? '只展示服务实际记录的群；未记录的历史群需收到新事件后出现。这里的消息是机器人最近收到的内容，不等于全群最后一条消息。' : 'OneBot 与混合模式共用 QQ 群号启用列表。新发现的群默认停用；停用业务不会阻止系统学习群映射。' }}</p>
    </section>
    <section v-show="page === 'mappings'" id="qg-mapping" role="tabpanel" aria-labelledby="qg-mapping-tab">
      <div class="qg-heading"><div><h2>系统自动建立的群映射</h2><p class="qs-hint">无需填写、编辑或人工确认。关系有误时可删除，让系统用后续新消息重新识别。</p></div><button type="button" :disabled="busy || !mappings.length" @click="deleting = 'all'">清空映射列表</button></div>
      <div v-if="deleting" class="qg-confirm" role="group" aria-label="确认删除映射">
        <h3>{{ deleting === 'all' ? '清空全部自动映射？' : '删除这条自动映射？' }}</h3><p>同时清除候选与旧观测，不会从缓存立即恢复。群号启用设置保留；混合模式的业务等待新的消息重新关联后恢复。</p>
        <div class="qg-actions"><button type="button" :disabled="busy" @click="deleting = null">取消</button><button type="button" class="danger" :disabled="busy" data-testid="mapping-delete-confirm" @click="remove">确认删除</button></div>
      </div>
      <div class="qs-panel qg-list">
        <article v-for="row in mappings" :key="row.groupOpenid" class="qg-row qg-map-row" :data-mapping="row.groupOpenid">
          <div class="qg-profile"><code>{{ row.groupOpenid }}</code><div>→ QQ 群 {{ row.groupId }}</div></div><div class="qg-state"><strong :class="row.confirmed ? 'qs-flash' : 'qs-warn'">{{ row.confirmed ? '自动确认' : `自动关联中 ${row.confirmations}/${row.required || 5}` }}</strong><small>{{ row.confirmed ? time(row.at) : '未确认候选只保留在本次进程' }}</small></div><button type="button" :disabled="busy" :aria-label="'删除映射 ' + row.groupOpenid" @click="deleting = row.groupOpenid">删除</button>
        </article><p v-if="!mappings.length" class="qg-empty">暂无映射记录。混合模式下会根据新的双端消息自动建立。</p>
      </div>
    </section>
    <p v-if="updatedAt" class="qs-hint qg-updated">最近更新 {{ time(updatedAt) }} · 页面可见时每 2 秒刷新</p>
  </div>
</template>
