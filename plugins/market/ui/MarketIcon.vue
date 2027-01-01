<script setup>
import { iconPaths as sharedPaths } from './presentation.js';
const iconPaths = { ...sharedPaths,
  reload: '<path d="M21 10a9 9 0 1 0-2.3 8M21 4v6h-6"/>',
  play: '<circle cx="12" cy="12" r="9"/><path d="m10 8 6 4-6 4z"/>',
  close: '<path d="M6 6l12 12M6 18 18 6"/>',
  installed: '<circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="m7.7 12.2 2.8 2.9 5.9-6.1" stroke="var(--tick)" stroke-width="2.4"/>',
  upgrade: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  branch: '<rect x="8" y="2" width="8" height="6" rx="1.5"/><rect x="2" y="16" width="7" height="6" rx="1.5"/><rect x="15" y="16" width="7" height="6" rx="1.5"/><path d="M12 8v4m-6.5 4v-4h13v4"/>',
  power: '<path d="M12 2v10M6 5.4a9 9 0 1 0 12 0"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.7"/><rect x="14" y="3" width="7" height="7" rx="1.7"/><rect x="3" y="14" width="7" height="7" rx="1.7"/><rect x="14" y="14" width="7" height="7" rx="1.7"/>',
  verified: '<path d="M12 2 4 5v6c0 5 3.2 8.6 8 11 4.8-2.4 8-6 8-11V5z"/><path d="m8.5 11.8 2.4 2.4 4.8-5"/>',
  scan: '<path d="M3 8V5q0-2 2-2h3m8 0h3q2 0 2 2v3m0 8v3q0 2-2 2h-3m-8 0H5q-2 0-2-2v-3M2 12h20"/><circle cx="12" cy="12" r="5"/>',
  backup: '<path d="M7 18H6a4.5 4.5 0 0 1-.4-9A6.6 6.6 0 0 1 18.4 9a4.5 4.5 0 0 1-.4 9h-1M12 21V11m-4 4 4-4 4 4"/>',
  crown: '<path d="m3 6 5 5 4-7 4 7 5-5-2 11H5zM6 21h12"/>',
  swap: '<path d="M3 7h17l-4-4M21 17H4l4 4"/>',
  moon: '<path d="M21 13A9 9 0 0 1 11 3 9 9 0 1 0 21 13Z"/>',
  spark: '<path d="m13 2-9 12h7l-1 8 10-13h-8z"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8 14q4 5 8 0M9 9h.01M15 9h.01"/>',
  history: '<path d="M3 4v6h6M3 10a9 9 0 1 1 1.5 7M12 7v5l4 2"/>',
  home: '<path d="M2 11 12 3l10 8M5 9v12h5v-7h4v7h5V9"/>',
  store: '<path d="M3 10 5 4h14l2 6a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0ZM5 13v7h14v-7M9 10l1-6m5 6-1-6"/>',
  pulse: '<path d="M2 12h5l3-9 4 18 3-9h5"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="1.8"/><path d="m4 19 5-5 2 2 5-5 5 5"/>',
  chat: '<path d="M20 15a4 4 0 0 1-4 3H9l-6 3V8a4 4 0 0 1 4-4h9a4 4 0 0 1 4 4zM8 9h7m-7 4h4"/>',
  checklist: '<path d="m3 6 2 2 4-4M12 6h9M3 16l2 2 4-4m3 2h9"/>',
  map: '<path d="m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16m6-14v16"/>',
  server: '<rect x="4" y="3" width="16" height="7" rx="2"/><rect x="4" y="14" width="16" height="7" rx="2"/><path d="M8 6.5h.01M8 17.5h.01M12 6.5h5M12 17.5h5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="17" r="2"/>',
  sort: '<path d="M3 5h11M3 11h8M3 17h5M18 5v15m-4-4 4 4 4-4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/>',
  grip: '<circle cx="9" cy="5" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="19" r="1"/>',
};
defineProps({ name: { type: String, default: 'box' } });
</script>
<template>
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
    v-html="iconPaths[name] || iconPaths.box" />
</template>
