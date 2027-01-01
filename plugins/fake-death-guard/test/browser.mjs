import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
const root=resolve(import.meta.dirname,'../../..')
const fixture={
  name:'guard-fixture',
  configureServer(server){
    server.middlewares.use('/fdg-preview',(_,res)=>{
      res.setHeader('Content-Type','text/html; charset=utf-8')
      res.end(`<!DOCTYPE html><html data-theme="dark"><meta name="viewport" content="width=device-width">
      <div id="app"></div><script type="module">
      import {createApp,reactive} from '/node_modules/vue/dist/vue.esm-browser.js'
      import Guard from '/plugins/fake-death-guard/ui/Guard.vue'
      import '/client/theme.css'
      let state=reactive({serverId:'a',disposing:[]})
      window.saved=[]
      window.host={state,leaveGuards:new Set(),api:async(url,opts)=>{
        if(opts.json)window.saved.push(opts.json)
        return {mode:'observe',accounts:[],revision:'a'.repeat(32),events:[{time:'2026-12-19 00:54:38',account:21,frames:896,result:'已确认移动恢复'}],...opts.json}
      }}
      createApp(Guard).provide(Symbol.for('tsweb.vue.host'),window.host).mount('#app')
      </script>`)
    })
  }
}
const server=await createServer({root,configFile:false,plugins:[fixture,vue()],
  resolve:{alias:{'@tsweb/client':resolve(root,'client/sdk.js'),vue:resolve(root,'node_modules/vue/dist/vue.esm-browser.js')}},
  optimizeDeps:{noDiscovery:true,include:[]},
  server:{watch:null,host:'127.0.0.1',port:0}})
await server.listen()
let browser
try {
  browser=await chromium.launch({channel:'msedge',headless:true})
  const page=await browser.newPage()
  const errors=[]
  page.on('pageerror',err=>{errors.push(err.message);console.error(err.message)})
  page.on('response',r=>{if (r.status()>=400) console.log(r.status(),r.url())})
  page.setDefaultTimeout(7000)
  await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/fdg-preview')
  await page.locator('.options').waitFor()
  const save=page.getByText('保存设置',{exact:true})
  assert.ok(await save.isDisabled())
  await page.getByText('自动恢复',{exact:true}).click()
  for(const theme of ['light','dark']){
    await page.evaluate(t=>document.documentElement.dataset.theme=t,theme)
    for(const width of [1280,390,320]){
      await page.setViewportSize({width,height:850})
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    }
  }
  page.once('dialog',d=>d.dismiss())
  await save.click()
  assert.equal(await page.evaluate(()=>window.saved.length),0)
  const ids=page.locator('#guard-ids')
  await ids.fill('21,21')
  await save.click()
  await page.getByText(/不重复/).waitFor()
  await ids.fill('21，22')
  await save.click()
  await page.getByText(/已保存到当前/).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.saved[0].accounts),[21,22])
  await page.evaluate(()=>window.host.state.serverId='b')
  await page.getByText(/当前生效 · 仅记录/).waitFor()
  assert.deepEqual(errors,[])
  console.log('PASS browser: desktop, narrow, light/dark, cancel, validation, save, server change')
}finally{await browser?.close();await server.close()}
