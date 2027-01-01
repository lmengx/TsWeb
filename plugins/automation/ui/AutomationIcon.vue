<script setup>
defineProps({ name: { type: String, required: true } });
const paths = {
  save: "M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2M8 3v6h8V3M7 21v-8h10v8",
  cloud: "M7 18H6a4.5 4.5 0 0 1-.7-8.95 7 7 0 0 1 13.3-.55A4.8 4.8 0 0 1 18 18h-1m-5 3v-10m-4 4 4-4 4 4",
  external: "M14 4h6v6M20 4l-9 9M9 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-4",
  up: "M12 20V4M5 11l7-7 7 7",
  settings:
    "M4 7h6m4 0h6M4 17h11m4 0h1M14 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM19 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
  folder:
    "M3 18V6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18",
  restore: "M3 5v5h5M3.4 10A9 9 0 1 1 5 18M12 7v5l3 2",
  trash: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
  chip: "M6 5h12a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM9 9h6v6H9ZM9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3",
  check: "m5 12 4 4 10-10",
  world: "M2 19 10 5l8 14ZM13 10l3-4 6 13h-4M7 11l3 2 2-3",
  verify: "M12 22c6-3 8-6 8-12V5l-8-3-8 3v5c0 6 2 9 8 12Zm-4-10 3 3 5-6",
  down: "m6 9 6 6 6-6",
  upload: "M12 15V3m-5 5 5-5 5 5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4",
};
</script>
<template>
  <svg
    class="nav-icon"
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path :d="paths[name]" />
  </svg>
</template>
