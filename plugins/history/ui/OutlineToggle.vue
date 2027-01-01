<script setup>
defineProps({ modelValue: Boolean });
defineEmits(["update:modelValue"]);
</script>
<template>
  <button
    class="outline-toggle"
    type="button"
    role="switch"
    :aria-checked="modelValue"
    @click="$emit('update:modelValue', !modelValue)"
  >
    <span aria-hidden="true"></span>显示轮廓
  </button>
</template>
<style scoped>
button.outline-toggle[role="switch"] {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 32px;
  padding: 4px 6px;
  font-size: 12px;
  white-space: nowrap;
  border: 0;
  background: transparent;
  color: var(--text);
  cursor: pointer;
}
.outline-toggle span {
  display: flex;
  align-items: center;
  width: 28px;
  height: 16px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--muted) 56%, var(--input));
}
.outline-toggle span::after {
  content: "";
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: white;
  transform: translateX(2px);
  box-shadow: 0 1px 3px #0004;
}
.outline-toggle[aria-checked="true"] span { background: var(--cyan, #41d8cb); }
.outline-toggle[aria-checked="true"] span::after { transform: translateX(14px); background: #082434; }
.outline-toggle:focus-visible { outline: 2px solid var(--cyan); outline-offset: 1px; }
@media (prefers-reduced-motion: no-preference) {
  .outline-toggle span::after { transition: transform .15s ease; }
}
</style>
