<script setup>
import { ref, watch } from "vue";
const props = defineProps({ item: Object, muted: Boolean, iconOnly: Boolean });
const failed = ref(false);
watch(
  () => props.item?.id,
  () => {
    failed.value = false;
  },
);
</script>
<template>
  <span
    class="cd-item"
    :class="{ 'cd-item-muted': muted, 'cd-item-empty': !item?.id, 'cd-item-only-icon': iconOnly }"
    :title="item?.id ? `${item.name} × ${item.count}` : '空槽'"
  >
    <span class="cd-item-icon"
      ><img
        v-if="item?.id && !failed"
        :src="`/plugins/data-items/client/img/img/Item_${item.id}.png`"
        alt=""
        @error="failed = true"
      /><span v-else-if="item?.id || !iconOnly">{{ item?.id ? "?" : "—" }}</span></span
    >
    <b v-if="iconOnly && item?.id" class="cd-item-count">{{ item.count.toLocaleString() }}</b>
    <span v-if="!iconOnly" class="cd-item-text"
      ><span>{{ item?.name || "空槽" }}</span
      ><b v-if="item?.id">{{ item.count.toLocaleString() }}</b></span
    >
  </span>
</template>
