<script setup>
import DemoMap from "./Map.vue";
import BlockLabel from "./BlockLabel.vue";
import { clock } from "./data.js";
defineProps({
  rows: Array,
  current: Object,
  selected: Array,
  selection: Object,
  wide: Boolean,
});
const emit = defineEmits(["locate", "select", "preview"]);
</script>
<template>
  <section class="hl-map-panel" aria-label="地图与当前编辑">
    <DemoMap
      :rows="rows"
      :focus="current"
      :selected="selected"
      :selection="selection"
      :fill="wide"
      large
      @focus="emit('locate', $event)"
      @select="emit('select', $event)"
    />
    <div v-if="current" class="hl-inspector">
      <div class="hl-inspector-heading">
        <div>
          <strong>{{ current.player }}</strong
          ><span> {{ current.action }} · {{ current.cells }} 格</span>
        </div>
        <small>{{ clock(current.time) }} · #{{ current.id }}</small>
      </div>
      <div class="hl-inspector-bottom">
        <div class="hl-inspector-change">
          <div><small>修改前</small><BlockLabel :name="current.before" /></div>
          <span class="hl-arrow">→</span>
          <div><small>修改后</small><BlockLabel :name="current.after" /></div>
        </div>
        <button @click="emit('preview')">预览此条回退</button>
      </div>
      <p v-if="current.conflict" class="hl-conflict-note">
        ! {{ current.laterPlayer }} 后来修改过 ({{ current.x }},
        {{ current.y }})，回退前需选择是否覆盖。
      </p>
    </div>
    <div v-else class="hl-map-empty">
      点击编辑记录，查看对应位置和前后变化。
    </div>
  </section>
</template>
