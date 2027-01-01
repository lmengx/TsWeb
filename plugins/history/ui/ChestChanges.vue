<script setup>
import { computed, nextTick, ref, watch } from "vue";
import BlockLabel from "./BlockLabel.vue";
const props = defineProps({
  rows: Array,
  dictionary: Object,
  catalog: Array,
  expanded: Boolean,
});
const selected = ref(null),
  dialog = ref(null),
  dialogContent = ref(false);
function backdrop(event) {
  if (event.target === dialog.value) dialog.value.close();
}
async function expand() {
  dialogContent.value = true;
  await nextTick();
  dialog.value.showModal();
}
watch(
  () => props.rows,
  () => {
    selected.value = null;
  },
);
const selectedSlot = computed(() => {
  if (!selected.value) return null;
  const chest = props.rows?.find(
    (c) => `${c.x},${c.y}` === selected.value.chest,
  );
  return chest?.slots?.find((s) => s.slot === selected.value.slot);
});
function label(item) {
  return {
    item: item.type,
    empty: !item.type,
    name: item.type
      ? `${props.dictionary?.[item.type]?.chinese || props.catalog?.find((r) => r.item === item.type)?.name || `物品 ${item.type}`} × ${item.stack}${item.prefix ? ` · 前缀 ${item.prefix}` : ""}`
      : "空槽",
    detail: `物品 ${item.type} · 数量 ${item.stack} · 前缀 ${item.prefix}`,
  };
}
function slots(chest) {
  const changes = new Map((chest.slots || []).map((s) => [s.slot, s]));
  const capacity = Math.min(
    255,
    Math.max(
      chest.capacity || 0,
      chest.beforeCapacity || 0,
      chest.afterCapacity || 0,
      ...[...changes.keys()].map((s) => s + 1),
    ),
  );
  return Array.from({ length: capacity }, (_, slot) => ({
    slot,
    change: changes.get(slot),
  }));
}
function choose(chest, slot) {
  selected.value = { chest: `${chest.x},${chest.y}`, slot };
}
function time(row) {
  return row.clock || new Date(row.time).toLocaleTimeString();
}
function extra(s) {
  return (
    s.before.type === s.after.type &&
    s.before.stack === s.after.stack &&
    s.before.prefix === s.after.prefix &&
    s.before.data !== s.after.data
  );
}
</script>
<template>
  <div class="chest-changes" :class="{ expanded }">
    <button v-if="!expanded" type="button" class="chest-expand" @click="expand">
      展开箱子格子
    </button>
    <dialog
      v-if="!expanded"
      ref="dialog"
      class="chest-dialog"
      aria-label="箱子每日操作格子详情"
      @close="dialogContent = false"
      @click="backdrop"
    >
      <div class="chest-dialog-title">
        <strong>箱子每日操作 · 首次修改前 → 最后修改后</strong
        ><button type="button" @click="dialog.close()">收起</button>
      </div>
      <ChestChanges
        v-if="dialogContent"
        :rows="rows"
        :dictionary="dictionary"
        :catalog="catalog"
        expanded
      />
    </dialog>
    <section
      v-for="c in rows || []"
      :key="`${c.x},${c.y}`"
      class="chest-container"
    >
      <strong
        >{{ c.afterName || c.beforeName || "未命名箱子" }} · {{ c.x }},
        {{ c.y }}</strong
      >
      <p class="chest-grid-help">
        每行 10
        格，与游戏槽位顺序一致；高亮为该玩家修改过的格子。每格上方为首次修改前，下方为最后修改后，点击查看全部操作。
      </p>
      <p class="chest-grid-help">
        仅汇总匹配筛选的操作；灰格表示无该玩家修改记录，不代表空槽。
      </p>
      <p v-if="c.beforeName !== c.afterName">
        箱名：{{ c.beforeName || "未命名" }} → {{ c.afterName || "未命名" }}
      </p>
      <p v-if="c.beforeCapacity !== c.afterCapacity">
        容量：{{ c.beforeCapacity }} → {{ c.afterCapacity }} 槽
      </p>
      <div
        class="chest-grid-scroll"
        role="region"
        aria-label="箱子槽位"
        tabindex="0"
      >
        <div
          class="chest-grid"
          role="group"
          aria-label="按游戏顺序排列的箱子格子"
        >
          <button
            v-for="s in slots(c)"
            :key="s.slot"
            type="button"
            class="chest-grid-slot"
            :class="{
              changed: s.change,
              selected:
                selected?.chest === `${c.x},${c.y}` &&
                selected?.slot === s.slot,
              interrupted: s.change?.interrupted,
            }"
            :disabled="!s.change"
            :aria-label="`槽 ${s.slot + 1}${s.change ? `：${label(s.change.before).name} → ${label(s.change.after).name}，${s.change.history?.length || 1} 次修改` : '：无修改记录'}`"
            :aria-pressed="
              selected?.chest === `${c.x},${c.y}` && selected?.slot === s.slot
            "
            @click="choose(c, s.slot)"
          >
            <span class="chest-slot-number"
              >槽 {{ s.slot + 1
              }}<span v-if="s.change?.history?.length">
                · {{ s.change.history.length }}次</span
              ></span
            >
            <template v-if="s.change">
              <BlockLabel :block="label(s.change.before)" />
              <span class="chest-slot-arrow"
                >↓<span
                  v-if="s.change.interrupted"
                  title="两次操作之间箱子状态不连续"
                >
                  中途变化</span
                ></span
              >
              <BlockLabel :block="label(s.change.after)" />
              <small v-if="extra(s.change)">属性变化</small>
            </template>
            <span v-else class="chest-slot-unknown">—</span>
          </button>
        </div>
      </div>
      <div
        v-if="selected?.chest === `${c.x},${c.y}` && selectedSlot"
        class="chest-slot-detail"
        aria-live="polite"
      >
        <strong
          >槽 {{ selectedSlot.slot + 1 }} ·
          {{ selectedSlot.history?.length || 1 }} 次修改</strong
        >
        <p v-if="selectedSlot.interrupted" class="chest-interruption">
          两次操作之间此格状态发生过其他变化。首尾对比并非该玩家的净增减，请以逐条记录为准。
        </p>
        <div
          v-for="(s, i) in selectedSlot.history || [selectedSlot]"
          :key="s.id || i"
          class="chest-slot-change"
        >
          <small v-if="s.time != null"
            >{{ time(s) }} · {{ s.action }} · #{{ s.id }}</small
          >
          <BlockLabel :block="label(s.before)" /><span>→</span
          ><BlockLabel :block="label(s.after)" />
          <small v-if="extra(s)">附加物品属性变化</small>
        </div>
      </div>
      <p v-if="!c.slots?.length">
        {{
          c.fields?.length
            ? "箱子属性、结构或锁状态变化，详见操作时间线"
            : "访问记录，不涉及物品变化"
        }}
      </p>
      <details v-if="c.timeline?.length" class="chest-timeline">
        <summary>
          全部操作明细（{{ c.timeline.length }} 次，含打开、关闭及属性变化）
        </summary>
        <div v-for="r in c.timeline" :key="r.id" class="chest-timeline-row">
          <span>{{ time(r) }} · {{ r.action }} · #{{ r.id }}</span>
          <span v-if="r.slots.length"
            >槽 {{ r.slots.map((s) => s + 1).join("、") }}</span
          >
          <span v-if="r.beforeName !== r.afterName"
            >{{ r.beforeName || "未命名" }} →
            {{ r.afterName || "未命名" }}</span
          >
          <span v-if="r.beforeCapacity !== r.afterCapacity"
            >容量 {{ r.beforeCapacity }} → {{ r.afterCapacity }}</span
          >
        </div>
      </details>
    </section>
  </div>
</template>
<style scoped>
.chest-changes {
  overflow: auto;
  max-height: 440px;
  padding: 8px;
  min-width: 0;
}
.chest-changes.expanded {
  max-height: 76vh;
}
.expanded .chest-grid-scroll {
  max-height: min(50vh, 560px);
}
.chest-expand {
  margin-bottom: 8px;
}
.chest-dialog {
  width: 1080px;
  max-width: calc(100vw - 24px);
  max-height: 90vh;
  padding: 12px;
  border: 1px solid var(--border, #777);
  border-radius: 10px;
  background: var(--surface-solid, #11182a);
  color: var(--text, inherit);
  box-sizing: border-box;
}
.chest-dialog::backdrop {
  background: #0009;
}
.chest-dialog-title {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 8px;
}
.chest-container {
  min-width: 0;
}
.chest-grid-help {
  font-size: 12px;
  opacity: 0.75;
  margin: 7px 0;
}
.chest-grid-scroll {
  overflow-x: auto;
  max-width: 100%;
  padding: 4px 0 9px;
}
.chest-grid {
  display: grid;
  grid-template-columns: repeat(10, minmax(68px, 1fr));
  gap: 4px;
  min-width: 716px;
}
.chest-grid-slot {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 3px;
  min-height: 128px;
  min-width: 0;
  padding: 4px;
  border: 1px solid var(--border-color, #7775);
  border-radius: 6px;
  background: #73819912;
  color: inherit;
  text-align: left;
}
.chest-grid-slot:disabled {
  opacity: 0.45;
  cursor: default;
}
.chest-grid-slot.changed {
  background: #168be421;
  border: 2px solid #38a6f4;
  cursor: pointer;
}
.chest-grid-slot.selected {
  outline: 3px solid #f5bd37;
  outline-offset: -3px;
}
.chest-grid-slot.interrupted {
  border-color: #e8a23b;
}
.chest-slot-number {
  font-size: 10px;
  opacity: 0.8;
  white-space: nowrap;
}
.chest-slot-unknown {
  text-align: center;
  margin: auto;
}
.chest-slot-arrow {
  text-align: center;
  font-size: 10px;
  color: #d39721;
}
.chest-grid-slot :deep(.hd-item-label) {
  flex-direction: column;
  align-items: center;
  gap: 2px;
  min-width: 0;
  max-width: 100%;
  font-size: 10px;
}
.chest-grid-slot :deep(.hd-item-label > span:last-child) {
  display: block;
  max-width: 100%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.chest-grid-slot :deep(.hd-item-image) {
  width: 22px;
  height: 22px;
}
.chest-grid-slot small {
  font-size: 10px;
  text-align: center;
}
.chest-slot-detail {
  margin-top: 8px;
  padding: 8px;
  border: 1px solid #38a6f4;
  border-radius: 6px;
}
.chest-slot-change {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 7px 0;
  border-bottom: 1px solid var(--border-color, #ddd4);
}
.chest-slot-change > small:first-child {
  flex-basis: 100%;
}
.chest-interruption {
  color: #c98b21;
  font-size: 12px;
}
.chest-timeline {
  margin-top: 10px;
  font-size: 12px;
}
.chest-timeline-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border-color, #ddd4);
}
</style>
