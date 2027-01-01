<script setup>
defineProps({ name: String });
const paths = {
  back: "m14 5-7 7 7 7M7 12h14",
  forward: "m10 5 7 7-7 7M17 12H3",
  up: "m5 11 7-7 7 7M12 4v17",
  refresh: "M20 10a8 8 0 1 0 0 5M20 4v6h-6",
  new: "M12 8v8M8 12h8",
  cut: "m9 8 9 12M9 16 18 4M10 12l-2-3",
  copy: "M9 4h10v14H9zM6 7H4v14h10v-2",
  paste: "M9 5H5v16h14V5h-4M9 3h6v4H9z",
  rename: "M9 5H3v14h6M15 5h6v14h-6M10 3h4M12 3v18M10 21h4M6 15l2-6 2 6M7 13h2",
  share: "M14 4h6v6M20 4l-9 9M10 6H4v14h14v-6",
  delete: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7",
  sort: "M6 3v18m-3-3 3 3 3-3M13 5h8M13 10h6M13 15h4",
  view: "M3 5h18M3 10h18M3 15h18M3 20h18",
  info: "M3 4h18v16H3zM15 4v16M18 8h.01M18 11h.01",
  search: "M16 16l5 5",
  download: "M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4",
  upload: "M12 16V4m-5 5 5-5 5 5M4 17v4h16v-4",
  folder: "M2 7V4h7l2 3h11v14H2Z",
  file: "M5 2h9l5 5v15H5ZM14 2v6h5M8 12h8M8 15h8M8 18h6",
  home: "m3 10 9-8 9 8M5 9v12h5v-7h4v7h5V9",
  config: "M5 2h9l5 5v15H5ZM8 12h8M11 10v4M8 17h8M14 15v4",
  more: "",
  chevron: "m9 5 7 7-7 7",
  down: "m6 9 6 6 6-6",
  edit: "m15 4 5 5M4 20l5-1L21 7l-4-4L5 15Z",
  properties: "M5 2h9l5 5v15H5ZM14 2v6h5M12 11h.01M12 14v5",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  'eye-off': "m3 3 18 18M9 5.5c1-.3 2-.5 3-.5 6 0 10 7 10 7a23 23 0 0 1-4 4M6 6a23 23 0 0 0-4 6s4 7 10 7c2 0 4-.7 5-1.5",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
};
</script>
<template>
  <svg
    class="explorer-icon"
    :class="'icon-' + name"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.35"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <circle v-if="name === 'new'" cx="12" cy="12" r="9" />
    <template v-if="name === 'cut'">
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
    </template>
    <circle v-if="name === 'search'" cx="10" cy="10" r="7" />
    <template v-if="name === 'more'">
      <circle
        v-for="x in [5, 12, 19]"
        :key="x"
        :cx="x"
        cy="12"
        r="1"
        fill="currentColor"
      />
    </template>
    <path :d="paths[name] ?? paths.file" />
  </svg>
</template>
<style scoped>
.explorer-icon {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  vertical-align: middle;
}
.icon-folder {
  fill: #ffd46a;
  stroke: #e7ab24;
}
.icon-config,
.icon-copy,
.icon-rename,
.icon-share,
.icon-new,
.icon-info {
  color: #1683cb;
}
.icon-cut {
  color: #008cb3;
}
.icon-file {
  color: #8896a4;
}
</style>
