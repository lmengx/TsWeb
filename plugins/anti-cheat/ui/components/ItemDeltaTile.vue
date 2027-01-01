<script setup>
import { computed, ref, watch } from "vue";
import { coinDisplay } from "../utils/itemBalance.js";
const props = defineProps({
  itemId: Number,
  itemName: String,
  quantity: Number,
  label: String,
});
const failed = ref(false);
const money = computed(() => coinDisplay(props.itemId, props.quantity));
const icon = computed(() => money.value?.icon ?? props.itemId);
const moneyLabel = computed(() => money.value && (props.label || "钱币") + " " + money.value.text);
watch(icon, () => { failed.value = false; });
</script>

<template>
  <div class="delta-tile" :class="quantity < 0 ? 'negative' : 'positive'"
    :aria-label="moneyLabel || `${label || itemName}：${quantity < 0 ? '减少' : '增加'} ${Math.abs(quantity)} ${itemName}`"
    :title="moneyLabel || `${label || itemName} · ${itemName} · ${quantity > 0 ? '+' : ''}${quantity} · ID ${itemId}`">
    <img v-if="icon > 0 && !failed" :src="`/plugins/data-items/client/img/img/Item_${icon}.png`"
      :alt="money?.name || itemName" loading="lazy" @error="failed = true" />
    <span v-else class="icon-fallback">#{{ icon }}</span>
    <span class="delta-badge" aria-hidden="true">{{ quantity < 0 ? '−' : '+' }}</span>
    <span class="delta-stack">{{ money?.badge ?? Math.abs(quantity) }}</span>
  </div>
</template>

<style scoped>
.delta-tile { position: relative; width: 48px; height: 48px; box-sizing: border-box; border: 1px solid; border-radius: 9px; display: grid; place-items: center; flex: 0 0 auto; }
.positive { background: rgba(34, 197, 94, .14); border-color: rgba(34, 197, 94, .48); color: #15803d; }
.negative { background: rgba(239, 68, 68, .14); border-color: rgba(239, 68, 68, .48); color: #dc2626; }
.delta-tile img { max-width: 30px; max-height: 30px; object-fit: contain; image-rendering: pixelated; margin-top: -5px; }
.delta-badge { position: absolute; top: -5px; right: -4px; width: 17px; height: 17px; display: grid; place-items: center; border-radius: 50%; font-size: 15px; font-weight: 800; line-height: 1; color: white; }
.positive .delta-badge { background: #16a34a; }
.negative .delta-badge { background: #dc2626; }
.delta-stack { position: absolute; bottom: 2px; right: 3px; font-size: 11px; font-weight: 800; line-height: 1; color: var(--text-primary, #1e293b); background: var(--bg-card, white); border-radius: 3px; padding: 1px 2px; font-variant-numeric: tabular-nums; }
.icon-fallback { font-size: 10px; font-weight: 700; }
</style>
