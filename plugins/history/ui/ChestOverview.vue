<script setup>
import {computed} from "vue";
import HistoryIcon from "./HistoryIcon.vue";
import ClientMapLayer from "./ClientMapLayer.vue";
const props = defineProps({mapData:Object,sites:Array,camera:Object,spawn:Object});
const emit = defineEmits(["jump"]);
const world = computed(()=>({x:0,y:0,width:props.mapData.width,height:props.mapData.height}));
const frame = computed(()=>{
  const v = props.camera || world.value;
  const w = world.value.width/48;
  const width = Math.max(w,v.width), height = Math.max(w,v.height);
  return {x:v.x+(v.width-width)/2, y:v.y+(v.height-height)/2, width,height};
});
const marks = computed(()=>{
  // Merge nearby sites into a single dot at overview scale.
  const cell = world.value.width/96, bins = new Map();
  for (const s of props.sites) {
    const id = Math.floor(s.x/cell)+","+Math.floor(s.y/cell);
    if (!bins.has(id) || s.count>bins.get(id).count) bins.set(id,s);
  }
  return [...bins.values()].sort((a,b)=>a.count-b.count);
});
function jump(e) {
  const r = e.currentTarget.getBoundingClientRect();
  emit("jump",{x:Math.max(0,Math.min(1,(e.clientX-r.left)/r.width))*world.value.width,
    y:Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))*world.value.height});
}
</script>
<template>
  <section class="chest-overview">
    <div><strong><HistoryIcon name="globe"/>世界总览</strong>
      <button v-if="spawn" @click="emit('jump',spawn)"><HistoryIcon name="locate"/>出生点</button>
    </div>
    <svg :viewBox="'0 0 '+world.width+' '+world.height" :style="{aspectRatio:world.width+'/'+world.height}"
      class="overview-world" role="img" aria-label="世界总览，点击任意位置移动主地图"
      @pointerdown.prevent="$event.currentTarget.setPointerCapture($event.pointerId);jump($event)"
      @pointermove="$event.currentTarget.hasPointerCapture($event.pointerId) && jump($event)">
      <image v-if="mapData.map.base64" :href="'data:image/png;base64,'+mapData.map.base64" :width="world.width" :height="world.height" />
      <ClientMapLayer v-else-if="mapData.map.tiled" :map-data="mapData" :view="world" :key="mapData.mapId"/>
      <circle v-for="s of marks" :key="s.id" :cx="s.x+1" :cy="s.y+1" :r="world.width/(s.count?90:205)"
        :fill="s.count?'#53ffda':'#c4d0df'" :opacity="s.count?1:.65" stroke="#031321" stroke-width=".8" vector-effect="non-scaling-stroke"/>
      <rect v-bind="frame" stroke="#ffe675" stroke-width="1.8" vector-effect="non-scaling-stroke" fill="#ffdf711c"/>
    </svg>
    <small>点选或拖动总览，切换地图区域</small>
  </section>
</template>
<style scoped>
.chest-overview {padding:14px 15px 12px;border-bottom:1px solid var(--border);flex:none}
.chest-overview div,.chest-overview strong,.chest-overview button {display:flex;align-items:center;gap:8px}
.chest-overview div {justify-content:space-between;margin-bottom:10px}
.chest-overview strong {font-size:15px;font-weight:600}
.chest-overview strong svg {color:var(--accent)}
.cr-live .chest-overview button {border:0;background:none;color:var(--accent);padding:4px 0;font-size:12px;gap:4px}
.overview-world {overflow:hidden;width:100%;display:block;touch-action:none;cursor:crosshair;border-radius:6px;background:#101927;outline:1px solid var(--border)}
.chest-overview small {display:block;margin-top:8px}
</style>
