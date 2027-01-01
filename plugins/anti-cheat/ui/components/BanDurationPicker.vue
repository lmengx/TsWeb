<script setup>
import { computed, ref, watch } from "vue";
import { MAX_BAN_MINUTES, validBanDuration } from "../utils/banDuration.js";

const props = defineProps({ modelValue: { type: [Number, String], default: 0 } });
const emit = defineEmits(["update:modelValue"]);
const selection = ref("permanent");
const amount = ref(1);
const unit = ref(60);
const customMinutes = () => amount.value === "" ? "" : Number(amount.value) * unit.value;
// Keep an invalid custom draft distinct from zero (the permanent sentinel), even after remounting.
const customValue = () => Number.isInteger(amount.value) && amount.value > 0 && validBanDuration(customMinutes()) ? customMinutes() : "";
const invalid = computed(() => selection.value === "custom"
  && (!Number.isInteger(amount.value) || amount.value < 1 || !validBanDuration(customMinutes())));
const maxAmount = computed(() => Math.floor(MAX_BAN_MINUTES / unit.value));
watch(() => props.modelValue, (value) => {
  if (selection.value === "custom" && customValue() === value) return;
  selection.value = value === 0 ? "permanent" : value === 60 ? "hour" : value === 1440 ? "day" : "custom";
  if (selection.value === "custom") {
    unit.value = value > 0 && value % 1440 === 0 ? 1440 : value > 0 && value % 60 === 0 ? 60 : 1;
    amount.value = typeof value === "number" ? value / unit.value : value;
  }
}, { immediate: true });
function select(id) {
  selection.value = id;
  emit("update:modelValue", id === "permanent" ? 0 : id === "hour" ? 60 : id === "day" ? 1440 : customValue());
}
const updateCustom = () => emit("update:modelValue", customValue());
</script>

<template>
  <div class="ban-duration-picker">
    <span class="duration-label">封禁时长</span>
    <div class="duration-options" role="group" aria-label="封禁时长">
      <button v-for="option in [
        { id: 'hour', label: '1小时' }, { id: 'day', label: '24小时' },
        { id: 'permanent', label: '永久' }, { id: 'custom', label: '自定义' },
      ]" :key="option.id" type="button" :data-duration="option.id"
        :class="{ active: selection === option.id }" :aria-pressed="selection === option.id"
        @click="select(option.id)">{{ option.label }}</button>
    </div>
    <div v-if="selection === 'custom'" class="custom-duration">
      <input v-model.number="amount" type="number" min="1" :max="maxAmount" step="1"
        aria-label="自定义封禁时长" :aria-invalid="invalid" @input="updateCustom" />
      <select v-model.number="unit" aria-label="封禁时长单位" @change="updateCustom">
        <option :value="1">分钟</option><option :value="60">小时</option><option :value="1440">天</option>
      </select>
    </div>
    <small v-if="invalid" class="duration-error" role="alert">请输入正整数时长，最长 3650 天。</small>
  </div>
</template>

<style scoped>
.ban-duration-picker { display: grid; gap: 8px; min-width: 0; margin-top: 12px; container-type: inline-size; }
.duration-label { font-size: 12px; color: var(--text-secondary); }
.duration-options { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; }
.duration-options button { min-width: 0; min-height: 34px; padding: 6px 2px; border: 1px solid var(--border-light); border-radius: 6px; background: var(--bg-secondary); color: var(--text-secondary); font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer; }
.duration-options button.active { color: var(--accent-primary); border-color: var(--accent-primary); background: var(--bg-card); }
.duration-options button:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
.custom-duration { display: flex; gap: 8px; min-width: 0; }
.custom-duration input, .custom-duration select { min-width: 0; padding: 7px 8px; border: 1px solid var(--border-light); border-radius: 6px; background: var(--bg-input); color: var(--text-primary); font: inherit; font-size: 13px; }
.custom-duration input { flex: 1; width: 0; }
.custom-duration select { flex: 0 0 76px; }
.duration-error { color: var(--danger-color, #dc3545); font-size: 12px; }
@container (max-width: 230px) {
  .duration-options { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container (max-width: 150px) {
  .custom-duration { display: grid; grid-template-columns: minmax(0, 1fr); }
  .custom-duration input, .custom-duration select { width: 100%; }
}
</style>
