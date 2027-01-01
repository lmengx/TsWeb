<script setup>
import { computed, ref, watch, onUnmounted } from "vue";
import ChestDemoItem from "./ChestDemoItem.vue";
const props = defineProps({
  group: Object,
  selected: Number,
  page: Number,
  side: String,
  selectable: Boolean,
  disabled: Boolean,
  picked: { type: Array, default: () => [] },
  partial: { type: Array, default: () => [] },
  highlighted: Number,
  matches: Array,
  limited: Boolean,
});
const emit = defineEmits([
  "inspect",
  "select",
  "paint-start",
  "paint-slots",
  "paint-end",
  "paint-cancel",
]);
const grid = ref(null);
let painting = null;
function down(event, cell) {
  if (
    !props.selectable ||
    props.disabled ||
    !cell.change ||
    event.button !== 0 ||
    event.pointerType === "touch"
  )
    return;
  event.preventDefault();
  painting = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  grid.value.setPointerCapture(event.pointerId);
  emit("paint-start", {
    slot: cell.slot,
    remove: props.picked.includes(cell.slot),
  });
}
function move(event) {
  if (!painting || props.disabled) return;
  const slots = new Set();
  const distance = Math.hypot(
    event.clientX - painting.x,
    event.clientY - painting.y,
  );
  const steps = Math.max(1, Math.ceil(distance / 6));
  for (let i = 1; i <= steps; i++) {
    const element = document
      .elementFromPoint(
        painting.x + ((event.clientX - painting.x) * i) / steps,
        painting.y + ((event.clientY - painting.y) * i) / steps,
      )
      ?.closest("[data-slot]");
    if (element && grid.value.contains(element) && !element.disabled)
      slots.add(Number(element.dataset.slot));
  }
  painting.x = event.clientX;
  painting.y = event.clientY;
  if (slots.size) emit("paint-slots", [...slots]);
}
function finish(cancel = false) {
  if (!painting) return;
  const pointerId = painting.pointerId;
  painting = null;
  emit(cancel ? "paint-cancel" : "paint-end");
  if (grid.value?.hasPointerCapture(pointerId))
    grid.value.releasePointerCapture(pointerId);
}
function click(event, slot) {
  // Pointer painting already toggles the starting cell; keyboard/touch clicks still toggle once.
  if (props.selectable && event.detail > 0 && event.pointerType !== "touch")
    return;
  emit("select", slot);
}
watch([() => props.group.id, () => props.page], () => finish(true));
onUnmounted(() => finish(true));
const cells = computed(() =>
  Array.from(
    { length: Math.min(40, props.group.capacity - props.page * 40) },
    (_, i) => {
      const slot = props.page * 40 + i;
      return { slot, change: props.group.slots.find((s) => s.slot === slot) };
    },
  ),
);
</script>
<template>
  <section
    class="cd-board cd-board-paired cd-simple-board"
    :aria-label="side === 'before' ? '首次修改前的箱子' : '最后修改后的箱子'"
  >
    <header class="cd-board-heading">
      <strong>{{ side === "before" ? "修改前" : "修改后" }}</strong>
      <span class="cd-capacity">10 × 4</span>
    </header>
    <div
      ref="grid"
      class="cd-grid"
      :class="{ 'cd-paint-grid': selectable }"
      role="group"
      aria-label="每行十格的箱子"
      @pointermove="move"
      @pointerup="finish()"
      @pointercancel="finish(true)"
      @lostpointercapture="finish(true)"
    >
      <button
        v-for="c in cells"
        :key="c.slot"
        type="button"
        class="cd-slot"
        :data-slot="c.slot"
        :class="{
          changed: c.change,
          inspecting: c.change && highlighted === c.slot,
          match: matches?.includes(c.slot),
          conflict: c.change?.conflict,
          chosen: !selectable && selected === c.slot,
          'rollback-picked': selectable && picked.includes(c.slot),
          'rollback-partial': selectable && partial.includes(c.slot),
        }"
        :disabled="!c.change || disabled || (limited && !matches?.includes(c.slot))"
        :aria-label="`查看槽 ${c.slot + 1}${c.change?.conflict ? '，有后续冲突' : ''}`"
        :aria-pressed="
          selectable
            ? partial.includes(c.slot)
              ? 'mixed'
              : picked.includes(c.slot)
            : selected === c.slot
        "
        :title="
          c.change
            ? `第 ${c.slot + 1} 格${c.change.conflict ? ' · 后续冲突' : ''}`
            : '无修改记录，内容未知'
        "
        @pointerdown="down($event, c)"
        @pointerenter="c.change && emit('inspect', c.slot)"
        @pointerleave="emit('inspect', null)"
        @focus="emit('inspect', c.slot)"
        @blur="emit('inspect', null)"
        @click="click($event, c.slot)"
      >
        <ChestDemoItem v-if="c.change" :item="c.change[side]" icon-only />
      </button>
    </div>
  </section>
</template>
