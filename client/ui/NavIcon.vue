<script setup>
import { ref, watch, onUnmounted, inject } from "vue";
import { icons } from "../core/nav-icons.js";
const props = defineProps({ name: { type: String, default: "grid" } });
const host = inject(Symbol.for("tsweb.vue.host"), { state: {} });
const source = ref("");
let generation = 0;
watch(
  () => [props.name, host.state.token],
  async () => {
    const current = ++generation;
    if (source.value) URL.revokeObjectURL(source.value);
    source.value = "";
    if (!/^asset:[a-f0-9]{64}$/.test(props.name) || !host.state.token) return;
    try {
      const response = await fetch(
        "/api/web/sidebar/icons/" + props.name.slice(6),
        { headers: { Authorization: "Bearer " + host.state.token } },
      );
      if (!response.ok) return;
      const blob = await response.blob();
      if (current === generation) source.value = URL.createObjectURL(blob);
    } catch {}
  },
  { immediate: true },
);
onUnmounted(() => {
  generation++;
  if (source.value) URL.revokeObjectURL(source.value);
});
// Reuse the original panel's line icon vocabulary.
</script>
<template>
  <img
    v-if="source"
    :src="source"
    class="nav-icon nav-asset"
    width="18"
    height="18"
    alt=""
  />
  <svg
    v-else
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
    v-html="icons[name.replace(/^builtin:/, '')] || icons.grid"
  />
</template>
<style scoped>
.nav-asset { object-fit: contain; }
</style>
