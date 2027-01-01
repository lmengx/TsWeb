<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { UiModal } from '@tsweb/client'
import Icon from './PanelIcon.vue'
import { gradientBar, gradientTemplate, plainGradientText } from './gradient.js'

const props = defineProps({
  session: { type: Object, required: true },
  previewSegments: { type: Function, required: true },
  variables: Array, bosses: Object, boss: String, blocked: Boolean,
})
const emit = defineEmits(['apply', 'cancel', 'dirty', 'update:boss'])
// Keep the original palette list in the same order as the legacy editor.
const presets = [
  { name: '彩虹', colors: ['ff0000', 'ffa500', 'ffff00', '00ff00', '0000ff', '4b0082', '9400d3'] },
  { name: '热力', colors: ['0000ff', '00ffff', '00ff00', 'ffff00', 'ff8000', 'ff0000'] },
  { name: '终端', colors: ['000000', '008000', '00ff00'] },
  { name: '灰色渐变', colors: ['ffffff', 'c8c8c8', '969696', '646464', '323232', '000000'] },
  { name: '组合', colors: ['ff0080', '8000ff', '0080ff', '00ff80', '80ff00', 'ff8000'] },
  { name: '日落', colors: ['ff5127', 'ff7745', 'ffb347', 'ff6b95', '8e54e9'] },
  { name: '极光', colors: ['00f260', '64f5a8', '2bd2ff', '7b68ee', '9b59b6'] },
  { name: '糖果', colors: ['ff9a9e', 'ffc3a0', 'fff5c3', 'd4fc79', 'a1c4fd'] },
  { name: '火焰', colors: ['ff0000', 'ff4500', 'ff8c00', 'ffa500', 'ffd700'] },
  { name: '海洋', colors: ['000428', '004e92', '00b4db', '48c9b0', '7fffd4'] },
  { name: '森林', colors: ['134e5e', '1e8449', '27ae60', '7dcea0', 'a9dfbf'] },
  { name: '梦幻紫', colors: ['667eea', '764ba2', 'a855f7', 'd946ef', 'f0abfc'] },
  { name: '冰霜', colors: ['e0eafc', 'cfdef3', 'a1c4fd', '76b2fe', '3b82f6'] },
  { name: '金色', colors: ['ffd700', 'ffc107', 'ffa000', 'f57c00', 'e65100'] },
  { name: '霓虹', colors: ['ff00ff', '00ffff', '39ff14', 'ffff00', '8a2be2'] },
  { name: '晴空', colors: ['5cf4df', '62b8ff', 'b7a2ff'] },
  { name: '蜜桃', colors: ['ffcd79', 'ff798a', 'ef87ff'] },
]
const { targets, index, source, dynamic } = props.session
const current = ref(0)
const target = computed(() => targets[current.value])
const editing = computed(() => !!target.value.colors)
const drafts = ref(targets.map(t => t.colors ? t.text : plainGradientText(t.text)))
const initial = [...drafts.value]
const body = computed({ get: () => drafts.value[current.value], set: value => drafts.value[current.value] = value })
const input = ref()
const initialPalette = computed(() => target.value.colors || presets[0].colors)
const palette = ref([...initialPalette.value])
const originalColors = computed(() => initialPalette.value.join(' '))
const active = ref(0)
const hex = ref(palette.value[0])
const valid = computed(() => /^[0-9a-f]{6}$/i.test(hex.value))
const nested = computed(() => /<\/?gradient\b/i.test(body.value))
const invalid = computed(() => nested.value || !valid.value || !body.value)
const dirty = computed(() => !valid.value || palette.value.join(' ') !== originalColors.value ||
  drafts.value.some((text, i) => text !== initial[i]))
watch(dirty, value => emit('dirty', value), { flush: 'sync' })
const code = computed(() => gradientTemplate(body.value, palette.value))
const rendered = computed(() => source.slice(0, target.value.start) + code.value + source.slice(target.value.end))
const preview = computed(() => props.previewSegments(rendered.value, dynamic))
const grouped = computed(() => {
  const groups = {}
  for (const item of props.variables) (groups[item.group] ??= []).push(item)
  return groups
})
const chosen = computed(() => presets.find(p => p.colors.join(' ') === palette.value.join(' '))?.name)
const changedColors = computed(() => !valid.value || palette.value.join(' ') !== originalColors.value)
const rgb = computed(() => [0, 2, 4].map(offset => parseInt(palette.value[active.value].slice(offset, offset + 2), 16)))
function updateChannel(i, event) {
  const channels = [...rgb.value]
  channels[i] = Math.max(0, Math.min(255, Math.round(Number(event.target.value) || 0)))
  event.target.value = String(channels[i])
  setHex(channels.map(n => n.toString(16).padStart(2, '0')).join(''))
}
const feedback = ref('')
let timer
onMounted(() => document.addEventListener('keydown', shortcut, true))
onUnmounted(() => {
  document.removeEventListener('keydown', shortcut, true)
  clearTimeout(timer)
})

function select(i) {
  active.value = i
  hex.value = palette.value[i]
}
function setHex(value) {
  hex.value = value.trim().replace(/^#/, '')
  if (valid.value) palette.value[active.value] = hex.value.toLowerCase()
}
function preset(p) {
  palette.value = [...p.colors]
  select(0)
}
function switchTarget(i) {
  if (current.value === i) return
  const updatePalette = targets[i].colors || target.value.colors
  if ((body.value !== initial[current.value] || (updatePalette && changedColors.value)) &&
      !confirm('切换会放弃当前渐变的修改，继续吗？')) return
  body.value = initial[current.value]
  current.value = i
  if (updatePalette) preset({ colors: initialPalette.value })
}
function reverse() {
  palette.value.reverse()
  select(palette.value.length - 1 - active.value)
}
function addColor() {
  const i = active.value
  const a = parseInt(palette.value[i], 16)
  const b = parseInt(palette.value[i + 1] ?? palette.value[i], 16)
  const color = [16, 8, 0].map(s => Math.round(((a >> s & 255) + (b >> s & 255)) / 2).toString(16).padStart(2, '0')).join('')
  palette.value.splice(i + 1, 0, color)
  select(i + 1)
}
function removeColor() {
  palette.value.splice(active.value, 1)
  select(Math.min(active.value, palette.value.length - 1))
}
function move(from, to) {
  if (from < 0 || to < 0 || to >= palette.value.length) return
  palette.value.splice(to, 0, palette.value.splice(from, 1)[0])
  select(to)
}
const dragging = ref(-1)
function addVariable(event) {
  const token = event.target.value
  if (!token) return
  const { selectionStart: start, selectionEnd: end } = input.value
  body.value = body.value.slice(0, start) + token + body.value.slice(end)
  event.target.value = ''
  nextTick(() => {
    input.value.focus()
    input.value.setSelectionRange(start + token.length, start + token.length)
  })
}
async function copy() {
  try {
    await navigator.clipboard.writeText(code.value)
    feedback.value = '已复制'
  } catch { feedback.value = '请手动复制' }
  clearTimeout(timer)
  timer = setTimeout(() => { feedback.value = '' }, 2000)
}
function apply(remove = false, save = false) {
  if ((!remove && invalid.value) || (remove && !body.value)) return
  emit('apply', target.value, remove ? body.value : code.value, save)
}
function shortcut(event) {
  if (!event.target.closest?.('.ui-modal:has(.sp-gradient)')) return
  if (!(event.metaKey || event.ctrlKey) || !['s', 'enter'].includes(event.key.toLowerCase())) return
  event.stopPropagation()
  event.preventDefault()
  if (!event.repeat) apply(false, event.key.toLowerCase() === 's')
}
function close() {
  if (!dirty.value || confirm('放弃这次渐变编辑？')) emit('cancel')
}
</script>

<template>
  <UiModal :title="'第 ' + (index + 1) + ' 行 · ' + (editing ? '编辑渐变' : '添加渐变')" :close-on-backdrop="false" @close="close">
    <div class="sp-gradient">
      <div class="gd-content">
        <div class="gd-stage">
          <div class="gd-heading">
            <span><Icon name="eye" /> 游戏内效果</span>
            <select v-if="dynamic && rendered.includes('{CurrentBoss')" :value="boss" aria-label="渐变内 Boss 预览" @change="emit('update:boss', $event.target.value)">
              <option v-for="(_, name) in bosses" :key="name">{{ name }}</option>
            </select>
            <small v-else>{{ dynamic ? '变量使用示例值' : '静态文本' }}</small>
          </div>
          <div class="preview-area">
            <template v-for="(seg, i) in preview" :key="i">
              <img v-if="seg.type === 'item'" :src="seg.icon" :alt="'物品 ' + seg.itemId">
              <span v-else :style="{ color: seg.color }">{{ seg.text }}</span>
            </template>
            <small v-if="!preview.length">输入文字即可预览</small>
          </div>

        </div>
        <div class="gd-group gd-text">
          <div class="gd-heading">
            <div v-if="targets.length > 1" class="gd-tabs">
              <button v-for="(t, i) in targets" :key="t.label" :aria-pressed="current === i" @click="switchTarget(i)">{{ t.label }}</button>
            </div>
            <strong v-else>{{ editing ? '渐变内容' : target.label }}</strong>
            <select v-if="dynamic" class="gd-var" aria-label="插入渐变变量" @change="addVariable">
              <option value="">＋ 插入变量</option>
              <optgroup v-for="(items, group) in grouped" :key="group" :label="group">
                <option v-for="item in items" :value="item.token" :key="item.token">{{ item.label }}</option>
              </optgroup>
            </select>
          </div>
          <textarea ref="input" v-model="body" class="input-textarea" rows="2" aria-label="渐变内容"
            :placeholder="dynamic ? '输入文字，或插入变量' : '输入固定文字'"></textarea>
          <p v-if="nested" role="alert">渐变不能嵌套，请只填写标签内的内容。</p>
          <p v-else-if="initial[current] !== target.text">已提取旧色码内的文字，应用后会替换原配色。</p>
          <p v-else>{{ dynamic ? '按变量实际字数上色，物品图标保持原样。' : '静态行中的变量会按原文显示。' }}</p>
        </div>
        <section class="gd-library" aria-label="渐变预设">
          <div class="gd-heading">
            <strong>渐变预设 <small>{{ presets.length }}</small></strong>
            <button class="gd-link" :disabled="!changedColors" @click="preset({ colors: initialPalette })"><Icon name="undo"/>还原配色</button>
          </div>
          <div class="gd-presets">
            <button v-for="p in presets" :key="p.name" :aria-pressed="chosen === p.name" @click="preset(p)">
              <i :style="{ background: gradientBar(p.colors) }"></i><span>{{ p.name }}</span><Icon v-if="chosen === p.name" name="check" />
            </button>
          </div>
        </section>
        <div class="gd-group gd-editor">
          <div class="gd-heading">
            <strong>{{ chosen || '自定义配色' }} <small>{{ palette.length }} 色</small></strong>
            <button class="gd-link" :disabled="palette.length === 1" @click="reverse"><Icon name="undo"/>反向渐变</button>
          </div>
          <div class="gd-ramp" :style="{ background: gradientBar(palette) }"></div>
          <div class="gd-colors">
            <button v-for="(color, i) in palette" :key="i" :aria-pressed="i === active" :title="'#' + color"
              :aria-label="'颜色 ' + (i + 1)" :style="{ '--swatch': '#' + color }" draggable="true"
              @dragstart="dragging = i" @dragend="dragging = -1" @dragover.prevent @drop.prevent="move(dragging, i)"
              @click="select(i)"><Icon v-if="i === active" name="check"/></button>
            <button class="gd-add" title="添加颜色" aria-label="添加颜色" @click="addColor"><Icon name="plus"/></button>
          </div>
          <div class="gd-adjust">
            <label class="gd-picker" :style="{ background: '#' + palette[active] }" title="选择颜色">
              <input type="color" :value="'#' + palette[active]" aria-label="选择颜色" @input="setHex($event.target.value)">
            </label>
            <label class="gd-hex">#<input type="text" aria-label="十六进制颜色" :value="hex" spellcheck="false" maxlength="7"
              :aria-invalid="!valid" @input="setHex($event.target.value)" /></label>
            <div class="gd-order">
              <button aria-label="左移颜色" title="左移颜色" :disabled="!active" @click="move(active, active - 1)"><Icon name="up"/></button>
              <button aria-label="右移颜色" title="右移颜色" :disabled="active === palette.length - 1" @click="move(active, active + 1)"><Icon name="down"/></button>
              <button aria-label="删除颜色" title="删除颜色" :disabled="palette.length === 1" @click="removeColor"><Icon name="delete"/></button>
            </div>
          </div>
          <div class="gd-rgb">
            <label v-for="(value,i) in rgb" :key="i" :style="{ '--channel': ['#f57882','#48c393','#609af6'][i] }">
              {{ 'RGB'[i] }}
              <input type="number" :aria-label="'RGB'[i] + ' 通道'" min="0" max="255" :value="value" @change="updateChannel(i, $event)">
            </label>
          </div>
          <p v-if="!valid" role="alert">请输入六位十六进制色值，例如 00ff00。</p>
        </div>
        <details class="gd-code">
          <summary>查看渐变标签</summary>
          <textarea class="output-textarea" aria-label="渐变标签" rows="3" readonly :value="code" @focus="$event.target.select()"></textarea>
          <button @click="copy" :disabled="invalid">{{ feedback || '复制标签' }}</button>
        </details>
      </div>
      <div class="gd-footer">
        <p v-if="blocked" role="alert">渐变尚未应用，请先应用或取消本次编辑。</p>
        <button v-if="editing" class="gd-remove" :disabled="!body || nested" @click="apply(true)">移除渐变</button>
        <button @click="emit('cancel')">取消</button>
        <button class="primary" :disabled="invalid" @click="apply()"><Icon name="check" />应用渐变</button>
      </div>
    </div>
  </UiModal>
</template>

<style scoped src="./gradient.css"></style>
