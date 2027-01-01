<script>
let nextPrefixId = 0;
</script>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";

const props = defineProps({
  modelValue: { type: Number, default: 0 },
  prefixes: { type: Array, default: () => [] },
  disabled: Boolean,
  ariaLabel: String,
});
const emit = defineEmits(["update:modelValue"]);
const id = `item-prefix-${++nextPrefixId}`;
const trigger = ref(null);
const menu = ref(null);
const searchInput = ref(null);
const query = ref("");
const target = ref(null);
const open = ref(false);
const activeIndex = ref(0);
const placement = ref("below");
const menuStyle = ref({});
const options = computed(() => [
  { id: 0, name: "无前缀" },
  ...props.prefixes.filter((prefix) => prefix.id !== 0),
]);
const selected = computed(() => options.value.find((option) => option.id === props.modelValue) || options.value[0]);
const filteredOptions = computed(() => {
  const words = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return options.value.filter((option) => words.every((word) =>
    option.name.toLowerCase().includes(word) || String(option.id).includes(word),
  ));
});
const activeId = computed(() => filteredOptions.value[activeIndex.value] ? `${id}-${activeIndex.value}` : undefined);

function close(restoreFocus = false) {
  open.value = false;
  if (restoreFocus) trigger.value?.focus({ preventScroll: true });
}
function positionMenu() {
  const anchor = trigger.value;
  const owner = target.value;
  if (!anchor || !owner) return;
  const a = anchor.getBoundingClientRect();
  const b = owner.getBoundingClientRect();
  const scaleX = b.width / owner.offsetWidth || 1;
  const scaleY = b.height / owner.offsetHeight || 1;
  const viewport = window.visualViewport;
  const lowerEdge = Math.min(b.bottom, viewport ? viewport.offsetTop + viewport.height : window.innerHeight) - 8;
  const upperEdge = Math.max(b.top, viewport?.offsetTop || 0) + 8;
  const below = Math.max(0, (lowerEdge - a.bottom - 6) / scaleY);
  const above = Math.max(0, (a.top - upperEdge - 6) / scaleY);
  const desired = Math.min(300, Math.max(1, filteredOptions.value.length) * 36 + 66);
  const goesBelow = open.value && Math.max(below, above) >= 120
    ? placement.value === "below" ? below >= 120 : above < 120
    : below >= desired || below >= above;
  const height = Math.min(desired, goesBelow ? below : above);
  const width = Math.min(Math.max(a.width / scaleX, 200), owner.clientWidth - 16);
  const left = Math.min(Math.max(8, (a.left - b.left) / scaleX - owner.clientLeft), owner.clientWidth - width - 8);
  placement.value = goesBelow ? "below" : "above";
  menuStyle.value = {
    left: `${left}px`,
    top: `${(goesBelow ? a.bottom - b.top + 6 : a.top - b.top - 6) / scaleY - owner.clientTop}px`,
    width: `${width}px`,
    maxHeight: `${height}px`,
    transform: goesBelow ? undefined : "translateY(-100%)",
  };
}
async function showMenu() {
  if (props.disabled || open.value) return;
  target.value = trigger.value.closest('[role="dialog"]');
  if (!target.value) return;
  query.value = "";
  activeIndex.value = Math.max(0, options.value.findIndex((option) => option.id === props.modelValue));
  positionMenu();
  open.value = true;
  await nextTick();
  searchInput.value?.focus({ preventScroll: true });
  revealActive();
}
function revealActive() {
  menu.value?.querySelector(`[data-index="${activeIndex.value}"]`)?.scrollIntoView?.({ block: "nearest" });
}
function choose(index) {
  if (props.disabled || !filteredOptions.value[index]) return;
  emit("update:modelValue", filteredOptions.value[index].id);
  close(true);
}
async function keydown(event) {
  if (props.disabled) return;
  if (event.isComposing || event.keyCode === 229) return;
  const searching = event.target === searchInput.value;
  if (event.key === "Escape" && open.value) {
    event.preventDefault();
    event.stopPropagation();
    close(true);
  } else if (["ArrowDown", "ArrowUp"].includes(event.key) || (!searching && ["Home", "End"].includes(event.key))) {
    event.preventDefault();
    if (!open.value) await showMenu();
    else if (event.key === "ArrowDown") activeIndex.value = Math.min(filteredOptions.value.length - 1, activeIndex.value + 1);
    else if (event.key === "ArrowUp") activeIndex.value = Math.max(0, activeIndex.value - 1);
    if (event.key === "Home") activeIndex.value = 0;
    if (event.key === "End") activeIndex.value = filteredOptions.value.length - 1;
    await nextTick();
    revealActive();
  } else if ((event.key === "Enter" || (!searching && event.key === " ")) && open.value) {
    event.preventDefault();
    choose(activeIndex.value);
  } else if (event.key === "Tab" && open.value) close(true);
}
function outside(event) {
  if (!trigger.value?.contains(event.target) && !menu.value?.contains(event.target)) close();
}
function scroll(event) {
  if (!menu.value?.contains(event.target)) positionMenu();
}
function listen(add) {
  const action = add ? "addEventListener" : "removeEventListener";
  document[action]("pointerdown", outside, true);
  document[action]("focusin", outside, true);
  document[action]("scroll", scroll, true);
  window[action]("resize", positionMenu);
  window.visualViewport?.[action]("resize", positionMenu);
  window.visualViewport?.[action]("scroll", positionMenu);
}
watch(query, async () => {
  activeIndex.value = Math.max(0, filteredOptions.value.findIndex((option) => option.id === props.modelValue));
  if (!open.value) return;
  positionMenu();
  await nextTick();
  revealActive();
});
watch(open, (value) => listen(value), { flush: "sync" });
watch(() => props.disabled, (value) => { if (value) close(); });
onBeforeUnmount(() => listen(false));
</script>

<template>
  <button ref="trigger" type="button" role="combobox" class="prefix-trigger" :class="{ 'is-open': open }"
    :disabled="disabled" :aria-label="ariaLabel" aria-haspopup="listbox" :aria-expanded="open"
    :aria-controls="open ? id : undefined"
    @click="open ? close() : showMenu()" @keydown="keydown">
    <span class="prefix-value">{{ selected.name }}<small v-if="selected.id"> · {{ selected.id }}</small></span>
    <svg class="prefix-chevron" width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 8 5 5 5-5" /></svg>
  </button>
  <Teleport v-if="target" :to="target">
    <div v-if="open" ref="menu" class="prefix-menu" :style="menuStyle" :data-placement="placement" @keydown="keydown">
      <div class="prefix-search">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></svg>
        <input ref="searchInput" v-model="query" type="text" role="combobox" class="prefix-search-input"
          :aria-label="`搜索${ariaLabel || '前缀'}`" placeholder="搜索前缀名称或 ID" autocomplete="off"
          aria-autocomplete="list" aria-expanded="true" :aria-controls="id" :aria-activedescendant="activeId" />
      </div>
      <div :id="id" class="prefix-options" role="listbox" :aria-label="ariaLabel">
      <div v-for="(option, index) in filteredOptions" :id="`${id}-${index}`" :key="option.id"
        class="prefix-option" :class="{ 'is-active': activeIndex === index, 'is-selected': modelValue === option.id }"
        :data-index="index" :data-value="option.id" role="option" :aria-selected="modelValue === option.id"
        @pointerdown.prevent @pointermove="activeIndex = index" @click.stop="choose(index)">
        <span>{{ option.name }}</span><small v-if="option.id">{{ option.id }}</small>
        <svg v-if="modelValue === option.id" width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 10 4 4 8-8" /></svg>
        <span v-else class="prefix-check-space" />
      </div>
      </div>
      <p v-if="!filteredOptions.length" class="prefix-empty" role="status">没有匹配的前缀</p>
    </div>
  </Teleport>
</template>

<style scoped>
.prefix-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  line-height: normal;
  text-align: left;
  cursor: pointer;
  transition: border-color 140ms, box-shadow 140ms;
}
.prefix-value { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prefix-value small { color: var(--text-muted); font-size: 11px; }
.prefix-chevron { flex-shrink: 0; color: var(--text-secondary); transition: transform 140ms; }
.is-open .prefix-chevron { transform: rotate(180deg); }
.prefix-trigger:hover:not(:disabled), .prefix-trigger.is-open { border-color: var(--accent-primary); }
.prefix-trigger:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}
.prefix-trigger:disabled { opacity: 0.5; cursor: not-allowed; }
.prefix-menu {
  display: flex;
  flex-direction: column;
  position: absolute;
  z-index: 10;
  box-sizing: border-box;
  overflow: hidden;
  padding: 5px;
  border: 1px solid color-mix(in srgb, var(--text-secondary) 32%, var(--border-color));
  border-radius: 10px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22), 0 2px 6px rgba(0, 0, 0, 0.08);
  animation: prefix-reveal 120ms ease-out;
}
.prefix-search {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
  margin: 1px 1px 5px;
  padding: 0 8px;
  border: 1px solid var(--border-color);
  border-radius: 7px;
  color: var(--text-muted);
  background: var(--bg-tertiary);
}
.prefix-search:focus-within { border-color: var(--accent-primary); }
.prefix-search .prefix-search-input {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  border: 0;
  border-radius: 0;
  padding: 9px 0;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 12px;
  outline: none;
  box-shadow: none;
}
.prefix-search-input::placeholder { color: var(--text-muted); }
.prefix-options {
  overflow-y: auto;
  min-height: 0;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}
.prefix-empty { margin: 8px 4px 12px; color: var(--text-muted); font-size: 12px; text-align: center; }
.prefix-option {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  box-sizing: border-box;
  padding: 7px 9px;
  border-radius: 6px;
  color: var(--text-primary);
  font-size: 13px;
  line-height: 20px;
  cursor: pointer;
}
.prefix-option > span:first-child { flex: 1; }
.prefix-option small { color: var(--text-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.prefix-option.is-selected { color: var(--accent-primary); font-weight: 600; background: color-mix(in srgb, var(--accent-primary) 9%, var(--bg-secondary)); }
.prefix-option.is-active { background: color-mix(in srgb, var(--accent-primary) 15%, var(--bg-secondary)); }
.prefix-option.is-selected small { color: inherit; }
.prefix-check-space { width: 14px; flex-shrink: 0; }
@keyframes prefix-reveal { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .prefix-trigger, .prefix-chevron { transition: none; }
  .prefix-menu { animation: none; }
}
</style>
