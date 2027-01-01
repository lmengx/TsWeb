<script setup>
defineProps({name:String})
const shapes={
  crown:'M3 6l5 5 4-8 4 8 5-5-2 11H5zM6 21h12',
  eye:'M2 12Q12-2 22 12 12 26 2 12zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0',
  worm:'M3 5q4-4 8 0l6 7c3 3 6-1 4-4M3 5l-1 5 5 2 3-3 5 6c4 5 7 1 7-2M15 10l-3 2m-3-8L6 8m-2 9 3 3',
  skull:'M8 21v-4a8 8 0 1 1 8 0v4H8m4-3v3M7 11l3 1-2 1zM17 11l-3 1 2 1z',
  twins:'M13 8A5.5 5.5 0 1 1 2 8a5.5 5.5 0 1 1 11 0M22 16a5.5 5.5 0 1 1-11 0 5.5 5.5 0 1 1 11 0M6 8h3m6 8h3',
  mech:'M2 8l5 3 5-8 5 8 5-3-3 11H5zM9 15h6m-3-3v6',
  target:'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0M2 12h5m10 0h5M12 2v5m0 10v5m0-10h.1',
  sword:'M4 3h4l12 12-5 5L3 8V3h1M3 21l5-5M3 13l8 8m5-11 5-5V3h-4l-5 5m1 13 8-8m-5 3 5 5',
  blade:'M4 20l5-5m-4-4 8 8M8 14 18 4l3-1-1 4-10 10',
  shield:'M12 2 3 6v6q1 7 9 10 8-3 9-10V6zM12 6v12',
  gem:'M2 9 7 3h10l5 6-10 12zM2 9h20M8 9l4-6 4 6-4 12z',
  tune:'M3 6h5m4 0h9M3 18h11m4 0h3M3 12h1m4 0h13M8 4v4h4V4zM4 10v4h4v-4zM14 16v4h4v-4z',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0zm-2 5 6 6',
  save:'M4 3h13l4 4v14H3V3h1m3 0v6h9V3m-9 18v-8h10v8',
  undo:'M4 5v6h6M4 11a8 8 0 1 1 2 7',
  check:'m4 12 5 5L20 6',close:'m6 6 12 12M6 18 18 6',next:'m9 6 6 6-6 6',
  blood:'M12 2C10 6 4.5 11 4.5 15a7.5 7.5 0 1 0 15 0C19.5 11 14 6 12 2zM8 14q0 3 3 4',
  message:'M5 18H3V4h18v14H10l-5 4v-4zm3-9h8m-8 4h5',
  heal:'M12 21 3 12C-2 4 7 0 12 7c5-7 14-3 9 5zM8.5 12h7M12 8.5v7',
  plus:'M5 12h14m-7-7v14',refresh:'M20 9a8.5 8.5 0 1 0 0 6m0-11v5h-5',
  sun:'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1'
}
</script>
<template><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="shapes[name]"/></svg></template>
