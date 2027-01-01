<script setup>
import { computed, ref, nextTick } from "vue";
const props = defineProps({
  modelValue: String,
  name: String,
  disabled: Boolean,
});
const emit = defineEmits(["update:modelValue", "save"]);
const textarea = ref(null),
  findInput = ref(null),
  searching = ref(false),
  needle = ref(""),
  status = ref(""),
  scroll = ref({ x: 0, y: 0 });
const lines = computed(() => (props.modelValue || "").split("\n").length);
const numbers = computed(() =>
  Array.from({ length: lines.value }, (_, i) => i + 1).join("\n"),
);
const json = computed(() => /\.json$/i.test(props.name || ""));
const tokens = computed(() => {
  const text = props.modelValue || "";
  if (text.length > 200000) return [{ text, type: "" }];
  const pattern =
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\n]*|#[^\n]*|\b(?:true|false|null)\b|\b-?\d+(?:\.\d+)?\b)/g;
  const parts = [];
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > offset)
      parts.push({ text: text.slice(offset, match.index), type: "" });
    const word = match[0];
    parts.push({
      text: word,
      type: /^["']/.test(word)
        ? "string"
        : /^[/#]/.test(word)
          ? "comment"
          : /^[\d-]/.test(word)
            ? "number"
            : "literal",
    });
    offset = match.index + word.length;
  }
  parts.push({ text: text.slice(offset) + "\n", type: "" });
  return parts;
});
function sync(event) {
  scroll.value = { x: event.target.scrollLeft, y: event.target.scrollTop };
}
function change(event) {
  emit("update:modelValue", event.target.value);
  status.value = "";
}
async function find() {
  searching.value = true;
  await nextTick();
  findInput.value?.focus();
}
function next() {
  if (!needle.value) return;
  const text = props.modelValue || "",
    element = textarea.value;
  let index = text
    .toLowerCase()
    .indexOf(needle.value.toLowerCase(), element.selectionEnd);
  if (index < 0) index = text.toLowerCase().indexOf(needle.value.toLowerCase());
  if (index < 0) {
    status.value = "没有找到匹配内容";
    return;
  }
  element.focus();
  element.setSelectionRange(index, index + needle.value.length);
  element.scrollTop = Math.max(
    0,
    (text.slice(0, index).split("\n").length - 3) * 22,
  );
  scroll.value = { x: element.scrollLeft, y: element.scrollTop };
  status.value = "已定位匹配内容";
}
async function format() {
  try {
    emit(
      "update:modelValue",
      JSON.stringify(JSON.parse(props.modelValue), null, 2) + "\n",
    );
    status.value = "JSON 已格式化";
  } catch (err) {
    status.value = "JSON 格式有误：" + err.message;
  }
}
function key(event) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    emit("save");
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
    event.preventDefault();
    find();
  }
  if (event.key === "Tab" && !props.disabled) {
    event.preventDefault();
    const element = event.target,
      start = element.selectionStart,
      end = element.selectionEnd,
      text = element.value;
    if (start === end && !event.shiftKey) {
      element.setRangeText("  ", start, end, "end");
      emit("update:modelValue", element.value);
      return;
    }
    const lineStart = start === 0 ? 0 : text.lastIndexOf("\n", start - 1) + 1;
    const block = text.slice(lineStart, end);
    const replacement = event.shiftKey
      ? block.replace(/^ {1,2}/gm, "")
      : block.replace(/^/gm, "  ");
    element.setRangeText(replacement, lineStart, end, "select");
    emit("update:modelValue", element.value);
  }
}
function shortcut(event) {
  if (!event.defaultPrevented && (event.ctrlKey || event.metaKey)) key(event);
}
</script>
<template>
  <div class="text-editor" @keydown="shortcut">
    <div class="editor-tools">
      <span>{{ json ? "JSON" : "文本" }} · {{ lines }} 行</span>
      <button type="button" @click="find">查找 <kbd>Ctrl F</kbd></button>
      <button v-if="json" type="button" :disabled="disabled" @click="format">
        格式化 JSON
      </button>
      <span class="shortcut">保存 <kbd>Ctrl S</kbd></span>
    </div>
    <form
      v-if="searching"
      class="find-bar"
      @submit.prevent="next"
      @keydown.esc.stop.prevent="
        searching = false;
        textarea?.focus();
      "
    >
      <input
        ref="findInput"
        v-model="needle"
        aria-label="查找文本"
        placeholder="查找内容"
        type="search"
      />
      <button type="submit">下一个</button
      ><button type="button" aria-label="关闭查找" @click="searching = false">
        ×
      </button>
    </form>
    <div class="code-area">
      <div class="gutter" aria-hidden="true">
        <pre :style="{ transform: `translateY(-${scroll.y}px)` }">{{
          numbers
        }}</pre>
      </div>
      <div class="code-main">
        <pre
          class="highlight"
          aria-hidden="true"
          :style="{ transform: `translate(-${scroll.x}px,-${scroll.y}px)` }"
        ><span v-for="(part,i) in tokens" :key="i" :class="part.type">{{ part.text }}</span></pre>
        <textarea
          ref="textarea"
          :value="modelValue"
          :disabled="disabled"
          aria-label="文件内容"
          spellcheck="false"
          autocapitalize="off"
          autocomplete="off"
          wrap="off"
          @input="change"
          @scroll="sync"
          @keydown="key"
        ></textarea>
      </div>
    </div>
    <p v-if="status" class="editor-status" role="status">{{ status }}</p>
  </div>
</template>
<style scoped>
.text-editor {
  min-width: 0;
  width: 100%;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface-solid);
}
.editor-tools,
.find-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--border);
  font-size: 12px;
  color: var(--muted);
}
.editor-tools button,
.find-bar button {
  font: inherit;
  color: var(--text);
  background: var(--surface-raised);
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 5px 8px;
  cursor: pointer;
}
.editor-tools > span:first-child {
  margin-right: auto;
}
kbd {
  font: inherit;
  opacity: 0.65;
  margin-left: 5px;
}
.find-bar input {
  flex: 1;
  min-width: 80px;
  color: var(--text);
  background: transparent;
  border: 1px solid var(--border);
  border-radius: 5px;
  padding: 7px;
}
.code-area {
  display: flex;
  height: 48vh;
  min-height: 260px;
  max-height: 600px;
  overflow: hidden;
}
.gutter {
  width: 52px;
  flex-shrink: 0;
  overflow: hidden;
  background: var(--surface-raised);
  color: var(--muted);
  text-align: right;
  border-right: 1px solid var(--border);
  user-select: none;
}
pre,
textarea {
  margin: 0;
  font:
    13px/22px Consolas,
    "Cascadia Code",
    monospace;
  tab-size: 2;
}
.gutter pre {
  padding: 14px 10px;
}
.code-main {
  position: relative;
  min-width: 0;
  flex: 1;
  overflow: hidden;
}
.highlight {
  position: absolute;
  top: 0;
  left: 0;
  min-width: 100%;
  box-sizing: border-box;
  padding: 14px;
  white-space: pre;
  pointer-events: none;
  color: var(--text);
}
textarea {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  resize: none;
  padding: 14px;
  background: transparent;
  color: transparent;
  caret-color: var(--text);
  border: 0;
  outline: 0;
  overflow: auto;
  white-space: pre;
}
textarea::selection {
  background: #7565dc66;
  color: var(--text);
}
.string {
  color: #70bd95;
}
.number {
  color: #d8a756;
}
.literal {
  color: #b398ef;
}
.comment {
  color: var(--muted);
}
.editor-status {
  font-size: 12px;
  padding: 8px 12px;
  margin: 0;
  color: var(--muted);
  border-top: 1px solid var(--border);
}
@media (max-width: 700px) {
  .shortcut {
    display: none;
  }
  .gutter {
    width: 38px;
  }
  .gutter pre {
    padding-left: 4px;
    padding-right: 6px;
  }
  .editor-tools {
    padding: 7px;
  }
  .code-area {
    min-height: 240px;
  }
}
</style>
