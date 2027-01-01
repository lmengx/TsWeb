import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises'
import path from 'node:path'
import { publicEncrypt, constants } from 'node:crypto'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import bcrypt from 'bcryptjs'
import { apply as applyAccounts } from '../../accounts/index.js'
import { apply } from '../index.js'
import { CapabilityRegistry } from '../../qq-serve/bind/adapters/registry.js'
import sharp from 'sharp'
import { OnlineStatsService } from '../../online-stats/index.js'

async function fixture(t, withQq = true, onlineProvider = null) {
  await mkdir('tmp', { recursive: true })
  const dir = await mkdtemp(path.resolve('tmp/vote-http-'))
  const ctx = new Context(), app = express()
  app.use(express.json({ limit: '8mb' }))
  ctx.webServer = { app }; ctx.provide('paths', { dataOf: n => path.join(dir, n) })
  ctx.logger = { info() {}, warn() {}, error() {} }
  ctx.terminal = { register() {} }
  await applyAccounts(ctx)
  const record = { username: 'Alice', qq: '123456', passwordHash: await bcrypt.hash('player-pass', 4), boundAt: '2026-10-17' }
  let enabled = true
  const find = value => enabled && ['alice', '123456'].includes(String(value).toLowerCase()) ? { ...record } : null
  const registry = new CapabilityRegistry()
  if (withQq) {
    ctx.provide('qqBind', { ready: Promise.resolve(), resolve: find, nicknameMap: async () => ({ '123456': '昵称' }), registerCapability: registry.register.bind(registry) })
    ctx.auth.registerIdentityProvider({ find, verify: (password, hash) => bcrypt.compare(password, hash) })
  }
  ctx.provide('onlineStats', onlineProvider || { getAllPlaytime: async () => ({ stats: { Alice: 3600 } }) })
  const dispose = await apply(ctx)
  for (const [name, role] of [['root', 'superadmin'], ['limited', 'subadmin']]) await ctx.auth.createAccount(name, 'panel-pass', role)
  const tokens = Object.fromEntries(await Promise.all(['root', 'limited'].map(async n => [n, await ctx.auth.issueToken(await ctx.auth.getAccount(n))])))
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  t.after(async () => { await dispose(); await new Promise(resolve => server.close(resolve)); await ctx.fiber.dispose(); await rm(dir, { recursive: true, force: true }) })
  const req = async (url, { user, cookie, body, method = body === undefined ? 'GET' : 'POST', headers = {} } = {}) => {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${tokens[user]}` } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
    const type = response.headers.get('content-type') || ''
    return { status: response.status, data: type.includes('json') ? await response.json() : await response.text(), cookie: response.headers.get('set-cookie') }
  }
  const login = async () => {
    const { data: key } = await req('/api/vote/player/key')
    const encryptedPassword = publicEncrypt({ key: key.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from('player-pass')).toString('base64')
    return req('/api/vote/player/login', { body: { keyId: key.keyId, account: '123456', encryptedPassword } })
  }
  return { ctx, req, login, record, registry, unbind: () => { enabled = false } }
}

function availablePlaytime(t, servers) {
  const ctx=new Context(), service=new OnlineStatsService(ctx);
  service.servers={list:async()=>servers.map(({id,enabled})=>({id,name:id,enabled})),getRaw:id=>({...servers.find(server=>server.id===id),token:'isolated-fixture-token'})};
  service.tshock={fetchFor:async(server,url)=>{assert.equal(url,'/data/online/all-stat');const state=servers.find(item=>item.id===server.id);if(state.offline)throw Error('isolated server offline');return {ok:true,data:{stats:state.stats||{}}}}};
  t.after(()=>ctx.fiber.dispose());
  return service;
}

test('partial server outages use successful-server totals for web and QQ voting without repricing older votes',async t=>{
  const servers=[{id:'online-a',stats:{Alice:1800}},{id:'online-b',stats:{Alice:1200}},{id:'offline',offline:true}];
  const online=availablePlaytime(t,servers),{ctx,req,login,registry}=await fixture(t,true,{getAllPlaytime:()=>online.getAllPlaytime()});
  const aggregate=await online.getAllPlaytime();assert.equal(aggregate.stats.Alice,3000);assert.equal(aggregate.perServer.length,2);assert.equal(aggregate.errors.length,1);
  const created=await req('/api/vote/rounds',{user:'root',body:{title:'按可用服计权',options:['A','B'],maxVotesPerUser:2,weightRules:[{field:'playtime_hours',op:'>=',threshold:50,weight:.5}]}});
  const round=created.data.round,cookie=(await login()).cookie.split(';')[0];
  const mine=(await req('/api/vote/rounds/mine',{cookie})).data.rounds.find(r=>r.id===round.id).my;
  assert.equal(mine.weight,1.5);assert.equal(mine.playtimeHours,50);assert.equal(mine.weightError,undefined);
  const first=await req(`/api/vote/rounds/${round.id}/cast`,{cookie,body:{optionId:round.options[0].id}});assert.equal(first.status,200);assert.equal(first.data.vote.weight,1.5);
  servers[1].offline=true;
  const second=await registry.invoke('vote.cast',{principal:{qq:'123456'},params:{option:'2'}});assert.equal(second.weight,1);assert.equal(second.round.my.votesLeft,0);
  assert.deepEqual((await ctx.vote.store.read()).votes.map(v=>v.weight),[1.5,1]);
});

test('a successful remaining server with no player record allows a base-weight vote',async t=>{
  const online=availablePlaytime(t,[{id:'online-empty',stats:{}},{id:'offline',offline:true}]);
  const {req,login}=await fixture(t,true,{getAllPlaytime:()=>online.getAllPlaytime()});
  const created=await req('/api/vote/rounds',{user:'root',body:{title:'可用服无该玩家记录',options:['A'],weightRules:[{field:'playtime_hours',op:'>=',threshold:50,weight:.5}]}});
  const cookie=(await login()).cookie.split(';')[0],round=created.data.round;
  const mine=(await req('/api/vote/rounds/mine',{cookie})).data.rounds[0].my;assert.equal(mine.weight,1);assert.equal(mine.playtimeHours,0);assert.equal(mine.weightError,undefined);
  const cast=await req(`/api/vote/rounds/${round.id}/cast`,{cookie,body:{optionId:round.options[0].id}});assert.equal(cast.status,200);assert.equal(cast.data.vote.weight,1);
});

test('all-server failure still reports unavailable data and preserves quota; unweighted rounds remain available',async t=>{
  const online=availablePlaytime(t,[{id:'offline-a',offline:true},{id:'offline-b',offline:true}]);
  const {ctx,req,login}=await fixture(t,true,{getAllPlaytime:()=>online.getAllPlaytime()});
  const round=(await req('/api/vote/rounds',{user:'root',body:{title:'全部不可用',options:['A'],weightRules:[{field:'playtime_hours',op:'>=',threshold:50,weight:.5}]}})).data.round;
  const cookie=(await login()).cookie.split(';')[0],before=await readFile(ctx.vote.store.file);
  const mine=(await req('/api/vote/rounds/mine',{cookie})).data.rounds[0].my;assert.equal(mine.weight,null);assert.equal(mine.votesLeft,1);assert.match(mine.weightError,/连接游戏服失败/);
  const cast=await req(`/api/vote/rounds/${round.id}/cast`,{cookie,body:{optionId:round.options[0].id}});assert.equal(cast.status,502);assert.deepEqual(await readFile(ctx.vote.store.file),before);
  const unweighted=(await req('/api/vote/rounds',{user:'root',body:{title:'不依赖时长',options:['A']}})).data.round;
  assert.equal((await req(`/api/vote/rounds/${unweighted.id}/cast`,{cookie,body:{optionId:unweighted.options[0].id}})).status,200);
});

test('vote-owned styles have protected routes, revision conflicts, saved persistence and optional engine previews', async t => {
  const { req, ctx } = await fixture(t)
  assert.equal((await req('/api/vote/admin/rendering')).status, 401)
  assert.equal((await req('/api/vote/admin/rendering', { user: 'limited' })).status, 403)
  const state = (await req('/api/vote/admin/rendering', { user: 'root' })).data
  assert.equal(state.engine.loaded, false)
  const config = { ...state.config, theme: 'cream', optionsPerPage: 6 }
  assert.equal((await req('/api/vote/admin/rendering', { user: 'root', body: { config, revision: state.revision } })).status, 200)
  assert.equal((await req('/api/vote/admin/rendering', { user: 'root', body: { config, revision: state.revision } })).status, 409)
  assert.equal((await req('/api/vote/admin/rendering', { user: 'root' })).data.config.theme, 'cream')
  assert.equal((await req('/api/vote/admin/rendering/preview', { user: 'root', body: { config } })).status, 409)
  const engine = await import('../../qq-render/index.js')
  const fork = ctx.plugin(engine); await fork.await(); await ctx.qqRenderer.ready
  const template = ctx.qqRenderer.templates.get('vote/results')
  const build = template.build, rendered = []
  t.mock.method(template, 'build', (...args) => { rendered.push(args[0]); return build(...args) })
  const preview = await req('/api/vote/admin/rendering/preview', { user: 'root', body: { config, scenario: 'long' } })
  assert.equal(preview.status, 200); assert.equal(preview.data.pages, 8)
  assert.equal(rendered.at(-1).result.viewer, null, 'ordinary previews have no personal identity')
  assert.equal(rendered.at(-1).result.castOption, undefined)
  assert.match(preview.data.images[0], /^data:image\/png;base64,iVBOR/)
  for (const theme of ['mist', 'space', 'cream', 'pixel']) for (const scenario of ['voted', 'proposed']) {
    const sample = await req('/api/vote/admin/rendering/preview', { user: 'root', body: { config: { ...config, theme }, scenario } })
    assert.equal(sample.status, 200); assert.equal(sample.data.sample, true); assert.equal(sample.data.pages, 1)
    const feedback = rendered.at(-1)
    assert.deepEqual(feedback.result.viewer, { name: '示例玩家', bound: true })
    assert.equal(feedback.theme, theme)
    if (scenario === 'voted') {
      assert.equal(feedback.action, 'cast')
      assert.deepEqual(feedback.result.castOption, { id: 'sample-1', text: '专家开荒', index: 2 })
      assert.deepEqual(feedback.result.round.my.votedOptions, ['sample-1'])
    } else {
      assert.equal(feedback.action, 'propose')
      assert.equal(feedback.result.option.text, '大师挑战')
      assert.equal(feedback.result.castOption, undefined)
    }
  }
  assert.equal((await req('/api/vote/rounds')).data.rounds.length, 0, 'feedback previews never create rounds or votes')
  assert.equal((await req('/api/vote/admin/rendering/preview', { user: 'root', body: { config: { ...config, accent: 'bad' } } })).status, 400)
})

test('administrators can preview archived rounds with multiline descriptions while public lists keep them hidden', async t => {
  const { req, ctx } = await fixture(t)
  const created = await req('/api/vote/rounds', { user: 'root', body: { title: '归档预览', description: Array(120).fill('述').join('\n'), options: ['同意', '反对'] } })
  assert.equal(created.status, 200)
  const roundId = created.data.round.id
  assert.equal((await req(`/api/vote/rounds/${roundId}/archive`, { user: 'root', body: {} })).status, 200)
  assert.equal((await req('/api/vote/rounds')).data.rounds.length, 0)
  assert.equal((await req('/api/vote/admin/rounds', { user: 'root' })).data.rounds[0].archived, true)
  const engine = await import('../../qq-render/index.js')
  const fork = ctx.plugin(engine); await fork.await(); await ctx.qqRenderer.ready
  const config = (await req('/api/vote/admin/rendering', { user: 'root' })).data.config
  const body = { config, scenario: 'current', roundId }
  assert.equal((await req('/api/vote/admin/rendering/preview', { body })).status, 401)
  assert.equal((await req('/api/vote/admin/rendering/preview', { user: 'limited', body })).status, 403)
  const preview = await req('/api/vote/admin/rendering/preview', { user: 'root', body })
  assert.equal(preview.status, 200)
  assert.equal(preview.data.sample, false)
  assert.equal(preview.data.pages, 2)
  for (const image of preview.data.images) {
    const metadata = await sharp(Buffer.from(image.split(',')[1], 'base64')).metadata()
    assert.equal(metadata.width, 960); assert.ok(metadata.height <= 3600)
  }
  const missing = await req('/api/vote/admin/rendering/preview', { user: 'root', body: { ...body, roundId: 'missing-round' } })
  assert.equal(missing.status, 404); assert.equal(missing.data.error, '当前轮次不存在')
  assert.equal((await req('/api/vote/rounds')).data.rounds.length, 0)
})

test('current-round image previews retain public proposer names and strip anonymous identity before rendering', async t => {
  const { req, ctx, login } = await fixture(t)
  const created = await req('/api/vote/rounds', { user: 'root', body: { title: '提案预览', options: ['保留世界'], allowProposals: true, maxProposalsPerUser: 2 } })
  const roundId = created.data.round.id, signed = await login(), cookie = signed.cookie.split(';')[0]
  assert.equal((await req(`/api/vote/rounds/${roundId}/propose`, { cookie, body: { text: '公开提案' } })).status, 200)
  assert.equal((await req(`/api/vote/rounds/${roundId}/propose`, { cookie, body: { text: '匿名提案内容', anonymous: true } })).status, 200)
  const engine = await import('../../qq-render/index.js')
  const fork = ctx.plugin(engine); await fork.await(); await ctx.qqRenderer.ready
  const template = ctx.qqRenderer.templates.get('vote/results'), build = template.build, rendered = []
  t.mock.method(template, 'build', (...args) => { rendered.push(args[0]); return build(...args) })
  const config = (await req('/api/vote/admin/rendering', { user: 'root' })).data.config
  const response = await req('/api/vote/admin/rendering/preview', { user: 'root', body: { config, scenario: 'current', roundId } })
  assert.equal(response.status, 200)
  const round = rendered.at(-1).result.round
  assert.equal(round.options.find(o => o.text === '公开提案').proposer, 'Alice')
  const anonymous = round.options.find(o => o.text === '匿名提案内容')
  for (const key of ['proposer', 'proposerQq', 'proposerDisplay']) assert.equal(Object.hasOwn(anonymous, key), false)
  const svg = (await build(rendered.at(-1))).pages.join('')
  assert.match(svg, /提案人：Alice/); assert.match(svg, /匿名提案/)
  assert.doesNotMatch(svg, /data-stat=|data-voted="true"/)
  assert.equal((await req('/api/vote/admin/rounds', { user: 'root' })).data.rounds[0].options.length, 3, 'preview does not create extra proposals')
})

test('HTTP policy uses one global vote module across server selections and keeps players outside panel auth', async t => {
  const { ctx, req, login } = await fixture(t)
  assert.equal((await req('/api/vote/admin/rounds')).status, 401)
  assert.equal((await req('/api/vote/admin/rounds', { user: 'limited' })).status, 403)
  await assert.rejects(ctx.auth.updateRole('limited', 'subadmin', null, { serverPermissions: { a: ['vote.manage'] } }), /全局/)
  await ctx.auth.updateRole('limited', 'subadmin', null, { globalPermissions: ['vote.manage'] })
  assert.equal((await req('/api/vote/admin/rounds', { user: 'limited' })).status, 200)
  for (const serverId of ['a', 'b']) assert.equal((await req('/api/vote/admin/rounds', { user: 'limited', headers: { 'x-server-id': serverId } })).status, 200)
  const created = await req('/api/vote/rounds', { user: 'limited', body: { title: '测试', options: ['一', '二'], allowUnbound: false } })
  assert.equal(created.status, 200)
  assert.equal(created.data.round.allowUnbound, false)
  const id = created.data.round.id
  const signed = await login()
  assert.equal(signed.status, 200)
  assert.match(signed.cookie, /HttpOnly/); assert.match(signed.cookie, /SameSite=Strict/)
  const cookie = signed.cookie.split(';')[0]
  assert.equal((await req('/api/vote/admin/rounds', { cookie })).status, 401)
  assert.equal((await req('/api/vote/rounds/mine', { user: 'root' })).status, 401)
  const vote = await req(`/api/vote/rounds/${id}/cast`, { cookie, body: { optionId: created.data.round.options[0].id } })
  assert.equal(vote.status, 200)
  assert.equal((await req(`/api/vote/admin/rounds/${id}/detail`, { user: 'root' })).data.round.options[0].voters[0].nickname, '昵称')
  assert.equal((await req('/api/vote/player/logout', { cookie, body: {} })).status, 200)
  assert.equal((await req('/api/vote/player/me', { cookie })).status, 401)
})
test('player cookies reject cross origin mutations, password changes and unbinding immediately', async t => {
  const { req, login, record, unbind } = await fixture(t)
  const first = await login(), cookie = first.cookie.split(';')[0]
  assert.equal((await req('/api/vote/player/logout', { cookie, body: {}, headers: { Origin: 'https://other.example' } })).status, 403)
  assert.equal((await req('/api/vote/player/me', { cookie })).status, 200)
  record.passwordHash = await bcrypt.hash('player-pass', 4)
  assert.equal((await req('/api/vote/player/me', { cookie })).status, 401)
  const second = await login()
  unbind()
  assert.equal((await req('/api/vote/player/me', { cookie: second.cookie.split(';')[0] })).status, 401)
})
test('public entry and unweighted management work without QQ or online services', async t => {
  const { req } = await fixture(t, false)
  const pub = await req('/api/vote/rounds')
  assert.equal(pub.status, 200); assert.equal(pub.data.loginAvailable, false)
  assert.equal((await req('/api/vote/player/key')).status, 503)
  assert.equal((await req('/api/vote/rounds', { user: 'root', body: { title: '仅结果', options: ['A'] } })).status, 200)
  const page = await req('/vote')
  assert.equal(page.status, 200); assert.match(page.data, /mountVoting/)
})
