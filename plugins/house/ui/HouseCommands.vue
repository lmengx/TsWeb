<script setup>
import { nextTick, ref } from "vue";
const props = defineProps({
  modelValue: Array,
  busy: Boolean,
  ready: Boolean,
  dirty: Boolean,
});
const emit = defineEmits(["update:modelValue", "save", "reset"]);
const root = ref(null);
const variables = ["{player}", "{house}", "{x}", "{y}", "{time}"];
const variableNames = ["玩家名", "房屋名", "横坐标", "纵坐标", "游戏时间"];
const editable = () => !props.busy && props.ready;
const valid = () =>
  props.modelValue.every((c) => c.command.trim() && c.command.length <= 512);
function focus(index, caret) {
  nextTick(() => {
    const input = root.value?.querySelectorAll("textarea")[index];
    input?.focus();
    if (caret !== undefined) input?.setSelectionRange(caret, caret);
  });
}
function add(copy) {
  if (!editable() || props.modelValue.length >= 50) return;
  emit("update:modelValue", [
    ...props.modelValue,
    copy
      ? { ...copy }
      : {
          enabled: true,
          command: "",
          escape: true,
          asSelf: true,
          bypass: false,
        },
  ]);
  focus(props.modelValue.length);
}
function remove(index) {
  emit(
    "update:modelValue",
    props.modelValue.filter((_, i) => i !== index),
  );
}
function move(index, offset) {
  const next = [...props.modelValue];
  [next[index], next[index + offset]] = [next[index + offset], next[index]];
  emit("update:modelValue", next);
  focus(index + offset);
}
function insert(index, token) {
  const input = root.value?.querySelectorAll("textarea")[index],
    c = props.modelValue[index];
  const start = input?.selectionStart ?? c.command.length,
    end = input?.selectionEnd ?? start;
  if (c.command.length - (end - start) + token.length > 512) return;
  c.command = c.command.slice(0, start) + token + c.command.slice(end);
  focus(index, start + token.length);
}
function save() {
  if (editable() && props.dirty && valid()) emit("save");
}
function clear() {
  if (confirm("清空当前进入指令？保存后生效。")) emit("update:modelValue", []);
}
</script>
<template>
  <section
    ref="root"
    class="command-section"
    aria-label="进入指令编辑器"
    @keydown.ctrl.enter.prevent="save"
    @keydown.meta.enter.prevent="save"
  >
    <header class="editor-heading">
      <div>
        <h3>
          进入指令 <small>{{ modelValue.length }} / 50</small>
        </h3>
        <p>玩家进入房屋时，按列表顺序执行。</p>
      </div>
      <button
        :disabled="!ready || busy || modelValue.length >= 50"
        @click="add()"
      >
        ＋ 添加指令
      </button>
    </header>
    <div
      v-for="(command, i) in modelValue"
      :key="i"
      class="command-row"
      :class="{ inactive: !command.enabled }"
    >
      <div class="command-card-heading">
        <strong>指令 {{ i + 1 }}</strong>
        <label
          ><input
            v-model="command.enabled"
            type="checkbox"
            :disabled="busy || !ready"
          />启用</label
        >
        <div class="command-actions">
          <button
            :disabled="busy || !ready || i === 0"
            @click="move(i, -1)"
            :aria-label="`上移第 ${i + 1} 条指令`"
            title="上移"
          >
            ↑
          </button>
          <button
            :disabled="busy || !ready || i === modelValue.length - 1"
            @click="move(i, 1)"
            :aria-label="`下移第 ${i + 1} 条指令`"
            title="下移"
          >
            ↓
          </button>
          <button
            :disabled="busy || !ready || modelValue.length >= 50"
            @click="add(command)"
          >
            复制
          </button>
          <button :disabled="busy || !ready" @click="remove(i)" class="danger">
            删除
          </button>
        </div>
      </div>
      <div class="command-input">
        <textarea
          v-model="command.command"
          :disabled="busy || !ready"
          rows="2"
          maxlength="512"
          placeholder="例如：/say 欢迎 {player} 来到 {house}"
          :aria-label="`第 ${i + 1} 条进入指令`"
        />
        <small>{{ command.command.length }} / 512</small>
      </div>
      <div class="variable-tools" :aria-label="`第 ${i + 1} 条指令的变量`">
        <span>插入变量</span
        ><button
          v-for="(v, vi) in variables"
          :key="v"
          :disabled="busy || !ready"
          @mousedown.prevent
          @click="insert(i, v)"
          :title="variableNames[vi]"
        >
          {{ v }}
        </button>
      </div>
      <div class="command-options">
        <label
          >执行身份<select
            v-model="command.asSelf"
            :disabled="busy || !ready"
            @change="!command.asSelf && (command.bypass = false)"
          >
            <option :value="true">进入房屋的玩家</option>
            <option :value="false">服务器</option>
          </select></label
        >
        <label class="check-option"
          ><input
            v-model="command.escape"
            type="checkbox"
            :disabled="busy || !ready"
          />安全转义变量</label
        >
        <label v-if="command.asSelf" class="check-option"
          ><input
            v-model="command.bypass"
            type="checkbox"
            :disabled="busy || !ready"
          />跳过玩家权限检查</label
        >
      </div>
      <p v-if="!command.asSelf || command.bypass" class="privileged-note">
        特权指令：保存后将以服务器权限或绕过玩家权限执行，请检查指令内容。
      </p>
      <p v-if="!command.command.trim()" class="field-error">
        请填写指令内容，或删除这一条。
      </p>
    </div>
    <div v-if="!modelValue.length" class="command-empty">
      <strong>没有进入指令</strong>
      <p>可添加欢迎语、提示或其他服务器指令。</p>
      <button :disabled="busy || !ready" @click="add()">
        ＋ 添加第一条指令
      </button>
    </div>
    <footer class="editor-footer">
      <span role="status"
        >{{ dirty ? "有未保存的修改" : "已与服务器同步"
        }}<small>Ctrl / ⌘ + Enter 保存</small></span
      >
      <div>
        <button :disabled="busy || !modelValue.length || !ready" @click="clear">
          清空</button
        ><button :disabled="busy || !dirty" @click="emit('reset')">
          撤销修改</button
        ><button
          class="primary"
          :disabled="busy || !dirty || !ready || !valid()"
          @click="save"
        >
          {{ busy ? "保存中…" : "保存指令" }}
        </button>
      </div>
    </footer>
  </section>
</template>
<style scoped>
.editor-heading,
.command-card-heading,
.command-actions,
.editor-footer,
.editor-footer > div {
  display: flex;
  align-items: center;
  gap: 8px;
}
.editor-heading {
  justify-content: space-between;
  margin: 4px 0 18px;
  gap: 16px;
}
h3 {
  margin: 0;
  font-size: 16px;
}
h3 small {
  margin-left: 5px;
  font-weight: 400;
  color: var(--muted);
}
p {
  color: var(--muted);
  margin: 7px 0 0;
  font-size: 12px;
}
.command-row {
  border: 1px solid var(--border);
  background: var(--surface);
  border-radius: 8px;
  padding: 16px;
  margin-bottom: 14px;
}
.command-row.inactive {
  border-style: dashed;
}
.command-card-heading {
  margin-bottom: 12px;
  flex-wrap: wrap;
  font-size: 13px;
}
.command-card-heading > label,
.check-option {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.command-actions {
  margin-left: auto;
}
.command-actions button {
  font-size: 12px;
  padding: 4px 8px;
}
.command-input {
  position: relative;
}
textarea {
  width: 100%;
  box-sizing: border-box;
  min-height: 76px;
  resize: vertical;
  padding: 10px 12px 24px;
  line-height: 1.6;
  font:
    13px/1.6 Consolas,
    monospace;
  background: var(--input);
  border: 1px solid var(--border);
  border-radius: 5px;
  color: var(--text);
}
textarea:focus,
select:focus {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.command-input small {
  position: absolute;
  bottom: 8px;
  right: 10px;
  color: var(--muted);
  font-size: 10px;
  pointer-events: none;
}
.variable-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin: 9px 0 15px;
  font-size: 11px;
  color: var(--muted);
}
.variable-tools span {
  margin-right: 4px;
}
.variable-tools button {
  padding: 3px 7px;
  font:
    11px Consolas,
    monospace;
  background: var(--input);
}
.command-options {
  display: flex;
  align-items: center;
  gap: 14px 20px;
  flex-wrap: wrap;
  font-size: 12px;
}
.command-options > label:first-child {
  display: flex;
  gap: 8px;
  align-items: center;
}
select {
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--input);
  color: var(--text);
  min-width: 0;
}
.privileged-note {
  color: #b78026;
}
.field-error,
.danger {
  color: #c74c4c;
}
.editor-footer {
  position: sticky;
  bottom: 12px;
  z-index: 2;
  justify-content: space-between;
  flex-wrap: wrap;
  padding: 13px 15px;
  background: var(--surface-solid, var(--surface));
  border: 1px solid var(--border);
  border-radius: 7px;
  box-shadow: 0 5px 24px #0002;
  margin-top: 20px;
  font-size: 12px;
}
.editor-footer small {
  display: block;
  color: var(--muted);
  margin-top: 4px;
  font-size: 10px;
}
.primary {
  background: var(--accent);
  color: white;
  border-color: var(--accent);
}
.command-empty {
  text-align: center;
  padding: 45px 12px;
  border: 1px dashed var(--border);
  border-radius: 8px;
  color: var(--muted);
}
.command-empty button {
  margin-top: 16px;
}
@media (max-width: 680px) {
  .editor-heading {
    align-items: flex-start;
    flex-wrap: wrap;
  }
  .command-row {
    padding: 12px;
  }
  .editor-footer > div {
    width: 100%;
    justify-content: flex-end;
    flex-wrap: wrap;
  }
  .command-options > label:first-child {
    width: 100%;
  }
  .command-options select {
    flex: 1;
  }
}
</style>
