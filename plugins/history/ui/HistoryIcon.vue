<script>
const paths = {
  player: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2",
  item: "M3 7 12 2l9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5",
  globe: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c6 5 6 15 0 20-6-5-6-15 0-20Z",
  history: "M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2",
  expand: "M9 3H4a1 1 0 0 0-1 1v5m12-6h5a1 1 0 0 1 1 1v5M3 15v5a1 1 0 0 0 1 1h5m6 0h5a1 1 0 0 0 1-1v-5",
  plus: "M5 12h14m-7-7v14",
  minus: "M5 12h14",
  previous: "m14 6-6 6 6 6",
  next: "m10 6 6 6-6 6",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  bounds: "M3 9V4a1 1 0 0 1 1-1h5m6 0h5a1 1 0 0 1 1 1v5m0 6v5a1 1 0 0 1-1 1h-5m-6 0H4a1 1 0 0 1-1-1v-5M8 8h8v8H8Z",
  select: "M8 4H4v4m8-4h2m4 0h2v4M4 12v2m0 4v2h4m12-8v1m-8 7h1m-2-9 10 4-4 1-1 5z",
  move: "M12 3v18M3 12h18M9 6l3-3 3 3M6 9l-3 3 3 3m12-6 3 3-3 3M9 18l3 3 3-3",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  close: "M6 6l12 12M18 6 6 18",
  down: "m6 9 6 6 6-6",
  map: "m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16m6-14v16",
  chest: "M3 11V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v12H3zM3 11h7m4 0h7M10 9h4v5h-4zM7 4v7m10-7v7",
  settings: "M4 7h9m4 0h3M4 17h3m4 0h9M17 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  sliders: "M3 5h18M6 12h12m-9 7h6",
  refresh: "M20 5v5h-5M4 19v-5h5M4 9a8.5 8.5 0 0 1 16 1M20 15a8.5 8.5 0 0 1-16-1",
  chart: "M4 4v16h16M8 15v-4m5 4V5m5 10V8",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  locate: "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM12 1v5m0 12v5M1 12h5m12 0h5M12 12h.01",
  filter: "M3 4h18l-7 9v5l-4 2v-7z",
};
</script>
<script setup>
defineProps({ name: { type: String, required: true } });
</script>
<template>
  <svg class="history-icon" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
    <path :d="paths[name]" />
  </svg>
</template>
