<script setup>
import { computed, nextTick, onBeforeUnmount, ref } from "vue";
import { badge, period, stages, stageHints, usePlanCatalog } from "./rules.js";
import Icon from "./Icon.js";
const { stageIcon } = usePlanCatalog();

const props = defineProps({
  modelValue: { type: String, default: null },
  blocks: Array,
  keep: Boolean,
  disabled: Boolean,
});
const emit = defineEmits(["update:modelValue", "change"]);
const root = ref(null),
  trigger = ref(null),
  panel = ref(null),
  grid = ref(null);
const open = ref(false);
const label = computed(() =>
  props.blocks ? "筛选生效时段" : props.keep ? "批量生效时段" : "生效时段",
);
const options = computed(() => {
  if (props.blocks) {
    return [
      {
        value: null,
        name: "全部时段",
        count: props.blocks.reduce((n, b) => n + b.rows.length, 0),
      },
      ...props.blocks.map(({ stage, rows }) => ({
        value: stage,
        name: period(stage),
        count: rows.length,
      })),
    ];
  }
  return [
    ...(props.keep ? [{ value: null, name: "保持各自原值" }] : []),
    { value: "", name: period("") },
    ...stages.map(([value]) => ({ value, name: period(value) })),
  ];
});
const selected = computed(
  () =>
    options.value.find((o) => o.value === props.modelValue) ?? options.value[0],
);
const mark = (value) =>
  value === null ? (props.keep ? "undo" : "groupBox") : "globe";

// 在原弹窗内使用顶层浮层，避免被规则列的滚动容器裁切。
function position() {
  const box = trigger.value.getBoundingClientRect();
  const width = Math.min(
    window.innerWidth - 20,
    props.blocks ? 514 : Math.max(444, box.width),
  );
  const below = window.innerHeight - box.bottom - 24,
    above = box.top - 24;
  const up = below < 310 && above > below;
  const x = props.blocks ? box.left : box.right - width;
  Object.assign(panel.value.style, {
    width: width + "px",
    left: Math.max(10, Math.min(x, window.innerWidth - width - 10)) + "px",
    top: up ? "auto" : box.bottom + 6 + "px",
    bottom: up ? window.innerHeight - box.top + 6 + "px" : "auto",
  });
  grid.value.style.maxHeight =
    Math.max(86, Math.min(347, up ? above : below)) + "px";
}
function outside(e) {
  if (!root.value?.contains(e.target)) close();
}
function scroll(e) {
  if (panel.value?.contains(e.target)) return;
  close();
}
function close(focus = false) {
  if (!open.value) return;
  open.value = false;
  document.removeEventListener("pointerdown", outside, true);
  document.removeEventListener("focusin", outside, true);
  document.removeEventListener("scroll", scroll, true);
  window.removeEventListener("resize", position);
  if (focus) trigger.value?.focus({ preventScroll: true });
}
onBeforeUnmount(() => close());
async function toggle() {
  if (open.value) return close(true);
  open.value = true;
  await nextTick();
  if (!panel.value) return;
  position();
  panel.value.showPopover?.();
  const active = panel.value.querySelector('[aria-pressed="true"]');
  active?.focus({ preventScroll: true });
  active?.scrollIntoView?.({ block: "nearest" });
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("focusin", outside, true);
  document.addEventListener("scroll", scroll, true);
  window.addEventListener("resize", position);
}
function choose(value) {
  close(true);
  if (value === props.modelValue) return;
  emit("update:modelValue", value);
  emit("change", value);
}
function navigate(e) {
  if (!open.value) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      toggle();
    }
    return;
  }
  if (e.key === "Escape") {
    e.stopPropagation();
    e.preventDefault();
    return close(true);
  }
  const list = Array.from(grid.value.children);
  const i = list.indexOf(e.target);
  const columns = getComputedStyle(grid.value).gridTemplateColumns.split(
    " ",
  ).length;
  const next = {
    ArrowLeft: i - 1,
    ArrowRight: i + 1,
    ArrowUp: i - columns,
    ArrowDown: i + columns,
    Home: 0,
    End: list.length - 1,
  }[e.key];
  if (typeof next !== "number") return;
  e.preventDefault();
  list[next]?.focus();
}
</script>

<template>
  <div ref="root" class="stage-picker" @keydown="navigate">
    <span v-if="!blocks" class="stage-caption">生效时段</span>
    <button
      type="button"
      ref="trigger"
      class="stage-trigger"
      :aria-label="label + '，' + selected.name"
      :aria-expanded="open"
      :disabled="disabled"
      @click="toggle"
    >
      <img
        v-if="badge[selected.value]"
        :src="stageIcon(selected.value)"
        :data-boss="selected.value"
        alt=""
      />
      <Icon v-else :name="mark(selected.value)" />
      <span>{{ selected.name }}</span
      ><small v-if="blocks">{{ selected.count }}</small>
      <Icon name="down" />
    </button>
    <div v-if="open" ref="panel" popover="manual" class="stage-popover">
      <div ref="grid" role="group" :aria-label="label" class="stage-grid">
        <button
          v-for="o in options"
          :key="o.value ?? 'default'"
          type="button"
          class="stage-choice"
          :data-stage="o.value"
          :aria-pressed="selected.value === o.value"
          :title="stageHints[o.value] || o.name"
          @click="choose(o.value)"
        >
          <img
            v-if="badge[o.value]"
            :src="stageIcon(o.value)"
            :data-boss="o.value"
            alt=""
          />
          <Icon v-else :name="mark(o.value)" />
          <span>{{ o.name }}</span>
          <small v-if="blocks">{{ o.count }}</small>
        </button>
      </div>
    </div>
  </div>
</template>
<style>
.ac-plans .stage-picker {
  min-width: 0;
  flex-shrink: 0;
}
.ac-plans .editor-tools .stage-picker.stage-filter {
  padding: 0;
  min-width: 0;
}
.ac-plans .stage-caption {
  display: block;
  color: var(--gray);
  font-size: 12px;
  font-weight: 500;
  margin-bottom: 5px;
}
.ac-plans .stage-picker .stage-trigger,
.ac-plans .stage-picker .stage-choice {
  border: 1px solid var(--line);
  color: var(--ink);
  background: var(--paper);
  padding: 0 9px;
  width: 100%;
  height: 37px;
  font-size: 13px;
  justify-content: flex-start;
  gap: 7px;
  min-width: 0;
}
.ac-plans .stage-filter .stage-trigger {
  font-size: inherit;
  height: 100%;
  gap: 5px;
  padding: 0 7px;
}
.ac-plans .stage-picker button span {
  min-width: 0;
  text-overflow: ellipsis;
  overflow: hidden;
}
.ac-plans .stage-picker button img,
.ac-plans .stage-picker button svg:first-child {
  width: 20px;
  height: 20px;
  flex: none;
  object-fit: contain;
  image-rendering: pixelated;
  color: var(--gray);
}
.ac-plans .stage-picker button small {
  font-weight: 500;
  font-size: 11px;
  color: var(--gray);
  margin-left: auto;
}
.ac-plans .stage-picker .stage-trigger svg:last-child {
  flex: none;
  width: 15px;
  color: var(--gray);
  margin-left: auto;
}
.ac-plans .stage-filter .stage-trigger svg:last-child {
  margin-left: 0;
}
.ac-plans .stage-trigger[aria-expanded="true"] svg:last-child {
  transform: rotate(180deg);
}
.ac-plans
  .stage-picker
  button
  img:is([data-boss="世界吞噬者"], [data-boss="毁灭者"]),
.ac-plans .group-line img:is([data-boss="世界吞噬者"], [data-boss="毁灭者"]) {
  object-fit: cover;
  object-position: left center;
  border-radius: 50%;
}
.ac-plans .stage-picker .stage-popover {
  position: fixed;
  inset: auto;
  padding: 0;
  overflow: hidden;
  z-index: 20;
  margin: 0;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--paper);
  color: var(--ink);
  box-shadow:
    0 10px 36px #050b2436,
    0 2px 6px #050b2414;
}
.ac-plans .stage-picker .stage-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  scrollbar-gutter: stable;
  margin: 4px;
  padding: 5px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scroll-padding: 5px;
}
.ac-plans .stage-picker .stage-choice {
  height: 43px;
  padding: 0 7px;
  background: var(--soft);
  border-color: var(--hair);
  font-size: 12px;
  gap: 6px;
}
.ac-plans .stage-picker .stage-choice img,
.ac-plans .stage-picker .stage-choice svg:first-child {
  width: 24px;
  height: 24px;
}
.ac-plans .stage-picker .stage-choice:hover,
.ac-plans .stage-picker .stage-trigger:enabled:hover {
  border-color: color-mix(in srgb, var(--active) 55%, var(--line));
  color: var(--active);
}
.ac-plans .stage-picker .stage-choice[aria-pressed="true"],
.ac-plans .stage-picker .stage-trigger[aria-expanded="true"] {
  color: var(--active);
  background: var(--tint);
  border-color: var(--active);
}
.ac-plans .stage-picker .stage-choice[aria-pressed="true"] :is(svg, small) {
  color: inherit;
}
.ac-plans .stage-picker .stage-choice:focus-visible {
  outline-offset: -2px;
}
@media (max-width: 465px) {
  .ac-plans .stage-picker .stage-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
