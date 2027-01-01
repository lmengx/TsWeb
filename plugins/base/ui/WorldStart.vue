<script setup>
import UiSelect from "../../../client/ui/UiSelect.vue";
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useHost } from '@tsweb/client'
import { randomId } from '../../../client/core/ids.js'
import { seedFlags, seedEffects, buildSeed, randomSeed } from './world-seeds.js'
const sizes = ['小世界', '中世界', '大世界'].map((label, i) => ({ value: i + 1, label }))
const difficulties = ['经典', '专家', '大师', '旅途'].map((label, value) => ({ value, label }))
const evils = [{ value: 1, label: '腐化' }, { value: 2, label: '猩红' }]
const categories = ['全部', '视觉', '地形', '环境', '挑战', '建筑'].map(label => ({ value: label, label }))
const emit = defineEmits(['ready']), host = useHost()
const step=ref(0), mode=ref('existing'), dirs=ref([]), directory=ref(''), world=ref('')
const loading=ref(false), submitting=ref(false), error=ref(''), snapshot=ref(null), notice=ref('')
const form=ref({name:'新的冒险',size:2,difficulty:0,evil:1,port:7777,maxPlayers:16,password:''})
const query=ref(''), category=ref('全部'), flags=ref([]), effects=ref([]), baseSeed=ref(randomSeed()), custom=ref(false), customSeed=ref('')
const currentDir=computed(()=>dirs.value.find(d=>d.path===directory.value))
const worlds=computed(()=>currentDir.value?.worlds||[])
const selectedWorld=computed(()=>worlds.value.find(w=>w.path===world.value))
const catalog=computed(()=>seedEffects.filter(e=>(category.value==='全部'||category.value===e.group)&&`${e.name} ${e.seed}`.toLowerCase().includes(query.value.toLowerCase())))
const generatedSeed=computed(()=>buildSeed({...form.value,flags:flags.value,effects:effects.value,baseSeed:baseSeed.value}))
const finalSeed=computed(()=>custom.value?customSeed.value:generatedSeed.value)
const pending=computed(()=>submitting.value||['generating','loading'].includes(snapshot.value?.stage))
const validWorld=computed(()=>!!directory.value&&(mode.value==='existing'?!!selectedWorld.value:!!form.value.name.trim()&&form.value.name.length<=26&&!!finalSeed.value.trim()))
let revision=0,timer,abort,requestId=''
function toggle(list,value){const i=list.indexOf(value);i<0?list.push(value):list.splice(i,1)}
function reset(){revision++;clearTimeout(timer);abort?.abort();step.value=0;dirs.value=[];directory.value='';world.value='';snapshot.value=null;submitting.value=false;loading.value=false;error.value='';requestId='';scan()}
async function scan(background=false){
 const id=host.state.serverId,current=revision
 if(!id)return
 if(!background)loading.value=true
 abort?.abort();abort=new AbortController()
 try{
  const data=await host.api('/api/base/worlds',{headers:{'x-server-id':id},signal:abort.signal})
  if(current!==revision||id!==host.state.serverId)return
  if(data.error||!data.session||!Array.isArray(data.directories))throw new Error(data.error||'游戏服 Base 版本不支持世界启动，请先更新配套 Base 插件')
  if(snapshot.value?.session&&snapshot.value.session!==data.session){requestId='';error.value='游戏服会话已变化，请重新确认配置'}
  snapshot.value=data;dirs.value=data.directories
  if(!dirs.value.some(d=>d.path===directory.value))directory.value=dirs.value.find(d=>d.path===data.defaultDirectory)?.path||dirs.value[0]?.path||''
  if(data.stage==='failed')error.value=data.message||'启动失败，请检查游戏服日志'
  else if(!background)error.value=''
  if(data.ready){emit('ready');return}
 }catch(e){if(e.name!=='AbortError'&&current===revision)error.value=e.message}
 finally{if(current===revision){loading.value=false;clearTimeout(timer);timer=setTimeout(()=>scan(true),2000)}}
}
function next(){error.value='';if(step.value===0&&!validWorld.value){error.value='请先选择世界，或填写新世界名称和种子';return}if(step.value===1&&(!Number.isInteger(form.value.port)||form.value.port<1||form.value.port>65535||!Number.isInteger(form.value.maxPlayers)||form.value.maxPlayers<1||form.value.maxPlayers>255)){error.value='端口须为 1–65535，人数须为 1–255 的整数';return}step.value=Math.min(2,step.value+1)}
async function copy(){try{await navigator.clipboard.writeText(finalSeed.value);notice.value='种子已复制'}catch{notice.value='复制失败，请选中种子文字手动复制'}}
async function start(){
 if(pending.value||!validWorld.value||!snapshot.value)return
 const id=host.state.serverId,current=revision
 submitting.value=true;error.value=''
 try{
  requestId||=randomId()
  const data=await host.api('/api/base/world-start',{method:'POST',headers:{'x-server-id':id},json:{...form.value,name:form.value.name.trim(),create:mode.value==='new',directory:directory.value,worldPath:world.value,seed:finalSeed.value,session:snapshot.value.session,requestId}})
  if(current!==revision||id!==host.state.serverId)return
  if(!data.success)throw new Error(data.error||'游戏服未接受启动请求')
  snapshot.value={...snapshot.value,stage:data.stage,operation:data.operation};await scan(true)
 }catch(e){if(current===revision){error.value=`${e.message}；请刷新状态后再重试`;await scan(true)}}finally{if(current===revision)submitting.value=false}
}
watch(directory,()=>{if(!worlds.value.some(w=>w.path===world.value))world.value=''})
watch(()=>host.state.serverId,reset)
onMounted(()=>scan());onUnmounted(()=>{revision++;clearTimeout(timer);abort?.abort()})
</script>
<template>
<section class="world-start-card" aria-label="世界启动向导">
 <header class="b-top"><b class="app-logo"><span class="logo-mark">T</span> 世界启动</b><span class="b-status"><i class="presence"></i>{{ pending?'正在准备世界':'游戏服已连接 · 等待启程' }}</span></header>
 <div class="b-layout">
  <div class="journey"><small class="eyebrow">YOUR NEXT ADVENTURE</small><h1>准备好，<br>再出发。</h1><p>一片新的天地，一段新的故事。<br>为下一次冒险，选好起点。</p><div class="landscape" aria-hidden="true"><i class="sun"></i><i class="mountain rear"></i><i class="mountain front"></i><i class="tree"></i><i class="ground"></i></div><footer class="journey-foot">WORLD LAUNCHER<br><b>从选择世界开始</b></footer></div>
  <div class="b-main">
   <nav class="b-progress" aria-label="启动步骤"><button v-for="(title,i) in ['选择世界','连接设置','确认启程']" :key="title" :class="{current:step===i,finished:step>i}" :disabled="pending||i>step" @click="step=i"><i>{{step>i?'✓':i+1}}</i>{{title}}</button></nav>
   <p v-if="error" class="error" role="alert">{{error}}</p>
   <div v-if="pending||snapshot?.stage==='failed'" class="launch-status" role="status"><span>◌</span><h2>{{snapshot?.stage==='generating'?'正在生成你的世界':snapshot?.stage==='failed'?'请检查游戏服状态':'正在启动世界'}}</h2><p>{{snapshot?.progress||'等待游戏服完成准备…'}}</p><small>每两秒更新，完成后自动进入控制台。</small><button class="secondary" @click="scan()">刷新状态</button></div>
   <template v-else>
    <div v-if="step===0" class="b-stage"><small class="eyebrow">STEP 01 / THE WORLD</small><h2>故事从哪里开始？</h2><p class="b-sub">继续熟悉的旅程，或创造一个全新的世界。</p>
     <div class="section-line"><h4>存储目录</h4><button class="secondary" :disabled="loading" @click="scan()">{{loading?'读取中…':'刷新列表 ↻'}}</button></div>
     <div class="folder-options"><button v-for="d in dirs" :key="d.path" class="folder-option" :class="{selected:directory===d.path}" @click="directory=d.path"><span class="folder-icon">▱</span><span><b>{{d.label}}</b><small :title="d.path">{{d.path}}</small></span><i>{{directory===d.path?'●':'○'}}</i></button></div>
     <p v-if="currentDir?.error" class="error">{{currentDir.error}}</p>
     <div class="mode-switch"><button :class="{active:mode==='existing'}" @click="mode='existing'">选择已有世界</button><button :class="{active:mode==='new'}" @click="mode='new'">＋ 新建世界</button></div>
     <div v-if="mode==='existing'" class="b-worlds"><button v-for="(w,i) in worlds" :key="w.path" class="b-world" :class="{selected:world===w.path}" @click="world=w.path"><span class="world-thumb" :class="`land-${i%3}`" aria-hidden="true">⌁</span><span><b>{{w.name}}</b><small>.wld · {{(w.bytes/1048576).toFixed(1)}} MB · {{new Date(w.modified).toLocaleDateString()}}</small></span><i>{{world===w.path?'●':'○'}}</i></button><p v-if="!worlds.length&&!loading" class="empty">此目录还没有世界。选择其他目录，或新建第一个世界。</p></div>
     <div v-else class="new-form"><label class="field"><span>世界名称</span><input v-model="form.name" maxlength="26" placeholder="为你的世界命名" /></label><div class="three-fields"><label class="field"><span>尺寸</span><UiSelect v-model="form.size" label="尺寸" :options="sizes" /></label><label class="field"><span>难度</span><UiSelect v-model="form.difficulty" label="难度" :options="difficulties" /></label><label class="field"><span>邪恶</span><UiSelect v-model="form.evil" label="邪恶" :options="evils" /></label></div>
      <section class="seed-generator" aria-label="种子生成器"><div class="seed-head"><b>种子生成器</b><button class="seed-random" @click="baseSeed=randomSeed();custom=false">换一个随机种子 ↻</button></div>
       <div class="seed-picks"><button v-for="f in seedFlags" :key="f.value" :aria-pressed="flags.includes(f.value)" @click="toggle(flags,f.value);custom=false">{{flags.includes(f.value)?'✓ ':'+ '}}{{f.name}}</button></div>
       <div class="seed-tools"><input v-model="query" aria-label="搜索种子" placeholder="搜索名称或种子代码" /><UiSelect v-model="category" label="种子分类" :options="categories" /></div>
       <div class="seed-catalog"><button v-for="e in catalog" :key="e.seed" class="seed-item" :class="{selected:effects.includes(e.seed)}" :disabled="snapshot?.unsupportedSeeds?.includes(e.seed)" :aria-pressed="effects.includes(e.seed)" @click="toggle(effects,e.seed);custom=false"><i class="seed-check">{{effects.includes(e.seed)?'✓':'+'}}</i><span><b>{{e.name}}</b><small>{{e.seed}}{{snapshot?.unsupportedSeeds?.includes(e.seed)?' · 当前版本不支持':''}}</small></span></button><p v-if="!catalog.length" class="empty">没有匹配的种子</p></div>
       <div v-if="effects.length" class="seed-picked"><button v-for="s in effects" :key="s" @click="toggle(effects,s)">{{seedEffects.find(e=>e.seed===s)?.name}} ×</button></div>
       <label class="field"><span>基础种子</span><input v-model="baseSeed" maxlength="40" @input="custom=false" /></label><div class="section-line"><span>最终种子</span><label class="inline-check"><input v-model="custom" type="checkbox" @change="customSeed||=generatedSeed" />手动编辑</label></div>
       <div class="seed-result"><input v-if="custom" v-model="customSeed" aria-label="最终种子" /><input v-else :value="generatedSeed" readonly aria-label="最终种子" /><button @click="copy">复制</button></div><small class="seed-note">9 种特殊世界与 {{seedEffects.length}} 个参考效果，可多选组合。手动完整种子的世界参数优先。</small><small v-if="notice" role="status">{{notice}}</small>
      </section>
     </div>
    </div>
    <div v-else-if="step===1" class="b-stage"><small class="eyebrow">STEP 02 / CONNECTION</small><h2>让朋友们找到你。</h2><p class="b-sub">设置游戏连接信息，稍后可在控制台管理服务器。</p><div class="b-connection"><div class="two-fields"><label class="field"><span>游戏端口</span><input v-model.number="form.port" type="number" min="1" max="65535" /></label><label class="field"><span>最大人数</span><input v-model.number="form.maxPlayers" type="number" min="1" max="255" /></label></div><label class="field"><span>服务器密码（可选）</span><input v-model="form.password" type="password" maxlength="64" autocomplete="new-password" placeholder="留空允许直接加入" /></label><div class="b-tip"><b>这是游戏端口</b><p>与面板和 REST 端口独立。启动前检查占用，UPnP 自动映射默认关闭。</p></div></div></div>
    <div v-else class="b-stage"><small class="eyebrow">STEP 03 / READY TO GO</small><h2>下一站，你的世界。</h2><p class="b-sub">确认以下设置，然后开启旅程。</p><div class="b-review"><span class="review-land">⌁</span><div class="selection-summary"><small>{{mode==='new'?'即将创造':'即将进入'}}</small><h3>{{mode==='new'?form.name:selectedWorld?.name}}</h3></div><dl><div><dt>存储目录</dt><dd>{{directory}}</dd></div><div v-if="mode==='new'"><dt>尺寸 / 难度 / 邪恶</dt><dd>{{['小','中','大'][form.size-1]}} / {{['经典','专家','大师','旅途'][form.difficulty]}} / {{form.evil===1?'腐化':'猩红'}}</dd></div><div v-if="mode==='new'"><dt>最终种子</dt><dd>{{finalSeed}}</dd></div><div><dt>端口 / 人数</dt><dd>{{form.port}} / {{form.maxPlayers}}</dd></div><div><dt>加入密码</dt><dd>{{form.password?'已设置':'无需密码'}}</dd></div></dl></div><p class="confirmation-note">启动后自动进入实时控制台，无需重启游戏服。</p></div>
    <footer class="b-footer"><button class="secondary back-button" :disabled="step===0" @click="step--">← 上一步</button><small>每一次冒险，都值得好好准备。</small><button v-if="step<2" class="primary" :disabled="loading||!snapshot||(step===0&&!validWorld)" @click="next">下一步 →</button><button v-else class="primary" :disabled="pending||!validWorld||!snapshot?.supported" @click="start">启动世界 ↗</button></footer>
   </template>
  </div>
 </div>
</section>
</template>
<style scoped src="./world-start.css"></style>
