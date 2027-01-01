<script setup>
import { computed, ref, reactive, watch, onBeforeUnmount } from 'vue'
import { useHost, useResource, UiModal } from '@tsweb/client'
import Icon from './AuditIcon.vue'
import UiSelect from '../../../client/ui/UiSelect.vue'

const host = useHost()
const allowed = computed(() => host.canFeature?.('base:audit') === true)
const levels = { info: '信息', warn: '警告', error: '错误', alerts: '警告和错误' }
const periods = { day: '近 24 小时', week: '近 7 天', month: '近 30 天', custom: '自定义时间' }
const sources = { panel: '管理面板', legacy: '旧版归档', 'qq-serve': 'QQ 服务', 'qq-bind': 'QQ 绑定', vote: '玩家投票', 'task-scheduler': '定时任务', 'status-panel': '状态面板', promotion: '自动晋升', 'personal-permissions': '个人权限', 'account-attributes': '账号属性', 'legacy-import': '旧版数据导入' }
const sourceName = id => sources[id] || id
const serverNames = computed(() => new Map((host.state.servers || []).map(s => [String(s.id), s.name])))
const serverName = id => serverNames.value.get(id) || id || '全局／未记录'
const changeLabels = { changed: '有字段变更', pending: '待确认或仅提交', partial: '部分成功', failed: '操作失败', missing: '缺少业务详情' }
const frequency = ref(null), spanDays = ref(7)
const rankings = computed(() => frequency.value?.find(v => v.days === spanDays.value)?.entries || [])
async function showFrequency() {
  formError.value = ''
  try {
    const result = await host.api('/api/base/audit/stats')
    if (allowed.value) frequency.value = result.frequency || []
  } catch { formError.value = '频率统计读取失败，请重试' }
}
const defaults = { change: '', q: '', actor: '', source: '', category: '', action: '', serverId: '', level: '', period: '', timeFrom: '', timeTo: '' }
const draft = reactive({ ...defaults })
const applied = ref({}), page = ref(1), pageSize = ref(20), more = ref(false)
const detail = ref(null), formError = ref(''), scroll = ref(null), copyState = ref('')
let timer
const { data, loading, error, refresh } = useResource(signal => {
  if (!allowed.value) return Promise.resolve(null)
  const { period, ...filters } = applied.value
  const days = { day: 1, week: 7, month: 30 }[period]
  if (days) filters.timeFrom = new Date(Date.now() - days * 86400000).toISOString()
  const params = new URLSearchParams({ ...filters, page: page.value, pageSize: pageSize.value })
  return host.api('/api/base/audit/logs?' + params, { signal })
})
watch(allowed, value => {
  if (!value) {
    clearTimeout(timer)
    frequency.value = data.value = detail.value = null
    Object.assign(draft, defaults)
    applied.value = {}
    page.value = 1
  }
  refresh()
})
onBeforeUnmount(() => clearTimeout(timer))
const pages = computed(() => Math.max(1, Math.ceil((data.value?.total || 0) / pageSize.value)))
const choices = computed(() => data.value?.choices || {})
const options = (first, entries) => [{ value: '', label: first }, ...entries.map(([value, label]) => ({ value, label }))]
const periodOptions = options('全部时间', Object.entries(periods))
const changeOptions = options('全部记录', Object.entries(changeLabels))
const levelOptions = options('全部级别', Object.entries(levels))
const pageOptions = [20, 50, 100].map(value => ({ value, label: value + ' 条 / 页' }))
const sourceOptions = computed(() => options('全部来源', (choices.value.sources || []).map(id => [id, sourceName(id)])))
const serverOptions = computed(() => options('全部服务器', (choices.value.servers || []).map(id => [id, serverName(id)])))
const categories = computed(() => choices.value.categories || [])
const categoryOptions = computed(() => [
  { value: '', label: '全部分类' },
  ...categories.value.map(({ name, actions }) => ({ value: name, label: name, detail: actions.length + ' 种动作' })),
])
const actionOptions = computed(() => {
  const list = new Map()
  for (const { name, actions } of categories.value) {
    if (draft.category && draft.category !== name) continue
    for (const action of actions) {
      if (!list.has(action)) list.set(action, { value: action, label: action, detail: draft.category ? '' : name, keywords: name })
    }
  }
  if (!categories.value.length) return options('全部动作', (choices.value.actions || []).map(name => [name, name]))
  return [{ value: '', label: '全部动作' }, ...list.values()]
})
const time = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '未记录'
function datePart(value) {
  if (!value) return '未记录'
  const date = new Date(value)
  return date.toDateString() === new Date().toDateString() ? '今天' : date.toLocaleDateString('zh-CN')
}
const clock = value => value ? new Date(value).toLocaleTimeString('zh-CN', { hour12: false }) : '—'
function icon(row) {
  const title = row.title || ''
  if (title.includes('反作弊')) return 'shield'
  if (title.includes('封禁')) return 'ban'
  if (title.includes('解封')) return 'unban'
  if (title.includes('状态面板')) return 'panel'
  if (title.includes('给予')) return 'gift'
  if (title.includes('命令')) return 'terminal'
  if (/玩家|账号|账户|权限/.test(title)) return 'user'
  if (/配置|设置/.test(title)) return 'sliders'
  return 'log'
}
const outcome = row => row.details.evidenceLabel && row.details.state !== 'event' ? row.details.evidenceLabel : row.details.outcome || levels[row.level]
function formatValue(c, key) {
  const value = c[key]
  if (value === undefined) return key === 'before' ? (c.kind === 'add' ? '未设置' : '原值未知') : c.kind === 'remove' ? '已删除' : '未记录'
  if (value === null) return '空值'
  if (typeof value === 'boolean') return value ? '开启' : '关闭'
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT.*Z$/.test(value) && Number.isFinite(Date.parse(value))) return time(value)
  return value === '' ? '空字符串' : String(value)
}
const diffSummary = row => {
  const changes = row.details.changes
  if (!changes?.length) return row.summary || row.details.note
  const c = changes[0]
  return c.label + ' · ' + formatValue(c, 'before') + ' → ' + formatValue(c, 'after') + (changes.length > 1 ? ' 等 ' + (changes.length + (row.details.omitted || 0)) + ' 项' : '')
}
const chips = computed(() => {
  const f = applied.value
  const items = {
    q: f.q && '搜索「' + f.q + '」', actor: f.actor && '操作人 · ' + f.actor,
    serverId: f.serverId && serverName(f.serverId), category: f.category, action: f.action,
    change: changeLabels[f.change], source: f.source && sourceName(f.source), level: levels[f.level],
    period: f.period === 'custom' ? [f.timeFrom ? time(f.timeFrom) : '不限', f.timeTo ? time(f.timeTo) : '现在'].join(' 至 ') : periods[f.period],
  }
  return Object.entries(items).filter(([, value]) => value)
})
function search(reset = false) {
  clearTimeout(timer)
  formError.value = ''
  if (reset) { Object.assign(draft, defaults); more.value = false }
  const filters = Object.fromEntries(Object.entries(draft).map(([key, v]) => [key, v.trim()]).filter(([, v]) => v))
  if (filters.period === 'custom') {
    if (!filters.timeFrom && !filters.timeTo) { formError.value = '请设置开始时间或结束时间'; return }
    for (const key of ['timeFrom', 'timeTo']) if (filters[key]) {
      const date = new Date(filters[key])
      if (!Number.isFinite(+date)) { formError.value = '时间格式无效'; return }
      if (key === 'timeTo') date.setSeconds(59, 999)
      filters[key] = date.toISOString()
    }
    if (filters.timeFrom && filters.timeTo && filters.timeFrom > filters.timeTo) {
      formError.value = '开始时间不能晚于结束时间'
      return
    }
  } else {
    delete filters.timeFrom
    delete filters.timeTo
  }
  applied.value = filters
  loadPage(1)
}
function delayed(event) {
  clearTimeout(timer)
  if (!event.isComposing) timer = setTimeout(() => search(), 400)
}
function pick(key, value) {
  detail.value = null
  if (key === 'category' && value && value !== draft.category) draft.action = ''
  draft[key] = value
  search()
}
function loadPage(n) {
  detail.value = null
  page.value = n
  if (scroll.value) scroll.value.scrollTop = 0
  refresh()
}
function periodChanged(value) {
  draft.period = value
  if (draft.period !== 'custom') search()
  else clearTimeout(timer)
}
const changeSearch = ref(''), changeKind = ref(''), shownChanges = ref(60)
const changeNames = { add: '新增', remove: '删除', set: '修改' }
const matchingChanges = computed(() => {
  const q = changeSearch.value.toLowerCase().trim()
  return (detail.value?.details.changes || []).filter(c =>
    (!changeKind.value || changeKind.value === c.kind) &&
    (!q || [c.label, c.field, c.before, c.after].some(v => String(v ?? '').toLowerCase().includes(q))))
})
watch([changeSearch, changeKind], () => { shownChanges.value = 60 })
const tab = ref(0)
const rawJson = computed(() => JSON.stringify(detail.value?.details, null, 2))
// Keep text selectable without parsing user-controlled data as markup.
const jsonParts = computed(() => {
  const raw = rawJson.value
  if (!raw || raw.length > 64000) return [{ text: raw }]
  return raw.split(/("(?:\\.|[^"\\])*"(?=:)|\b(?:true|false|null)\b)/g).map((text, i) =>
    ({ text, color: i % 2 ? text.startsWith('"') ? 'json-key' : 'json-value' : '' }))
})
function selectTab(index, event) {
  tab.value = index
  copyState.value = ''
  if (event) event.currentTarget.children[index].focus()
}
const detailIndex = computed(() => data.value?.rows.indexOf(detail.value) ?? -1)
function open(row) {
  if (!row || loading.value) return
  clearTimeout(timer)
  if (!detail.value) selectTab(0)
  changeKind.value = ''
  shownChanges.value = 60
  const keyword = applied.value.q || ''
  changeSearch.value = row.details.changes?.some(c => JSON.stringify(c).toLowerCase().includes(keyword.toLowerCase())) ? keyword : ''
  detail.value = row
  copyState.value = ''
}
async function copySummary() {
  const row = detail.value
  const selected = tab.value
  const text = selected ? rawJson.value : [time(row.ts), row.actor, serverName(row.serverId), row.title || row.event, row.target,
    row.summary, row.details.note, ...(row.details.changes || []).map(c => c.label + ' ' + formatValue(c, 'before') + ' → ' + formatValue(c, 'after')), row.parameters?.join('、'), outcome(row)].filter(Boolean).join(' · ')
  try {
    await navigator.clipboard.writeText(text)
    if (detail.value === row && selected === tab.value) copyState.value = '已复制'
  } catch {
    if (detail.value === row && selected === tab.value) copyState.value = '无法复制，请手动选择内容'
  }
}
</script>

<template>
  <div class="operation-audit">
    <p v-if="!allowed" class="audit-warning" role="alert">操作审计仅限 superadmin，不支持授权给其他角色。</p>
    <template v-else>
      <div class="audit-heading">
        <div class="audit-title">
          <h1>操作审计</h1>
          <span v-if="data" aria-live="polite">{{ data.total.toLocaleString() }} 条记录</span>
        </div>
        <div class="audit-tools">
          <button class="audit-alerts" type="button" aria-label="仅看异常" title="仅看警告和错误" :aria-pressed="draft.level === 'alerts'" @click="pick('level', draft.level === 'alerts' ? '' : 'alerts')"><Icon name="alert" /><span>仅看异常</span></button>
          <div class="audit-period">
            <Icon name="calendar" />
            <UiSelect label="时间范围" menu-class="audit-menu" :model-value="draft.period" :options="periodOptions" @update:model-value="periodChanged" />
          </div>
          <button class="audit-refresh" type="button" title="刷新记录" aria-label="刷新" :disabled="loading" @click="search()"><Icon name="refresh" /><span>刷新</span></button>
        </div>
      </div>
      <section class="audit-panel">
        <form class="audit-filters" @submit.prevent="search()">
          <div class="audit-bar">
            <div class="audit-search">
              <Icon name="search" :size="18" />
              <input v-model="draft.q" type="search" aria-label="审计关键词" maxlength="200" placeholder="动作、玩家、物品名或编号" @input="delayed" />
              <button type="submit" class="primary">查询</button>
            </div>
            <UiSelect class="audit-category" label="审计分类" menu-class="audit-menu" :model-value="draft.category" :options="categoryOptions" hide-detail search-label="搜索分类" @update:model-value="pick('category', $event)" />
            <UiSelect class="audit-action-select" label="审计动作" menu-class="audit-menu" :model-value="draft.action" :options="actionOptions" hide-detail search-label="搜索动作" always-search @update:model-value="pick('action', $event)" />
            <UiSelect class="audit-server-select" label="审计服务器" menu-class="audit-menu" :model-value="draft.serverId" :options="serverOptions" search-label="搜索服务器" @update:model-value="pick('serverId', $event)" />
            <button class="audit-more" type="button" :aria-expanded="more" aria-controls="audit-more-filters" @click="more = !more"><Icon name="sliders" />更多筛选</button>
            <button type="button" class="audit-reset" @click="search(true)">重置</button>
          </div>
          <div v-show="more" id="audit-more-filters" class="audit-more-fields">
            <label>变更情况<UiSelect label="变更情况" menu-class="audit-menu" :model-value="draft.change" :options="changeOptions" @update:model-value="pick('change', $event)" /></label>
            <label>操作人<input v-model="draft.actor" aria-label="审计操作人" maxlength="200" placeholder="精确匹配账号" @input="delayed" /></label>
            <label>来源<UiSelect label="审计来源" menu-class="audit-menu" :model-value="draft.source" :options="sourceOptions" search-label="搜索来源" @update:model-value="pick('source', $event)" /></label>
            <label>级别<UiSelect label="审计级别" menu-class="audit-menu" :model-value="draft.level" :options="levelOptions" @update:model-value="pick('level', $event)" /></label>
          </div>
          <div v-if="draft.period === 'custom'" class="audit-range">
            <label>开始时间<input v-model="draft.timeFrom" aria-label="审计开始时间" type="datetime-local" /></label>
            <label>结束时间<input v-model="draft.timeTo" aria-label="审计结束时间" type="datetime-local" /></label>
            <button type="submit">应用时间</button>
          </div>
          <p v-if="formError" class="audit-warning" role="alert">{{ formError }}</p>
          <div v-if="chips.length" class="audit-chips" aria-label="当前筛选">
            <button v-for="[key, text] in chips" :key="key" type="button" :title="'移除筛选 ' + text" @click="pick(key, '')"><span>{{ text }}</span><Icon name="close" :size="13" /></button>
          </div>
        </form>
        <p v-if="data?.readOnlyPreview" class="audit-history" role="status">只读预览 · 点击记录查看字段变更及脱敏详情</p>
        <div v-else-if="data && !data.captureEnabled" class="audit-warning" role="alert">当前账户核心尚未支持集中采集。请通过市场热更新配套账户核心，再更新基础件并刷新页面；当前仅能查询已有插件审计。</div>
        <p v-if="data?.writeError" class="audit-warning" role="alert">{{ data.writeError }}</p>
        <p v-for="warning in data?.warnings || []" :key="warning" class="audit-warning" role="alert">{{ warning }}</p>
        <p v-if="data?.invalidLines" class="audit-warning" role="status">跳过 {{ data.invalidLines }} 条损坏或超长记录，查询结果可能不完整；原日志未被修改。</p>
        <p v-if="error" class="audit-warning" role="alert">{{ error }} <button type="button" @click="refresh">重试</button></p>
        <p v-if="loading && !data" class="audit-wait" role="status">正在读取审计记录…</p>
        <template v-if="data && !error">
          <div ref="scroll" class="audit-table-scroll" :aria-busy="loading">
            <table aria-label="操作记录">
              <thead><tr><th>操作时间 ↓</th><th>具体操作</th><th>操作人</th><th>服务器</th><th>分类 / 来源</th><th>结果</th><th aria-label="查看详情"></th></tr></thead>
              <tbody>
                <tr v-for="row in data.rows" :key="row.id" class="audit-row" @click="open(row)">
                  <td class="audit-time"><span>{{ clock(row.ts) }}</span><small>{{ datePart(row.ts) }}</small></td>
                  <td class="audit-action">
                    <div class="audit-activity">
                      <span class="audit-glyph" :class="'is-' + icon(row)"><Icon :name="icon(row)" :size="18" /></span>
                      <div><strong>{{ row.title || row.event }}</strong><span v-if="row.target" class="audit-target"> · {{ row.target }}</span>
                        <small v-if="diffSummary(row)" class="audit-summary">{{ diffSummary(row) }}</small>
                      </div>
                    </div>
                  </td>
                  <td class="audit-person"><button class="audit-link" type="button" :title="'只看操作人 ' + row.actor" @click.stop="pick('actor', row.actor)"><Icon name="user" :size="14" />{{ row.actor }}</button></td>
                  <td class="audit-server"><button v-if="row.serverId" class="audit-link" type="button" :title="'只看服务器 ' + row.serverId" @click.stop="pick('serverId', row.serverId)">{{ serverName(row.serverId) }}</button><span v-else>全局／未记录</span></td>
                  <td class="audit-source"><button v-if="row.category" class="audit-link" type="button" :title="'只看分类 ' + row.category" @click.stop="pick('category', row.category)">{{ row.category }}</button><small>{{ sourceName(row.source) }}</small></td>
                  <td class="audit-outcome"><span class="audit-level" :class="row.level">{{ outcome(row) }}</span></td>
                  <td class="audit-open"><button type="button" :aria-label="'查看审计详情 ' + (row.title || row.event)" title="查看详情" @click.stop="open(row)"><Icon name="arrow" /></button></td>
                </tr>
              </tbody>
            </table>
            <div v-if="!data.rows.length" class="audit-empty">
              <Icon name="search" :size="28" />
              <strong>{{ chips.length ? '没有符合条件的操作' : '暂无操作记录' }}</strong>
              <button v-if="chips.length" type="button" @click="search(true)">清空筛选</button>
              <button v-else-if="page > 1" type="button" @click="loadPage(1)">返回第一页</button>
            </div>
          </div>
          <footer class="audit-footer">
            <div class="audit-stats" aria-label="筛选结果统计">
              <span v-for="key in ['info', 'warn', 'error']" :key="key" :class="key">{{ levels[key] }} {{ data.stats.byLevel[key] }}</span>
              <button class="audit-rank" type="button" @click="showFrequency">操作频率</button>
              <span>近 24 小时异常 {{ data.stats.recentAlerts }}</span>
            </div>
            <div class="audit-pagination">
              <UiSelect label="审计每页条数" menu-class="audit-menu" :model-value="pageSize" :options="pageOptions" @update:model-value="pageSize = $event; loadPage(1)" />
              <button type="button" aria-label="上一页" :disabled="loading || page <= 1" @click="loadPage(page-1)"><Icon name="back" /><span>上一页</span></button>
              <span>{{ page }} / {{ pages }}</span>
              <button type="button" aria-label="下一页" :disabled="loading || page >= pages || page >= 1000" @click="loadPage(page+1)"><span>下一页</span><Icon name="arrow" /></button>
            </div>
          </footer>
          <p v-if="pages > 1000" class="audit-warning" role="status">最多浏览前 1000 页，请缩小时间范围或增加筛选条件。</p>
        </template>
      </section>
      <UiModal v-if="frequency" title="操作频率" @close="frequency = null">
        <div class="audit-inspect">
          <div class="audit-related">
            <button v-for="n in [7, 30]" :key="n" :aria-pressed="spanDays === n" @click="spanDays = n">近 {{ n }} 天</button>
          </div>
          <p>全部服务器 · 按插件、动作、服务器和来源统计，关联回执只计一次。活跃日按 UTC 统计。</p>
          <p v-if="!rankings.length">这段时间没有记录</p>
          <div v-for="(g, i) in rankings" :key="i" class="audit-rank-row">
            <div><strong>{{ g.action }}</strong> · {{ g.plugin }} · {{ serverName(g.serverId) }}
              <small>{{ g.origin }} · {{ g.activeDays }} 个活跃日 · 失败 {{ g.failed }} · 部分成功 {{ g.partial }} · 待确认 {{ g.pending }} · 缺详情 {{ g.missing }}</small>
            </div><strong>{{ g.total }} 次</strong>
          </div>
        </div>
      </UiModal>
      <UiModal v-if="detail" title="操作审计详情" @close="detail = null">
        <div class="audit-inspect">
          <div class="audit-activity">
            <span class="audit-glyph" :class="'is-' + icon(detail)"><Icon :name="icon(detail)" :size="21" /></span>
            <div><strong>{{ detail.title || detail.event }}</strong><span v-if="detail.target"> · {{ detail.target }}</span>
              <small v-if="detail.summary">{{ detail.summary }}</small></div>
          </div>
          <div class="audit-tabs" role="tablist" aria-label="记录视图"
            @keydown.left.prevent="selectTab(1 - tab, $event)" @keydown.right.prevent="selectTab(1 - tab, $event)"
            @keydown.home.prevent="selectTab(0, $event)" @keydown.end.prevent="selectTab(1, $event)">
            <button v-for="(name, i) in ['变更详情', '原始 JSON']" :key="name" role="tab"
              :id="'audit-tab-' + i" :aria-selected="i === tab" :tabindex="i === tab ? 0 : -1"
              aria-controls="audit-record" @click="selectTab(i)">{{ name }}</button>
          </div>
          <div id="audit-record" role="tabpanel" :aria-labelledby="'audit-tab-' + tab">
          <div v-if="tab === 1" class="audit-json">
            <div><span>敏感信息已隐藏</span><button @click="copySummary">{{ copyState || '复制 JSON' }}</button></div>
            <pre :key="detail.id" tabindex="0" aria-label="原始 JSON"><code><span v-for="(part, i) in jsonParts" :key="i" :class="part.color">{{ part.text }}</span></code></pre>
          </div>
          <template v-else>
          <section v-if="detail.details.changes?.length" class="audit-diff" aria-label="字段变更">
            <header v-if="detail.event.startsWith('anti-cheat.') || detail.details.changes.length > 12" class="change-filter">
              <input v-model="changeSearch" type="search" placeholder="查找方案、名称、编号或数值" aria-label="筛选变更明细" />
              <button v-for="(label,key) in { '':'全部', ...changeNames }" :key="key" :aria-pressed="changeKind === key" @click="changeKind = key">{{ label }}</button>
              <small>{{ matchingChanges.length }} / {{ detail.details.changes.length }}</small>
            </header>
            <div class="audit-diff-head"><b>字段</b><b>修改前</b><b>{{ ['pending','submitted'].includes(detail.details.state) ? '提交值' : detail.details.state === 'observed' ? '保存后读数' : '修改后' }}</b></div>
            <div v-for="(c, i) in matchingChanges.slice(0,shownChanges)" :key="i" class="audit-change">
              <span :title="c.field"><b v-if="c.kind !== 'set'" class="change-kind" :class="c.kind">{{ changeNames[c.kind] }}</b>{{ c.label }}</span>
              <span>{{ formatValue(c, 'before') }}</span>
              <strong>{{ formatValue(c, 'after') }}</strong>
            </div>
            <p v-if="!matchingChanges.length" class="change-empty">没有匹配的变更</p>
            <button v-if="matchingChanges.length > shownChanges" class="change-more" @click="shownChanges += 60">继续显示（剩余 {{ matchingChanges.length - shownChanges }} 项）</button>
          </section>
          <p v-else-if="!detail.details.state">原记录没有保存字段前后值。</p>
          <p v-else-if="['confirmed', 'observed'].includes(detail.details.state) && !detail.details.omitted">可比较字段没有变化。</p>
          <p v-if="detail.details.omitted">另有 {{ detail.details.omitted }} 项超出显示范围或已隐藏。</p>
          <p v-if="detail.details.note">{{ detail.details.note }}</p>
          <dl class="audit-detail">
            <template v-if="detail.parameters?.length"><dt>提交设置</dt><dd>{{ detail.parameters.join('、') }}</dd></template>
            <dt>操作人</dt><dd>{{ detail.actor }}</dd>
            <dt>服务器</dt><dd>{{ serverName(detail.serverId) }}<span v-if="serverNames.get(detail.serverId)">（{{ detail.serverId }}）</span></dd>
            <dt>时间</dt><dd>{{ time(detail.ts) }}</dd>
            <template v-if="detail.category"><dt>分类</dt><dd>{{ detail.category }}</dd></template>
            <dt>来源</dt><dd>{{ sourceName(detail.source) }}</dd>
            <dt>结果</dt><dd><span class="audit-level" :class="detail.level">{{ outcome(detail) }}</span><span v-if="detail.details.outcome && outcome(detail) !== detail.details.outcome"> · {{ detail.details.outcome }}</span></dd>
            <dt>事件标识</dt><dd><code>{{ detail.event }}</code></dd>
          </dl>
          <div class="audit-related">
            <button @click="pick('actor', detail.actor)">筛选此操作人</button>
            <button @click="pick('action', detail.title || detail.event)">筛选同类动作</button>
            <button @click="copySummary"><Icon name="copy" />{{ copyState || '复制摘要' }}</button>
          </div>
          <details v-if="detail.details.timeline?.length > 1">
            <summary>关联回执 · {{ detail.details.timeline.length }} 条</summary>
            <p v-for="(r, i) in detail.details.timeline" :key="i">{{ time(r.ts) }} · {{ r.event }} · {{ r.outcome || sourceName(r.origin) }}</p>
          </details>
          <p v-if="detail.details.state === 'observed'">前后值来自操作前的读取和保存后的返回结果，期间可能有其他人同时修改。</p>
          <p v-else-if="['submitted','pending'].includes(detail.details.state)">尚未核实最终生效值，请先检查目标服务器，避免重复提交。</p>
          <p v-else-if="!detail.details.state">旧版面板和插件可能分别记录同一次操作。成功响应仅表示接口已受理。</p>
          </template>
          </div>
          <div class="audit-neighbors">
            <span>本页第 {{ detailIndex + 1 }} / {{ data.rows.length }} 条</span>
            <button :disabled="detailIndex <= 0" @click="open(data.rows[detailIndex - 1])">上一条</button>
            <button :disabled="detailIndex >= data.rows.length - 1" @click="open(data.rows[detailIndex + 1])">下一条</button>
          </div>
        </div>
      </UiModal>
    </template>
  </div>
</template>

<style scoped>
.operation-audit {
  container: audit / inline-size;
  display: flex; flex-direction: column; gap: 18px;
  min-width: 0; height: 100%; min-height: 480px;
}
.operation-audit button, .audit-inspect button {
  display: inline-flex; align-items: center; justify-content: center;
  gap: 7px; white-space: nowrap;
}
.operation-audit svg, .audit-inspect svg { flex: none; }
.audit-heading, .audit-title, .audit-tools, .audit-footer, .audit-pagination,
.audit-stats, .audit-activity, .audit-related, .audit-neighbors {
  display: flex; align-items: center; gap: 10px;
}
.audit-heading, .audit-footer { justify-content: space-between; }
.audit-title h1 { margin: 0; font-size: 23px; letter-spacing: .02em; }
.audit-title span { color: var(--muted); font-size: 13px; padding: 3px 9px; border-radius: 6px; background: var(--surface-raised); }
.audit-tools > button, .audit-period :deep(button.ui-select) { height: 38px; background: var(--surface); }
.operation-audit :deep(button.ui-select) { justify-content: space-between; border-radius: 8px; }
.audit-tools .audit-alerts svg, .audit-tools .audit-alerts[aria-pressed=true] { color: var(--warn); }
.audit-tools .audit-alerts[aria-pressed=true] { border-color: var(--warn); background: color-mix(in srgb, var(--warn) 10%, transparent); }
.audit-bar :deep(button.ui-select) { height: 40px; width: 100%; }
.audit-more-fields :deep(button.ui-select) { width: 100%; }
.audit-period { position: relative; }
.audit-period > svg, .audit-search > svg { position: absolute; left: 13px; top: 50%; transform: translateY(-50%); color: var(--muted); pointer-events: none; }
.audit-period :deep(button.ui-select) { padding-left: 36px; }
.audit-panel {
  background: var(--surface-solid); border: 1px solid var(--border);
  border-radius: 14px; box-shadow: var(--shadow-sm);
  display: flex; flex-direction: column; flex: 1 0 auto;
}
.audit-filters { padding: 18px 20px; border-bottom: 1px solid var(--border); }
.audit-bar, .audit-more-fields, .audit-range { display: grid; align-items: end; gap: 10px; }
.audit-bar { grid-template-columns: minmax(260px, 1fr) 15% 18% 16% auto auto; }
.audit-bar > *, .audit-search input { min-width: 0; height: 40px; }
.audit-search { position: relative; }
.audit-search input { width: 100%; padding-left: 40px; padding-right: 75px; }
.audit-search button.primary { position: absolute; top: 4px; right: 4px; height: 32px; padding: 0 16px; border-radius: 6px; font-size: 13px; }
.audit-bar .audit-more { background: transparent; }
.audit-bar .audit-more[aria-expanded=true] { color: var(--accent); background: var(--bg-hover); border-color: var(--accent); }
.audit-bar .audit-reset { color: var(--muted); background: transparent; border-color: transparent; padding: 0 6px; }
.audit-more-fields { grid-template-columns: repeat(4, minmax(0, 1fr)); margin-top: 15px; }
.audit-range { grid-template-columns: 1fr 1fr auto; margin-top: 14px; }
.audit-filters label { margin: 0; min-width: 0; }
.audit-filters label > * { width: 100%; min-width: 0; }
.audit-chips { display: flex; gap: 6px; flex-wrap: wrap; padding-top: 12px; }
.audit-chips button { padding: 4px 9px; font-size: 12px; color: var(--accent); background: var(--bg-hover); border: 1px solid color-mix(in srgb, var(--accent) 22%, transparent); border-radius: 6px; }
.audit-chips span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.audit-history { margin: 0; padding: 9px 18px; font-size: 12px; background: var(--bg-hover); color: var(--muted); }
.audit-warning { margin: 10px 14px; padding: 10px 12px; background: color-mix(in srgb, var(--warn) 8%, transparent); color: var(--warn); border-radius: 8px; overflow-wrap: anywhere; }
.audit-table-scroll { position: relative; flex: 1 0 190px; height: 190px; overflow: auto; transition: opacity .15s; }
.audit-table-scroll[aria-busy=true] { opacity: .5; pointer-events: none; }
.audit-table-scroll table { width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 0; }
.audit-table-scroll th { position: sticky; top: 0; z-index: 1; padding: 11px 10px; font-size: 12px; color: var(--muted); background: var(--input); }
.audit-table-scroll th:nth-child(1) { width: 13%; }
.audit-table-scroll th:nth-child(2) { width: 33%; }
.audit-table-scroll th:nth-child(3) { width: 13%; }
.audit-table-scroll th:nth-child(4) { width: 14%; }
.audit-table-scroll th:nth-child(6) { width: 118px; }
.audit-table-scroll th:last-child { width: 48px; }
.audit-table-scroll :is(th, td):first-child { padding-left: 20px; }
.audit-row { cursor: pointer; }
.audit-row td { overflow-wrap: anywhere; padding: 12px 10px; font-size: 13px; line-height: 1.5; }
.audit-row td.audit-time { font-variant-numeric: tabular-nums; font-size: 14px; }
.audit-activity { gap: 12px; }
.audit-activity > div { min-width: 0; overflow-wrap: anywhere; }
.audit-activity strong { font-size: 14px; font-weight: 600; }
.audit-activity small, .audit-time small { display: block; margin-top: 3px; color: var(--muted); font-size: 12px; }
.audit-time small, .audit-source, .audit-server span { color: var(--subtle); }
.audit-source small { display: block; font-size: 12px; }
.audit-source button.audit-link { padding-block: 0; }
.audit-target { color: var(--muted); }
.audit-glyph {
  display: inline-grid; place-items: center; width: 34px; height: 34px; flex: none;
  background: color-mix(in srgb, currentColor 10%, transparent);
  border-radius: 9px; color: var(--accent);
}
.audit-glyph.is-ban { color: var(--danger); }
.audit-glyph.is-unban { color: var(--ok); }
.audit-glyph.is-panel, .audit-glyph.is-user { color: var(--cyan); }
.audit-glyph.is-gift { color: var(--warn); }
.audit-row button.audit-link, .audit-row .audit-open button {
  border: 0; padding: 4px 0; color: var(--text); background: transparent; white-space: normal;
  text-align: left; overflow-wrap: anywhere; font-size: 13px;
}
.audit-row button.audit-link:hover:not(:disabled) { color: var(--accent); text-decoration: underline; background: transparent; }
.audit-link svg { color: var(--subtle); }
.audit-row .audit-open button { padding: 6px; color: var(--subtle); }
.audit-row:hover .audit-open button { color: var(--accent); }
.audit-level { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 6px; font-size: 12px; color: var(--ok); background: color-mix(in srgb, currentColor 9%, transparent); }
.audit-level::before, .audit-stats span:not(:last-child)::before { content: ''; width: 6px; height: 6px; flex: none; border-radius: 50%; background: currentColor; }
.audit-level.warn, .audit-stats .warn::before { color: var(--warn); }
.audit-level.error, .audit-stats .error::before { color: var(--danger); }
.audit-wait, .audit-empty { display: grid; justify-items: center; gap: 14px; align-content: center; min-height: 160px; color: var(--muted); }
.audit-empty { height: calc(100% - 46px); }
.audit-footer { padding: 12px 20px; border-top: 1px solid var(--border); color: var(--muted); font-size: 12px; }
.audit-stats { gap: 15px; flex-wrap: wrap; }
.audit-stats span { display: inline-flex; gap: 6px; align-items: center; }
.audit-stats .info::before { color: var(--ok); }
.audit-stats span:last-child { padding-left: 15px; border-left: 1px solid var(--border); }
.audit-pagination { white-space: nowrap; gap: 9px; }
.audit-pagination button, .audit-pagination :deep(button.ui-select) { min-height: 32px; padding: 5px 9px; gap: 4px; background: transparent; color: var(--text); font-size: 12px; }
.audit-summary { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.audit-stats .audit-rank { padding: 2px 0; color: var(--accent); border: 0; background: transparent; font-size: 12px; }
.audit-rank-row { display: flex; justify-content: space-between; gap: 14px; padding: 12px 0; border-top: 1px solid var(--border); font-size: 13px; }
.audit-rank-row > strong { flex: none; color: var(--accent); }
.audit-rank-row > div { overflow-wrap: anywhere; }
.audit-rank-row small { display: block; margin-top: 4px; color: var(--muted); }
.audit-related button[aria-pressed=true] { background: var(--bg-hover); color: var(--accent); border-color: var(--accent); }
.change-filter { display:flex; align-items:center; flex-wrap:wrap; gap:5px; padding:10px; border-bottom:1px solid var(--border); }
.change-filter input { flex:1 1 180px; min-width:0; border:1px solid var(--border); border-radius:7px; background:var(--input); padding:7px 9px; color:inherit; }
.change-filter small,.change-empty { color:var(--muted); margin:0 6px; }
.audit-inspect .change-filter button { padding:5px 8px; border-radius:6px; color:var(--muted); }
.change-filter button[aria-pressed=true] { background:var(--input); color:var(--accent); }
.change-kind { font-size:11px; margin-right:6px; color:var(--accent); }
.change-kind.remove { color:var(--danger, #dd6655); }
.audit-inspect .change-more, .change-empty { display:block; width:100%; padding:10px; text-align:center; border-top:1px solid var(--border); }
.audit-diff { margin-top: 14px; border: 1px solid var(--border); border-radius: 10px; font-size: 13px; overflow: hidden; }
.audit-diff > div { display: grid; grid-template-columns: 1.15fr 1fr 1fr; align-items: center; gap: 8px; line-height: 1.5; padding: 10px 12px; overflow-wrap: anywhere; }
.audit-diff-head { color: var(--muted); background: var(--input); }
.audit-change { border-top: 1px solid var(--border); }
.audit-change span:nth-child(2) { color: var(--muted); }
.audit-change strong { color: var(--accent); font-weight: 600; }
.audit-inspect .audit-activity { padding: 16px; background: var(--input); border-radius: 10px; line-height: 1.6; }
.audit-inspect .audit-activity strong { font-size: 17px; }
.audit-detail { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px 20px; margin: 20px 0; line-height: 1.6; }
.audit-detail dt, .audit-inspect p, .audit-neighbors span { color: var(--muted); }
.audit-detail dd { margin: 0; overflow-wrap: anywhere; }
.audit-related { flex-wrap: wrap; }
.audit-inspect button { font-size: 13px; }
.audit-inspect details { margin-top: 18px; }
.audit-inspect summary { cursor: pointer; color: var(--accent); }
.audit-tabs { display: flex; gap: 24px; margin: 8px 0 16px; border-bottom: 1px solid var(--border); }
.audit-inspect .audit-tabs button { padding: 12px 2px; background: none; border: 0; border-radius: 0; color: var(--muted); font-weight: 600; }
.audit-tabs button[aria-selected=true] { box-shadow: inset 0 -2px var(--accent); color: var(--accent); }
.audit-json { margin-bottom: 16px; border-radius: 10px; border: 1px solid var(--border); overflow: hidden; background: var(--input); }
.audit-json > div { display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; border-bottom: 1px solid var(--border); color: var(--muted); font-size: 12px; }
.audit-json pre { margin: 0; padding: 14px 16px; max-height: 46vh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: 13px/1.75 Consolas, monospace; tab-size: 2; }
.audit-json code { font: inherit; color: inherit; }
.audit-json .json-key { color: var(--accent); }
.audit-json .json-value { font-weight: 700; }
.audit-inspect p { font-size: 12px; margin: 12px 0 18px; line-height: 1.7; }
.audit-neighbors { border-top: 1px solid var(--border); padding-top: 16px; }
.audit-neighbors span { margin-right: auto; font-size: 12px; }
@container audit (max-width: 970px) {
  .audit-bar { grid-template-columns: repeat(3, minmax(0, 1fr)) auto auto; }
  .audit-search { grid-column: 1 / -1; }
  .audit-row td.audit-source, .audit-table-scroll th:nth-child(5), .audit-pagination button:not(.ui-select) span { display: none; }
  .audit-table-scroll th:nth-child(1) { width: 15%; }
  .audit-table-scroll th:nth-child(2) { width: 36%; }
  .audit-table-scroll th:nth-child(4) { width: auto; }
  .audit-footer { padding: 12px; }
  .audit-stats { gap: 8px; }
  .audit-glyph { width: 30px; height: 30px; }
  .audit-activity { gap: 8px; }
}
@container audit (max-width: 720px) {
  .audit-heading { gap: 6px; }
  .audit-title { gap: 7px; }
  .audit-title h1 { font-size: 19px; }
  .audit-title span { font-size: 12px; }
  .audit-tools { gap: 5px; }
  .audit-refresh span, .audit-stats span:last-child { display: none; }
  .audit-filters { padding: 12px; }
  .audit-bar { grid-template-columns: repeat(4, minmax(0,1fr)); gap: 8px; }
  .audit-bar :deep(button.ui-select) { grid-column: span 2; }
  .audit-bar .audit-more { padding: 0 9px; }
  .audit-more-fields, .audit-range { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }

  .audit-range button { grid-column: span 2; }
  .audit-table-scroll table, .audit-table-scroll tbody { display: block; }
  .audit-table-scroll thead { display: none; }
  .audit-table-scroll .audit-row {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: 'action result' 'person time' 'server time';
    align-items: center; padding: 14px; gap: 4px 8px; border-bottom: 1px solid var(--border);
  }
  .audit-table-scroll .audit-row td { border: 0; padding: 0; min-width: 0; }
  .audit-row .audit-action { grid-area: action; margin-bottom: 4px; }
  .audit-row .audit-time { grid-area: time; display: flex; flex-direction: column-reverse; text-align: right; }
  .audit-row .audit-time span, .audit-row .audit-time small { font-size: 12px; color: var(--muted); margin: 0; }
  .audit-row .audit-person { grid-area: person; }
  .audit-row .audit-server { grid-area: server; }
  .audit-row .audit-outcome { grid-area: result; text-align: right; }
  .audit-row .audit-open { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .audit-row:focus-within { outline: 2px solid var(--accent); outline-offset: -2px; }
  .audit-row button.audit-link, .audit-row .audit-server span { color: var(--muted); font-size: 12px; padding: 1px 0; }
  .audit-row .audit-server::before { content: '服务器 · '; color: var(--subtle); font-size: 12px; }
  .audit-level { font-size: 11px; padding: 3px 6px; }
  .audit-footer { flex-wrap: wrap; }
  .audit-stats, .audit-pagination { width: 100%; justify-content: space-between; }
  .audit-stats { justify-content: flex-start; gap: 14px; }
  .audit-pagination button { min-width: 38px; }
}
@container audit (max-width: 490px) {
  .audit-alerts span, .audit-period > svg { display: none; }
  .audit-tools button { padding: 0 8px; }
  .audit-period :deep(button.ui-select) { padding: 0 7px; }
  .audit-bar { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; }
  .audit-bar :deep(button.audit-category), .audit-bar :deep(button.audit-server-select) { grid-column: 1; }
  .audit-bar :deep(button.audit-action-select) { grid-column: 2 / -1; }
  .audit-bar .audit-more { font-size: 12px; padding-inline: 7px; }
  .audit-bar .audit-reset { padding-inline: 3px; }
  .audit-range { grid-template-columns: minmax(0, 1fr); }
  .audit-range button { grid-column: 1; }
}
@container audit (max-width: 385px) {
  .audit-glyph { display: none; }
  .audit-period :deep(button.ui-select) { font-size: 12px; }
  .audit-title span { padding: 0; background: transparent; }
  .audit-tools button { padding: 0 8px; }
  .audit-bar :deep(button.ui-select) { font-size: 12px; padding-inline: 7px; }
  .audit-table-scroll .audit-row { padding: 12px; }
}
@container audit (max-width: 335px) {
  .audit-title span, .audit-bar .audit-more svg { display: none; }
  .audit-bar :deep(button.ui-select) { gap: 3px; padding-inline: 6px; }
  .audit-search input { font-size: 12px; }
}
@media (max-width: 1020px), (max-height: 650px) {
  .operation-audit { min-height: 0; gap: 12px; }
  .audit-inspect button { padding: 7px; white-space: normal; }
}
</style>

<style>
.workspace:has(> .operation-audit) { display: flex; flex-direction: column; }
.workspace:has(> .operation-audit) > .sw-bar { flex: none; }
.workspace > .operation-audit { flex: 1 0 auto; height: auto; }
/* The host teleports menus and dialogs outside the workspace. Scope their scrollbars to this page. */
:is(.workspace:has(> .operation-audit), .audit-table-scroll, .ui-modal:has(.audit-inspect), .audit-inspect pre, .ui-select-menu.audit-menu div[role="listbox"]) {
  --audit-thumb: color-mix(in srgb, var(--subtle) 65%, var(--surface-solid));
  scrollbar-color: var(--audit-thumb) transparent;
  scrollbar-width: thin;
}
@supports selector(::-webkit-scrollbar) {
  :is(.workspace:has(> .operation-audit), .audit-table-scroll, .ui-modal:has(.audit-inspect), .audit-inspect pre, .ui-select-menu.audit-menu div[role="listbox"]) {
    scrollbar-width: auto;
    scrollbar-color: auto;
  }
  :is(.workspace:has(> .operation-audit), .audit-table-scroll, .ui-modal:has(.audit-inspect), .audit-inspect pre, .ui-select-menu.audit-menu div[role="listbox"])::-webkit-scrollbar { width: 10px; height: 10px; }
  :is(.workspace:has(> .operation-audit), .audit-table-scroll, .ui-modal:has(.audit-inspect), .audit-inspect pre, .ui-select-menu.audit-menu div[role="listbox"])::-webkit-scrollbar-thumb {
    background: var(--audit-thumb); border-radius: 8px; border: 2px solid transparent; background-clip: padding-box;
  }
  :is(.workspace:has(> .operation-audit), .audit-table-scroll, .ui-modal:has(.audit-inspect), .audit-inspect pre, .ui-select-menu.audit-menu div[role="listbox"])::-webkit-scrollbar-thumb:hover { background-color: var(--accent); }
}
</style>
