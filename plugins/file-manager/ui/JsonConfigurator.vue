<script setup>
import { computed, ref, watch, onUnmounted } from "vue";
import JsonField from "./JsonField.vue";
import {
  parseDocument,
  serializeDocument,
  changeDocument,
  pointer,
  numberInput,
  readPath,
  numberDraftDocument,
} from "./json-document.js";
const props = defineProps({
  modelValue: String,
  original: String,
  disabled: Boolean,
});
const emit = defineEmits(["update:modelValue", "validity", "save"]);
defineExpose({
  rawDocument: () => numberDraftDocument(props.modelValue, pending.value),
});
const query = ref(""),
  pending = ref({}),
  undo = ref([]),
  redo = ref([]),
  error = ref("");
const parsed = computed(() => parseDocument(props.modelValue)),
  initial = computed(() => parseDocument(props.original));
const issues = computed(() =>
  Object.values(pending.value).filter((item) => item.error),
);
let emitted = null;
watch(
  issues,
  () =>
    emit(
      "validity",
      issues.value.length
        ? "有 " + issues.value.length + " 个字段输入有误，请修正后再保存。"
        : "",
    ),
  { immediate: true },
);
watch(
  () => props.modelValue,
  (value) => {
    if (value !== emitted) {
      pending.value = {};
      undo.value = [];
      redo.value = [];
      error.value = "";
    }
  },
);
onUnmounted(() => emit("validity", ""));
function publish(text) {
  emitted = text;
  emit("update:modelValue", text);
}
function record() {
  undo.value.push(props.modelValue);
  while (
    undo.value.length > 20 ||
    undo.value.reduce((sum, text) => sum + text.length, 0) > 2000000
  )
    undo.value.shift();
  redo.value = [];
}
function apply(operation) {
  if (props.disabled || parsed.value.error) return;
  if (operation.kind === "move" && issues.value.length) {
    error.value = "请先修正输入有误的字段，再调整项目顺序。";
    return;
  }
  try {
    const arrayDelete =
      operation.kind === "delete" &&
      Array.isArray(
        readPath(parsed.value.value, operation.path.slice(0, -1)).value,
      );
    const prefix = pointer(operation.path);
    if (
      arrayDelete &&
      Object.entries(pending.value).some(
        ([key, item]) =>
          item.error && key !== prefix && !key.startsWith(prefix + "/"),
      )
    ) {
      error.value = "请先修正其他项目的输入，再删除此数组项目。";
      return;
    }
    const next = changeDocument(parsed.value.value, operation),
      text = serializeDocument(next, props.modelValue);
    if (operation.kind === "delete" || operation.kind === "set") {
      const prefix = pointer(operation.path);
      pending.value = Object.fromEntries(
        Object.entries(pending.value).filter(
          ([key]) => key !== prefix && !key.startsWith(prefix + "/"),
        ),
      );
    }
    if (operation.kind === "move" || arrayDelete) pending.value = {};
    if (text !== props.modelValue) {
      record();
      publish(text);
    }
    error.value = "";
  } catch (problem) {
    error.value = problem.message;
  }
}
function number({ path, text, hint }) {
  if (props.disabled) return;
  const result = numberInput(text, hint),
    id = pointer(path);
  if (!result.error) apply({ path, value: result.value });
  pending.value = { ...pending.value, [id]: { text, error: result.error } };
}
function history(back) {
  const source = back ? undo : redo,
    target = back ? redo : undo;
  if (props.disabled || !source.value.length || issues.value.length) return;
  target.value.push(props.modelValue);
  const text = source.value.pop();
  pending.value = {};
  publish(text);
}
function save(event) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    if (!issues.value.length) emit("save");
  }
}
</script>
<template>
  <div class="json-configurator" @keydown="save">
    <div class="json-config-toolbar">
      <input
        v-model="query"
        type="search"
        aria-label="搜索配置字段"
        placeholder="搜索字段名或说明"
      />
      <div>
        <button
          type="button"
          :disabled="disabled || !undo.length || !!issues.length"
          @click="history(true)"
        >
          撤销</button
        ><button
          type="button"
          :disabled="disabled || !redo.length || !!issues.length"
          @click="history(false)"
        >
          重做
        </button>
      </div>
    </div>
    <p v-if="parsed.error" class="json-config-error" role="alert">
      {{ parsed.error }}
    </p>
    <p v-if="error" class="json-config-error" role="alert">{{ error }}</p>
    <p v-if="issues.length" class="json-config-error" role="alert">
      {{ issues.length }} 个字段输入有误，请修正后再保存。
    </p>
    <JsonField
      v-if="!parsed.error"
      :value="parsed.value"
      :original="initial.value"
      :pending="pending"
      :query="query.trim().toLowerCase()"
      :disabled="disabled"
      root
      @change="apply"
      @number="number"
    />
  </div>
</template>
<style src="./json-configurator.css"></style>
