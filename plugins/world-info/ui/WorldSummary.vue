<script setup>
import WorldBackdrop from "./WorldBackdrop.vue";
import UiSelect from "../../../client/ui/UiSelect.vue";
import { computed, ref, onUnmounted } from "vue";
import WorldIcon from "./WorldIcon.vue";
const props = defineProps({
  snapshot: { type: Object, required: true },
  draft: Object,
  pending: Object,
  saving: Boolean,
});
const emit = defineEmits(["edit", "controls"]);
const locked = (k) =>
  props.saving || !props.snapshot.meta[k] || props.snapshot.meta[k].readonly;
let original = "";
function escapeEdit(event, key) {
  if (event.isComposing) return;
  emit("edit", key, original);
  event.target.blur();
}
function finishEdit(event) {
  if (!event.isComposing) event.target.blur();
}
const fields = computed(() => props.draft);
const modes = computed(() =>
  Object.entries(props.snapshot.meta.mode?.options || {}).map(
    ([value, label]) => ({ value: Number(value), label: label + "模式" }),
  ),
);
const weather = computed(() => {
  const f = fields.value;
  if (f.sandstorm) return "沙尘暴";
  const storm = Object.hasOwn(props.pending, "rainIntensity")
    ? f.rainIntensity === 1
    : f.isStorming;
  if (storm) return "雷暴";
  if (f.rainIntensity > 0) return "降雨";
  return f.isHappyWindyDay ? "大风" : "晴朗";
});
const moon = computed(
  () =>
    props.snapshot.meta.moonPhase?.options?.[fields.value.moonPhase] ||
    fields.value.moonPhaseName ||
    "—",
);
const feedback = ref(""),
  seed = ref(null);
let timer;
async function copySeed() {
  try {
    await navigator.clipboard.writeText(String(fields.value.seed));
    feedback.value = "已复制";
  } catch {
    if (!seed.value) return;
    seed.value.focus();
    seed.value.select();
    feedback.value = "请手动复制";
  }
  clearTimeout(timer);
  timer = setTimeout(() => (feedback.value = ""), 2000);
}
onUnmounted(() => clearTimeout(timer));
</script>
<template>
  <section class="panorama" aria-label="世界信息与编辑">
    <WorldBackdrop />
    <div class="identity">
      <div class="difficulty">
        <UiSelect
          id="world-mode"
          label="难度模式"
          :model-value="fields.mode"
          :disabled="locked('mode')"
          :options="modes"
          :class="{ changed: 'mode' in pending }"
          @update:model-value="emit('edit', 'mode', $event)"
        />
        <button
          id="world-hardMode"
          role="switch"
          aria-label="困难模式"
          title="与血肉墙击败标记同步，开启会触发地形转换"
          :aria-checked="!!fields.hardMode"
          :disabled="locked('hardMode')"
          :class="{ changed: 'hardMode' in pending }"
          @click="emit('edit', 'hardMode', !fields.hardMode)"
        >
          困难模式<i />
        </button>
      </div>
      <h1>
        <label class="inline name" :class="{ changed: 'name' in pending }"
          ><span aria-hidden="true">{{ fields.name || "未命名世界" }}</span>
          <input
            id="world-name"
            aria-label="世界名称"
            placeholder="未命名世界"
            :title="fields.name"
            :value="fields.name"
            :disabled="locked('name')"
            @focus="original = fields.name"
            @input="emit('edit', 'name', $event.target.value)"
            @keydown.esc="escapeEdit($event, 'name')"
            @keydown.enter="finishEdit" />
          <WorldIcon name="pen"
        /></label>
      </h1>
      <div class="metrics">
        <button title="查看环境控制" @click="emit('controls', 'rain')">
          <WorldIcon :name="weather === '晴朗' ? 'sun' : 'weather'" />{{
            weather
          }}
        </button>
        <button title="调整月相" @click="emit('controls', 'moon')">
          <WorldIcon name="moon" />{{ moon }}
        </button>
        <div v-if="snapshot.meta.seed" class="seed">
          <WorldIcon name="secret" />
          <label class="inline" :class="{ changed: 'seed' in pending }"
            ><span aria-hidden="true">{{ fields.seed || "世界种子" }}</span>
            <input
              ref="seed"
              id="world-seed"
              aria-label="世界种子"
              title="修改种子不会重新生成已有地形"
              placeholder="世界种子"
              :value="fields.seed"
              :disabled="locked('seed')"
              @focus="original = fields.seed"
              @input="emit('edit', 'seed', $event.target.value)"
              @keydown.esc="escapeEdit($event, 'seed')"
              @keydown.enter="finishEdit" />
            <WorldIcon name="pen"
          /></label>
          <button @click="copySeed" aria-label="复制世界种子">
            <WorldIcon name="copy" />
          </button>
          <small role="status" v-if="feedback">{{ feedback }}</small>
        </div>
      </div>
    </div>
  </section>
</template>
<style scoped>
.panorama {
  position: relative;
  isolation: isolate;
  display: flex;
  align-items: center;
  min-height: clamp(174px, min(18.5cqw, 24vh), 255px);
  padding: 20px clamp(20px, 3.2cqw, 46px);
  border-radius: 18px;
  color: #f4f9ff;
  box-shadow: inset 0 0 0 1px #c3ddff1f;
}
.identity {
  max-width: 62%;
  min-width: 0;
}
.difficulty,
.metrics,
.metrics button,
.difficulty button:not(.ui-select),
.seed {
  display: flex;
  align-items: center;
  gap: 8px;
}
.difficulty button:not(.ui-select) {
  padding: 4px 9px;
  border-radius: 9px;
  font-size: 13px;
  border: 1px solid #f8d2924f;
  color: #ffe3ab;
  background: #452f27d6;
  min-height: 34px;
}
.difficulty :deep(.ui-select) {
  border: 1px solid #a2f4ec62;
  background: #0e343bdf;
  color: #b6fff3;
  padding: 4px 7px 4px 11px;
  font-weight: 500;
  border-radius: 9px;
  min-height: 34px;
}
.difficulty :deep(.ui-select svg) {
  color: #b6fff3;
  background: #7eedda20;
}
.difficulty :deep(.ui-select:hover:not(:disabled)),
.difficulty :deep(.ui-select[aria-expanded="true"]) {
  background: #145260;
  border-color: #86f8dd;
}
.difficulty :deep(.ui-select.changed) {
  border-color: #ffc468;
}
.difficulty button:not(.ui-select):hover:not(:disabled) {
  background: #623d25;
}
.difficulty i {
  border-radius: 15px;
  background: #9da7c57a;
  padding: 3px;
  width: 28px;
  display: flex;
}
.difficulty i:after {
  content: "";
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #fff;
}
.difficulty [aria-checked="true"] i {
  background: #dc902e;
  justify-content: flex-end;
}
h1 {
  font-size: clamp(28px, 3.25cqw, 46px);
  line-height: 1.3;
  margin: 8px 0 10px;
}
.identity .inline {
  position: relative;
  display: flex;
  align-items: center;
  width: max-content;
  max-width: 100%;
  margin: 0;
  font: inherit;
  color: inherit;
  cursor: text;
  gap: 10px;
  min-width: 0;
  border-bottom: 1px dashed transparent;
}
.inline span {
  visibility: hidden;
  overflow: hidden;
  white-space: pre;
  min-width: 2ch;
}
.identity .inline input {
  position: absolute;
  inset: 0 25px 0 0;
  width: calc(100% - 25px);
  height: 100%;
  min-height: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-overflow: ellipsis;
  border-radius: 0;
  box-shadow: none;
  outline: none;
}
.inline input::placeholder {
  color: #c4cfeb;
}
.inline svg {
  color: #d2e2ff;
  flex-shrink: 0;
  width: 15px;
}
.inline:focus-within,
.inline:hover {
  border-bottom-color: #d2e2ff;
}
.identity .inline:focus-within {
  min-width: min(100%, 12ch);
}
.identity .seed .inline:focus-within {
  min-width: 0;
}
.identity .changed {
  border-color: #ffc468;
}
.metrics {
  gap: 16px;
}
.metrics button {
  background: transparent;
  border: none;
  padding: 4px 0;
  white-space: nowrap;
  color: inherit;
  font-size: 14px;
}
.metrics svg {
  color: #ffd77a;
  flex-shrink: 0;
}
.metrics button + button svg {
  color: #c7d1ff;
}
.seed {
  font: 14px/1.6 var(--mono);
  position: relative;
  min-width: 0;
  color: #dbecff;
}
.seed > svg {
  color: #9fe3ce;
}
.seed button svg {
  color: #d2e2ff;
  width: 16px;
}
.seed small {
  position: absolute;
  top: 100%;
  left: 20px;
}
@container world (max-width:850px) {
  .identity {
    max-width: 85%;
  }
  .metrics {
    gap: 10px;
  }
  .seed {
    font-size: 12px;
  }
}
@container world (max-width:560px) {
  .panorama {
    min-height: 202px;
    align-items: flex-end;
    padding: 18px 14px;
    border-radius: 14px;
  }
  .identity {
    max-width: 100%;
  }
  .metrics button,
  .difficulty button:not(.ui-select),
  .difficulty :deep(.ui-select) {
    font-size: 12px;
    gap: 4px;
  }
  .seed {
    gap: 5px;
  }
  .seed > svg,
  .seed .inline svg {
    display: none;
  }
  .seed .inline input {
    width: 100%;
    right: 0;
  }
  h1 {
    font-size: 26px;
    margin: 6px 0;
  }
}
</style>
