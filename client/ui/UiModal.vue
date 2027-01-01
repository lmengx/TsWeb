<script setup>
import { ref, onMounted, onUnmounted } from "vue";
import NavIcon from "./NavIcon.vue";
const props = defineProps({
  title: String,
  contained: Boolean,
  closeOnBackdrop: { type: Boolean, default: true },
});
const emit = defineEmits(["close"]);
const dialog = ref(null);
let previous;
let backdropPressed = false;
function backdropClick() {
  if (props.closeOnBackdrop && backdropPressed) emit("close");
  backdropPressed = false;
}
function key(event) {
  const top = [...document.querySelectorAll('[role="dialog"]')].at(-1);
  if (top !== dialog.value || event.defaultPrevented) return;
  if (event.key === "Escape") emit("close");
  if (event.key === "Tab") {
    const nodes = [
      ...dialog.value.querySelectorAll(
        'button,input,select,textarea,[tabindex="0"]',
      ),
    ].filter((n) => !n.disabled);
    const first = nodes[0],
      last = nodes.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }
}
onMounted(() => {
  previous = document.activeElement;
  dialog.value.focus();
  document.addEventListener("keydown", key);
});
onUnmounted(() => {
  document.removeEventListener("keydown", key);
  previous?.focus();
});
</script>
<template>
  <Teleport to="#tsweb-overlays"
    ><div
      class="ui-backdrop"
      @pointerdown="
        backdropPressed =
          $event.target === $event.currentTarget && $event.button === 0
      "
      @pointercancel="backdropPressed = false"
      @click.self="backdropClick"
    >
      <section
        ref="dialog"
        class="ui-modal"
        :class="{ 'ui-modal-contained': contained }"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
        tabindex="-1"
      >
        <header>
          <slot name="title"><h2>{{ title }}</h2></slot>
          <button
            class="icon-button"
            aria-label="关闭"
            title="关闭"
            @click="emit('close')"
          >
            <NavIcon name="close" />
          </button>
        </header>
        <slot />
      </section></div
  ></Teleport>
</template>
<style scoped>
.ui-backdrop {
  position: fixed;
  inset: 0;
  background: #02050db3;
  backdrop-filter: blur(6px);
  /* Keep nested confirmations above page-level modals such as the overview ban dialog. */
  z-index: 10001;
  display: grid;
  place-items: center;
  padding: 20px;
  animation: modal-mask-in var(--dur-med, 220ms) ease-out both;
}
.ui-modal {
  box-sizing: border-box;
  min-width: 0;
  background: var(--surface-solid);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 24px;
  width: min(840px, 100%);
  max-height: 90dvh;
  overflow: auto;
  box-shadow: var(--shadow-lg);
  animation: modal-surface-in var(--dur-med, 220ms) var(--ease-out, ease-out) both;
}
@keyframes modal-mask-in {
  from { background-color: transparent; backdrop-filter: blur(0); }
}
@keyframes modal-surface-in {
  from { opacity: 0; transform: translateY(6px); }
}
.ui-modal-contained {
  height: min(820px, 90dvh);
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.ui-modal-contained > header {
  flex-shrink: 0;
  margin-bottom: 14px;
}
.ui-modal header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--border);
  gap: 12px;
}
.ui-modal h2 {
  font-size: 18px;
  margin: 0;
}
</style>
