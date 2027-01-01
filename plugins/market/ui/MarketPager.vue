<script setup>
import { computed } from 'vue';
import MarketIcon from './MarketIcon.vue';
const props = defineProps({ page: Number, total: Number, size: Number });
const emit = defineEmits(['update:page']);
const pages = computed(() => Math.max(1, Math.ceil(props.total / props.size)));
const items = computed(() => {
  const visible = new Set([1, pages.value]);
  for (let n = Math.max(1, props.page - 1); n <= Math.min(pages.value, props.page + 1); n++) visible.add(n);
  if (props.page <= 3) for (let n = 1; n <= Math.min(4, pages.value); n++) visible.add(n);
  if (props.page >= pages.value - 2) for (let n = Math.max(1, pages.value - 3); n <= pages.value; n++) visible.add(n);
  const result = [];
  for (const n of [...visible].sort((a, b) => a - b)) {
    const last = result.at(-1);
    if (last && n - last > 1) result.push(n - last === 2 ? last + 1 : `gap-${n}`);
    result.push(n);
  }
  return result;
});
</script>
<template>
  <nav class="market-pager" aria-label="插件分页">
    <button aria-label="上一页" :disabled="page <= 1" @click="emit('update:page', page - 1)"><MarketIcon class="previous" name="chevron" /></button>
    <template v-for="item in items" :key="item">
      <span v-if="typeof item === 'string'" class="market-ellipsis" aria-hidden="true">…</span>
      <button v-else :aria-label="'第 ' + item + ' 页'" :aria-current="item === page ? 'page' : undefined" @click="emit('update:page', item)">{{ item }}</button>
    </template>
    <button aria-label="下一页" :disabled="page >= pages" @click="emit('update:page', page + 1)"><MarketIcon name="chevron" /></button>
  </nav>
</template>
<style scoped>
.market-pager { display: flex; align-items: center; justify-content: center; gap: 5px; margin: 24px 0; }
.market-pager button { display: grid; place-items: center; min-width: 34px; height: 34px; padding: 0 6px; border: 0; border-radius: 4px; background: transparent; color: var(--muted); }
.market-pager button[aria-current="page"] { background: var(--primary); color: white; }
.market-pager button:disabled { opacity: .3; }
.market-ellipsis { width: 24px; text-align: center; color: var(--muted); }
.previous { transform: rotate(180deg); }
@media(max-width:400px) { .market-pager { gap: 2px; } .market-pager button { min-width: 29px; height: 32px; } .market-ellipsis { width: 17px; } }
</style>
