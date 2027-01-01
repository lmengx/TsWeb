<script setup>
import { computed } from "vue";
import Icon from "./ManageIcon.vue";

const props = defineProps({ round: Object, votes: Number });
const total = computed(
  () =>
    Math.round(
      props.round.options.reduce((sum, o) => sum + Number(o.score || 0), 0) *
        100,
    ) / 100,
);
const colors = [
  "#8171f6",
  "#28bcaa",
  "#f3a75c",
  "#5798ed",
  "#d578bc",
  "#8eb65e",
];
const percentage = (share) => Math.round(share * 10) / 10;
const rows = computed(() => {
  let offset = 0;
  return [...props.round.options]
    .sort((a, b) => b.score - a.score)
    .map((option, i) => {
      const share = total.value ? (option.score * 100) / total.value : 0;
      const gap = share < 100 ? Math.min(0.9, share * 0.1) : 0;
      const row = {
        option,
        share,
        offset,
        arc: share - gap,
        color: colors[i % colors.length],
      };
      offset += share;
      return row;
    });
});
</script>

<template>
  <div class="workspace-results">
    <div class="workspace-stats">
      <div>
        <Icon name="people" :size="21" />
        <span>参与人数</span
        ><b>{{ round.participants ?? "—" }}<small>人</small></b>
      </div>
      <div>
        <Icon name="ballot" :size="21" />
        <span>累计选票</span><b>{{ votes }}<small>票</small></b>
      </div>
      <div>
        <Icon name="chart" :size="21" />
        <span>加权总分</span><b>{{ total }}<small>分</small></b>
      </div>
    </div>
    <div class="result-section-title">
      <h3>得分分布</h3>
      <span>{{ rows.length }} 个选项 · 按加权得分排序</span>
    </div>
    <div
      class="distribution"
      :class="{ 'with-chart': rows.length <= colors.length && total > 0 }"
    >
      <div
        v-if="rows.length <= colors.length && total > 0"
        class="score-ring"
        aria-hidden="true"
      >
        <svg viewBox="0 0 120 120" fill="none" stroke-width="12">
          <circle
            v-for="row in rows"
            :key="row.option.id"
            cx="60"
            cy="60"
            r="53"
            pathLength="100"
            :stroke="row.color"
            :stroke-dashoffset="-row.offset"
            :stroke-dasharray="row.arc + ' 100'"
          />
        </svg>
        <b>{{ percentage(rows[0].share) }}<small>%</small></b>
        <span>最高占比</span>
      </div>
      <div>
        <div
          v-for="{ option, share, color } in rows"
          :key="option.id"
          class="studio-result"
          :style="{ '--score-color': color }"
        >
          <div class="result-line">
            <i aria-hidden="true"></i>
            <strong
              >{{ option.text
              }}<small v-if="option.type === 'custom'" class="micro-tag"
                >玩家提案</small
              ></strong
            >
            <span>{{ option.votes }} 票 · {{ option.score }} 分</span>
            <b>{{ percentage(share) }}%</b>
          </div>
          <div class="studio-track">
            <i :style="{ width: share + '%' }"></i>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
