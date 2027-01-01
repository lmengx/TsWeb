<script setup>
import { ref, watch, nextTick, onMounted, onBeforeUnmount } from "vue";
import Icon from "./ManageIcon.vue";

const props = defineProps({
  open: Boolean,
  title: String,
  closeOnBackdrop: Boolean,
});
const emit = defineEmits(["close"]);
const dialog = ref(null);
let previous,
  backdropPressed = false;
watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    if (!dialog.value?.contains(document.activeElement))
      previous = document.activeElement;
    await nextTick();
    if (props.open) dialog.value?.focus();
  },
);
function restoreFocus() {
  if (!props.open && previous?.isConnected) previous.focus();
}
function key(event) {
  if (!props.open || event.defaultPrevented) return;
  if ([...document.querySelectorAll('[role="dialog"]')].at(-1) !== dialog.value)
    return;
  if (event.key === "Escape") {
    event.preventDefault();
    emit("close");
  }
  if (event.key !== "Tab") return;
  const nodes = [
    ...dialog.value.querySelectorAll(
      'button,input,select,textarea,a[href],[tabindex="0"]',
    ),
  ].filter((n) => !n.matches(":disabled") && n.getClientRects().length);
  const first = nodes[0],
    last = nodes.at(-1);
  if (!first) {
    event.preventDefault();
    dialog.value.focus();
    return;
  }
  if (
    event.shiftKey &&
    (document.activeElement === first ||
      document.activeElement === dialog.value)
  ) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}
onMounted(() => document.addEventListener("keydown", key));
onBeforeUnmount(() => {
  document.removeEventListener("keydown", key);
  if (previous?.isConnected && dialog.value?.contains(document.activeElement))
    previous.focus();
});
</script>

<template>
  <Teleport to="#tsweb-overlays">
    <Transition name="vote-drawer" @after-leave="restoreFocus">
      <div
        v-if="open"
        class="ui-backdrop vote-create-backdrop"
        @pointerdown="
          backdropPressed =
            $event.target === $event.currentTarget && $event.button === 0
        "
        @pointercancel="backdropPressed = false"
        @click.self="
          closeOnBackdrop && backdropPressed && emit('close');
          backdropPressed = false;
        "
      >
        <section
          ref="dialog"
          class="ui-modal vote-create-modal"
          role="dialog"
          aria-modal="true"
          :aria-label="title"
          tabindex="-1"
          :inert="!open"
        >
          <header>
            <h2>{{ title }}</h2>
            <button
              class="icon-button"
              aria-label="关闭"
              title="关闭"
              @click="emit('close')"
            >
              <Icon name="close" :size="21" />
            </button>
          </header>
          <slot />
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.vote-create-backdrop {
  position: fixed;
  inset: 0;
  z-index: 10001;
}
.vote-create-modal {
  box-sizing: border-box;
  min-width: 0;
  outline: none;
  box-shadow: -20px 0 80px #17172b14;
}
.vote-create-modal > header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 20px;
  border-bottom: 1px solid var(--line);
}
.vote-create-modal h2 {
  margin: 0;
}
.vote-drawer-enter-active,
.vote-drawer-leave-active {
  transition: opacity 0.24s ease;
}
.vote-drawer-enter-active > section,
.vote-drawer-leave-active > section {
  transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
}
.vote-drawer-enter-from,
.vote-drawer-leave-to {
  opacity: 0;
}
.vote-drawer-enter-from > section,
.vote-drawer-leave-to > section {
  transform: translateX(100%);
}
@media (prefers-reduced-motion: reduce) {
  .vote-drawer-enter-active,
  .vote-drawer-leave-active,
  .vote-drawer-enter-active > section,
  .vote-drawer-leave-active > section {
    transition: none;
  }
}
</style>
