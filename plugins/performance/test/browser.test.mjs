import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import express from 'express';
import { status, sample, incident, report } from './fixtures/data.js';

test('scheme A: light/dark/system themes, four tabs, permissions, errors and responsive layouts',{timeout:90000},async t=>{
  const modulePath=process.env.TSWEB_PLAYWRIGHT_PATH||path.resolve('node_modules/playwright/index.mjs');
  let chromium;try{({chromium}=await import(pathToFileURL(modulePath).href));}catch{t.skip('Set TSWEB_PLAYWRIGHT_PATH to run browser QA');return;}
  const {build}=await import('vite'),{default:vue}=await import('@vitejs/plugin-vue');
  const out=path.resolve('tmp/performance-browser');await mkdir(out,{recursive:true});
  await build({configFile:false,logLevel:'error',plugins:[vue()],resolve:{alias:{'@tsweb/client':path.resolve('client/sdk.js')}},define:{'process.env.NODE_ENV':'"production"',__VUE_OPTIONS_API__:'true',__VUE_PROD_DEVTOOLS__:'false',__VUE_PROD_HYDRATION_MISMATCH_DETAILS__:'false'},build:{outDir:out,emptyOutDir:true,lib:{entry:path.resolve('plugins/performance/test/fixtures/browser-entry.js'),formats:['es'],fileName:()=> 'app.js',cssFileName:'style'}}});
  await writeFile(path.join(out,'index.html'),'<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><style>body{margin:0;padding:24px}#app{max-width:1500px;margin:auto}</style></head><body><main id="app"></main><script type="module" src="/app.js"></script></body></html>');
  const app=express();app.use(express.json());let fail=false;
  app.use('/api/performance',(req,res)=>{
    if(fail)return res.status(502).json({error:'游戏服连接中断'});
    const key=req.path.slice(1);if(key==='status'){const s=status();s.latest.connections.push({id:2,name:'包装连接',source:'linux-tcp-info',rttMs:null,rttVariationMs:null,retransmittedBytes:null,unavailable:'连接实现未暴露可识别的 Socket/TcpClient 字段',socketImplementation:'Example.Proxy.SocketWrapper',errorCode:'socket-not-found'});return res.json(s);}
    if(key==='report')return res.json(report());
    if(key==='history')return res.json({samples:Array.from({length:600},(_,i)=>{const s=sample(i+1,Date.now()-(599-i)*1000);s.update.max=4+(i%11);s.tps=58+(i%3);return s;})});
    if(key==='events')return res.json({events:[{...incident(),count:2}]});if(key==='event')return res.json(incident());
    if(key==='probe')return res.json({queueMs:2,transport:{backendRoundTripMs:9}});
    return res.json({ok:true});
  });app.use(express.static(out));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const browser=await chromium.launch({channel:'msedge',headless:true});
  t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));});
  const errors=[];
  const luminance=c=>{const rgb=c.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;};
  const contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
  for(const [theme,scheme] of [['light','light'],['dark','dark'],['system','light'],['system','dark']])for(const width of [1440,390,320]){
    const page=await browser.newPage({viewport:{width,height:1000},acceptDownloads:true,colorScheme:scheme});page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(theme=>addEventListener('DOMContentLoaded',()=>document.documentElement.dataset.theme=theme,{once:true}),theme);
    await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByText('正常采集中',{exact:false}).waitFor();
    await page.locator('.perf-collection-help > summary').click();
    assert.match(await page.locator('.perf-collection-help').innerText(),/并非每秒都写日志文件/);
    assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth+1),'expanded collection help fits viewport');
    await page.screenshot({path:path.join(out,`${theme}-${scheme}-${width}-采集说明.png`),fullPage:true});
    await page.locator('.perf-collection-help > summary').click();
    for(const tab of ['实时总览','网络与玩家','卡顿记录','深度诊断']){
      await page.getByRole('button',{name:tab,exact:true}).click();
      const size=await page.evaluate(()=>({body:document.body.scrollWidth,viewport:innerWidth}));assert.ok(size.body<=size.viewport+1,`${width}/${tab} horizontal overflow ${JSON.stringify(size)}`);
      await page.screenshot({path:path.join(out,`${theme}-${scheme}-${width}-${tab}.png`),fullPage:true});
    }
    await page.getByRole('button',{name:'实时总览',exact:true}).click();
    assert.match(await page.locator('.perf-latest-summary').innerText(),/最新采样 · 1.0 秒/);
    assert.match(await page.locator('.perf-window-summary').innerText(),/图示范围/);
    const colors=await page.evaluate(()=>{const card=document.querySelector('.perf-metric'),label=card.querySelector('.perf-metric-label'),title=card.querySelector('strong');return {background:getComputedStyle(card).backgroundColor,label:getComputedStyle(label).color,title:getComputedStyle(title).color};});
    assert.ok(contrast(colors.label,colors.background)>=4.5,`${theme}/${scheme}: secondary text contrast`);
    assert.ok(contrast(colors.title,colors.background)>=4.5,`${theme}/${scheme}: metric contrast`);
    const light=scheme==='light';assert.ok((luminance(colors.background)>.5)===light,`${theme}/${scheme}: card follows effective scheme`);
    await page.evaluate(scheme=>document.documentElement.dataset.theme=scheme==='dark'?'light':'dark',scheme);
    const changed=await page.locator('.perf-metric').first().evaluate(el=>getComputedStyle(el).backgroundColor);assert.notEqual(changed,colors.background,'mounted page follows theme change');
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    if(theme==='system'){
      await page.emulateMedia({colorScheme:scheme==='dark'?'light':'dark'});
      const systemChanged=await page.locator('.perf-metric').first().evaluate(el=>getComputedStyle(el).backgroundColor);assert.notEqual(systemChanged,colors.background,'system preference changes while mounted');
      await page.emulateMedia({colorScheme:scheme});
    }
    if(width===1440&&theme==='light'){
      const updatePath=await page.locator('.perf-main-trend .perf-plot-line').getAttribute('points');
      await page.getByRole('button',{name:'TPS',exact:true}).click();assert.notEqual(await page.locator('.perf-main-trend .perf-plot-line').getAttribute('points'),updatePath);
      await page.getByRole('button',{name:'更新耗时',exact:true}).click();
      await page.getByRole('combobox',{name:'时间范围',exact:true}).selectOption('10');
      assert.equal((await page.locator('.perf-main-trend .perf-plot-line').getAttribute('points')).split(' ').length,600,'10 minute window shows retained 600 samples');
      const plot=page.locator('.perf-main-trend .perf-plot');await plot.focus();await page.keyboard.press('End');await page.locator('.perf-plot-tooltip').waitFor();await page.keyboard.press('Escape');assert.equal(await page.locator('.perf-plot-tooltip').count(),0);
      await page.getByRole('button',{name:'查看全部卡顿记录',exact:true}).click();await page.locator('.event').click();await page.getByText('开始备份',{exact:false}).waitFor();
      await page.getByRole('button',{name:'卡顿记录',exact:true}).click();await page.locator('.event').click();await page.getByText('开始备份',{exact:false}).waitFor();
      const downloaded=page.waitForEvent('download');await page.getByRole('button',{name:'导出 JSON 报告'}).click();assert.match((await downloaded).suggestedFilename(),/^performance-.*\.json$/);
      const diagnosticDownload=page.waitForEvent('download');await page.getByRole('button',{name:'导出诊断文件',exact:true}).click();
      const diagnostic=await diagnosticDownload;assert.match(diagnostic.suggestedFilename(),/^performance-report-.*\.json$/);
      const saved=path.join(out,'export-example.json');await diagnostic.saveAs(saved);
      const payload=JSON.parse(await readFile(saved,'utf8'));assert.equal(payload.format,'tsweb-performance-report');assert.equal(payload.schema,2);assert.equal(payload.rawFrames.length,1);assert.equal(payload.samples.length,1);assert.ok(Array.isArray(payload.profiles));
      await page.evaluate(()=>qa.state.write=false);assert.equal(await page.getByRole('button',{name:'保留现场',exact:true}).count(),0);
      await page.getByRole('button',{name:'深度诊断',exact:true}).click();assert.equal(await page.getByRole('button',{name:'开始短时分析',exact:true}).count(),0);
      fail=true;await page.getByRole('button',{name:'刷新',exact:true}).click();await page.getByRole('alert').waitFor();assert.match(await page.getByRole('alert').innerText(),/连接中断/);fail=false;
      await page.evaluate(()=>qa.unmount());const before=await page.evaluate(()=>qa.calls.length);await page.waitForTimeout(2100);assert.equal(await page.evaluate(()=>qa.calls.length),before,'unmount stops polling');
    }
    await page.close();
  }
  assert.deepEqual(errors,[]);console.log('Scheme A passed: 12 light/dark/system × viewport combinations; 48 tab layouts; text contrast, live theme switching, chart controls, export, permissions and cleanup.');
});
