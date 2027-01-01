<script setup>
defineProps({ loading: Boolean, error: String });
defineEmits(["retry"]);
</script>
<template>
  <p v-if="error" class="ui-error" role="alert">
    {{ error }} <button @click="$emit('retry')">重试</button>
  </p>
  <p v-if="loading" role="status" class="ui-loading">正在加载…</p>
  <slot v-else />
</template>
<style scoped>
.ui-error {
  color: var(--danger);
  padding: 12px;
  border: 1px solid currentColor;
  border-radius: 8px;
}
.ui-loading {
  color: var(--muted);
  padding: 24px;
}
</style>
