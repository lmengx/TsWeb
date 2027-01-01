<script setup>
import { ref, watch } from "vue";
const props = defineProps({
  modelValue: [Object, Array],
  label: { type: String, default: "高级编辑" },
});
const emit = defineEmits(["update:modelValue"]);
const text = ref(""),
  error = ref("");
watch(
  () => props.modelValue,
  (value) => {
    text.value = JSON.stringify(value ?? {}, null, 2);
  },
  { immediate: true },
);
function apply() {
  try {
    const value = JSON.parse(text.value);
    if (!value || typeof value !== "object")
      throw new Error("请输入完整对象或数组");
    error.value = "";
    emit("update:modelValue", value);
  } catch (err) {
    error.value = err.message;
  }
}
</script>
<template>
  <div class="ui-json">
    <label
      >{{ label }}<textarea v-model="text" spellcheck="false" rows="15" />
    </label>
    <p v-if="error" role="alert">{{ error }}</p>
    <button @click="apply">应用编辑</button>
  </div>
</template>
<style scoped>
.ui-json textarea {
  display: block;
  width: 100%;
  font-family: var(--mono);
  margin: 8px 0;
  tab-size: 2;
}
.ui-json p {
  color: var(--danger);
}
</style>
