<script setup>
import { ref, shallowRef, watch, nextTick, onUnmounted } from 'vue';
import UiModal from './UiModal.vue';
const props = defineProps({ item: Object, title: String, busy: Boolean });
const emit = defineEmits(['close']);
const shown = shallowRef(null), shownTitle = ref(''), content = ref(null);
let generation = 0;
const animations = new Set();
function cancel() { for (const animation of animations) animation.cancel(); animations.clear(); }
watch(() => props.item, async item => {
  const current = ++generation;
  cancel();
  if (item) { shown.value = item; shownTitle.value = props.title; }
  await nextTick();
  if (current !== generation) return;
  const backdrop = content.value?.closest('.ui-backdrop'), modal = content.value?.closest('.ui-modal');
  if (!backdrop?.animate || !modal?.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    if (!item) shown.value = null;
    return;
  }
  const options = { duration: item ? 200 : 140, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'both' };
  const fade = [{ opacity: 0 }, { opacity: 1 }], move = [{ transform: 'translateY(10px) scale(.98)' }, { transform: 'translateY(0) scale(1)' }];
  for (const [el, frames] of [[backdrop, fade], [modal, move]]) animations.add(el.animate(item ? frames : [...frames].reverse(), options));
  await Promise.all([...animations].map(animation => animation.finished.catch(() => {})));
  if (current !== generation) return;
  if (!item) shown.value = null;
  cancel();
}, { immediate: true });
onUnmounted(() => { generation++; cancel(); });
</script>
<template>
  <UiModal v-if="shown" :title="shownTitle" :close-on-backdrop="!busy" @close="emit('close')">
    <div ref="content" :inert="!item || undefined"><slot :item="shown" /></div>
  </UiModal>
</template>
