<script setup>
import { iconPaths } from '../core/plugin-presentation.js';
defineProps({ name: { type: String, default: 'box' } });
</script>
<template>
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
    v-html="iconPaths[name] || iconPaths.box" />
</template>
