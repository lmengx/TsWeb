<script setup>
import Icon from "./Icon.js";
import { computed, ref } from "vue";
import { stages, usePlanCatalog } from "./rules.js";
const { coverName, noun, profile, items, matches, sprite } = usePlanCatalog();
const props = defineProps({ value: [String, Number] });
const emit = defineEmits(["select"]);
const query = ref("");
const featured = profile?.featured ?? [
  2336, 3318, 188, 29, 74, 4956, 3617, 5522, 398, 4876, 575, 757, 3097, 3981,
  1291, 5000,
];
const limit = ref(48);
const results = computed(() => {
  const q = query.value.trim().toLowerCase();
  const bosses = stages
    .filter(
      ([name, id]) =>
        typeof id === "string" &&
        (name.includes(q) || id.toLowerCase().includes(q)),
    )
    .map(([, id]) => id);
  if (!q) return [...featured, ...bosses];
  return [...bosses, ...items.filter((i) => matches(i.id, q)).map((i) => i.id)];
});
</script>
<template>
  <section class="icon-picker">
    <div class="icon-title">
      <strong>方案图标</strong><img :src="sprite(value)" alt="" /><span>{{
        coverName(value)
      }}</span>
    </div>
    <label class="search"
      ><Icon name="search" /><input
        v-model="query"
        type="search"
        aria-label="搜索方案图标"
        :placeholder="'搜索 Boss、' + noun + '名称或 ID'"
        @input="limit = 48"
        @keydown.enter.prevent="results.length && emit('select', results[0])"
    /></label>
    <div class="icon-grid" :key="query" role="group" aria-label="可用图标">
      <button
        type="button"
        v-for="id of results.slice(0, limit)"
        :key="id"
        :aria-pressed="value === id"
        :title="coverName(id)"
        :aria-label="coverName(id)"
        @click="emit('select', id)"
      >
        <img :src="sprite(id)" alt="" /><Icon
          v-if="value === id"
          name="check"
        />
      </button>
      <small v-if="!results.length">没有匹配的图标</small>
      <button
        type="button"
        class="plain more-icons"
        v-if="results.length > limit"
        @click="limit += 48"
      >
        显示更多
      </button>
    </div>
  </section>
</template>
