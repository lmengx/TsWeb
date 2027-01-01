<script setup>
import { computed, ref, watch } from "vue";
import { bytes, number, time } from "./model.js";
const props = defineProps({
  samples: { type: Array, default: () => [] },
  field: { type: Function, required: true },
  title: String,
  unit: String,
  embedded: Boolean,
  hero: Boolean,
  threshold: Number,
  color: { type: String, default: "var(--accent)" },
  events: { type: Array, default: () => [] },
});
const emit = defineEmits(["event"]);
const hover = ref(null);
const axisLabel = (value) =>
  props.unit === "B/s" ? bytes(value) : number(value, value < 10 ? 1 : 0);
// Preserve timestamps even when a metric has no valid value.
const timeline = computed(() =>
  props.samples
    .slice(-600)
    .filter((s) => Number.isFinite(s.time))
    .map((s) => ({
      time: s.time,
      sequence: s.sequence,
      value: props.field(s),
    })),
);
const values = computed(() =>
  timeline.value.filter((s) => Number.isFinite(s.value)),
);
// One-second collector cadence, with tolerance for scheduling jitter.
const segments = computed(() => {
  const result = [];
  let current = null,
    previous = null;
  for (const sample of timeline.value) {
    if (!Number.isFinite(sample.value)) {
      current = null;
      previous = null;
      continue;
    }
    if (
      !current ||
      sample.time - previous.time > 2500 ||
      sample.time <= previous.time ||
      (Number.isFinite(sample.sequence) &&
        Number.isFinite(previous.sequence) &&
        sample.sequence !== previous.sequence + 1)
    ) {
      current = [];
      result.push(current);
    }
    current.push(sample);
    previous = sample;
  }
  return result;
});
const max = computed(
  () =>
    Math.max(1, ...values.value.map((s) => s.value), props.threshold || 0) *
    1.15,
);
const start = computed(() => timeline.value[0]?.time || 0),
  end = computed(() => timeline.value.at(-1)?.time || 0);
const x = (t) =>
  12 + ((t - start.value) / Math.max(1000, end.value - start.value)) * 976;
const y = (v) => 182 - (v / max.value) * 168;
const line = (segment) =>
  segment.map((s) => `${x(s.time)},${y(s.value)}`).join(" ");
const area = (segment) =>
  `${x(segment[0].time)},182 ${line(segment)} ${x(segment.at(-1).time)},182`;
const peak = computed(() =>
  values.value.length ? Math.max(...values.value.map((s) => s.value)) : null,
);
const ticks = computed(() =>
  !start.value
    ? []
    : Array.from(
        { length: 6 },
        (_, i) => start.value + ((end.value - start.value) * i) / 5,
      ),
);
const markers = computed(() =>
  props.events
    .filter((e) => e.startedAt >= start.value && e.startedAt <= end.value)
    .slice(0, 4),
);
const picked = computed(() =>
  hover.value === null
    ? null
    : timeline.value[Math.min(hover.value, timeline.value.length - 1)],
);
watch(
  () => props.samples,
  () => (hover.value = null),
);
function move(e) {
  if (!timeline.value.length) return;
  const rect = e.currentTarget.getBoundingClientRect(),
    target =
      start.value +
      Math.max(
        0,
        Math.min(1, (((e.clientX - rect.left) / rect.width) * 1000 - 12) / 976),
      ) *
        (end.value - start.value);
  const nearest = timeline.value.reduce(
    (best, s, i) =>
      Math.abs(s.time - target) < Math.abs(timeline.value[best].time - target)
        ? i
        : best,
    0,
  );
  hover.value =
    Math.abs(timeline.value[nearest].time - target) <= 1250 ? nearest : null;
}
function keys(e) {
  if (
    !timeline.value.length ||
    !["ArrowLeft", "ArrowRight", "Home", "End", "Escape"].includes(e.key)
  )
    return;
  e.preventDefault();
  if (e.key === "Escape") {
    hover.value = null;
    return;
  }
  hover.value =
    e.key === "Home"
      ? 0
      : e.key === "End"
        ? timeline.value.length - 1
        : Math.max(
            0,
            Math.min(
              timeline.value.length - 1,
              (hover.value ?? 0) + (e.key === "ArrowRight" ? 1 : -1),
            ),
          );
}
</script>
<template>
  <figure
    class="perf-trend"
    :class="{ embedded, hero }"
    :style="{ '--plot-color': color }"
  >
    <figcaption>
      <strong>{{ title }}</strong
      ><span
        ><b>{{ unit === "B/s" ? bytes(peak) : number(peak) }}</b>
        {{ unit === "B/s" ? "/s" : unit }} <small>窗口峰值</small></span
      >
    </figcaption>
    <div v-if="timeline.length" class="perf-plot-row">
      <div
        class="perf-axis-y"
        :class="{ 'byte-axis': unit === 'B/s' }"
        aria-hidden="true"
      >
        <span>{{ axisLabel(max) }}</span
        ><span>{{ axisLabel(max / 2) }}</span
        ><span>0</span>
      </div>
      <div
        class="perf-plot"
        tabindex="0"
        :aria-label="`${title}趋势，左右方向键查看采样值`"
        @pointermove="move"
        @pointerleave="hover = null"
        @keydown="keys"
      >
        <svg
          viewBox="0 0 1000 200"
          preserveAspectRatio="none"
          role="img"
          :aria-label="title + '趋势'"
        >
          <path d="M0 14H1000M0 98H1000M0 182H1000" class="perf-plot-grid" />
          <line
            v-for="e in markers"
            :key="e.id"
            :x1="x(e.startedAt)"
            :x2="x(e.startedAt)"
            y1="8"
            y2="182"
            class="perf-plot-event"
          />
          <polyline
            v-for="(segment, i) in segments.filter((s) => s.length > 1)"
            :key="'area-' + i"
            :points="area(segment)"
            class="perf-plot-area"
          />
          <line
            v-if="threshold"
            x1="0"
            x2="1000"
            :y1="y(threshold)"
            :y2="y(threshold)"
            class="perf-plot-threshold"
          />
          <template v-for="(segment, i) in segments" :key="'line-' + i">
            <polyline
              v-if="segment.length > 1"
              :points="line(segment)"
              class="perf-plot-line"
            />
            <circle
              v-else
              :cx="x(segment[0].time)"
              :cy="y(segment[0].value)"
              r="3"
              class="perf-plot-point perf-plot-single"
            />
          </template>
          <template v-if="picked">
            <line
              :x1="x(picked.time)"
              :x2="x(picked.time)"
              y1="8"
              y2="182"
              class="perf-plot-cursor"
            />
            <circle
              v-if="Number.isFinite(picked.value)"
              :cx="x(picked.time)"
              :cy="y(picked.value)"
              r="3"
              class="perf-plot-point"
            />
          </template>
        </svg>
        <div v-if="!values.length" class="perf-trend-empty perf-empty-overlay">
          暂无可用采样，等待采集或查看覆盖范围。
        </div>
        <div
          v-if="picked"
          class="perf-plot-tooltip"
          role="status"
          :style="{
            left: `${Math.max(0, Math.min(65, ((picked.time - start) / Math.max(1000, end - start)) * 100))}%`,
          }"
        >
          <time>{{ time(picked.time) }}</time
          ><b>{{
            !Number.isFinite(picked.value)
              ? "此采样无有效数值"
              : unit === "B/s"
                ? bytes(picked.value) + " /s"
                : number(picked.value) + " " + unit
          }}</b>
        </div>
        <div class="perf-axis-x">
          <span v-for="(t, i) in ticks" :key="i">{{ time(t) }}</span>
        </div>
      </div>
    </div>
    <div v-else class="perf-trend-empty">
      暂无可用采样，等待采集或查看覆盖范围。
    </div>
    <div v-if="threshold || markers.length" class="perf-plot-legend">
      <span v-if="threshold"><i></i>更新预算 {{ threshold }} {{ unit }}</span
      ><button v-for="e in markers" :key="e.id" @click="emit('event', e.id)">
        {{ time(e.startedAt) }} · {{ e.label }}
      </button>
    </div>
  </figure>
</template>
<style scoped>
.perf-trend {
  margin: 0;
  padding: 20px 22px 16px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface-solid);
  min-width: 0;
  color: var(--text);
}
.perf-trend.embedded {
  border: 0;
  background: transparent;
  border-radius: 0;
  padding: 0 22px 16px;
}
figcaption {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 19px;
}
figcaption strong {
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
}
figcaption > span {
  font-size: 12px;
  color: var(--muted);
}
figcaption b {
  font-size: 19px;
  color: var(--text);
  font-weight: 600;
}
figcaption small {
  font-size: 11px;
  margin-left: 5px;
}
.hero figcaption {
  flex-direction: row-reverse;
}
.hero figcaption b {
  font-size: 27px;
}
.perf-plot-row {
  display: flex;
  gap: 9px;
  min-width: 0;
}
.perf-axis-y {
  width: 33px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 7px 0 30px;
  font-size: 10px;
  color: var(--muted);
}
.perf-axis-y.byte-axis {
  width: 46px;
}
.perf-plot {
  position: relative;
  min-width: 0;
  flex: 1;
}
.perf-plot svg {
  display: block;
  width: 100%;
  height: 140px;
  overflow: visible;
}
.hero .perf-plot svg {
  height: 200px;
}
.perf-plot-grid {
  fill: none;
  stroke: var(--border);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
}
.perf-plot-area {
  fill: var(--plot-color);
  fill-opacity: 0.07;
  stroke: none;
}
.perf-plot-line {
  fill: none;
  stroke: var(--plot-color);
  stroke-width: 1.8;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
}
.perf-plot-event {
  stroke: var(--warn);
  stroke-width: 1;
  stroke-opacity: 0.5;
  stroke-dasharray: 3 5;
  vector-effect: non-scaling-stroke;
}
.perf-plot-threshold {
  stroke: var(--warn);
  stroke-width: 1;
  stroke-dasharray: 4 5;
  vector-effect: non-scaling-stroke;
}
.perf-plot-cursor {
  stroke: var(--muted);
  stroke-width: 1;
  stroke-dasharray: 3 5;
  vector-effect: non-scaling-stroke;
}
.perf-plot-point {
  fill: var(--plot-color);
}
.perf-axis-x {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  color: var(--muted);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.perf-plot-tooltip {
  position: absolute;
  top: 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface-solid);
  box-shadow: var(--shadow-sm);
  font-size: 11px;
  pointer-events: none;
  white-space: nowrap;
  color: var(--text);
}
.perf-plot-tooltip time {
  color: var(--muted);
}
.perf-empty-overlay {
  position: absolute;
  inset: 20px 0 auto;
  padding: 30px 10px;
  pointer-events: none;
}
.perf-plot-legend {
  display: flex;
  gap: 10px 18px;
  align-items: center;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--muted);
  margin: 13px 0 0 42px;
}
.perf-plot-legend > span {
  display: flex;
  align-items: center;
  gap: 5px;
}
.perf-plot-legend i {
  width: 14px;
  border-top: 1px dashed var(--warn);
}
.perf-plot-legend button {
  font: inherit;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--accent);
  cursor: pointer;
  text-align: left;
}
.perf-trend-empty {
  padding: 45px 10px;
  text-align: center;
  font-size: 12px;
  color: var(--muted);
}
.perf-plot:focus-visible,
.perf-plot-legend button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}
@media (max-width: 600px) {
  .perf-trend,
  .perf-trend.embedded {
    padding: 16px 14px;
  }
  .perf-trend.embedded {
    padding-top: 0;
  }
  .hero figcaption {
    flex-wrap: wrap;
    gap: 8px;
  }
  .hero figcaption b {
    font-size: 23px;
  }
  .perf-axis-x > span:nth-child(2),
  .perf-axis-x > span:nth-child(4),
  .perf-axis-x > span:nth-child(5) {
    display: none;
  }
  .perf-plot svg {
    height: 125px;
  }
  .hero .perf-plot svg {
    height: 180px;
  }
  .perf-plot-legend {
    margin-left: 0;
  }
  .perf-axis-y {
    width: 25px;
    font-size: 10px;
  }
}
</style>
