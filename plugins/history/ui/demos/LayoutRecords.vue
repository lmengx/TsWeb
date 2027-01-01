<script setup>
import { nextTick, ref, watch } from "vue";
import BlockLabel from "./BlockLabel.vue";
import { clock, day } from "./data.js";
const props = defineProps({
  rows: Array,
  current: Object,
  selected: Array,
  applied: Array,
  compact: Boolean,
});
const emit = defineEmits(["locate", "check", "all", "preview"]);
const container = ref(null);
watch(
  () => props.current?.id,
  async (id) => {
    await nextTick();
    container.value
      ?.querySelector(`[data-edit="${id}"]`)
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  },
);
</script>
<template>
  <section
    class="hl-records"
    :class="{ 'hl-compact': compact }"
    aria-label="编辑记录列表"
  >
    <header class="hl-panel-head">
      <div>
        <h2>
          编辑记录 <span>{{ rows.length }}</span>
        </h2>
        <small>点击记录定位地图 · 勾选后可批量预览</small>
      </div>
      <button
        class="hl-primary"
        :disabled="!rows.length"
        @click="emit('preview')"
      >
        预览回退
      </button>
    </header>
    <div ref="container" class="hl-record-scroll">
      <table>
        <thead>
          <tr>
            <th class="hl-check">
              <input
                type="checkbox"
                aria-label="选择全部筛选结果"
                :checked="
                  rows.length > 0 && rows.every((r) => selected.includes(r.id))
                "
                @change="emit('all')"
              />
            </th>
            <th class="hl-time-col">时间 / 玩家</th>
            <th>{{ compact ? "编辑内容 / 位置" : "编辑内容" }}</th>
            <th v-if="!compact">修改前 → 修改后</th>
            <th v-if="!compact">区域 / 坐标</th>
            <th class="hl-status-col">状态</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="r in rows"
            :key="r.id"
            :data-edit="r.id"
            :class="{
              'is-current': current?.id === r.id,
              'is-checked': selected.includes(r.id),
            }"
            @click="emit('locate', r)"
          >
            <td class="hl-check">
              <input
                type="checkbox"
                :aria-label="`选择记录 ${r.id}`"
                :checked="selected.includes(r.id)"
                @click.stop
                @change="emit('check', r)"
              />
            </td>
            <td>
              <button
                class="hl-row-link"
                :aria-label="`查看记录 ${r.id}`"
                @click.stop="emit('locate', r)"
              >
                <time>{{ clock(r.time) }}</time
                ><span>{{ r.player }}</span></button
              ><small class="hl-record-id"
                >{{ day(r.time) }} · #{{ r.id }}</small
              >
            </td>
            <td>
              <div class="hl-record-action">
                <span :class="'hl-action-' + r.action">{{ r.action }}</span
                ><BlockLabel :name="r.block" :item="r.item" /><small
                  >{{ r.cells }} 格</small
                >
              </div>
              <small
                class="hl-record-place"
                :class="{ 'hl-mobile-place': !compact }"
                >{{ r.area }} · {{ r.x }}, {{ r.y }}</small
              >
            </td>
            <td v-if="!compact">
              <div class="hl-table-change">
                <BlockLabel :name="r.before" /><span class="hl-arrow">→</span
                ><BlockLabel :name="r.after" />
              </div>
            </td>
            <td v-if="!compact">
              <span>{{ r.area }}</span
              ><small class="hl-record-place">{{ r.x }}, {{ r.y }}</small>
            </td>
            <td>
              <span v-if="applied.includes(r.id)" class="hl-status is-ok"
                >已模拟</span
              ><span v-else-if="r.conflict" class="hl-status is-conflict"
                >! 有冲突</span
              ><span v-else class="hl-status">已记录</span>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="!rows.length" class="hl-no-results">
        <strong>没有符合条件的记录</strong
        ><span>试着移除标签，或取消地图选区。</span>
      </div>
    </div>
    <footer class="hl-record-foot">
      <span
        >{{
          selected.length
            ? `已选 ${selected.length} 条`
            : `共 ${rows.length} 条记录`
        }}<small>
          · {{ rows.filter((r) => r.conflict).length }} 条含后续修改</small
        ></span
      ><span>列表独立滚动</span>
    </footer>
  </section>
</template>
