<script setup>
defineProps({ message: { type: String, required: true } })
const emit = defineEmits(['retry'])
</script>

<template>
  <div class="activation-notice" role="status">
    <svg class="activation-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v4.5" />
      <path d="M12 16h.01" />
    </svg>
    <p class="activation-text">{{ message }}</p>
    <button type="button" class="activation-retry" @click="emit('retry')">重新检查</button>
  </div>
</template>

<style scoped>
.activation-notice {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--warn) 45%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--warn) 10%, var(--bg-tertiary));
  color: var(--text-secondary, var(--text-muted));
  margin-bottom: 12px;
}
.activation-icon {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--warn);
}
.activation-text {
  margin: 0;
  font-size: 0.82rem;
  line-height: 1.7;
  flex: 1;
}
.activation-retry {
  flex-shrink: 0;
  font: inherit;
  font-size: 0.8rem;
  padding: 5px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  background: var(--bg-hover, transparent);
  color: var(--text-primary);
  cursor: pointer;
}
.activation-retry:hover {
  border-color: var(--accent-primary);
  color: var(--accent-primary);
}
.activation-retry:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}
</style>
