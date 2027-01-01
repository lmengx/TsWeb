<script setup>
import { ref, computed, nextTick, onMounted, watch } from 'vue'
import { UiResource, UiModal } from '@tsweb/client'
import GradientText from './GradientText.vue'
import { gradientBar, gradientRanges, gradientTargets, plainGradientText, renderGradients } from './gradient.js'
import Icon from './PanelIcon.vue'
import { usePanelEditor } from './usePanelEditor.js'

const INTERPOLATIONS = [
  { group: '玩家', token: '{PlayerName}', label: '玩家名称', preview: 'Steve' },
  { group: '玩家', token: '{PlayerGroupName}', label: '所在组', preview: 'guest' },
  { group: '玩家', token: '{PlayerLife}', label: '生命值', preview: '500' },
  { group: '玩家', token: '{PlayerMana}', label: '魔力值', preview: '200' },
  { group: '玩家', token: '{PlayerLifeMax}', label: '最大生命', preview: '500' },
  { group: '玩家', token: '{PlayerManaMax}', label: '最大魔力', preview: '200' },
  { group: '玩家', token: '{PlayerLuck}', label: '幸运值', preview: '0.1' },
  { group: '玩家', token: '{PlayerCoordinateX}', label: 'X 坐标', preview: '200' },
  { group: '玩家', token: '{PlayerCoordinateY}', label: 'Y 坐标', preview: '300' },
  { group: '玩家', token: '{PlayerCurrentRegion}', label: '所在区域', preview: '主城' },
  { group: '玩家', token: '{IsPlayerAlive}', label: '存活状态', preview: '存活' },
  { group: '玩家', token: '{RespawnTimer}', label: '重生倒计时', preview: '5' },
  { group: '玩家', token: '{CurrentBiomes}', label: '当前群系', preview: '[c/008000:森林]' },
  { group: '服务器', token: '{OnlinePlayersCount}', label: '本服在线数', preview: '12' },
  { group: '服务器', token: '{OnlinePlayersList}', label: '本服在线列表', preview: 'A,B,C' },
  { group: '服务器', token: '{WorldName}', label: '世界名称', preview: '开荒服世界' },
  { group: '服务器', token: '{CurrentTime}', label: '游戏内时间', preview: '12:00' },
  { group: '渔夫任务', token: '{AnglerQuestFishName}', label: '任务鱼名称', preview: '金鲤' },
  { group: '渔夫任务', token: '{AnglerQuestFishID}', label: '任务鱼 ID', preview: '2611' },
  { group: '渔夫任务', token: '{AnglerQuestFishingBiome}', label: '钓鱼点', preview: '丛林' },
  { group: '渔夫任务', token: '{AnglerQuestCompleted}', label: '任务完成状态', preview: '未完成' },
  { group: '全服', token: '{AllOnlineCount}', label: '全服在线数', preview: '36' },
  { group: '时间', token: '{SystemTime}', label: '系统时间（服务器）', preview: '14:30' },
  { group: 'Boss 进度', token: '{CurrentBossName}', label: '已击败的最高阶段 Boss', preview: '史莱姆王' },
  { group: 'Boss 进度', token: '{CurrentBossSpawnItemId}', label: '对应召唤物 ID', preview: '560' }
  // 注：{RealWorldTime} 与 {SystemTime} 相同（均为服务器本地时间 HH:mm），仅保留代码兼容，不再展示
]

const INTERPOLATION_GROUPS = ['玩家', '服务器', '渔夫任务', '全服', '时间', 'Boss 进度']

const DEFAULT_ROWS = () => [
  { text: '[i:757][c/f15642:开荒服]', updateInterval: 600 },
  { text: '在线人数：{OnlinePlayersCount}人', updateInterval: 60 },
  { text: '全服在线：{AllOnlineCount}人', updateInterval: 60 },
  { text: '系统时间：{SystemTime}', updateInterval: 60 }
]

// 命令保留字：不允许用作面板名（与 /st on/off 冲突）
const RESERVED_NAMES = ['on', 'off', 'show', 'hide']

const { form, defaultRows, auto, loading, loadError, refresh, savedAt, saving, error, dirty,
  problem, save, leave, finishLeave, saveAndLeave, gradientDirty, gradientBlocked } = usePanelEditor()
const settings = ref(false)
const options = ref()
function toggleSettings() {
  settings.value = !settings.value
  if (settings.value) nextTick(() => options.value?.scrollIntoView?.({ block: 'nearest' }))
}
const adding = ref(false)
const newName = ref('')
const nameError = ref('')
const nameInput = ref()
const panel = ref('default')
const active = ref(0)
const gradient = ref(null)
const selectionError = ref(null)
const group = ref('玩家')
const query = ref('')
const section = ref('编辑')
const expandAll = ref(false)
const bossIcons = { '尚未击败': 0, '史莱姆王': 560, '蜂后': 1133, '月亮领主': 3601 }
const boss = ref('史莱姆王')
const panels = computed(() => form.value?.panels || {})
const names = computed(() => ['default', ...Object.keys(panels.value).filter(n => n !== 'default')])
const rows = computed(() => panels.value[panel.value] || [])
const selected = computed(() => rows.value[active.value])
const editable = computed(() => selected.value?.typeName === 'DynamicText')
const panelSpace = computed({
  get: () => form.value.panelSpacers[panel.value] ?? '',
  set(n) {
    if (n === '') delete form.value.panelSpacers[panel.value]
    else form.value.panelSpacers[panel.value] = n
  },
})
const toolItems = computed(() => {
  const q = query.value.trim().toLowerCase()
  return INTERPOLATIONS.filter(i => q
    ? [i.label, i.token, i.group].some(s => s.toLowerCase().includes(q))
    : group.value === i.group || group.value === '全部')
})
const status = computed(() => {
  if (problem.value) return '请检查输入'
  if (saving.value) return '正在保存…'
  if (error.value) return '保存失败'
  if (dirty.value) return auto.value && !leave.value ? '等待自动保存' : '未保存'
  if (savedAt.value) return '已保存 · ' + savedAt.value
  return auto.value ? '自动保存已开启' : '手动保存'
})
watch(form, () => {
  selectPanel('default')
  settings.value = false
  adding.value = false
  newName.value = query.value = nameError.value = ''
  closeGradient()
})

function selectPanel(name) {
  panel.value = name
  active.value = 0
  section.value = '编辑'
  onDragEnd()
}
function addPanel() {
  const name = newName.value.trim()
  if (!name) return nameError.value = '请输入面板名称'
  if (RESERVED_NAMES.includes(name.toLowerCase()) || name in Object.prototype)
    return nameError.value = '该名称已被保留，请换一个名称'
  if (Object.hasOwn(panels.value, name)) return nameError.value = '面板已存在'
  panels.value[name] = []
  selectPanel(name)
  adding.value = false
  nameError.value = newName.value = ''
}
function removePanel(name) {
  if (name === 'default' || !confirm('删除面板「' + name + '」及其全部内容？')) return
  delete panels.value[name]
  delete form.value.panelSpacers[name]
  if (name === panel.value) selectPanel('default')
}
function resetTemplate() {
  if (!confirm('用默认模板替换「' + panel.value + '」的全部内容？')) return
  const data = defaultRows.value.length ? defaultRows.value : DEFAULT_ROWS()
  panels.value[panel.value] = data.map(r => ({ typeName: 'DynamicText', ...r }))
  active.value = 0
}

const keys = new WeakMap()
const fields = new WeakMap()
let sequence = 0
function rowKey(row) {
  if (!keys.has(row)) keys.set(row, ++sequence)
  return keys.get(row)
}
function focusRow(i) {
  active.value = i
  section.value = '编辑'
  nextTick(() => fields.get(selected.value)?.focus())
}
function addLine(copyIndex) {
  if (rows.value.length >= 200) return
  const i = copyIndex == null ? rows.value.length : copyIndex + 1
  const line = copyIndex == null ? { typeName: 'DynamicText', text: '', updateInterval: 60 }
    : JSON.parse(JSON.stringify(rows.value[copyIndex]))
  rows.value.splice(i, 0, line)
  focusRow(i)
}
function removeLine(i) {
  if (rows.value[i].text && !confirm('确定删除第 ' + (i + 1) + ' 行？')) return
  const previous = selected.value
  rows.value.splice(i, 1)
  active.value = previous === undefined || !rows.value.includes(previous)
    ? Math.max(0, Math.min(i, rows.value.length - 1)) : rows.value.indexOf(previous)
}
function moveLine(from, to) {
  if (to < 0 || to >= rows.value.length || from === to) return
  const [row] = rows.value.splice(from, 1)
  rows.value.splice(to, 0, row)
  active.value = to
}
const gradients = computed(() => rows.value.map(row => gradientRanges(row.text || '')))
function gradientLabel(span, line) {
  const text = line.typeName === 'DynamicText' ? interpolate(span.text) : span.text
  return plainGradientText(text).replace(/\[i[^\]]*:[^\]]+\]/g, '').trim() || '渐变'
}
function openGradient(index, span) {
  const wasOpen = active.value === index || expandAll.value
  active.value = index
  const line = selected.value
  if (!line) return
  const source = line.text || ''
  const field = fields.get(line)
  const start = wasOpen ? field?.selectionStart ?? source.length : source.length
  const end = wasOpen ? field?.selectionEnd ?? source.length : source.length
  const targets = gradientTargets(source, start, end, span)
  if (!span && gradients.value[index].length > 1 && start === end && !targets[0]?.colors) {
    targets.unshift(...gradients.value[index].map((g, i) => ({ ...g, label: '第 ' + (i + 1) + ' 段' })))
  }
  selectionError.value = !targets.length ? line : null
  if (!targets.length) {
    focusRow(index)
    return
  }
  gradient.value = { index, targets, source, dynamic: editable.value }
}
function closeGradient() {
  gradient.value = null
  gradientDirty.value = gradientBlocked.value = false
}
function applyGradient(target, code, saveNow) {
  const { index, source } = gradient.value
  const line = rows.value[index]
  line.text = source.slice(0, target.start) + code + source.slice(target.end)
  closeGradient()
  focusRow(index)
  const caret = target.start + code.length
  nextTick(() => fields.get(line)?.setSelectionRange(caret, caret))
  if (saveNow) save()
}
function insert(token) {
  const line = selected.value
  if (!line || !token) return
  const el = fields.get(line)
  const text = line.text || ''
  const start = el?.selectionStart ?? text.length
  const end = el?.selectionEnd ?? start
  line.text = text.slice(0, start) + token + text.slice(end)
  focusRow(active.value)
  nextTick(() => el?.setSelectionRange(start + token.length, start + token.length))
}
const dragIndex = ref(-1)
const dragOverIndex = ref(-1)
const dragOverPos = ref('') // 'before' | 'after'

/**
 * 判定事件目标是否位于交互元素上（文本框/输入框/按钮/下拉框）。
 * 命中则绝不判定拖拽（不启动、不显示指示线、不执行移动），
 * 且不 preventDefault，保持文本框默认行为（文本选择/输入/拖放）。
 */
const isInteractiveTarget = (e) => {
  const el = e.target
  // 文本节点等非元素目标一律视为交互区，避免误判
  if (!el || el.nodeType !== 1) return true
  return !!el.closest('textarea, input, button:not(.sp-summary), select')
}

const onDragStart = (i, e) => {
  // 仅 ⠿ 把手可启动（draggable 只在把手上）；防御性排除交互元素
  if (isInteractiveTarget(e)) { e.preventDefault(); return }
  dragIndex.value = i
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('application/x-status-row', String(i))
  }
}

const onDragOver = (i, e) => {
  if (dragIndex.value < 0 || dragIndex.value === i) return
  // 输入框/控件上不判定（先于 preventDefault，保持文本框默认行为）
  if (isInteractiveTarget(e)) return
  e.preventDefault()
  // 鼠标落在目标行上半 → 插到其前；下半 → 插到其后
  const rect = e.currentTarget.getBoundingClientRect()
  dragOverPos.value = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
  dragOverIndex.value = i
}

const onDrop = (i, e) => {
  const from = dragIndex.value
  const pos = dragOverPos.value
  dragIndex.value = -1
  dragOverIndex.value = -1
  dragOverPos.value = ''
  if (from < 0 || from === i) return
  // 在输入框/控件元素上释放时不执行移动（不 preventDefault）
  if (isInteractiveTarget(e)) return
  e.preventDefault()
  moveLine(from, i - Number(from < i) + Number(pos === 'after'))
}

const onDragEnd = () => {
  dragIndex.value = -1
  dragOverIndex.value = -1
  dragOverPos.value = ''
}


onMounted(async () => {
  try {
    const response = await fetch('/plugins/data-items/client/ID.json')
    if (response.ok) itemData.value = await response.json()
  } catch { /* 物品名称不可用时仍可编辑面板 */ }
})

const itemData = ref(null)

const itemNameOf = (id) => {
  const it = itemData.value?.list?.find(i => i.id === id)
  return it?.chinese || it?.cn || it?.english || `物品(${id})`
}


// ═══════════ 实时预览（当前面板，转义 [c/色值:文字] 颜色与 [i:ID] 物品） ═══════════
const TAG_RE = /\[([^\]]*)\]/g

/** 把 Terraria 富文本解析为片段：[c/色:字] → color，[i:ID]/[i/sX:ID] → item，其余原样 */
const parseRichText = (text) => {
  const segs = []
  TAG_RE.lastIndex = 0
  let last = 0, m
  while ((m = TAG_RE.exec(text))) {
    if (m.index > last) segs.push({ type: 'text', text: text.slice(last, m.index) })
    const inner = m[1]
    if (inner.startsWith('c/')) {
      const rest = inner.slice(2)
      const ci = rest.indexOf(':')
      if (ci > 0) {
        const hex = rest.slice(0, ci).trim()
        if (/^[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(hex)) {
          const color = '#' + (hex.length === 3 ? [...hex].map(ch => ch + ch).join('') : hex).toLowerCase()
          segs.push({ type: 'color', color, text: rest.slice(ci + 1) })
          last = TAG_RE.lastIndex
          continue
        }
      }
    } else if (inner.startsWith('i:') || inner.startsWith('i/s') || inner.startsWith('i/p')) {
      const rest = inner.slice(2).trim()
      // 兼容 [i:ID]、[i/sX:ID|name]、[i/pX:ID|name]（i/s5:757 → s5:757 → 757）
      const mm = rest.match(/^(?:s|p)\d*:(.*)$/)
      const raw = (mm ? mm[1] : rest).trim()
      const id = parseInt(raw, 10)
      if (!isNaN(id) && id > 0) {
        segs.push({ type: 'item', itemId: id, icon: `/plugins/data-items/client/img/img/Item_${id}.png`, fallback: false })
        last = TAG_RE.lastIndex
        continue
      }
    }
    // 其他标签（[n/] [g/] 等）或无法解析的内容：原样文本
    segs.push({ type: 'text', text: m[0] })
    last = TAG_RE.lastIndex
  }
  if (last < text.length) segs.push({ type: 'text', text: text.slice(last) })
  return segs
}


const sample = new Map(INTERPOLATIONS.map(i => [i.token, i.preview]))
sample.set('{RealWorldTime}', sample.get('{SystemTime}'))
const hasBoss = computed(() => rows.value.some(r => r.typeName === 'DynamicText' && r.text?.includes('{CurrentBoss')))
function interpolate(text) {
  return text.replace(/\[i:\{CurrentBossSpawnItemId\}\]|\{\{[^{\s]*?\}\}|\{[^{\s]*?\}/g, token => {
    if (token.startsWith('{{')) return token.slice(1, -1)
    if (token === '{CurrentBossName}') return boss.value
    const id = bossIcons[boss.value]
    if (token === '[i:{CurrentBossSpawnItemId}]') return id ? '[i:' + id + ']' : ''
    if (token === '{CurrentBossSpawnItemId}') return String(id)
    return sample.get(token) ?? token
  })
}
function previewSegments(text, dynamic = editable.value) {
  return parseRichText(renderGradients(text, dynamic ? interpolate : undefined))
}
const summary = computed(() => rows.value.map((row, i) => {
  const dynamic = row.typeName === 'DynamicText'
  const text = row.text || ''
  const parts = previewSegments(text, dynamic)
  const seconds = (row.updateInterval ?? 60) / 60
  return {
    i, parts, label: parts.map(p => p.text || '').join(''),
    interval: dynamic ? (Number.isInteger(seconds) ? seconds + ' 秒' : (row.updateInterval ?? 60) + ' 帧')
      : row.typeName === 'StaticText' ? '静态' : '扩展',
  }
}))
const preview = computed(() => summary.value.slice(0, 20)
  .filter(r => ['DynamicText', 'StaticText'].includes(rows.value[r.i].typeName)))
</script>
<template>
  <div class="sp">
    <UiResource :loading="loading" :error="loadError" @retry="refresh" />
    <template v-if="form && !loading && !loadError">
      <div class="sp-bar">
        <div class="sp-bar-row">
          <h2><Icon name="panel" />状态面板</h2>
          <label class="sp-switch">
            <input type="checkbox" v-model="form.enabled" aria-label="启用状态面板">
            <span>{{ form.enabled ? '已启用' : '已停用' }}</span>
          </label>
          <span class="sp-status" role="status" :class="{ busy: saving, warn: dirty, failed: error || problem }">
            <i v-if="saving || dirty || error || problem"></i><Icon v-else name="check" />{{ status }}
          </span>
          <button class="sp-settings" :aria-expanded="settings" aria-label="面板设置" @click="toggleSettings">
            <Icon name="tune" /><span>设置</span>
          </button>
          <button class="primary sp-save" :disabled="saving || !!problem" @click="save" title="保存配置 (Ctrl + S)">
            <Icon name="save" />{{ saving ? '保存中' : error ? '重试保存' : '保存' }}
          </button>
        </div>
        <p v-if="problem || error" role="alert" class="sp-error">{{ problem || error }}</p>
      </div>
      <section v-if="settings" ref="options" class="sp-options sp-card">
        <label class="sp-switch"><input type="checkbox" v-model="auto">自动保存</label>
        <label>全局行尾空格 <input type="number" v-model.number="form.spacerWidth" min="0" max="500"></label>
        <label>当前面板空格 <input type="number" v-model.number="panelSpace" min="0" max="500" :placeholder="'全局 ' + form.spacerWidth"></label>
        <label>日志等级
          <select v-model="form.logLevel"><option v-for="v in ['NONE', 'ERROR', 'WARNING', 'INFO', 'DEBUG']" :key="v">{{ v }}</option></select>
        </label>
        <p>自动保存会在停止编辑 0.5 秒后提交。行尾空格影响游戏内的水平位置，当前面板留空时沿用全局值。</p>
      </section>
      <nav class="sp-tabs" aria-label="选择面板">
        <div v-for="name in names" :key="name" :class="{ chosen: panel === name }">
          <button :aria-pressed="panel === name" @click="selectPanel(name)">
            <span>{{ name === 'default' ? '默认面板' : name }}</span><small>{{ panels[name]?.length }}</small>
          </button>
          <button v-if="name !== 'default'" class="sp-remove" :aria-label="'删除面板 ' + name" @click="removePanel(name)"><Icon name="close" /></button>
        </div>
        <button class="sp-new" aria-label="新建面板" title="新建面板" :aria-expanded="adding" @click="adding = !adding; nameError = ''; nextTick(() => nameInput?.focus())"><Icon name="plus" /><span>新建面板</span></button>
      </nav>
      <form v-if="adding" class="sp-add" @submit.prevent="addPanel">
        <input ref="nameInput" v-model="newName" placeholder="新面板名称" aria-label="新面板名称" @input="nameError = ''" @keydown.esc="adding = false">
        <button class="primary">创建</button><button type="button" @click="adding = false">取消</button>
        <span v-if="nameError" role="alert">{{ nameError }}</span>
      </form>

      <div class="sp-mobile" aria-label="工作区">
        <button v-for="tab in ['编辑', '预览', '工具']" :key="tab" :aria-pressed="section === tab" @click="section = tab">{{ tab }}</button>
      </div>
      <div class="sp-grid" :data-view="section">
        <section class="sp-card sp-lines">
          <header>
            <h3><Icon name="edit" />面板内容 <small>{{ rows.length }} 行</small></h3>
            <button class="sp-reset" :aria-pressed="expandAll" @click="expandAll = !expandAll">{{ expandAll ? '单行编辑' : '全部展开' }}</button>
            <button class="sp-add-row" :disabled="rows.length >= 200" @click="addLine()"><Icon name="plus" />添加行</button>
          </header>
          <p v-if="!rows.length" class="sp-empty">此面板还没有内容，点击「添加行」开始编辑。</p>
          <p v-if="rows.length > 20" class="sp-warning">游戏内仅显示前 20 行，后面的行仍会保存。</p>
          <div v-for="(line, i) in rows" :key="rowKey(line)" class="line-card"
            :class="{ active: active === i, dragging: dragIndex === i,
              'drop-before': dragOverIndex === i && dragOverPos === 'before',
              'drop-after': dragOverIndex === i && dragOverPos === 'after' }"
            @dragover="onDragOver(i, $event)" @drop="onDrop(i, $event)" @dragend="onDragEnd"
            @focusin="!$event.target.closest('.sp-glance') && (active = i)">
            <div class="sp-glance">
              <span class="drag-handle" title="按住拖动排序" draggable="true" @dragstart="onDragStart(i, $event)"><Icon name="drag" /></span>
              <b>{{ String(i + 1).padStart(2, '0') }}</b>
              <button class="sp-summary" :aria-label="'编辑第 ' + (i + 1) + ' 行'" :aria-expanded="expandAll || i === active"
                :title="summary[i].label" @click="focusRow(i)">
                <span class="sp-row-title">
                  <template v-for="(part, k) in summary[i].parts" :key="k">
                    <img v-if="part.icon" :src="part.icon" :alt="itemNameOf(part.itemId)" />
                    <template v-else>{{ part.text }}</template>
                  </template>
                  <em v-if="!summary[i].parts.length">点击输入文字</em>
                </span>
                <small v-if="i !== active && !expandAll">{{ summary[i].interval }}</small>
              </button>
              <button v-if="['DynamicText','StaticText'].includes(line.typeName)" class="sp-paint"
                :aria-label="'第 ' + (i + 1) + ' 行渐变'" title="选中文字添加渐变，或将光标放在渐变内修改配色"
                @mousedown.prevent @click="openGradient(i)">
                <i v-if="gradients[i].length" class="sp-mini-bar" :style="{ background: gradientBar(gradients[i][0].colors) }"></i>
                <i v-else class="sp-wheel"></i>{{ gradients[i].length ? '调色' : '渐变' }}
              </button>
              <button class="sp-row-edit" :aria-label="'定位第 ' + (i + 1) + ' 行文本'" title="编辑文本" @click="focusRow(i)"><Icon name="edit"/></button>
            </div>
            <div v-show="expandAll || active === i" class="sp-row-body">
              <textarea :ref="el => el ? fields.set(line, el) : fields.delete(line)"
                v-model="line.text" class="line-text" rows="1" :aria-label="'第 ' + (i + 1) + ' 行文本'"
                :placeholder="line.typeName === 'DynamicText' ? '输入文本或插入变量' : '输入固定显示的文本'" @focus="active = i"
                @input="selectionError = null" @select="selectionError = null"></textarea>
              <div class="sp-line-head">
                <select v-model="line.typeName" aria-label="行类型" @change="line.updateInterval ??= 60">
                  <option value="DynamicText">动态文本</option><option value="StaticText">静态文本</option>
                  <option v-if="!['DynamicText','StaticText'].includes(line.typeName)" :value="line.typeName">扩展行</option>
                </select>
                <label v-if="line.typeName === 'DynamicText'" class="sp-delay" title="每 60 帧约为 1 秒">
                  <Icon name="clock" />每<input v-model.number="line.updateInterval" type="number" min="1" max="1000000"
                    :aria-label="'第 ' + (i + 1) + ' 行更新间隔'" placeholder="60" :style="{ width: Math.max(3, String(line.updateInterval ?? 60).length + 1) + 'ch' }">帧
                </label>
                <div class="sp-actions">
                  <button title="上移" aria-label="上移" :disabled="!i" @click.stop="moveLine(i, i - 1)"><Icon name="up" /></button>
                  <button title="下移" aria-label="下移" :disabled="i === rows.length - 1" @click.stop="moveLine(i, i + 1)"><Icon name="down" /></button>
                  <button title="复制行" aria-label="复制行" :disabled="rows.length >= 200" @click.stop="addLine(i)"><Icon name="copy" /></button>
                  <button title="删除" aria-label="删除" class="sp-remove" @click.stop="removeLine(i)"><Icon name="delete" /></button>
                </div>
              </div>
              <div v-if="gradients[i].length > 1" class="sp-ribbons">
                <button v-for="(span, n) in gradients[i]" :key="span.start" :aria-label="'编辑第 ' + (i + 1) + ' 行渐变 ' + (n + 1)"
                  :title="'编辑渐变 · ' + span.text" @click="openGradient(i, span)">
                  <i :style="{ background: gradientBar(span.colors) }"></i>
                  <span>{{ gradientLabel(span, line) }}</span><Icon name="edit"/>
                </button>
              </div>
            </div>
            <p v-if="selectionError === line" class="sp-warning" role="alert">请点击色条单独编辑渐变，或重新选择文字。</p>
          </div>
          <footer>
            <span>每 60 帧约为 1 秒</span>
            <button class="sp-reset" @click="resetTemplate"><Icon name="undo" />恢复默认模板</button>
          </footer>
        </section>

        <div class="sp-side">
          <section class="sp-card sp-preview">
            <header>
              <h3><Icon name="eye" />实时预览</h3>
              <select v-if="hasBoss" v-model="boss" aria-label="Boss 预览示例" title="切换 Boss 示例，不影响实际进度">
                <option v-for="(_, name) in bossIcons" :key="name" :value="name">{{ name }}</option>
              </select>
            </header>
            <div class="preview-box">
              <button v-for="row in preview" :key="row.i" class="preview-line" :class="{ linked: active === row.i }" :title="'编辑第 ' + (row.i + 1) + ' 行'" @click="focusRow(row.i)">
                <template v-for="(seg, si) in row.parts" :key="si">
                  <span v-if="seg.type === 'color'" class="preview-color" :style="{color: seg.color}">{{ seg.text }}</span>
                  <span v-else-if="seg.type === 'item'" :title="itemNameOf(seg.itemId)">
                    <img class="preview-item-icon" :src="seg.icon" :alt="itemNameOf(seg.itemId)" />
                  </span>
                  <span v-else>{{ seg.text }}</span>
                </template>
              </button>
              <p v-if="!preview.length">暂无预览内容</p>
            </div>
            <p class="sp-caption">{{ form.enabled ? '点击预览中的文字可编辑对应行，变量使用示例值。' : '面板已停用，仅在此处预览。' }}</p>
          </section>
          <section class="sp-card sp-tool">
            <header>
              <h3><Icon name="token"/>插入变量</h3>

              <small>{{ selected ? '第 ' + (active + 1) + ' 行' : '请先添加行' }}</small>
            </header>
            <div class="sp-vars">
              <label class="sp-search"><Icon name="search" /><input type="search" placeholder="搜索变量名或代码" aria-label="搜索变量" v-model="query"></label>
              <div v-if="!query.trim()" class="sp-groups">
                <button v-for="g in [...INTERPOLATION_GROUPS, '全部']" :key="g" :aria-pressed="group === g" @click="group = g">{{ g }}</button>
              </div>
              <p v-if="!editable && selected" class="sp-warning">仅动态文本支持变量，请选择动态行。</p>
              <div class="sp-chips">
                <button v-for="it in toolItems" :key="it.token" :disabled="!editable" :title="it.token + ' · 示例 ' + it.preview" @click="insert(it.token)">
                  <span>{{ it.label }}</span><code>{{ it.token }}</code>
                </button>
              </div>
              <p v-if="!toolItems.length" class="sp-empty">没有匹配的变量</p>
            </div>
          </section>
        </div>
      </div>
      <p class="sp-help">游戏内输入 <code>/st</code> 查看面板，<code>/st {{ panel }}</code> 切换到当前面板，<code>/st on</code> 或 <code>/st off</code> 控制显示。</p>
    </template>
    <GradientText v-if="gradient" :session="gradient" :preview-segments="previewSegments" :variables="INTERPOLATIONS"
      :bosses="bossIcons" v-model:boss="boss" :blocked="gradientBlocked" @dirty="gradientDirty = $event"
      @apply="applyGradient" @cancel="closeGradient" />
    <UiModal v-if="leave" :title="saving ? '正在保存配置' : dirty ? '有未保存的修改' : '配置已保存'" :close-on-backdrop="false" @close="finishLeave(false)">
      <div class="sp-dialog">
        <p v-if="saving">正在等待游戏服确认，请稍候。</p>
        <p v-else-if="error || problem" role="alert">{{ problem || error }}</p>
        <p v-else>{{ dirty ? '离开会丢失尚未保存的修改。要先保存当前配置吗？' : '游戏服已确认保存，可以安全离开。' }}</p>
        <footer>
          <button v-if="dirty && !saving" class="danger" @click="finishLeave(true)">放弃修改</button>
          <button @click="finishLeave(false)">继续编辑</button>
          <button class="primary" :disabled="saving || !!problem" @click="saveAndLeave">{{ saving ? '正在保存…' : dirty ? '保存并离开' : '离开' }}</button>
        </footer>
      </div>
    </UiModal>
  </div>
</template>

<style scoped src="./panel.css"></style>
