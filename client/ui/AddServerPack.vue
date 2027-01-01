<script setup>
import { ref, nextTick, onBeforeUnmount, onMounted } from "vue";
import ServerPackArtwork from "./ServerPackArtwork.vue";
import ServerPackSleeve from "./ServerPackSleeve.vue";
import {
  createStepFeedbackPicker,
  animateStepFeedback,
  sweepServerArrival,
} from "../core/server-card-feedback.js";

const props = defineProps({
  busy: Boolean,
  colours: Object,
  previewColours: Array,
});
const emit = defineEmits(["open", "cancel"]);
const button = ref(null),
  artwork = ref(null),
  flight = ref(null),
  front = ref(null),
  back = ref(null),
  shade = ref(null),
  label = ref(null),
  cancelButton = ref(null);
const motion = ref(""),
  opened = ref(false),
  extracted = ref(false),
  cardName = ref("新的世界"),
  cardAddress = ref("等待连接信息"),
  connected = ref(false),
  palettes = ref([]);
const selected = 2,
  cards = Array.from({ length: 4 }, (_, index) => ({
    index,
    element: null,
    pose: { x: 0, y: 0, s: 1, r: 0 },
    visual: { opacity: 1, cut: 0 },
  }));
const sleeve = { x: 0, y: 0, s: 1, r: 0 },
  reflection = { x: -110 },
  dimmer = { value: 0 },
  textOpacity = { value: 1 };
const lanes = new Map(),
  animations = new Set(),
  feedbackAnimations = new Set();
const chooseFeedback = createStepFeedbackPicker(),
  currentCard = cards[selected];
let revision = 0,
  feedbackRevision = 0,
  textRevision = 0,
  dock = null,
  docking = false,
  lastPhase = "",
  disposed = false;
const reduced = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const smooth = (t) => t * t * (3 - 2 * t),
  ease = (t) => 1 - (1 - t) ** 3;
const pose = (x, y, s = 1, r = 0) =>
  `translate3d(${x}px,${y}px,0) rotate(${r}deg) scale(${s})`;
const transform = (p) => pose(p.x, p.y, p.s, p.r);
const paint = (c) => {
  if (c.element) c.element.style.transform = transform(c.pose);
};
function paintSleeve() {
  for (const element of [front.value, back.value])
    if (element) element.style.transform = transform(sleeve);
}
function paintDimmer() {
  if (shade.value) shade.value.style.opacity = dimmer.value;
  if (label.value) label.value.style.opacity = dimmer.value;
}
function tween(object, to, ms, paint, easing = smooth) {
  const token = Symbol();
  lanes.set(object, token);
  const from = Object.fromEntries(
    Object.keys(to).map((key) => [key, object[key]]),
  );
  if (reduced() || !window.requestAnimationFrame) {
    Object.assign(object, to);
    paint();
    return Promise.resolve(true);
  }
  const start = performance.now();
  return new Promise((resolve) => {
    function frame(now) {
      if (disposed || lanes.get(object) !== token) {
        resolve(false);
        return;
      }
      const t = Math.min(1, (now - start) / ms),
        e = easing(t);
      for (const key of Object.keys(to))
        object[key] = from[key] + (to[key] - from[key]) * e;
      paint();
      if (t < 1) requestAnimationFrame(frame);
      else resolve(true);
    }
    requestAnimationFrame(frame);
  });
}
const move = (c, to, ms, easing) =>
  tween(c.pose, to, ms, () => paint(c), easing);
const fade = (c, to, ms) =>
  tween(c.visual, to, ms, () => {
    if (!c.element) return;
    c.element.style.opacity = c.visual.opacity;
    c.element.style.clipPath = `inset(0 0 0 ${c.visual.cut}% round 10px)`;
  });
function cancelAnimations(set = animations) {
  for (const animation of set) animation.cancel();
  set.clear();
}
async function play(element, frames, duration, set = animations) {
  if (!element?.animate || reduced()) return;
  const animation = element.animate(frames, {
    duration,
    easing: "cubic-bezier(.22,1,.36,1)",
    fill: "both",
  });
  set.add(animation);
  try {
    await animation.finished.catch(() => {});
  } finally {
    set.delete(animation);
    animation.cancel();
  }
}
// Recover the untransformed origin while retaining the target's real perspective.
function destination(
  element,
  sourceWidth = element.offsetWidth,
  sourceHeight = element.offsetHeight,
) {
  const rect = element.getBoundingClientRect(),
    style = getComputedStyle(element);
  const matrix = new DOMMatrix(
    style.transform === "none" ? undefined : style.transform,
  );
  const [ox, oy] = style.transformOrigin.split(" ").map(parseFloat);
  const width = element.offsetWidth,
    height = element.offsetHeight;
  const corners = [
    [0, 0],
    [width, 0],
    [0, height],
    [width, height],
  ].map(([x, y]) => {
    const p = matrix.transformPoint(new DOMPoint(x - ox, y - oy));
    return { x: ox + p.x / p.w, y: oy + p.y / p.w };
  });
  const x = rect.left - Math.min(...corners.map((p) => p.x)),
    y = rect.top - Math.min(...corners.map((p) => p.y));
  return new DOMMatrix()
    .translate(x + ox, y + oy)
    .multiply(matrix)
    .translate(-ox, -oy)
    .scale(width / sourceWidth, height / sourceHeight)
    .toString();
}
function fromMatrix(value) {
  const m = new DOMMatrix(value);
  return {
    x: m.m41,
    y: m.m42,
    s: Math.hypot(m.a, m.b),
    r: (Math.atan2(m.b, m.a) * 180) / Math.PI,
  };
}
function origin() {
  return fromMatrix(destination(artwork.value.$el));
}
function home(index, s = origin()) {
  const x = 17 + (index - 1.5) * 1.4,
    y = 10 + (3 - index) * 1.4,
    a = (s.r * Math.PI) / 180;
  return {
    x: s.x + (x * Math.cos(a) - y * Math.sin(a)) * s.s,
    y: s.y + (x * Math.sin(a) + y * Math.cos(a)) * s.s,
    s: s.s,
    r: s.r,
  };
}
function outside(s = sleeve) {
  return { x: s.x + 161 * s.s, y: s.y + 22 * s.s, s: s.s, r: s.r };
}
function fanPoses() {
  const pivot = { x: sleeve.x + 145 * sleeve.s, y: sleeve.y + 106 * sleeve.s };
  return cards.map((c, i) => {
    const r = -38 + i * 25 + sleeve.r,
      a = (r * Math.PI) / 180;
    return {
      x:
        pivot.x +
        (21 * Math.cos(a) + 85.5 * Math.sin(a)) * sleeve.s +
        10 +
        i * 4,
      y: pivot.y + (21 * Math.sin(a) - 85.5 * Math.cos(a)) * sleeve.s,
      s: sleeve.s,
      r,
    };
  });
}
function centre() {
  const s = window.innerWidth < 500 ? 1.15 : 1.3;
  return {
    x: (window.innerWidth - 111 * s) / 2,
    y: Math.max(30, (window.innerHeight - 171 * s) * 0.4),
    s,
    r: 0,
  };
}
function moveClosedSleeve(to, ms) {
  return tween(sleeve, to, ms, () => {
    paintSleeve();
    for (const c of cards) {
      Object.assign(c.pose, home(c.index, sleeve));
      paint(c);
    }
  });
}
function paintReflection() {
  const element = front.value?.querySelector(".pack-metal-reflection");
  if (!element) return;
  const t = Math.max(0, Math.min(1, (reflection.x + 110) / 220));
  element.style.transform = `translateX(${reflection.x}%)`;
  element.style.opacity = reduced() ? 0 : Math.sin(t * Math.PI) * 0.9;
}
function reflect(reverse = false) {
  if (!reverse && reflection.x >= 109) {
    reflection.x = -110;
    paintReflection();
  }
  return tween(
    reflection,
    { x: reverse ? -110 : 110 },
    reverse ? 340 : 540,
    paintReflection,
    (t) => t,
  );
}
async function moveTo(target, ms = 245, midpoint) {
  if (!flight.value) return;
  const from = getComputedStyle(flight.value).transform;
  flight.value.style.transform = target;
  await play(
    flight.value,
    [
      { transform: from },
      ...(midpoint ? [{ transform: midpoint, offset: 0.45 }] : []),
      { transform: target },
    ],
    ms,
  );
}
function captureMovement() {
  const value = flight.value && getComputedStyle(flight.value).transform;
  lanes.clear();
  cancelAnimations();
  if (value) {
    flight.value.style.transform = value;
    Object.assign(currentCard.pose, fromMatrix(value));
  }
}
function reset() {
  ++revision;
  ++feedbackRevision;
  ++textRevision;
  lanes.clear();
  cancelAnimations();
  cancelAnimations(feedbackAnimations);
  artwork.value?.$el.style.removeProperty("transform");
  artwork.value?.$el.style.removeProperty("transition");
  motion.value = "";
  opened.value = false;
  extracted.value = false;
  cardName.value = "新的世界";
  cardAddress.value = "等待连接信息";
  connected.value = false;
  dock = null;
  docking = false;
  lastPhase = "";
  dimmer.value = 0;
  textOpacity.value = 1;
  reflection.x = -110;
  for (const c of cards) {
    c.element = null;
    Object.assign(c.visual, { opacity: 1, cut: 0 });
  }
}
function cancel() {
  if (["opening", "writing"].includes(motion.value)) emit("cancel");
}
function blockEntranceScroll(event) {
  if (["opening", "writing"].includes(motion.value) && event.cancelable)
    event.preventDefault();
}
function keydown(event) {
  if (!["opening", "writing"].includes(motion.value)) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }
  if (event.key === "Tab") {
    event.preventDefault();
    cancelButton.value?.focus();
  }
}
async function open() {
  reset();
  const run = revision;
  await nextTick();
  if (run !== revision || disposed) return false;
  const source = artwork.value?.$el;
  if (!source?.offsetWidth) return true;
  source.style.transform = getComputedStyle(source).transform;
  source.style.transition = "none";
  const resting = origin(),
    preview = props.previewColours || [];
  palettes.value = [
    preview[1] || props.colours,
    preview[2] || props.colours,
    props.colours,
    preview[3] || props.colours,
  ];
  Object.assign(sleeve, resting);
  opened.value = true;
  motion.value = "opening";
  await nextTick();
  if (run !== revision) return false;
  paintSleeve();
  paintReflection();
  paintDimmer();
  for (const c of cards) {
    Object.assign(c.pose, home(c.index, resting));
    paint(c);
  }
  cancelButton.value?.focus({ preventScroll: true });
  if (reduced() || !flight.value?.animate) {
    extracted.value = true;
    Object.assign(currentCard.pose, centre());
    paint(currentCard);
    motion.value = "wizard";
    return true;
  }
  const stage = {
    ...resting,
    x: Math.max(12, Math.min(resting.x, window.innerWidth - 300)),
    y: Math.max(20, Math.min(resting.y - 9, window.innerHeight - 230)),
    r: -11,
  };
  const glint = reflect();
  await moveClosedSleeve(stage, 125);
  if (run !== revision) return false;
  const clear = outside();
  await Promise.all(
    cards.map((c, i) =>
      move(c, { ...clear, x: clear.x + i * 2 }, 145 + i * 8, ease),
    ),
  );
  if (run !== revision) return false;
  const positions = fanPoses();
  await Promise.all(cards.map((c, i) => move(c, positions[i], 190 + i * 7)));
  if (run !== revision) return false;
  // A short readable fan, without holding up the writing stage.
  await new Promise((resolve) => setTimeout(resolve, 45));
  if (run !== revision) return false;
  extracted.value = true;
  const centrePose = centre();
  label.value.style.top = `${centrePose.y + 171 * centrePose.s + 20}px`;
  const dissolve = Promise.all(
    cards
      .filter((c) => c !== currentCard)
      .map((c) => {
        const p = positions[c.index],
          room = Math.max(12, innerWidth - p.x - 115 * p.s - 12);
        return Promise.all([
          move(
            c,
            {
              ...p,
              x: p.x + Math.min(42 + c.index * 15, room),
              y: p.y + (c.index - 1.5) * 35,
              r: p.r + (c.index - 1.5) * 14,
              s: p.s * 0.97,
            },
            320,
          ),
          fade(c, { opacity: 0, cut: 90 }, 320),
        ]);
      }),
  );
  await Promise.all([
    move(currentCard, centrePose, 235),
    tween(dimmer, { value: 1 }, 210, paintDimmer),
  ]);
  if (run !== revision) return false;
  const settle = tween(sleeve, origin(), 250, paintSleeve);
  motion.value = "writing";
  await animateStepFeedback(
    flight.value.querySelector(".pack-fresh-card"),
    "data-write",
    (element, frames, ms) => play(element, frames, (ms * 420) / 640),
  );
  await Promise.all([dissolve, settle, glint]);
  if (run !== revision) return false;
  motion.value = "wizard";
  // The real wizard opens on the caller's next tick; fade the staging shade with it.
  tween(dimmer, { value: 0 }, 180, paintDimmer);
  return true;
}
async function attach(element) {
  if (
    !element?.isConnected ||
    !element.offsetWidth ||
    !flight.value ||
    motion.value !== "wizard"
  )
    return;
  dock = element;
  docking = true;
  const run = revision;
  await moveTo(destination(element), 245);
  if (run === revision) {
    docking = false;
    syncDock();
  }
}
function syncDock() {
  if (
    motion.value === "wizard" &&
    !docking &&
    dock?.isConnected &&
    dock.offsetWidth &&
    flight.value
  )
    flight.value.style.transform = destination(dock);
}
async function update(progress) {
  if (motion.value !== "wizard") return;
  const textRun = ++textRevision,
    data = {
      name: progress.name || "新的世界",
      address: progress.address || "等待连接信息",
      connected: progress.connected,
    };
  const change =
    data.name !== cardName.value ||
    data.address !== cardAddress.value ||
    data.connected !== connected.value;
  const nodes =
    flight.value?.querySelectorAll(
      ".pack-card-name,.pack-card-address,.pack-card-footer",
    ) || [];
  const paintText = () =>
    nodes.forEach((e) => (e.style.opacity = textOpacity.value));
  if (change) {
    await tween(textOpacity, { value: 0 }, 65, paintText);
    if (textRun !== textRevision) return;
    cardName.value = data.name;
    cardAddress.value = data.address;
    connected.value = data.connected;
    await nextTick();
    if (textRun !== textRevision) return;
  }
  // A repeated progress event can supersede a fade before the data changes.
  // Always finish from the sampled opacity so the text cannot be left hidden.
  await tween(textOpacity, { value: 1 }, 95, paintText);
  if (textRun !== textRevision) return;
  const previous = lastPhase;
  lastPhase = progress.phase;
  if (
    !previous ||
    previous === progress.phase ||
    !dock ||
    motion.value !== "wizard" ||
    reduced()
  )
    return;
  const run = ++feedbackRevision,
    type = chooseFeedback();
  cancelAnimations(feedbackAnimations);
  await nextTick();
  if (run !== feedbackRevision || motion.value !== "wizard" || !flight.value)
    return;
  flight.value.dataset.stepFeedback = type;
  await animateStepFeedback(
    flight.value.querySelector(".pack-fresh-card"),
    type,
    (e, f, ms) => play(e, f, ms, feedbackAnimations),
  );
}
async function settleFeedback() {
  const fresh = flight.value?.querySelector(".pack-fresh-card");
  const transform = fresh && getComputedStyle(fresh).transform;
  cancelAnimations(feedbackAnimations);
  const nodes =
    flight.value?.querySelectorAll(
      ".pack-card-name,.pack-card-address,.pack-card-footer",
    ) || [];
  await Promise.all([
    tween(textOpacity, { value: 1 }, 95, () =>
      nodes.forEach((element) => (element.style.opacity = textOpacity.value)),
    ),
    fresh && transform && transform !== "none"
      ? play(fresh, [{ transform }, { transform: "none" }], 100)
      : Promise.resolve(),
  ]);
}
async function returnToOrigin() {
  if (motion.value === "returning") return;
  const run = ++revision;
  ++feedbackRevision;
  ++textRevision;
  captureMovement();
  const feedback = settleFeedback();
  dock = null;
  docking = false;
  motion.value = "returning";
  if (!flight.value || !artwork.value?.$el || reduced()) return;
  artwork.value.$el.scrollIntoView?.({
    block: "nearest",
    inline: "nearest",
    behavior: "instant",
  });
  const resting = origin(),
    sleeveReturn = tween(sleeve, resting, 210, paintSleeve),
    glint = reflect(true),
    shadeOut = tween(dimmer, { value: 0 }, 150, paintDimmer);
  const extras = Promise.all(
    cards
      .filter((c) => c !== currentCard)
      .map(async (c) => {
        if (c.visual.opacity < 0.98) {
          await fade(c, { opacity: 0, cut: 90 }, 90);
          await move(c, home(c.index, resting), 130);
        } else await move(c, home(c.index, resting), 260);
        if (run === revision) await fade(c, { opacity: 1, cut: 0 }, 80);
      }),
  );
  if (extracted.value) {
    await move(currentCard, outside(resting), 300);
    if (run !== revision) return;
    extracted.value = false;
  }
  await Promise.all([
    move(currentCard, home(selected, resting), 225),
    extras,
    sleeveReturn,
    glint,
    shadeOut,
    feedback,
  ]);
}
async function arrive(element, server) {
  const run = ++revision;
  ++feedbackRevision;
  ++textRevision;
  captureMovement();
  const feedback = settleFeedback();
  dock = null;
  docking = false;
  if (!element?.isConnected || !element.animate || reduced()) return;
  const box = element.closest(".server-card");
  box?.scrollIntoView?.({
    block: "nearest",
    inline: "nearest",
    behavior: "instant",
  });
  cardName.value = server.name || server.host;
  cardAddress.value = `${server.host}:${server.port}`;
  connected.value = true;
  extracted.value = true;
  motion.value = "arriving";
  await nextTick();
  if (run !== revision || !flight.value) return;
  const source = fromMatrix(getComputedStyle(flight.value).transform),
    end = destination(element, 111, 171),
    target = new DOMMatrix(end);
  const jobs = [
    tween(sleeve, origin(), 250, paintSleeve),
    ...cards
      .filter((c) => c !== currentCard)
      .map((c) => move(c, home(c.index), 250)),
    tween(dimmer, { value: 0 }, 120, paintDimmer),
    feedback,
  ];
  await moveTo(
    end,
    490,
    pose(
      (source.x + target.m41) / 2,
      Math.min(source.y, target.m42) - 24,
      0.92,
      -6,
    ),
  );
  if (run !== revision) return;
  element.style.visibility = "visible";
  flight.value.style.visibility = "hidden";
  await Promise.all([sweepServerArrival(box, play), ...jobs]);
}
function focus() {
  button.value?.focus({ preventScroll: true });
}
function cardRef(element, index) {
  cards[index].element = element;
  if (index === selected) flight.value = element;
}
onMounted(() => {
  window.addEventListener("resize", syncDock);
  window.addEventListener("scroll", syncDock, true);
});
onBeforeUnmount(() => {
  disposed = true;
  reset();
  window.removeEventListener("resize", syncDock);
  window.removeEventListener("scroll", syncDock, true);
});
defineExpose({ open, attach, update, arrive, returnToOrigin, reset, focus });
</script>

<template>
  <button
    ref="button"
    class="add-server-pack"
    type="button"
    :disabled="busy"
    aria-label="添加服务器"
    :aria-busy="busy"
    @click="emit('open')"
  >
    <ServerPackSleeve
      ref="artwork"
      class="pack-art"
      :class="{ 'pack-in-flight': opened }"
    />
    <span class="pack-title">添加服务器</span
    ><span class="pack-description">连接新的世界</span>
  </button>
  <Teleport to="#tsweb-overlays">
    <div
      v-if="motion"
      class="server-pack-overlay"
      :class="{
        'is-passive': ['wizard', 'arriving', 'returning'].includes(motion),
      }"
      :data-phase="motion"
      :role="['opening', 'writing'].includes(motion) ? 'dialog' : undefined"
      :aria-modal="['opening', 'writing'].includes(motion) ? true : undefined"
      :aria-label="
        ['opening', 'writing'].includes(motion) ? '正在添加服务器' : undefined
      "
      @keydown="keydown"
      @wheel="blockEntranceScroll"
      @touchmove="blockEntranceScroll"
    >
      <div
        v-if="['opening', 'writing'].includes(motion)"
        class="pack-entrance-blocker"
      />
      <div ref="shade" class="pack-stage-shade" />
      <div ref="back" class="pack-moving-sleeve pack-moving-back">
        <ServerPackSleeve layer="back" />
      </div>
      <div
        v-for="index in 4"
        :key="index"
        :ref="(element) => cardRef(element, index - 1)"
        :class="
          index - 1 === selected
            ? 'server-pack-flight flight-card-only'
            : 'server-pack-extra'
        "
        :style="[
          palettes[index - 1],
          { zIndex: index - 1 === selected && extracted ? 10004 : 192 + index },
        ]"
        aria-hidden="true"
      >
        <ServerPackArtwork
          card-only
          :name="index - 1 === selected ? cardName : '新的世界'"
          :address="index - 1 === selected ? cardAddress : '等待连接信息'"
          :connected="index - 1 === selected && connected"
        />
      </div>
      <div ref="front" class="pack-moving-sleeve pack-moving-front">
        <ServerPackSleeve layer="front" />
      </div>
      <button
        v-if="['opening', 'writing'].includes(motion)"
        ref="cancelButton"
        class="pack-cancel"
        @click="cancel"
      >
        取消
      </button>
      <p ref="label" class="pack-motion-label" role="status" aria-live="polite">
        {{ motion === "writing" ? "正在写入连接信息" : "" }}
      </p>
    </div>
  </Teleport>
</template>

<style scoped>
.add-server-pack {
  position: relative;
  isolation: isolate;
  min-width: 0;
  min-height: 280px;
  width: 100%;
  padding: 24px;
  border: 1px dashed var(--border);
  border-radius: 20px;
  background: var(--surface-solid);
  color: var(--text);
  overflow: hidden;
  transition:
    border-color 0.25s,
    box-shadow 0.25s;
}
.add-server-pack::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  background: radial-gradient(
    ellipse at 50% 75%,
    color-mix(in srgb, var(--accent) 9%, transparent),
    transparent 65%
  );
}
.add-server-pack:hover:not(:disabled),
.add-server-pack:focus-visible {
  background: var(--surface-solid);
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 9%, transparent);
}
.add-server-pack:disabled {
  opacity: 1;
}
.pack-art {
  position: absolute;
  left: calc(50% - 74px);
  top: 0;
  transform: rotate(-4deg) scale(0.72);
  transition: transform 0.3s cubic-bezier(0.22, 1, 0.36, 1);
}
.add-server-pack:hover:not(:disabled) .pack-art,
.add-server-pack:focus-visible .pack-art {
  transform: translateY(-5px) rotate(-7deg) scale(0.75);
}
.add-server-pack:hover:not(:disabled) :deep(.pack-metal-reflection),
.add-server-pack:focus-visible :deep(.pack-metal-reflection) {
  animation: pack-hover-reflection 0.65s ease both;
}
@keyframes pack-hover-reflection {
  0% {
    transform: translateX(-110%);
    opacity: 0;
  }
  45% {
    opacity: 0.7;
  }
  100% {
    transform: translateX(110%);
    opacity: 0;
  }
}
.pack-in-flight {
  visibility: hidden;
}
.pack-title,
.pack-description {
  position: absolute;
  left: 18px;
  right: 18px;
  text-align: center;
}
.pack-title {
  bottom: 40px;
  font-size: 14px;
  font-weight: 600;
}
.pack-description {
  bottom: 20px;
  font-size: 11px;
  color: var(--subtle);
  font-weight: 400;
}
/* No stacking context here: the sleeve sits below the existing wizard, the extracted card above it. */
.server-pack-overlay {
  display: contents;
}
.pack-entrance-blocker,
.pack-stage-shade {
  position: fixed;
  inset: 0;
  z-index: 190;
}
.pack-stage-shade {
  background: color-mix(in srgb, var(--bg) 70%, transparent);
  opacity: 0;
  pointer-events: none;
}
.server-pack-flight,
.server-pack-extra,
.pack-moving-sleeve {
  position: fixed;
  left: 0;
  top: 0;
  transform-origin: 0 0;
  pointer-events: none;
  will-change: transform;
}
.server-pack-flight,
.server-pack-extra {
  width: 111px;
  height: 171px;
}
.server-pack-extra {
  will-change: transform, opacity;
}
.pack-moving-sleeve {
  width: 148px;
  height: 216px;
}
.pack-moving-back {
  z-index: 191;
}
.pack-moving-front {
  z-index: 198;
}
.pack-cancel {
  position: fixed;
  right: 24px;
  top: 24px;
  z-index: 10005;
}
.pack-motion-label {
  position: fixed;
  left: 20px;
  right: 20px;
  z-index: 10004;
  margin: 0;
  text-align: center;
  color: var(--text);
  font-size: 13px;
  opacity: 0;
  pointer-events: none;
}
@media (max-width: 430px) {
  .add-server-pack {
    min-height: 265px;
    padding: 20px;
  }
  .pack-art {
    top: -4px;
  }
  .pack-title {
    bottom: 35px;
  }
  .pack-description {
    bottom: 16px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .add-server-pack,
  .pack-art {
    transition: none;
  }
  .add-server-pack :deep(.pack-metal-reflection) {
    animation: none !important;
  }
}
</style>
