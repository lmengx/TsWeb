<script setup>
import { computed, ref, watch } from "vue";
import { blocks } from "./data.js";
const props = defineProps({
  name: { type: String, default: "空格" },
  item: Number,
});
const failed = ref(false);
const itemId = computed(
  () =>
    props.item ??
    blocks.find((b) => b.name === props.name.replace(/[（(].*$/, ""))?.item,
);
watch(itemId, () => {
  failed.value = false;
});
</script>
<template>
  <span
    class="hd-item-label"
    :title="itemId ? `${name} · 物品 ${itemId}` : name"
  >
    <span class="hd-item-image" aria-hidden="true"
      ><img
        v-if="itemId > 0 && !failed"
        :src="`/plugins/data-items/client/img/img/Item_${itemId}.png`"
        alt=""
        @error="failed = true"
      /><span
        v-else
        class="hd-item-empty"
        :class="{ missing: name !== '空格' }"
        >{{ name === "空格" ? "" : "?" }}</span
      ></span
    >
    <span>{{ name }}</span>
  </span>
</template>
