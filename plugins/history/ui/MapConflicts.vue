<script setup>
import { computed, ref } from "vue";
const props = defineProps({
  conflicts:Array, forces:Object, disabled:Boolean, selected:String, chosen:Number, skipped:Number,
});
defineEmits(["locate","force"]);
const expanded = ref(false), page = ref(0);
const limit = 12;
const names = computed(() => [...new Set(props.conflicts.filter(c => !props.forces[c.id])
  .flatMap(c => (c.later || []).map(e => e.player).filter(Boolean)))]);
const visible = computed(() => props.conflicts.slice(page.value*limit,(page.value+1)*limit));
const pageCount = computed(() => Math.ceil(props.conflicts.length/limit));
</script>

<template>
  <section class="map-conflicts">
    <button type="button" class="toggle" :aria-expanded="expanded" @click="expanded=!expanded">
      <span v-if="conflicts.length>chosen">
        保留 {{ skipped }} 格
        <small v-if="names.length">{{ names.slice(0,3).join("、") }}{{ names.length>3 ? " 等" : "" }} 的后续编辑</small>
      </span>
      <span v-else>将覆盖全部冲突</span>
      <b>{{ expanded ? "收起" : "查看冲突" }} {{ expanded ? "⌃" : "⌄" }}</b>
    </button>
    <template v-if="expanded">
      <div v-for="c in visible" :key="c.id" class="issue" :class="{active:selected===c.id}">
        <button type="button" :aria-pressed="selected===c.id" @click="$emit('locate',c)">
          <b>定位 {{ c.bounds.x }}, {{ c.bounds.y }}</b>
          <span>{{ c.later?.[c.later.length-1]?.player || "" }} {{ c.reason }}</span>
        </button>
        <label v-if="c.canForce">
          <input type="checkbox" :checked="!!forces[c.id]"
            :disabled="disabled || (!forces[c.id] && chosen>=512)"
            @change="$emit('force',c,$event.target.checked)" />强制覆盖
        </label>
        <small v-else>不可覆盖</small>
      </div>
      <div v-if="chosen>=512" role="status">单次最多覆盖 512 处冲突</div>
      <nav v-if="pageCount>1" aria-label="冲突分页">
        <button type="button" :disabled="!page" @click="page--">上一页</button>
        {{ page+1 }} / {{ pageCount }}
        <button type="button" :disabled="page+1===pageCount" @click="page++">下一页</button>
      </nav>
    </template>
  </section>
</template>

<style scoped>
.map-conflicts { flex:none; background:var(--input); border-radius:10px; font-size:13px; }
.toggle,.issue,.issue button,nav,label { display:flex; align-items:center; gap:10px; }
.toggle,.issue button { border:0; background:transparent; text-align:left; font-size:13px; }
.toggle { width:100%; justify-content:space-between; color:var(--text); padding:12px 14px; }
.toggle b,.issue b { color:var(--accent); font-weight:500; flex:none; }
.toggle small { margin-left:10px; }
small,.issue span { color:var(--muted); font-size:12px; }
.issue { padding:8px 14px; border-top:1px solid var(--border); }
.issue button { flex:1; padding:0; min-width:0; }
label,.issue small { flex:none; font-size:12px; }
label { cursor:pointer; gap:6px; }
.issue.active,.toggle:hover { background:color-mix(in srgb,var(--accent) 7%,transparent); }
nav { justify-content:center; padding:8px; }
@media(max-width:720px) {
  .toggle small { display:block; margin:4px 0 0; }
  .issue button { flex-direction:column; align-items:flex-start; gap:3px; }
}
</style>
