<script setup>
defineProps({ name: String, size: { type: Number, default: 18 } });
const paths = {
  pulse: "M2 12h5l3-8 4 16 3-8h5",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  server: "M4 3h16v7H4zM4 14h16v7H4zM7 6.5h.01M7 17.5h.01M11 6.5h6M11 17.5h6",
  network: "M12 3v7M5 21v-7h14v7M12 14v7M8 3h8v6H8z",
  clock: "M12 8v5l3 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
  layers: "m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5",
  arrow: "M5 12h14m-5-5 5 5-5 5",
  chevron: "m9 5 7 7-7 7",
  down: "m6 9 6 6 6-6",
  capture: "M8 3H4v4M16 3h4v4M20 16v5h-4M8 21H4v-5M8 8h8v8H8z",
  download: "M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4",
  pause: "M8 5v14M16 5v14",
  play: "m8 4 12 8-12 8z",
  refresh:
    "M20 7v5h-5M4 17v-5h5M5 7a8 8 0 0 1 13-2l2 2M19 17a8 8 0 0 1-13 2l-2-2",
  search: "M21 21l-6-6M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0",
  check: "m5 12 4 4L19 6",
  close: "m6 6 12 12M18 6 6 18",
  settings: "M12 8v8M8 12h8M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  external: "M14 3h7v7M21 3l-9 9M10 3H3v18h18v-7",
  info: "M12 11v6M12 7h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
  bolt: "m13 2-9 12h7l-1 8 10-13h-7z",
  bell: "M5 17h14l-2-4V8a5 5 0 0 0-10 0v5zM10 21h4",
  code: "m8 7-5 5 5 5M16 7l5 5-5 5m-3-14-2 18",
};
</script>
<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path :d="paths[name] || paths.pulse" />
  </svg>
</template>
