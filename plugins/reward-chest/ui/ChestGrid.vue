<script setup>
import { computed } from "vue";
import { icon, prefix } from "./items.js";
const props = defineProps({
  items: Array,
  capacity: Number,
  selected: Number,
  dictionary: Object,
  moving: Boolean,
});
const emit = defineEmits(["select"]);
const cells = computed(() => {
  const slots = Array(props.capacity).fill(null);
  for (const item of props.items) slots[item.slot] = item;
  return slots;
});
function label(item, slot) {
  let name = "空格";
  if (item) {
    name = props.dictionary.dict?.[item.id]?.chinese || "#" + item.id;
    if (item.prefix) name = prefix(item.prefix) + " " + name;
    name += " × " + item.stack;
  }
  return "第 " + (slot + 1) + " 格 · " + name;
}
function navigate(event, slot) {
  const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -10, ArrowDown: 10 }[
    event.key
  ];
  if (!delta) return;
  event.preventDefault();
  const target = event.currentTarget.parentElement.children[slot + delta];
  if (!target) return;
  target.focus();
  if (!props.moving) emit("select", slot + delta);
}
</script>

<template>
  <div class="slots" role="group" aria-label="箱内格位" :class="{ moving }">
    <button
      type="button"
      v-for="(item, slot) in cells"
      :key="slot"
      :class="{ filled: item }"
      :aria-pressed="slot === selected"
      :tabindex="slot === selected ? 0 : -1"
      :title="label(item, slot)"
      :aria-label="label(item, slot)"
      @click="emit('select', slot, true)"
      @keydown="navigate($event, slot)"
    >
      <template v-if="item">
        <img :src="icon(item.id)" alt="" draggable="false" />
        <span v-if="item.stack > 1">{{ item.stack }}</span>
      </template>
      <span v-else-if="moving" class="plus">+</span>
    </button>
  </div>
</template>

<style scoped>
.slots {
  container-type: inline-size;
  display: grid;
  grid-template-columns: repeat(10, minmax(0, 1fr));
  gap: clamp(2px, 0.45vw, 7px);
  font-variant-numeric: tabular-nums;
}
.slots button {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  min-width: 0;
  min-height: 0;
  padding: 0;
  border-radius: clamp(4px, 1.35cqw, 10px);
  aspect-ratio: 1;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--text) 4%, var(--input));
  box-shadow: inset 0 2px 3px #00000009;
  transition:
    background 0.15s,
    border-color 0.15s;
}
.slots button.filled {
  background: linear-gradient(
    145deg,
    color-mix(in srgb, var(--primary) 15%, var(--surface-raised)),
    var(--surface-raised)
  );
  border-color: color-mix(in srgb, var(--primary) 22%, var(--border));
}
.slots button:hover,
.slots button:focus-visible {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--primary) 20%, var(--surface-raised));
  transform: none;
}
.slots button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--primary) 26%, var(--surface-raised));
  border-color: var(--accent);
  box-shadow:
    inset 0 0 0 1px var(--accent),
    0 0 0 2px color-mix(in srgb, var(--accent) 14%, transparent);
}
img {
  position: absolute;
  width: 66%;
  height: 66%;
  object-fit: contain;
  image-rendering: pixelated;
  filter: drop-shadow(0 2px 1px #13132a4f);
}
img + span {
  position: absolute;
  bottom: 4%;
  right: 6%;
  font-size: clamp(9px, 2.25cqw, 15px);
  font-weight: 700;
  color: #fff;
  line-height: 1.15;
  text-shadow:
    0 1px 2px #101125,
    0 -1px 2px #101125,
    1px 0 2px #101125,
    -1px 0 2px #101125;
}
.plus {
  color: var(--accent);
  font-size: clamp(12px, 4cqw, 22px);
}
.moving button {
  cursor: crosshair;
}
@container (max-width:395px) {
  img + span {
    letter-spacing: -0.6px;
    right: 3%;
    bottom: 0;
  }
  img {
    width: 74%;
    height: 74%;
  }
}
</style>
