<script setup>
import { ref, nextTick, onUnmounted } from "vue";
const props = defineProps({
  open: Boolean,
  title: String,
  origin: Object,
  returnFocus: Object,
});
const emit = defineEmits(["close", "closed"]);
const dialog = ref(null);
let previousFocus,
  previousOverflow,
  previousPadding,
  animation,
  backdropAnimation,
  sourceAnimation,
  animatedSource,
  transitionId = 0,
  disposed = false;
function keydown(event) {
  const dialogs = document.querySelectorAll('[role="dialog"]');
  if (dialogs[dialogs.length - 1] !== dialog.value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    emit("close");
    return;
  }
  if (event.key !== "Tab") return;
  const nodes = [
    ...dialog.value.querySelectorAll(
      'button,input,select,textarea,[tabindex="0"]',
    ),
  ].filter((node) => !node.matches(":disabled"));
  const first = nodes[0],
    last = nodes.at(-1);
  if (
    event.shiftKey &&
    (document.activeElement === first ||
      document.activeElement === dialog.value)
  ) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}
function release() {
  document.removeEventListener("keydown", keydown);
  if (previousOverflow !== undefined) {
    document.body.style.overflow = previousOverflow;
    previousOverflow = undefined;
    document.body.style.paddingRight = previousPadding;
  }
  const target = props.returnFocus || previousFocus;
  if (target?.isConnected) target.focus({ preventScroll: true });
}
function start() {
  previousFocus = document.activeElement;
  previousOverflow = document.body.style.overflow;
  previousPadding = document.body.style.paddingRight;
  const scrollbarWidth =
    window.innerWidth - document.documentElement.clientWidth;
  if (scrollbarWidth > 0 && document.documentElement.clientWidth > 0) {
    document.body.style.paddingRight = `${parseFloat(getComputedStyle(document.body).paddingRight) + scrollbarWidth}px`;
  }
  document.body.style.overflow = "hidden";
  document.addEventListener("keydown", keydown);
}
async function transition(element, done, leaving = false) {
  const current = ++transitionId;
  const panel = dialog.value || element.querySelector(".group-detail-modal"),
    origin = props.origin,
    shade = element.querySelector(".group-detail-shade");
  // Read the current visual state before cancelling an interrupted enter animation.
  const panelStyle = panel && window.getComputedStyle(panel);
  const from =
    leaving && panelStyle
      ? {
          transform:
            panelStyle.transform === "none"
              ? "translate(0, 0) scale(1, 1)"
              : panelStyle.transform,
          opacity: Number(panelStyle.opacity),
          filter:
            panelStyle.filter === "none" ? "blur(0px)" : panelStyle.filter,
        }
      : null;
  const shadeOpacity =
    leaving && shade ? Number(window.getComputedStyle(shade).opacity) : 0;
  animation?.cancel();
  backdropAnimation?.cancel();
  if (
    !panel?.animate ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ||
    !origin?.width
  ) {
    done();
    if (!leaving) await focus();
    return;
  }
  const rect = panel.getBoundingClientRect();
  const collapsed = {
    transform: `translate(${origin.left + origin.width / 2 - rect.left - rect.width / 2}px, ${origin.top + origin.height / 2 - rect.top - rect.height / 2}px) scale(${origin.width / rect.width}, ${origin.height / rect.height})`,
    opacity: 0,
  };
  const expanded = {
    transform: "translate(0, 0) scale(1, 1)",
    opacity: 1,
  };
  const options = {
    duration: leaving ? 280 : 340,
    easing: leaving ? "cubic-bezier(.4,0,.2,1)" : "cubic-bezier(.22,1,.36,1)",
    fill: "both",
  };
  animation = panel.animate(
    leaving
      ? [
          { ...from, offset: 0 },
          { opacity: from.opacity * 0.85, filter: "blur(6px)", offset: 0.45 },
          { ...collapsed, filter: "blur(10px)", offset: 1 },
        ]
      : [collapsed, expanded],
    options,
  );
  backdropAnimation = shade.animate(
    [{ opacity: leaving ? shadeOpacity : 0 }, { opacity: leaving ? 0 : 1 }],
    options,
  );
  if (leaving && props.returnFocus?.isConnected) {
    animatedSource = props.returnFocus;
    sourceAnimation = animatedSource.animate(
      [
        { opacity: 0, filter: "blur(6px)", offset: 0 },
        { opacity: 0, filter: "blur(6px)", offset: 0.3 },
        { opacity: 1, filter: "blur(0px)", offset: 1 },
      ],
      options,
    );
  }
  const panelAnimation = animation,
    shadeAnimation = backdropAnimation;
  try {
    await panelAnimation.finished;
  } catch {
    return;
  }
  if (disposed || current !== transitionId) return;
  // Keep the final frame until Vue removes the overlay and reveals the real card.
  done();
  await nextTick();
  panelAnimation.cancel();
  shadeAnimation.cancel();
  if (leaving) sourceAnimation?.cancel();
  if (!leaving) await focus();
}
async function focus() {
  await nextTick();
  if (!disposed && props.open) dialog.value?.focus({ preventScroll: true });
}
function closed() {
  release();
  emit("closed");
}
onUnmounted(() => {
  disposed = true;
  animation?.cancel();
  backdropAnimation?.cancel();
  sourceAnimation?.cancel();
  release();
});
</script>
<template>
  <Teleport to="#tsweb-overlays">
    <Transition
      appear
      :css="false"
      @before-enter="start"
      @enter="(el, done) => transition(el, done)"
      @leave="(el, done) => transition(el, done, true)"
      @after-leave="closed"
    >
      <div
        v-if="open"
        class="group-detail-backdrop"
        @click.self="emit('close')"
      >
        <div class="group-detail-shade" aria-hidden="true" />
        <section
          ref="dialog"
          class="group-detail-modal"
          role="dialog"
          aria-modal="true"
          :aria-label="title + ' · 组详情'"
          tabindex="-1"
        >
          <header class="group-detail-header">
            <div>
              <span>组详情</span>
              <h2>{{ title }}</h2>
            </div>
            <button
              class="icon-button"
              aria-label="关闭组详情"
              @click="emit('close')"
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
              >
                <path d="m6 6 12 12M6 18 18 6" />
              </svg>
            </button>
          </header>
          <slot />
        </section>
      </div>
    </Transition>
  </Teleport>
</template>
<style scoped>
.group-detail-backdrop {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: grid;
  place-items: center;
  padding: 24px;
}
.group-detail-shade {
  position: absolute;
  inset: 0;
  background: #02050db3;
  pointer-events: none;
  will-change: opacity;
}
.group-detail-modal {
  position: relative;
  will-change: transform, opacity;
  outline: none;
  width: min(940px, 100%);
  max-height: calc(100dvh - 48px);
  overflow: auto;
  background: var(--surface-solid);
  border: 1px solid var(--border);
  border-radius: 16px;
  box-shadow: var(--shadow-lg);
  padding: 24px;
  color: var(--text);
  transform-origin: center;
}
.group-detail-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  border-bottom: 1px solid var(--border);
  padding-bottom: 20px;
  margin-bottom: 24px;
}
.group-detail-header span {
  color: var(--subtle);
  font-size: 12px;
}
.group-detail-header h2 {
  margin: 4px 0 0;
  font-size: 23px;
  overflow-wrap: anywhere;
}
.group-detail-header button {
  flex-shrink: 0;
}
@media (max-width: 600px) {
  .group-detail-backdrop {
    padding: 12px;
  }
  .group-detail-modal {
    padding: 20px;
    max-height: calc(100dvh - 24px);
  }
}
</style>
