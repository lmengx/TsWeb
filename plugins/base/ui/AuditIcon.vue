<script setup>
defineProps({ name: String, size: { type: Number, default: 16 } })
const paths = {
  search: 'M20.5 20.5 16 16 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0',
  refresh: 'M20 11a8 8 0 0 0-14-4L3.5 10M3.5 4v6h6 M4 13a8 8 0 0 0 14 4l2.5-3M20.5 20v-6h-6',
  close: 'M6 6l12 12M18 6 6 18', arrow: 'M9 5l7 7-7 7', back: 'M15 5l-7 7 7 7',
  sliders: 'M4 7h8m4 0h4M4 17h4m4 0h8 M16 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M12 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  calendar: 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M3 10h18M8 3v4m8-4v4',
  ban: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M6 6l12 12',
  unban: 'M6 11h12q2 0 2 2v6q0 2-2 2H6q-2 0-2-2v-6q0-2 2-2M8 11V7a4 4 0 0 1 8 0M12 15v2',
  shield: 'M12 2q4 3 8 3v6q0 7-8 11-8-4-8-11V5q4 0 8-3ZM9 12l2 2 4-5',
  panel: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2M3 9h18M9 9v11',
  gift: 'M3 9h18v4H3ZM5 13v8h14v-8M12 21V9M12 9c-9 0-7-9-3-6 2 1 3 5 3 6 0-1 1-5 3-6 4-3 6 6-3 6',
  log: 'M6 3h9l4 4v14H5V3h1m9 0v5h4M9 12h6m-6 4h5',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2q0-4 8-4t8 4v2',
  alert: 'M10.4 4a1.9 1.9 0 0 1 3.2 0L22 18q1 2-1.8 2H3.8Q1 20 2 18ZM12 9v4m0 3v.2',
  copy: 'M9 9h11v12H9zM15 5V3H4v13h1',
  server: 'M3 4h18v6H3zM3 14h18v6H3ZM7 7h1m-1 10h1',
  terminal: 'M4 6l6 6-6 6M13 18h7',
}
</script>
<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="paths[name] || paths.log" /></svg>
</template>
