<script setup>
import { nextTick, ref } from "vue";

const props = defineProps({
  modelValue: { type: String, default: "" },
  kind: { type: String, default: "item" },
  templates: { type: Array, default: () => [] },
});
const emit = defineEmits(["update:modelValue"]);
const input = ref(null);
const selection = ref(null);
const parameters = {
  playername: "玩家名称",
  itemname: "物品名称",
  itemid: "物品 ID",
  itemtag: "物品图标（公屏）",
  projid: "弹幕 ID",
};
function rememberSelection() {
  if (input.value)
    selection.value = {
      start: input.value.selectionStart,
      end: input.value.selectionEnd,
    };
}
async function insertParameter(name) {
  const token = `{${name}}`;
  const value = props.modelValue || "";
  const start = Math.min(selection.value?.start ?? value.length, value.length);
  const end = Math.min(selection.value?.end ?? value.length, value.length);
  emit("update:modelValue", value.slice(0, start) + token + value.slice(end));
  await nextTick();
  input.value.focus();
  input.value.setSelectionRange(start + token.length, start + token.length);
  rememberSelection();
}
async function applyTemplate(event) {
  const command = event.target.value;
  if (!command) return;
  emit("update:modelValue", command);
  event.target.value = "";
  await nextTick();
  input.value.focus();
  input.value.setSelectionRange(command.length, command.length);
  rememberSelection();
}
</script>

<template>
  <div class="rule-command-editor">
    <label class="command-template-label">
      <span>命令模板</span>
      <select
        class="command-template"
        aria-label="选择命令模板"
        @change="applyTemplate"
      >
        <option value="">选择模板，自动填入所需参数</option>
        <option
          v-for="template in templates"
          :key="template.label"
          :value="template.label"
        >
          {{ template.desc }} · {{ template.label.split(" ")[0] }}
        </option>
      </select>
    </label>
    <label class="command-input-label">
      <span>执行命令</span>
      <textarea
        ref="input"
        class="command-input"
        :value="modelValue"
        rows="3"
        aria-label="自定义命令"
        spellcheck="false"
        placeholder='/kick "{playername}" "违规使用"'
        @input="
          emit('update:modelValue', $event.target.value);
          rememberSelection();
        "
        @select="rememberSelection"
        @click="rememberSelection"
        @keyup="rememberSelection"
        @blur="rememberSelection"
      />
    </label>
    <div class="command-parameters">
      <span>插入参数</span>
      <button
        v-for="name in kind === 'item'
          ? ['playername', 'itemname', 'itemid', 'itemtag']
          : ['playername', 'projid']"
        :key="name"
        type="button"
        class="parameter-chip"
        :title="parameters[name]"
        @mousedown.prevent
        @click="insertParameter(name)"
      >
        {{ parameters[name] }} <code>{{ "{" + name + "}" }}</code>
      </button>
    </div>
    <p class="command-help">
      参数会在执行时自动替换；点击参数可插入光标位置，也可替换选中文字。
    </p>
  </div>
</template>

<style scoped>
.rule-command-editor {
  display: grid;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--border-light);
  border-radius: 10px;
  background: var(--bg-primary);
  min-width: 0;
}
.command-template-label,
.command-input-label {
  display: grid;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 12px;
}
.command-template,
.command-input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  border: 1px solid var(--border-light);
  border-radius: 7px;
  background: var(--bg-input);
  color: var(--text-primary);
  padding: 9px;
  font: inherit;
}
.command-input {
  resize: vertical;
  min-height: 80px;
  font:
    12px/1.7 Consolas,
    monospace;
}
.command-input:focus,
.command-template:focus {
  outline: 2px solid var(--accent-primary);
  outline-offset: 1px;
}
.command-parameters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}
.parameter-chip {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  border: 1px solid var(--border-light);
  border-radius: 6px;
  background: var(--bg-card);
  color: var(--text-secondary);
  padding: 6px 8px;
  cursor: pointer;
  font-size: 11px;
  text-align: left;
}
.parameter-chip:hover {
  border-color: var(--accent-primary);
  color: var(--accent-primary);
}
.parameter-chip code {
  color: var(--accent-primary);
  overflow-wrap: anywhere;
}
.command-help {
  margin: 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-muted);
}
</style>
