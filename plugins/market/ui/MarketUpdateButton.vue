<script setup>
import { ref, onMounted, onUnmounted } from 'vue';
const props = defineProps({ enabled: Boolean, disabled: Boolean, label: { type: String, default: '更新' }, buttonClass: { type: String, default: 'market-update' } });
const emit = defineEmits(['update', 'schedule']);
const open = ref(false), root = ref(null);
function outside(event) { if (!root.value?.contains(event.target)) open.value = false; }
onMounted(() => document.addEventListener('pointerdown', outside));
onUnmounted(() => document.removeEventListener('pointerdown', outside));
function schedule() { open.value = false; emit('schedule'); }
</script>
<template>
  <span ref="root" class="market-update-group" :class="{ 'has-schedule': enabled }" @keydown.esc="open = false">
    <button :class="buttonClass" :disabled="disabled" @click="emit('update')"><slot/>{{ label }}</button>
    <button v-if="enabled" class="market-update-more" :disabled="disabled" aria-label="展开更新选项" aria-haspopup="menu" :aria-expanded="open" @click="open = !open">▾</button>
    <span v-if="enabled && open" class="market-update-menu" role="menu"><button role="menuitem" @click="schedule">预约更新</button></span>
  </span>
</template>
<style scoped>
.market-update-group { display: inline-flex; position: relative; vertical-align: middle; align-items: stretch; flex: none; }
.market-update-group:focus-within { z-index: 31; }
.market-update-group > button { white-space: nowrap; }
.market-update-group > :is(.market-host-update, .market-update, .inst-update) {
  padding: 5px 14px; min-height: 32px; border: 0; border-radius: 9px;
  color: #fff; background: var(--update-fill,var(--gradient-primary)); font-size: 13px; font-weight: 600;
}
.market-update-group > :is(.market-host-update, .market-update, .inst-update):hover:not(:disabled) {
  background: var(--update-fill,var(--gradient-primary)); filter: brightness(1.1);
}
.market-update-group > .inst-update {
  --update-fill: linear-gradient(120deg,#7161ed,#5944c7);
  display: inline-flex; align-items: center; justify-content: center; gap: 7px;
  min-height: 36px; padding: 7px 15px; border-radius: 10px;
  box-shadow: inset 0 1px 0 #ffffff45,inset 0 0 0 1px #a69aff63,0 3px 9px #5135ba28;
}
.market-update-group.has-schedule > button:first-child { border-top-right-radius: 0; border-bottom-right-radius: 0; }
.market-update-group .market-update-more {
  display: grid; place-items: center; min-width: 29px; padding: 5px 7px; border-radius: 0 9px 9px 0;
  border-left: 1px solid color-mix(in srgb,var(--primary) 45%,var(--border)); color: var(--accent);
  background: var(--surface-raised); font-size: 13px;
}
.market-update-group .inst-update + .market-update-more {
  color: white; background: #5944c7; border: 0; border-left: 1px solid #ffffff40;
  border-radius: 0 10px 10px 0; box-shadow: inset 0 1px 0 #ffffff45;
}
.market-update-group .market-update-more:hover:not(:disabled) { filter: brightness(1.12); }
.market-update-menu {
  position: absolute; z-index: 30; right: 0; top: calc(100% + 7px); min-width: 138px; padding: 5px;
  border: 1px solid var(--border); border-radius: 9px; background: var(--surface-solid); box-shadow: 0 8px 25px #0002;
}
.market-update-group .market-update-menu button {
  width: 100%; text-align: left; background: transparent; border-color: transparent;
  color: var(--text); font-size: 12px; padding: 9px 12px; border-radius: 5px;
}
.market-update-group .market-update-menu button:hover { background: var(--surface-raised); }
</style>
