<script setup>
defineProps({
  page: Number,
  total: Number,
  size: { type: Number, default: 20 },
});
defineEmits(["update:page"]);
</script>
<template>
  <nav class="ui-pager" aria-label="分页">
    <button :disabled="page <= 1" @click="$emit('update:page', page - 1)">
      上一页</button
    ><span
      >第 {{ page }} 页 / 共 {{ Math.max(1, Math.ceil(total / size)) }} 页</span
    ><button
      :disabled="page * size >= total"
      @click="$emit('update:page', page + 1)"
    >
      下一页
    </button>
  </nav>
</template>
<style scoped>
.ui-pager {
  display: flex;
  gap: 16px;
  align-items: center;
  justify-content: flex-end;
  margin-top: 16px;
  color: var(--muted);
}
</style>
