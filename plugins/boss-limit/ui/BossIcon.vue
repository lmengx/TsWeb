<script setup>
defineProps({ name: String });
const paths = {
  shield: "M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6l-8-3Z M9 12l2 2 4-4",
  sword: "m14 4 6-1-1 6-9 9-5-5 9-9Z M3 21l4-4 M3 12l9 9",
  clock: "M12 8v5l3 2 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0",
  ghost: "M5 21V10a7 7 0 0 1 14 0v11l-3-2-4 2-4-2-3 2Z M9 10v2 M15 10v2",
  check: "m5 12 4 4L19 6",
  search: "M20 20l-5-5 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0",
  refresh:
    "M20 7v5h-5 M4 17v-5h5 M6 6a8 8 0 0 1 13 2l1 4 M4 12l1 4a8 8 0 0 0 13 2",
  info: "M12 11v6 M12 7h.01 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0",
  plus: "M12 5v14 M5 12h14",
  users:
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M22 21v-2a4 4 0 0 0-3-4 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M17 3a4 4 0 0 1 0 8",
  bolt: "m13 2-9 12h7l-1 8 10-12h-7l1-8Z",
};
</script>
<template>
  <svg
    class="boss-icon"
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.65"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path :d="paths[name] || paths.shield" />
  </svg>
</template>
<style scoped>
.boss-icon {
  display: block;
  flex-shrink: 0;
}
</style>
