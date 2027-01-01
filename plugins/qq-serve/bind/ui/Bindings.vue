<script setup>
import { ref, computed, watch } from 'vue'
import { useHost, useResource, rows, UiResource, UiPager, UiModal } from '@tsweb/client'
import Settings from './Settings.vue'
import RecordEditor from './RecordEditor.vue'
defineProps({ embedded: Boolean })
const emit = defineEmits(['summary'])
const host = useHost(), keyword = ref(''), status = ref(''), page = ref(1)
const draft = ref(null), config = ref(null), audit = ref(null), detail = ref(null), message = ref(''), busy = ref(false)
const editing = ref(null)
const { data, loading, error, refresh } = useResource(signal => host.api('/api/qq-bind/list?' + new URLSearchParams({ keyword: keyword.value, status: status.value, page: page.value, pageSize: 20 }), { signal }))
const bindings = computed(() => rows(data.value, 'rows', 'users', 'entries', 'bindings'))
watch(() => data.value?.summary, value => emit('summary', value || null))
watch(page, refresh)
function search() { if (page.value !== 1) page.value = 1; else refresh() }
const openid = row => (row.identity || row.identityFields)?.subject || ''
const stateLabel = row => row.identity ? row.qq ? '已补全' : '仅 OpenID' : row.identityFields ? '官方身份不完整' : row.qq ? '仅 QQ' : '未关联身份'
async function edited(result) {
  editing.value = null; detail.value = null
  message.value = result.snapshot?.ok === false ? '记录已保存，部分游戏服待同步' : '记录已保存'
  await refresh()
}
async function copy(value) {
  try { await navigator.clipboard.writeText(value); message.value = 'OpenID 已复制' }
  catch { message.value = '复制失败，请在详情中选择并复制 OpenID。' }
}
async function save() {
  busy.value = true
  try {
    await host.api('/api/qq-bind/' + (draft.value.existing ? 'rebind' : 'bind'), { method: 'POST', json: draft.value })
    draft.value = null; await refresh()
  } catch (err) { message.value = err.message }
  finally { busy.value = false }
}
async function unbind(row) {
  if (!confirm(`解除 ${row.username || row.player} 的绑定？`)) return
  try { await host.api('/api/qq-bind/unbind', { method: 'POST', json: { username: row.username || row.player, qq: row.qq } }); await refresh() }
  catch (err) { message.value = err.message }
}
async function loadConfig() {
  try { config.value = (await host.api('/api/qq-bind/config')).config } catch (err) { message.value = err.message }
}
/** 审计流水：后端返回 { rows: [...] }，每行含 t/actor/adapter/action + 任意明细字段 */
async function logs() {
  try {
    const result = await host.api('/api/qq-bind/audit')
    audit.value = Array.isArray(result?.rows) ? result.rows : []
  } catch (err) { message.value = err.message }
}
/** 明细：把 t/actor/adapter/action 之外的非空字段拼成 key=value，避免一律 JSON 打印 */
function details(entry) {
  return Object.entries(entry || {})
    .filter(([key, value]) => !['t', 'actor', 'adapter', 'action'].includes(key) && value !== '' && value != null)
    .map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`)
    .join(' · ')
}
const time = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—'
async function playtime() {
  try {
    const result = await host.api('/api/qq-bind/playtime-refresh', { method: 'POST', json: {} })
    message.value = `已刷新 ${result?.refreshed ?? 0} 名玩家的游戏时长`
  } catch (err) {
    // online-stats 未安装时后端给 501 + missingPlugin，原样说明原因，不假装成功
    message.value = err.message
  }
}
async function nicknames() {
  try { await host.api('/api/qq-bind/nickname-refresh', { method: 'POST' }); message.value = '已开始获取昵称'; await refresh() }
  catch (err) { message.value = err.message }
}
</script>
<template>
  <div class="qb-page" :class="{ embedded }">
    <h1 v-if="!embedded">QQ 绑定台账</h1>
    <section class="qb-panel">
      <header class="qb-heading"><div><h2>绑定台账</h2><p>角色与身份统一记录，可按 OpenID 精确检索。</p></div><button class="primary" @click="draft = { username: '', qq: '', serverId: host.state.serverId }; message = ''">新增绑定</button></header>
      <form class="qb-toolbar" @submit.prevent="search"><input v-model="keyword" placeholder="搜索角色 / QQ / 昵称 / OpenID" aria-label="搜索绑定" /><select v-model="status" aria-label="身份状态" @change="search"><option value="">全部身份</option><option value="complete">已补全</option><option value="official">仅 OpenID</option><option value="qq">仅 QQ</option><option value="empty">未关联身份</option></select><button>搜索</button></form>
      <p v-if="message" class="qb-notice" role="status">{{ message }}</p>
      <UiResource :loading="loading" :error="error" @retry="refresh">
        <div class="qb-table-wrap"><table class="qb-table"><thead><tr><th>角色 / QQ 昵称</th><th>QQ 号</th><th>官方 OpenID</th><th>身份状态</th><th>操作</th></tr></thead><tbody>
          <tr v-for="row in bindings" :key="row.username || row.player">
            <td><strong>{{ row.username || row.player }}</strong><small>{{ row.nickname || '未提供昵称' }}</small></td>
            <td class="qb-mono">{{ row.qq || '—' }}</td>
            <td><div v-if="openid(row)" class="qb-openid"><code :title="openid(row)">{{ openid(row) }}</code><button type="button" :aria-label="'复制 ' + (row.username || row.player) + ' 的 OpenID'" @click="copy(openid(row))">复制</button></div><span v-else class="qb-muted">未关联</span></td>
            <td><span class="qb-badge" :class="{ complete: row.identity && row.qq }">{{ stateLabel(row) }}</span></td>
            <td><div class="qb-actions"><button @click="detail = row">详情</button><button @click="editing = row.username || row.player; message = ''">编辑</button><button class="danger" @click="unbind(row)">解绑</button></div></td>
          </tr><tr v-if="!bindings.length && !loading"><td colspan="5" class="qb-empty">暂无符合条件的绑定记录</td></tr>
        </tbody></table></div>
        <footer class="qb-footer"><span>共 {{ data?.total || 0 }} 条记录</span><UiPager v-model:page="page" :total="Number(data?.total || 0)" /></footer>
      </UiResource>
      <div class="qb-tools"><button @click="nicknames">获取昵称</button><button @click="playtime">刷新游戏时长</button><button @click="logs">审计记录</button><button @click="loadConfig">绑定规则</button></div>
    </section>
    <UiModal v-if="detail" title="绑定详情" @close="detail = null"><dl class="qb-details"><dt>角色</dt><dd>{{ detail.username || detail.player }}</dd><dt>QQ 号</dt><dd>{{ detail.qq || '未提供' }}</dd><dt>QQ 昵称</dt><dd>{{ detail.nickname || '未提供' }}</dd><dt>官方 OpenID</dt><dd>{{ openid(detail) || '未关联' }} <button v-if="openid(detail)" @click="copy(openid(detail))">复制</button></dd><dt>官方 AppID</dt><dd>{{ (detail.identity || detail.identityFields)?.appId || '—' }}</dd><dt>绑定来源</dt><dd>{{ detail.source || '—' }}</dd><dt>绑定时间</dt><dd>{{ detail.boundAt || '—' }}</dd><dt>更新时间</dt><dd>{{ detail.updatedAt || '—' }}</dd></dl><button @click="editing = detail.username || detail.player; detail = null">编辑此记录</button><p v-if="message" role="status">{{ message }}</p></UiModal>
    <RecordEditor v-if="editing" :key="editing" :username="editing" @close="editing = null" @saved="edited" />
    <UiModal v-if="draft" title="QQ 绑定" @close="draft = null"><form @submit.prevent="save"><label>玩家名<input v-model="draft.username" :disabled="draft.existing" required /></label><label>QQ 号<input v-model="draft.qq" inputmode="numeric" pattern="[0-9]{5,15}" required /></label><p class="error">{{ message }}</p><button :disabled="busy">保存</button></form></UiModal>
    <UiModal v-if="config" title="QQ 绑定规则" @close="config = null"><Settings :config="config" @saved="config = null; message = '绑定规则已保存'" /></UiModal>
    <UiModal v-if="audit" title="审计记录" @close="audit = null">
      <div class="qb-audit">
        <table class="qb-table qb-audit-table">
          <thead><tr><th>时间</th><th>动作</th><th>操作人</th><th>明细</th></tr></thead>
          <tbody>
            <tr v-for="(entry, index) in audit" :key="index">
              <td class="qb-mono">{{ time(entry.t) }}</td>
              <td><code>{{ entry.action }}</code></td>
              <td>{{ entry.actor || '—' }}<small v-if="entry.adapter">{{ entry.adapter }}</small></td>
              <td class="qb-audit-detail">{{ details(entry) || '—' }}</td>
            </tr>
            <tr v-if="!audit.length"><td colspan="4" class="qb-empty">暂无审计记录</td></tr>
          </tbody>
        </table>
      </div>
    </UiModal>
  </div>
</template>
<style scoped>
.qb-page{color:var(--text);min-width:0}.qb-page:not(.embedded){padding:24px}.qb-panel{background:var(--surface-solid);border:1px solid var(--border);border-radius:10px;overflow:hidden}.qb-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:19px 20px;border-bottom:1px solid var(--border-light)}.qb-heading h2{margin:0;font-size:14px}.qb-heading p{font-size:12px;color:var(--muted);margin:7px 0 0}.qb-heading button{white-space:nowrap}.qb-page button{font-size:12px;padding:7px 11px}.qb-toolbar{display:flex;gap:8px;padding:17px 20px;margin:0}.qb-toolbar input,.qb-toolbar select{min-width:0;border:1px solid var(--border);background:var(--input);color:var(--text);padding:9px 11px;border-radius:6px;font-size:12px}.qb-toolbar input{flex:1}.qb-table-wrap{overflow-x:auto}.qb-page .qb-table{border-collapse:collapse;table-layout:fixed;width:100%;min-width:640px;font-size:12.5px}.qb-page .qb-table th,.qb-page .qb-table td{text-align:left;border-bottom:1px solid var(--border-light);padding:12px 14px;vertical-align:middle}.qb-page .qb-table th{background:var(--input);font-weight:600;color:var(--subtle);font-size:11px;white-space:nowrap}.qb-page .qb-table tbody tr{transition:background .18s}.qb-page .qb-table tbody tr:hover{background:color-mix(in srgb,var(--accent) 9%,transparent)}.qb-page .qb-table tbody tr:last-child td{border-bottom:0}.qb-table th:nth-child(1){width:20%}.qb-table th:nth-child(2){width:15%}.qb-table th:nth-child(3){width:28%}.qb-table th:nth-child(4){width:13%}.qb-table th:nth-child(5){width:24%}.qb-table strong{font-weight:600}.qb-table small{display:block;font-size:11px;color:var(--subtle);margin-top:6px}.qb-mono,.qb-openid code{font-family:var(--mono);font-size:11px}.qb-openid{display:flex;align-items:center;gap:6px;min-width:0}.qb-openid code{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);min-width:0}.qb-openid button{flex-shrink:0}.qb-openid button,.qb-actions button,.qb-tools button{border:0;background:transparent;padding:3px;color:var(--accent)}.qb-actions button.danger{color:var(--danger)}.qb-actions{display:flex;gap:9px;white-space:nowrap}.qb-muted{color:var(--subtle)}.qb-badge{display:inline-block;border:1px solid var(--border);background:var(--surface-raised);padding:4px 6px;border-radius:5px;color:var(--muted);font-size:10px;white-space:nowrap}.qb-badge.complete{color:var(--ok);border-color:color-mix(in srgb,var(--ok) 25%,var(--border));background:color-mix(in srgb,var(--ok) 7%,var(--surface-solid))}.qb-footer{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:16px 20px;color:var(--muted);font-size:11px}.qb-footer :deep(.ui-pager){margin:0;gap:10px}.qb-tools{display:flex;gap:18px;border-top:1px solid var(--border-light);padding:13px 20px}.qb-tools button{color:var(--muted);font-size:11px}.qb-notice{padding:0 20px;color:var(--muted);font-size:12px}.qb-page .qb-table .qb-empty{text-align:center;padding:45px;color:var(--muted)}.qb-details dd{margin:6px 0 18px;overflow-wrap:anywhere;font-family:var(--mono)}.qb-details dt{color:var(--muted);font-size:12px}
@media(max-width:780px){.qb-heading{padding:16px}.qb-heading p{max-width:190px;line-height:1.6}.qb-toolbar{flex-wrap:wrap;padding:14px}.qb-toolbar input{flex-basis:100%}.qb-toolbar select{flex:1}.qb-footer{padding:14px;flex-wrap:wrap}.qb-footer :deep(.ui-pager){font-size:11px;gap:8px}.qb-page:not(.embedded){padding:14px}}
</style>
<style scoped>
/* 审计流水表格：列宽与绑定台账表格不同（4 列、按内容自适应），单独覆盖 */
.qb-audit{max-height:60vh;overflow:auto}
.qb-page .qb-audit-table{min-width:560px;table-layout:auto}
.qb-audit-table th:nth-child(1){width:150px}
.qb-audit-table th:nth-child(2){width:150px}
.qb-audit-table th:nth-child(3){width:110px}
.qb-audit-table th:nth-child(4){width:auto}
.qb-audit-table td{vertical-align:top;padding:10px 12px}
.qb-audit-table code{font-family:var(--mono);font-size:11px;color:var(--accent)}
.qb-audit-detail{font-size:11px;color:var(--muted);overflow-wrap:anywhere}
</style>
