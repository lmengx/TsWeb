<!-- Demo-only presentation shells; editing mechanics match ChatAffixEditor. -->
<script setup>
import { computed, onMounted, onUnmounted, ref, watch, useId } from 'vue'
import { editChatSelection, itemIconUrl } from '../chat-rich-text.js'
import { colorPresets, gradientPresets } from '../chat-presets.js'
import {
  insertPlainText,
  readEditorSelection,
  renderEditor,
  selectEditorItem,
  serializeEditor,
  setEditorSelection,
  sourceRangeForVisible,
  visibleLength,
} from '../chat-editor-dom.js'
const props = defineProps({
  modelValue: { type: String, default: '' },
  label: String,
  ariaLabel: String,
  placeholder: String,
  disabled: Boolean,
  layout: { type: String, default: 'inline' },
})
const emit = defineEmits(['update:modelValue'])
const codeId = useId()
const visual = ref(null),
  panel = ref(''),
  selection = ref({ start: 0, end: 0 }),
  color = ref('#ffd166'),
  query = ref(''),
  items = ref([]),
  loading = ref(false),
  loadError = ref(''),
  error = ref('')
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
})
onUnmounted(() => {
  controller?.abort()
  ownerDocument?.removeEventListener('selectionchange', rememberSelection)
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
    const next = historyIndex + direction
    if (next < 0 || next >= history.length) return
    historyIndex = next
    const entry = history[historyIndex]
    selection.value = { ...entry.selection }
    paint(entry.value)
    emit('update:modelValue', entry.value)
    error.value = ''
    visual.value.focus({ preventScroll: true })
    setEditorSelection(visual.value, selection.value.start, selection.value.end)
  }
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
function moveHistory(direction) {
  const next = historyIndex + direction
  if (next < 0 || next >= history.length) return
  historyIndex = next
  const entry = history[historyIndex]
  selection.value = { ...entry.selection }
  paint(entry.value)
  emit('update:modelValue', entry.value)
  error.value = ''
  visual.value.focus({ preventScroll: true })
  setEditorSelection(visual.value, selection.value.start, selection.value.end)
}
</script>

<template>
  <section class="demo-rich-editor" :class="'layout-' + layout" @keydown="keys">
    <div
      class="demo-commandbar"
      role="toolbar"
      :aria-label="label + '编辑工具'"
    >
      <button
        type="button"
        :aria-expanded="panel === 'items'"
        @pointerdown.prevent="rememberSelection"
        @click="togglePanel('items')"
      >
        <span aria-hidden="true">◇</span> 物品图标
      </button>
      <button
        type="button"
        :disabled="!hasSelection"
        :aria-expanded="panel === 'color'"
        @pointerdown.prevent="rememberSelection"
        @click="togglePanel('color')"
      >
        <span class="color-symbol" aria-hidden="true">A</span> 文字颜色
      </button>
      <button
        type="button"
        :disabled="!hasSelection"
        :aria-expanded="panel === 'gradient'"
        @pointerdown.prevent="rememberSelection"
        @click="togglePanel('gradient')"
      >
        <span class="rainbow-symbol" aria-hidden="true">A</span> 彩虹预设
      </button>
      <span class="command-spacer" />
      <button
        type="button"
        aria-label="撤销"
        title="撤销 Ctrl+Z"
        @pointerdown.prevent="rememberSelection"
        @click="moveHistory(-1)"
      >
        ↶
      </button>
      <button
        type="button"
        aria-label="重做"
        title="重做 Ctrl+Shift+Z"
        @pointerdown.prevent="rememberSelection"
        @click="moveHistory(1)"
      >
        ↷
      </button>
    </div>

    <div class="demo-visual-pane">
      <div class="pane-caption">
        <span>{{ label }} · 直接编辑</span
        ><small>{{ modelValue.length }} / 100</small>
      </div>
      <div class="demo-stage">
        <div
          ref="visual"
          class="affix-visual"
          contenteditable="true"
          role="textbox"
          :aria-label="ariaLabel + ' 可视编辑'"
          aria-multiline="false"
          data-placeholder="输入文字，或插入物品图标…"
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
        <span v-if="layout === 'workbench'" class="stage-note"
          >点击文字输入 · 拖选文字配色 · 点击图标替换</span
        >
      </div>
      <div v-if="layout === 'workbench'" class="workbench-message">
        <span>消息效果</span><slot name="message" />
      </div>
    </div>

    <div class="demo-code-pane">
      <div class="pane-caption">
        <label :for="codeId">泰拉代码</label><small>双向同步</small>
      </div>
      <textarea
        :id="codeId"
        :value="modelValue"
        :aria-label="ariaLabel"
        maxlength="100"
        rows="3"
        spellcheck="false"
        @input="updateSource"
        @keydown.enter.prevent
      />
      <small class="code-footnote">含标签最多 100 字符</small>
    </div>

    <div
      role="complementary"
      v-if="panel || layout === 'workbench'"
      class="demo-inspector"
      :class="{ 'show-items': panel === 'items' }"
      aria-label="样式与物品"
    >
      <div class="inspector-heading">
        <strong>{{ panel === 'items' ? '物品图标' : '文字样式' }}</strong
        ><button
          v-if="layout !== 'workbench' || panel === 'items'"
          type="button"
          aria-label="关闭工具面板"
          @click="closePanel"
        >
          ×
        </button>
      </div>
      <p class="selection-note" :class="{ active: hasSelection }">
        {{
          hasSelection
            ? '已选 ' + (selection.end - selection.start) + ' 个字符'
            : '先在左侧选中文字，再应用样式'
        }}
      </p>
      <template v-if="panel !== 'items'">
        <section
          v-if="panel === 'color' || layout === 'workbench'"
          class="inspector-section"
        >
          <h4>颜色</h4>
          <div class="demo-swatches">
            <button
              v-for="preset in colorPresets"
              :key="preset.color"
              type="button"
              :aria-label="'使用' + preset.name"
              :title="preset.name"
              :disabled="!hasSelection"
              @click="applyColor(preset.color)"
            >
              <i :style="{ background: preset.color }" /><span>{{
                preset.name
              }}</span>
            </button>
          </div>
          <div class="demo-custom-color">
            <input v-model="color" type="color" aria-label="自定义颜色" /><input
              v-model="color"
              aria-label="颜色色值"
              maxlength="7"
            /><button
              type="button"
              :disabled="!hasSelection"
              @click="applyColor()"
            >
              应用
            </button>
          </div>
        </section>
        <section
          v-if="panel === 'gradient' || layout === 'workbench'"
          class="inspector-section"
        >
          <h4>渐变预设</h4>
          <div class="demo-gradients">
            <button
              v-for="preset in gradientPresets"
              :key="preset.name"
              type="button"
              :aria-label="'应用' + preset.name + '渐变'"
              :disabled="!hasSelection"
              @click="applyGradient(preset)"
            >
              <span
                :style="{
                  backgroundImage:
                    'linear-gradient(90deg,' + preset.colors.join(',') + ')',
                }"
                >泰拉世界</span
              ><small>{{ preset.name }}</small>
            </button>
          </div>
          <p class="tool-footnote">逐字生成颜色标签，建议选择短语。</p>
        </section>
      </template>
      <template v-else>
        <input
          v-model="query"
          type="search"
          class="item-search"
          aria-label="搜索物品名称或 ID"
          placeholder="搜索名称或物品 ID"
          @keydown.enter.prevent="numericId && insertItem(numericId)"
        />
        <p v-if="loading || loadError" role="status">
          {{ loadError || '正在加载物品…' }}
        </p>
        <div class="demo-items">
          <button
            v-for="item in matches"
            :key="item.id"
            type="button"
            class="item-choice"
            :title="itemName(item) + ' #' + item.id"
            @click="insertItem(item.id)"
          >
            <img :src="itemIconUrl(item.id)" alt="" loading="lazy" /><span
              >{{ itemName(item) }}<small>#{{ item.id }}</small></span
            >
          </button>
        </div>
        <p v-if="!matches.length && !loading && !loadError">没有找到物品。</p>
        <button
          v-if="
            numericId &&
            (!items.length || items.some((item) => item.id === numericId))
          "
          type="button"
          @click="insertItem(numericId)"
        >
          插入物品 #{{ numericId }}
        </button>
      </template>
    </div>
    <p v-if="error" class="demo-edit-error" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.pane-caption label {
  display: inline;
  margin: 0;
  line-height: 18px;
}
.demo-rich-editor {
  display: grid;
  position: relative;
  min-width: 0;
  gap: 16px;
  color: var(--text);
}
.demo-rich-editor * {
  box-sizing: border-box;
}
.demo-rich-editor button,
.demo-rich-editor input,
.demo-rich-editor textarea {
  font: inherit;
  color: inherit;
}
.demo-rich-editor button {
  cursor: pointer;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface-solid);
  font-size: 12px;
  line-height: 18px;
  padding: 6px 9px;
}
.demo-rich-editor button:hover:not(:disabled) {
  border-color: var(--accent);
  background: var(--surface-raised);
}
.demo-rich-editor button:disabled {
  opacity: 0.42;
  cursor: default;
}
.demo-rich-editor button:focus-visible,
.demo-rich-editor input:focus-visible,
.demo-rich-editor textarea:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.demo-commandbar {
  grid-area: tools;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px;
  border-bottom: 1px solid var(--border);
}
.demo-commandbar button {
  border-color: transparent;
  background: transparent;
  white-space: nowrap;
}
.demo-commandbar button[aria-expanded='true'] {
  background: var(--surface-raised);
  color: var(--accent);
}
.command-spacer {
  flex: 1;
}
.color-symbol {
  font-weight: 700;
  border-bottom: 2px solid #ffd166;
}
.rainbow-symbol {
  font-weight: 700;
  color: transparent;
  background: linear-gradient(
    100deg,
    #ff6b81,
    #ffd166,
    #67e8d0,
    #74b9ff,
    #c792ea
  );
  background-clip: text;
}
.demo-visual-pane {
  grid-area: visual;
  min-width: 0;
}
.demo-code-pane {
  grid-area: code;
  min-width: 0;
}
.pane-caption {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--muted);
  margin-bottom: 9px;
}
.pane-caption small {
  font:
    10px/18px Consolas,
    monospace;
}
.demo-stage {
  position: relative;
  min-width: 0;
}
.affix-visual {
  min-height: 108px;
  padding: 16px;
  border: 1px solid #34465b;
  border-radius: 7px;
  background: #172536;
  color: white;
  font:
    400 17px/30px system-ui,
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
.affix-visual:focus {
  outline: 1px solid var(--accent);
  border-color: var(--accent);
}
.affix-visual:empty::before {
  content: attr(data-placeholder);
  pointer-events: none;
  color: #8799ae;
  font-size: 13px;
  text-shadow: none;
}
.affix-visual :deep(.rich-item) {
  display: inline-block;
  position: relative;
  vertical-align: middle;
  margin: 0 3px;
  line-height: 1;
  cursor: pointer;
}
.affix-visual :deep(.rich-item:hover) {
  outline: 1px solid var(--accent);
}
.affix-visual :deep(img) {
  width: 24px;
  height: 24px;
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
.demo-code-pane textarea {
  display: block;
  width: 100%;
  height: 108px;
  padding: 13px 14px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--input);
  resize: vertical;
  font:
    12px/21px Consolas,
    monospace;
  overflow-wrap: anywhere;
}
.code-footnote {
  display: block;
  color: var(--muted);
  font-size: 10px;
  margin-top: 7px;
}
.demo-inspector {
  grid-area: inspector;
  padding: 18px;
  background: var(--surface-solid);
  min-width: 0;
}
.inspector-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 26px;
}
.inspector-heading strong {
  font-size: 13px;
  font-weight: 600;
}
.inspector-heading button {
  border: 0;
  padding: 0 5px;
  font-size: 19px;
  background: transparent;
}
.selection-note {
  color: var(--muted);
  font-size: 11px;
  line-height: 18px;
  margin: 4px 0 18px;
}
.selection-note.active {
  color: var(--accent);
}
.inspector-section + .inspector-section {
  margin-top: 24px;
}
.inspector-section h4 {
  font-size: 11px;
  color: var(--muted);
  font-weight: 500;
  margin: 0 0 10px;
}
.demo-swatches {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}
.demo-swatches button {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  border-color: transparent;
  padding: 2px;
  font-size: 10px;
  line-height: 12px;
}
.demo-swatches i {
  display: block;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1px #8884;
}
.demo-custom-color {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-top: 14px;
}
.demo-custom-color input,
.item-search {
  min-width: 0;
  width: 100%;
  height: 32px;
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 5px 8px;
  background: var(--input);
  font-size: 12px;
}
.demo-custom-color input[type='color'] {
  flex: 0 0 32px;
  padding: 3px;
  cursor: pointer;
}
.demo-custom-color input:not([type='color']) {
  flex: 1;
  width: 70px;
  font:
    11px Consolas,
    monospace;
}
.demo-gradients {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}
.demo-gradients button {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 6px 8px;
  background: #172536;
  border-color: #34465b;
}
.demo-gradients button > span {
  font-size: 13px;
  line-height: 16px;
  font-weight: 600;
  background-clip: text;
  color: transparent;
  white-space: nowrap;
}
.demo-gradients small {
  color: #9db0c3;
  font-size: 10px;
  line-height: 12px;
}
.tool-footnote {
  color: var(--muted);
  font-size: 10px;
  line-height: 17px;
  margin: 12px 0 0;
}
.demo-items {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  max-height: 290px;
  overflow-y: auto;
  margin: 10px 0;
}
.demo-items .item-choice {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  text-align: left;
  padding: 7px;
  font-size: 11px;
}
.item-choice img {
  flex: 0 0 24px;
  width: 24px;
  height: 24px;
  object-fit: contain;
  image-rendering: pixelated;
}
.item-choice span {
  min-width: 0;
  overflow-wrap: anywhere;
}
.item-choice small {
  display: block;
  color: var(--muted);
  font-size: 10px;
}
.demo-edit-error {
  grid-area: error;
  color: #ff8c95;
  font-size: 12px;
  margin: 0;
}
.layout-inline {
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  grid-template-areas: 'visual code' 'tools code' 'error error';
  gap: 0 24px;
  grid-template-rows: auto 36px auto;
  align-items: start;
}
.layout-inline .demo-commandbar {
  border: 0;
  padding: 6px 0 0;
  height: 36px;
}
.layout-inline .affix-visual {
  min-height: 70px;
  padding: 17px 14px;
  font-size: 16px;
}
.layout-inline .demo-code-pane {
  border-left: 1px solid var(--border);
  padding-left: 24px;
}
.layout-inline textarea {
  height: 78px;
}
.layout-inline .demo-inspector {
  grid-area: auto;
  position: absolute;
  z-index: 5;
  left: 0;
  top: 127px;
  width: 360px;
  max-width: 100%;
  border: 1px solid var(--border);
  border-radius: 9px;
  box-shadow: 0 15px 45px #0005;
}
.layout-workbench {
  grid-template-columns: minmax(0, 1fr) 270px;
  grid-template-areas: 'tools inspector' 'visual inspector' 'code inspector' 'error inspector';
  gap: 0;
}
.layout-workbench .demo-visual-pane {
  padding: 24px;
}
.layout-workbench .demo-stage {
  background: #122131;
  border: 1px solid #34465b;
  border-radius: 8px;
  padding: 45px 28px 52px;
}
.layout-workbench .affix-visual {
  min-height: 76px;
  background: #1c2e42;
  font-size: 21px;
  line-height: 32px;
  padding: 21px 18px;
}
.stage-note {
  position: absolute;
  bottom: 15px;
  left: 0;
  right: 0;
  text-align: center;
  font-size: 10px;
  color: #8fa5bb;
}
.workbench-message {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 21px;
  font-size: 11px;
  color: var(--muted);
}
.workbench-message :deep(.terraria-text) {
  display: block;
  background: #132232;
  padding: 10px 13px;
  border-radius: 5px;
  font-size: 12px;
}
.layout-workbench .demo-code-pane {
  padding: 0 24px 24px;
}
.layout-workbench .demo-inspector {
  border-left: 1px solid var(--border);
}
.layout-workbench .demo-edit-error {
  padding: 0 24px 14px;
}
.layout-focus {
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  grid-template-areas: 'tools tools' 'visual code' 'error error';
  gap: 20px;
}
.layout-focus .demo-commandbar {
  padding: 0 0 12px;
}
.layout-focus .affix-visual,
.layout-focus textarea {
  min-height: 200px;
}
.layout-focus .affix-visual {
  padding: 32px 22px;
  font-size: 21px;
  line-height: 36px;
}
.layout-focus .demo-inspector {
  grid-area: auto;
  position: absolute;
  z-index: 5;
  top: 48px;
  left: 0;
  width: 360px;
  max-width: 100%;
  border: 1px solid var(--border);
  border-radius: 9px;
  box-shadow: 0 15px 45px #0005;
}
@media (max-width: 760px) {
  .layout-inline,
  .layout-focus {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'tools' 'visual' 'code' 'error';
    gap: 14px;
    grid-template-rows: auto;
  }
  .layout-inline .demo-code-pane {
    padding: 0;
    border: 0;
  }
  .layout-inline .demo-inspector {
    top: 44px;
  }
  .layout-workbench {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: 'tools' 'visual' 'inspector' 'code' 'error';
  }
  .layout-workbench .demo-inspector {
    border-left: 0;
    border-top: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
    margin-bottom: 20px;
  }
  .layout-workbench .demo-visual-pane {
    padding: 18px;
  }
  .layout-workbench .demo-stage {
    padding: 30px 16px 46px;
  }
  .layout-workbench .demo-code-pane {
    padding: 0 18px 18px;
  }
  .layout-workbench .demo-swatches {
    grid-template-columns: repeat(8, minmax(0, 1fr));
  }
  .layout-workbench .demo-gradients {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .demo-commandbar {
    flex-wrap: wrap;
    padding: 6px;
  }
  .demo-commandbar button {
    padding: 6px 7px;
    font-size: 11px;
  }
  .layout-focus .affix-visual,
  .layout-focus textarea {
    min-height: 108px;
  }
}
@media (max-width: 430px) {
  .layout-workbench .demo-swatches {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .layout-workbench .demo-gradients {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
