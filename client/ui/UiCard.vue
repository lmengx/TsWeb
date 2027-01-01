<script setup>
defineProps({ title: String });
</script>
<template>
  <section class="ui-card">
    <header v-if="title || $slots.actions">
      <h2>{{ title }}</h2>
      <slot name="actions" />
    </header>
    <slot />
  </section>
</template>
<style scoped>
.ui-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 20px;
  box-shadow:
    var(--shadow-sm),
    inset 0 1px 0 var(--border-light);
  backdrop-filter: blur(18px);
  min-width: 0;
}
.ui-card header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}
.ui-card h2 {
  font-size: 15px;
  margin: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}
</style>
