<script setup>
import { ref, onMounted, onUnmounted } from "vue";
import MapGallery from "./LayoutGallery.vue";
import ChestGallery from "./ChestGallery.vue";
import ChestReviewDemo from "./ChestReviewDemo.vue";
import WorldEditDemo from "./WorldEditDemo.vue";
const isMap = ref(false);
const isReview = ref(true);
const isTerrain = ref(false);
function sync() {
  const params = new URLSearchParams(location.hash.split("?")[1]);
  isMap.value = params.get("view") === "map";
  isTerrain.value = params.get("view") === "terrain";
  isReview.value = !["b", "c"].includes(params.get("demo"));
}
sync();
function show(view) {
  const [path, search] = location.hash.split("?");
  const params = new URLSearchParams(search);
  params.set("view", view);
  if (view === "chest") params.delete("demo");
  location.hash = `${path}?${params}`;
}
onMounted(() => window.addEventListener("hashchange", sync));
onUnmounted(() => window.removeEventListener("hashchange", sync));
</script>
<template>
  <nav class="history-demo-nav" aria-label="历史演示切换">
    <button :aria-pressed="!isMap && !isTerrain" @click="show('chest')">
      箱子记录
    </button>
    <button :aria-pressed="isTerrain" @click="show('terrain')">世界编辑</button>
    <button :aria-pressed="isMap" @click="show('map')">地图布局</button>
  </nav>
  <WorldEditDemo v-if="isTerrain" />
  <MapGallery v-else-if="isMap" /><ChestReviewDemo
    v-else-if="isReview"
  /><ChestGallery v-else />
</template>
<style scoped>
.history-demo-nav {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
}
.history-demo-nav button[aria-pressed="true"] {
  border-color: var(--accent);
  color: var(--accent);
}
</style>
