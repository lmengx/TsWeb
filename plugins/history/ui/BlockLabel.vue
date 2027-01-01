<script setup>
import { ref, watch } from "vue";
const props = defineProps({ block: { type: Object, required: true } });
const failed = ref(false);
watch(
  () => props.block.item,
  () => {
    failed.value = false;
  },
);
</script>
<template>
  <span class="hd-item-label" :title="block.detail || block.name">
    <span class="hd-item-image" aria-hidden="true">
      <img
        v-if="block.item > 0 && !failed"
        :src="`/plugins/data-items/client/img/img/Item_${block.item}.png`"
        alt=""
        @error="failed = true"
      />
      <span v-else class="hd-item-empty" :class="{ missing: !block.empty }">{{
        block.empty ? "" : "?"
      }}</span>
    </span>
    <span>{{ block.name }}</span>
  </span>
</template>
