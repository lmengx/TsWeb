<script setup>
import {computed,ref,watch,nextTick} from "vue";
import HistoryIcon from "./HistoryIcon.vue";

const props = defineProps({
  actors:Array, items:Array, rows:Array, scope:Object, disabled:Boolean,
  boxSearch:String, matches:Number,
});
const emit = defineEmits(["world","query","find","locate"]);
const modes = [
  {id:"box", icon:"globe", label:"世界找箱", hint:"搜箱名、坐标，或直接在地图上选箱子"},
  {id:"player", icon:"player", label:"查玩家", hint:"输入玩家名或账号 ID，查全世界箱子操作"},
  {id:"item", icon:"item", label:"查物品", hint:"输入物品名、英文名或 ID，查全世界物品变动"},
];
const mode = ref(props.scope?.kind || "box"), field = ref(null);
const text = ref(props.scope?.name || ""), opened = ref(false), index = ref(0);
const isBox = computed(() => mode.value === "box");
const hint = computed(() => modes.find(m => m.id === mode.value).hint);
const value = computed({
  get: () => isBox.value ? props.boxSearch : text.value,
  set: v => {
    if (isBox.value) emit("find",v);
    else { text.value = v; opened.value = true; }
    index.value = 0;
  },
});
watch(() => props.scope?.kind + "/" + props.scope?.id, () => {
  if (opened.value) return;
  mode.value = props.scope?.kind || "box";
  text.value = props.scope?.name || "";
});
function switchTo(id) {
  mode.value = id;
  index.value = 0;
  opened.value = id !== "box";
  text.value = "";
  if (id === "box") emit("world");
  nextTick(() => field.value?.focus());
}
const candidates = computed(() => {
  if (isBox.value) return [];
  const recent = new Set();
  const player = mode.value === "player";
  for (const row of props.rows || []) {
    if (player) recent.add(row.account);
    else for (const c of row.chest || []) for (const s of c.slots || []) {
      for (const state of [s.before,s.after]) if (state?.type) recent.add(state.type);
    }
  }
  const list = player
    ? (props.actors || []).map(p=>({id:p.account,name:p.player || p.account}))
    : (props.items || []).map(i=>({id:i.item,name:i.name,aliases:i.aliases}));
  return list.map(e => ({...e, recent:recent.has(e.id),
    parts:[String(e.id),e.name.toLowerCase(),(e.aliases || "").toLowerCase()]}));
});
const suggestions = computed(() => {
  const term = text.value.trim().toLowerCase();
  const rank = r => !term ? 0 : r.parts.slice(0,2).includes(term) ? 3 : r.parts.some(v=>v.startsWith(term)) ? 2 : 1;
  return candidates.value.filter(r => !term || r.parts.some(v => v.includes(term)))
    .sort((a,b)=>rank(b)-rank(a) || Number(b.id===props.scope?.id)-Number(a.id===props.scope?.id) ||
      Number(b.recent)-Number(a.recent)).slice(0,40);
});
function submit(row = suggestions.value[index.value]) {
  if (props.disabled) return;
  if (isBox.value) { emit("locate"); return; }
  if (!row) { opened.value = true; return; }
  opened.value = false;
  text.value = row.name;
  field.value?.blur();
  emit("query",{kind:mode.value,id:row.id});
}
function move(step) {
  if (isBox.value || !suggestions.value.length) return;
  opened.value = true;
  index.value = (index.value + step + suggestions.value.length) % suggestions.value.length;
  nextTick(()=>field.value?.closest("form")?.querySelector(".lookup-choice.highlight")?.scrollIntoView({block:"nearest"}));
}
function close() {
  opened.value = false;
  if (!isBox.value) {
    mode.value = props.scope?.kind || "box";
    text.value = props.scope?.name || "";
  }
}
</script>
<template>
  <form class="chest-lookup" role="search" aria-label="查找全世界箱子日志" @submit.prevent="submit()"
    @focusout="!$event.currentTarget.contains($event.relatedTarget) && opened && close()">
    <div class="lookup-tabs" role="group" aria-label="查找方式">
      <button v-for="m in modes" :key="m.id" type="button" :disabled="disabled"
        :aria-pressed="mode===m.id" @click="switchTo(m.id)">
        <HistoryIcon :name="m.icon"/>{{ m.label }}
      </button>
    </div>
    <div class="lookup-entry">
      <div class="lookup-field">
        <HistoryIcon name="search"/>
        <input ref="field" v-model="value" autocomplete="off" :placeholder="hint" :disabled="disabled"
          :aria-label="isBox ? '查找箱子位置' : mode==='player' ? '搜索玩家' : '搜索物品'"
          @focus="opened=!isBox" @click="opened=!isBox" @keydown.esc="isBox ? value='' : close()"
          @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)"/>
        <button v-if="value" type="button" aria-label="清空查找" @click="value=''; field.focus()"><HistoryIcon name="close"/></button>
      </div>
      <div v-if="opened && !isBox" class="lookup-menu">
        <div class="lookup-hint">{{ mode==="player" ? "选择玩家，查询该账号的箱子操作" : "选择物品，查询存入和取出记录" }} · 全世界</div>
        <button v-for="(r,i) in suggestions" :key="r.id" type="button" class="lookup-choice"
          :class="{highlight:i===index}" @pointerdown.prevent @click="submit(r)">
          <span v-if="mode==='player'" class="lookup-avatar">{{ r.name.slice(0,1) }}</span>
          <img v-else :src="'/plugins/data-items/client/img/img/Item_'+r.id+'.png'" alt="" loading="lazy" @error="$event.target.style.visibility='hidden'"/>
          <b>{{ r.name }}</b><small>{{mode==="player" ? "账号 " : "ID "}}{{ r.id }}</small>
          <HistoryIcon name="arrow"/>
        </button>
        <div v-if="!suggestions.length" class="lookup-hint">没有匹配{{ mode==="player" ? "的玩家，请检查名称或账号" : "的物品，请检查物品名或 ID" }}</div>
      </div>
    </div>
    <button class="lookup-action" :disabled="disabled || (isBox ? !!value && !matches : !suggestions.length || !value.trim())">
      <HistoryIcon :name="isBox ? 'locate' : 'search'"/>{{ isBox ? (value ? '定位箱子' : '查看全图') : '查询日志' }}
    </button>
  </form>
</template>
<style scoped>
.chest-lookup {display:flex;align-items:center;gap:12px;flex:none;min-width:0;position:relative;z-index:5}
.lookup-tabs,.lookup-field,.lookup-action,.lookup-tabs button,.lookup-field button,.lookup-choice,.lookup-avatar {display:flex;align-items:center;gap:8px;justify-content:center}
.lookup-tabs {gap:3px;padding:4px;background:var(--surface-solid);border:1px solid var(--border);border-radius:11px}
.chest-lookup button {border:0;border-radius:7px;font-size:13px;font-weight:550;color:var(--muted);background:none;padding:9px 16px;white-space:nowrap}
.lookup-tabs button:hover,.lookup-choice:hover,.lookup-choice.highlight {color:var(--text);background:var(--surface-raised)}
.lookup-tabs button[aria-pressed=true] {background:var(--history-tint);color:var(--accent);box-shadow:inset 0 0 0 1px var(--history-rule)}
.lookup-entry {flex:1;position:relative;min-width:0}
.lookup-field {padding:0 12px;gap:10px;height:45px;border-radius:10px;background:var(--surface-solid);border:1px solid var(--border);color:var(--muted)}
.lookup-field:focus-within {border-color:var(--accent)}
.cr-live .chest-lookup .lookup-field input:focus-visible {outline:none;box-shadow:none}
.chest-lookup .lookup-field input {flex:1;min-width:0;border:none;outline:none;box-shadow:none;font:inherit;color:var(--text);background:none;padding:0}
.lookup-field button {padding:5px}
.chest-lookup .lookup-action {height:44px;border-radius:10px;background:var(--history-action);color:var(--history-ink);min-width:111px}
.lookup-action:enabled:hover {filter:brightness(1.08)}
.lookup-menu {position:absolute;inset:calc(100% + 6px) 0 auto;background:var(--surface-solid);padding:6px;max-height:min(45dvh,390px);overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;box-shadow:0 14px 40px #0005;border:1px solid var(--border);border-radius:11px}
.lookup-hint {padding:8px 10px;color:var(--muted);font-size:12px}
.chest-lookup .lookup-choice {padding:9px 12px;gap:12px;width:100%;justify-content:flex-start;text-align:left;color:var(--text)}
.lookup-choice small {margin-left:auto;color:var(--muted)}
.lookup-choice b {min-width:0;overflow:hidden;text-overflow:ellipsis}
.lookup-choice img,.lookup-avatar {width:27px;height:27px;object-fit:contain;image-rendering:pixelated;flex:none}
.lookup-avatar {color:var(--accent);background:var(--history-tint);border-radius:50%}
.lookup-choice svg {color:var(--muted)}
@container history (max-width:780px) {
  .chest-lookup {flex-wrap:wrap;gap:8px}
  .lookup-tabs {width:100%}
  .lookup-tabs button {flex:1;padding:8px 4px;gap:5px}
  .chest-lookup .lookup-action {min-width:auto;padding:9px 11px}
  .lookup-menu {right:-108px}
}
</style>
