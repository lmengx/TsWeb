<script setup>
import {
  ref,
  computed,
  useId,
  onMounted,
  onUpdated,
  onUnmounted,
  nextTick,
} from "vue";

const props = defineProps({ label: { type: String, required: true } });
const viewport = ref(null),
  content = ref(null),
  rail = ref(null);
const viewportId = `scroll-${useId()}`;
const size = ref({ height: 0, total: 0, top: 0 });
const dragging = ref(false);
const maximum = computed(() =>
  Math.max(0, size.value.total - size.value.height),
);
const trackSize = computed(() => Math.max(0, size.value.height - 8));
const thumbSize = computed(() =>
  Math.min(
    trackSize.value,
    Math.max(
      28,
      (trackSize.value * size.value.height) / (size.value.total || 1),
    ),
  ),
);
const travel = computed(() => Math.max(0, trackSize.value - thumbSize.value));
const thumbTop = computed(() =>
  maximum.value ? (travel.value * size.value.top) / maximum.value : 0,
);
let resizeObserver, mutationObserver, drag;

function measure() {
  const element = viewport.value;
  if (!element) return;
  const next = {
    height: element.clientHeight,
    total: element.scrollHeight,
    top: Math.max(
      0,
      Math.min(element.scrollTop, element.scrollHeight - element.clientHeight),
    ),
  };
  if (Object.keys(next).some((key) => next[key] !== size.value[key]))
    size.value = next;
}
function scrollTo(top) {
  measure();
  if (viewport.value)
    viewport.value.scrollTop = Math.max(0, Math.min(top, maximum.value));
  measure();
}
function reveal(element) {
  if (!element || !viewport.value) return;
  measure();
  const current = viewport.value;
  const target = element.getBoundingClientRect(),
    bounds = current.getBoundingClientRect();
  if (target.top < bounds.top + 10)
    scrollTo(current.scrollTop + target.top - bounds.top - 10);
  else if (target.bottom > bounds.bottom - 10)
    scrollTo(current.scrollTop + target.bottom - bounds.bottom + 10);
}
function stopDrag() {
  if (!drag) return;
  const previous = drag;
  drag = null;
  dragging.value = false;
  window.removeEventListener("pointermove", moveDrag);
  window.removeEventListener("pointerup", endDrag);
  window.removeEventListener("pointercancel", endDrag);
  window.removeEventListener("blur", stopDrag);
  if (previous.target.hasPointerCapture?.(previous.pointerId))
    previous.target.releasePointerCapture(previous.pointerId);
}
function moveDrag(event) {
  if (!drag || event.pointerId !== drag.pointerId) return;
  event.preventDefault();
  scrollTo(
    drag.top + ((event.clientY - drag.y) * maximum.value) / (travel.value || 1),
  );
}
function endDrag(event) {
  if (event.pointerId === drag?.pointerId) stopDrag();
}
function startDrag(event) {
  if (event.button > 0) return;
  event.preventDefault();
  measure();
  stopDrag();
  drag = {
    pointerId: event.pointerId,
    y: event.clientY,
    top: size.value.top,
    target: event.currentTarget,
  };
  dragging.value = true;
  event.currentTarget.focus({ preventScroll: true });
  event.currentTarget.setPointerCapture?.(event.pointerId);
  window.addEventListener("pointermove", moveDrag, { passive: false });
  window.addEventListener("pointerup", endDrag);
  window.addEventListener("pointercancel", endDrag);
  window.addEventListener("blur", stopDrag);
}
function seek(event) {
  if (event.button > 0 || !rail.value) return;
  event.preventDefault();
  measure();
  scrollTo(
    ((event.clientY -
      rail.value.getBoundingClientRect().top -
      thumbSize.value / 2) /
      (travel.value || 1)) *
      maximum.value,
  );
}
function keyScroll(event) {
  const destinations = {
    ArrowDown: size.value.top + 40,
    ArrowUp: size.value.top - 40,
    PageDown: size.value.top + size.value.height * 0.9,
    PageUp: size.value.top - size.value.height * 0.9,
    Home: 0,
    End: maximum.value,
  };
  if (!(event.key in destinations)) return;
  event.preventDefault();
  scrollTo(destinations[event.key]);
}
onMounted(() => {
  if (window.ResizeObserver) {
    resizeObserver = new window.ResizeObserver(measure);
    resizeObserver.observe(viewport.value);
    resizeObserver.observe(content.value);
  }
  if (window.MutationObserver) {
    mutationObserver = new window.MutationObserver(measure);
    mutationObserver.observe(content.value, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }
  window.addEventListener("resize", measure);
  measure();
});
onUpdated(measure);
onUnmounted(() => {
  stopDrag();
  resizeObserver?.disconnect();
  mutationObserver?.disconnect();
  window.removeEventListener("resize", measure);
});
defineExpose({
  reveal,
  scrollTo,
  refresh: async () => {
    await nextTick();
    measure();
  },
});
</script>

<template>
  <div class="scroll-area" :class="{ dragging }">
    <div
      :id="viewportId"
      ref="viewport"
      class="scroll-viewport"
      role="region"
      :aria-label="props.label"
      tabindex="0"
      @scroll.passive="measure"
    >
      <div ref="content" class="scroll-content"><slot /></div>
    </div>
    <div
      v-if="maximum > 1 && trackSize > 0"
      ref="rail"
      class="scroll-rail"
      @pointerdown.self="seek"
    >
      <div
        class="scroll-thumb"
        role="scrollbar"
        tabindex="0"
        aria-orientation="vertical"
        :aria-label="`${props.label}滚动条`"
        :aria-controls="viewportId"
        :aria-valuemin="0"
        :aria-valuemax="Math.round(maximum)"
        :aria-valuenow="Math.round(size.top)"
        :style="{
          height: `${thumbSize}px`,
          transform: `translateY(${thumbTop}px)`,
        }"
        @pointerdown.stop="startDrag"
        @lostpointercapture="stopDrag"
        @keydown="keyScroll"
      />
    </div>
  </div>
</template>

<style scoped>
.scroll-area {
  position: relative;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.scroll-viewport {
  height: 100%;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
}
.scroll-viewport::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}
.scroll-content {
  min-width: 0;
  padding-right: 16px;
  display: flow-root;
}
.scroll-rail {
  position: absolute;
  top: 4px;
  right: 0;
  bottom: 4px;
  width: 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--muted) 8%, transparent);
  touch-action: none;
}
.scroll-thumb {
  position: absolute;
  top: 0;
  left: 2px;
  width: 6px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--muted) 40%, transparent);
  cursor: grab;
  touch-action: none;
  user-select: none;
  transition: background 0.15s;
}
.scroll-area:hover .scroll-thumb,
.scroll-thumb:focus-visible {
  background: color-mix(in srgb, var(--accent) 70%, var(--muted));
}
.dragging .scroll-thumb {
  cursor: grabbing;
  background: var(--accent);
}
.dragging {
  user-select: none;
}
@media (pointer: coarse) {
  .scroll-rail {
    width: 16px;
  }
  .scroll-thumb {
    left: 5px;
  }
  .scroll-content {
    padding-right: 21px;
  }
}
</style>
