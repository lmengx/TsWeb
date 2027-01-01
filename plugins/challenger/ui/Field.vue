<script setup>
import {computed,ref,inject} from 'vue'
import {explain} from './explain.js'
import Icon from './Icon.vue'
import {issue} from '../validation.js'
const props=defineProps({f:Object,value:[Boolean,Number,String,Array],changed:Boolean,info:String})
const emit=defineEmits(['set','undo'])
const input=ref(''),listError=ref('')
const config=inject('challengerConfig')
const names=inject('challengerNames')
const catalog=computed(()=>names[props.f.domain || (props.f.unit==='ID' ? props.f.max===400?'buff':'projectile':'')] || {})
const suggestions=computed(()=>{
 const query=input.value.trim().toLowerCase()
 if(!query || /[\s，,、]/.test(query))return []
 return Object.entries(catalog.value).filter(([id,name])=>+id>=props.f.min && +id<=props.f.max
   && (id===query || name?.toLowerCase().includes(query))).sort(([a],[b])=>Number(b===query)-Number(a===query)).slice(0,40)
})
function choose(id){
 if(props.f.kind==='list'){input.value=id;add()}
 else {emit('set',+id);input.value=''}
}
const scale=computed(()=>props.f.unit==='%'?100:1)
const val=computed(()=>props.value===''?'':+(props.value*scale.value).toFixed(6))
const low=computed(()=>+(props.f.min*scale.value).toFixed(6)),high=computed(()=>+(props.f.max*scale.value).toFixed(6))
const error=computed(()=>issue(props.f,props.value))
const slider=computed(()=>props.f.slider || ['%','％'].includes(props.f.unit) || ['lifeXnum','BloodAbsorptionRatio_Max'].includes(props.f.id))
const note=computed(()=>error.value?'':explain(props.f,props.value,config.value))
const time=computed(()=>props.f.unit==='帧'&&!error.value?+(props.value/60).toFixed(3)+' 秒':'')
// 低倍率区域保留较大拖动空间，完整区间始终可达。
const multiplier=computed(()=>props.f.unit==='×' && slider.value)
const maxSlide=computed(()=>multiplier.value?100:high.value)
const minSlide=computed(()=>multiplier.value?0:low.value)
const knob=computed(()=>{
 if(!multiplier.value)return val.value
 const x=+val.value
 return x<=5?75*(x-low.value)/(5-low.value):75+25*(x-5)/(high.value-5)
})
function drag(e){
 if(!multiplier.value)return convert(e)
 const x=+e.target.value
 const n=x<=75?low.value+(5-low.value)*x/75:5+(high.value-5)*(x-75)/25
 emit('set',Math.round(n*100)/100)
}
const step=computed(()=>multiplier.value ? 0.25 :1)
const progress=computed(()=>Math.min(100,Math.max(0,(knob.value-minSlide.value)*100/(maxSlide.value-minSlide.value)))+'%')
const title=computed(()=>props.f.group+' · '+props.f.label)
const convert=e=>emit('set',e.target.value===''?'':+(+e.target.value/scale.value).toFixed(8))
function add(){
 const raw=input.value.trim()
 const ids=raw.split(/[\s,，、]+/).filter(Boolean)
 if(!ids.length || ids.some(x=>!/^\d+$/.test(x))) {listError.value='请输入整数 ID，可用逗号或空格分隔';return}
 const next=props.value.concat(ids.map(Number))
 listError.value=issue(props.f,next)
 if(!listError.value){emit('set',next);input.value=''}
}
function remove(i){emit('set',props.value.filter((_,k)=>i!==k));listError.value=''}
</script>
<template>
<div class="ch-field" :class="{range:slider,edited:changed,wide:f.kind==='list',alert:error}" :data-key="f.id">
  <div class="ch-row">
    <div class="ch-label"><div>{{f.label}}<button v-if="changed" type="button" class="ch-revert" :aria-label="'撤回'+title" title="撤回此项" @click="emit('undo')"><Icon name="undo"/></button></div>
      <small v-if="info||note">{{note||info}}</small>
      <small v-if="f.unit==='ID'">{{catalog[value]||'输入 ID 或按名称查找'}}</small>
      <small v-if="time" class="ch-time">{{time}}</small>
      <small v-if="f.kind==='list'&&!note&&!info">{{({tile:'图格',item:'物品',buff:'状态'})[f.domain]}} ID · {{f.min}}–{{f.max}}</small>
    </div>
    <button v-if="f.kind==='switch'" type="button" class="ch-switch" role="switch" :aria-checked="value" :aria-label="title" @click="emit('set',!value)"><i/></button>
    <span v-else-if="f.kind==='list'" class="ch-count">{{value.length}} 项</span>
    <div v-else class="ch-number">
      <input type="number" :aria-label="title" :value="val" :min="low" :max="high" :step="f.kind==='int'?1:'any'" :aria-invalid="!!error" @input="convert">
      <span v-if="f.unit && f.unit!=='ID'">{{f.unit==='％'?'%':f.unit}}</span>
    </div>
  </div>
  <input v-if="slider" class="ch-track" type="range" :aria-label="title+'滑块'" :min="minSlide" :max="maxSlide" :step="step" :value="knob" :aria-valuetext="val+(f.unit||'')" :style="{'--pos':progress}" @input="drag">
  <template v-if="f.kind==='list'">
    <div class="ch-tags ch-values"><button v-for="(x,i) in value" :key="x" type="button" :aria-label="'移除 '+x" @click="remove(i)">{{catalog[x] ? catalog[x]+' · '+x : x}}<Icon name="close"/></button><small v-if="!value.length">暂无 ID</small></div>
    <form class="ch-add" @submit.prevent="add"><input v-model="input" :aria-label="title+'添加 ID'" placeholder="查名称，或输入一个或多个 ID" @input="listError=''"><button class="ch-btn" type="submit"><Icon name="plus"/>添加</button></form>
  </template>
  <details v-if="f.unit==='ID' && names[f.max===400?'buff':'projectile']" class="ch-finder">
    <summary>按名称查找</summary>
    <input :aria-label="'查找'+title" v-model="input" placeholder="输入名称或 ID">
  </details>
  <div v-if="suggestions.length" class="ch-tags ch-results">
    <button v-for="[id,name] in suggestions" :key="id" @click="choose(id)" type="button">{{name}} · {{id}}</button>
  </div>
  <small v-if="error||listError" role="alert">{{listError||('请输入 '+low+' 至 '+high+(f.kind==='int'?' 之间的整数':''))}}</small>
</div>
</template>
