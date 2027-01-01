import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { webcrypto } from 'node:crypto'
import path from 'node:path'
import { buildSeed, seedFlags } from '../ui/world-seeds.js'
const dom = new JSDOM('<html><body><div id="tsweb-overlays"></div></body></html>', {url:'http://localhost/'}).window
for (const key of ['window','document','Element','HTMLElement','SVGElement','Node','Event']) Object.defineProperty(globalThis,key,{configurable:true,value:key==='window'?dom:dom[key]})
let mount,flushPromises,component,Console,vue
before(async()=>{
 const {build}=await import('vite'),{default:plugin}=await import('@vitejs/plugin-vue')
 await build({configFile:false,plugins:[plugin()],resolve:{alias:{'@tsweb/client':path.resolve('client/sdk.js')}},build:{outDir:'tmp/world-ui-test',emptyOutDir:true,lib:{entry:path.resolve('plugins/base/test/world-ui-entry.js'),formats:['es'],fileName:()=> 'world.mjs'},rollupOptions:{external:['vue','vue-router']}}})
 ;({mount,flushPromises}=await import('@vue/test-utils'));vue=await import('vue');({default:component,Console}=await import('../../../tmp/world-ui-test/world.mjs'))
})
const data=()=>({session:'runtime-session',ready:false,stage:'idle',supported:true,unsupportedSeeds:['dual dungeons'],directories:[{path:'D:/Default',label:'游戏服默认目录',worlds:[{name:'Existing',path:'D:/Default/Existing.wld',bytes:1000000,modified:'2026-10-27'}]},{path:'D:/Game/world',label:'TShock 程序目录 / world',worlds:[]}]})
async function fixture(intercept=()=>{}, type=component){
 const calls=[],state=vue.reactive({serverId:'target'}),host={state,api:async(url,options)=>{calls.push([url,options]);return await intercept(url,options)??(url==='/api/base/worlds'?data():{success:true,stage:'loading',operation:'op'})}}
 const wrapper=mount(type,{global:{provide:{[Symbol.for('tsweb.vue.host')]:host}}});await flushPromises();return {wrapper,host,calls}
}
const click=async(w,text)=>{await w.findAll('button').find(b=>b.text().includes(text)).trigger('click');await flushPromises()}
test('copied seed format matches game parser and bit flags do not double-count Zenith',()=>{
 assert.equal(seedFlags.length,9)
 assert.equal(buildSeed({size:2,difficulty:3,evil:2,flags:[255,1,256],effects:['monochrome','xray vision'],baseSeed:'123'}),'2.4.2.511.monochrome|xray vision|123')
})
test('B has working search/category, multi-select, selected destination and request target',async()=>{
 const f=await fixture();try{
 await click(f.wrapper,'新建世界');await f.wrapper.get('[aria-label="搜索种子"]').setValue('monochrome');assert.equal(f.wrapper.findAll('.seed-item').length,1)
 await f.wrapper.get('.seed-item').trigger('click');assert.match(f.wrapper.get('[aria-label="最终种子"]').element.value,/monochrome\|/)
 await f.wrapper.get('[aria-label="搜索种子"]').setValue('')
 await f.wrapper.get('[aria-label="种子分类"]').trigger('click')
 document.querySelector('[role="option"][data-value="建筑"]').click()
 await flushPromises()
 assert.equal(f.wrapper.get('[aria-label="种子分类"]').text(), '建筑')
 assert.ok(f.wrapper.findAll('.seed-item').every(b=>b.text().includes('房屋')||b.text().includes('传送')||b.text().includes('双地牢')))
 await f.wrapper.findAll('.folder-option')[1].trigger('click');await click(f.wrapper,'下一步');await click(f.wrapper,'下一步');await click(f.wrapper,'启动世界')
 const [,options]=f.calls.find(([u])=>u==='/api/base/world-start');assert.equal(options.headers['x-server-id'],'target');assert.equal(options.json.directory,'D:/Game/world');assert.equal(options.json.create,true);assert.equal(options.json.session,'runtime-session');assert.ok(options.json.requestId.length>15);assert.equal(f.calls.filter(([u])=>u==='/api/base/world-start').length,1)
 }finally{f.wrapper.unmount()}
})
test('invalid connection fields block progression and drafts survive going back',async()=>{
 const f=await fixture();try{await f.wrapper.get('.b-world').trigger('click');await click(f.wrapper,'下一步');await f.wrapper.get('input[type="number"]').setValue('0');await click(f.wrapper,'下一步');assert.match(f.wrapper.get('[role="alert"]').text(),/端口须/);await f.wrapper.get('input[type="number"]').setValue('7799');await click(f.wrapper,'下一步');await click(f.wrapper,'上一步');assert.equal(f.wrapper.get('input[type="number"]').element.value,'7799')}finally{f.wrapper.unmount()}
})
test('console uses runtime ready state and enters startup page without polling hidden logs',async()=>{
 const f=await fixture(()=>{},Console);try{assert.ok(f.wrapper.find('[aria-label="世界启动向导"]').exists());assert.equal(f.calls.some(([u])=>u.includes('/console/logs')),false)}finally{f.wrapper.unmount()}
})
test('switching servers ignores an old server request that completes later',async()=>{
 let release
 const f=await fixture((u,o)=>o?.headers?.['x-server-id']==='other'?new Promise(r=>{release=r}):undefined)
 try{f.host.state.serverId='other';await flushPromises();f.host.state.serverId='third';await flushPromises();release({...data(),directories:[{path:'STALE',label:'STALE',worlds:[]}]});await flushPromises();assert.doesNotMatch(f.wrapper.text(),/STALE/)}finally{f.wrapper.unmount()}
})

test('an empty native default stays selected even when the program directory contains worlds',async()=>{
 const state=data();state.defaultDirectory='D:/Default';state.directories[0].worlds=[];state.directories[1].worlds=[{name:'Other',path:'D:/Game/world/Other.wld',bytes:100,modified:'2026-10-27'}]
 const f=await fixture(u=>u==='/api/base/worlds'?state:undefined)
 try{
  assert.ok(f.wrapper.get('.folder-option.selected').text().includes('D:/Default'))
  assert.ok(f.wrapper.get('.empty').text().includes('此目录还没有世界'))
  await click(f.wrapper,'新建世界');await click(f.wrapper,'下一步');await click(f.wrapper,'下一步');await click(f.wrapper,'启动世界')
  assert.equal(f.calls.find(([u])=>u==='/api/base/world-start')[1].json.directory,'D:/Default')
 }finally{f.wrapper.unmount()}
})

test('explicit native default is independent of directory order and refresh preserves a manual selection',async()=>{
 const state=data();state.defaultDirectory='D:/Game/world'
 const f=await fixture(u=>u==='/api/base/worlds'?state:undefined)
 try{
  assert.ok(f.wrapper.get('.folder-option.selected').text().includes('D:/Game/world'))
  await f.wrapper.findAll('.folder-option')[0].trigger('click');await click(f.wrapper,'刷新列表')
  assert.ok(f.wrapper.get('.folder-option.selected').text().includes('D:/Default'))
 }finally{f.wrapper.unmount()}
})

const requestIdPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
async function insecureCrypto(run){
 // A panel opened through a LAN address over plain HTTP keeps getRandomValues but loses randomUUID.
 const insecure={getRandomValues:bytes=>webcrypto.getRandomValues(bytes)}
 const original=Object.getOwnPropertyDescriptor(globalThis,'crypto')
 Object.defineProperty(globalThis,'crypto',{configurable:true,writable:true,value:insecure})
 try{return await run()}finally{Object.defineProperty(globalThis,'crypto',original)}
}

test('starting a world works on a plain HTTP origin where crypto.randomUUID is missing',async()=>{
 await insecureCrypto(async()=>{
  const f=await fixture()
  try{
   await click(f.wrapper,'新建世界');await click(f.wrapper,'下一步');await click(f.wrapper,'下一步');await click(f.wrapper,'启动世界')
   const options=f.calls.find(([u])=>u==='/api/base/world-start')[1]
   assert.match(options.json.requestId,requestIdPattern)
   assert.doesNotMatch(`${f.wrapper.text()} ${f.wrapper.html()}`,/randomUUID/)
  }finally{f.wrapper.unmount()}
 })
})

test('a rejected start releases the wizard instead of leaving every later attempt blocked',async()=>{
 const f=await fixture(u=>u==='/api/base/world-start'?{success:false,error:'世界参数无效'}:undefined)
 try{
  await click(f.wrapper,'新建世界');await click(f.wrapper,'下一步');await click(f.wrapper,'下一步');await click(f.wrapper,'启动世界')
  assert.match(f.wrapper.get('[role="alert"]').text(),/世界参数无效/)
  const start=f.wrapper.findAll('button').find(b=>b.text().includes('启动世界'))
  assert.ok(start,'the wizard must return to the confirmation step')
  assert.equal(start.attributes('disabled'),undefined)
  assert.equal(f.calls.filter(([u])=>u==='/api/base/world-start').length,1)
 }finally{f.wrapper.unmount()}
})
