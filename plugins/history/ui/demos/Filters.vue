<script setup>
import { computed, ref } from "vue";
import BlockLabel from "./BlockLabel.vue";
import { people, blocks, actions, edits, filterRows } from "./data.js";
const props = defineProps({
  filters: Object,
  compact: Boolean,
  mapFirst: Boolean,
});
const more = ref(false);
const emit = defineEmits(["change", "reset"]);
const rows = [
  { key: "players", title: "玩家", values: people },
  { key: "blocks", title: "方块", values: blocks.map((b) => b.name) },
  { key: "actions", title: "操作", values: actions },
];
function change(key, value) {
  emit("change", { ...props.filters, [key]: value });
}
function toggle(key, value) {
  const selected = props.filters[key];
  change(
    key,
    selected.includes(value)
      ? selected.filter((v) => v !== value)
      : [...selected, value],
  );
}
function count(key, value) {
  return filterRows(edits, props.filters, key).filter(
    (r) =>
      r[{ players: "player", blocks: "block", actions: "action" }[key]] ===
      value,
  ).length;
}
const suggestions = computed(() => {
  const q = props.filters.q.trim();
  return q
    ? [
        ...people.map((name) => ({ key: "players", name })),
        ...blocks.map((b) => ({
          key: "blocks",
          name: b.name,
          detail: `物品 ${b.item} → 方块 ${b.tile}`,
        })),
      ]
        .filter((v) => v.name.includes(q))
        .slice(0, 4)
    : [];
});
function suggest(s) {
  emit("change", {
    ...props.filters,
    q: "",
    [s.key]: [...new Set([...props.filters[s.key], s.name])],
  });
}
</script>
<template>
  <section class="hd-filters" :class="{ compact }" aria-label="编辑筛选">
    <div class="hd-search-wrap">
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <circle cx="10" cy="10" r="6" />
        <path d="m15 15 5 5" />
      </svg>
      <input
        :value="filters.q"
        @input="change('q', $event.target.value)"
        aria-label="搜索玩家、方块或坐标"
        placeholder="搜索玩家、方块、坐标…"
      />
      <kbd>/</kbd>
      <div
        v-if="suggestions.length"
        class="hd-suggestions"
        aria-label="搜索建议"
      >
        <button
          v-for="s in suggestions"
          :key="s.key + s.name"
          @click="suggest(s)"
        >
          <span
            ><BlockLabel v-if="s.key === 'blocks'" :name="s.name" /><span
              v-else
              >{{ s.name }}</span
            >
            <small>{{ s.detail || "玩家" }}</small></span
          ><span>添加筛选 ↵</span>
        </button>
      </div>
    </div>
    <div class="hd-facet hd-time">
      <strong>时间</strong>
      <div class="hd-tags">
        <button
          v-for="t in [
            { id: 'hour', name: '近 1 小时' },
            { id: 'today', name: '今天' },
            { id: 'week', name: '近 7 天' },
            { id: 'custom', name: '自定义' },
          ]"
          :key="t.id"
          :aria-pressed="filters.time === t.id"
          @click="change('time', t.id)"
        >
          {{ t.name }}
        </button>
      </div>
    </div>
    <div v-if="filters.time === 'custom'" class="hd-dates">
      <label
        >开始<input
          type="datetime-local"
          :value="filters.from"
          @input="change('from', $event.target.value)" /></label
      ><label
        >结束<input
          type="datetime-local"
          :min="filters.from"
          :value="filters.to"
          @input="change('to', $event.target.value)"
      /></label>
      <p v-if="filters.to < filters.from" role="alert">
        结束时间应晚于开始时间
      </p>
    </div>
    <div
      v-for="row in rows.filter(
        (r) => !mapFirst || more || r.key === 'players',
      )"
      :key="row.key"
      class="hd-facet"
      :data-facet="row.key"
    >
      <strong>{{ row.title }}</strong>
      <div class="hd-tags">
        <button
          :aria-pressed="!filters[row.key].length"
          @click="change(row.key, [])"
        >
          全部</button
        ><button
          v-for="value in row.values"
          :key="value"
          :aria-pressed="filters[row.key].includes(value)"
          :class="{
            excluded:
              filters.modes[row.key] === 'exclude' &&
              filters[row.key].includes(value),
          }"
          @click="toggle(row.key, value)"
        >
          <BlockLabel v-if="row.key === 'blocks'" :name="value" /><span
            v-else
            >{{ value }}</span
          >
          <span>{{ count(row.key, value) }}</span>
        </button>
      </div>
      <select
        :aria-label="row.title + '筛选方式'"
        :value="filters.modes[row.key]"
        @change="
          change('modes', { ...filters.modes, [row.key]: $event.target.value })
        "
      >
        <option value="include">只看所选</option>
        <option value="exclude">排除所选</option>
      </select>
    </div>
    <div class="hd-filter-foot">
      <span v-if="!mapFirst">同类多选取并集，不同条件同时满足</span
      ><button
        v-else
        class="hd-text-button"
        :aria-expanded="more"
        @click="more = !more"
      >
        {{ more ? "收起更多筛选" : "更多筛选：方块、操作" }}
        {{ more ? "−" : "＋" }}</button
      ><button class="hd-text-button" @click="emit('reset')">重置筛选</button>
    </div>
  </section>
</template>
