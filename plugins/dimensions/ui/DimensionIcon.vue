<script setup>
defineProps({ name: { type: String, required: true } })
const paths = {
  layers: 'm12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
  worlds: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  people: 'M15 20v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M16 4a3.5 3.5 0 0 1 0 7M17 14q5 0 5 6',
  account: 'M3 5h18v14H3zM14 10h4m-4 4h3M11 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0M6 16q3-5 6 0',
  logs: 'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2',
  sync: 'M3 10a9 9 0 0 1 15-4l2 3m0-5v5h-5m6 5a9 9 0 0 1-15 4l-2-3m0 5v-5h5',
  settings: 'M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0M18 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  archive: 'M3 4h18v5H3zM5 9v11h14V9m-9 4h4',
  chat: 'M4 4h16v13H10l-6 4zM8 9h8m-8 4h4',
  shield: 'm12 3 8 3v6q0 5-8 9-8-4-8-9V6zM9 12l2 2 4-5',
  entry: 'M3 7h17l-4-4m4 4-4 4M21 17H4l4-4m-4 4 4 4',
  home: 'M3 10l9-7 9 7v11h-6v-8H9v8H3z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 6 6',
  next: 'm9 5 7 7-7 7',
  edit: 'm4 16 13-13 4 4-13 13-5 1zM14 6l4 4',
  start: 'M6 4v16l14-8z', stop: 'M5 5h14v14H5z',
  plus: 'M5 12h14M12 5v14',
}
</script>
<template>
  <svg class="dim-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="paths[name]" /></svg>
</template>
<style scoped>
.dim-icon { width: 17px; height: 17px; flex: none; }
</style>
