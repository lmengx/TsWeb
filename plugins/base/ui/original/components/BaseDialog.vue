<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

const props = defineProps({
  show: Boolean,
  title: { type: String, required: true },
  wide: Boolean,
  workspace: Boolean,
  closeDisabled: Boolean,
});
const emit = defineEmits(["close"]);
const dialog = ref(null);
let previousFocus;
let backdropPressed = false;

watch(
  () => props.show,
  async (show) => {
    if (!show) return;
    if (!dialog.value?.contains(document.activeElement))
      previousFocus = document.activeElement;
    await nextTick();
    if (props.show)
      (dialog.value?.querySelector("[data-autofocus]") || dialog.value)?.focus({
        preventScroll: true,
      });
  },
  { immediate: true },
);

function restoreFocus() {
  // A new interaction may already own focus while this dialog fades out.
  if (
    !props.show &&
    previousFocus?.isConnected &&
    (!document.activeElement || document.activeElement === document.body)
  )
    previousFocus.focus({ preventScroll: true });
}

function beforeLeave(element) {
  element.inert = true;
  element.querySelector('[role="dialog"]')?.setAttribute("aria-hidden", "true");
}

function beforeEnter(element) {
  element.inert = false;
  element.querySelector('[role="dialog"]')?.removeAttribute("aria-hidden");
}

function keydown(event) {
  if (!props.show || event.defaultPrevented) return;
  const top = [
    ...document.querySelectorAll('[role="dialog"][aria-modal="true"]'),
  ]
    .filter((node) => node.getAttribute("aria-hidden") !== "true")
    .at(-1);
  if (top !== dialog.value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    if (!props.closeDisabled) emit("close");
  } else if (event.key === "Tab") {
    const nodes = [
      ...dialog.value.querySelectorAll(
        'button, input, select, textarea, [tabindex="0"], a[href]',
      ),
    ].filter((node) => !node.disabled && !node.hidden);
    const first = nodes[0],
      last = nodes.at(-1);
    if (!first) {
      event.preventDefault();
      dialog.value.focus();
    } else if (
      event.shiftKey &&
      (document.activeElement === first ||
        document.activeElement === dialog.value ||
        !dialog.value.contains(document.activeElement))
    ) {
      event.preventDefault();
      last.focus();
    } else if (
      !event.shiftKey &&
      (document.activeElement === last ||
        !dialog.value.contains(document.activeElement))
    ) {
      event.preventDefault();
      first.focus();
    }
  }
}

function backdropClick() {
  if (backdropPressed && !props.closeDisabled) emit("close");
  backdropPressed = false;
}

onMounted(() => document.addEventListener("keydown", keydown));
onBeforeUnmount(() => {
  document.removeEventListener("keydown", keydown);
  if (dialog.value?.contains(document.activeElement))
    previousFocus?.focus({ preventScroll: true });
});
</script>

<template>
  <Teleport to="#tsweb-overlays">
    <Transition
      name="base-dialog"
      appear
      @before-enter="beforeEnter"
      @before-leave="beforeLeave"
      @after-leave="restoreFocus"
    >
      <div
        v-if="show"
        class="base-dialog-overlay"
        :inert="!show ? '' : undefined"
        @pointerdown="
          backdropPressed =
            $event.target === $event.currentTarget && $event.button === 0
        "
        @pointercancel="backdropPressed = false"
        @click.self="backdropClick"
      >
        <section
          ref="dialog"
          class="base-dialog-panel"
          :class="{
            'base-dialog-wide': wide,
            'base-dialog-workspace': workspace,
          }"
          role="dialog"
          aria-modal="true"
          :aria-label="title"
          :aria-hidden="!show ? 'true' : undefined"
          tabindex="-1"
        >
          <header class="base-dialog-header">
            <h3>{{ title }}</h3>
            <button
              type="button"
              class="base-dialog-close"
              :disabled="closeDisabled"
              :aria-label="`关闭${title}`"
              @click="emit('close')"
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                aria-hidden="true"
              >
                <path d="m6 6 12 12M6 18 18 6" />
              </svg>
            </button>
          </header>
          <div class="base-dialog-body"><slot /></div>
          <footer v-if="$slots.footer" class="base-dialog-footer">
            <slot name="footer" />
          </footer>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.base-dialog-overlay {
  position: fixed;
  inset: 0;
  z-index: 10002;
  display: grid;
  place-items: center;
  padding: 20px;
  box-sizing: border-box;
  background: rgba(2, 6, 18, 0.5);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}
.base-dialog-panel {
  position: relative;
  width: min(500px, 100%);
  max-height: min(85dvh, 880px);
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-secondary, var(--surface-solid, var(--bg-card)));
  color: var(--text-primary, var(--text));
  border: 1px solid var(--border-light, var(--border));
  border-radius: 20px;
  overflow: hidden;
  box-shadow: 0 24px 80px rgba(0, 0, 0, 0.28);
  outline: none;
}
.base-dialog-wide {
  width: min(720px, 100%);
  height: min(760px, 85dvh);
}
.base-dialog-workspace {
  width: min(1120px, 100%);
  height: min(820px, 88dvh);
}
.base-dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 20px 24px;
  border-bottom: 1px solid var(--border-light, var(--border));
  flex-shrink: 0;
}
.base-dialog-header h3 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}
.base-dialog-close {
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 10px;
  width: 34px;
  height: 34px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition:
    background-color 140ms,
    color 140ms;
}
.base-dialog-close:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.base-dialog-close:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}
.base-dialog-body {
  display: flex;
  flex-direction: column;
  padding: 24px;
  overflow-y: auto;
  min-height: 0;
  flex: 1;
  overscroll-behavior: contain;
}
.base-dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
  padding: 16px 24px;
  border-top: 1px solid var(--border-light, var(--border));
  flex-shrink: 0;
}
.base-dialog-enter-active {
  transition: opacity 280ms cubic-bezier(0.22, 1, 0.36, 1);
}
.base-dialog-leave-active {
  transition: opacity 180ms ease-in;
  pointer-events: none;
}
.base-dialog-enter-active .base-dialog-panel {
  transition:
    transform 280ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 280ms ease-out;
  will-change: transform, opacity;
}
.base-dialog-leave-active .base-dialog-panel {
  transition:
    transform 180ms ease-in,
    opacity 180ms ease-in;
  will-change: transform, opacity;
}
.base-dialog-enter-from,
.base-dialog-leave-to {
  opacity: 0;
}
.base-dialog-enter-from .base-dialog-panel {
  opacity: 0;
  transform: translateY(16px) scale(0.97);
}
.base-dialog-leave-to .base-dialog-panel {
  opacity: 0;
  transform: translateY(8px) scale(0.985);
}
@media (max-width: 540px) {
  .base-dialog-overlay {
    padding: 12px;
  }
  .base-dialog-panel {
    max-height: 92dvh;
    border-radius: 16px;
  }
  .base-dialog-wide {
    height: 86dvh;
  }
  .base-dialog-header {
    padding: 16px;
  }
  .base-dialog-body {
    padding: 16px;
  }
  .base-dialog-footer {
    padding: 14px 16px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .base-dialog-enter-active,
  .base-dialog-leave-active,
  .base-dialog-enter-active .base-dialog-panel,
  .base-dialog-leave-active .base-dialog-panel {
    transition-duration: 0.01ms;
  }
  .base-dialog-enter-from .base-dialog-panel,
  .base-dialog-leave-to .base-dialog-panel {
    transform: none;
  }
}
</style>
