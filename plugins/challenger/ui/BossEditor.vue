<script setup>
import {computed} from 'vue'
import GroupPicker from './GroupPicker.vue'
import slimeArt from '../../data-items/client/img/Boss/King_Slime.png?inline'
import eyeArt from '../../data-items/client/img/Boss/Eye_of_Cthulhu.png?inline'
import wormArt from '../../data-items/client/img/Boss/Eater_of_Worlds.webp?inline'
import skullArt from '../../data-items/client/img/Boss/Skeletron.png?inline'
import twinsArt from '../../data-items/client/img/Boss/The_Twins.png?inline'
import destroyerArt from '../../data-items/client/img/Boss/The_Destroyer.png?inline'
import primeArt from '../../data-items/client/img/Boss/Skeletron_Prime.png?inline'
import fields from '../fields.json'
import {issue} from '../validation.js'
import Field from './Field.vue'
import Icon from './Icon.vue'

const props=defineProps({data:Object,focus:String,changed:Function})
const emit=defineEmits(['focus','set','undo'])
const roster=[
 ['史莱姆王',slimeArt,'#509fff','召唤尖刺史莱姆，蓄力大跳后从空中撒刺。'],
 ['克苏鲁之眼',eyeArt,'#f47788','冲刺时向目标预判撒镰，二阶段预瞄时交错发射环形镰刀。'],
 ['世界吞噬者',wormArt,'#ac83fa','体节轮流发射激光，分裂后仍共享生命进度和齐射额度。'],
 ['骷髅王',skullArt,'#e1a453','旋转时发射骨弹环。达到重生血线时，需先击破剩余的手。'],
 ['双子魔眼',twinsArt,'#ee758e','激光眼预判扫射，魔焰眼冲刺喷火。单眼狂暴独立于原版阶段。'],
 ['毁灭者',destroyerArt,'#3ebca7','本体预判转向，三路激光提前 1 秒预警。探测怪在视线内开火。'],
 ['机械骷髅王',primeArt,'#8997ff','激光臂与炮臂轮流进攻。击毁手臂后，对应招式停止。']
].map(([name,icon,tone,detail])=>{
 const [toggle,...items]=fields.filter(f=>f.section==='魔改'&&f.group===name)
 return {name,icon,tone,detail,toggle,items,head:icon===wormArt||icon===destroyerArt}
})
const globalFields=fields.filter(f=>f.group==='魔改规则')
const current=computed(()=>roster.find(b=>b.name===props.focus)||roster[0])
const count=computed(()=>roster.filter(b=>props.data[b.toggle.id]).length)
const invalid=b=>b.items.some(f=>issue(f,props.data[f.id])) || b.toggle.id==='ModEye' && props.data.EyeWays>props.data.EyeRageWays
const mark=b=>invalid(b)||[b.toggle,...b.items].some(props.changed)
const secs=n=>+(n/60).toFixed(2)+' 秒'
const summary=computed(()=>{
 const x=props.data,b=current.value
 if(invalid(b))return '请先修正本组参数'
 switch(b.toggle.id){
  case 'ModSlime':return '狂暴后每 '+secs(x.SlimeRain)+' 落下 25 列尖刺，特殊大跳期间暂停计时。'
  case 'ModEye':return '扫环从 '+x.EyeWays+' 枚变为 '+x.EyeRageWays+' 枚，狂暴时每 '+x.EyeInterval+' 帧撒镰。'
  case 'ModEater':return '生命低于 60% 和 30% 时，间隔依次缩短到 '+secs(Math.floor(x.EaterBase*.75))+'、'+secs(Math.floor(x.EaterBase/2))+'，每轮额外随机延迟 0–40 帧。'
  case 'ModSkeleton':return '满血时骨弹间隔为 '+secs(x.SkullInterval+100)+'，随生命下降逐渐缩短至 '+secs(x.SkullInterval)+'。'
  case 'ModTwins':return x.TwinEnrage?'狂暴激光每轮最多 '+x.TwinShots*5+' 发。回血期间每 3 帧最多回复 1000 点，达到目标和最短保护时间后解除保护。':'单眼狂暴已关闭，回血、保护和狂暴齐射参数暂不生效。'
  case 'ModDestroyer':return '本体每轮最多发射 '+(x.DestroyerShots*3)+' 枚激光，同一路间隔 10 帧，预警中断时取消。'
  case 'ModPrime':return '二阶段起，激光臂和炮臂冷却分别缩短至 '+secs(Math.floor(x.PrimeLaser*.8))+' 和 '+secs(Math.floor(x.PrimeCannon*.8))+'。'
 }
})
</script>
<template>
 <div class="ch-boss">
  <div class="ch-card ch-global">
   <Field v-for="f in globalFields" :key="f.id" :f="f" :value="data[f.id]" :info="f.info" :changed="changed(f)" @set="emit('set',f.id,$event)" @undo="emit('undo',f.id)"/>
  </div>
  <div class="ch-work">
   <GroupPicker :label="current.name" :image="current.icon" :head="current.head" :caption="'已选 '+count+' / 7'" :active="current.name">
     <template v-for="(b,i) in roster" :key="b.name">
      <div v-if="i===0||i===4" class="ch-era">{{i===0?'困难模式前':'机械 Boss'}}<small v-if="!i">已选 {{count}} / 7</small></div>
      <button :aria-pressed="b===current" @click="emit('focus',b.name)"><img :src="b.icon" :class="{head:b.head}" alt="" class="ch-portrait"/>{{b.name}}<i v-if="mark(b)"/><span :class="{selected:data[b.toggle.id]}">{{data[b.toggle.id]?'已选':'关闭'}}</span></button>
     </template>
   </GroupPicker>
   <article class="ch-card ch-detail" :style="{'--tone':'color-mix(in srgb,'+current.tone+' 80%,var(--text))'}">
    <div class="ch-boss-title">
     <span class="ch-emblem"><img :src="current.icon" :class="{head:current.head}" alt="" class="ch-portrait"/></span>
     <Field :f="{...current.toggle,label:current.name}" :value="data[current.toggle.id]" :info="current.detail" :changed="changed(current.toggle)" @set="emit('set',current.toggle.id,$event)" @undo="emit('undo',current.toggle.id)"/>
    </div>
    <div class="ch-grid">
     <Field v-for="f in current.items" :key="f.id" :f="f" :value="data[f.id]" :info="f.info || (f.label.includes('参考伤害')?'实际伤害随难度与防御变化':'')" :changed="changed(f)" @set="emit('set',f.id,$event)" @undo="emit('undo',f.id)"/>
    </div>
    <div class="ch-recap"><Icon name="tune"/><span>{{summary}}</span></div>
   </article>
  </div>
  <small class="ch-context">{{!data.enableChallenge||!data.BossModEnabled?'魔改暂停，可预先选择 Boss 和调整参数。':'魔改已选 '+count+' 组，未选中的组使用原版 AI。'}}启用后，世界吞噬者和骷髅王等重叠对象由本页接管。修改需保存后生效。</small>
 </div>
</template>
