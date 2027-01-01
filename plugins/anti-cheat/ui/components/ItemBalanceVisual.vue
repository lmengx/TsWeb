<script setup>
import { computed } from "vue";
import { parseItemBalance } from "../utils/itemBalance.js";
import ItemDeltaTile from "./ItemDeltaTile.vue";
const props = defineProps({ record: { type: Object, required: true }, summary: Boolean });
const balance = computed(() => parseItemBalance(props.record));
</script>

<template>
  <div v-if="summary" class="balance-summary">
    <ItemDeltaTile v-if="balance.value !== null" :item-id="balance.displayId" :item-name="balance.itemName" :quantity="balance.value" label="净变化" />
    <div><span class="summary-label">{{ balance.amount ? '钱币净变化' : '净变化' }}</span>
      <strong v-if="balance.amount" class="money" :class="balance.value < 0 ? 'loss' : 'gain'">{{ balance.amount }}</strong>
      <template v-else><strong>{{ balance.itemName }}</strong>
        <span class="summary-quantity">{{ balance.value === null ? '数量未记录' : `堆叠 ${Math.abs(balance.value)}` }}</span>
      </template>
    </div>
  </div>
  <div v-else class="balance-visual">
    <div class="visual-heading"><strong>物品变动位置</strong><span v-if="balance.amount" class="money">净变化 {{ balance.amount }}</span><span v-else>ID {{ balance.itemId }}<template v-if="balance.prefix !== null"> · 前缀 {{ balance.prefix }}</template></span>
      <span class="sign-legend"><i class="gain">+ 增加</i><i class="loss">− 减少</i></span>
    </div>
    <p class="visual-note">显示本条记录各来源的累计增减，空格表示该位置没有记录；非完整背包快照。坐标为（列，行），从左上角（1，1）开始。</p>
    <div class="balance-layout">
      <section class="bag-section">
        <h4>背包 <span>10 列 × 5 行</span></h4>
        <div class="bag-scroll">
          <div class="bag-grid" role="group" aria-label="背包变动位置，10 列 5 行">
            <div class="grid-corner"></div><span v-for="col in 10" :key="`col-${col}`" class="grid-axis">{{ col }}</span>
            <template v-for="row in 5" :key="row">
              <span class="grid-axis">{{ row }}</span>
              <div v-for="col in 10" :key="col" class="bag-cell" :data-slot="(row - 1) * 10 + col - 1"
                :aria-label="`第 ${row} 行第 ${col} 列`">
                <ItemDeltaTile v-if="balance.slots[(row - 1) * 10 + col - 1]"
                  :item-id="balance.displayId" :item-name="balance.itemName"
                  :quantity="balance.slots[(row - 1) * 10 + col - 1].value" :label="`背包（${col}，${row}）`" />
              </div>
            </template>
          </div>
        </div>
        <div class="bag-changes">
          <span v-for="source in balance.sources.filter(s => s.bag)" :key="source.label" :class="source.value < 0 ? 'loss' : 'gain'">
            {{ source.title }}：{{ source.amount || ((source.value > 0 ? '+' : '−') + Math.abs(source.value)) }}
          </span>
          <span v-if="!balance.sources.some(s => s.bag)">本条记录未包含背包槽位变化</span>
        </div>
      </section>
      <section v-if="balance.otherSources.length" class="sources-section">
        <h4>丢出、拾取及其他来源</h4>
        <div class="source-cards">
          <div v-for="(source, index) in balance.otherSources" :key="index" class="source-card" :class="source.value < 0 ? 'negative' : 'positive'">
            <ItemDeltaTile :item-id="balance.displayId" :item-name="balance.itemName" :quantity="source.value" :label="source.title" />
            <div><strong>{{ source.title }}</strong><span v-if="source.amount" class="money" :class="source.value < 0 ? 'loss' : 'gain'">{{ source.amount }}</span><span v-else>{{ balance.itemName }} · 堆叠 {{ Math.abs(source.value) }}</span><small v-if="source.label !== source.title">{{ source.label }}</small></div>
          </div>
        </div>
      </section>
    </div>
    <p v-if="!balance.sources.length" class="visual-note">此记录没有可解析的位置数据，请查看原始详情。</p>
    <p class="review-note">仅记录待核查，不认定作弊。交易、插件赠送及材料节省等来源仍需人工核查。<template v-if="balance.amount">金额已按面额换算，格内图标显示最高面额，完整金额见各来源。</template></p>
    <details class="raw-balance-detail"><summary>原始文字详情</summary><p>{{ record.detail || '无详情' }}</p></details>
  </div>
</template>

<style scoped>
.balance-summary { display: flex; align-items: center; gap: 10px; min-width: 180px; white-space: normal; }
.balance-summary strong, .summary-label, .summary-quantity { display: block; }
.summary-label { font-size: 11px; color: var(--text-muted); margin-bottom: 3px; }
.balance-summary strong { font-size: 13px; }
.money { font-variant-numeric: tabular-nums; line-height: 1.55; overflow-wrap: anywhere; }
.summary-quantity { margin-top: 3px; font-size: 12px; font-variant-numeric: tabular-nums; }
.balance-visual { padding: 14px 8px; max-width: 1200px; }
.visual-heading { display: flex; align-items: center; flex-wrap: wrap; gap: 14px; }
.visual-heading > span, .visual-note, .bag-changes, .review-note { font-size: 12px; color: var(--text-muted); }
.visual-note { line-height: 1.7; margin: 8px 0 16px; }
.sign-legend { display: flex; gap: 12px; margin-left: auto; }
.sign-legend i { font-style: normal; font-weight: 700; }
.gain { color: #16a34a; }.loss { color: #dc2626; }
.balance-layout { display: flex; align-items: flex-start; flex-wrap: wrap; gap: 24px; }
.bag-section { min-width: 0; max-width: 100%; }
h4 { font-size: 13px; margin: 0 0 10px; } h4 span { color: var(--text-muted); font-size: 11px; font-weight: 400; margin-left: 8px; }
.bag-scroll { overflow-x: auto; padding: 5px 5px 5px 0; }
.bag-grid { display: grid; grid-template-columns: 16px repeat(10, 48px); grid-template-rows: 16px repeat(5, 48px); gap: 6px; width: max-content; }
.grid-axis { display: grid; place-items: center; font-size: 11px; color: var(--text-muted); }
.bag-cell { background: var(--bg-tertiary, #f1f5f9); border-radius: 9px; box-shadow: inset 0 0 0 1px var(--border-color, #e2e8f0); }
.bag-changes { display: flex; gap: 6px 16px; flex-wrap: wrap; max-width: 560px; margin-top: 10px; line-height: 1.7; }
.sources-section { flex: 1; min-width: 250px; }
.source-cards { display: grid; gap: 10px; }
.source-card { display: flex; align-items: center; gap: 12px; border: 1px solid; border-radius: 12px; padding: 12px; }
.source-card.positive { background: rgba(34,197,94,.06); border-color: rgba(34,197,94,.25); }
.source-card.negative { background: rgba(239,68,68,.06); border-color: rgba(239,68,68,.25); }
.source-card strong, .source-card span, .source-card small { display: block; }
.source-card strong { font-size: 13px; }.source-card span { font-size: 12px; margin-top: 4px; }.source-card small { color: var(--text-muted); margin-top: 4px; font-size: 11px; }
.review-note { margin: 18px 0 10px; line-height: 1.7; }
.raw-balance-detail { font-size: 12px; color: var(--text-muted); }
.raw-balance-detail summary { cursor: pointer; }.raw-balance-detail p { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.8; max-width: 960px; }
</style>
