<script setup>
import { computed, ref } from 'vue'
import { itemIconUrl, parseChatText } from './chat-rich-text.js'
const props = defineProps({ text: { type: String, default: '' } })
const parts = computed(() => parseChatText(props.text))
const missing = ref(new Set())
</script>

<template>
  <span class="terraria-text"
    ><template v-for="(part, index) in parts" :key="index"
      ><span
        v-if="part.type === 'item'"
        class="terraria-item"
        :title="`物品 #${part.itemId}${part.stack > 1 ? ' × ' + part.stack : ''}`"
        ><img
          v-if="!missing.has(part.itemId)"
          :src="itemIconUrl(part.itemId)"
          :alt="`物品 #${part.itemId}`"
          @error="missing.add(part.itemId)"
        /><span v-else class="item-fallback">[物品 #{{ part.itemId }}]</span
        ><small v-if="part.stack > 1">{{ part.stack }}</small></span
      ><span
        v-else
        :class="{ 'terraria-color': part.type === 'color' }"
        :style="part.color ? { color: part.color } : undefined"
        >{{ part.text }}</span
      ></template
    ></span
  >
</template>

<style scoped>
.terraria-text {
  color: #fff;
  font:
    500 13px/1.9 system-ui,
    sans-serif;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  text-shadow:
    1px 1px 0 #111,
    -1px -1px 0 #111,
    1px -1px 0 #111,
    -1px 1px 0 #111;
}
.terraria-item {
  display: inline-block;
  position: relative;
  vertical-align: middle;
  margin: 0 2px;
  line-height: 1;
}
.terraria-item img {
  width: 22px;
  height: 22px;
  object-fit: contain;
  image-rendering: pixelated;
  vertical-align: middle;
}
.terraria-item small {
  position: absolute;
  right: -2px;
  bottom: -3px;
  font-size: 9px;
}
.item-fallback {
  font-size: 11px;
  color: #d5dde9;
}
</style>
