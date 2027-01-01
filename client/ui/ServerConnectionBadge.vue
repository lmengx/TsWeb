<script setup>
import { computed } from "vue";
const props = defineProps({ server: { type: Object, required: true } });
const state = computed(() =>
  props.server.status === "connected" && props.server.hasSse !== false
    ? "live"
    : props.server.restConnected || props.server.connected || props.server.status === "degraded"
      ? "rest"
      : "offline",
);
const label = computed(
  () =>
    ({ live: "SSE 已连接", rest: props.server.status === "failed" ? "SSE 连接错误" : "SSE 重连中", offline: "REST API 未连接" })[
      state.value
    ],
);
</script>
<template>
  <span
    class="connection-badge"
    :class="state"
    :title="state === 'rest' ? `REST API 已连接；${server.deploymentError || server.lastError || '正在等待 Host SSE 握手'}` : label"
    role="status"
  >
    <span class="connection-dot" aria-hidden="true" />{{ label }}
  </span>
</template>
<style scoped>
.connection-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  border-radius: 7px;
  font-size: 10px;
  line-height: 1.2;
  font-weight: 600;
  white-space: nowrap;
  color: var(--muted);
  background: var(--surface-raised);
  border: 1px solid var(--border);
}
.connection-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}
.live {
  color: var(--ok);
  background: color-mix(in srgb, var(--ok) 9%, var(--surface-solid));
  border-color: color-mix(in srgb, var(--ok) 18%, transparent);
}
.rest {
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 9%, var(--surface-solid));
  border-color: color-mix(in srgb, var(--warn) 18%, transparent);
}
</style>
