<script setup>
import {ref,nextTick,watch} from 'vue'
import Icon from './Icon.vue'
const props=defineProps({label:String,image:String,head:Boolean,caption:String,active:String})
const list=ref(),toggle=ref(),open=ref(false)
function reveal(){
 nextTick(()=>{
  const el=list.value,selected=el?.querySelector('[aria-pressed=true]')
  if(!selected||!el.clientHeight)return
  const y=selected.getBoundingClientRect().top-el.getBoundingClientRect().top
  if(y<0 || y+selected.offsetHeight>el.clientHeight)el.scrollTop+=y-(el.clientHeight-selected.offsetHeight)/2
 })
}
function pick(event){if(event.target.closest("button"))close()}
function close(){
 if(open.value){open.value=false;toggle.value.focus({preventScroll:true})}
}
watch(()=>props.active,reveal,{immediate:true})
watch(open,reveal)
</script>
<template>
 <aside class="ch-card ch-picker" @keydown.esc="close">
  <button ref="toggle" class="ch-pick" type="button" :aria-expanded="open" @click="open=!open">
   <img v-if="image" :src="image" :class="{head}" class="ch-portrait" alt=""/>{{label}}<small>{{caption}}</small><Icon name="next"/>
  </button>
  <div ref="list" class="ch-groups" :class="{expanded:open}" @click="pick"><slot/></div>
 </aside>
</template>
