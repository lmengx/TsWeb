<script setup>
import { computed, nextTick, onUnmounted, ref, watch } from "vue";
const props = defineProps({
  id: String,
  modelValue: String,
  options: { type: Array, default: () => [] },
  label: String,
  disabled: Boolean,
  stateLabel: String,
  pending: Boolean,
});
const emit = defineEmits(["update:modelValue"]);
const trigger = ref(null),
  panel = ref(null),
  search = ref(null);
const teleportTarget = ref("#tsweb-overlays");
const open = ref(false),
  query = ref(""),
  active = ref(0),
  position = ref({});
const selected = computed(() =>
  props.options.find((option) => option.id === props.modelValue),
);
const filtered = computed(() =>
  props.options.filter((option) =>
    option.name
      .toLocaleLowerCase()
      .includes(query.value.trim().toLocaleLowerCase()),
  ),
);
const listId = computed(() => `${props.id}-list`);
function close(restore = false) {
  open.value = false;
  if (restore) trigger.value?.focus();
}
async function show() {
  if (props.disabled) return;
  if (open.value) {
    close();
    return;
  }
  query.value = "";
  teleportTarget.value =
    trigger.value.closest('[role="dialog"]') || "#tsweb-overlays";
  active.value = Math.max(
    0,
    props.options.findIndex((option) => option.id === props.modelValue),
  );
  const box = trigger.value.getBoundingClientRect();
  const width = Math.min(Math.max(box.width, 330), window.innerWidth - 24);
  const below = window.innerHeight - box.bottom - 20;
  const above = box.top - 20;
  const upwards = below < 240 && above > below;
  const height = Math.max(120, Math.min(400, upwards ? above : below));
  position.value = {
    position: "fixed",
    width: `${width}px`,
    maxHeight: `${height}px`,
    left: `${Math.max(12, Math.min(box.left, window.innerWidth - width - 12))}px`,
    ...(upwards
      ? { bottom: `${window.innerHeight - box.top + 8}px` }
      : { top: `${box.bottom + 8}px` }),
  };
  open.value = true;
  await nextTick();
  search.value?.focus();
  scrollActive();
}
function pick(option) {
  if (!option || props.disabled) return;
  emit("update:modelValue", option.id);
  close(true);
}
function scrollActive() {
  panel.value
    ?.querySelectorAll('[role="option"]')
    [active.value]?.scrollIntoView?.({ block: "nearest" });
}
function keys(event) {
  if (event.key === "Escape") {
    event.preventDefault();
    close(true);
  } else if (event.key === "Tab") close(true);
  else if (event.key === "Enter") {
    event.preventDefault();
    pick(filtered.value[active.value]);
  } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
    event.preventDefault();
    const last = filtered.value.length - 1;
    active.value =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? last
          : Math.max(
              0,
              Math.min(
                last,
                active.value + (event.key === "ArrowDown" ? 1 : -1),
              ),
            );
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
function resize() {
  close();
}
watch(query, () => {
  active.value = 0;
});
watch(
  () => props.disabled,
  (value) => {
    if (value) close();
  },
);
watch(open, (value) => {
  if (value) {
    document.addEventListener("pointerdown", outside);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", resize);
  } else removeListeners();
});
function removeListeners() {
  document.removeEventListener("pointerdown", outside);
  window.removeEventListener("scroll", scroll, true);
  window.removeEventListener("resize", resize);
}
onUnmounted(removeListeners);
</script>

<template>
  <div class="preset-picker">
    <button
      :id="id"
      ref="trigger"
      type="button"
      class="picker-trigger"
      :class="{ expanded: open }"
      :value="modelValue"
      :disabled="disabled"
      :aria-label="label"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-controls="open ? listId : undefined"
      @click="show"
      @keydown.down.prevent="!open && show()"
      @keydown.up.prevent="!open && show()"
    >
      <span class="picker-icon"
        ><svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" /></svg
      ></span>
      <span class="picker-caption"
        ><small>{{ label }}</small
        ><strong>{{ selected?.name || "加载配置…" }}</strong></span
      >
      <span
        v-if="selected?.dirty"
        class="picker-dirty"
        title="此配置有未保存的修改"
        >未保存</span
      >
      <span v-if="stateLabel" class="preset-state" :class="{ pending }">{{
        stateLabel
      }}</span>
      <svg class="picker-chevron" viewBox="0 0 20 20" aria-hidden="true">
        <path d="m6 8 4 4 4-4" />
      </svg>
    </button>
    <Teleport :to="teleportTarget">
      <div
        v-if="open"
        ref="panel"
        class="preset-popover"
        :style="position"
        @keydown.stop="keys"
      >
        <div class="picker-search">
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="8.5" cy="8.5" r="5.5" />
            <path d="m13 13 4 4" /></svg
          ><input
            ref="search"
            v-model="query"
            :aria-label="`搜索${label}`"
            role="combobox"
            :aria-controls="listId"
            aria-expanded="true"
            aria-autocomplete="list"
            :aria-activedescendant="
              filtered[active] ? `${id}-option-${active}` : undefined
            "
            placeholder="搜索配置名称…"
            autocomplete="off"
          />
        </div>
        <div class="picker-menu-heading">
          <span>选择配置</span><span>{{ filtered.length }} 个</span>
        </div>
        <div
          :id="listId"
          class="picker-options"
          role="listbox"
          :aria-label="label"
        >
          <button
            v-for="(option, index) in filtered"
            :id="`${id}-option-${index}`"
            :key="option.id"
            class="picker-option"
            :class="{
              selected: option.id === modelValue,
              focused: index === active,
            }"
            type="button"
            role="option"
            tabindex="-1"
            :aria-selected="option.id === modelValue"
            :data-preset-id="option.id"
            @pointermove="active = index"
            @click="pick(option)"
          >
            <span class="option-copy"
              ><span class="option-name"
                >{{ option.name
                }}<i v-if="option.dirty" title="有未保存的修改" /></span
              ><small
                >{{ option.count }} 条规则 · {{ option.groups }} 个进度<span
                  v-if="option.applied"
                >
                  · 正在应用</span
                ><span v-if="option.dirty"> · 未保存</span></small
              ></span
            >
            <svg
              v-if="option.id === modelValue"
              class="option-check"
              viewBox="0 0 20 20"
              aria-hidden="true"
            >
              <path d="m4 10 4 4 8-8" />
            </svg>
          </button>
          <p v-if="!filtered.length" class="picker-empty">没有匹配的配置</p>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.preset-picker {
  min-width: 0;
}
.picker-trigger {
  display: flex;
  align-items: center;
  gap: 12px;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 9px 12px;
  border: 1px solid var(--border-light);
  border-radius: 10px;
  background: var(--bg-input);
  color: var(--text-primary);
  text-align: left;
  font: inherit;
  cursor: pointer;
  transition:
    border-color 0.15s,
    box-shadow 0.15s;
}
.picker-trigger:hover:not(:disabled),
.picker-trigger.expanded {
  border-color: var(--accent-primary);
  background: var(--bg-input);
  box-shadow: 0 0 0 3px
    color-mix(in srgb, var(--accent-primary) 9%, transparent);
}
.picker-trigger:disabled {
  opacity: 0.55;
  cursor: wait;
}
.picker-icon {
  display: grid;
  place-items: center;
  flex: 0 0 34px;
  height: 34px;
  border-radius: 9px;
  color: var(--accent-primary);
  background: color-mix(in srgb, var(--accent-primary) 12%, transparent);
}
svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex-shrink: 0;
}
.picker-caption {
  display: grid;
  gap: 3px;
  flex: 1;
  min-width: 0;
}
.picker-caption small {
  color: var(--text-muted);
  font-size: 10px;
}
.picker-caption strong {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
}
.picker-chevron {
  color: var(--text-muted);
  width: 16px;
  height: 16px;
  transition: transform 0.15s;
}
.expanded .picker-chevron {
  transform: rotate(180deg);
}
.preset-state {
  flex-shrink: 0;
  padding: 4px 7px;
  border-radius: 5px;
  color: #16a34a;
  background: #16a34a15;
  font-size: 10px;
  white-space: nowrap;
}
.preset-state.pending {
  color: #d97706;
  background: #f59e0b1f;
}
.picker-dirty {
  color: #d97706;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
}
.preset-popover {
  z-index: 10010;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  padding: 6px;
  overflow: hidden;
  border: 1px solid var(--border-light);
  border-radius: 12px;
  background: var(--surface-solid, var(--bg-card));
  color: var(--text-primary);
  box-shadow:
    0 16px 45px #0004,
    0 2px 8px #0002;
}
.picker-search {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  margin: 4px 4px 6px;
  padding: 8px 10px;
  border: 1px solid var(--border-light);
  border-radius: 7px;
  background: var(--bg-input);
  color: var(--text-muted);
}
.picker-search svg {
  width: 16px;
  height: 16px;
}
.picker-search input {
  box-sizing: border-box;
  min-width: 0;
  width: 100%;
  padding: 0;
  margin: 0;
  border: 0;
  border-radius: 0;
  box-shadow: none;
  outline: 0;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 12px;
  min-height: 20px;
  height: 20px;
}
.picker-search input:focus-visible,
.picker-search input:focus {
  outline: none;
  box-shadow: none;
}
.picker-search:focus-within {
  border-color: var(--accent-primary);
}
.picker-menu-heading {
  display: flex;
  justify-content: space-between;
  flex-shrink: 0;
  padding: 5px 10px 8px;
  color: var(--text-muted);
  font-size: 10px;
}
.picker-options {
  overflow-y: auto;
  min-height: 0;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--accent-primary) transparent;
}
.picker-option {
  display: flex;
  align-items: center;
  gap: 12px;
  box-sizing: border-box;
  width: 100%;
  padding: 11px 10px;
  margin: 2px 0;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.picker-option.focused,
.picker-option:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent-primary) 7%, var(--bg-card));
  border-color: transparent;
}
.picker-option.selected {
  background: color-mix(in srgb, var(--accent-primary) 10%, var(--bg-card));
}
.option-copy {
  min-width: 0;
  flex: 1;
  display: grid;
  gap: 5px;
}
.option-name {
  font-size: 12px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.option-name i {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin: 0 0 1px 7px;
  border-radius: 50%;
  background: #f59e0b;
  box-shadow: 0 0 0 3px #f59e0b20;
}
.option-copy small {
  color: var(--text-muted);
  font-size: 10px;
}
.option-check {
  color: var(--accent-primary);
  width: 18px;
  height: 18px;
}
.picker-empty {
  margin: 16px 10px 20px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}
button:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}
.picker-options::-webkit-scrollbar {
  width: 7px;
}
.picker-options::-webkit-scrollbar-thumb {
  border: 2px solid transparent;
  border-radius: 20px;
  background: var(--accent-primary);
  background-clip: padding-box;
}
@supports selector(::-webkit-scrollbar) {
  .picker-options {
    scrollbar-width: auto;
    scrollbar-color: auto;
  }
}
@media (max-width: 600px) {
  .picker-trigger {
    gap: 8px;
    padding: 8px;
  }
  .picker-icon {
    flex-basis: 28px;
    height: 28px;
  }
  .picker-caption strong {
    font-size: 12px;
  }
  .picker-dirty {
    font-size: 9px;
  }
}
</style>
