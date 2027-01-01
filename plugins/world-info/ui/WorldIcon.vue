<script setup>
defineProps({ name: String });
const paths = {
  pen: "M14 5l5 5M4 16 17 3a2 2 0 0 1 4 4L8 20l-5 1Z",
  pin: "M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0ZM14 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  wind: "M3 8h11a3 3 0 1 0-3-3M2 12h17a2.5 2.5 0 1 0-2-4M4 16h9a2.5 2.5 0 1 1-2 4",
  basic:
    "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18M12 3c-5 5-5 13 0 18 5-5 5-13 0-18Z",
  boss: "M7 3h10v7a5 5 0 0 1-10 0ZM7 5H3v2a5 5 0 0 0 5 5m9-7h4v2a5 5 0 0 1-5 5m-4 3v5m-4 1h8",
  secret: "M12 21v-6M3 9q9-1 9 8-9 1-9-8ZM21 3Q10 3 12 13 22 13 21 3Z",
  time: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2",
  terrain: "m2 18 7-13 8 13Zm12-6 3-5 5 11h-5M6 11l3 2 3-2",
  moon: "M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11ZM17 3v6m-3-3h6",
  npc: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm4-3a4 4 0 0 1 0 7m1 4q4 1 4 5",
  weather: "M6 19a4 4 0 0 1 0-8 6 6 0 0 1 12-1 4.5 4.5 0 0 1 0 9Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  refresh: "M20 10a8 8 0 1 0-1 7m1-13v6h-6",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  copy: "M9 9h12v12H9ZM15 6V3H3v12h3",
  check: "m5 12 4 4L19 6",
  right: "m9 6 6 6-6 6",
  undo: "m8 4-5 5 5 5M4 9h10a5 5 0 0 1 0 10H9",
  settings:
    "M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 11v5m0-9v.2",
};
</script>
<template>
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path :d="paths[name]" />
  </svg>
</template>
