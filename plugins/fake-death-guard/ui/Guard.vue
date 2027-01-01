<script setup>
import { computed, ref, onUnmounted } from 'vue'
import { useHost, useResource, useDirtyGuard } from '@tsweb/client'
const host=useHost(), endpoint='/api/fake-death-guard/config'
const choices=[
  ['off','关闭','停止检测并清除待处理记录。'],
  ['observe','仅记录','记录异常，保留原有复活流程。'],
  ['auto','自动恢复','确认假死后，向本人请求一次复活。']
]
const mode=ref(''), ids=ref(''), saving=ref(false), notice=ref('')
let token
function reset(){
  token?.abort()
  saving.value=false
  notice.value=''
}
onUnmounted(reset)
function fill(v){
  mode.value=v.mode
  ids.value=v.accounts.join(', ')
}
const {data,loading,error,refresh}=useResource(async signal=>{
  reset()
  if (!host.state.serverId) return null
  const result=await host.api(endpoint,{signal})
  if (!signal.aborted) fill(result)
  return result
},{server:true})
const dirty=computed(()=>!!data.value && (data.value.mode!==mode.value || data.value.accounts.join(', ')!==ids.value))
useDirtyGuard(()=>dirty.value)
function reload(){
  if (!dirty.value || confirm('重新读取会放弃未保存的修改，继续吗？')) refresh()
}
async function save(){
  notice.value=''
  const raw=ids.value.trim()
  const accounts=raw ? raw.split(/[,，\s]+/).map(x=>/^[1-9]\d*$/.test(x)?Number(x):0) : []
  if (accounts.some(id=>!id || id>2147483647) || accounts.length>100 || new Set(accounts).size!==accounts.length){
    notice.value='请填写最多 100 个不重复的正整数账号 ID。'
    return
  }
  if (mode.value==='auto' && !accounts.length && !confirm('将对本服全部符合条件的玩家启用自动恢复，继续吗？')) return
  const controller=token=new AbortController()
  saving.value=true
  try{
    const result=await host.api(endpoint,{method:'POST',signal:controller.signal,
      json:{mode:mode.value,accounts,expectedRevision:data.value.revision}})
    if (!controller.signal.aborted){
      data.value=result
      fill(result)
      notice.value='已保存到当前游戏服。'
    }
  }catch(e){ if (!controller.signal.aborted) notice.value=e.message }
  finally{ if (!controller.signal.aborted) saving.value=false }
}
</script>
<template>
  <main class="guard">
    <header><h1>假死防护</h1><button class="button" :disabled="loading || saving || !host.state.serverId" @click="reload">重新读取</button></header>
    <p v-if="!host.state.serverId">请先选择游戏服。</p>
    <p v-else-if="loading" role="status">正在读取设置…</p>
    <p v-else-if="error" role="alert">{{error}}</p>
    <template v-else-if="data">
      <p>同时检查回城事件和在线角色状态。即使遗漏死亡包，也能识别本人能走动、其他人却看不到移动的情况。</p>
      <p v-if="data.warning" role="alert">{{data.warning}}</p>
      <section>
        <header><h2>处理方式</h2><b>当前生效 · {{choices.find(c=>c[0]===data.mode)?.[1]}}</b></header>
        <div class="options">
          <label v-for="[key,title,hint] in choices" :key="key" :class="{chosen:mode===key}">
            <input v-model="mode" type="radio" name="guard-mode" :value="key" :disabled="saving" @change="notice=''"/>
            <strong>{{title}}</strong><small>{{hint}}</small>
          </label>
        </div>
        <div v-if="mode==='auto'" class="scope">
          <label for="guard-ids">试用账号 ID</label>
          <input id="guard-ids" v-model="ids" :disabled="saving" placeholder="用逗号分隔，留空对全服生效" @input="notice=''"/>
          <small>仅在死亡等待结束且移动持续被拦截时请求复活。角色可能回到床或出生点。建议先填写测试账号 ID。</small>
        </div>
        <footer><span role="status">{{notice}}</span><button class="button primary" :disabled="saving || !dirty" @click="save">{{saving?'保存中…':'保存设置'}}</button></footer>
      </section>
      <section>
        <header><h2>最近记录</h2><small>游戏服 {{data.version || '1.0.0'}} · 本次加载以来最多 30 条</small></header>
        <p v-if="!data.events.length">暂无记录。点击“重新读取”可查看最新结果。</p>
        <div v-for="(row,i) in data.events" :key="i" class="entry">
          <time>{{row.time}}</time><span>账号 {{row.account}}</span><span>{{row.source || '回城'}} · {{row.frames}} 帧</span><strong>{{row.result}}</strong>
        </div>
      </section>
    </template>
  </main>
</template>
<style scoped>
.guard{max-width:960px;margin:auto;line-height:1.6}
header,footer,.entry{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px}
h1,h2{margin:0;font-weight:550}h1{font-size:25px}h2{font-size:16px}
section{border:1px solid var(--border);border-radius:14px;padding:22px;margin-top:20px}
.options{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:18px 0}
.options label{cursor:pointer;padding:15px;border:1px solid var(--border);border-radius:10px}
.options .chosen{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 6%, transparent)}
b{font-size:13px;color:var(--accent)}input{accent-color:var(--accent);margin-right:8px}
small,time,p{opacity:.8}small{display:block;font-size:13px;margin-top:5px}
.scope input{display:block;box-sizing:border-box;width:100%;border:1px solid var(--border);background:transparent;color:inherit;border-radius:8px;padding:10px;margin:8px 0}
footer{margin-top:20px}.entry{border-top:1px solid var(--border);margin-top:14px;padding-top:14px;font-size:13px}
@media(max-width:660px){.options{grid-template-columns:1fr}section{padding:14px}.entry{justify-content:start}}
</style>
