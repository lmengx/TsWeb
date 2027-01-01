<script setup>
import { ref, onMounted, onUnmounted } from "vue";
const props = defineProps({ title: String, origin: Object, suspended: Boolean });
const emit = defineEmits(["close"]);
const backdrop = ref(null),
  panel = ref(null),
  flight = ref(null),
  sweep = ref(null),
  opening = ref(true),
  closing = ref(false);
let previous,
  previousOverflow,
  sourceVisibility,
  disposed = false,
  generation = 0;
const animations = new Set();
const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
function play(element, frames, options) {
  const animation = element.animate(frames, options);
  animations.add(animation);
  return animation.finished.catch(() => {});
}
function cancelAnimations() {
  for (const animation of animations) animation.cancel();
  animations.clear();
}
function sourcePose() {
  const source = props.origin?.physical;
  if (!source?.isConnected || !source.offsetWidth) return null;
  const rect = source.getBoundingClientRect();
  const style = window.getComputedStyle(source);
  const localTransform =
    style.transform === "none" ? "matrix(1,0,0,1,0,0)" : style.transform;
  const matrix = new DOMMatrix(localTransform);
  const [originX, originY] = style.transformOrigin.split(" ").map(parseFloat);
  // Perspective makes the bounding-box centre differ from the layout centre.
  const corners = [
    [0, 0],
    [source.offsetWidth, 0],
    [0, source.offsetHeight],
    [source.offsetWidth, source.offsetHeight],
  ].map(([x, y]) => {
    const point = matrix.transformPoint(new DOMPoint(x - originX, y - originY));
    return { x: originX + point.x / point.w, y: originY + point.y / point.w };
  });
  const x = rect.left - Math.min(...corners.map((point) => point.x));
  const y = rect.top - Math.min(...corners.map((point) => point.y));
  return {
    width: source.offsetWidth,
    height: source.offsetHeight,
    x,
    y,
    localTransform,
    transform: `translate3d(${x}px,${y}px,0) ${localTransform}`,
  };
}
const pose = (x, y, rotation, scale = 1) =>
  `translate3d(${x}px,${y}px,0) rotate(${rotation}deg) scale(${scale})`;
function prepareFlight(source) {
  if (!flight.value.firstChild) {
    const clone = props.origin.physical.cloneNode(true);
    Object.assign(clone.style, {
      position: "relative",
      left: "0",
      top: "0",
      right: "auto",
      bottom: "auto",
      width: `${source.width}px`,
      height: `${source.height}px`,
      transform: "none",
      transition: "none",
      visibility: "visible",
      margin: "0",
    });
    flight.value.append(clone);
  }
  Object.assign(flight.value.style, {
    display: "block",
    width: `${source.width}px`,
    height: `${source.height}px`,
  });
  if (sourceVisibility === undefined)
    sourceVisibility = props.origin.physical.style.visibility;
  props.origin.physical.style.visibility = "hidden";
}
function restoreSource() {
  if (props.origin?.physical && sourceVisibility !== undefined)
    props.origin.physical.style.visibility = sourceVisibility;
}
async function open() {
  const current = ++generation;
  const source = sourcePose();
  if (!panel.value.animate || reducedMotion() || !source) {
    opening.value = false;
    return;
  }
  panel.value.style.clipPath = "inset(0 100% 0 0)";
  backdrop.value.style.backgroundColor = "#02050d00";
  backdrop.value.style.backdropFilter = "none";
  prepareFlight(source);
  const width = backdrop.value.clientWidth,
    height = backdrop.value.clientHeight;
  const left = -source.width * 1.8;
  const start = pose(left, height * 0.4, -20, 1.4);
  await play(
    flight.value,
    [
      { transform: source.transform, offset: 0 },
      { transform: pose(source.x + 15, source.y - 70, -8, 1.3), offset: 0.48 },
      { transform: start, offset: 1 },
    ],
    { duration: 430, easing: "cubic-bezier(.22,1,.36,1)", fill: "forwards" },
  );
  if (disposed || current !== generation) return;
  sweep.value.style.display = "block";
  const easing = "cubic-bezier(.4,0,.2,1)";
  await Promise.all([
    play(
      flight.value,
      [
        { transform: start },
        {
          transform: pose(width + source.width * 1.6, height * 0.29, -26, 1.4),
        },
      ],
      { duration: 560, easing, fill: "forwards" },
    ),
    play(
      panel.value,
      [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)" }],
      { duration: 560, easing, fill: "forwards" },
    ),
    play(
      sweep.value,
      [
        { transform: "translateX(-8px)", opacity: 0 },
        { transform: `translateX(${width * 0.1}px)`, opacity: 1, offset: 0.1 },
        { transform: `translateX(${width + 8}px)`, opacity: 0 },
      ],
      { duration: 560, easing, fill: "forwards" },
    ),
    play(
      backdrop.value,
      [
        { backgroundColor: "#02050d00", backdropFilter: "blur(0px)" },
        { backgroundColor: "#02050d99", backdropFilter: "blur(6px)" },
      ],
      { duration: 400, fill: "forwards" },
    ),
  ]);
  if (disposed || current !== generation) return;
  panel.value.style.clipPath = "";
  backdrop.value.style.backgroundColor = "";
  backdrop.value.style.backdropFilter = "";
  cancelAnimations();
  flight.value.style.display = "none";
  sweep.value.style.display = "none";
  opening.value = false;
}
async function close() {
  if (props.suspended) return;
  if (closing.value) return;
  closing.value = true;
  opening.value = false;
  ++generation;
  const current = window.getComputedStyle(panel.value);
  const start = {
    opacity: current.opacity,
    clipPath: current.clipPath,
  };
  const shade = window.getComputedStyle(backdrop.value);
  const shadeStart = {
    backgroundColor: shade.backgroundColor,
    backdropFilter: shade.backdropFilter,
  };
  const flying = flight.value.style.display === "block";
  const cardStart = flying
    ? window.getComputedStyle(flight.value).transform
    : null;
  cancelAnimations();
  sweep.value.style.display = "none";
  const source = sourcePose();
  if (panel.value?.animate && !reducedMotion() && source) {
    prepareFlight(source);
    const width = backdrop.value.clientWidth,
      height = backdrop.value.clientHeight,
      returnDuration = 600;
    await Promise.all([
      play(
        flight.value,
        [
          {
            transform: cardStart || pose(width + 140, -90, 38, 1.25),
            opacity: flying ? 1 : 0,
            offset: 0,
          },
          {
            transform: pose(
              width / 2 - source.width / 2,
              Math.min(height * 0.35, source.y - 50),
              -12,
              1.35,
            ),
            opacity: 1,
            offset: 0.35,
          },
          { transform: source.transform, opacity: 1, offset: 1 },
        ],
        {
          duration: returnDuration,
          easing: "cubic-bezier(.22,1,.36,1)",
          fill: "forwards",
        },
      ),
      play(panel.value, [start, { opacity: 0, clipPath: start.clipPath }], {
        duration: 260,
        fill: "forwards",
      }),
      play(
        backdrop.value,
        [
          shadeStart,
          { backgroundColor: "#02050d00", backdropFilter: "blur(0px)" },
        ],
        { duration: 420, fill: "forwards" },
      ),
    ]);
    if (disposed) return;
    await play(
      flight.value,
      [0, 90, 180, 270, 360].map((angle) => ({
        transform: `translate3d(${source.x}px,${source.y}px,0) rotateY(${angle}deg) ${source.localTransform}`,
      })),
      { duration: 580, easing: "cubic-bezier(.22,.61,.36,1)", fill: "forwards" },
    );
  }
  restoreSource();
  if (!disposed) {
    flight.value.style.display = "none";
    emit("close");
  }
}
function key(event) {
  if (props.suspended) return;
  if (event.key === "Escape") {
    event.preventDefault();
    close();
  }
  if (event.key !== "Tab") return;
  if (opening.value || closing.value) {
    event.preventDefault();
    panel.value.focus({ preventScroll: true });
    return;
  }
  const nodes = [
    ...panel.value.querySelectorAll(
      'button,input,select,textarea,a[href],[tabindex="0"]',
    ),
  ].filter((node) => !node.disabled && node.getClientRects().length);
  const first = nodes[0],
    last = nodes.at(-1);
  if (!nodes.length) {
    event.preventDefault();
    panel.value.focus();
  } else if (
    event.shiftKey &&
    (document.activeElement === first || document.activeElement === panel.value)
  ) {
    event.preventDefault();
    last.focus();
  } else if (
    !event.shiftKey &&
    (document.activeElement === last || document.activeElement === panel.value)
  ) {
    event.preventDefault();
    first.focus();
  }
}
onMounted(() => {
  previous = document.activeElement;
  previousOverflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";
  panel.value.focus({ preventScroll: true });
  document.addEventListener("keydown", key);
  open();
});
onUnmounted(() => {
  disposed = true;
  ++generation;
  cancelAnimations();
  document.removeEventListener("keydown", key);
  document.body.style.overflow = previousOverflow;
  restoreSource();
  (props.origin?.element?.isConnected ? props.origin.element : previous)?.focus(
    { preventScroll: true },
  );
});
defineExpose({ close });
</script>
<template>
  <Teleport to="#tsweb-overlays">
    <div
      ref="backdrop"
      class="server-layer-backdrop"
      :style="origin?.colours"
      @click.self="close"
    >
      <section
        ref="panel"
        class="server-layer"
        :style="origin?.colours"
        role="dialog"
        :aria-modal="!suspended"
        :aria-hidden="suspended || undefined"
        :inert="suspended || undefined"
        :aria-label="title"
        tabindex="-1"
        :aria-busy="opening || closing"
      >
        <header class="layer-header">
          <button
            class="layer-back"
            aria-label="返回服务器列表"
            :disabled="closing"
            @click="close"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="m14 6-6 6 6 6" />
            </svg>
          </button>
          <span class="layer-emblem" aria-hidden="true"
            ><svg viewBox="0 0 32 32" fill="none">
              <rect x="8" y="4" width="14" height="20" rx="4" />
              <rect x="13" y="9" width="14" height="20" rx="4" /></svg
          ></span>
          <div class="layer-title">
            <span>服务器管理 / 服务器详情</span>
            <div class="layer-name">
              <h2>{{ title }}</h2>
              <slot name="title-action" />
            </div>
          </div>
          <div class="layer-context">
            <slot name="connection" /><slot name="selection" /><slot
              name="status"
            />
          </div>
        </header>
        <div class="layer-body" :inert="opening || closing"><slot /></div>
      </section>
      <div ref="flight" class="layer-flight" aria-hidden="true" />
      <div ref="sweep" class="layer-sweep" aria-hidden="true" />
    </div>
  </Teleport>
</template>
<style scoped>
.server-layer-backdrop {
  position: fixed;
  inset: 0;
  z-index: 10001;
  padding: 12px;
  background: #02050d99;
  backdrop-filter: blur(6px);
  overflow: hidden;
}
.layer-flight {
  display: none;
  position: absolute;
  left: 0;
  top: 0;
  z-index: 3;
  pointer-events: none;
}
.layer-sweep {
  display: none;
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 4px;
  z-index: 2;
  pointer-events: none;
  background: linear-gradient(
    transparent,
    var(--card-mid) 25%,
    var(--card-end) 75%,
    transparent
  );
  box-shadow:
    0 0 24px var(--card-start),
    0 0 70px var(--card-start);
}
.server-layer {
  --card-start: var(--accent);
  --card-mid: var(--primary);
  --card-end: var(--accent);
  height: 100%;
  width: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transform-origin: top left;
  background: var(--bg);
  color: var(--text);
  border: 1px solid color-mix(in srgb, var(--card-start) 32%, var(--border));
  border-radius: 18px;
  box-shadow: var(--shadow-lg);
  outline: none;
}
.layer-header {
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 82px;
  padding: 14px 24px;
  background: var(--surface-solid);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.server-layer:focus-visible {
  outline: none;
}
.layer-back {
  display: grid;
  place-items: center;
  padding: 7px;
  width: 32px;
  height: 32px;
  background: transparent;
  border-color: var(--border);
}
.layer-back :deep(svg) {
  width: 16px;
  height: 16px;
}
.layer-emblem {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 38px;
  height: 48px;
  border-radius: 8px;
  background: linear-gradient(
    145deg,
    var(--card-start),
    var(--card-mid),
    var(--card-end)
  );
  transform: rotate(-9deg);
  margin-inline: 4px;
}
.layer-emblem svg {
  width: 28px;
  height: 28px;
  stroke: #fff9;
  stroke-width: 2.8;
}
.layer-title {
  flex: 1;
  min-width: 0;
}
.layer-title > span {
  color: var(--subtle);
  font-size: 13px;
}
.layer-title h2 {
  margin: 5px 0 0;
  font-size: 27px;
  font-weight: 650;
  overflow-wrap: anywhere;
}
.layer-name {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 5px;
  min-width: 0;
}
.layer-name h2 {
  margin: 0;
  min-width: 0;
}
.layer-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 22px 24px 18px;
}
.layer-context {
  display: flex;
  align-items: center;
  gap: 12px;
}
@media (max-width: 680px) {
  .server-layer-backdrop {
    padding: 0;
  }
  .server-layer {
    border: 0;
    border-radius: 0;
  }
  .layer-header {
    padding: 12px;
    gap: 9px;
    min-height: 74px;
    display: grid;
    grid-template-columns: 32px 28px minmax(0, 1fr);
  }
  .layer-context {
    grid-column: 1 / -1;
    grid-row: 2;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }
  .layer-title h2 {
    font-size: 21px;
  }
  .layer-emblem {
    width: 28px;
    height: 36px;
  }
  .layer-body {
    padding: 14px 12px;
  }
}
</style>
