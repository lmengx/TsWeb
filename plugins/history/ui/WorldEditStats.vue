<script setup>
import { computed } from "vue";
import { editStatistics } from "./edit-statistics.js";
const props = defineProps({
  rows: Array,
  player: String,
  range: Array,
  partial: Boolean,
});
const emit = defineEmits(["player", "range"]);
const stats = computed(() => editStatistics(props.rows || []));
const peak = computed(() =>
  Math.max(1, ...stats.value.buckets.map((b) => b.total)),
);
const label = (time) =>
  new Date(time).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
const count = (n) => n.toLocaleString("zh-CN");
</script>
<template>
  <section class="we-analytics" aria-label="物块编辑统计">
    <div class="we-metrics">
      <div>
        <span>物块编辑量</span
        ><strong>{{ count(stats.total) }}<small>格次</small></strong>
      </div>
      <div>
        <span>参与玩家</span
        ><strong>{{ stats.players.length }}<small>人</small></strong>
      </div>
      <div>
        <span>放置 / 破坏</span
        ><strong class="we-action-counts"
          ><b>{{ count(stats.counts.placed) }}</b
          ><em>/</em><b>{{ count(stats.counts.removed) }}</b></strong
        >
      </div>
      <span class="we-stats-scope"
        >{{ partial ? "已加载概览" : "查询概览" }} ·
        {{ stats.records }} 条有效编辑</span
      >
    </div>
    <div class="we-chart we-player-chart">
      <header>
        <strong>玩家编辑量</strong
        ><button v-if="player" @click="emit('player', '')">全部玩家</button
        ><span v-else>格次</span>
      </header>
      <div class="we-player-bars">
        <button
          v-for="p in stats.players"
          :key="p.key"
          :aria-pressed="player === p.key"
          :title="`${p.name} · ${p.total} 格次 · ${p.records} 条记录`"
          @click="emit('player', player === p.key ? '' : p.key)"
        >
          <span class="we-player-name"
            ><i :style="{ background: p.color }" />{{ p.name }}</span
          >
          <span class="we-player-track"
            ><i
              :style="{
                width: `${(p.total / Math.max(1, stats.players[0].total)) * 100}%`,
                background: p.color,
              }" /></span
          ><b>{{ count(p.total) }}</b>
        </button>
        <p v-if="!stats.players.length" class="we-chart-empty">
          当前筛选下没有玩家编辑
        </p>
      </div>
    </div>
    <div class="we-chart we-timeline-chart">
      <header>
        <strong>编辑时间轴</strong
        ><button v-if="range" @click="emit('range', null)">
          {{ label(range[0]) }} — {{ label(range[1]) }} ×</button
        ><span v-else>按玩家堆叠 · 格次</span>
      </header>
      <div
        class="we-timeline-plot"
        role="group"
        aria-label="按时间筛选编辑记录"
      >
        <span class="we-axis-peak">{{ count(peak) }}</span>
        <div class="we-grid-line line-top" />
        <div class="we-grid-line line-mid" />
        <button
          v-for="b in stats.buckets"
          :key="b.from"
          class="we-time-bucket"
          :class="{ selected: range?.[0] === b.from }"
          :disabled="!b.total"
          :aria-label="`${label(b.from)}至${label(b.to)}，${b.total} 格次`"
          :title="`${label(b.from)} — ${label(b.to)}\n${b.players
            .filter((p) => p.count)
            .map((p) => `${p.name}：${p.count} 格次`)
            .join('\n')}`"
          @click="emit('range', range?.[0] === b.from ? null : [b.from, b.to])"
        >
          <span
            class="we-stack"
            :style="{ height: `${(b.total / peak) * 100}%` }"
            ><i
              v-for="p in b.players.filter((p) => p.count)"
              :key="p.key"
              :style="{
                height: `${(p.count / b.total) * 100}%`,
                background: p.color,
                opacity: !player || player === p.key ? 1 : 0.2,
              }"
          /></span>
        </button>
      </div>
      <footer>
        <span>{{ stats.total ? label(stats.from) : "—" }}</span
        ><span>{{ stats.total ? label(stats.to) : "—" }}</span>
      </footer>
    </div>
  </section>
</template>
<style scoped>
.we-analytics {
  display: grid;
  grid-template-columns: 190px minmax(220px, 0.85fr) minmax(0, 1.6fr);
  gap: 12px;
  min-height: 0;
  grid-column: 1/-1;
  height: 168px;
}
.we-chart,
.we-metrics {
  border: 1px solid var(--border, #303d50);
  border-radius: 10px;
  background: var(--surface, #141c29);
  min-width: 0;
  overflow: hidden;
}
.we-metrics {
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding: 14px;
  gap: 12px 4px;
}
.we-metrics > div {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.we-metrics > div:first-child {
  grid-column: 1/-1;
  flex-direction: row;
  justify-content: space-between;
  align-items: baseline;
}
.we-metrics span,
.we-metrics small {
  color: var(--muted, #90a1b8);
  font-size: 11px;
}
.we-metrics strong {
  font-size: 23px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: -0.6px;
}
.we-metrics small {
  margin-left: 5px;
  font-weight: 400;
  letter-spacing: 0;
}
.we-metrics > div:not(:first-child) strong {
  font-size: 18px;
}
.we-action-counts {
  display: flex;
  align-items: center;
  gap: 5px;
}
.we-action-counts b {
  font-size: 17px;
  font-weight: 600;
  color: #5dd5b0;
}
.we-action-counts b:last-child {
  color: #ff8793;
}
.we-action-counts em {
  font-style: normal;
  color: var(--muted);
  font-size: 12px;
}
.we-stats-scope {
  grid-column: 1/-1;
  font-size: 10px !important;
  white-space: nowrap;
}
.we-chart {
  display: flex;
  flex-direction: column;
  padding: 12px 14px;
}
.we-chart header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  height: 20px;
  flex-shrink: 0;
}
.we-chart header span,
.we-chart header button {
  font-size: 10px;
  color: var(--muted);
}
.we-chart header button {
  background: transparent;
  border: 0;
  padding: 0;
  cursor: pointer;
  white-space: nowrap;
}
.we-player-bars {
  overflow: auto;
  min-height: 0;
  margin-top: 8px;
  display: grid;
  align-content: start;
  gap: 4px;
}
.we-player-bars > button {
  border: 0;
  background: transparent;
  color: var(--text);
  display: grid;
  grid-template-columns: minmax(70px, 1fr) minmax(40px, 1.3fr) 40px;
  align-items: center;
  gap: 9px;
  padding: 5px 0;
  text-align: left;
  font-size: 11px;
  cursor: pointer;
}
.we-player-bars > button[aria-pressed="true"] {
  background: #83b9ff15;
  border-radius: 4px;
}
.we-player-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.we-player-name > i {
  width: 6px;
  height: 6px;
  display: inline-block;
  margin-right: 6px;
  border-radius: 50%;
}
.we-player-track {
  height: 7px;
  border-radius: 4px;
  background: #ffffff07;
  overflow: hidden;
}
.we-player-track > i {
  display: block;
  height: 100%;
  border-radius: 4px;
}
.we-player-bars b {
  font-size: 11px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  font-weight: 500;
}
.we-chart-empty {
  color: var(--muted);
  font-size: 11px;
  margin-top: 18px;
}
.we-timeline-plot {
  display: flex;
  align-items: flex-end;
  gap: 7px;
  position: relative;
  flex: 1;
  min-height: 0;
  margin: 14px 0 5px 22px;
}
.we-time-bucket {
  border: 0;
  border-radius: 3px;
  background: transparent;
  flex: 1;
  min-width: 4px;
  height: 100%;
  padding: 0;
  display: flex;
  align-items: flex-end;
  position: relative;
  cursor: pointer;
  z-index: 1;
}
.we-stack {
  display: flex;
  flex-direction: column-reverse;
  width: 100%;
  min-height: 0;
  overflow: hidden;
  border-radius: 3px 3px 0 0;
}
.we-stack i {
  display: block;
  width: 100%;
}
.we-time-bucket:hover,
.we-time-bucket.selected {
  background: #ffffff12;
  outline: 1px solid #b6ceeb66;
}
.we-axis-peak {
  position: absolute;
  left: -24px;
  top: -4px;
  color: var(--muted);
  font-size: 9px;
}
.we-grid-line {
  position: absolute;
  left: 0;
  right: 0;
  border-top: 1px dashed #8294ae25;
  pointer-events: none;
}
.line-top {
  top: 0;
}
.line-mid {
  top: 50%;
}
.we-timeline-chart footer {
  display: flex;
  justify-content: space-between;
  color: var(--muted);
  font-size: 9px;
  padding-left: 22px;
}
.we-time-bucket:disabled {
  cursor: default;
}
@media (max-width: 1000px) {
  .we-analytics {
    grid-template-columns: 155px minmax(170px, 0.8fr) minmax(0, 1fr);
    gap: 8px;
  }
  .we-chart {
    padding: 10px;
  }
  .we-player-bars > button {
    grid-template-columns: 70px 1fr 30px;
    gap: 5px;
  }
  .we-metrics {
    padding: 10px;
  }
  .we-metrics strong {
    font-size: 20px;
  }
}
@media (max-width: 650px) {
  .we-analytics {
    height: auto;
    grid-template-columns: 1fr 1fr;
  }
  .we-metrics {
    grid-column: 1/-1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .we-metrics > div:first-child {
    flex-direction: column;
    gap: 7px;
  }
  .we-stats-scope {
    display: none;
  }
  .we-chart {
    height: 145px;
  }
  .we-chart header {
    font-size: 11px;
  }
  .we-chart header span {
    font-size: 9px;
  }
  .we-timeline-plot {
    gap: 3px;
  }
  .we-player-bars > button {
    grid-template-columns: 1fr 28px;
  }
  .we-player-track {
    display: none;
  }
  .we-chart header button {
    max-width: 140px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .we-timeline-chart footer {
    font-size: 8px;
  }
}
</style>
