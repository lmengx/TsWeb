import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { apply } from '../index.js';
import { WorldInfoService, validateSpawn } from '../service.js';
import { businessAuth } from '../../accounts/test/business-auth.mjs';
const requestBody = () => ({ worldToken:'world:1',requestId:'13b5938f-e22b-4199-a105-9cba00361311',npcId:22,count:1,target:'coordinates',x:100,y:200 });
test('NPC spawning validates explicit coordinates and player session identities before contacting a server', () => {
  assert.deepEqual(validateSpawn(requestBody()),requestBody());
  const player = {...requestBody(),target:'player',playerId:0,playerToken:'a'.repeat(32)};
  assert.equal(validateSpawn(player).playerId,0);
  assert.equal(Object.hasOwn(validateSpawn(player),'x'),false);
  for(const patch of [{worldToken:''},{requestId:'abc'},{npcId:0},{npcId:1.1},{count:0},{count:21},{count:'1'},{x:NaN},{y:-1},{x:2.5},{target:'all'},{target:'player',playerId:0,playerToken:'old'}])
    assert.throws(()=>validateSpawn({...requestBody(),...patch}),{status:400});
});
test('NPC endpoints enforce authentication, module and server scope, and forward only validated parameters',async t=>{
  const app=express();app.use(express.json());const calls=[],dispose=[];
  const context={worldToken:'world:1',spawn:{x:100,y:200},world:{width:4200,height:1200},npcs:[{id:22,name:'向导'}],players:[]};
  const ctx={webServer:{app},auth:businessAuth({authenticateToken:async token=>{if(token==='invalid')throw Error();return {username:token,usergroup:'subadmin',permissionVersion:2,serverId:'one',serverPermissions:{one:token==='allowed'?['world-info.manage']:[]}};},canAccessServer:(user,id)=>user.serverId===id}),servers:{getRaw:id=>({id})},tshock:{fetchFor:async(...args)=>{calls.push(args);return {ok:true,status:200,data:context};},postFor:async(...args)=>{calls.push(args);return {ok:true,status:200,data:{requestId:args[2].requestId,spawned:1,npcIds:[42]}};}},on:(event,fn)=>dispose.push(fn)};
  apply(ctx);const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>new Promise(r=>server.close(r)));
  const request=(token,operation='npcs',id='one',body=requestBody())=>fetch(`http://127.0.0.1:${server.address().port}/api/world-info/${operation}`,{method:operation==='spawn'?'POST':'GET',headers:{authorization:`Bearer ${token}`,'x-server-id':id,'content-type':'application/json'},...(operation==='spawn'?{body:JSON.stringify(body)}:{})});
  for(const operation of ['npcs','spawn']){
    assert.equal((await request('invalid',operation)).status,401);
    assert.equal((await request('denied',operation)).status,403);
    assert.equal((await request('allowed',operation,'two')).status,403);
  }
  assert.equal(calls.length,0);
  assert.deepEqual(await(await request('allowed')).json(),context);
  assert.equal((await request('allowed','spawn','one',{...requestBody(),y:-1})).status,400);
  const result=await(await request('allowed','spawn')).json();assert.equal(result.spawned,1);
  assert.equal(calls.at(-1)[1],'/data/world-info/spawn');assert.deepEqual(calls.at(-1)[2],requestBody());
  dispose.forEach(fn=>fn());assert.equal((await request('allowed')).status,503);
});
test('ambiguous NPC writes never retry and reject incomplete receipts and stale sessions',async()=>{
 let calls=0,reply={ok:false,status:409,data:{error:'玩家已离线'}};
 const svc=new WorldInfoService({servers:{getRaw:()=>({})},tshock:{postFor:async()=>{calls++;return reply;}}});
 await assert.rejects(svc.npc('one','spawn',requestBody()),{status:409});
 assert.equal(calls,1);
 reply={ok:true,data:{requestId:requestBody().requestId,spawned:2,npcIds:[1,2]}};
 await assert.rejects(svc.npc('one','spawn',requestBody()),{status:502});
 reply={ok:true,data:{requestId:'other',spawned:1,npcIds:[1]}};
 await assert.rejects(svc.npc('one','spawn',requestBody()),{status:502});
});
