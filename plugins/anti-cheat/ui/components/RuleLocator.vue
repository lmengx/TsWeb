<script setup>
import { computed, nextTick, ref, useId, watch } from "vue";

const props = defineProps({
  noun: { type: String, required: true },
  progresses: { type: Array, required: true },
  restrictions: { type: Object, required: true },
  catalog: { type: Object, required: true },
});
const emit = defineEmits(["locate"]);
const listId = useId();
const query = ref("");
const open = ref(false);
const active = ref(0);
const popup = ref(null);
const keyword = computed(() => query.value.trim().toLowerCase());
const matches = computed(() => {
  const term = keyword.value;
  if (!term) return [];
  const id = /^#?\d+$/.test(term) ? Number(term.replace("#", "")) : null;
  const hits = [];
  for (const progress of props.progresses) {
    const rules = props.restrictions[progress] || [];
    rules.forEach((rule, index) => {
      const info = props.catalog[rule.id] || {};
      const found = id !== null
        ? rule.id !== "" && Number(rule.id) === id
        : [info.chinese, info.name, info.english, info.internal, info.search].some(
            (name) => name?.toLowerCase().includes(term),
          );
      if (found) hits.push({ progress, index, rule, name: info.chinese || info.name || info.english });
    });
  }
  return hits;
});
watch(() => props.restrictions, () => {
  query.value = "";
  open.value = false;
});
watch(matches, () => {
  active.value = 0;
  if (popup.value) popup.value.scrollTop = 0;
});
function choose(match) {
  open.value = false;
  emit("locate", match);
}
async function onKey(event) {
  if (event.isComposing || !keyword.value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    open.value = false;
    query.value = "";
    return;
  }
  if (!matches.value.length) return;
  if (event.key === "Enter") {
    event.preventDefault();
    choose(matches.value[active.value]);
    return;
  }
  if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
  event.preventDefault();
  open.value = true;
  const count = matches.value.length;
  active.value = (active.value + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
  await nextTick();
  popup.value?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
}
</script>

<template>
  <div class="rule-locator">
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="2" stroke-linecap="round" aria-hidden="true">
      <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" />
    </svg>
    <input
      v-model="query"
      type="search"
      role="combobox"
      autocomplete="off"
      aria-autocomplete="list"
      :aria-label="'搜索当前方案中的' + noun + '名称或 ID'"
      :placeholder="noun === '弹幕' ? '查找弹幕 / 装备 / ID' : '方案内查找' + noun + ' / ID'"
      :aria-expanded="open && !!keyword"
      :aria-controls="open && keyword ? listId : undefined"
      :aria-activedescendant="open && matches.length ? listId + '-' + active : undefined"
      @focus="open = true; active = 0"
      @input="open = true"
      @blur="open = false"
      @keydown="onKey"
    />
    <div v-if="open && keyword" ref="popup" class="locator-popup" @mousedown.prevent>
      <div role="status">
        {{ matches.length ? '当前方案 · ' + matches.length + ' 条匹配规则' : '当前方案中没有匹配的' + noun }}
      </div>
      <div :id="listId" role="listbox" :aria-label="noun + '规则位置'">
        <div
          v-for="(match, i) in matches"
          :id="listId + '-' + i"
          :key="match.progress + ':' + match.index"
          role="option"
          :aria-selected="i === active"
          @click="choose(match)"
        >
          <strong>{{ match.name || "未知" + noun }}</strong>
          <span>#{{ match.rule.id }}</span>
          <small>{{ match.progress }} · 第 {{ match.index + 1 }} 条</small>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rule-locator {
  position: relative;
  margin-left: auto;
  flex: 1 1 190px;
  max-width: 280px;
  min-width: 0;
}
.rule-locator svg {
  position: absolute;
  top: 50%;
  left: 10px;
  transform: translateY(-50%);
  color: var(--text-muted);
  pointer-events: none;
}
.rule-locator input {
  box-sizing: border-box;
  width: 100%;
  padding: 8px 9px 8px 32px;
  font-size: 12px;
  border: 1px solid var(--border-light);
  border-radius: 8px;
  background: var(--bg-input);
  color: var(--text-primary);
}
.rule-locator input:focus {
  outline: 2px solid var(--accent-primary);
  outline-offset: 1px;
}
.locator-popup {
  position: absolute;
  inset: calc(100% + 7px) 0 auto;
  z-index: 5;
  max-height: min(280px, 48cqh);
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--surface-solid, var(--bg-card));
  border: 1px solid var(--border-light);
  border-radius: 10px;
  box-shadow: 0 8px 24px #0002;
  font-size: 12px;
}
.locator-popup [role="status"] {
  padding: 10px 12px;
  color: var(--text-muted);
}
.locator-popup [role="option"] {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 4px 8px;
  padding: 9px 12px;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.locator-popup [aria-selected="true"],
.locator-popup [role="option"]:hover {
  background: color-mix(in srgb, var(--accent-primary) 12%, var(--bg-card));
}
.locator-popup span,
.locator-popup small {
  color: var(--text-secondary);
  font-size: 11px;
}
.locator-popup small {
  grid-column: 1 / -1;
}
@container (max-width: 540px) {
  .rule-locator {
    grid-column: 1 / -1;
    grid-row: 2;
    max-width: none;
    margin-left: 0;
  }
}
</style>
