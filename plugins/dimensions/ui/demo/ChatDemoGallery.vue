<script setup>
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import AffixDemoEditor from './AffixDemoEditor.vue'
import TerrariaText from '../TerrariaText.vue'

const versions = [
  {
    id: 'a',
    letter: 'A',
    name: '频道内编辑',
    subtitle: '在频道里直接改，代码放在旁边',
    detail: '前缀、后缀同时展开；工具按需打开。',
    icon: 'inline',
  },
  {
    id: 'b',
    letter: 'B',
    name: '样式工作台',
    subtitle: '一块画布，常驻的颜色与预设',
    detail: '左侧切换字段，中央编辑，右侧调整样式。',
    icon: 'studio',
  },
  {
    id: 'c',
    letter: 'C',
    name: '专注编辑窗',
    subtitle: '先看整条消息，再打开独立编辑器',
    detail: '编辑时进入弹窗，应用后回到频道；可取消。',
    icon: 'dialog',
  },
]
const storageKey = 'dimensions-chat-three-demos-v1'
const seed = () => ({
  prefix: '[i:29][c/67e8d0:泰拉世界] ',
  suffix: ' [c/ffd166:欢迎]',
})
const fresh = () => ({ a: seed(), b: seed(), c: seed() })
let initial
try {
  initial = JSON.parse(localStorage.getItem(storageKey))
} catch {
  /* independent demo drafts */
}
const drafts = reactive(fresh())
for (const id of ['a', 'b', 'c'])
  for (const field of ['prefix', 'suffix']) {
    const value = initial?.[id]?.[field]
    if (typeof value === 'string' && value.length <= 100)
      drafts[id][field] = value
  }
const params = new URLSearchParams(location.search)
const active = ref(
  ['a', 'b', 'c'].includes(params.get('demo')) ? params.get('demo') : 'a',
)
const field = ref('prefix'),
  light = ref(localStorage.getItem(storageKey + '-theme') === 'light'),
  epoch = ref(0),
  notice = ref('')
const current = computed(() => versions.find((v) => v.id === active.value))
const fieldName = computed(() => (field.value === 'prefix' ? '前缀' : '后缀'))
const message = (id) =>
  drafts[id].prefix + '向导：一起去探索地下世界吧！' + drafts[id].suffix
watch(
  drafts,
  () => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(drafts))
      notice.value = ''
    } catch {
      notice.value = '浏览器无法保存草稿，请保留页面。'
    }
  },
  { deep: true },
)
watch(
  light,
  (value) => {
    document.documentElement.style.colorScheme = value ? 'light' : 'dark'
    document.documentElement.dataset.theme = value ? 'light' : 'dark'
    try {
      localStorage.setItem(storageKey + '-theme', value ? 'light' : 'dark')
    } catch {
      /* theme remains usable */
    }
  },
  { immediate: true },
)
function choose(id) {
  active.value = id
  field.value = 'prefix'
  const url = new URL(location.href)
  url.searchParams.set('demo', id)
  history.replaceState(null, '', url)
}
function reset() {
  drafts[active.value] = seed()
  epoch.value++
  notice.value = '已恢复本方案的示例。'
}

const dialog = ref(null),
  modalValue = ref(''),
  modalField = ref('prefix'),
  returnFocus = ref(null)
const modalName = computed(() =>
  modalField.value === 'prefix' ? '前缀' : '后缀',
)
async function openEditor(name, event) {
  modalField.value = name
  modalValue.value = drafts.c[name]
  returnFocus.value = event.currentTarget
  epoch.value++
  await nextTick()
  dialog.value.showModal()
}
function closeEditor() {
  dialog.value.close()
  returnFocus.value?.focus()
}
function applyEditor() {
  drafts.c[modalField.value] = modalValue.value
  closeEditor()
}
function backdrop(event) {
  if (event.target === dialog.value) closeEditor()
}
function modalPreview() {
  return (
    (modalField.value === 'prefix' ? modalValue.value : drafts.c.prefix) +
    '向导：一起去探索地下世界吧！' +
    (modalField.value === 'suffix' ? modalValue.value : drafts.c.suffix)
  )
}
onMounted(() => {
  document.title = '维度 · 三种聊天编辑器方案'
})
</script>

<template>
  <main class="dimensions demo-gallery">
    <header class="gallery-heading">
      <div>
        <div class="gallery-eyebrow">维度 / 聊天频道</div>
        <h1>选一种顺手的编辑方式<span>3 个交互 Demo</span></h1>
      </div>
      <button type="button" class="theme-button" @click="light = !light">
        {{ light ? '☾ 深色' : '☼ 浅色' }}
      </button>
    </header>

    <nav class="demo-choices" aria-label="选择编辑器方案">
      <button
        v-for="version in versions"
        :key="version.id"
        type="button"
        :class="{ chosen: active === version.id }"
        :aria-pressed="active === version.id"
        @click="choose(version.id)"
      >
        <span class="choice-letter">{{ version.letter }}</span>
        <span class="choice-copy"
          ><strong>{{ version.name }}</strong
          ><small>{{ version.subtitle }}</small></span
        >
        <span class="layout-mini" :class="version.icon" aria-hidden="true"
          ><i /><i /><i
        /></span>
      </button>
    </nav>
    <div class="version-intro">
      <p>
        <strong>{{ current.letter }} / {{ current.name }}</strong
        >{{ current.detail }}
      </p>
      <button type="button" @click="reset">恢复示例</button>
    </div>

    <section
      v-if="active === 'a'"
      class="inline-demo demo-frame"
      aria-label="方案 A 频道内编辑"
    >
      <div role="complementary" class="channel-nav">
        <span class="nav-label">聊天频道</span
        ><button type="button" class="nav-current">
          <span class="hash">#</span> 公共频道 <small>01</small>
        </button>
        <p>1 个服务器加入此频道</p>
        <div class="server-link"><i />大厅<span>hall</span></div>
      </div>
      <div class="inline-main">
        <header class="context-heading">
          <div>
            <span class="small-label">公共频道</span>
            <h2>大厅的聊天样式</h2>
          </div>
          <span class="context-dot">本地草稿</span>
        </header>
        <div class="inline-field">
          <h3>消息前缀<small>显示在玩家名称前</small></h3>
          <AffixDemoEditor
            :key="'a-prefix-' + epoch"
            v-model="drafts.a.prefix"
            layout="inline"
            label="前缀"
            aria-label="A 前缀"
          />
        </div>
        <div class="inline-field">
          <h3>消息后缀<small>显示在消息末尾</small></h3>
          <AffixDemoEditor
            :key="'a-suffix-' + epoch"
            v-model="drafts.a.suffix"
            layout="inline"
            label="后缀"
            aria-label="A 后缀"
          />
        </div>
        <div class="inline-result">
          <span class="small-label">完整消息</span>
          <div><TerrariaText :text="message('a')" /></div>
        </div>
      </div>
    </section>

    <section
      v-else-if="active === 'b'"
      class="studio-demo demo-frame"
      aria-label="方案 B 样式工作台"
    >
      <header class="studio-heading">
        <span
          ><span class="hash">#</span> 公共频道
          <span class="crumb">/</span> 大厅</span
        ><span class="small-label">样式工作台</span>
      </header>
      <div class="studio-body">
        <div role="complementary" class="studio-fields">
          <span class="nav-label">编辑字段</span
          ><button
            type="button"
            :class="{ 'field-current': field === 'prefix' }"
            @click="field = 'prefix'"
          >
            <span class="field-glyph">T¹</span
            ><span>消息前缀<small>玩家名称前</small></span></button
          ><button
            type="button"
            :class="{ 'field-current': field === 'suffix' }"
            @click="field = 'suffix'"
          >
            <span class="field-glyph">T₂</span
            ><span>消息后缀<small>消息末尾</small></span>
          </button>
          <p>选中文字后，直接从右侧选择颜色或渐变。</p>
        </div>
        <AffixDemoEditor
          :key="'b-' + field + '-' + epoch"
          v-model="drafts.b[field]"
          layout="workbench"
          :label="fieldName"
          :aria-label="'B ' + fieldName"
          ><template #message><TerrariaText :text="message('b')" /></template
        ></AffixDemoEditor>
      </div>
    </section>

    <section
      v-else
      class="focus-demo demo-frame"
      aria-label="方案 C 专注编辑窗"
    >
      <div class="focus-settings">
        <header class="context-heading">
          <div>
            <span class="small-label">公共频道 / 大厅</span>
            <h2>消息外观</h2>
          </div>
        </header>
        <p class="focus-description">
          每个字段独立编辑，确认效果后应用到频道。
        </p>
        <div class="affix-setting">
          <div><strong>消息前缀</strong><small>玩家名称前</small></div>
          <div class="setting-value">
            <TerrariaText :text="drafts.c.prefix" /><span
              v-if="!drafts.c.prefix"
              >尚未设置</span
            >
          </div>
          <button type="button" @click="openEditor('prefix', $event)">
            编辑前缀 <span aria-hidden="true">↗</span>
          </button>
        </div>
        <div class="affix-setting">
          <div><strong>消息后缀</strong><small>消息末尾</small></div>
          <div class="setting-value">
            <TerrariaText :text="drafts.c.suffix" /><span
              v-if="!drafts.c.suffix"
              >尚未设置</span
            >
          </div>
          <button type="button" @click="openEditor('suffix', $event)">
            编辑后缀 <span aria-hidden="true">↗</span>
          </button>
        </div>
        <div class="focus-help">
          <span aria-hidden="true">↗</span>
          <p>打开编辑窗后，可直接修改彩字和物品图标，也可手动调整右侧代码。</p>
        </div>
      </div>
      <div role="complementary" class="focus-preview">
        <div class="preview-label">
          <span class="live-dot" />消息预览<span>大厅</span>
        </div>
        <div class="chat-transcript">
          <p class="chat-system">向导加入了公共频道。</p>
          <p class="previous-message">护士：出发前记得补充生命值。</p>
          <div class="active-message">
            <TerrariaText :text="message('c')" />
          </div>
          <div class="chat-input-mock">按 Enter 打开聊天<span>↵</span></div>
        </div>
        <p class="preview-footnote">应用编辑后，消息会在这里更新。</p>
      </div>
    </section>

    <footer class="gallery-footer">
      <span role="status">{{
        notice || '三版草稿分别保存在本机浏览器，可随时切换比较。'
      }}</span
      ><span>只影响试用页</span>
    </footer>

    <dialog
      ref="dialog"
      class="focus-dialog"
      @cancel.prevent="closeEditor"
      @click="backdrop"
    >
      <div class="dialog-content">
        <header class="dialog-heading">
          <div>
            <span class="small-label">大厅 / 公共频道</span>
            <h2>编辑消息{{ modalName }}</h2>
          </div>
          <button type="button" aria-label="关闭编辑窗" @click="closeEditor">
            ×
          </button>
        </header>
        <AffixDemoEditor
          :key="'c-' + modalField + '-' + epoch"
          v-model="modalValue"
          layout="focus"
          :label="modalName"
          :aria-label="'C ' + modalName"
        />
        <div class="dialog-preview">
          <span class="small-label">完整消息</span>
          <div><TerrariaText :text="modalPreview()" /></div>
        </div>
        <footer class="dialog-footer">
          <span>应用后更新频道草稿</span
          ><button type="button" @click="closeEditor">取消</button
          ><button type="button" class="primary-button" @click="applyEditor">
            应用{{ modalName }}
          </button>
        </footer>
      </div>
    </dialog>
  </main>
</template>

<style scoped>
.demo-gallery {
  max-width: 1192px;
  margin: auto;
  padding: 24px 28px;
  color: var(--text);
  font:
    13px/1.6 'Microsoft YaHei',
    system-ui,
    sans-serif;
}
.demo-gallery *,
.demo-gallery *::before,
.demo-gallery *::after {
  box-sizing: border-box;
}
.demo-gallery button {
  cursor: pointer;
  color: inherit;
  font: inherit;
  border: 1px solid var(--border);
  background: var(--surface-solid);
  border-radius: 6px;
  padding: 7px 12px;
}
.demo-gallery button:hover {
  border-color: var(--accent);
}
.demo-gallery button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}
.gallery-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  margin-bottom: 20px;
}
.gallery-eyebrow {
  color: var(--muted);
  font-size: 11px;
  letter-spacing: 1px;
}
h1 {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
  margin: 6px 0 0;
  font-size: 24px;
  line-height: 34px;
  font-weight: 600;
  letter-spacing: -0.5px;
}
h1 > span {
  font-size: 10px;
  color: var(--muted);
  border-left: 1px solid var(--border);
  padding-left: 14px;
  font-weight: 400;
  letter-spacing: 0.3px;
}
.demo-gallery .theme-button {
  font-size: 11px;
  white-space: nowrap;
  padding: 6px 11px;
}
.demo-choices {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.demo-choices > button {
  display: flex;
  align-items: center;
  text-align: left;
  gap: 12px;
  min-height: 76px;
  padding: 13px 16px;
  border-radius: 9px;
  background: var(--surface);
}
.demo-choices > button.chosen {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 5%, var(--surface));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 14%, transparent);
}
.choice-letter {
  font:
    500 15px/30px Consolas,
    monospace;
  color: var(--muted);
  width: 30px;
  height: 30px;
  border: 1px solid var(--border);
  border-radius: 7px;
  text-align: center;
  flex-shrink: 0;
}
.chosen .choice-letter {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
}
.choice-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 5px;
}
.choice-copy strong {
  font-size: 13px;
  font-weight: 600;
}
.choice-copy small {
  color: var(--muted);
  font-size: 10px;
  line-height: 16px;
}
.layout-mini {
  display: grid;
  flex: 0 0 43px;
  height: 32px;
  margin-left: auto;
  gap: 3px;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 3px;
  opacity: 0.8;
}
.layout-mini i {
  display: block;
  background: var(--muted);
  opacity: 0.5;
  border-radius: 1px;
}
.layout-mini.inline {
  grid-template-columns: 6px 1fr 10px;
}
.layout-mini.studio {
  grid-template-columns: 6px 1fr 10px;
}
.layout-mini.studio i:nth-child(2) {
  border-bottom: 7px solid var(--surface);
}
.layout-mini.dialog {
  padding: 6px 9px;
  grid-template-columns: 1fr 1fr;
  background: var(--input);
}
.layout-mini.dialog i:first-child {
  grid-column: 1/-1;
  height: 3px;
}
.version-intro {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin: 17px 0 12px;
}
.version-intro p {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
  margin: 0;
  font-size: 11px;
  color: var(--muted);
}
.version-intro strong {
  font-weight: 500;
  color: var(--text);
}
.version-intro button {
  border-color: transparent;
  background: transparent;
  font-size: 11px;
  color: var(--muted);
  padding: 3px 0 3px 8px;
  white-space: nowrap;
}
.demo-frame {
  overflow: clip;
  border: 1px solid var(--border);
  border-radius: 11px;
  background: var(--surface);
  box-shadow: 0 12px 36px #0000000d;
}
.inline-demo {
  display: grid;
  grid-template-columns: 174px minmax(0, 1fr);
  overflow: visible;
}
.channel-nav {
  border-right: 1px solid var(--border);
  background: var(--input);
  padding: 23px 12px;
  border-radius: 10px 0 0 10px;
}
.nav-label {
  display: block;
  color: var(--muted);
  font-size: 10px;
  padding: 0 10px;
  margin-bottom: 14px;
}
.channel-nav .nav-current {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 8px 10px;
  border-color: transparent;
  background: var(--surface-raised);
  color: var(--accent);
  font-size: 12px;
}
.nav-current small {
  margin-left: auto;
  opacity: 0.6;
  font-size: 10px;
}
.hash {
  color: var(--accent);
  font-size: 17px;
  font-weight: 400;
}
.channel-nav p {
  color: var(--muted);
  margin: 18px 10px 8px;
  font-size: 10px;
}
.server-link {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  font-size: 11px;
}
.server-link i,
.live-dot {
  width: 5px;
  height: 5px;
  background: var(--accent);
  border-radius: 50%;
}
.server-link > span {
  margin-left: auto;
  font:
    10px Consolas,
    monospace;
  color: var(--muted);
}
.inline-main {
  min-width: 0;
  padding: 22px 26px;
}
.context-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
}
.small-label {
  font-size: 10px;
  color: var(--muted);
}
h2 {
  font-size: 18px;
  line-height: 28px;
  font-weight: 550;
  margin: 4px 0 0;
}
.context-dot {
  color: var(--muted);
  font-size: 10px;
}
.context-dot::before {
  content: '';
  display: inline-block;
  width: 4px;
  height: 4px;
  background: var(--accent);
  border-radius: 50%;
  margin-right: 6px;
  vertical-align: middle;
}
.inline-field {
  padding: 15px 0;
  border-bottom: 1px solid var(--border);
}
.inline-field h3 {
  margin: 0 0 10px;
  font-size: 13px;
  font-weight: 500;
}
.inline-field h3 small {
  color: var(--muted);
  font-size: 10px;
  font-weight: 400;
  margin-left: 10px;
}
.inline-result {
  margin-top: 20px;
}
.inline-result > div {
  background: #132232;
  padding: 12px 15px;
  border-radius: 6px;
  margin-top: 8px;
}
.studio-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 20px;
  border-bottom: 1px solid var(--border);
  font-size: 12px;
}
.studio-heading .hash {
  margin-right: 5px;
}
.crumb {
  color: var(--muted);
  margin: 0 10px;
}
.studio-body {
  display: grid;
  grid-template-columns: 154px minmax(0, 1fr);
}
.studio-fields {
  background: var(--input);
  border-right: 1px solid var(--border);
  padding: 22px 10px;
}
.studio-fields button {
  display: flex;
  align-items: center;
  gap: 11px;
  width: 100%;
  text-align: left;
  padding: 11px 10px;
  margin-bottom: 5px;
  background: transparent;
  border-color: transparent;
  font-size: 12px;
}
.studio-fields .field-current {
  background: var(--surface-raised);
  color: var(--accent);
}
.studio-fields button small {
  display: block;
  color: var(--muted);
  font-size: 10px;
  margin-top: 3px;
}
.field-glyph {
  font:
    17px Georgia,
    serif;
  color: var(--muted);
}
.studio-fields p {
  margin: 25px 10px;
  color: var(--muted);
  font-size: 10px;
  line-height: 19px;
}
.focus-demo {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
  min-height: 424px;
}
.focus-settings {
  padding: 32px;
  min-width: 0;
}
.focus-description {
  color: var(--muted);
  font-size: 11px;
  margin: 12px 0 28px;
}
.affix-setting {
  display: grid;
  grid-template-columns: 72px minmax(0, 1fr) auto;
  gap: 12px;
  align-items: center;
  padding: 20px 0;
  border-top: 1px solid var(--border);
}
.affix-setting strong {
  display: block;
  font-weight: 500;
  font-size: 12px;
}
.affix-setting small {
  font-size: 10px;
  color: var(--muted);
}
.setting-value {
  padding: 7px 10px;
  min-width: 0;
  overflow-wrap: anywhere;
  border-radius: 5px;
  background: #172536;
  font-size: 11px;
  color: #8fa5bb;
}
.affix-setting button {
  padding: 5px 8px;
  font-size: 10px;
  white-space: nowrap;
}
.affix-setting button span {
  margin-left: 5px;
}
.focus-help {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--muted);
  border-top: 1px solid var(--border);
  padding-top: 20px;
  margin-top: 2px;
}
.focus-help > span {
  font-size: 21px;
}
.focus-help p {
  font-size: 11px;
  line-height: 20px;
  margin: 0;
}
.focus-preview {
  background: #122131;
  color: #9eb0c2;
  padding: 28px;
  border-left: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-width: 0;
}
.preview-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: #b5c6d7;
}
.preview-label > span:last-child {
  margin-left: auto;
  color: #71899e;
  font-size: 10px;
}
.chat-transcript {
  margin-top: 24px;
}
.chat-transcript p {
  font-size: 11px;
  line-height: 21px;
  margin: 0 0 14px;
}
.chat-system {
  color: #6d899c;
}
.previous-message {
  color: #91a5b8;
}
.active-message {
  background: #1c3044;
  border-left: 2px solid #56d6c5;
  padding: 12px;
  border-radius: 0 5px 5px 0;
}
.chat-input-mock {
  border: 1px solid #304253;
  border-radius: 5px;
  font-size: 10px;
  color: #71899e;
  padding: 9px 11px;
  margin-top: 30px;
  display: flex;
  justify-content: space-between;
}
.preview-footnote {
  font-size: 10px;
  color: #71899e;
  margin: 13px 0 0;
}
.gallery-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-top: 16px;
  font-size: 10px;
  color: var(--muted);
}
.focus-dialog {
  width: min(920px, calc(100vw - 40px));
  max-width: none;
  max-height: calc(100dvh - 40px);
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 13px;
  padding: 0;
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 30px 100px #0008;
}
.focus-dialog::backdrop {
  background: #030b16b8;
  backdrop-filter: blur(5px);
}
.dialog-content {
  padding: 26px 28px 0;
}
.dialog-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 24px;
}
.dialog-heading > button {
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 24px;
  padding: 0 5px;
}
.dialog-preview {
  margin-top: 24px;
}
.dialog-preview > div {
  padding: 13px 16px;
  background: #132232;
  border-radius: 6px;
  margin-top: 8px;
}
.dialog-footer {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  margin-top: 26px;
  padding: 18px 0;
  border-top: 1px solid var(--border);
}
.dialog-footer > span {
  color: var(--muted);
  font-size: 10px;
  margin-right: auto;
}
.demo-gallery .primary-button {
  background: var(--primary);
  border-color: var(--primary);
  color: white;
}
@media (max-width: 1050px) {
  .layout-mini {
    display: none;
  }
  .focus-settings {
    padding: 26px;
  }
  .focus-demo {
    grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  }
  .affix-setting {
    grid-template-columns: 62px minmax(0, 1fr);
  }
  .affix-setting button {
    grid-column: 2;
    justify-self: start;
  }
}
@media (max-width: 850px) {
  .demo-gallery {
    padding: 24px 18px;
  }
  .inline-demo {
    grid-template-columns: minmax(0, 1fr);
  }
  .channel-nav {
    display: none;
  }
  .studio-body {
    grid-template-columns: minmax(0, 1fr);
  }
  .studio-fields {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 15px;
    border-right: 0;
    border-bottom: 1px solid var(--border);
  }
  .studio-fields .nav-label {
    margin: 0;
    padding: 0 5px 0 0;
    white-space: nowrap;
  }
  .studio-fields button {
    width: auto;
    margin: 0;
    padding: 6px 12px;
  }
  .studio-fields button small,
  .studio-fields p,
  .field-glyph {
    display: none;
  }
  .demo-choices > button {
    gap: 8px;
    padding: 12px;
  }
  .choice-letter {
    width: 25px;
    height: 27px;
    line-height: 25px;
  }
  .choice-copy small {
    font-size: 9px;
  }
}
@media (max-width: 650px) {
  .demo-gallery {
    padding: 20px 12px;
  }
  h1 {
    font-size: 20px;
    line-height: 30px;
  }
  h1 > span {
    display: none;
  }
  .gallery-heading {
    margin-bottom: 18px;
  }
  .demo-choices {
    gap: 6px;
  }
  .demo-choices > button {
    display: block;
    min-height: 100px;
    padding: 10px;
  }
  .choice-letter {
    display: block;
    border: 0;
    text-align: left;
    height: 22px;
    line-height: 22px;
    font-size: 13px;
  }
  .choice-copy strong {
    font-size: 11px;
  }
  .choice-copy small {
    font-size: 9px;
    line-height: 15px;
  }
  .version-intro {
    margin-top: 17px;
  }
  .version-intro p {
    gap: 3px;
    flex-direction: column;
    font-size: 10px;
  }
  .inline-main {
    padding: 20px 16px;
  }
  h2 {
    font-size: 17px;
  }
  .context-dot {
    display: none;
  }
  .focus-demo {
    grid-template-columns: minmax(0, 1fr);
  }
  .focus-settings {
    padding: 24px 18px;
  }
  .focus-preview {
    border-left: 0;
    border-top: 1px solid var(--border);
    padding: 24px;
  }
  .affix-setting {
    grid-template-columns: 65px minmax(0, 1fr) auto;
    gap: 8px;
  }
  .affix-setting button {
    grid-column: auto;
  }
  .gallery-footer {
    align-items: start;
    font-size: 9px;
  }
  .gallery-footer > span:last-child {
    white-space: nowrap;
  }
  .focus-dialog {
    width: calc(100vw - 16px);
    max-height: calc(100dvh - 24px);
    border-radius: 10px;
  }
  .dialog-content {
    padding: 18px 16px 0;
  }
  .dialog-heading {
    margin-bottom: 18px;
  }
  .dialog-footer > span {
    max-width: 90px;
    font-size: 9px;
  }
  .dialog-footer button {
    font-size: 12px;
    padding: 7px 12px;
  }
}
</style>
