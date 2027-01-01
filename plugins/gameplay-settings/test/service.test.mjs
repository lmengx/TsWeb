import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { apply as accounts } from '../../accounts/index.js';
import { apply } from '../index.js';
import { GameplayService, validateConfig, validateOperation, validateTeamAssignment } from '../service.js';
const config = () => ({ deathMode:'mediumcore', pvpMode:'randomTeams', resetRandomTeamsOnWorldChange:true, mediumcoreDrops:{enabled:false,inventory:{range:1,keep:1},equipment:{range:0,keep:0}},hardcoreAccountDeath:false,enabledTeams:[1,2,3,4,5],spectatorAdmins:[],allowPlayerTeamSwitch:false,teamSwitchCooldownEnabled:false,teamSwitchCooldownMinutes:60 });
const operation = () => ({operationId:'test-operation-id-123',expectedRevision:5,expectedWorldId:'0'});
test('strict configs and operation metadata validated before upstream', () => {
  assert.deepEqual(validateConfig(config()), config());
  for (const patch of [{hardcoreAccountDeath:'true'}, {hardcoreAccountDeath:null}, {hardcoreAccountDeath:1}, {deathMode:'softcore'}, {pvpMode:'true'}, {resetRandomTeamsOnWorldChange:'true'}, {extra:true}])
    assert.throws(()=>validateConfig({...config(),...patch}), {status:400});
  for (const patch of [{allowPlayerTeamSwitch:1},{teamSwitchCooldownEnabled:'true'},{teamSwitchCooldownMinutes:0},{teamSwitchCooldownMinutes:10081},{teamSwitchCooldownMinutes:1.5}])
    assert.throws(()=>validateConfig({...config(),...patch}), {status:400});
  const older = config(); delete older.allowPlayerTeamSwitch; delete older.teamSwitchCooldownEnabled; delete older.teamSwitchCooldownMinutes;
  assert.deepEqual(validateConfig(older), config());
  for (const enabledTeams of [[],[1],[1,1],[0,2],[2,6],['1',2],null])
    assert.throws(()=>validateConfig({...config(),enabledTeams}), {status:400});
  assert.deepEqual(validateConfig({...config(),enabledTeams:[5,2]}).enabledTeams,[2,5]);
  assert.deepEqual(validateConfig({...config(),spectatorAdmins:[42,7]}).spectatorAdmins,[7,42]);
  for (const spectatorAdmins of [null,[0],[1.2],[-2],[1,1],Array(1025).fill(1)])
    assert.throws(()=>validateConfig({...config(),spectatorAdmins}), {status:400});
  const legacy = config(); delete legacy.spectatorAdmins;
  assert.deepEqual(validateConfig(legacy).spectatorAdmins,[]);
  for (const patch of [{operationId:'bad'}, {expectedRevision:-1}, {expectedRevision:1.5}, {expectedWorldId:null}, {expectedWorldId:'abc'}])
    assert.throws(()=>validateOperation({...operation(),...patch}), {status:400});
  assert.equal(validateOperation(operation()).expectedWorldId,'0');
  assert.deepEqual(validateTeamAssignment({...operation(),accountId:12,team:4}),{...operation(),accountId:12,team:4});
  for(const patch of [{accountId:0},{accountId:1.5},{team:0},{team:6}])
    assert.throws(()=>validateTeamAssignment({...operation(),accountId:1,team:2,...patch}),{status:400});
});

test('retention accepts zero and rejects fractional, excessive, missing and unknown fields', () => {
  for (const [key,max] of [['inventory',50],['equipment',10]]) {
    for (const pair of [{range:0,keep:0},{range:max,keep:0},{range:max,keep:max}]) {
      const c=config();c.mediumcoreDrops[key]=pair;assert.deepEqual(validateConfig(c),c);
    }
    for (const pair of [{range:-1,keep:0},{range:max+1,keep:0},{range:1,keep:2},{range:1,keep:-1},
      {range:1.5,keep:0},{range:1,keep:0.5},{range:'1',keep:0},{range:1},{range:1,keep:0,extra:true},null]) {
      const c=config();c.mediumcoreDrops[key]=pair;assert.throws(()=>validateConfig(c),{status:400});
    }
  }
  for(const rules of [null,[],{}, {...config().mediumcoreDrops,extra:{range:0,keep:0}}])
    assert.throws(()=>validateConfig({...config(),mediumcoreDrops:rules}),{status:400});
  for(const enabled of [null,0,1,'true',undefined])
    assert.throws(()=>validateConfig({...config(),mediumcoreDrops:{...config().mediumcoreDrops,enabled}}),{status:400});
  assert.throws(()=>validateConfig({...config(),mediumcoreDrops:{inventory:{range:1,drop:0},armor:{range:0,drop:0},accessories:{range:0,drop:0}}}),{status:400});
  const legacy=config();delete legacy.mediumcoreDrops;
  assert.deepEqual(validateConfig(legacy).mediumcoreDrops,config().mediumcoreDrops);
});
test('upstream error, missing DLL, game permissions, timeout, abort and disposal', async () => {
  const ctx={servers:{getRaw:id=>id==='a'?{id}:null},tshock:{}};
  const service=new GameplayService(ctx);
  for(const [response,status] of [
    [{ok:true,data:{status:'409',error:'版本冲突'}},409],
    [{ok:true,data:{status:'500',error:'写盘失败'}},502],
    [{ok:false,status:404},501], [{ok:true,data:{status:'403'}},502]
  ]) {ctx.tshock.fetchFor=async()=>response;await assert.rejects(service.call('a','config'),{status});}
  ctx.tshock.fetchFor=async()=>({ok:true,data:{status:'404',error:'操作不存在'}});
  await assert.rejects(service.call('a','operation'),{status:404});
  await assert.rejects(service.call('','config'),{status:400});
  await assert.rejects(service.call('missing','config'),{status:404});
  ctx.tshock.fetchFor=async()=>{throw new Error('timeout');};
  await assert.rejects(service.call('a','config'),/timeout/);
  const c=new AbortController();c.abort();await assert.rejects(service.call('a','config',{},c.signal),{name:'AbortError'});
  service.disposed=true;await assert.rejects(service.call('a','config'),{status:503});
});

test('manual assignment forwards revision, account and team to the game server',async()=>{
  const calls=[],ctx={servers:{getRaw:id=>id==='a'?{id}:null},tshock:{fetchFor:async(server,endpoint,params)=>{calls.push({server,endpoint,params});return {ok:true,data:{status:'200'}};}}};
  const service=new GameplayService(ctx),body={...operation(),accountId:42,team:3};
  await service.assign('a',body,'admin');
  assert.equal(calls[0].endpoint,'/data/gameplay-settings/teams/assign');
  assert.deepEqual(calls[0].params,{...body,actor:'admin'});
  assert.throws(()=>service.assign('a',{...body,team:6},'admin'),{status:400});
});
test('HTTP module permission, default subadmin scope, custom grant, revocation and exact upstream', async t => {
  const dir = await fs.mkdtemp(path.resolve('tmp/gameplay-settings-auth-'));
  const ctx = new Context(), app = express().use(express.json());
  ctx.webServer = { app }; ctx.paths = { dataOf: name => path.join(dir, name) };
  ctx.terminal = { register() {} }; ctx.logger = { info() {}, warn() {}, error() {} };
  await accounts(ctx);
  ctx.servers = { list: async () => [{ id: 'a' }, { id: 'b' }], getRaw: id => ['a', 'b'].includes(id) ? { id } : null };
  ctx.auth.serverExists = id => !!ctx.servers.getRaw(id);
  const calls = [];
  ctx.tshock = { async fetchFor(server, endpoint, params) {
    calls.push({ id: server.id, endpoint, params });
    return { ok: true, status: 200, data: { status: '200', config: config() } };
  } };
  apply(ctx);
  const http = app.listen(0, '127.0.0.1'); await new Promise(resolve => http.once('listening', resolve));
  t.after(async () => {
    http.closeAllConnections(); await new Promise(resolve => http.close(resolve));
    await ctx.fiber.dispose(); await fs.rm(dir, { recursive: true, force: true });
  });
  await ctx.auth.createAccount('limited', 'test-password', 'subadmin', { serverId: 'b', serverPermissions: { b: ['gameplay-settings.manage'] } });
  await ctx.auth.createAccount('custom', 'test-password', 'subadmin', { serverId: 'b', serverPermissions: { b: [] } });
  const tokens = Object.fromEntries(await Promise.all(['limited', 'custom'].map(async name => [name, await ctx.auth.issueToken(await ctx.auth.getAccount(name))])));
  async function request(user, server = 'b', action = 'config', body) {
    const response = await fetch(`http://127.0.0.1:${http.address().port}/api/gameplay-settings/${action}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'x-server-id': server, ...(user ? { Authorization: 'Bearer ' + tokens[user] } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  }
  assert.equal((await request(null)).status, 401);
  assert.equal((await request('custom')).status, 403);
  assert.equal((await request('limited', 'a')).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await request('limited')).status, 200);
  assert.equal((await request('limited', 'b', 'config', { ...operation(), config: config() })).status, 200);
  assert.deepEqual(calls.at(-1), { id: 'b', endpoint: '/data/gameplay-settings/config/set', params: { ...operation(), config: JSON.stringify(config()), actor: 'limited' } });
  assert.equal((await request('limited', 'b', 'teams/reset', operation())).status, 200);
  assert.equal(calls.at(-1).endpoint, '/data/gameplay-settings/teams/reset');
  assert.equal((await request('limited', 'b', 'teams/reset', {})).status, 400);
  assert.equal((await request('limited', 'b', 'operations/' + operation().operationId)).status, 200);
  assert.equal(calls.at(-1).endpoint, '/data/gameplay-settings/operation');
  assert.equal((await request('limited', 'b', 'operations/invalid')).status, 400);
  await ctx.auth.updateRole('custom', 'subadmin', 'b', { serverPermissions: { b: ['gameplay-settings.manage'] } });
  assert.equal((await request('custom')).status, 200);
  assert.equal(ctx.auth.access.context(await ctx.auth.authenticateToken(tokens.custom), 'b').features['gameplay-settings:manage'], true);
  await ctx.auth.updateRole('custom', 'subadmin', 'b', { serverPermissions: { b: [] } });
  assert.equal((await request('custom')).status, 403);
});

test('minute cooldown boundaries and legacy hour conversion preserve duration', () => {
 for (const minutes of [1,5,15,59,60,10080]) assert.equal(validateConfig({...config(),teamSwitchCooldownMinutes:minutes}).teamSwitchCooldownMinutes,minutes);
 for (const minutes of [0,-1,10081,1.5,'5',null]) assert.throws(()=>validateConfig({...config(),teamSwitchCooldownMinutes:minutes}),{status:400});
 const old=config();delete old.teamSwitchCooldownMinutes;old.teamSwitchCooldownHours=3;
 const normalized=validateConfig(old);assert.equal(normalized.teamSwitchCooldownMinutes,180);assert.equal(Object.hasOwn(normalized,'teamSwitchCooldownHours'),false);
 assert.throws(()=>validateConfig({...old,teamSwitchCooldownMinutes:3}),{status:400});
 assert.equal(validateConfig({...old,teamSwitchCooldownMinutes:180}).teamSwitchCooldownMinutes,180);
});
