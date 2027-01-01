<script setup>
import { computed, ref, watch } from "vue";
import { UiModal, useHost } from "@tsweb/client";
import { gatedCall } from "../utils/activation.js";
const props = defineProps({
  kind: { type: String, required: true },
  disabled: Boolean,
});
const emit = defineEmits(["reset", "busy"]);
const host = useHost();
const open = ref(false),
  busy = ref(false),
  error = ref(""),
  success = ref("");
const label = computed(
  () =>
    ({ item: "物品限制", proj: "弹幕限制", damage: "伤害上限" })[props.kind],
);
watch(
  () => host.state.serverId,
  () => {
    open.value = false;
    error.value = success.value = "";
  },
);
function close() {
  if (!busy.value) open.value = false;
}
async function reset() {
  if (busy.value) return;
  busy.value = true;
  emit("busy", true);
  error.value = success.value = "";
  const serverId = host.state.serverId;
  try {
    const result = await gatedCall(host, "/api/anticheat/reset-defaults", {
      method: "POST",
      json: { kind: props.kind },
      headers: { "x-server-id": serverId },
    });
    if (
      result.error ||
      result.success === false ||
      Number(result.status) >= 400 ||
      !result.config
    )
      throw new Error(result.error || result.message || "重置失败");
    if (host.state.serverId !== serverId) {
      open.value = false;
      return;
    }
    emit("reset", result.config);
    success.value = `${label.value}已重置并下发`;
    open.value = false;
  } catch (err) {
    error.value = err.message;
  } finally {
    busy.value = false;
    emit("busy", false);
  }
}
</script>
<template>
  <div class="reset-defaults">
    <button
      class="reset-button"
      :disabled="disabled || busy"
      @click="
        open = true;
        error = '';
        success = '';
      "
    >
      {{ busy ? "正在重置…" : "重置为默认值" }}
    </button>
    <span v-if="success" class="reset-success" role="status">{{
      success
    }}</span>
    <UiModal v-if="open" :title="`重置${label}`" @close="close">
      <p v-if="kind === 'damage'">
        将伤害上限恢复为默认值并立即下发，保留现有弹幕规则和检测开关。
      </p>
      <p v-else>
        将覆盖当前{{ label }}规则及未保存的修改，并开启检测。{{
          kind === "proj" ? "伤害上限也会恢复为默认值。" : ""
        }}
      </p>
      <p v-if="error" class="reset-error" role="alert">{{ error }}</p>
      <footer class="reset-actions">
        <button :disabled="busy" @click="close">取消</button
        ><button class="confirm-reset" :disabled="busy" @click="reset">
          {{ busy ? "正在下发…" : "确认重置并下发" }}
        </button>
      </footer>
    </UiModal>
  </div>
</template>
<style scoped>
.reset-defaults {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
button {
  font: inherit;
  cursor: pointer;
  border: 1px solid var(--border-color);
  background: var(--bg-hover);
  color: var(--text-primary);
  border-radius: var(--radius-sm);
  padding: 9px 14px;
}
button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
button:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 3px;
}
.reset-actions {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
  margin-top: 20px;
}
.confirm-reset {
  background: var(--accent-primary);
  border-color: var(--accent-primary);
  color: #fff;
}
.reset-error {
  color: var(--accent-error);
  margin-top: 12px;
}
.reset-success {
  color: var(--accent-secondary);
  font-size: 12px;
}
</style>
