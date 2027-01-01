<script setup>
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  onUpdated,
  ref,
  useAttrs,
  useId,
} from "vue";
defineOptions({ inheritAttrs: false });
const props = defineProps({ modelValue: { default: undefined }, disabled: Boolean });
const emit = defineEmits(["update:modelValue", "change"]);
const attrs = useAttrs(),
  id = useId();
const native = ref(null),
  trigger = ref(null),
  panel = ref(null);
const open = ref(false),
  options = ref([]),
  active = ref(-1),
  position = ref({}),
  label = ref("");
const value = computed({
  get: () => props.modelValue,
  set: (v) => emit("update:modelValue", v),
});
const selected = computed(() =>
  options.value.find((o) => Object.is(o.value, props.modelValue)),
);
function syncOptions() {
  const rows = Array.from(native.value?.options || [], (o, index) => ({
    value: "_value" in o ? o._value : o.value,
    label: o.textContent.trim(),
    disabled: o.disabled || o.parentElement?.disabled === true,
    index,
  }));
  if (
    rows.length !== options.value.length ||
    rows.some(
      (o, i) =>
        o.label !== options.value[i]?.label ||
        !Object.is(o.value, options.value[i]?.value) ||
        o.disabled !== options.value[i]?.disabled,
    )
  )
    options.value = rows;
  const parent = native.value?.closest("label")?.cloneNode(true);
  parent
    ?.querySelectorAll(".dimension-select,small")
    .forEach((el) => el.remove());
  label.value = attrs["aria-label"] || parent?.textContent.trim() || "选择选项";
}
function close() {
  open.value = false;
}
async function show() {
  if (props.disabled || trigger.value?.matches(":disabled")) return;
  syncOptions();
  const rect = trigger.value.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom - 12,
    above = rect.top - 12;
  const up = below < 180 && above > below;
  const height = Math.min(280, Math.max(60, up ? above : below));
  const width = Math.min(Math.max(rect.width, 190), window.innerWidth - 20);
  position.value = {
    left:
      Math.max(10, Math.min(rect.left, window.innerWidth - width - 10)) + "px",
    width: width + "px",
    maxHeight: height + "px",
    ...(up
      ? { bottom: window.innerHeight - rect.top + 6 + "px" }
      : { top: rect.bottom + 6 + "px" }),
  };
  active.value = options.value.findIndex(
    (o) => Object.is(o.value, props.modelValue) && !o.disabled,
  );
  if (active.value < 0)
    active.value = options.value.findIndex((o) => !o.disabled);
  open.value = true;
  await nextTick();
  scrollActive();
}
function scrollActive() {
  panel.value
    ?.querySelector('[data-active="true"]')
    ?.scrollIntoView?.({ block: "nearest" });
}
function choose(option) {
  if (!option || option.disabled || native.value?.matches(":disabled"))
    return close();
  native.value.selectedIndex = option.index;
  native.value.dispatchEvent(new Event("change", { bubbles: true }));
  close();
  trigger.value?.focus();
}
async function key(event) {
  if (event.key === "Tab") {
    close();
    return;
  }
  if (event.key === "Escape") {
    if (open.value) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    return;
  }
  if (
    ["ArrowDown", "ArrowUp", "Home", "End", "Enter", " "].includes(event.key)
  ) {
    event.preventDefault();
    event.stopPropagation();
    if (!open.value) {
      await show();
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      choose(options.value[active.value]);
      return;
    }
    const enabled = options.value
      .filter((o) => !o.disabled)
      .map((o) => o.index);
    let cursor = enabled.indexOf(active.value);
    if (event.key === "Home") cursor = 0;
    else if (event.key === "End") cursor = enabled.length - 1;
    else
      cursor =
        (cursor + (event.key === "ArrowUp" ? -1 : 1) + enabled.length) %
        enabled.length;
    active.value = enabled[cursor] ?? -1;
    await nextTick();
    scrollActive();
  } else if (
    event.key.length === 1 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  ) {
    await show();
    const found = options.value.find(
      (o) =>
        !o.disabled &&
        o.label.toLocaleLowerCase().startsWith(event.key.toLocaleLowerCase()),
    );
    if (found) active.value = found.index;
    await nextTick();
    scrollActive();
  }
}
function outside(event) {
  if (
    !trigger.value?.contains(event.target) &&
    !panel.value?.contains(event.target)
  )
    close();
}
function scroll(event) {
  if (!panel.value?.contains(event.target)) close();
}
function invalid(event) {
  event.preventDefault();
  trigger.value?.focus();
  show();
}
onMounted(() => {
  syncOptions();
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("scroll", scroll, true);
  window.addEventListener("resize", close);
});
onUpdated(syncOptions);
onUnmounted(() => {
  document.removeEventListener("pointerdown", outside, true);
  document.removeEventListener("scroll", scroll, true);
  window.removeEventListener("resize", close);
});
</script>
<template>
  <div class="dimension-select">
    <button
      ref="trigger"
      type="button"
      role="combobox"
      class="dim-select-trigger"
      :class="{ 'is-open': open }"
      :disabled="disabled"
      :aria-label="label"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-controls="open ? id + '-list' : undefined"
      :aria-activedescendant="
        open && active >= 0 ? id + '-' + active : undefined
      "
      :aria-required="attrs.required !== undefined && attrs.required !== false"
      @click="open ? close() : show()"
      @keydown="key"
      @blur="close"
    >
      <span>{{ selected?.label || "请选择" }}</span
      ><svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        aria-hidden="true"
      >
        <path d="m7 10 5 5 5-5" />
      </svg>
    </button>
    <select
      ref="native"
      v-model="value"
      v-bind="attrs"
      :disabled="disabled"
      class="dim-select-native"
      tabindex="-1"
      aria-hidden="true"
      @change="emit('change', $event)"
      @invalid="invalid"
    >
      <slot />
    </select>
    <Teleport to="#tsweb-overlays">
      <div
        v-if="open"
        :id="id + '-list'"
        ref="panel"
        class="dimension-select-menu"
        role="listbox"
        :aria-label="label"
        :style="position"
        @pointerdown.prevent
      >
        <div
          v-for="option in options"
          :id="id + '-' + option.index"
          :key="option.index"
          role="option"
          class="dim-select-option"
          :class="{
            selected: Object.is(option.value, modelValue),
            disabled: option.disabled,
          }"
          :aria-selected="Object.is(option.value, modelValue)"
          :aria-disabled="option.disabled"
          :data-active="active === option.index"
          @pointermove="!option.disabled && (active = option.index)"
          @click.stop="choose(option)"
        >
          <span>{{ option.label }}</span
          ><svg
            v-if="Object.is(option.value, modelValue)"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path d="m5 12 4 4L19 6" />
          </svg>
        </div>
      </div>
    </Teleport>
  </div>
</template>
<style scoped>
.dimension-select {
  position: relative;
  min-width: 0;
  width: 100%;
  font: inherit;
  color: var(--text);
}
.dimension-select > .dim-select-native {
  position: absolute !important;
  inset: 0 !important;
  width: 100% !important;
  height: 100% !important;
  opacity: 0 !important;
  pointer-events: none !important;
  margin: 0 !important;
  padding: 0 !important;
}
.dimension-select > .dim-select-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-width: 0;
  min-height: 42px;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--input);
  color: var(--text);
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.15s,
    box-shadow 0.15s;
  white-space: normal;
}
.dim-select-trigger > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.dim-select-trigger > svg {
  flex-shrink: 0;
  color: var(--muted);
  transition: transform 0.15s;
}
.dim-select-trigger.is-open > svg {
  transform: rotate(180deg);
}
.dimension-select > .dim-select-trigger:hover:not(:disabled) {
  border-color: var(--accent);
}
.dimension-select > .dim-select-trigger:focus-visible,
.dimension-select > .dim-select-trigger.is-open {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent);
}
.dimension-select > .dim-select-trigger:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
<style>
/* Teleported menus own their palette, so page and modal styles remain identical. */
.dimension-select-menu {
  color-scheme: inherit;
  position: fixed;
  z-index: 100100;
  box-sizing: border-box;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 5px;
  border: 1px solid light-dark(#d3d8ea, #354466);
  border-radius: 11px;
  background: light-dark(#fff, #171f36);
  color: light-dark(#20243e, #edf0ff);
  box-shadow:
    0 12px 32px #05192626,
    0 2px 6px #0519260d;
  font:
    12px/1.6 -apple-system,
    BlinkMacSystemFont,
    "Segoe UI",
    "Microsoft YaHei",
    sans-serif;
  scrollbar-width: thin;
}
.dimension-select-menu .dim-select-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 39px;
  box-sizing: border-box;
  padding: 9px 11px;
  border-radius: 6px;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.dim-select-option > svg {
  flex-shrink: 0;
}
.dimension-select-menu .dim-select-option[data-active="true"]:not(.disabled) {
  background: light-dark(#f2f3ff, #262e53);
}
.dimension-select-menu .dim-select-option.selected {
  color: light-dark(#5045cc, #b2adff);
  font-weight: 600;
  background: light-dark(#eaeaff, #2a2c56);
}
.dimension-select-menu .dim-select-option.disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
</style>
