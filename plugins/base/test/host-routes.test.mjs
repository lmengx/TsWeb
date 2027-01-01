import { businessAuth } from '../../accounts/test/business-auth.mjs'
/* base 插件：宿主半（index.js）路由行为测试
 *
 * 跑法（本机 node --test 目录会 spawn EPERM，直接跑文件）：
 *   node plugins/base/test/host-routes.test.mjs
 *
 * 做法：用**真实 express** 起一个 app，注入假 auth/servers/tshock/paths 服务，
 * await apply(ctx) 之后用真实 HTTP 请求打进去，断言"路由被谁接走、转发到 DLL 的哪个路径、
 * 参数是否原样带上、落盘文件是否真的写出来了"——不是对着源码文本断言。
 *
 * 重点覆盖一条已被实测坑过的规则：Express 5 的 `:username` 会吃掉任意单段路径，
 * 所以所有 `/api/base/players/<动作>` 的 GET 路由都必须排在详情路由之前
 * （见 index.js 里那段长注释）。这里用"DLL 侧收到的 pathname"来验证，而不是看路由注册顺序。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import express from 'express'

import { apply } from '../index.js'
import webAccess from '../../web/access.js'

const SERVER = { id: 'srv-1', name: '测试服', host: '127.0.0.1', port: 7878, token: 'tok' }

/** 起一个"假宿主"：真实 express + 记录所有转发调用的假 tshock */
async function boot(opts = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'base-routes-'))
  const calls = []
  // 网关桩：把 DLL 侧"收到什么"完整记下来
  const dllReply = opts.dllReply || ((pathname) => ({ ok: true, status: 200, data: { response: 'ok', dll: pathname } }))

  const app = express()
  app.use(express.json()) // 与宿主 src/index.js:88 一致（导入 .plr 的 base64 走 body）

  const reject = (req, res, next) => res.status(401).json({ error: '未授权' })
  const ctx = {
    provide() {},
    effect() {},
    on() {}, // Base registers automation actions when the host starts.
    webServer: { app },
    auth: businessAuth({
      authenticateToken: async () => opts.user || { username: 'admin', usergroup: 'superadmin' },
      verifyAuth: () => (opts.noAuth ? reject : (req, res, next) => next()),
      requireServerManager: () => (opts.noAdmin ? reject : (req, res, next) => next()),
      requireAdmin: () => (opts.noAdmin ? reject : (req, res, next) => next()),
    }),
    servers: {
      getRaw: (id) => (String(id) === SERVER.id ? SERVER : null),
      list: async () => (opts.noServers ? [] : [{ id: SERVER.id, name: SERVER.name }]),
    },
    tshock: {
      fetchFor: async (server, pathname, params) => {
        calls.push({ kind: 'GET', pathname, params, server })
        return dllReply(pathname, params)
      },
      postFor: async (server, pathname, body) => {
        calls.push({ kind: 'POST', pathname, body, server })
        return dllReply(pathname, body)
      },
    },
    paths: { dataOf: (name) => path.join(dataDir, name) },
  }

  if (opts.qqBind) {
    ctx.qqBind = opts.qqBind
    const { default: qqContract } = await import('../../qq-serve/bind/access.js')
    ctx.auth.access.policyApp(app, qqContract, ctx).post('/api/qq-bind/lookup', (_req, res) => res.json({ qq: {} }))
  }
  ctx.auth.access.policyApp(app, webAccess, ctx)
  await apply(ctx)
  const httpServer = app.listen(0)
  await new Promise((resolve) => httpServer.once('listening', resolve))
  const base = `http://127.0.0.1:${httpServer.address().port}`
  return {
    base,
    calls,
    dataDir,
    close: () => new Promise((resolve) => httpServer.close(resolve)),
  }
}

/** 记下所有已起的假宿主，统一在收尾时关掉（避免测试进程悬着不退） */
const booted = []
async function bootTracked(opts) {
  const h = await boot(opts)
  booted.push(h)
  return h
}
after(async () => {
  for (const h of booted) {
    await h.close()
    await rm(h.dataDir, { recursive: true, force: true })
  }
})

function json(res) { return res.json() }
const H = { headers: { 'x-server-id': SERVER.id } }

test('chat requires overview on the selected server even with other server grants', async () => {
  const user = { usergroup: 'subadmin', serverPermissions: { 'srv-1': ['base.ui.players'], 'srv-2': ['web.ui.overview'] } }
  const h = await bootTracked({ user, dllReply: () => ({ ok: true, data: { epoch: 'a', cursor: 0, messages: [] } }) })
  const read = () => fetch(h.base + '/api/base/chat', H)
  assert.equal((await read()).status, 403)
  assert.equal(h.calls.length, 0)
  user.serverPermissions['srv-1'] = ['web.ui.overview']
  assert.equal((await read()).status, 200)
  assert.equal(h.calls.length, 1)
})

test('chat forwards only the selected server and cursor, strips extra fields and never falls back to logs', async () => {
  const message = { time: 123456, text: '<A> 大家好' }
  let data = { epoch: 's', cursor: 4, messages: [{ ...message, extra: 'secret' }], logs: ['private'] }
  const h = await bootTracked({ dllReply: () => ({ ok: true, data }) })
  const read = () => fetch(h.base + '/api/base/chat?epoch=s&after=3', H)
  assert.deepEqual(await (await read()).json(), { epoch: 's', cursor: 4, messages: [message] })
  assert.deepEqual(h.calls[0], { kind: 'GET', server: SERVER, pathname: '/data/base/chat', params: { epoch: 's', after: '3' } })
  data = { epoch: 's', cursor: 4, logs: ['private'] }
  const res = await read()
  assert.equal(res.status, 502)
  assert.doesNotMatch(await res.text(), /private/)
  assert.equal(h.calls.length, 2)
})

const timedBan = (h, durationSeconds) => fetch(h.base + '/api/base/players/timed-ban', {
  method: 'POST', headers: { ...H.headers, 'Content-Type': 'application/json' },
  body: JSON.stringify({ player: 'Alice', reason: 'test', durationSeconds }),
})

test('timed bans require a valid duration, server permissions and a confirmed temporary result', async () => {
  const h = await bootTracked({ dllReply: (_, params) => ({ ok: true, status: 200,
    data: { permanent: false, durationSeconds: params.durationSeconds, endDateTicks: '640000000000000000' } }) })
  for (const bad of [null, undefined, true, {}, [1], '', '1e3', 1.2, -1, 0, 3153600001])
    assert.equal((await timedBan(h, bad)).status, 400)
  assert.equal((await fetch(h.base + '/api/base/players/ban?player=Alice&durationSeconds=', H)).status, 400)
  assert.equal(h.calls.length, 0)
  for (const durationSeconds of [1, 3600, 3153600000]) {
    assert.equal((await timedBan(h, durationSeconds)).status, 200)
    assert.deepEqual(h.calls.at(-1), { kind: 'GET', pathname: '/data/base/players/timed-ban',
      params: { player: 'Alice', reason: 'test', durationSeconds }, server: SERVER })
  }
  await fetch(h.base + '/api/base/players/ban?player=Alice&durationSeconds=60', H)
  assert.equal(h.calls.at(-1).pathname, '/data/base/players/timed-ban')
  await fetch(h.base + '/api/base/players/ban?player=Alice&reason=test', H)
  assert.equal(h.calls.at(-1).pathname, '/data/base/players/ban')
  assert.deepEqual(h.calls.at(-1).params, { player: 'Alice', reason: 'test' })
  for (const opts of [{ noAuth: true }, { noAdmin: true }]) {
    const denied = await bootTracked(opts)
    assert.equal((await timedBan(denied, 120)).status, 401)
    assert.equal(denied.calls.length, 0)
  }
})

test('ban scope is admin-only, avoids the detail route and never forwards browser identifiers', async () => {
  const h = await bootTracked({ dllReply: () => ({ ok:true, status:200, data:{player:'Alice'} }) })
  const route = '/api/base/players/ban-scope?player=Alice&uuid=x&ip=1&projection=fake'
  const response = await fetch(h.base + route, H)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(h.calls.at(-1), {kind:'GET', pathname:'/data/base/players/ban-scope', params:{player:'Alice'},server:SERVER})
  const denied = await bootTracked({noAdmin:true})
  assert.equal((await fetch(denied.base + route, H)).status, 401)
  assert.equal(denied.calls.length, 0)
  const base = h.base + '/api/base/players/ban?player=Alice&reason=test&ip=1&uuid=x&scopeRevision='
  assert.equal((await fetch(base + 'bad', H)).status, 400)
  const revision = 'B'.repeat(64)
  assert.equal((await fetch(base + revision, H)).status, 200)
  assert.deepEqual(h.calls.at(-1).params, {player:'Alice', reason:'test', scopeRevision:revision})
})

const originalEnd = Date.now() + 86400000
const adjustDuration = (h, values = {}) => fetch(h.base + '/api/base/bans/duration', {
  method: 'POST', headers: { ...H.headers, 'Content-Type': 'application/json' },
  body: JSON.stringify({ tickets: [42, 43], startMs: 1000, endMs: originalEnd, mode: 'extend', permanent: false, durationSeconds: 7200, ...values }),
})

test('duration changes require ban management and an explicit, valid duration', async () => {
  const user = { usergroup: 'subadmin', serverPermissions: { 'srv-1': ['base.ui.players'] } }
  const h = await bootTracked({ user, dllReply: (_, params) => ({ ok: true, status: 200,
    data: { mode: params.mode, permanent: params.untilMs === 'permanent',
      endMs: params.mode === 'extend' ? originalEnd + 7200000 : params.untilMs === 'permanent' ? null : Number(params.untilMs),
      auditTickets: params.mode === 'reban' ? [42, 43].map(previousTicket => ({ previousTicket, ticket: previousTicket + 10, created: true }))
        : [{ ticket: 42 }, { ticket: 43 }] } }) })
  assert.equal((await adjustDuration(h)).status, 403)
  user.serverPermissions['srv-1'] = ['base.ui.bans']
  for (const invalid of [{ tickets: [] }, { tickets: [42, 42] }, { tickets: ['42'] }, { startMs: null },
    { endMs: null }, { mode: 'until', untilMs: 10, durationSeconds: undefined },
    { mode: 'reban', durationSeconds: undefined, untilMs: originalEnd }, { mode: 'invalid' }, { durationSeconds: 0 }, { durationSeconds: 1.5 }, { durationSeconds: 3153600001 },
    { permanent: true }, { permanent: 'true' }, { durationSeconds: undefined }])
    assert.equal((await adjustDuration(h, invalid)).status, 400)
  assert.equal(h.calls.length, 0)
  assert.equal((await adjustDuration(h)).status, 200)
  assert.deepEqual(h.calls[0], { kind: 'POST', pathname: '/data/base/bans/duration', server: SERVER,
    body: { tickets: '42,43', startMs: '1000', endMs: String(originalEnd), mode: 'extend', durationSeconds: '7200' } })
  assert.equal((await adjustDuration(h, { mode: 'until', permanent: true, durationSeconds: undefined })).status, 200)
  assert.equal(h.calls[1].body.untilMs, 'permanent')
  const until = { mode: 'until', untilMs: originalEnd - 3600000, durationSeconds: undefined }
  assert.equal((await adjustDuration(h, until)).status, 200)
  assert.equal(h.calls[2].body.untilMs, String(until.untilMs))
  assert.equal((await adjustDuration(h, { ...until, mode: 'reban', endMs: 1500, previousEnds: [1500, 1501] })).status, 200)
  assert.equal(h.calls[3].body.endMs, '1500,1501')
  assert.equal(Object.hasOwn(h.calls[1].body, 'durationSeconds'), false)
})

test('TShock omits null expiration only for explicitly confirmed permanent bans', async () => {
  const data = { mode: 'until', permanent: true, auditTickets: [{ ticket: 42 }, { ticket: 43 }] }
  const h = await bootTracked({ dllReply: () => ({ ok: true, status: 200, data }) })
  const permanent = { mode: 'until', permanent: true, durationSeconds: undefined }
  assert.equal((await adjustDuration(h, permanent)).status, 200)
  data.endMs = originalEnd
  assert.equal((await adjustDuration(h, permanent)).status, 502)
  delete data.endMs
  delete data.permanent
  assert.equal((await adjustDuration(h, permanent)).status, 502)
  data.permanent = false
  assert.equal((await adjustDuration(h, { mode: 'until', untilMs: originalEnd, durationSeconds: undefined })).status, 502)
})

test('duration changes reject stale or incomplete receipts and never re-ban on old DLLs', async () => {
  for (const [reply, status] of [
    [{ ok: false, status: 404 }, 409],
    [{ ok: true, status: 200, data: { status: '409', error: '记录变化' } }, 409],
    [{ ok: true, status: 200, data: { mode: 'extend', permanent: false, endMs: originalEnd + 7200000,
      auditTickets: [{ ticket: 42 }] } }, 502],
  ]) {
    const h = await bootTracked({ dllReply: () => reply })
    assert.equal((await adjustDuration(h)).status, status)
    assert.deepEqual(h.calls.map(c => c.pathname), ['/data/base/bans/duration'])
  }
})

test('missing timed ban route and unexpected permanent responses never fall back to permanent', async () => {
  for (const [reply, status] of [
    [{ ok: false, status: 404, data: {} }, 409],
    [{ ok: true, status: 200, data: { permanent: true } }, 502],
    [{ ok: true, status: 200, data: { permanent: false, durationSeconds: 10 } }, 502],
  ]) {
    const h = await bootTracked({ dllReply: () => reply })
    assert.equal((await timedBan(h, 60)).status, status)
    assert.deepEqual(h.calls.map(c => c.pathname), ['/data/base/players/timed-ban'])
  }
})

test('session writes bind the current connection and derive the operator from the authenticated panel account', async () => {
  const h = await bootTracked()
  const response = await fetch(h.base + '/api/base/players/session-action', { method: 'POST', headers: { ...H.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'message', index: 3, sessionId: 'a'.repeat(32), message: 'hello', operator: 'forged' }) })
  assert.equal(response.status, 200)
  assert.equal(h.calls[0].pathname, '/data/base/players/session-action')
  assert.equal(h.calls[0].params.operator, 'admin')
  assert.equal(h.calls[0].params.sessionId, 'a'.repeat(32))
  assert.equal(h.calls[0].server, SERVER)
})

test('the general session action route cannot bypass the separate immediate-login permission', async () => {
  const h = await bootTracked()
  const post = body => fetch(h.base + '/api/base/players/session-action', { method: 'POST', headers: { ...H.headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ index: 3, sessionId: 'b'.repeat(32), confirmed: true, ...body }) })
  for (const body of [{ action: 'login' }, { action: 'ban', identifierKind: 'account', message: 'reason' }, { action: 'kick', confirmed: false }, { action: 'message', sessionId: 'old' }])
    assert.equal((await post(body)).status, 400)
  assert.equal(h.calls.length, 0)
})

test('immediate login needs its own server-scoped grant and confirmation', async () => {
  for (const [grants, expected] of [[['base.ui.players'], 403], [['base.players.login'], 200]]) {
    const h = await bootTracked({ user: { username: 'operator', usergroup: 'subadmin', serverPermissions: { [SERVER.id]: grants } } })
    const response = await fetch(h.base + '/api/base/players/session-login', { method: 'POST', headers: { ...H.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ index: 3, sessionId: 'c'.repeat(32), confirmed: true }) })
    assert.equal(response.status, expected)
    if (expected === 200) { assert.equal(h.calls[0].params.action, 'login'); assert.equal(h.calls[0].params.operator, 'operator') }
    else assert.equal(h.calls.length, 0)
  }
})

test('unverified list reaches the dedicated DLL route with the complete session payload', async () => {
  const players = [{ index: 7, nickname: 'New', ip: '203.0.113.7', uuid: 'preview', hasAccount: false, isLoggedIn: false }]
  const h = await bootTracked({ dllReply: () => ({ ok: true, status: 200, data: { players } }) })
  const response = await fetch(h.base + '/api/base/players/unverified', H)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { players })
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].pathname, '/data/base/players/unverified')
  assert.equal(h.calls[0].server, SERVER)
})

test('unverified list requires authentication and player permission for the selected server', async () => {
  for (const opts of [{ noAuth: true }, { noAdmin: true }]) {
    const h = await bootTracked(opts)
    assert.equal((await fetch(h.base + '/api/base/players/unverified', H)).status, 401)
    assert.equal(h.calls.length, 0)
  }
  for (const [permissions, expected] of [[{ [SERVER.id]: ['base.ui.players'] }, 200], [{ other: ['base.ui.players'] }, 403], [{ [SERVER.id]: ['base.ui.groups'] }, 403]]) {
    const h = await bootTracked({ user: { username: 'limited', usergroup: 'subadmin', serverPermissions: permissions } })
    assert.equal((await fetch(h.base + '/api/base/players/unverified', H)).status, expected)
    assert.equal(h.calls.length, expected === 200 ? 1 : 0)
  }
})

test('unverified list preserves upstream failures and never falls back to the native player list', async () => {
  const h = await bootTracked({ dllReply: () => ({ ok: false, status: 503, data: { error: '未登录玩家接口不可用' } }) })
  const response = await fetch(h.base + '/api/base/players/unverified', H)
  assert.equal(response.status, 503)
  assert.match((await response.json()).error, /接口不可用/)
  assert.deepEqual(h.calls.map(call => call.pathname), ['/data/base/players/unverified'])
})

test('ban entry history resolves the saved identity and start time on the selected server', async () => {
  const h = await bootTracked({ dllReply: pathname => pathname === '/v3/bans/list'
    ? { ok: true, status: 200, data: { bans: [{ ticket_number: 7, identifier: 'acc:Alice', start_date_ticks: '637134336000000000' }] } }
    : { ok: true, status: 200, data: { entries: [{ id: 'one' }], total: 1 } } });
  const response = await fetch(h.base + '/api/base/bans/entries?ticket=7&page=2&pageSize=20&afterBan=true&identifier=acc:spoof', H);
  assert.equal(response.status, 200);
  const data = await json(response);
  assert.equal(data.identifier, 'acc:Alice');
  const call = h.calls.find(call => call.pathname === '/data/base/bans/entries');
  assert.deepEqual(call.params, { identifier: 'acc:Alice', page: 2, pageSize: 20, since: 1577836800000 });
  assert.equal(call.server.id, SERVER.id);
});

test('ban entry history rejects invalid requests and deleted bans before querying the collector', async () => {
  const h = await bootTracked({ dllReply: () => ({ ok: true, status: 200, data: { bans: [{ ticket_number: 7, identifier: 'ip:203.0.113.1' }] } }) });
  for (const query of ['ticket=bad', 'ticket=7&page=0', 'ticket=7&pageSize=101', 'ticket=7&afterBan=yes'])
    assert.equal((await fetch(h.base + '/api/base/bans/entries?' + query, H)).status, 400);
  assert.equal((await fetch(h.base + '/api/base/bans/entries?ticket=8', H)).status, 404);
  assert.equal((await fetch(h.base + '/api/base/bans/entries?ticket=7&afterBan=true', H)).status, 422);
  assert.equal(h.calls.some(call => call.pathname === '/data/base/bans/entries'), false);
});

test('ban entry history preserves upstream failure semantics and reports missing collector support', async () => {
  let reply = { ok: true, status: 200, data: { status: '404' } };
  const h = await bootTracked({ dllReply: pathname => pathname === '/v3/bans/list'
    ? { ok: true, status: 200, data: { bans: [{ ticket_number: 7, identifier: 'acc:Alice' }] } } : reply });
  let response = await fetch(h.base + '/api/base/bans/entries?ticket=7', H);
  assert.equal(response.status, 503); assert.match((await json(response)).error, /Base/);
  reply = { ok: true, status: 200, data: { status: '401', response: 'Invalid game token' } };
  assert.equal((await fetch(h.base + '/api/base/bans/entries?ticket=7', H)).status, 502);
  reply = { ok: true, status: 200, data: { status: '403', error: 'rest denied' } };
  response = await fetch(h.base + '/api/base/bans/entries?ticket=7', H);
  assert.equal(response.status, 403); assert.equal((await json(response)).error, 'rest denied');
  reply = { ok: true, status: 200, data: {} };
  assert.equal((await fetch(h.base + '/api/base/bans/entries?ticket=7', H)).status, 502);
});

test('ban entry history requires panel authentication and server-management access', async () => {
  for (const options of [{ noAuth: true }, { noAdmin: true }]) {
    const h = await bootTracked(options);
    assert.equal((await fetch(h.base + '/api/base/bans/entries?ticket=7', H)).status, 401);
    assert.equal(h.calls.length, 0);
  }
});

test('give batch uses the existing authenticated command route and one resolved server', async () => {
  const h = await bootTracked({ dllReply: (_, params) => ({ ok: true, status: 200,
    data: { response: params.cmd.startsWith('/give') ? 'Gave Alice ' + params.cmd.split(' ')[3] + ' Wood.' : 'ok' } }) })
  const post = body => fetch(h.base + '/api/base/players/command', { method: 'POST', headers: { ...H.headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const items = [{ id: 9, amount: 3, prefix: 81 }, { id: 19, amount: 7, prefix: 0 }]
  const invalid = await post({ give: { player: 'Alice', items: [...items, { id: 20, amount: 0 }] } })
  assert.equal(invalid.status, 400)
  assert.equal(h.calls.length, 0)
  const res = await post({ give: { player: 'Alice', items } })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).succeeded, 2)
  assert.deepEqual(h.calls.map(call => call.params.cmd), ['/give 9 Alice 3 81', '/give 19 Alice 7'])
  assert.ok(h.calls.every(call => call.pathname === '/v3/server/rawcmd' && call.server === SERVER))
  assert.equal((await post({ cmd: '/help' })).status, 200)
  assert.equal(h.calls.at(-1).params.cmd, '/help')
})

test('give batch cannot bypass command authorization or server selection', async () => {
  for (const opts of [{ noAuth: true }, { noAdmin: true }]) {
    const h = await bootTracked(opts)
    const res = await fetch(h.base + '/api/base/players/command', { method: 'POST', headers: { ...H.headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ give: { player: 'Alice', items: [{ id: 9, amount: 1 }] } }) })
    assert.equal(res.status, 401)
    assert.equal(h.calls.length, 0)
  }
  const h = await bootTracked()
  const res = await fetch(h.base + '/api/base/players/command', { method: 'POST', headers: { 'x-server-id': 'missing', 'Content-Type': 'application/json' }, body: JSON.stringify({ give: { player: 'Alice', items: [{ id: 9, amount: 1 }] } }) })
  assert.equal(res.status, 404)
  assert.equal(h.calls.length, 0)
})

test('QQ-only player list requires the mounted QQ lookup permission and never silently returns everyone', async () => {
  const h = await bootTracked()
  const res = await fetch(h.base + '/api/base/players/list?qqOnly=true', H)
  assert.equal(res.status, 403)
  assert.match((await res.json()).error, /QQ/)
  assert.equal(h.calls.length, 0)
})

test('QQ-only player list composes with the existing real HTTP permission and proxy path', async () => {
  const h = await bootTracked({
    qqBind: { ready: Promise.resolve(), ledger: { usernames: () => ['Alice', 'Bob'], qqIndex: () => new Map([['alice', '123456'], ['bob', '234567']]) } },
    dllReply: (pathname, params) => {
      assert.equal(pathname, '/data/base/players/list')
      assert.ok(JSON.parse(params.accountNames).includes('Alice'))
      assert.equal(params.hasCharacter, 'true')
      return { ok: true, status: 200, data: { accountNamesFiltered: true, total: 2, onlineCount: 1,
        users: [{ ID: 1, Username: 'Alice', IsOnline: false }, { ID: 9, Username: 'Bob', IsOnline: true }] } }
    },
  })
  const res = await fetch(h.base + '/api/base/players/list?qqOnly=true&hasCharacter=true&page=2&pageSize=1', H)
  assert.equal(res.status, 200)
  const data = await res.json()
  assert.equal(data.total, 2)
  assert.equal(data.users[0].Username, 'Alice')
  assert.equal(data.onlineCount, 1)
})

test('SSC uses dedicated Base routes, validates inputs and never accepts arbitrary file paths', async () => {
  const h = await bootTracked()
  await fetch(h.base + '/api/base/ssc', H)
  assert.equal(h.calls.at(-1).pathname, '/data/base/ssc')
  const count = h.calls.length
  const post = body => fetch(h.base + '/api/base/ssc', { method: 'POST', headers: { ...H.headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal((await post({ enabled: 'true', version: 'a'.repeat(64) })).status, 400)
  assert.equal((await post({ enabled: true })).status, 400)
  assert.equal(h.calls.length, count)
  assert.equal((await post({ enabled: true, version: 'a'.repeat(64), path: 'other.json', content: '{}' })).status, 200)
  assert.equal(h.calls.at(-1).pathname, '/data/base/ssc/save')
  assert.deepEqual(h.calls.at(-1).params, { enabled: 'true', version: 'a'.repeat(64) })
  const denied = await bootTracked({ noAuth: true })
  assert.equal((await fetch(denied.base + '/api/base/ssc', H)).status, 401)
  assert.equal(denied.calls.length, 0)
})

// ═══════════════ 路由归属：不能被 :username 吃掉 ═══════════════

test('PLR 各动作路由都转发到 DLL 对应路径（不会被详情路由当成用户名接走）', async () => {
  const h = await bootTracked({})
  const cases = [
    ['/api/base/players/export?player=bob&to=download', '/data/base/players/export'],
    ['/api/base/players/export?player=bob&to=server', '/data/base/players/export'],
    ['/api/base/players/export-all', '/data/base/players/export-all'],
    ['/api/base/players/export-list', '/data/base/players/export-list'],
    ['/api/base/players/import-from-server?player=bob&path=a.plr', '/data/base/players/import-from-server'],
    ['/api/base/players/has-character?player=bob', '/data/base/players/has-character'],
  ]
  for (const [url, expected] of cases) {
    h.calls.length = 0
    const res = await fetch(h.base + url, H)
    assert.equal(res.status, 200, `${url} 应 200`)
    assert.equal(h.calls.length, 1)
    assert.equal(h.calls[0].pathname, expected, `${url} 必须打到 ${expected}`)
  }
})

test('详情路由本身仍然可用（回归：动作路由插进来不能挤掉它）', async () => {
  const h = await bootTracked({})
  await fetch(h.base + '/api/base/players/bob', H)
  assert.equal(h.calls[0].pathname, '/data/base/players/detail')
  assert.equal(h.calls[0].params.player, 'bob')
})

test('导出参数原样带过去（player + to）', async () => {
  const h = await bootTracked({})
  await fetch(h.base + '/api/base/players/export?player=%E5%B0%8F%E6%98%8E&to=server', H)
  assert.equal(h.calls[0].params.player, '小明')
  assert.equal(h.calls[0].params.to, 'server')
  // to 缺省时给 download（旧版行为）
  h.calls.length = 0
  await fetch(h.base + '/api/base/players/export?player=bob', H)
  assert.equal(h.calls[0].params.to, 'download')
})

test('导入走 POST + 表单体（大 base64 不能塞进 query）', async () => {
  const h = await bootTracked({})
  const res = await fetch(h.base + '/api/base/players/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-server-id': SERVER.id },
    body: JSON.stringify({ player: 'bob', plrBase64: 'AAAA' }),
  })
  assert.equal(res.status, 200)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].kind, 'POST')
  assert.equal(h.calls[0].pathname, '/data/base/players/import')
  assert.deepEqual(h.calls[0].body, { player: 'bob', plrBase64: 'AAAA' })
})

test('导入缺 player 时直接 400，不打到服务器', async () => {
  const h = await bootTracked({})
  const res = await fetch(h.base + '/api/base/players/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-server-id': SERVER.id },
    body: JSON.stringify({ plrBase64: 'AAAA' }),
  })
  assert.equal(res.status, 400)
  assert.equal(h.calls.length, 0)
})

test('旧前端的 username 参数名也认（服务器端 DLL 双名兼容，宿主这里同样透传）', async () => {
  const h = await bootTracked({})
  await fetch(h.base + '/api/base/players/has-character?username=bob', H)
  assert.equal(h.calls[0].params.player, 'bob')
})

test('DLL 报错时原样透传状态码与错误文案', async () => {
  const h = await bootTracked({
    dllReply: () => ({ ok: false, status: 404, data: { error: '找不到玩家' } }),
  })
  const res = await fetch(h.base + '/api/base/players/export?player=nobody', H)
  assert.equal(res.status, 404)
  assert.equal((await json(res)).error, '找不到玩家')
})

test('鉴权中间件真的挂上了（未通过时 401，且不转发）', async () => {
  const h = await bootTracked({ noAdmin: true })
  const res = await fetch(h.base + '/api/base/players/export-list', H)
  assert.equal(res.status, 401)
  assert.equal(h.calls.length, 0)
})

test('没有可用服务器时给出明确错误（不是 undefined 崩溃）', async () => {
  const h = await bootTracked({ noServers: true })
  const res = await fetch(h.base + '/api/base/players/export-list')
  assert.equal(res.status, 400)
  assert.match((await json(res)).error, /尚未配置任何服务器/)
})

// ═══════════════ IP 归属地代理 ═══════════════

test('IP 归属地：按 GBK 解码第三方回包，中文不乱码', async () => {
  const h = await bootTracked({})
  const realFetch = globalThis.fetch
  /*
   * whois.pconline.com.cn 回包是 GBK：北京 = B1B1 BEA9。
   * 注意这里**不能**用 Buffer.from('北京') —— 那会写成 UTF-8 字节，
   * 整包按 GBK 解出来就是乱码（本用例第一版正是这么写错的，addr 断言直接暴露了它）。
   * 所以中文部分一律用明确写出的 GBK 字节，只有 ASCII 部分用字符串字面量。
   */
  const gbk = Buffer.concat([
    Buffer.from('{"pro":"'), Buffer.from([0xb1, 0xb1, 0xbe, 0xa9]), // 北京
    Buffer.from('","city":"'), Buffer.from([0xb1, 0xb1, 0xbe, 0xa9]), // 北京
    Buffer.from('","addr":"Chaoyang District 1"}'),
  ])
  // 只拦第三方域名，本机请求仍走真实 fetch（否则连自己的测试服务器都打不出去）
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('whois.pconline.com.cn')) return { ok: true, status: 200, arrayBuffer: async () => gbk }
    return realFetch(url, init)
  }
  try {
    const res = await realFetch(h.base + '/api/base/ip-lookup?ip=1.2.3.4')
    const d = await json(res)
    assert.equal(d.pro, '北京', 'GBK 字节必须解成"北京"（按 UTF-8 解会得到替换字符）')
    assert.equal(d.city, '北京')
    assert.equal(d.addr, 'Chaoyang District 1')
    assert.equal(d.ip, '1.2.3.4')
    assert.equal(d.err, '')
  } finally {
    globalThis.fetch = realFetch
  }
})

test('IP 归属地：缺 ip 参数 → 400（与旧版后端一致）', async () => {
  const h = await bootTracked({})
  const res = await fetch(h.base + '/api/base/ip-lookup')
  assert.equal(res.status, 400)
  assert.match((await json(res)).error, /缺少 ip 参数/)
})

test('IP 归属地：第三方不可用时回 200 + err（详情页不因此整页报错）', async () => {
  const h = await bootTracked({})
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('whois.pconline.com.cn')) throw new Error('connect ECONNREFUSED')
    return realFetch(url, init)
  }
  try {
    const res = await realFetch(h.base + '/api/base/ip-lookup?ip=1.2.3.4')
    assert.equal(res.status, 200)
    const d = await json(res)
    assert.match(d.err, /ECONNREFUSED/)
    assert.equal(d.pro, '')
  } finally {
    globalThis.fetch = realFetch
  }
})

// ═══════════════ 预设（宿主侧落盘）═══════════════

test('预设：保存 → 列表 → 读取 → 删除（真写文件）', async () => {
  const h = await bootTracked({})
  const data = { exportedAt: '2026-01-01T00:00:00.000Z', stats: { health: 500 }, inventory: [{ slot: 1, netId: 5 }] }

  const save = await fetch(h.base + '/api/base/presets/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...H.headers },
    body: JSON.stringify({ name: '满血装', data }),
  })
  assert.equal(save.status, 200)
  assert.equal((await json(save)).name, '满血装')

  // 落盘位置：<dataDir>/base/presets.json（不在插件目录里）
  const raw = JSON.parse(await readFile(path.join(h.dataDir, 'base', 'presets.json'), 'utf8'))
  assert.equal(raw.presets.length, 1)
  assert.equal(raw.presets[0].name, '满血装')

  const list = await json(await fetch(h.base + '/api/base/presets/list', H))
  assert.equal(list.presets.length, 1)
  assert.equal(list.presets[0].hasStats, true)
  assert.equal(list.presets[0].itemCount, 1)

  const read = await json(await fetch(h.base + '/api/base/presets/read?name=' + encodeURIComponent('满血装'), H))
  assert.deepEqual(read.data, data)

  const del = await json(await fetch(h.base + '/api/base/presets/delete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...H.headers },
    body: JSON.stringify({ name: '满血装' }),
  }))
  assert.equal(del.deleted, true)
  const list2 = await json(await fetch(h.base + '/api/base/presets/list', H))
  assert.equal(list2.presets.length, 0)
})

test('预设：名字为空 / 内容不是对象 → 400', async () => {
  const h = await bootTracked({})
  const post = (body) => fetch(h.base + '/api/base/presets/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...H.headers },
    body: JSON.stringify(body),
  })
  assert.equal((await post({ name: '  ', data: {} })).status, 400)
  assert.equal((await post({ name: 'x', data: 'no' })).status, 400)
})

test('预设：读不存在的预设 → 404', async () => {
  const h = await bootTracked({})
  const res = await fetch(h.base + '/api/base/presets/read?name=none', H)
  assert.equal(res.status, 404)
})

// ═══════════════ 后端目录（宿主侧 .plr 暂存）═══════════════

const PLR_BYTES = Buffer.from('relogic-fake-plr-content')
const PLR_B64 = PLR_BYTES.toString('base64')
const postJson = (h, url, body) => fetch(h.base + url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...H.headers },
  body: JSON.stringify(body),
})

test('后端目录：保存 → 列表 → 读取 → 删除', async () => {
  const h = await bootTracked({})
  const save = await json(await postJson(h, '/api/base/plr/save', { filename: 'bob.plr', base64: PLR_B64 }))
  assert.equal(save.success, true)
  assert.equal(save.filename, 'bob.plr')
  assert.equal(save.size, PLR_BYTES.length)

  // 按服务器分目录：ctx.paths.dataOf('base') = <dataDir>/base，再拼 plr/<serverId>/
  const onDisk = path.join(h.dataDir, 'base', 'plr', SERVER.id, 'bob.plr')
  assert.equal((await readFile(onDisk)).length, PLR_BYTES.length)

  const list = await json(await fetch(h.base + '/api/base/plr/list', H))
  assert.equal(list.files.length, 1)
  assert.equal(list.files[0].filename, 'bob.plr')

  const file = await json(await fetch(h.base + '/api/base/plr/file?filename=bob.plr', H))
  assert.equal(file.base64, PLR_B64)

  const del = await json(await postJson(h, '/api/base/plr/delete', { filename: 'bob.plr' }))
  assert.equal(del.deleted, true)
  const list2 = await json(await fetch(h.base + '/api/base/plr/list', H))
  assert.deepEqual(list2.files, [])
})

test('后端目录：文件名只取 basename，落盘永不逃出目录', async () => {
  const h = await bootTracked({})
  // 带目录部分的名字会被剥成 basename（与 DLL 侧 import-from-server 的 GetFileName 同规则）。
  // 这里要保证的**安全性质是"文件只能落在该服的目录内"**，而不是"报错拒绝"：
  // 剥掉目录后写进 <dataDir>/base/plr/<serverId>/evil.plr，与用户从本机选文件时的语义一致。
  const res = await postJson(h, '/api/base/plr/save', { filename: '../evil.plr', base64: PLR_B64 })
  assert.equal(res.status, 200)
  assert.equal((await json(res)).filename, 'evil.plr')

  const plrRoot = path.join(h.dataDir, 'base', 'plr')
  const list = await json(await fetch(h.base + '/api/base/plr/list', H))
  assert.deepEqual(list.files.map((f) => f.filename), ['evil.plr'])
  assert.equal(existsSync(path.join(plrRoot, SERVER.id, 'evil.plr')), true, '应落在本服目录内')
  // 目录外不能多出任何东西：上一级、以及 dataDir 根下都不该有 evil.plr
  assert.equal(existsSync(path.join(plrRoot, 'evil.plr')), false, '不能落在 plr 根')
  assert.equal(existsSync(path.join(h.dataDir, 'base', 'evil.plr')), false, '不能落在 dataOf 根')
  assert.equal(existsSync(path.join(h.dataDir, 'evil.plr')), false, '不能落在 dataDir 根')

  // 后缀不对 / 空名仍要拒绝
  for (const filename of ['evil.txt', '', '/etc/passwd']) {
    const bad = await postJson(h, '/api/base/plr/save', { filename, base64: PLR_B64 })
    assert.equal(bad.status, 400, `${JSON.stringify(filename)} 应被拒绝`)
  }
})

test('后端目录：Windows 保留字符被换成 _（不落成 NTFS 备用数据流）', async () => {
  const h = await bootTracked({})
  // `a:b.plr` 若不净化，在 Windows 上会被解释成 `a` 文件的 `b.plr` 备用数据流（普通列目录看不到）；
  // `a<b.plr`、`a?b.plr` 之类直接写失败。旧版宿主同样把这些字符换成 '_'，这里保持同一口径。
  //
  // 名字刻意用数字开头：Windows 的 path.basename 会把「字母 + 冒号」当盘符前缀切掉
  // （`a:b.plr` → `b.plr`），数字开头不会，这样两侧平台得到同一个结果，断言才是确定的。
  const res = await postJson(h, '/api/base/plr/save', { filename: '1:2*3?4"5<6>7|8.plr', base64: PLR_B64 })
  assert.equal(res.status, 200)
  assert.equal((await json(res)).filename, '1_2_3_4_5_6_7_8.plr')

  const dir = path.join(h.dataDir, 'base', 'plr', SERVER.id)
  assert.equal(existsSync(path.join(dir, '1_2_3_4_5_6_7_8.plr')), true, '净化后的名字应落在本服目录内')
  // 保留字符必须已经换掉：目录里不能出现任何含冒号的名字（否则就是备用数据流/写失败）
  const names = readdirSync(dir)
  assert.equal(names.some((n) => /[:*?"<>|]/.test(n)), false, '不允许留下 Windows 保留字符')
})

test('后端目录：非法 base64 被拒（不能落一个空/坏文件）', async () => {
  const h = await bootTracked({})
  const bad = await postJson(h, '/api/base/plr/save', { filename: 'x.plr', base64: 'not-base64!!' })
  assert.equal(bad.status, 400)
  const empty = await postJson(h, '/api/base/plr/save', { filename: 'x.plr', base64: '' })
  assert.equal(empty.status, 400)
})

test('后端目录：列表按修改时间倒序、带大小与时间', async () => {
  const h = await bootTracked({})
  await postJson(h, '/api/base/plr/save', { filename: 'a.plr', base64: PLR_B64 })
  await new Promise((r) => setTimeout(r, 1100)) // 列表精度到秒，隔开一秒才能看出顺序
  await postJson(h, '/api/base/plr/save', { filename: 'b.plr', base64: PLR_B64 })
  const list = await json(await fetch(h.base + '/api/base/plr/list', H))
  assert.deepEqual(list.files.map((f) => f.filename), ['b.plr', 'a.plr'])
  assert.equal(list.files[0].size, PLR_BYTES.length)
  assert.match(list.files[0].lastModified, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
})

test('后端目录：不同服务器互不串目录', async () => {
  const h = await bootTracked({})
  await postJson(h, '/api/base/plr/save', { filename: 'a.plr', base64: PLR_B64 })
  // 换一台服务器（这里用未注册的 id → 404，说明服务器必须存在才谈得上目录）
  const res = await fetch(h.base + '/api/base/plr/list', { headers: { 'x-server-id': 'srv-other' } })
  assert.equal(res.status, 404)
})

// ═══════════════ 全量封禁列表（/api/base/bans/list）═══════════════
//
// 这条路由的职责见 index.js 的长注释：不过滤玩家标识，回答"全服共有多少条封禁、最近几条是谁"，
// 供总览「封禁记录」卡与「封禁列表」弹窗使用，并把 TShock 的 .NET Ticks 时间字段换算成毫秒。
//
// 下面所有 ticks 字面量都是先按「(unix_ms + 62135596800000) * 10000」算好的**固定值**
// （对应日期写在注释里），这样期望的毫秒值不依赖被测实现里的换算公式与 epoch 常量——
// 实现若把偏移或量纲写错，这些用例会直接失败，而不是跟着一起错。

/** Unix 毫秒 → .NET Ticks 字符串；**只**用于构造"相对现在"的夹具（固定日期一律用算好的字面量） */
function ticksOf(ms) { return String((ms + 62135596800000) * 10000) }

const MAX_TICKS = '3155378975999999999' // DateTime.MaxValue.Ticks：TShock 用它的结束时间表示永久封禁
const BANS_PATH = '/v3/bans/list'
/** 按 identifier 建索引：bans 是按开始时间倒序的，用标识取值比按下标取值稳 */
const byId = (bans) => Object.fromEntries(bans.map((b) => [b.identifier, b]))

test('封禁列表：正常路径 —— ticks 换算成毫秒、字段映射，并按开始时间倒序', async () => {
  const h = await bootTracked({
    // 上游故意按"开始时间正序"给：旧版前端直接 slice 取前 3 条，所以顺序必须由本路由重排
    dllReply: () => ({
      ok: true,
      status: 200,
      data: {
        bans: [
          {
            identifier: 'acc:alice', reason: '刷物品', banning_user: 'console', ticket_number: 7,
            start_date_ticks: '637134336000000000', // 2020-01-01T00:00:00Z
            end_date_ticks: '637134768000000000',   // 2020-01-01T12:00:00Z
          },
          {
            identifier: 'uuid:1111-2222', reason: '外挂', banning_user: 'admin', ticket_number: 8,
            start_date_ticks: '637291584000000000', // 2020-07-01T00:00:00Z
            end_date_ticks: '662065056000000000',   // 2099-01-01T00:00:00Z
          },
          {
            // reason / banning_user 上游没给：必须落成空串，模板里才不会显示 "undefined"
            identifier: 'ip:1.2.3.4', ticket_number: 9,
            start_date_ticks: '637450560000000000', // 2021-01-01T00:00:00Z
            end_date_ticks: '637450884000000000',   // 2021-01-01T09:00:00Z
          },
        ],
      },
    }),
  })

  const res = await fetch(h.base + '/api/base/bans/list', H)
  assert.equal(res.status, 200)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].pathname, BANS_PATH, '全量列表必须读 TShock 的 /v3/bans/list')
  const d = await json(res)

  assert.equal(d.ok, true)
  assert.equal(typeof d.nowMs, 'number')
  assert.ok(Math.abs(d.nowMs - Date.now()) < 60000, 'nowMs 应是本次请求的时刻')
  assert.equal(d.total, 3)

  // 开始时间倒序：2021-01-01 > 2020-07-01 > 2020-01-01
  assert.deepEqual(d.bans.map((b) => b.identifier), ['ip:1.2.3.4', 'uuid:1111-2222', 'acc:alice'])
  assert.deepEqual(d.bans.map((b) => b.startMs), [1609459200000, 1593561600000, 1577836800000])
  assert.equal(d.activeCount, 1, '三条里只有 2099 年到期的那条还没过期')

  const newest = d.bans[0]
  assert.equal(newest.startMs, 1609459200000)
  assert.equal(newest.endMs, 1609491600000)
  assert.equal(newest.permanent, false)
  assert.equal(newest.expired, true)
  assert.equal(newest.reason, '', '上游缺 reason 时是空串')
  assert.equal(newest.operator, '', '上游缺 banning_user 时是空串')
  assert.equal(newest.ticket, 9)

  const oldest = d.bans[2]
  assert.equal(oldest.startMs, 1577836800000)
  assert.equal(oldest.endMs, 1577880000000)
  assert.equal(oldest.permanent, false)
  assert.equal(oldest.expired, true)
  assert.equal(oldest.reason, '刷物品')
  assert.equal(oldest.operator, 'console', 'banning_user 映射到 operator')
  assert.equal(oldest.ticket, 7)
})

test('封禁列表：数字型 ticks 与 PascalCase 字段同样认（DLL 侧两种序列化都出现过）', async () => {
  const h = await bootTracked({
    dllReply: () => ({
      ok: true,
      status: 200,
      data: {
        bans: [{
          Identifier: 'acc:bob', Reason: '测试', BanningUser: 'op',
          StartDateTicks: 637134336000000000, // 2020-01-01T00:00:00Z（数字，不是字符串）
          EndDateTicks: 662065056000000000,   // 2099-01-01T00:00:00Z
          TicketNumber: 3,
        }],
      },
    }),
  })

  const d = await json(await fetch(h.base + '/api/base/bans/list', H))
  assert.equal(d.total, 1)
  const b = d.bans[0]
  assert.equal(b.identifier, 'acc:bob')
  assert.equal(b.reason, '测试')
  assert.equal(b.operator, 'op')
  assert.equal(b.startMs, 1577836800000)
  assert.equal(b.endMs, 4070908800000)
  assert.equal(b.permanent, false)
  assert.equal(b.expired, false)
  assert.equal(b.ticket, 3)
})

test('封禁列表：永久封禁（DateTime.MaxValue.Ticks）→ permanent 且 endMs 为 null、永不算过期', async () => {
  /*
   * MaxValue 不是"空值"：换算成毫秒是公元 9999 年，只判 endMs == null 会把它显示成 9999 年到期。
   * 判定见 index.js 的 isPermanentTicks，容差 1e4 ticks 是因为 3.15e18 量级上 JS 双精度的
   * 间隔约 512 —— 差 1 tick 的两个数在 double 上根本是同一个值（MAX-10001 === MAX-10000 为 true），
   * 所以边界只能测到 1e4 这一档，再细的"紧邻"在这个数值量级上不可分辨。
   */
  const ban = (identifier, end) => ({
    identifier, reason: 'r', banning_user: 'o', ticket_number: 1,
    start_date_ticks: '637134336000000000', // 2020-01-01T00:00:00Z
    end_date_ticks: end,
  })
  const h = await bootTracked({
    dllReply: () => ({
      ok: true,
      status: 200,
      data: {
        bans: [
          ban('acc:max-str', MAX_TICKS),                        // 字符串形态
          ban('acc:max-num', 3155378975999999999),              // 数字形态
          ban('acc:at-tolerance', 3155378975999999999 - 10000), // 正好落在容差边界上 → 仍算永久
          ban('acc:below-tolerance', 3155378975999999999 - 100000), // 掉出容差 → 不算永久
        ],
      },
    }),
  })

  const d = await json(await fetch(h.base + '/api/base/bans/list', H))
  const m = byId(d.bans)
  for (const id of ['acc:max-str', 'acc:max-num', 'acc:at-tolerance']) {
    assert.equal(m[id].permanent, true, id + ' 应判为永久')
    assert.equal(m[id].endMs, null, id + ' 的到期时间必须是 null（前端据此显示"永久"）')
    assert.equal(m[id].expired, false, id + ' 永久封禁永远不算过期')
  }

  const below = m['acc:below-tolerance']
  assert.equal(below.permanent, false, '掉出容差就不算永久')
  assert.equal(below.endMs, 253402300799990, '按普通时间换算（公元 9999 年）')
  assert.equal(below.expired, false, '9999 年才到期，当然不算已过期')
  assert.equal(d.activeCount, 4, '四条都不算过期')
})

test('封禁列表：到期时间在过去算已过期、在未来算未过期', async () => {
  const now = Date.now()
  const h = await bootTracked({
    dllReply: () => ({
      ok: true,
      status: 200,
      data: {
        bans: [
          { // 2020-01-01T12:00:00Z，早已到期
            identifier: 'acc:past', reason: '', banning_user: '', ticket_number: 1,
            start_date_ticks: '637134336000000000', end_date_ticks: '637134768000000000',
          },
          { // 2099-01-01T00:00:00Z
            identifier: 'acc:future', reason: '', banning_user: '', ticket_number: 2,
            start_date_ticks: '637134336000000000', end_date_ticks: '662065056000000000',
          },
          { // 一分钟后到期：留 60s 余量，避开"路由取 now"与"测试取 now"之间的那几毫秒抖动
            identifier: 'acc:soon', reason: '', banning_user: '', ticket_number: 3,
            start_date_ticks: '637134336000000000', end_date_ticks: ticksOf(now + 60000),
          },
        ],
      },
    }),
  })

  const d = await json(await fetch(h.base + '/api/base/bans/list', H))
  const m = byId(d.bans)
  assert.equal(m['acc:past'].permanent, false)
  assert.equal(m['acc:past'].expired, true)
  assert.equal(m['acc:past'].endMs, 1577880000000)

  const future = m['acc:future']
  assert.equal(future.permanent, false, '2099 年到期只是普通封禁，不是永久')
  assert.equal(future.expired, false)
  assert.equal(future.endMs, 4070908800000)

  const soon = m['acc:soon']
  assert.equal(soon.permanent, false)
  assert.equal(soon.expired, false, '还差一分钟才到期，不能算已过期')
  assert.equal(d.activeCount, 2, '2099 与"一分钟后到期"这两条都没过期')
})

test('封禁列表：到期时刻正好等于 nowMs 时算已过期（判据是 <= 而不是 <，靠冻结时钟才分辨得出）', async () => {
  /*
   * 为什么非要冻时钟：真实时钟下 end_date_ticks 是按"测试取到的 now"算的，
   * 而路由里的 now = Date.now() 总要晚几毫秒，于是 endMs 落在 now 之前——
   * `<=` 和 `<` 表现完全一样，判据写错也测不出来（本用例第一版就是这样，白白放过了
   * "把 <= 改成 <" 这个变异）。冻结时钟让 endMs 与路由的 now 是**同一个毫秒**，
   * 这时只有含等号的判据才会判成已过期。
   * 与上面两条 IP 归属地用例一样：改全局（那里是 fetch，这里是 Date.now）必须存旧值并在 finally 里还原。
   */
  const frozen = 1767225600000 // 2026-01-01T00:00:00Z
  const realNow = Date.now
  Date.now = () => frozen
  try {
    const h = await bootTracked({
      dllReply: () => ({
        ok: true,
        status: 200,
        data: {
          bans: [{
            identifier: 'acc:exact-now', reason: '', banning_user: '', ticket_number: 1,
            start_date_ticks: '637134336000000000',
            end_date_ticks: ticksOf(frozen), // endMs === frozen === 路由里的 now
          }],
        },
      }),
    })

    const d = await json(await fetch(h.base + '/api/base/bans/list', H))
    assert.equal(d.nowMs, frozen, '时钟冻结后 nowMs 应正好是冻结值')
    assert.equal(d.bans[0].endMs, frozen)
    assert.equal(d.bans[0].permanent, false)
    assert.equal(d.bans[0].expired, true, 'endMs == nowMs 必须算已过期（判据含等号）')
    assert.equal(d.activeCount, 0)
  } finally {
    Date.now = realNow
  }
})

test('封禁列表：total 数全部条数、activeCount 只数未过期（1 永久 + 1 未过期 + 1 已过期 → 3 / 2）', async () => {
  const h = await bootTracked({
    dllReply: () => ({
      ok: true,
      status: 200,
      data: {
        bans: [
          { // 已过期（2021-01-01T09:00Z 到期），开始时间最新
            identifier: 'acc:expired', reason: 'x', banning_user: 'o', ticket_number: 1,
            start_date_ticks: '637450560000000000', end_date_ticks: '637450884000000000',
          },
          { // 未过期（2099 年）
            identifier: 'acc:active', reason: 'x', banning_user: 'o', ticket_number: 2,
            start_date_ticks: '637291584000000000', end_date_ticks: '662065056000000000',
          },
          { // 永久封禁：没到期，所以也算 active
            identifier: 'acc:forever', reason: 'x', banning_user: 'o', ticket_number: 3,
            start_date_ticks: '637134336000000000', end_date_ticks: MAX_TICKS,
          },
        ],
      },
    }),
  })

  const d = await json(await fetch(h.base + '/api/base/bans/list', H))
  assert.equal(d.total, 3, 'total 是全部条数，不因过期而减少')
  assert.equal(d.activeCount, 2, 'activeCount 只数未过期：永久那条算在内')
  assert.deepEqual(d.bans.map((b) => b.identifier), ['acc:expired', 'acc:active', 'acc:forever'])
  assert.deepEqual(d.bans.map((b) => b.expired), [true, false, false])
  assert.deepEqual(d.bans.map((b) => b.permanent), [false, false, true])
})

test('封禁列表：上游失败时透传同样的状态码与错误文案（403 缺 rest.viewbans 就是这条）', async () => {
  let reply = { ok: false, status: 403, data: { error: '缺少权限：rest.viewbans' } }
  const h = await bootTracked({ dllReply: () => reply })

  const res = await fetch(h.base + '/api/base/bans/list', H)
  assert.equal(res.status, 403, '上游 403 必须原样透出，前端才能提示"缺 rest.viewbans 权限"')
  assert.equal((await json(res)).error, '缺少权限：rest.viewbans')

  // 上游只给 message 字段也认
  reply = { ok: false, status: 401, data: { message: '未授权' } }
  assert.equal((await json(await fetch(h.base + '/api/base/bans/list', H))).error, '未授权')

  // 上游什么都没说 → 用统一文案，且不能假装成功（200 + 空列表会让前端又显示"暂无封禁记录"）
  reply = { ok: false, status: 502, data: {} }
  const r3 = await fetch(h.base + '/api/base/bans/list', H)
  assert.equal(r3.status, 502)
  assert.equal((await json(r3)).error, '读取封禁列表失败')

  // 连 status 都没有 → 502
  reply = { ok: false }
  assert.equal((await fetch(h.base + '/api/base/bans/list', H)).status, 502)
})

test('封禁列表：缺失上游列表必须报错，明确的空数组才表示无封禁', async () => {
  let reply = { ok: true, status: 200, data: {} }
  const h = await bootTracked({ dllReply: () => reply })
  assert.equal((await fetch(h.base + '/api/base/bans/list', H)).status, 502)
  reply = { ok: true, status: 200, data: { Bans: [] } }
  const empty = await json(await fetch(h.base + '/api/base/bans/list', H))
  assert.equal(empty.total, 0)
  assert.deepEqual(empty.bans, [])
  reply = { ok: true, status: 200 }
  assert.equal((await fetch(h.base + '/api/base/bans/list', H)).status, 502)
})

test('封禁列表：上游 bans 是非数组（对象）时不许崩掉路由（明确回 502 + 可读文案）', async () => {
  let reply = { ok: true, status: 200, data: { bans: { 'acc:x': 'y' } } }
  const h = await bootTracked({ dllReply: () => reply })

  const res = await fetch(h.base + '/api/base/bans/list', H)
  const d = await json(res)
  /*
   * 这里刻意回 502，而不是"当成空列表返回 200"：
   * 静默退化成「暂无封禁记录」正是旧版那个 bug 的表现——用户看到的是"没有封禁"而不是
   * "读不到封禁"，正是本次要修掉的症状，所以格式异常必须显式报错、由前端显示出来。
   * index.js 里已有显式守卫（不再靠 all.map 抛 TypeError 兜住），错误文案是可读中文。
   * 另外"缺 bans 字段"走的是另一条分支：返回 200 + 空数组（那确实是"没有封禁"）。
   */
  assert.equal(res.status, 502)
  assert.equal(typeof d.error, 'string')
  assert.ok(d.error.length > 0, '错误体里要说得出原因，便于排查')

  // 而且是"这一条请求失败"，不是把路由/进程弄坏：上游恢复正常后必须立刻能正常返回
  reply = { ok: true, status: 200, data: { bans: [{ identifier: 'acc:ok', start_date_ticks: '637134336000000000', end_date_ticks: MAX_TICKS }] } }
  const after = await json(await fetch(h.base + '/api/base/bans/list', H))
  assert.equal(after.ok, true)
  assert.equal(after.total, 1)
  assert.equal(after.bans[0].identifier, 'acc:ok')
})

test('封禁列表：同样挂在 admin 之后（鉴权未通过时 401 且不去读上游）', async () => {
  const h = await bootTracked({ noAdmin: true })
  const res = await fetch(h.base + '/api/base/bans/list', H)
  assert.equal(res.status, 401)
  assert.equal(h.calls.length, 0, '鉴权没过就不该去读服务器的封禁列表')
})


test('combined ban entries use one server query and force a globally post-ban response', async () => {
  const h = await bootTracked({ dllReply: () => ({ ok: true, status: 200, data: { entries: [], total: 0, scope: 'all', afterBan: true } }) });
  const response = await fetch(h.base + '/api/base/bans/entries?scope=all&page=2&pageSize=20&afterBan=true&identifier=acc:spoof&since=0', H);
  assert.equal(response.status, 200);
  assert.equal((await json(response)).afterBan, true);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.calls[0].params, { scope: 'all', page: 2, pageSize: 20 });
  assert.equal(h.calls[0].server.id, SERVER.id);
  assert.equal((await fetch(h.base + '/api/base/bans/entries?scope=all&afterBan=false', H)).status, 400);
  assert.equal((await fetch(h.base + '/api/base/bans/entries?scope=all&page=0', H)).status, 400);
  assert.equal(h.calls.length, 1);
});
test('combined entries reject old collectors without enforced post-ban global semantics', async () => {
  const h = await bootTracked({ dllReply: () => ({ ok: true, status: 200, data: { entries: [], total: 0 } }) });
  assert.equal((await fetch(h.base + '/api/base/bans/entries?scope=all', H)).status, 502);
  for (const options of [{ noAuth: true }, { noAdmin: true }]) {
    const denied = await bootTracked(options);
    assert.equal((await fetch(denied.base + '/api/base/bans/entries?scope=all', H)).status, 401);
    assert.equal(denied.calls.length, 0);
  }
});

test('player bans include every requested UUID, preserve account case and support legacy single UUID', async () => {
  const bans = ['acc:Alice', 'acc:alice', 'uuid:ABC', 'uuid:DEF', 'uuid:OTHER'].map((identifier, i) =>
    ({ identifier, ticket_number: i + 1, start_date_ticks: 638000000000000000 }))
  const h = await bootTracked({ dllReply: () => ({ ok: true, status: 200, data: { bans } }) })
  for (const [params, expected] of [['uuid=ABC', ['acc:Alice', 'uuid:ABC']],
    ['uuids=abc,def', ['acc:Alice', 'uuid:ABC', 'uuid:DEF']]]) {
    const response = await fetch(h.base + '/api/base/players/bans?player=Alice&' + params, H)
    assert.equal(response.status, 200)
    assert.deepEqual((await json(response)).bans.map(row => row.identifier), expected)
  }
})

test('reserved names enter the dedicated detail path and legacy destructive GETs never reach older DLLs', async () => {
  const h = await bootTracked()
  for (const player of ['ban','Ban','list','export-all','delete','group','uuid','kick','unban','rename','password','clearcharacter','unverified','duplicateips','allduplicateips','bans','export','export-list','import-from-server','has-character']) {
    const res = await fetch(h.base + '/api/base/players/by-name/detail?player=' + player, H)
    assert.equal(res.status, 200)
    assert.equal(h.calls.at(-1).pathname, '/data/base/players/detail')
    assert.equal(h.calls.at(-1).params.player, player)
  }
  for (const path of ['delete', 'clearcharacter'])
    assert.equal((await fetch(h.base + '/api/base/players/' + path + '?player=42', H)).status, 409)
  assert.equal(h.calls.length, 20)
})

test('single reset checks server, name, ID and response before reporting success', async () => {
  const h = await bootTracked({ dllReply: () => ({ ok: true, status: 200, data: { player: 'Alice', rowsAffected: 1, archive: 'saved' } }) })
  const clear = extra => fetch(h.base + '/api/base/players/manage', { method: 'POST', headers: { ...H.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverId: SERVER.id, action: 'clear', player: 'Alice', accountId: 42, ...extra }) })
  assert.equal((await clear({ serverId: 'elsewhere' })).status, 409)
  assert.equal((await clear({ accountId: undefined })).status, 400)
  assert.equal(h.calls.length, 0)
  assert.equal((await clear()).status, 200)
  assert.deepEqual(h.calls[0].body, { player: 'Alice', action: 'clear', accountId: 42 })
})

test('面板解封保留历史，用登录账号署名，忽略旧客户端删除参数和伪造操作者', async () => {
  const startTicks = 639335002000000000, releasedTicks = startTicks + 600000000
  const row = { ticket_number: 813, identifier: 'acc:Alice', reason: '测试', banning_user: 'AntiCheat',
    start_date_ticks: startTicks, end_date_ticks: releasedTicks }
  let originalEndTicks = 3155378976000000000
  const h = await bootTracked({
    user: { username: '复核员', usergroup: 'subadmin', serverPermissions: { 'srv-1': ['base.ui.bans', 'base.ui.players'] } },
    dllReply: path => path === '/v3/bans/list' ? { ok: true, data: { bans: [row] } } :
      { ok: true, data: { ticket: 813, fullDelete: false, release: { startTicks, releasedTicks, originalEndTicks } } }
  })
  const read = suffix => fetch(h.base + '/api/base/' + suffix, H).then(json)
  const unban = await read('players/unban?ticket=813&fullDelete=true&operator=伪造')
  assert.equal(unban.warning, undefined)
  assert.deepEqual(h.calls[0].params, { ticket: '813', fullDelete: 'false' })
  const list = await read('bans/list')
  assert.equal(list.activeCount, 0)
  assert.equal(list.total, 1)
  const [released] = list.bans
  assert.equal(released.releasedBy, '复核员')
  assert.equal(released.operator, 'AntiCheat')
  assert.equal(released.originalEndMs, null)
  assert.equal(released.releasedAt, released.endMs)
  const player = await read('players/bans?player=Alice')
  assert.equal(player.banned, false)
  assert.deepEqual(player.bans, [released])
  row.start_date_ticks += 10000000
  assert.equal((await read('bans/list')).bans[0].releasedBy, undefined)
  row.start_date_ticks = startTicks
  row.end_date_ticks += 10000000
  assert.equal((await read('bans/list')).bans[0].releasedBy, undefined)
})

test('解封失败不附会操作者，旧版接收端缺少回执时告知操作者未保存', async () => {
  let data = { status: '409', error: '已过期' }
  const h = await bootTracked({dllReply: () => ({ok:true, status:200, data})})
  const unban = () => fetch(h.base + '/api/base/players/unban?ticket=12', H)
  assert.equal((await unban()).status, 409)
  data = { ticket:12, fullDelete:false }
  assert.match((await (await unban()).json()).warning, /解封已生效/)
  data = { bans: [{ ticket_number:12, identifier:'acc:b', start_date_ticks:638000000000000000, end_date_ticks:638100000000000000 }] }
  const result = await fetch(h.base + '/api/base/bans/list', H).then(json)
  assert.equal(result.bans[0].expired, true)
  assert.equal(result.bans[0].releasedBy, undefined)
})
