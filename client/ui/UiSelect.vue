<script setup>
import { computed, nextTick, onUnmounted, ref, useId, watch } from "vue";

defineOptions({ inheritAttrs: false });
const props = defineProps({
  modelValue: [String, Number, Boolean],
  options: { type: Array, required: true },
  label: { type: String, required: true },
  placeholder: String,
  searchLabel: String,
  filterOption: Function,
  alwaysSearch: Boolean,
  menuClass: String,
  hideDetail: Boolean,
  disabled: Boolean,
});
const emit = defineEmits(["update:modelValue"]);
const id = useId();
const trigger = ref(null);
const panel = ref(null);
const menu = ref(null);
const search = ref(null);
const query = ref("");
const searchable = computed(() => !!props.searchLabel && (props.alwaysSearch || props.options.length > 5));
const matches = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  if (!term) return props.options;
  if (props.filterOption) return props.options.filter(option => props.filterOption(option, term));
  return props.options.filter(({ label, keywords }) =>
    [label, keywords].some((text) =>
      String(text ?? "")
        .toLocaleLowerCase()
        .includes(term),
    ),
  );
});
function filter(event) {
  query.value = event.target.value;
  active.value = 0;
  menu.value.scrollTop = 0;
}
const active = ref(-1);
const open = ref(false);
const selected = computed(() => props.options.find((o) => o.value === props.modelValue));
const unavailable = computed(() => props.disabled || !props.options.length);
let prefix = "",
  timer;

function position() {
  if (!panel.value || !menu.value || !trigger.value) return;
  const rect = trigger.value.getBoundingClientRect();
  if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth)
    return close();
  const below = window.innerHeight - rect.bottom - 16;
  const above = rect.top - 16;
  const up = below < Math.min(menu.value.scrollHeight + (searchable.value ? 58 : 12), 280) && above > below;
  const width = Math.min(window.innerWidth - 20, Math.max(rect.width, searchable.value ? 244 : 132));
  Object.assign(panel.value.style, {
    width: width + "px",
    left: Math.max(10, Math.min(rect.left, window.innerWidth - width - 10)) + "px",
    top: up ? "auto" : rect.bottom + 6 + "px",
    bottom: up ? window.innerHeight - rect.top + 6 + "px" : "auto",
    maxHeight: Math.max(0, Math.min(up ? above : below, 280)) + "px",
    transformOrigin: up ? "bottom" : "top",
  });
}
function onScroll(event) {
  // Scroll events from focusing or revealing the trigger can arrive after the menu opens.
  if (event.target === document || event.target.contains?.(trigger.value)) position();
}
function outside(event) {
  if (!panel.value?.contains(event.target) && !trigger.value?.contains(event.target)) close();
}
function close() {
  open.value = false;
  query.value = "";
  clearTimeout(timer);
  prefix = "";
  document.removeEventListener("pointerdown", outside, true);
  document.removeEventListener("focusin", outside, true);
  window.removeEventListener("resize", position);
  document.removeEventListener("scroll", onScroll, true);
}
function highlight(index) {
  active.value = index;
  const node = menu.value?.children[index];
  if (!node) return;
  const list = menu.value;
  if (node.offsetTop < list.scrollTop) list.scrollTop = node.offsetTop;
  else if (node.offsetTop + node.offsetHeight > list.scrollTop + list.clientHeight)
    list.scrollTop = node.offsetTop + node.offsetHeight - list.clientHeight;
}
async function show() {
  if (unavailable.value) return;
  trigger.value.focus({ preventScroll: true });
  active.value = Math.max(0, props.options.indexOf(selected.value));
  open.value = true;
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("focusin", outside, true);
  window.addEventListener("resize", position);
  document.addEventListener("scroll", onScroll, true);
  await nextTick();
  position();
  highlight(active.value);
  if (window.matchMedia?.("(pointer: fine)").matches) search.value?.focus({ preventScroll: true });
}
function choose(index) {
  const option = matches.value[index];
  if (!option || unavailable.value) return;
  emit("update:modelValue", option.value);
  close();
  trigger.value.focus({ preventScroll: true });
}
function key(event) {
  const { key } = event;
  if (event.isComposing) return;
  if (key === "Tab") {
    if (open.value) trigger.value.focus({ preventScroll: true });
    return close();
  }
  if (event.target === search.value && !["ArrowDown", "ArrowUp", "Escape", "Enter"].includes(key)) return;
  if (key === "Escape" && !open.value) return;
  const printable = key.length === 1 && !event.altKey && !event.metaKey && !event.ctrlKey;
  if (!printable && !["ArrowDown", "ArrowUp", "Home", "End", "Enter", "Escape"].includes(key)) return;
  event.preventDefault();
  event.stopPropagation();
  if (key === "Escape") {
    close();
    trigger.value.focus({ preventScroll: true });
    return;
  }
  if (key === "Enter" || key === " ") return open.value ? choose(active.value) : show();
  const count = matches.value.length;
  if (!count) return;
  if (!open.value) {
    show();
    if (key.startsWith("Arrow") && !selected.value) return;
  }
  if (key === "ArrowDown") return highlight(Math.min(count - 1, active.value + 1));
  if (key === "ArrowUp") return highlight(Math.max(0, active.value - 1));
  if (key === "Home") return highlight(0);
  if (key === "End") return highlight(count - 1);
  if (searchable.value) {
    query.value += key;
    active.value = 0;
    nextTick(() => search.value?.focus({ preventScroll: true }));
    return;
  }
  clearTimeout(timer);
  prefix += key.toLocaleLowerCase();
  timer = setTimeout(() => (prefix = ""), 600);
  const match = props.options.findIndex((o) => String(o.label).toLocaleLowerCase().startsWith(prefix));
  if (match >= 0) highlight(match);
}
watch(unavailable, (value) => {
  if (value) close();
});
onUnmounted(close);
</script>

<template>
  <button
    v-bind="$attrs"
    ref="trigger"
    class="ui-select"
    type="button"
    role="combobox"
    aria-haspopup="listbox"
    :value="modelValue"
    :aria-label="label"
    :disabled="unavailable"
    :aria-expanded="open"
    :aria-controls="open ? id : undefined"
    :aria-activedescendant="open && matches.length ? id + '-' + active : undefined"
    @click="open ? close() : show()"
    @keydown="key"
  >
    <span :class="{ placeholder: !selected || selected.value === '' }"
      >{{ selected?.label || placeholder
      }}<template v-if="selected?.detail && !hideDetail"> · {{ selected.detail }}</template></span
    >
    <svg
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="m5 8 5 5 5-5" />
    </svg>
  </button>
  <Teleport to="#tsweb-overlays">
    <div v-if="open" ref="panel" class="ui-select-menu" :class="menuClass">
      <input
        v-if="searchable"
        ref="search"
        type="search"
        role="combobox"
        :aria-label="searchLabel"
        :placeholder="searchLabel"
        :value="query"
        autocomplete="off"
        :aria-controls="id"
        aria-expanded="true"
        :aria-activedescendant="matches.length ? id + '-' + active : undefined"
        @input="filter"
        @keydown="key"
      />
      <div ref="menu" :id="id" role="listbox" :aria-label="label" @mousedown.prevent>
        <div
          v-for="(option, index) in matches"
          :id="id + '-' + index"
          :key="option.value"
          :data-value="option.value"
          role="option"
          :aria-selected="option.value === modelValue"
          :class="{ active: index === active }"
          @pointermove="active = index"
          @click="choose(index)"
        >
          <span>{{ option.label }}</span
          ><small v-if="option.detail">{{ option.detail }}</small>
          <svg
            width="16"
            height="16"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="m4 10 4 4 8-8" />
          </svg>
        </div>
      </div>
      <p v-if="!matches.length" role="status">无匹配结果</p>
    </div>
  </Teleport>
</template>

<style scoped>
button.ui-select {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  min-height: 38px;
  padding: 7px 11px;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 400;
  color: var(--text);
  background: var(--input);
  text-align: left;
}
.ui-select span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ui-select .placeholder,
.ui-select svg {
  color: var(--muted);
}
.ui-select svg {
  flex: none;
  box-sizing: border-box;
  width: 21px;
  height: 21px;
  padding: 2px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
  transition: transform 160ms ease;
}
button.ui-select[aria-expanded="true"] {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--primary) 18%, transparent);
}
.ui-select[aria-expanded="true"] svg {
  transform: rotate(180deg);
  color: var(--accent);
}
.ui-select-menu {
  position: fixed;
  z-index: 10010;
  box-sizing: border-box;
  padding: 5px;
  display: flex;
  flex-direction: column;
  border: 1px solid color-mix(in srgb, var(--accent) 18%, var(--border));
  background: var(--surface-solid);
  border-radius: 14px;
  box-shadow:
    inset 0 1px #ffffff12,
    0 14px 40px #02051b38,
    0 3px 10px #02051b15;
}
.ui-select-menu [role="listbox"] {
  position: relative;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.ui-select-menu input[type="search"] {
  flex: none;
  width: 100%;
  margin-bottom: 5px;
  padding: 8px 10px;
  border-radius: 9px;
  font-size: 13px;
  outline-offset: -2px;
}
.ui-select-menu p {
  font-size: 13px;
  text-align: center;
  color: var(--muted);
  margin: 14px;
}
.ui-select-menu [role="option"] {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 37px;
  padding: 7px 10px;
  border-radius: 9px;
  color: var(--text);
  font-size: 13px;
  line-height: 1.4;
  cursor: pointer;
  user-select: none;
}
.ui-select-menu span {
  flex: 1;
  overflow-wrap: anywhere;
}
.ui-select-menu small {
  flex: none;
  color: var(--muted);
  font-size: 12px;
}
.ui-select-menu svg {
  flex: none;
  visibility: hidden;
}
.ui-select-menu .active {
  background: color-mix(in srgb, var(--accent) 9%, transparent);
}
.ui-select-menu [aria-selected="true"] {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  font-weight: 600;
}
.ui-select-menu [aria-selected="true"] svg {
  visibility: visible;
}
@media (prefers-reduced-motion: no-preference) {
  .ui-select-menu {
    animation: show-options 150ms ease-out;
  }
  @keyframes show-options {
    from {
      opacity: 0;
      transform: scaleY(0.96);
    }
  }
}
</style>
