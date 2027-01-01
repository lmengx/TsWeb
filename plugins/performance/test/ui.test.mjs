import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { status, sample, incident, report } from './fixtures/data.js';
const dom=new JSDOM('<html><body></body></html>',{url:'http://localhost/'}).window;
for(const key of ['window','document','Document','ShadowRoot','Element','HTMLElement','SVGElement','Node','Event'])
  Object.defineProperty(globalThis,key,{configurable:true,value:key==='window'?dom:dom[key]});
let mount,flushPromises,reactive,Performance,registerPerformance,Trend;
before(async()=>{
  const { build }=await import('vite'),{default:vue}=await import('@vitejs/plugin-vue');
  await build({configFile:false,logLevel:'error',plugins:[vue()],resolve:{alias:{'@tsweb/client':path.resolve('client/sdk.js')}},build:{outDir:'tmp/performance-ui-test',emptyOutDir:true,lib:{entry:path.resolve('plugins/performance/test/fixtures/ui-entry.js'),formats:['es'],fileName:()=> 'views.mjs'},rollupOptions:{external:['vue','vue-router']}}});
  ({mount,flushPromises}=await import('@vue/test-utils'));({reactive}=await import('vue'));
  ({Performance,registerPerformance,Trend}=await import('../../../tmp/performance-ui-test/views.mjs'));
});
async function fixture(t,{write=true,handler}={}) {
  const calls=[],state=reactive({serverId:'a',write});
  const api=async(url,options={})=>{
    calls.push({url,options,server:state.serverId});
    const custom=handler?.(url,options,state.serverId);if(custom!==undefined)return await custom;
    if(url.endsWith('/status'))return status();if(url.includes('/history'))return {samples:[sample()]};
    if(url.endsWith('/events'))return {events:[{...incident(),count:2}]};if(url.includes('/event?'))return incident();
    return {ok:true,queueMs:3,transport:{backendRoundTripMs:8}};
  };
  const wrapper=mount(Performance,{global:{provide:{[Symbol.for('tsweb.vue.host')]:{state,api,canFeature:()=>state.write}}}});
  t.after(()=>wrapper.unmount());await flushPromises();await flushPromises();return {wrapper,state,calls};
}
const click=async(w,label)=>{const button=w.findAll('button').find(b=>b.text()===label);assert.ok(button,'button '+label);await button.trigger('click');await flushPromises();};

test('diagnostic export downloads fresh structured data for the selected range',async t=>{
  let blob,filename;const payload=report();
  t.mock.method(URL,'createObjectURL',value=>{blob=value;return 'blob:diagnostic';});
  t.mock.method(URL,'revokeObjectURL',()=>{});
  t.mock.method(dom.HTMLAnchorElement.prototype,'click',function(){filename=this.download;});
  const {wrapper:w,calls}=await fixture(t,{handler:url=>url.includes('/report?')?payload:undefined});
  await w.find('select[aria-label="时间范围"]').setValue('2');
  await click(w,'导出诊断文件');
  assert.ok(calls.some(c=>c.url.endsWith('/report?seconds=120')));
  assert.match(filename,/^performance-report-.*\.json$/);
  assert.deepEqual(JSON.parse(await blob.text()),payload);
  assert.match(w.text(),/1.*采样/);
});

test('export errors are visible and previous-server exports cannot download',async t=>{
  let resolveExport,signal,downloads=0;
  t.mock.method(URL,'createObjectURL',()=>{downloads++;return 'blob:unexpected';});
  const {wrapper:w,state}=await fixture(t,{handler:(url,o,id)=>{
    if(url.includes('/report?')&&id==='a'){signal=o.signal;return new Promise(resolve=>resolveExport=resolve);}
    if(url.includes('/report?'))return Promise.reject(new Error('诊断导出失败'));
  }});
  await click(w,'导出诊断文件');state.serverId='b';await flushPromises();
  assert.equal(signal.aborted,true);resolveExport(report());await flushPromises();assert.equal(downloads,0);
  await click(w,'导出诊断文件');assert.match(w.text(),/诊断导出失败/);
});

test('finished profiles retain explicit capture boundaries and per-call duration',async t=>{
  const {wrapper:w}=await fixture(t,{handler:url=>{
    if(url.endsWith('/status'))return {...status(),profile:{active:false,until:Date.now(),startedAt:Date.now()-30000,endedAt:Date.now(),elapsedSeconds:30,updateCount:180,exceptions:0,rows:[{name:'Plugin/GameUpdate',calls:240,totalMs:39.1,maxMs:1}]}};
  }});
  await click(w,'深度诊断');assert.match(w.text(),/最近一次短时分析（已结束）/);assert.match(w.text(),/30.00 秒/);assert.match(w.text(),/180 次/);assert.match(w.text(),/0.163 ms/);
});

test('collection help distinguishes background, manual and deep records and TCP failures expose causes',async t=>{
  const {wrapper:w}=await fixture(t,{handler:url=>{
    if(url.endsWith('/status')){const s=status();s.latest.connections=[{id:1,name:'测试玩家',source:'linux-tcp-info',rttMs:null,rttVariationMs:null,retransmittedBytes:null,unavailable:'连接实现未暴露可识别字段',socketImplementation:'Example.WrappedSocket',errorCode:'socket-not-found'}];return s;}
    if(url.endsWith('/events'))return {events:[{...incident(),trigger:'manual'},{...incident(),id:'b'.repeat(32),trigger:'profile'}]};
  }});
  const help=w.find('.perf-collection-help');await help.find('summary').trigger('click');assert.match(help.text(),/关闭网页、退出登录或暂停页面刷新，不会停止/);assert.match(help.text(),/并非每秒都写日志/);assert.match(help.text(),/不能回溯分析启动之前/);
  await click(w,'卡顿记录');assert.match(w.text(),/手动基础留档/);assert.match(w.text(),/深度诊断结果/);assert.match(w.text(),/手动触发只保存基础指标窗口/);
  await click(w,'深度诊断');assert.match(w.text(),/关闭浏览器后仍按所选时长运行/);
  await click(w,'网络与玩家');assert.match(w.text(),/Example.WrappedSocket/);assert.match(w.text(),/socket-not-found/);assert.match(w.text(),/直接 TCP 对端/);
});
test('page renders live data, all tabs and explicit unavailable RTT without granting write',async t=>{
  const {wrapper:w,calls}=await fixture(t,{write:false});
  assert.match(w.text(),/60.0/);assert.ok(!w.findAll('button').some(b=>b.text()==='保留现场'));
  await click(w,'网络与玩家');assert.match(w.text(),/测试玩家/);assert.match(w.text(),/38.0 ms/);assert.match(w.text(),/— ms/);
  await click(w,'卡顿记录');
  await w.find('.event').trigger('click');await flushPromises();assert.match(w.text(),/开始备份/);
  await click(w,'深度诊断');assert.ok(!w.findAll('button').some(b=>b.text()==='开始短时分析'));
  assert.ok(calls.every(c=>!c.options.method));
});
test('capture, marker and short profile use explicit POST and errors remain visible',async t=>{
  let failed=false;const {wrapper:w,calls}=await fixture(t,{handler:(url,o)=>url.endsWith('/profile')&&o.method==='POST'&&failed?Promise.reject(new Error('已有分析器运行')):undefined});
  await click(w,'保留现场');assert.match(w.text(),/已开始留档/);
  await click(w,'卡顿记录');await w.find('input').setValue('开始备份');await click(w,'添加标记');
  assert.equal(calls.find(c=>c.url.endsWith('/marker')).options.json.text,'开始备份');
  await click(w,'深度诊断');failed=true;await click(w,'开始短时分析');assert.match(w.text(),/已有分析器运行/);
  assert.equal(calls.filter(c=>c.url.endsWith('/profile')).at(-1).options.method,'POST');
});
test('late response from previous server is discarded and pending work aborts on unload',async t=>{
  let resolveOld,oldSignal;
  const {wrapper:w,state}=await fixture(t,{handler:(url,o,id)=>{
    if(url.endsWith('/status')&&id==='a'){oldSignal=o.signal;return new Promise(resolve=>resolveOld=resolve);}
    if(url.endsWith('/status')&&id==='b'){const s=status();s.latest.world.online=9;return s;}
  }});
  state.serverId='b';await flushPromises();await flushPromises();assert.equal(oldSignal.aborted,true);assert.match(w.text(),/在线 9/);
  resolveOld(status());await flushPromises();assert.match(w.text(),/在线 9/);
});
test('navigation changes feature without duplicate pages and cleans watchers',async()=>{
  const flags=reactive({read:false,write:true}),pages=new Map(),cleanup=[];
  registerPerformance({canFeature:id=>id==='performance:read'?flags.read:flags.write,page:p=>{assert.ok(!pages.has(p.id));pages.set(p.id,p);},removePage:id=>pages.delete(id),onDispose:f=>cleanup.push(f),navigation:{ensureGroup:()=> 'more',link(){}}});
  assert.equal(pages.get('performance').feature,'performance:capture');flags.read=true;await flushPromises();
  assert.equal(pages.get('performance').feature,'performance:read');cleanup.forEach(f=>f());
});

test('scheme A overview links use live records, packet rates and callback rows',async t=>{
  const record=incident(),now=Date.now();
  const {wrapper:w,calls}=await fixture(t,{handler:url=>{
    if(url.endsWith('/status')){const s=status();s.profile.rows=[{name:'LivePlugin / GameUpdate',calls:20,totalMs:123,maxMs:18}];return s;}
    if(url.includes('/history'))return {samples:Array.from({length:600},(_,i)=>sample(i+1,now-(599-i)*1000))};
    if(url.endsWith('/events'))return {events:[{...record,count:2}]};
  }});
  assert.match(w.find('.perf-metrics').text(),/38.0/);assert.match(w.find('.perf-bottom-grid').text(),/LivePlugin \/ GameUpdate/);
  assert.match(w.find('.perf-packet-row').text(),/8.0 KiB\/s/);
  const points=()=>w.find('.perf-main-trend .perf-plot-line').attributes('points').split(' ').length;
  assert.equal(points(),301);await w.find('select[aria-label="时间范围"]').setValue('10');assert.equal(points(),600);
  await w.find('.perf-incident-preview').trigger('click');await flushPromises();assert.match(w.text(),/开始备份/);
  assert.ok(calls.some(c=>c.url.includes('/event?id='+record.id)));
});

test('idle and unavailable collectors show missing timing without fabricating zero or RTT',async t=>{
  for(const idle of [true,false]){
    const {wrapper:w}=await fixture(t,{handler:url=>{
      if(url.endsWith('/status')){const s=status();s.updateTimingAvailable=!idle?false:true;s.latest.state=idle?'idle':'running';s.latest.update.count=0;s.latest.update.max=0;s.latest.connections=[{id:1,rttMs:null}];return s;}
      if(url.includes('/history')){const s=sample();s.state=idle?'idle':'running';s.update.count=0;s.update.max=0;return {samples:[s]};}
    }});
    assert.match(w.findAll('.perf-metric')[0].find('strong').text(),/—/);
    assert.match(w.findAll('.perf-metric')[1].find('strong').text(),/—/);
    assert.match(w.findAll('.perf-metric')[3].find('strong').text(),/—/);
    assert.equal(w.find('.perf-main-trend .perf-plot-line').exists(),false);
    assert.match(w.find('.perf-main-trend').text(),/暂无可用采样/);
  }
});

test('trends preserve invalid tail timestamps and split metric, sequence and time gaps',async t=>{
  const base=Date.now()-120000;
  const points=[
    {sequence:1,time:base,value:1},{sequence:2,time:base+1000,value:2},
    {sequence:3,time:base+2000,value:null},
    {sequence:4,time:base+3000,value:3},{sequence:5,time:base+4000,value:4},
    {sequence:7,time:base+5000,value:5},{sequence:8,time:base+6000,value:6},
    {sequence:9,time:base+10000,value:7},{sequence:10,time:base+11000,value:8},
    {sequence:11,time:base+12000,value:9},
    {sequence:12,time:base+13000,value:null},
  ];
  const w=mount(Trend,{props:{samples:points,field:s=>s.value,title:'Gap regression',unit:'ms'}});t.after(()=>w.unmount());
  assert.deepEqual(w.findAll('.perf-plot-line').map(line=>line.attributes('points').split(' ').length),[2,2,2,3]);
  assert.equal(w.findAll('.perf-plot-area').length,4,'fills split along the same gaps');
  assert.equal(w.findAll('.perf-axis-x span').at(-1).text(),new Date(base+13000).toLocaleTimeString(),'invalid tail remains in time domain');
  await w.find('.perf-plot').trigger('keydown',{key:'End'});assert.match(w.find('.perf-plot-tooltip').text(),/此采样无有效数值/);
  await w.find('.perf-plot').trigger('keydown',{key:'Home'});await w.find('.perf-plot').trigger('keydown',{key:'ArrowRight'});await w.find('.perf-plot').trigger('keydown',{key:'ArrowRight'});assert.match(w.find('.perf-plot-tooltip').text(),/此采样无有效数值/);
  const plot=w.find('.perf-plot');plot.element.getBoundingClientRect=()=>({left:0,width:1000});
  await plot.trigger('pointermove',{clientX:12+8000/13000*976});assert.equal(w.find('.perf-plot-tooltip').exists(),false,'hover in a sampling pause must not borrow a remote value');
  await w.setProps({samples:[{time:base,value:null},{time:base+1000,value:null}]});
  assert.equal(w.findAll('.perf-axis-x span').at(-1).text(),new Date(base+1000).toLocaleTimeString());assert.equal(w.findAll('.perf-plot-line').length,0);assert.match(w.text(),/暂无可用采样/);
  await w.setProps({samples:[{time:base,value:3},{time:base+1000,value:null},{time:base+2000,value:5}]});
  assert.equal(w.findAll('.perf-plot-line').length,0);assert.equal(w.findAll('.perf-plot-single').length,2,'isolated valid samples remain visible');
});

test('range totals change with selected history while quantiles keep explicit latest-sample scope',async t=>{
  const now=Date.now(),history=[sample(1,now-180000),sample(2,now-1000),sample(3,now)];
  for(const s of history){s.update.overBudget=0;s.update.excessMs=0;s.update.max=3;}
  history[0].update.max=180;history[0].update.overBudget=6;history[0].update.excessMs=150;
  history[2].update.p95=2;history[2].update.p99=3;history[2].windowSeconds=1.2;
  const {wrapper:w}=await fixture(t,{handler:url=>url.endsWith('/status')?{...status(),latest:history[2]}:url.includes('/history')?{samples:history}:undefined});
  assert.match(w.find('.perf-latest-summary').text(),/最新采样 · 1.2 秒/);assert.match(w.find('.perf-latest-summary').text(),/P95\s*2.0 ms/);
  assert.match(w.find('.perf-window-summary').text(),/超预算\s*6 次/);assert.match(w.find('.perf-window-summary').text(),/150.0 ms/);
  await w.find('select[aria-label="时间范围"]').setValue('2');assert.match(w.find('.perf-window-summary').text(),/超预算\s*0 次/);assert.match(w.find('.perf-window-summary').text(),/累计超出\s*0.0 ms/);assert.match(w.find('.perf-latest-summary').text(),/P95\s*2.0 ms/);
  await w.find('select[aria-label="时间范围"]').setValue('10');assert.match(w.find('.perf-window-summary').text(),/超预算\s*6 次/);
});
