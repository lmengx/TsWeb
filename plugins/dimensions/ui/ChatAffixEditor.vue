<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { editChatSelection, itemIconUrl } from './chat-rich-text.js'
import { colorPresets, gradientPresets } from './chat-presets.js'
import {
  insertPlainText,
  readEditorSelection,
  renderEditor,
  selectEditorItem,
  serializeEditor,
  setEditorSelection,
  sourceRangeForVisible,
  visibleLength,
} from './chat-editor-dom.js'
const props = defineProps({
  modelValue: { type: String, default: '' },
  label: String,
  description: String,
  ariaLabel: String,
  placeholder: String,
  disabled: Boolean,
})
const emit = defineEmits(['update:modelValue'])
const visual = ref(null),
  panel = ref(''),
  selection = ref({ start: 0, end: 0 }),
  color = ref('#ffd166'),
  query = ref(''),
  items = ref([]),
  loading = ref(false),
  loadError = ref(''),
  error = ref(''),
  canUndo = ref(false),
  canRedo = ref(false)
const hasSelection = computed(() => selection.value.end > selection.value.start)
const matches = computed(() => {
  const term = query.value.trim().toLowerCase()
  return items.value
    .filter(
      (item) =>
        !term ||
        (/^\d+$/.test(term)
          ? item.id === +term
          : [item.chinese, item.cn, item.english, item.internal].some((value) =>
              String(value ?? '')
                .toLowerCase()
                .includes(term),
            )),
    )
    .slice(0, 48)
})
const itemName = (item) =>
  item.chinese || item.cn || item.english || `物品 #${item.id}`
const numericId = computed(() =>
  /^\d+$/.test(query.value.trim()) && +query.value > 0 && +query.value <= 65535
    ? +query.value
    : null,
)
let controller,
  ownerDocument,
  composing = false,
  rendered = ''
const history = [{ value: props.modelValue, selection: { start: 0, end: 0 } }]
let historyIndex = 0
onMounted(() => {
  paint(props.modelValue)
  ownerDocument = visual.value.ownerDocument
  ownerDocument.addEventListener('selectionchange', rememberSelection)
  ownerDocument.addEventListener('pointerdown', dismissPanel)
})
onUnmounted(() => {
  controller?.abort()
  ownerDocument?.removeEventListener('selectionchange', rememberSelection)
  ownerDocument?.removeEventListener('pointerdown', dismissPanel)
})
watch(
  () => props.modelValue,
  (value) => {
    if (value !== rendered && !composing) paint(value)
  },
)
function paint(value) {
  if (!visual.value) return
  renderEditor(visual.value, value)
  rendered = value
}
function rememberSelection() {
  const current = visual.value && readEditorSelection(visual.value)
  if (current) {
    selection.value = current
    history[historyIndex].selection = { ...current }
  }
}
function accept(value, nextSelection, focus = false) {
  if (value.length > 100) {
    error.value = `编辑后为 ${value.length} / 100 字符，请缩短内容后重试。`
    return false
  }
  if (history[historyIndex].value !== value) {
    history.splice(historyIndex + 1)
    history.push({ value, selection: { ...nextSelection } })
    historyIndex++
  }
  syncHistoryActions()
  selection.value = nextSelection
  paint(value)
  emit('update:modelValue', value)
  error.value = ''
  if (focus) {
    visual.value.focus({ preventScroll: true })
    setEditorSelection(visual.value, nextSelection.start, nextSelection.end)
  }
  return true
}
function updateSource(event) {
  if (props.disabled) return
  const value = event.target.value.replace(/[\x00-\x1f\x7f]/g, '')
  if (value !== event.target.value) event.target.value = value
  const end = visibleLength(value)
  accept(value, { start: end, end })
}
function updateVisual(event) {
  if (props.disabled || composing || event?.isComposing) return
  const nextSelection = readEditorSelection(visual.value) || selection.value
  const value = serializeEditor(visual.value)
  if (!accept(value, nextSelection, true)) {
    paint(props.modelValue)
    setEditorSelection(visual.value, selection.value.start, selection.value.end)
  }
}
function finishComposition() {
  composing = false
  updateVisual()
}
function paste(event) {
  if (props.disabled) return
  insertPlainText(
    visual.value,
    event.clipboardData?.getData('text/plain') || '',
  )
  updateVisual()
}
function visualClick(event) {
  const item = event.target.closest?.('[data-chat-item]')
  if (item && visual.value.contains(item) && !props.disabled) {
    visual.value.focus({ preventScroll: true })
    selection.value = selectEditorItem(visual.value, item)
  }
  rememberSelection()
}
function beforeInput(event) {
  if (
    ['insertParagraph', 'insertLineBreak', 'insertFromDrop'].includes(
      event.inputType,
    )
  )
    event.preventDefault()
}
function keys(event) {
  if (props.disabled) return
  if (event.key === 'Enter' && !composing && !event.isComposing)
    event.preventDefault()
  if (
    (event.ctrlKey || event.metaKey) &&
    ['z', 'y'].includes(event.key.toLowerCase()) &&
    !composing
  ) {
    event.preventDefault()
    const direction = event.key.toLowerCase() === 'y' || event.shiftKey ? 1 : -1
    moveHistory(direction)
  }
}
function syncHistoryActions() {
  canUndo.value = historyIndex > 0
  canRedo.value = historyIndex < history.length - 1
}
function moveHistory(direction) {
  if (props.disabled) return
  const next = historyIndex + direction
  if (next < 0 || next >= history.length) return
  historyIndex = next
  const entry = history[historyIndex]
  selection.value = { ...entry.selection }
  paint(entry.value)
  emit('update:modelValue', entry.value)
  error.value = ''
  syncHistoryActions()
  visual.value.focus({ preventScroll: true })
  setEditorSelection(visual.value, selection.value.start, selection.value.end)
}
async function togglePanel(name) {
  panel.value = panel.value === name ? '' : name
  error.value = ''
  if (panel.value !== 'items' || items.value.length || loading.value) return
  loading.value = true
  loadError.value = ''
  controller = new AbortController()
  try {
    const response = await fetch('/plugins/data-items/client/ID.json', {
      signal: controller.signal,
    })
    if (!response.ok) throw new Error('物品目录暂不可用')
    const data = await response.json()
    if (!Array.isArray(data.list)) throw new Error('物品目录格式无效')
    items.value = data.list.filter(
      (item) => Number.isInteger(item.id) && item.id > 0 && item.id <= 65535,
    )
  } catch (cause) {
    if (cause.name !== 'AbortError')
      loadError.value = '物品目录暂不可用，可输入物品 ID 插入，或重新打开重试。'
  } finally {
    loading.value = false
  }
}
async function apply(edit) {
  if (props.disabled) return
  const range = sourceRangeForVisible(
    props.modelValue,
    selection.value.start,
    selection.value.end,
  )
  const next = editChatSelection(props.modelValue, range.start, range.end, edit)
  if (!next) {
    error.value = '请先选中需要着色的文字，物品图标无需着色。'
    return
  }
  const nextSelection = edit.insert
    ? { start: selection.value.start + 1, end: selection.value.start + 1 }
    : { ...selection.value }
  if (!accept(next.value, nextSelection, true)) return
  panel.value = ''
}
function applyColor(value = color.value) {
  if (!/^#[\da-f]{6}$/i.test(value)) {
    error.value = '请输入六位十六进制颜色，例如 #ffd166。'
    return
  }
  color.value = value
  apply({ color: value })
}
function insertItem(id) {
  if (Number.isInteger(id) && id > 0 && id <= 65535)
    apply({ insert: `[i:${id}]` })
}
function applyGradient(preset) {
  apply({ gradient: preset.colors })
}
function closePanel() {
  panel.value = ''
  visual.value?.focus({ preventScroll: true })
  if (visual.value)
    setEditorSelection(visual.value, selection.value.start, selection.value.end)
}
function dismissPanel(event) {
  if (
    panel.value &&
    !visual.value?.closest('.chat-affix-editor')?.contains(event.target)
  )
    panel.value = ''
}
</script>

<template>
  <div
    class="chat-affix-editor"
    :class="{ 'tools-open': panel }"
    @keydown.esc.stop="closePanel"
    @keydown="keys"
  >
    <div class="affix-heading">
      <div class="affix-label">
        <strong class="affix-title">{{ label }}</strong
        ><small v-if="description">{{ description }}</small>
      </div>
      <div class="affix-meta">
        <small
          class="character-count"
          :class="{ 'near-limit': modelValue.length > 85 }"
          title="泰拉代码字符数，含颜色与物品标签"
          >{{ modelValue.length }}<span> / 100</span></small
        >
      </div>
    </div>
    <div class="affix-tools">
      <div
        class="affix-toolbar"
        role="toolbar"
        :aria-label="label + '编辑工具'"
      >
        <button
          type="button"
          class="affix-tool"
          :disabled="disabled"
          :aria-expanded="panel === 'items'"
          @pointerdown.prevent="rememberSelection"
          @click="togglePanel('items')"
        >
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <path
              d="m10 2 7 4v8l-7 4-7-4V6l7-4Zm0 0v8m7-4-7 4-7-4m7 4v8"
            /></svg
          >插入物品
        </button>
        <button
          type="button"
          class="affix-tool"
          aria-label="文字颜色"
          :disabled="disabled || !hasSelection"
          :title="
            hasSelection ? '给选中文字附加颜色' : '先在可视编辑区选中文字'
          "
          :aria-expanded="panel === 'color'"
          @pointerdown.prevent="rememberSelection"
          @click="togglePanel('color')"
        >
          <span
            class="color-tool-mark"
            aria-hidden="true"
            :style="{ borderColor: color }"
            >A</span
          >文字颜色
        </button>
        <button
          type="button"
          class="affix-tool"
          aria-label="彩虹字预设"
          :disabled="disabled || !hasSelection"
          :title="
            hasSelection ? '给选中文字应用逐字渐变' : '先在可视编辑区选中文字'
          "
          :aria-expanded="panel === 'gradient'"
          @pointerdown.prevent="rememberSelection"
          @click="togglePanel('gradient')"
        >
          <span class="rainbow-tool-mark" aria-hidden="true">A</span>彩虹字
        </button>
        <span class="toolbar-spacer" />
        <button
          type="button"
          class="affix-tool history-tool"
          aria-label="撤销"
          title="撤销 Ctrl+Z"
          :disabled="disabled || !canUndo"
          @pointerdown.prevent="rememberSelection"
          @click="moveHistory(-1)"
        >
          ↶
        </button>
        <button
          type="button"
          class="affix-tool history-tool"
          aria-label="重做"
          title="重做 Ctrl+Y / Ctrl+Shift+Z"
          :disabled="disabled || !canRedo"
          @pointerdown.prevent="rememberSelection"
          @click="moveHistory(1)"
        >
          ↷
        </button>
      </div>
      <div v-if="panel === 'color'" class="affix-panel" aria-label="文字颜色">
        <div class="panel-heading">
          <span>文字颜色</span
          ><button
            type="button"
            class="panel-close"
            aria-label="关闭颜色面板"
            @click="closePanel"
          >
            ×
          </button>
        </div>
        <div class="swatches">
          <button
            v-for="preset in colorPresets"
            :key="preset.color"
            type="button"
            class="color-swatch"
            :class="{
              'is-current': color.toLowerCase() === preset.color.toLowerCase(),
            }"
            :title="preset.name + ' · ' + preset.color"
            :aria-label="'使用颜色 ' + preset.color"
            :disabled="disabled || !hasSelection"
            @click="applyColor(preset.color)"
          >
            <span :style="{ background: preset.color }" aria-hidden="true" />{{
              preset.name
            }}
          </button>
        </div>
        <div class="custom-color">
          <input
            v-model="color"
            type="color"
            aria-label="自定义颜色"
            :disabled="disabled"
          /><input
            v-model="color"
            class="color-hex"
            aria-label="颜色色值"
            maxlength="7"
            :disabled="disabled"
            @keydown.enter.prevent="applyColor()"
          /><button
            type="button"
            class="affix-tool"
            :disabled="disabled || !hasSelection"
            @click="applyColor()"
          >
            应用颜色
          </button>
        </div>
      </div>
      <div
        v-if="panel === 'gradient'"
        class="affix-panel"
        aria-label="彩虹渐变预设"
      >
        <div class="panel-heading">
          <span>渐变预设</span
          ><button
            type="button"
            class="panel-close"
            aria-label="关闭渐变面板"
            @click="closePanel"
          >
            ×
          </button>
        </div>
        <div class="gradient-presets">
          <button
            v-for="preset in gradientPresets"
            :key="preset.name"
            type="button"
            class="gradient-preset"
            :aria-label="'应用' + preset.name + '渐变'"
            :disabled="disabled || !hasSelection"
            @click="applyGradient(preset)"
          >
            <span class="gradient-preview"
              ><span
                class="gradient-sample"
                :style="{
                  backgroundImage:
                    'linear-gradient(90deg, ' + preset.colors.join(', ') + ')',
                }"
                aria-hidden="true"
                >泰拉世界</span
              ></span
            >
            <span class="gradient-name">{{ preset.name }}</span>
          </button>
        </div>
        <small class="picker-note"
          >逐字生成泰拉颜色标签，物品保留原色。标签也计入 100
          字符限制，建议选择短语。</small
        >
      </div>
      <div
        v-if="panel === 'items'"
        class="affix-panel item-picker"
        aria-label="选择物品图标"
      >
        <div class="panel-heading">
          <span>物品图标</span
          ><button
            type="button"
            class="panel-close"
            aria-label="关闭物品面板"
            @click="closePanel"
          >
            ×
          </button>
        </div>
        <input
          v-model="query"
          type="search"
          aria-label="搜索物品名称或 ID"
          placeholder="搜索中文、英文名称或物品 ID"
          :disabled="disabled"
          @keydown.enter.prevent="numericId && insertItem(numericId)"
        />
        <p v-if="loading" role="status">正在读取物品目录…</p>
        <p v-else-if="loadError" role="status">{{ loadError }}</p>
        <div v-if="matches.length" class="item-results">
          <button
            v-for="item in matches"
            :key="item.id"
            type="button"
            class="item-choice"
            :disabled="disabled"
            :title="itemName(item) + ' · #' + item.id"
            @click="insertItem(item.id)"
          >
            <img
              :src="itemIconUrl(item.id)"
              alt=""
              loading="lazy"
              @error="$event.target.style.visibility = 'hidden'"
            /><span
              >{{ itemName(item) }}<small>#{{ item.id }}</small></span
            >
          </button>
        </div>
        <p v-else-if="!loading && !loadError">
          未找到物品，试试名称或数字 ID。
        </p>
        <button
          v-if="
            numericId &&
            (!items.length || items.some((item) => item.id === numericId))
          "
          type="button"
          class="affix-tool insert-by-id"
          :disabled="disabled"
          @click="insertItem(numericId)"
        >
          插入物品 #{{ numericId }}
        </button>
        <small class="picker-note"
          >点击物品插入光标处；选中内容时替换选区。</small
        >
      </div>
    </div>
    <div class="editing-surfaces">
      <div class="visual-workspace">
        <div class="surface-caption">
          <strong>可视编辑</strong>
        </div>
        <div
          ref="visual"
          class="affix-visual"
          :contenteditable="!disabled"
          role="textbox"
          :aria-label="ariaLabel + ' 可视编辑'"
          :aria-disabled="disabled"
          aria-multiline="false"
          :data-placeholder="placeholder || '在这里输入文字，或插入物品图标…'"
          spellcheck="false"
          @input="updateVisual"
          @beforeinput="beforeInput"
          @compositionstart="composing = true"
          @compositionend="finishComposition"
          @mouseup="rememberSelection"
          @keyup="rememberSelection"
          @click="visualClick"
          @focus="rememberSelection"
          @paste.prevent="paste"
          @drop.prevent
        />
      </div>
      <div class="code-workspace">
        <div class="surface-caption">
          <strong>泰拉代码</strong><small>双向同步</small>
        </div>
        <textarea
          :value="modelValue"
          :aria-label="ariaLabel"
          :disabled="disabled"
          :placeholder="placeholder || '对应的泰拉聊天代码'"
          maxlength="100"
          rows="3"
          spellcheck="false"
          @input="updateSource"
          @keydown.enter.prevent
        />
      </div>
    </div>
    <p v-if="error" class="affix-error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.chat-affix-editor {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  grid-template-areas: 'heading heading' 'visual code' 'tools code' 'error error';
  grid-template-rows: auto auto minmax(36px, auto) auto;
  gap: 0 24px;
  align-items: start;
  min-width: 0;
  color: var(--text);
}
.chat-affix-editor *,
.chat-affix-editor *::before,
.chat-affix-editor *::after {
  box-sizing: border-box;
}
.affix-heading {
  grid-area: heading;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 24px;
  margin-bottom: 10px;
}
.affix-title {
  font-size: 12px;
  font-weight: 600;
  line-height: 20px;
}
.character-count {
  display: block;
  color: var(--muted);
  font:
    11px/20px ui-monospace,
    Consolas,
    monospace;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.character-count.near-limit {
  color: var(--warn);
}
.affix-tools {
  grid-area: tools;
  position: relative;
  min-width: 0;
}
.affix-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px;
  min-height: 36px;
  padding: 5px 0 0;
}
.chat-affix-editor .affix-tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: auto;
  min-height: 28px;
  margin: 0;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  line-height: 18px;
  font-weight: 400;
  white-space: nowrap;
  cursor: pointer;
}
.chat-affix-editor .affix-tool:hover:not(:disabled),
.chat-affix-editor .affix-tool[aria-expanded='true'] {
  border-color: color-mix(in srgb, var(--accent) 35%, var(--border));
  background: color-mix(in srgb, var(--accent) 8%, var(--surface-solid));
  color: var(--accent);
}
.affix-tool:disabled {
  opacity: 0.4;
  cursor: default;
}
.affix-tool svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4;
}
.color-tool-mark {
  font:
    700 14px/1 Georgia,
    serif;
  border-bottom: 2px solid;
}
.rainbow-tool-mark {
  font:
    700 14px/1 Georgia,
    serif;
  background: linear-gradient(
    90deg,
    #ff6b81,
    #ffd166,
    #67e8d0,
    #74b9ff,
    #c792ea
  );
  background-clip: text;
  color: transparent;
}
.affix-label {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 9px;
}
.affix-label small {
  color: var(--muted);
  font-size: 10px;
}
.toolbar-spacer {
  flex: 1;
}
.chat-affix-editor .history-tool {
  padding-inline: 6px;
  min-width: 26px;
}
.visual-workspace {
  grid-area: visual;
}
.code-workspace {
  grid-area: code;
  padding-left: 24px;
  border-left: 1px solid var(--border);
}
.editing-surfaces {
  display: contents;
}
.visual-workspace,
.code-workspace {
  min-width: 0;
}
.surface-caption {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 20px;
  margin: 0 0 6px;
}
.surface-caption strong {
  font-size: 11px;
  font-weight: 400;
  color: var(--muted);
  line-height: 20px;
}
.surface-caption small {
  color: var(--muted);
  font-size: 10px;
  line-height: 20px;
}
.affix-visual {
  min-height: 70px;
  max-height: 180px;
  overflow-y: auto;
  padding: 16px 14px;
  border: 1px solid #34465b;
  border-radius: 6px;
  background: #172536;
  color: #fff;
  font:
    400 16px/28px system-ui,
    sans-serif;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  cursor: text;
  text-shadow:
    1px 1px #111,
    -1px -1px #111,
    1px -1px #111,
    -1px 1px #111;
  caret-color: #8ce4d8;
}
.affix-visual:empty::before {
  content: attr(data-placeholder);
  pointer-events: none;
  color: #9aaac0;
  font-size: 12px;
  line-height: 20px;
  text-shadow: none;
}
.affix-visual:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: 0;
  border-color: var(--accent);
}
.affix-visual :deep(::selection) {
  background: #5388c9aa;
}
.affix-visual :deep(.rich-item) {
  display: inline-block;
  position: relative;
  vertical-align: middle;
  margin: 0 2px;
  line-height: 1;
  border-radius: 2px;
  cursor: pointer;
}
.affix-visual :deep(.rich-item:hover) {
  outline: 1px solid #7dd3fc;
  background: #6ab9f322;
}
.affix-visual :deep(.rich-item img) {
  width: 22px;
  height: 22px;
  object-fit: contain;
  vertical-align: middle;
  image-rendering: pixelated;
}
.affix-visual :deep(.rich-item small) {
  position: absolute;
  right: -2px;
  bottom: -2px;
  font-size: 9px;
}
.affix-visual[aria-disabled='true'] {
  opacity: 0.55;
  cursor: default;
}
.chat-affix-editor textarea {
  display: block;
  width: 100%;
  min-width: 0;
  height: 100px;
  min-height: 100px;
  max-height: 220px;
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--input);
  color: var(--text);
  font:
    12px/20px ui-monospace,
    Consolas,
    monospace;
  resize: vertical;
  overflow-wrap: anywhere;
}
.chat-affix-editor textarea:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: 0;
  border-color: var(--accent);
}
.chat-affix-editor.tools-open {
  z-index: 5;
}
.affix-panel {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 20;
  width: min(380px, 100%);
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 14px 40px #0005;
  background: var(--surface-solid);
}
.panel-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 20px;
  margin-bottom: 8px;
  color: var(--muted);
  font-size: 11px;
  line-height: 20px;
}
.chat-affix-editor .panel-close {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  min-height: 0;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--muted);
  font: 18px/1 system-ui;
  cursor: pointer;
}
.chat-affix-editor .panel-close:hover {
  color: var(--text);
  background: var(--input);
}
.swatches {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
  margin-bottom: 10px;
}
.chat-affix-editor .color-swatch {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
  min-height: 30px;
  margin: 0;
  padding: 5px 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--input);
  color: var(--text);
  font-family: inherit;
  font-size: 11px;
  line-height: 18px;
  font-weight: 400;
  cursor: pointer;
}
.color-swatch > span {
  flex: 0 0 12px;
  width: 12px;
  height: 12px;
  border-radius: 3px;
  box-shadow: inset 0 0 0 1px #8884;
}
.chat-affix-editor .color-swatch.is-current {
  border-color: var(--accent);
}
.chat-affix-editor .color-swatch:hover,
.chat-affix-editor .gradient-preset:hover,
.chat-affix-editor .item-choice:hover {
  border-color: var(--accent);
}
.custom-color {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 280px;
  max-width: 100%;
}
.custom-color input[type='color'] {
  flex: 0 0 30px;
  width: 30px;
  height: 30px;
  margin: 0;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--input);
  cursor: pointer;
}
.chat-affix-editor .color-hex {
  flex: 1;
  width: 0;
  min-width: 70px;
  font-family: ui-monospace, Consolas, monospace;
}
.custom-color .affix-tool,
.insert-by-id {
  border-color: var(--border);
  background: var(--input);
}
.gradient-presets {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.chat-affix-editor .gradient-preset {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  height: 38px;
  margin: 0;
  padding: 5px 8px;
  border: 1px solid #34435b;
  border-radius: 4px;
  background: #172338;
  color: #d8e1ef;
  font-family: inherit;
  font-size: 11px;
  line-height: 18px;
  font-weight: 400;
  cursor: pointer;
}
.gradient-preview {
  display: block;
  min-width: 0;
}
.gradient-sample {
  display: inline-block;
  color: transparent;
  background-clip: text;
  font-size: 14px;
  line-height: 22px;
  font-weight: 600;
  white-space: nowrap;
}
.gradient-name {
  color: #a8b8ce;
  font-size: 10px;
  line-height: 18px;
  white-space: nowrap;
}
.affix-panel input:not([type='color']) {
  min-width: 0;
  max-width: 100%;
  height: 30px;
  margin: 0;
  padding: 5px 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--input);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  line-height: 18px;
}
.item-picker input[type='search'] {
  display: block;
  width: 100%;
}
.item-results {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  max-height: 196px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  margin: 8px 0;
}
.chat-affix-editor .item-choice {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: 38px;
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--input);
  color: var(--text);
  text-align: left;
  font-family: inherit;
  font-size: 12px;
  line-height: 18px;
  font-weight: 400;
  cursor: pointer;
}
.item-choice img {
  flex: 0 0 22px;
  width: 22px;
  height: 22px;
  object-fit: contain;
  image-rendering: pixelated;
}
.item-choice > span {
  min-width: 0;
  overflow-wrap: anywhere;
}
.item-choice small {
  display: block;
  color: var(--muted);
  font:
    10px/14px ui-monospace,
    Consolas,
    monospace;
}
.picker-note,
.item-picker p {
  display: block;
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 10px;
  line-height: 16px;
}
.insert-by-id {
  margin-top: 6px;
}
.affix-error {
  grid-area: error;
  margin: 7px 0 0;
  color: var(--danger);
  font-size: 12px;
  line-height: 18px;
}
button:focus-visible,
input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
@media (max-width: 1040px) {
  .swatches {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .gradient-preset {
    flex-direction: column;
  }
  .chat-affix-editor .gradient-preset {
    height: 48px;
    gap: 0;
    padding: 3px 6px;
  }
}
@media (max-width: 740px) {
  .chat-affix-editor {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'heading' 'visual' 'tools' 'code' 'error';
    grid-template-rows: auto;
    gap: 10px;
  }
  .affix-heading {
    margin-bottom: 0;
  }
  .affix-toolbar {
    padding: 0;
  }
  .code-workspace {
    padding-left: 0;
    border-left: 0;
  }
  .chat-affix-editor textarea {
    min-height: 78px;
    height: 78px;
  }
  .chat-affix-editor .gradient-preset {
    flex-direction: row;
    height: 38px;
    padding: 5px 8px;
  }
  .gradient-presets {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .item-results {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 420px) {
  .affix-toolbar {
    padding: 4px;
    gap: 2px;
  }
  .chat-affix-editor .affix-tool {
    gap: 4px;
    padding: 4px 5px;
    font-size: 11px;
  }
  .affix-panel {
    padding: 8px;
  }
  .gradient-sample {
    font-size: 13px;
  }
  .chat-affix-editor .gradient-preset {
    flex-direction: column;
    height: 46px;
    gap: 0;
    padding: 3px 4px;
  }
  .item-results {
    grid-template-columns: 1fr;
  }
  .swatches {
    gap: 4px;
  }
  .chat-affix-editor .color-swatch {
    padding: 4px;
    gap: 4px;
    font-size: 10px;
  }
}
</style>
