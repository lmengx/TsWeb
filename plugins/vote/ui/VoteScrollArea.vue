<script setup>
import { ref, computed, useId, watch, onMounted, onUpdated, onBeforeUnmount } from 'vue';
const props = defineProps({ label: { type: String, required: true }, horizontal: Boolean });
const viewport = ref(null), content = ref(null), rail = ref(null), dragging = ref(false);
const id = `vote-scroll-${useId()}`, size = ref({ view: 0, total: 0, offset: 0 });
const maximum = computed(() => Math.max(0, size.value.total - size.value.view));
const track = computed(() => Math.max(0, size.value.view - 8));
const thumb = computed(() => Math.min(track.value, Math.max(28, track.value * size.value.view / (size.value.total || 1))));
const travel = computed(() => Math.max(0, track.value - thumb.value));
const position = computed(() => maximum.value ? travel.value * size.value.offset / maximum.value : 0);
let observer, mutation, drag;
function measure() {
  const el = viewport.value; if (!el) return;
  const view = props.horizontal ? el.clientWidth : el.clientHeight, total = props.horizontal ? el.scrollWidth : el.scrollHeight;
  const next = { view, total, offset: Math.max(0, Math.min(props.horizontal ? el.scrollLeft : el.scrollTop, total - view)) };
  if (Object.keys(next).some(key => next[key] !== size.value[key])) size.value = next;
}
function scrollTo(value) {
  measure(); if (!viewport.value) return;
  viewport.value[props.horizontal ? 'scrollLeft' : 'scrollTop'] = Math.max(0, Math.min(value, maximum.value)); measure();
}
function stop() {
  const previous = drag; drag = null; dragging.value = false;
  window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', stop); window.removeEventListener('blur', stop);
  if (previous?.target.hasPointerCapture?.(previous.id)) previous.target.releasePointerCapture(previous.id);
}
function coordinate(event) { return props.horizontal ? event.clientX : event.clientY; }
function move(event) {
  if (!drag || event.pointerId !== drag.id) return;
  event.preventDefault(); scrollTo(drag.offset + (coordinate(event) - drag.start) * maximum.value / (travel.value || 1));
}
function start(event) {
  if (event.button > 0) return;
  event.preventDefault(); stop(); measure();
  drag = { id: event.pointerId, start: coordinate(event), offset: size.value.offset, target: event.currentTarget }; dragging.value = true;
  event.currentTarget.focus({ preventScroll: true }); event.currentTarget.setPointerCapture?.(event.pointerId);
  window.addEventListener('pointermove', move, { passive: false }); window.addEventListener('pointerup', stop); window.addEventListener('pointercancel', stop); window.addEventListener('blur', stop);
}
function seek(event) {
  if (event.button > 0 || !rail.value) return;
  event.preventDefault(); const bounds = rail.value.getBoundingClientRect();
  scrollTo((coordinate(event) - (props.horizontal ? bounds.left : bounds.top) - thumb.value / 2) * maximum.value / (travel.value || 1));
}
function key(event) {
  const values = { [props.horizontal ? 'ArrowRight' : 'ArrowDown']: size.value.offset + 40, [props.horizontal ? 'ArrowLeft' : 'ArrowUp']: size.value.offset - 40, PageDown: size.value.offset + size.value.view * .9, PageUp: size.value.offset - size.value.view * .9, Home: 0, End: maximum.value };
  if (!Object.prototype.hasOwnProperty.call(values, event.key)) return;
  event.preventDefault(); scrollTo(values[event.key]);
}
watch(() => props.horizontal, () => { stop(); scrollTo(0); }, { flush: 'post' });
onMounted(() => {
  observer = new ResizeObserver(measure); observer.observe(viewport.value); observer.observe(content.value);
  mutation = new window.MutationObserver(measure); mutation.observe(content.value, { childList: true, subtree: true, characterData: true }); measure();
});
onUpdated(measure);
onBeforeUnmount(() => { stop(); observer?.disconnect(); mutation?.disconnect(); });
</script>
<template>
  <div class="vote-scroll-area" :class="{ horizontal, dragging }">
    <div :id="id" ref="viewport" class="vote-scroll-viewport" role="region" :aria-label="label" tabindex="0" @scroll.passive="measure">
      <div ref="content" class="vote-scroll-content"><slot /></div>
    </div>
    <div v-if="maximum > 1 && track > 0" ref="rail" class="vote-scroll-rail" @pointerdown.self="seek">
      <div class="vote-scroll-thumb" role="scrollbar" tabindex="0" :aria-label="label + '滚动条'" :aria-controls="id" :aria-orientation="horizontal ? 'horizontal' : 'vertical'" :aria-valuemin="0" :aria-valuemax="Math.round(maximum)" :aria-valuenow="Math.round(size.offset)" :style="horizontal ? { width: thumb + 'px', transform: `translateX(${position}px)` } : { height: thumb + 'px', transform: `translateY(${position}px)` }" @pointerdown.stop="start" @lostpointercapture="stop" @keydown="key" />
    </div>
  </div>
</template>
<style scoped>
.vote-scroll-area { position: relative; min-height: 0; min-width: 0; overflow: hidden; }
.vote-scroll-viewport { height: 100%; overflow: auto; overscroll-behavior: contain; scrollbar-width: none; }
.vote-scroll-viewport::-webkit-scrollbar { display: none; width: 0; height: 0; }
.vote-scroll-content { display: flow-root; min-width: 0; padding-right: 14px; }
.horizontal .vote-scroll-content { width: max-content; min-width: 100%; padding-right: 0; padding-bottom: 14px; }
.vote-scroll-rail { position: absolute; top: 4px; right: 2px; bottom: 4px; width: 10px; border-radius: 8px; background: color-mix(in srgb, var(--muted) 12%, transparent); touch-action: none; }
.vote-scroll-thumb { position: absolute; top: 0; left: 2px; width: 6px; min-height: 0; border-radius: 8px; background: color-mix(in srgb, var(--accent) 65%, var(--muted)); touch-action: none; user-select: none; cursor: grab; }
.horizontal .vote-scroll-rail { top: auto; right: 4px; bottom: 2px; left: 4px; width: auto; height: 10px; }
.horizontal .vote-scroll-thumb { top: 2px; left: 0; width: auto; height: 6px; }
.vote-scroll-thumb:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.dragging .vote-scroll-thumb { background: var(--accent); cursor: grabbing; }
.dragging { user-select: none; }
</style>
