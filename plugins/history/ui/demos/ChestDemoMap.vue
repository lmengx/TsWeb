<script setup>
import { ref } from "vue";
import ChestMap from "../ChestMap.vue";
// A local developer may opt into a private demo map. No captured worlds ship here.
const maps = import.meta.glob("./assets/test-world*.png", { eager: true, import: "default", query: "?inline" });
const data = import.meta.glob("./assets/test-world.json", { eager: true, import: "default" });
const metadata = data["./assets/test-world.json"];
const mapImage = maps['./assets/' + metadata?.image];
defineProps({ rows: Array, current: Object, selected: Array });
defineEmits(["focus"]);
const map = ref(null);
defineExpose({ focus: (group) => map.value?.focus(group) });
const mapData = metadata && mapImage && {
  width: metadata.worldWidth,
  height: metadata.worldHeight,
  map: { base64: mapImage.split(",")[1], started: metadata.capturedAt },
};
</script>
<template>
  <ChestMap v-if="mapData"
    ref="map"
    :rows="rows"
    :current="current"
    :selected="selected"
    :map-data="mapData"
    demo
    @focus="$emit('focus', $event)"
  />
  <p v-else role="status">未提供本地演示地图。仍可查看示例箱子记录。</p>
</template>
