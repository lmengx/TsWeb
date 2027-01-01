<script setup>
import { ref, onMounted, onUnmounted } from "vue";
import TilePreview from "../../world-preview/ui/world/TilePreview.vue";
defineProps({ data: Object, bounds: Object });
const root = ref(null),
  visible = ref(false);
let observer;
onMounted(() => {
  if (typeof IntersectionObserver === "undefined") {
    visible.value = true;
    return;
  }
  observer = new IntersectionObserver(([entry]) => {
    visible.value = entry.isIntersecting;
  });
  observer.observe(root.value);
});
onUnmounted(() => observer?.disconnect());
</script>
<template>
  <span ref="root" class="house-list-thumb"
    ><TilePreview
      v-if="visible && data"
      :data="data"
      :bounds="bounds"
      thumbnail
      label="房屋内容缩略图"
  /></span>
</template>
<style scoped>
.house-list-thumb {
  display: block;
  flex: none;
  width: 64px;
  height: 48px;
  overflow: hidden;
  border-radius: 3px;
  background: var(--input);
}
</style>
