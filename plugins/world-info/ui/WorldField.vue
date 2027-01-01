<script setup>
import UiSelect from "../../../client/ui/UiSelect.vue";
import { ref, onUnmounted } from "vue";
import { fieldIcon } from "./symbols.js";
import WorldIcon from "./WorldIcon.vue";
import { hints, descriptions, fieldLabel } from "./model.js";
const copyMessage = ref("");
const input = ref(null);
let timer;
onUnmounted(() => clearTimeout(timer));
async function copy() {
  try {
    await navigator.clipboard.writeText(input.value.value);
    copyMessage.value = "已复制";
  } catch {
    input.value?.focus();
    input.value?.select();
    copyMessage.value = "请手动复制";
  }
  clearTimeout(timer);
  timer = setTimeout(() => (copyMessage.value = ""), 2200);
}
defineProps({
  fieldKey: String,
  meta: Object,
  modelValue: [String, Number, Boolean],
  changed: Boolean,
  error: String,
  disabled: Boolean,
});
const emit = defineEmits(["update:modelValue"]);
function number(event) {
  emit(
    "update:modelValue",
    event.target.value === "" ? "" : Number(event.target.value),
  );
}
</script>
<template>
  <div
    class="field"
    :class="{
      changed,
      invalid: !!error,
      enabled: meta.type === 'bool' && modelValue,
      editable: !meta.readonly && meta.type !== 'bool',
    }"
  >
    <img v-if="fieldIcon(fieldKey)" :src="fieldIcon(fieldKey)" alt="" />
    <div class="description">
      <label
        :for="'world-' + (meta.readonly ? 'read-' : '') + fieldKey"
        :title="meta.label"
        >{{ fieldLabel(fieldKey, meta) }}</label
      >
      <small v-if="changed" class="pending">待应用</small>
      <small v-else-if="meta.readonly">只读</small>
      <small v-else-if="hints[fieldKey]">{{ hints[fieldKey] }}</small>
      <small v-else-if="meta.group === 'basic'">{{
        descriptions[fieldKey]
      }}</small>
      <small v-else-if="meta.type === 'bool'">{{
        modelValue ? "已开启" : "未开启"
      }}</small>
    </div>
    <div
      v-if="meta.readonly"
      :id="'world-read-' + fieldKey"
      tabindex="-1"
      class="readonly"
    >
      {{
        typeof modelValue === "boolean"
          ? modelValue
            ? "是"
            : "否"
          : (modelValue ?? "暂不可用")
      }}
    </div>
    <button
      v-else-if="meta.type === 'bool'"
      :id="'world-' + fieldKey"
      class="toggle"
      type="button"
      role="switch"
      :aria-checked="!!modelValue"
      :disabled="disabled"
      @click="emit('update:modelValue', !modelValue)"
    >
      <i :class="{ on: modelValue }"></i>
    </button>
    <UiSelect
      v-else-if="meta.type === 'select'"
      :id="'world-' + fieldKey"
      :label="fieldLabel(fieldKey, meta)"
      :model-value="modelValue"
      :options="
        Object.entries(meta.options).map(([value, label]) => ({
          value: Number(value),
          label,
        }))
      "
      :disabled="disabled"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <div v-else class="entry">
      <input
        ref="input"
        :aria-invalid="!!error"
        :aria-describedby="error ? 'issue-' + fieldKey : undefined"
        :id="'world-' + fieldKey"
        :value="modelValue"
        :type="['number', 'float'].includes(meta.type) ? 'number' : 'text'"
        :step="meta.type === 'float' ? 'any' : 1"
        :disabled="disabled"
        @input="
          meta.type === 'text'
            ? emit('update:modelValue', $event.target.value)
            : number($event)
        "
      />
      <button
        v-if="fieldKey === 'uuid'"
        class="copy"
        :aria-label="'复制' + meta.label"
        :title="'复制' + meta.label"
        @click="copy"
      >
        <WorldIcon :name="copyMessage === '已复制' ? 'check' : 'copy'" />
      </button>
      <small role="status" v-if="copyMessage">{{ copyMessage }}</small>
    </div>
    <p v-if="error" :id="'issue-' + fieldKey" role="alert">{{ error }}</p>
  </div>
</template>
<style scoped>
.field {
  position: relative;
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  background: var(--input);
  border: 1px solid var(--border);
  padding: 13px;
  border-radius: 12px;
  min-height: 76px;
}
.field.enabled {
  border-color: color-mix(in srgb, var(--ok) 38%, var(--border));
  background: color-mix(in srgb, var(--ok) 5%, var(--input));
}
.field.changed {
  border-color: var(--warn);
}
.field:focus-within {
  border-color: var(--accent);
}
img {
  width: 36px;
  height: 36px;
  object-fit: contain;
  image-rendering: pixelated;
  filter: drop-shadow(0 3px 4px #0002);
}
.description {
  grid-column: 2;
}
.description label {
  display: block;
  margin: 0;
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.45;
  overflow-wrap: anywhere;
  cursor: pointer;
}
small {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.35;
  display: block;
  margin-top: 4px;
  overflow-wrap: anywhere;
}
.pending {
  color: var(--warn);
}
.toggle {
  border: 0;
  background: transparent;
  padding: 5px 0;
  cursor: pointer;
}
.toggle:before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 12px;
}
.toggle:hover:not(:disabled):before {
  box-shadow: inset 0 0 0 1px var(--accent);
}
.toggle i {
  display: flex;
  align-items: center;
  width: 35px;
  height: 20px;
  background: color-mix(in srgb, var(--muted) 28%, var(--surface-solid));
  border-radius: 14px;
  padding: 3px;
}
.toggle i:after {
  content: "";
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: white;
}
.toggle .on {
  background: var(--primary);
  justify-content: flex-end;
}
.editable .description {
  grid-column: 2/-1;
}
.entry,
p {
  grid-column: 1/-1;
}
.entry {
  position: relative;
  display: flex;
  gap: 6px;
}
.field :deep(.ui-select) {
  grid-column: 1/-1;
  width: 100%;
  background: var(--surface-solid);
}
.field input {
  width: 100%;
  min-width: 0;
  color: var(--text);
  background: var(--surface-solid);
  font-size: 13px;
  padding: 8px;
}
.copy {
  padding: 7px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.entry small {
  position: absolute;
  right: 0;
  bottom: 100%;
  background: var(--surface-raised);
  padding: 3px;
}
.readonly {
  color: var(--muted);
}
p {
  color: var(--danger);
  margin: 0;
  font-size: 12px;
  overflow-wrap: anywhere;
}
@container (max-width:920px) {
  .field {
    grid-template-columns: 30px minmax(0, 1fr) auto;
    padding: 12px;
    gap: 10px;
    min-height: 74px;
  }
  img {
    width: 30px;
    height: 30px;
  }
  .description label {
    font-size: 13px;
  }
}
.field.invalid,
.field.invalid input {
  border-color: var(--danger);
}
</style>
