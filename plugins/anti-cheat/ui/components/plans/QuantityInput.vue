<script setup>
import Icon from "./Icon.js";
import { ref, computed } from "vue";
const props = defineProps({
  modelValue: [Number, String],
  label: { type: String, default: "触发数量" },
  inline: Boolean,
  keep: Boolean,
});
const emit = defineEmits(["update:modelValue", "invalid"]);
const input = ref(null);
const presets = [1, 10, 50, 100, 500, 1000, 9999];
const preset = computed(() =>
  presets.includes(props.modelValue)
    ? String(props.modelValue)
    : props.modelValue === ""
      ? "keep"
      : "manual",
);
function read(e) {
  const el = e.target;
  if (!props.inline) {
    emit("update:modelValue", el.value === "" ? "" : el.valueAsNumber);
    return;
  }
  const n = el.valueAsNumber;
  if (Number.isInteger(n) && n >= 1 && n <= 2147483647)
    emit("update:modelValue", n);
  else {
    el.value = props.modelValue;
    emit("invalid");
  }
}
function choose(event) {
  const v = event.target.value;
  if (v === "manual") {
    event.target.value = preset.value;
    input.value.focus();
    input.value.select();
  } else emit("update:modelValue", v === "keep" ? "" : Number(v));
}
</script>
<template>
  <div class="quantity" :class="{ count: inline }">
    <span v-if="inline" aria-hidden="true">≥</span>
    <input
      ref="input"
      :aria-label="label"
      type="number"
      min="1"
      max="2147483647"
      step="1"
      :value="modelValue"
      :required="!keep"
      :placeholder="keep ? '保持原值' : ''"
      @input="!inline && read($event)"
      @change="inline && read($event)"
      @keydown.enter="inline && $event.target.blur()"
    />
    <select
      class="quick-count"
      :aria-label="'快速选择' + label"
      title="快速选择触发数量"
      :value="preset"
      @change="choose"
    >
      <option v-if="keep" value="keep">保持原值</option>
      <option v-for="n of presets" :key="n" :value="String(n)">{{ n }}</option>
      <option value="manual">自定义输入…</option>
    </select>
    <Icon name="down" />
  </div>
</template>
