// An isolated preview of the production SFC; only this test harness supplies fixtures.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const out = path.join(root, 'tmp/curfew-preview'); await fs.mkdir(out, { recursive: true });
await fs.writeFile(path.join(out, 'index.html'), `<!doctype html><html lang="zh-CN" data-theme="dark"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>宵禁管理 · 分类双区预览</title><body><div class="preview-note">界面预览 · 测试数据 · 不连接游戏服 <button id="theme">切换深浅主题</button></div><main class="tsweb-ui" id="app"></main><div class="tsweb-ui" id="tsweb-overlays"></div><script type="module" src="/main.js"></script></body></html>`);
await fs.writeFile(path.join(out, 'main.js'), `import { createApp, reactive } from 'vue';
import Curfew from '/plugins/curfew/ui/Curfew.vue'; import '/client/theme.css';
import { defaultMessage } from '/plugins/curfew/config.js';
const style=document.createElement('style');style.textContent='*{box-sizing:border-box}body{font-family:Segoe UI,Microsoft YaHei,sans-serif;color:var(--text);font-size:13px}#app{max-width:1184px;padding:28px 32px;margin:auto}.preview-note{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 18px;font-size:11px;color:var(--muted);border-bottom:1px solid var(--border)}.preview-note button{background:var(--surface-raised);border:1px solid var(--border);color:var(--text);border-radius:5px;padding:5px 8px;font:inherit}@media(max-width:700px){#app{padding:20px 14px}.preview-note{font-size:10px;padding:8px 12px}}';document.head.append(style);
let config={version:1,defaultMessage,exemptGroups:['owner','superadmin'],entries:[
{id:'night',name:'夜间宵禁',enabled:true,repeatDaily:true,startTime:'22:00',endTime:'06:00',startDate:'',endDate:'',message:'',exemptGroups:[]},
{id:'noon',name:'午间休息',enabled:false,repeatDaily:true,startTime:'12:00',endTime:'13:30',startDate:'',endDate:'',message:'',exemptGroups:[]},
{id:'maintenance',name:'版本更新维护',enabled:true,repeatDaily:false,startTime:'00:00',endTime:'08:00',startDate:'2026-10-25',endDate:'2026-10-25',message:'服务器维护中，预计 {endTime} 恢复。',exemptGroups:['owner']},
{id:'expired',name:'历史维护',enabled:false,repeatDaily:false,startTime:'23:00',endTime:'02:00',startDate:'2026-10-23',endDate:'2026-10-24',message:'',exemptGroups:[]} ]};
const host={state:reactive({serverId:'preview',disposing:[]}),leaveGuards:new Set(),async api(url,options={}){if(options.method==='POST')config=structuredClone(options.json.config);return {config:structuredClone(config),revision:'a'.repeat(64),now:'2026-10-24T18:00:00',activeCount:0,recovery:null,warning:''}}};
createApp(Curfew).provide(Symbol.for('tsweb.vue.host'),host).mount('#app');
document.querySelector('#theme').onclick=()=>{document.documentElement.dataset.theme=document.documentElement.dataset.theme==='dark'?'light':'dark'};
`);
const server = await createServer({ configFile: false, root: out, plugins: [vue()], resolve: { alias: { '@tsweb/client': path.join(root,'client/sdk.js'), '/plugins': path.join(root,'plugins'), '/client': path.join(root,'client') } }, server: { host: '127.0.0.1', port: 0, fs: { allow: [root] } } });
await server.listen(); const url = `http://127.0.0.1:${server.httpServer.address().port}`;
const playwright = process.env.PLAYWRIGHT_MODULE || 'playwright';
const { chromium } = await import(playwright); const browser = await chromium.launch({ channel:'msedge',headless:true });
const errors=[]; let checks=0;
try {
  const page=await browser.newPage({viewport:{width:1280,height:1100},timezoneId:'America/Los_Angeles'});
  page.on('pageerror', e=>errors.push(e.message));
  await page.goto(url); await page.locator('.rule').first().waitFor();
  assert.match(await page.locator('.combined-text').innerText(), /次日 08:00/); checks++;
  assert.ok(await page.locator('.toggle span').first().evaluate(e=>e.getBoundingClientRect().width>=28),'toggle must be visible');checks++;
  for(const theme of ['dark','light']) {
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    for(const width of [1280,390,320]) {
      await page.setViewportSize({width,height:width===1280?1100:900});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),`${theme} ${width} horizontal overflow`);checks++;
      await page.screenshot({path:path.join(out,`curfew-${theme}-${width}.png`),fullPage:true});
    }
  }
  await page.getByLabel('编辑 夜间宵禁').click(); await page.locator('.editor').waitFor();
  assert.equal(await page.getByLabel('开始日期',{exact:true}).count(),0);checks++;
  await page.getByLabel('结束时间',{exact:true}).fill('07:00');await page.getByRole('button',{name:'应用到草稿'}).click();
  await page.getByLabel('编辑 版本更新维护').click();await page.getByLabel('开始日期',{exact:true}).waitFor();
  await page.getByLabel('结束时间',{exact:true}).fill('09:00');await page.getByRole('button',{name:'应用到草稿'}).click();
  assert.match(await page.locator('.combined-text').innerText(), /次日 09:00/);checks++;
  await page.getByRole('button',{name:'保存配置',exact:true}).click();await page.locator('.success').waitFor();checks++;
  await page.getByLabel('预览日期').fill('2026-10-26');assert.match(await page.locator('.combined-text').innerText(), /次日 07:00/);checks++;
  await page.getByLabel('编辑 版本更新维护').click();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'mobile modal overflow');checks++;
  await page.screenshot({path:path.join(out,'curfew-mobile-editor.png'),fullPage:true});await page.getByRole('button',{name:'取消',exact:true}).click();
  assert.deepEqual(errors,[]);checks++;
  console.log(`${checks} browser checks passed; screenshots: ${out}`);
} finally { await browser.close(); if(!process.argv.includes('--serve')) await server.close(); }
if(process.argv.includes('--serve')) console.log(`Isolated curfew preview ready at ${url}`);
