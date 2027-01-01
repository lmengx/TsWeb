<script setup>
import { computed, ref, watch } from "vue";
import HistoryIcon from "./HistoryIcon.vue";
import { padArea, reportArea } from "./investigation.js";

const props = defineProps({
  area: Object,
  width: Number,
  height: Number,
  disabled: Boolean,
});
const emit = defineEmits(["query"]);
const menu = ref(null);
const recent = ref([]);
const fields = { x: "起点 X", y: "起点 Y", width: "宽度", height: "高度" };
const draft = ref({});
const key = box => [box.x, box.y, box.width, box.height].join(",");
const valid = computed(() => {
  if (!Object.keys(fields).every(field => /^\d+$/.test(draft.value[field]))) return null;
  return reportArea(key(draft.value), props.width, props.height);
});
const previous = computed(() => recent.value.filter(b => !props.area || key(b) !== key(props.area)));
const resize = n => valid.value && padArea(valid.value, n, props.width, props.height);
function reset() {
  draft.value = props.area ? { ...props.area } : { x: "", y: "", width: 1, height: 1 };
}
watch(() => props.area, area => {
  reset();
  // Retain only geometry from successful queries, never tickets or players.
  if (area) recent.value = [{ ...area }, ...previous.value].slice(0, 6);
}, { immediate: true });
function close() {
  menu.value.open = false;
  menu.value.querySelector("summary").focus({ preventScroll: true });
}
function apply(box) {
  if (!box || props.disabled) return;
  close();
  emit("query", { ...box });
}
</script>

<template>
  <details ref="menu" class="we-area-tools" @toggle="menu?.open && reset()" @keydown.esc.stop.prevent="close">
    <summary title="精确调整范围或重新查询最近选区">
      {{ area ? "调整选区" : "选区工具" }}<HistoryIcon name="down" />
    </summary>
    <section class="area-popup" aria-label="选区工具">
      <form @submit.prevent="apply(valid)">
        <div class="area-heading"><strong>精确选区</strong><button type="button" @click="reset">重置</button></div>
        <div class="area-fields">
          <label v-for="(label, field) in fields" :key="field">
            {{ label }}<input v-model="draft[field]" type="text" inputmode="numeric" autocomplete="off" :placeholder="field === 'x' ? 'X' : 'Y'" />
          </label>
        </div>
        <p :class="{ invalid: !valid && draft.x !== '' && draft.y !== '' }">
          {{ valid ? '右下角 (' + (valid.x + valid.width - 1) + ', ' + (valid.y + valid.height - 1) + ') · ' + (valid.width * valid.height).toLocaleString() + ' 格'
            : 'X 取 0–' + (width - 1) + '，Y 取 0–' + (height - 1) + '，宽高为正整数且不能越界' }}
        </p>
        <div class="area-actions">
          <button type="button" :disabled="!resize(-5)" @click="draft = resize(-5)">内缩 5 格</button>
          <button type="button" :disabled="!resize(5) || key(resize(5)) === key(valid)" @click="draft = resize(5)">外扩 5 格</button>
          <button type="submit" :disabled="disabled || !valid">查询选区</button>
        </div>
      </form>
      <div v-if="previous.length" class="area-history">
        <div class="area-heading"><strong>最近选区</strong><span>按当前筛选重新查询</span></div>
        <button v-for="box in previous" type="button" :key="key(box)" :disabled="disabled" @click="apply(box)">
          <HistoryIcon name="clock" />X {{ box.x }} · Y {{ box.y }}<span>{{ box.width }} × {{ box.height }} 格</span>
        </button>
      </div>
    </section>
  </details>
</template>

<style scoped>
.we-area-tools { flex: none; }
.we-area-tools summary, .area-heading, .area-actions, .area-history button {
  display: flex; gap: 6px; align-items: center;
}
.we-area-tools summary {
  padding: 8px 9px; cursor: pointer; border-radius: 8px; font-size: 12px;
  color: var(--muted); font-weight: 550; white-space: nowrap;
}
.we-area-tools summary::-webkit-details-marker { display: none; }
.we-area-tools[open] summary, .we-area-tools summary:hover { background: var(--wash); color: var(--accent); }
.we-area-tools[open] summary svg:last-child { transform: rotate(180deg); }
.area-popup {
  position: absolute; inset: calc(100% + 4px) auto auto 8px; z-index: 10;
  width: min(346px, 100% - 16px); max-height: min(380px, 55dvh, var(--tools-height, 380px));
  padding: 14px; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin;
  background: var(--paper); border: 1px solid var(--line); border-radius: 12px;
  box-shadow: 0 12px 32px #0004; color: var(--text); font-size: 12px; font-variant-numeric: tabular-nums;
}
.area-heading { justify-content: space-between; }
.area-heading strong { font-size: 13px; }
.area-heading button { padding: 2px; color: var(--accent); border: 0; }
.area-fields { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); gap: 7px; margin-top: 10px; }
.area-fields label, .area-heading span, p, .area-history button span { color: var(--muted); }
.area-popup .area-actions { margin-top: 9px; }
.area-fields input {
  width: 100%; height: 34px; box-sizing: border-box; display: block; margin: 4px 0 0;
  border: 1px solid var(--line); border-radius: 7px; background: var(--input); padding: 5px 6px;
  font: inherit; font-size: 13px; color: var(--text);
}
p { margin: 8px 0 12px; font-size: 11px; }
p.invalid { color: var(--danger); }
.area-actions button { flex: 1; padding: 7px 2px; white-space: nowrap; }
.area-actions button[type=submit] { color: white; background: var(--primary); font-weight: 600; }
.area-history { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); }
.area-history button { padding: 8px 6px; border: none; width: 100%; background: transparent; }
.area-history .area-heading { margin-bottom: 6px; }
.area-history button span { margin-left: auto; }
.area-history svg { color: var(--accent); }
</style>
