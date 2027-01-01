<script setup>
import { computed, ref } from "vue";
import WorldEditReview from "../WorldEditReview.vue";
import { terrainAction } from "../terrain-review.js";

const props = defineProps({ mapData: Object, rows: Array, source: String });
// Explicit synthetic audit fixture: known context, excavation, then construction.
const state = (id, wall = 0) => [id, wall, -1, -1, 0, 0, 0, 0, 0, 0, 0];
const cells = [];
for (let y = 42; y < 68; y++)
  for (let x = 112; x < 146; x++) {
    const before = state(y >= 52 ? 0 : -1);
    const excavated = x >= 121 && x < 138 && y >= 52 && y < 58;
    cells.push({
      x,
      y,
      beforeState: before,
      afterState: excavated ? state(-1) : before,
    });
  }
const synthetic = [
  {
    id: 1,
    domain: "world",
    time: 1792576800000,
    account: "1",
    player: "演示建造者",
    action: "开挖地形",
    bounds: { x: 112, y: 42, width: 34, height: 26 },
    cells,
  },
  {
    id: 2,
    domain: "world",
    time: 1792576860000,
    account: "1",
    player: "演示建造者",
    action: "铺设木梁",
    bounds: { x: 121, y: 51, width: 17, height: 1 },
    cells: Array.from({ length: 17 }, (_, i) => ({
      x: 121 + i,
      y: 51,
      beforeState: state(-1),
      afterState: state(30),
    })),
  },
];
const rows = computed(() => props.rows || synthetic);
const selection = ref(null),
  previewOpen = ref(false),
  completed = ref(false);
const selectedRows = computed(() =>
  rows.value
    .filter((row) => selection.value?.eventIds.includes(row.id))
    .map((row) => ({
      ...row,
      cells: row.cells.filter(
        (cell) =>
          cell.x >= selection.value.bounds.x &&
          cell.x < selection.value.bounds.x + selection.value.bounds.width &&
          cell.y >= selection.value.bounds.y &&
          cell.y < selection.value.bounds.y + selection.value.bounds.height,
      ),
    })),
);
const selectedCount = computed(() =>
  selectedRows.value.reduce((n, row) => n + row.cells.length, 0),
);
const rangeLabel = computed(() => {
  if (!rows.value.length) return "暂无记录";
  const times = rows.value.map((row) => row.time);
  const label = (time) =>
    new Date(time).toLocaleDateString("zh-CN", {
      month: "long",
      day: "numeric",
    });
  return label(Math.min(...times)) + " — " + label(Math.max(...times));
});
function choose(value) {
  selection.value = value;
  previewOpen.value = false;
  completed.value = false;
}
function simulateRollback() {
  completed.value = true;
  previewOpen.value = false;
  selection.value = null;
}
</script>
<template>
  <section class="world-edit-demo" aria-label="世界编辑演示">
    <header class="demo-heading">
      <div>
        <span class="demo-section-icon" aria-hidden="true">▦</span>
        <h2>世界编辑与回退</h2>
        <span
          class="demo-source"
          :title="source || '合成演示数据，不代表服务器实际历史'"
          >{{ source ? "本机审计 · 只读演示" : "合成数据 · 只读演示" }}</span
        >
      </div>
      <span class="demo-range">{{ rangeLabel }}</span>
    </header>
    <WorldEditReview
      :rows="rows"
      :map-data="mapData || { width: 256, height: 128 }"
      :next="null"
      :bounds="selection?.bounds"
      can-rollback
      @selection="choose"
      @preview="previewOpen = true"
    />
    <div v-if="completed" class="demo-completed" role="status">
      回退交互演示完成，游戏世界未改动。<button @click="completed = false">
        ×
      </button>
    </div>
    <div
      v-if="previewOpen"
      class="demo-dialog-backdrop"
      @click.self="previewOpen = false"
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="演示回退预览"
        class="demo-preview-dialog"
      >
        <header>
          <div>
            <span class="demo-dialog-eyebrow">核对所选记录</span>
            <h2>回退预览</h2>
          </div>
          <button aria-label="关闭演示回退预览" @click="previewOpen = false">
            ×
          </button>
        </header>
        <div class="demo-preview-metrics">
          <div>
            <strong>{{ selectedRows.length }}</strong
            ><span>条记录</span>
          </div>
          <div>
            <strong>{{ selectedCount }}</strong
            ><span>格次</span>
          </div>
          <div>
            <strong
              >{{ selection.bounds.width }} ×
              {{ selection.bounds.height }}</strong
            ><span>选区范围</span>
          </div>
        </div>
        <div class="demo-preview-table">
          <table>
            <thead>
              <tr>
                <th>玩家</th>
                <th>编辑内容</th>
                <th>记录</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in selectedRows" :key="row.id">
                <td>{{ row.player }}</td>
                <td>{{ terrainAction(row.cells) }}</td>
                <td>#{{ row.id }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>演示仅模拟回退流程，不读取实时冲突、不写入游戏世界。</p>
        <footer>
          <button @click="previewOpen = false">返回调整</button
          ><button class="demo-confirm" @click="simulateRollback">
            确认演示回退
          </button>
        </footer>
      </section>
    </div>
  </section>
</template>
<style scoped>
.world-edit-demo {
  min-width: 0;
}
.demo-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
  min-height: 36px;
  position: relative;
}
.demo-heading h2 {
  font-size: 19px;
  font-weight: 600;
  margin: 0;
}
.demo-source {
  color: var(--muted);
  font-size: 10px;
  border: 1px solid var(--border);
  border-radius: 20px;
  padding: 4px 9px;
}
.demo-heading > div {
  display: flex;
  align-items: center;
  gap: 12px;
}
.demo-section-icon {
  background: #7cafff20;
  border: 1px solid #7cafff35;
  color: #9fc6ff;
  border-radius: 8px;
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  font-size: 21px;
}
.demo-range {
  font-size: 11px;
  color: var(--muted);
}
.demo-completed {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 130;
  background: #18382d;
  border: 1px solid #5dd5b0;
  color: #b7f1d5;
  padding: 12px 16px;
  border-radius: 8px;
  font-size: 12px;
}
.demo-completed button {
  border: 0;
  background: none;
  margin-left: 16px;
  color: inherit;
}
.demo-dialog-backdrop {
  position: fixed;
  inset: 0;
  z-index: 120;
  background: #070d17c9;
  display: grid;
  place-items: center;
  padding: 20px;
}
.demo-preview-dialog {
  width: min(680px, 100%);
  max-height: 85dvh;
  overflow: auto;
  padding: 24px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: 0 24px 80px #0008;
}
.demo-preview-dialog header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.demo-preview-dialog h2 {
  font-size: 21px;
  margin: 7px 0 0;
}
.demo-dialog-eyebrow {
  font-size: 11px;
  color: #9fc6ff;
}
.demo-preview-dialog header > button {
  background: none;
  border: 0;
  font-size: 24px;
  color: var(--muted);
}
.demo-preview-metrics {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  margin: 24px 0;
  gap: 10px;
}
.demo-preview-metrics > div {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
}
.demo-preview-metrics strong {
  font-size: 22px;
  font-weight: 600;
}
.demo-preview-metrics span {
  color: var(--muted);
  font-size: 11px;
}
.demo-preview-table {
  max-height: 240px;
  overflow: auto;
}
.demo-preview-table table {
  border-collapse: collapse;
  width: 100%;
  font-size: 12px;
  text-align: left;
}
.demo-preview-table th {
  font-weight: 400;
  color: var(--muted);
  font-size: 10px;
}
.demo-preview-table td,
.demo-preview-table th {
  padding: 10px 8px;
  border-bottom: 1px solid var(--border);
}
.demo-preview-dialog p {
  color: var(--muted);
  font-size: 11px;
  line-height: 1.7;
  margin: 18px 0;
}
.demo-preview-dialog footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.demo-preview-dialog footer button {
  border-radius: 6px;
  border: 1px solid var(--border);
  background: transparent;
  padding: 9px 16px;
  color: var(--text);
  font-size: 12px;
}
.demo-preview-dialog .demo-confirm {
  background: #8cbaff;
  color: #132338;
  border-color: #8cbaff;
}
@media (max-width: 650px) {
  .demo-heading h2 {
    font-size: 16px;
  }
  .demo-heading {
    margin-bottom: 12px;
  }
  .demo-heading > div {
    gap: 8px;
    flex-wrap: wrap;
  }
  .demo-source {
    font-size: 9px;
  }
  .demo-range {
    display: none;
  }
  .demo-section-icon {
    width: 28px;
    height: 28px;
  }
  .demo-preview-dialog {
    padding: 18px;
  }
}
.demo-source summary {
  cursor: pointer;
}
.demo-source > p {
  position: absolute;
  top: 24px;
  right: 0;
  max-width: 480px;
  padding: 12px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 6px;
  z-index: 10;
}
</style>
