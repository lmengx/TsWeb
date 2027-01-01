<script setup>
import { computed, ref, nextTick, watch, onBeforeUnmount, provide, shallowReactive } from 'vue'
import {useHost,useDirtyGuard} from '@tsweb/client'
import fields from '../fields.json'
import {validate,issue} from '../validation.js'
import Icon from './Icon.vue'
import GroupPicker from './GroupPicker.vue'
import BossEditor from './BossEditor.vue'
import Horizon from './Horizon.vue'
import Field from './Field.vue'
import effectNames from './effectNames.json'
import './style.css'
const names=shallowReactive({...effectNames})
provide('challengerNames',names)
const dictionaries=new AbortController()
async function lookup(kind,path){
 try{
  const result=await fetch(path,{signal:dictionaries.signal})
  if(result.ok)names[kind]=Object.fromEntries((await result.json()).list.map(x=>[x.id,x.chinese||x.english]))
 }catch { /* ID editing remains available without the optional dictionaries. */ }
}
lookup('item','/plugins/data-items/client/ID.json')
lookup('projectile','/plugins/data-projectiles/client/ProjectileData.json')
const host=useHost(),endpoint='/api/challenger/config'
const data=ref(null),base=ref({}),version=ref(''),revision=ref(''),itemBalance=ref(null)
const busy=ref(false),error=ref(''),note=ref(''),modal=ref(),mode=ref(''),search=ref(''),focus=ref(''),section=ref('核心')
provide('challengerConfig',data)
const copy=x=>JSON.parse(JSON.stringify(x))
const tabs=[['核心','综合规则','tune'],['套装','套装效果','shield'],['饰品','饰品效果','gem'],['魔改','Boss AI','crown']]
const core=[
 ['战斗机制','blade','iris',['enableArmorEffect','enableBossAI','lifeXnum']],
 ['怪物吸血','blood','rose',['enableMonsterSucksBlood','BloodAbsorptionRatio','BloodAbsorptionRatioForBoss','BloodAbsorptionRatio_Max']],
 ['消息提示','message','sky',['EnableConsumptionMode','EnableBroadcastConsumptionMode']],
 ['团队治疗','heal','mint',['ArmorHealCooldownMs','ArmorHealCap','ArmorHealRange']]
]
const hints={
 enableArmorEffect:'启用装备提供的技能、增益和额外掉落',
 enableBossAI:'保留原有强化，重叠的 Boss 优先使用魔改页规则',
 lifeXnum:'原有 AI 开启时生效，魔改接管的 Boss 不参与',
 enableMonsterSucksBlood:'受伤时产生血包，玩家可拦截回血',
 EnableConsumptionMode:'显示血包、治疗和战斗中的额外文字',
 ArmorHealCooldownMs:'同一玩家两次治疗之间的最短间隔',
 MiningArmor_1:'首格正常挖除后延伸，最多连挖 64 格，掉落留在原地',
 RefillEnabled:'使用物品时补充符合清单的弹药，不合并已有堆叠',
 Refillstack:'上限取此处设定与原版堆叠上限的较小值',
 SpectreArmorEffect:'面具幽灵弹幕开启时生效，最多增加 200 点',
 WormScarfImmuneList:'只清除列表中的状态，不清空其他增益',
 RoyalGelList:'每次从清单中随机选择一件物品',
 VolatileGelatin:'命中符合条件的敌怪时随机掉落一种物品',
 ObsidianArmorEffect:'符合条件的普通怪物死亡时最多额外结算一次掉落'
}
const byId=Object.fromEntries(fields.map(f=>[f.id,f]))
const groups=computed(()=>[...new Set(fields.filter(f=>f.section===section.value).map(f=>f.group))])
const chosen=computed(()=>groups.value.includes(focus.value)?focus.value:groups.value[0])
const groupFields=g=>fields.filter(f=>f.group===g)
const changed=f=>data.value && JSON.stringify(data.value[f.id])!==JSON.stringify(base.value[f.id])
const changes=computed(()=>fields.filter(changed))
const problem=computed(()=>data.value?validate(fields,data.value):'')
const matches=computed(()=>{
 const q=search.value.trim().toLowerCase()
 if(!q)return []
 return fields.filter(f=>{
  const terms=[f.label,f.key,f.group,f.id,f.section==='魔改'?'boss ai 魔改':'']
  const v=data.value?.[f.id]
  if(Array.isArray(v))terms.push(...v.map(id=>names[f.domain]?.[id]))
  if(f.unit==='ID')terms.push(names[f.max===400?'buff':'projectile']?.[v])
  return terms.some(x=>x?.toLowerCase().includes(q))
 })
})
const activeFields=computed(()=>search.value.trim()?matches.value:groupFields(chosen.value))
const groupError=g=>groupFields(g).some(f=>issue(f,data.value[f.id])) || (g==='丛林套'&&data.value.JungleArmorEffect_3>data.value.JungleArmorEffect_4)
const dirty=computed(()=>changes.value.length>0)
useDirtyGuard(()=>!!dirty.value||!!(busy.value&&data.value))
let generation=0, controller, timer
function set(id,x){data.value[id]=copy(x);note.value=''}
function undo(id){set(id,base.value[id])}
function tab(t){section.value=t;search.value='';focus.value=''}
function ask(action){
 if(action==='reload'&&!dirty.value){request();return}
 mode.value=action;modal.value.showModal()
}
function describe(f,v){
 if(v==='')return '未填写'
 if(typeof v==='boolean')return v?'开':'关'
 if(Array.isArray(v))return v.join(', ')||'空'
 if(f.unit==='%')return +(v*100).toFixed(6)+'%'
 if(f.unit==='％')return v+'%'
 if(f.unit==='ID')return (names[f.max===400?'buff':'projectile']?.[v]||'ID')+' · '+v
 if(f.chance)return '1/'+Math.max(1,v)+'（分母 '+v+'）'
 return String(v)+(f.unit?' '+f.unit:'')
}
function listDiff(f){
 const before=base.value[f.id],after=data.value[f.id],name=id=>names[f.domain]?.[id]?names[f.domain][id]+' ('+id+')':id
 const added=after.filter(x=>!before.includes(x)),removed=before.filter(x=>!after.includes(x))
 return [added.length?'新增 '+added.map(name).join('、'):'',removed.length?'移除 '+removed.map(name).join('、'):''].filter(Boolean).join(' ｜ ')||'顺序调整'
}
function confirm(){
 modal.value.close()
 if(mode.value==='reload')request()
 if(mode.value==='save')request(true)
 if(mode.value==='reset'){data.value=copy(base.value);note.value=''}
 if(mode.value==='defaults')for(const f of fields)set(f.id,f.default)
}
function jump(f){
 modal.value.close();tab(f.section);focus.value=f.group
 nextTick(()=>document.querySelector('.ch-app [data-key="'+f.id+'"]')?.scrollIntoView({block:'center'}))
}
async function request(write=false){
 const id=host.state.serverId,token=++generation
 controller?.abort();controller=new AbortController()
 note.value='';error.value='';busy.value=true
 try{
  if(!id)throw Error('请先选择目标服务器')
  const response=await host.api(endpoint,{signal:controller.signal,...(write?{method:'POST',json:{config:copy(data.value),expectedRevision:revision.value}}:{})})
  if(token!==generation||host.state.serverId!==id)return
  const err=validate(fields,response?.config)
  if(err||!response.revision)throw Error(err||'服务器没有返回配置版本')
  data.value=copy(response.config);base.value=copy(response.config)
  version.value=response.version;revision.value=response.revision;itemBalance.value=response.itemBalanceConnected
  if(write||mode.value==='reload'){note.value=write?'配置已保存':'已重新读取配置';clearTimeout(timer);timer=setTimeout(()=>note.value='',2800)}
 }catch(e){if(token===generation)error.value=e.message||'操作失败，请重新读取'}
 finally{if(token===generation)busy.value=false}
}
watch(()=>host.state.serverId,()=>{modal.value?.close();data.value=null;version.value='';itemBalance.value=null;mode.value='';tab('核心');request()},{immediate:true})
onBeforeUnmount(()=>{generation++;dictionaries.abort();controller?.abort();clearTimeout(timer)})
</script>
<template>
<section class="ch-app" aria-label="挑战者模式">
 <div class="ch-shell">
  <header class="ch-hero">
    <Horizon/>
    <div class="ch-brand"><Icon name="sword"/>CHALLENGER <span v-if="version">v{{version}}</span><span v-if="itemBalance != null" title="读取配置时的物品收支联动状态">{{itemBalance?'已接入反作弊':'反作弊未连接'}}</span></div>
    <h1>挑战者模式</h1>
    <div v-if="data" class="ch-master" data-key="enableChallenge">
      <button class="ch-switch" role="switch" aria-label="挑战模式" :aria-checked="data.enableChallenge" :disabled="busy" @click="set('enableChallenge',!data.enableChallenge)"><i/></button>
      <b>{{data.enableChallenge?'已开启':'已关闭'}}</b><span>·</span>{{changed(fields[0])?'保存后生效':'全服挑战规则'}}
    </div>
  </header>
  <div v-if="error" class="ch-banner" role="alert">{{error}}<button class="ch-btn" :disabled="busy" @click="ask('reload')">重新读取</button></div>
  <div v-if="note" class="ch-toast" role="status"><Icon name="check"/>{{note}}</div>
  <div v-if="busy&&!data" class="ch-empty">正在读取挑战者配置…</div>
  <fieldset v-if="data" :disabled="busy" class="ch-body">
    <div class="ch-tools">
      <nav class="ch-nav" aria-label="配置分类">
        <button v-for="[key,title,icon] in tabs" :key="key" :aria-pressed="section===key&&!search.trim()" @click="tab(key)">
          <Icon :name="icon"/>{{title}}<i v-if="changes.some(f=>f.section===key)"/>
        </button>
      </nav>
      <div class="ch-actions">
        <label class="ch-search"><Icon name="search"/><input v-model="search" aria-label="搜索全部配置" placeholder="搜索配置、套装或 Boss" @keydown.esc="search=''"><button v-if="search" aria-label="清空搜索" @click="search=''"><Icon name="close"/></button></label>
        <button class="ch-btn square" aria-label="重新读取" title="重新读取" @click="ask('reload')"><Icon name="refresh"/></button>
        <button class="ch-btn primary" :disabled="!dirty" @click="ask('save')"><Icon name="save"/>{{busy?'处理中':dirty?'查看变更 '+changes.length:'保存配置'}}</button>
      </div>
    </div>
    <div v-if="!data.enableChallenge || ['套装','饰品'].includes(section)&&!data.enableArmorEffect" class="ch-banner muted">
      {{!data.enableChallenge?'挑战模式已关闭，所有效果暂停。':'套装与饰品强化已关闭，当前效果暂停。'}}仍可预先配置参数。
    </div>
    <div v-if="problem" role="alert" class="ch-banner">{{problem}}<button class="ch-btn" @click="jump(fields.find(f=>issue(f,data[f.id]))||(data.EyeWays>data.EyeRageWays?byId.EyeRageWays:byId.JungleArmorEffect_3))">定位</button></div>
    <div v-if="section==='核心'&&!search.trim()" class="ch-core">
      <article v-for="[title,icon,color,keys] in core" :key="title" class="ch-card" :class="'ch-'+color">
        <h2><span class="ch-emblem"><Icon :name="icon"/></span>{{title}}</h2>
        <Field v-for="k in keys" :key="k" :f="byId[k]" :info="byId[k].info || hints[k]" :changed="changed(byId[k])" :value="data[k]" @set="set(k,$event)" @undo="undo(k)"/>
      </article>
    </div>
    <BossEditor v-else-if="section==='魔改'&&!search.trim()" :data="data" :focus="focus" :changed="changed" @focus="focus=$event" @set="set" @undo="undo"/>
    <div v-else class="ch-work" :class="{single:search.trim()}">
      <GroupPicker v-if="!search.trim()" :key="section" :active="chosen" :label="chosen" :caption="groupFields(chosen).length+' 项'">
          <button v-for="g in groups" :key="g" :aria-pressed="chosen===g" @click="focus=g">{{g}}<i v-if="groupError(g)||groupFields(g).some(changed)"/><span>{{groupFields(g).length}}</span><Icon name="next"/></button>
      </GroupPicker>
      <article class="ch-card ch-iris">
        <h2><span class="ch-emblem"><Icon :name="search.trim()?'search':section==='套装'?'shield':'gem'"/></span>{{search.trim()?'搜索结果':chosen}}<small>{{activeFields.length}} 项</small></h2>
        <p v-if="!activeFields.length" class="ch-empty">没有匹配的配置，试试“弹幕”或“吸血”。</p>
        <div class="ch-grid">
          <Field v-for="f in activeFields" :key="f.id" :f="search.trim()?{...f,label:f.group+' · '+f.label}:f" :changed="changed(f)" :value="data[f.id]" :info="f.info || hints[f.id]" @set="set(f.id,$event)" @undo="undo(f.id)"/>
        </div>
      </article>
    </div>
    <footer><span>{{fields.length}} 项配置 · {{new Set(fields.map(f=>f.group)).size}} 个分组</span><button @click="ask('defaults')">恢复默认值</button><button :disabled="!dirty" @click="ask('reset')">撤销全部</button></footer>
  </fieldset>
  <dialog ref="modal" class="ch-modal" aria-labelledby="ch-title" @click.self="modal.close()">
   <div><h2 id="ch-title">{{({save:'核对变更',reset:'撤销全部修改',defaults:'恢复默认值',reload:'重新读取服务器配置'})[mode]}}</h2>
   <template v-if="mode==='save'">
    <p>{{changes.length}} 项修改，保存后应用到当前服务器。</p>
    <div v-if="problem" role="alert">{{problem}}</div>
    <div class="ch-diff"><button v-for="f in changes" :key="f.id" @click="jump(f)"><b>{{f.group}} · {{f.label}}</b><span><template v-if="f.kind==='list'">{{listDiff(f)}}</template><template v-else>{{describe(f,base[f.id])}} → {{describe(f,data[f.id])}}</template></span></button></div>
   </template>
   <p v-else>{{mode==='defaults'?'将全部配置恢复为插件默认值，核对并保存后才会生效。':'当前未保存的修改将丢失。'}}</p>
   <div class="ch-bottom"><button class="ch-btn" @click="modal.close()">取消</button><button class="ch-btn primary" :disabled="busy||mode==='save'&&!!problem" @click="confirm">{{mode==='save'?'确认保存':'继续'}}</button></div>
   </div>
  </dialog>
 </div>
</section>
</template>
