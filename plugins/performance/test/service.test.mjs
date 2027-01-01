import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { PerformanceService, parameters } from '../service.js';
import { apply } from '../index.js';
import contract from '../access.js';
import { AccessControl } from '../../accounts/access-control.js';
import { mergeSamples, curve, bytes, rate } from '../ui/model.js';
import { report } from './fixtures/data.js';

test('diagnostic inputs bound time, IDs and text; no arbitrary endpoint forwarding', () => {
  assert.deepEqual(parameters('history', {}), { after: 0 });
  assert.deepEqual(parameters('profile', { stop: true }), { stop: 'true' });
  assert.deepEqual(parameters('report', { seconds: '300' }), { seconds: 300 });
  for (const seconds of [-1,0,601,1.5,'bad']) assert.throws(()=>parameters('report',{seconds}),{status:400});
  for (const [op, value] of [['history',{after:-1}],['history',{after:'x'}],['event',{id:'../secret'}],['profile',{seconds:121}],['profile',{seconds:1.5}],['marker',{text:''}],['capture',{label:'x'.repeat(161)}]])
    assert.throws(() => parameters(op, value), { status: 400 });
});
test('increments merge monotonically and null latency is not rendered as zero', () => {
  const list = mergeSamples([{sequence:2,time:2000}], [{sequence:1,time:1000},{sequence:2,time:2000},{sequence:3,time:3000}]);
  assert.deepEqual(list.map(x=>x.sequence), [1,2,3]);
  assert.equal(bytes(null), '—'); assert.equal(rate({inBytes:100},'inBytes',2),50);
  assert.equal(curve([],()=>0).path,''); assert.ok(!curve(list,x=>x.sequence).path.includes('NaN'));
  assert.equal(mergeSamples([], Array.from({length:700},(_,i)=>({sequence:i,time:i}))).length,600);
});
test('proxy resolves explicit server, validates response, labels transport and excludes credentials', async () => {
  const calls=[];
  const service=new PerformanceService({ servers:{getRaw:id=>id==='a'?{id,token:'private'}:null}, tshock:{fetchFor:async(...args)=>{calls.push(args);return {ok:true,status:200,data:{schema:1,capabilities:[]}};}} });
  const data=await service.call('a','status',{});
  assert.equal(calls[0][1],'/data/performance/status'); assert.equal(data.transport.source,'cordis-game-rest');
  assert.ok(data.transport.backendRoundTripMs>=0); assert.ok(!JSON.stringify(data).includes('private'));
  await assert.rejects(service.call('b','status',{}), {status:404});
  await assert.rejects(service.call('a','arbitrary',{}), {status:404});
  service.dispose(); await assert.rejects(service.call('a','status',{}), {status:503});
});
test('upstream faults, malformed history and expired caller never become success', async () => {
  let data={status:'403'}, delay;
  const service=new PerformanceService({servers:{getRaw:()=>({})},tshock:{fetchFor:async()=>{await delay;return {ok:true,status:200,data}}}});
  await assert.rejects(service.call('a','status',{}), /令牌缺少/);
  data={samples:'bad'}; await assert.rejects(service.call('a','history',{}), {status:502});
  data={status:'504',error:'主线程未响应'}; await assert.rejects(service.call('a','probe',{}), {status:504});
  const c=new AbortController(); c.abort(); await assert.rejects(service.call('a','status',{},c.signal), {name:'AbortError'});
  delay=new Promise(resolve=>setTimeout(resolve,20)); const call=service.call('a','status',{}); service.dispose(); await assert.rejects(call,{status:503});
});
test('diagnostic report is fetched as one scoped request and rejects old or oversized formats',async()=>{
  const calls=[];let data=report();
  const service=new PerformanceService({servers:{getRaw:id=>({id,token:'DO_NOT_EXPORT'})},tshock:{fetchFor:async(...args)=>{calls.push(args);return {ok:true,status:200,data};}}});
  const result=await service.call('a','report',{seconds:'300'});
  assert.equal(calls.length,1);assert.equal(calls[0][1],'/data/performance/report');assert.deepEqual(calls[0][2],{seconds:300});
  assert.equal(result.format,'tsweb-performance-report');assert.ok(!JSON.stringify(result).includes('DO_NOT_EXPORT'));
  data={schema:1};await assert.rejects(service.call('a','report',{}),{status:502});
  data={...report(),rawFrames:Array(8193).fill({})};await assert.rejects(service.call('a','report',{}),{status:502});
});
test('all HTTP routes enforce module rights and server scope before touching game server', async t => {
  const app=express();app.use(express.json()); let calls=0;
  const users={read:{username:'reader',usergroup:'subadmin',serverId:'a',serverPermissions:{a:['performance.read']}},write:{username:'writer',usergroup:'subadmin',serverId:'a',serverPermissions:{a:['performance.capture']}},none:{username:'none',usergroup:'subadmin',serverId:'a',serverPermissions:{a:[]}}};
  const auth={authenticateToken:async token=>users[token],canAccessServer:(u,id)=>u.serverId===id};auth.access=new AccessControl(auth);
  const handlers=[];
  apply({webServer:{app},auth,servers:{getRaw:id=>({id})},tshock:{
    fetchFor:async(_server,url)=>{calls++;return {ok:true,status:200,data:url.endsWith('/report')?report():{schema:1,capabilities:[]}}},
    postFor:async()=>{calls++;return {ok:true,status:200,data:{ok:true}}},
  },on:(event,fn)=>handlers.push(fn)});
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>{handlers.forEach(f=>f());server.close();});
  const request=(token,path,method='GET',id='a',body={})=>fetch(`http://127.0.0.1:${server.address().port}/api/performance/${path}`,{method,headers:{authorization:`Bearer ${token}`,'x-server-id':id,'content-type':'application/json'},...(method==='GET'?{}:{body:JSON.stringify(body)})});
  assert.equal((await request('read','status')).status,200);
  assert.equal((await request('read','report?seconds=300')).status,200);
  const before=calls;
  assert.equal((await request('read','capture','POST')).status,403);
  assert.equal((await request('read','status','GET','b')).status,403);
  assert.equal((await request('none','status')).status,403);assert.equal(calls,before);
  assert.equal((await request('none','report')).status,403);
  assert.equal((await request('read','report','GET','b')).status,403);assert.equal(calls,before);
  assert.equal((await request('write','status')).status,200);
  assert.equal((await request('write','capture','POST')).status,200);
  assert.equal(contract.modules.length,2);
});
