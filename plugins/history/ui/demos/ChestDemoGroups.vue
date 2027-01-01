<script setup>
const props = defineProps({
  rows: Array,
  current: Object,
  selected: Array,
  partial: { type: Array, default: () => [] },
  variant: String,
});
const emit = defineEmits(["focus", "check"]);
const conflictCount = (g) => g.slots.filter((s) => s.conflict).length;
</script>
<template>
  <section class="cd-groups" :class="variant" aria-label="玩家箱子每日记录">
    <header v-if="variant !== 'rail'">
      <strong
        >每日记录 <span>{{ rows.length }} 组</span></strong
      ><small>玩家 · 箱子 · 自然日</small>
    </header>
    <div class="cd-group-scroll">
      <table v-if="variant === 'table'" class="cd-group-table">
        <thead>
          <tr>
            <th></th>
            <th>日期 / 玩家</th>
            <th>箱子 / 位置</th>
            <th>活动时间</th>
            <th>修改情况</th>
            <th>冲突</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="g in rows"
            :key="g.id"
            :class="{ active: current?.id === g.id }"
            @click="emit('focus', g)"
          >
            <td @click.stop>
              <input
                type="checkbox"
                :aria-label="`选择分组 ${g.id}`"
                :checked="selected.includes(g.id)"
                :indeterminate="partial.includes(g.id)"
                @change="emit('check', g)"
              />
            </td>
            <td>
              <b>{{ g.player }}</b
              ><small>{{ g.day }}</small>
            </td>
            <td>
              <b>{{ g.name }}</b
              ><small>{{ g.x }}, {{ g.y }}</small>
            </td>
            <td>{{ g.start }}–{{ g.end }}</td>
            <td>{{ g.edits }} 次操作 · {{ g.slots.length }} 格</td>
            <td>
              <span :class="{ warning: conflictCount(g) }">{{
                conflictCount(g) ? conflictCount(g) + " 格冲突" : "无冲突"
              }}</span>
            </td>
          </tr>
        </tbody>
      </table>
      <article
        v-for="g in variant === 'table' ? [] : rows"
        :key="g.id"
        class="cd-group-card"
        :class="{ active: current?.id === g.id }"
        @click="emit('focus', g)"
      >
        <input
          type="checkbox"
          :aria-label="`选择分组 ${g.id}`"
          :checked="selected.includes(g.id)"
          :indeterminate="partial.includes(g.id)"
          @click.stop
          @change="emit('check', g)"
        />
        <button
          type="button"
          :aria-label="`查看${g.player}的${g.name} ${g.day}`"
          @click.stop="emit('focus', g)"
        >
          <span class="cd-group-player"
            ><b>{{ g.player }}</b
            ><time>{{ g.day.slice(5) }}</time></span
          ><strong>{{ g.name }}</strong
          ><span class="cd-group-meta"
            >{{ g.start }}–{{ g.end }} · {{ g.edits }} 次操作</span
          ><span class="cd-group-tags"
            ><span>{{ g.slots.length }} 格修改</span
            ><span v-if="conflictCount(g)" class="warning"
              >{{ conflictCount(g) }} 格冲突</span
            ><span v-else class="cd-safe">无冲突</span></span
          >
        </button>
      </article>
      <p v-if="!rows.length" class="cd-empty">
        没有匹配记录，试试其他玩家或日期。
      </p>
    </div>
  </section>
</template>
