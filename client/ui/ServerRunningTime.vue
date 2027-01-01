<script setup>
import { computed, ref, watch, onUnmounted } from "vue";
const props = defineProps({
  startedAt: Number,
  active: { type: Boolean, default: true },
});
const now = ref(Date.now());
const valid = computed(
  () => Number.isFinite(props.startedAt) && props.startedAt > 0 && props.active,
);
const elapsed = computed(() =>
  valid.value
    ? Math.max(0, Math.floor((now.value - props.startedAt) / 1000))
    : 0,
);
const units = computed(() =>
  [
    ["天", Math.floor(elapsed.value / 86400)],
    ["时", Math.floor(elapsed.value / 3600) % 24],
    ["分", Math.floor(elapsed.value / 60) % 60],
    ["秒", elapsed.value % 60],
  ].map(([label, value]) => ({ label, value: String(value).padStart(2, "0") })),
);
const started = computed(() =>
  valid.value ? new Date(props.startedAt).toLocaleString("zh-CN") : "",
);
let timer;
function tick() {
  now.value = Date.now();
}
watch(
  [() => props.startedAt, () => props.active],
  () => {
    clearInterval(timer);
    tick();
    if (valid.value) timer = setInterval(tick, 1000);
  },
  { immediate: true },
);
document.addEventListener("visibilitychange", tick);
onUnmounted(() => {
  clearInterval(timer);
  document.removeEventListener("visibilitychange", tick);
});
</script>
<template>
  <div class="running-time" :class="{ active: valid }">
    <div class="runtime-heading">
      <span><i />运行时长</span
      ><span>{{
        valid ? "持续运行中" : active ? "启动时间不可用" : "连接已断开"
      }}</span>
    </div>
    <div
      v-if="valid"
      class="runtime-clock"
      role="timer"
      :aria-label="units.map((unit) => unit.value + unit.label).join('')"
      :title="'启动于 ' + started"
    >
      <div v-for="unit in units" :key="unit.label" class="runtime-unit">
        <span class="runtime-number"
          ><Transition name="runtime-tick" mode="out-in"
            ><b :key="unit.value">{{ unit.value }}</b></Transition
          ></span
        ><span class="runtime-label">{{ unit.label }}</span>
      </div>
    </div>
    <span v-else class="runtime-unavailable">—</span>
    <span v-if="valid" class="runtime-start">启动于 {{ started }}</span>
  </div>
</template>
<style scoped>
.running-time {
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
}
.runtime-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  color: var(--subtle);
}
.runtime-heading > span:first-child {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--muted);
}
.runtime-heading i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--subtle);
}
.active .runtime-heading i {
  background: var(--ok);
  animation: runtime-breathe 2.4s ease-in-out infinite;
}
.runtime-clock {
  display: flex;
  align-items: baseline;
  gap: 20px;
  flex-wrap: wrap;
  margin-top: 10px;
}
.runtime-unit {
  display: flex;
  align-items: baseline;
  gap: 5px;
}
.runtime-number {
  display: inline-grid;
  overflow: hidden;
  min-width: 2ch;
  height: 29px;
  font: 24px/29px var(--mono);
  font-variant-numeric: tabular-nums;
}
.runtime-number b {
  font-weight: 500;
}
.runtime-label {
  font-size: 13px;
  color: var(--subtle);
}
.runtime-start {
  display: block;
  margin-top: 7px;
  color: var(--subtle);
  font-size: 12px;
}
.runtime-unavailable {
  display: block;
  margin-top: 12px;
  color: var(--muted);
}
.runtime-tick-enter-active,
.runtime-tick-leave-active {
  transition:
    transform 0.12s ease,
    opacity 0.12s;
}
.runtime-tick-enter-from {
  transform: translateY(8px);
  opacity: 0;
}
.runtime-tick-leave-to {
  transform: translateY(-8px);
  opacity: 0;
}
@keyframes runtime-breathe {
  50% {
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--ok) 10%, transparent);
  }
}
@media (max-width: 480px) {
  .runtime-clock {
    justify-content: space-between;
    gap: 8px;
  }
  .runtime-number {
    font-size: 22px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .runtime-tick-enter-active,
  .runtime-tick-leave-active {
    transition: none;
  }
  .active .runtime-heading i {
    animation: none;
  }
}
</style>
