import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import express from 'express'
import bcrypt from 'bcryptjs'
import { Context } from '@deepseek-ai/cordis'
import { apply, AuthService, hashPassword, signToken } from '../index.js'
import { apply as applyBase } from '../../base/index.js'
import { apply as applyAntiCheat } from '../../anti-cheat/index.js'
import { apply as applyQq } from '../../qq-serve/bind/index.js'
import { apply as applyStatus } from '../../status-panel/index.js'
import { apply as applyTasks } from '../../task-scheduler/index.js'
import { apply as applyWeb } from '../../web/index.js'

// Existing tests explicitly reproduce legacy defaults; new subadmins themselves have none.
function scoped(ctx, extras = [], ids = ['b']) {
  const baseline = ctx.auth.access.entries('modules').filter(m => m.grantable !== false && !m.superadminOnly && m.roles.includes('subadmin'));
  const permissions = [...new Set([...baseline.map(m => m.permission), ...extras])];
  return { globalPermissions: permissions.filter(p => ctx.auth.access.entries('modules').find(m => m.permission === p)?.scope === 'global'), serverPermissions: Object.fromEntries(ids.map(id => [id, permissions.filter(p => ctx.auth.access.isServerScoped(ctx.auth.access.permissionIndex.get(p)))])) };
}

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'tsweb-permissions-'))
  const ctx = new Context()
  const app = express()
  app.use(express.json())
  ctx.webServer = { app }
  ctx.paths = { dataOf: name => path.join(dir, name) }
  ctx.terminal = { register() {} }
  ctx.logger = { info() {}, warn() {}, error() {} }
  await apply(ctx)
  const servers = [{ id: 'a', name: 'A', enabled: true }, { id: 'b', name: 'B', enabled: true }]
  ctx.servers = { list: async () => servers, getRaw: id => servers.find(s => s.id === id) }
  ctx.auth.serverExists = id => !!ctx.servers.getRaw(id)
  const calls = []
  ctx.tshock = { fetchFor: async (server, endpoint, params) => {
    calls.push({ id: server.id, endpoint, params })
    return { ok: true, status: 200, data: { ok: true, serverId: server.id, users: [], config: {} } }
  } }
  applyBase(ctx)
  await applyAntiCheat(ctx)
  const disposeStatus = await applyStatus(ctx)
  const disposeTasks = await applyTasks(ctx)
  app.get('/test/server/:id', ctx.auth.verifyAuth(), ctx.auth.requireServerManager(), (req, res) => res.json({ id: req.headers['x-server-id'] }))
  app.post('/test/scoped', ctx.auth.verifyAuth(), ctx.auth.requireServerManager(), (req, res) => res.json({ id: req.headers['x-server-id'] }))
  app.post('/test/backend', ctx.auth.verifyAuth(), ctx.auth.requireAdmin(), (_req, res) => res.json({ ok: true }))
  await ctx.auth.createAccount('root', 'root-pass', 'superadmin')
  await ctx.auth.createAccount('manager', 'pass', 'admin')
  await ctx.auth.createAccount('limited', 'pass', 'subadmin', { serverId: 'b', ...scoped(ctx) })
  const http = app.listen(0, '127.0.0.1')
  await new Promise(resolve => http.once('listening', resolve))
  const base = `http://127.0.0.1:${http.address().port}`
  const tokens = Object.fromEntries(await Promise.all(['root', 'manager', 'limited'].map(async name => [name, await ctx.auth.issueToken(await ctx.auth.getAccount(name))])))
  t.after(async () => {
    await disposeStatus?.()
    await disposeTasks?.()
    await new Promise(resolve => http.close(resolve))
    await ctx.dispose?.()
    // Windows can report ENOTEMPTY while the last audit file handle is closing.
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  async function request(url, { user = 'root', method = 'GET', body, headers = {} } = {}) {
    const response = await fetch(base + url, { method, headers: { ...(tokens[user] ? { Authorization: `Bearer ${tokens[user]}` } : {}), 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: response.status, data: await response.json() }
  }
  return { ctx, dir, calls, tokens, request }
}

test('personal grants open real backend functions and UI together, retain explicitly migrated defaults, and enforce multiple-server scope', async t => {
  const { ctx, request, tokens } = await fixture(t)
  const permission = 'base.ui.player-tools'
  assert.equal((await request('/api/base/presets/list', { user: 'limited' })).status, 403)
  await ctx.auth.updateRole('limited', 'subadmin', 'b', scoped(ctx, [permission], ['a', 'b']))
  assert.equal((await request('/api/base/presets/list', { user: 'limited' })).status, 200, 'existing token sees the new grant')
  for (const serverId of ['a', 'b']) {
    const context = await request('/api/ui/context', { user: 'limited', method: 'POST', body: { serverId } })
    assert.equal(context.data.features['base:player-tools'], true)
    for (const id of ctx.auth.access.entries('features').find(f => f.id === 'base:player-tools').requires) {
      assert.equal(context.data.actions[id], true, id)
    }
    assert.equal((await request('/api/base/players/list', { user: 'limited', headers: { 'x-server-id': serverId } })).status, 200)
    assert.equal((await request('/api/base/plr/list', { user: 'limited', headers: { 'x-server-id': serverId } })).status, 200)
  }
  assert.equal((await request('/api/base/plr/list', { user: 'limited', headers: { 'x-server-id': 'other' } })).status, 403)
  await ctx.auth.updateRole('limited', 'subadmin', 'b', scoped(ctx))
  assert.equal((await ctx.auth.authenticateToken(tokens.limited)).usergroup, 'subadmin')
  assert.equal((await request('/api/base/presets/list', { user: 'limited' })).status, 403)
  assert.equal((await request('/api/base/players/list', { user: 'limited' })).status, 200, 'explicit fixture baseline is retained by this update')
  assert.equal((await request('/api/base/plr/list', { user: 'limited', headers: { 'x-server-id': 'a' } })).status, 403)
  assert.equal((await request('/api/ui/context', { user: 'limited', method: 'POST', body: { serverId: 'b' } })).data.features['base:player-tools'], false)
})

test('blank preset accepts module grants only and refuses individual API permissions', async t => {
  const { ctx, tokens, request } = await fixture(t)
  await assert.rejects(ctx.auth.createAccount('api-only', 'pass', 'subadmin', { serverPermissions: { b: ['base.get.base.plr.list'] } }), /权限/)
  await ctx.auth.createAccount('blank', 'pass', 'subadmin', {})
  tokens.blank = await ctx.auth.issueToken(await ctx.auth.getAccount('blank'))
  assert.equal((await request('/api/base/plr/list', { user: 'blank' })).status, 403)
  assert.equal((await request('/api/base/players/list', { user: 'blank' })).status, 403)
  assert.equal((await request('/api/base/plr/list', { user: 'blank', headers: { 'x-server-id': 'a' } })).status, 403)
  let context = await request('/api/ui/context', { user: 'blank', method: 'POST', body: { serverId: 'b' } })
  assert.equal(context.data.features['base:player-tools'], false)
  await ctx.auth.updateRole('blank', 'subadmin', null, { serverPermissions: { b: ['base.ui.player-tools'] } })
  context = await request('/api/ui/context', { user: 'blank', method: 'POST', body: { serverId: 'b' } })
  assert.equal(context.data.features['base:player-tools'], true)
  assert.equal((await request('/api/base/presets/list', { user: 'blank' })).status, 200)
  assert.equal((await request('/api/auth/accounts', { user: 'blank' })).status, 403)
  await assert.rejects(ctx.auth.updateRole('blank', 'subadmin', null, { globalPermissions: ['*'] }), /权限/)
  await assert.rejects(ctx.auth.updateRole('blank', 'subadmin', null, { globalPermissions: ['unknown'] }), /权限/)
  await assert.rejects(ctx.auth.updateRole('blank', 'subadmin', null, { globalPermissions: ['accounts.permissions'] }), /权限/)
  assert.equal((await ctx.auth.authenticateToken(tokens.root)).usergroup, 'superadmin')
})

test('web sidebar delegation uses real icon routes and the same context policy; foreign requests cannot forge a legacy guard pass', async t => {
  const { ctx, tokens, request } = await fixture(t)
  await applyWeb(ctx)
  await ctx.auth.createAccount('designer', 'pass', 'subadmin', { globalPermissions: ['web.ui.sidebar'] })
  tokens.designer = await ctx.auth.issueToken(await ctx.auth.getAccount('designer'))
  const context = await request('/api/ui/context', { user: 'designer', method: 'POST', body: {} })
  assert.equal(context.data.features['web:sidebar'], true)
  const current = await request('/api/web/sidebar', { user: 'designer' })
  assert.equal((await request('/api/web/sidebar', { user: 'designer', method: 'PUT', body: current.data })).status, 200)
  assert.equal((await request('/api/web/sidebar/icons', { user: 'designer' })).status, 200)
  assert.equal((await request('/test/backend', { user: 'designer', method: 'POST', body: { policyChecked: true }, headers: { 'x-authorized': 'true' } })).status, 403)
})

test('failed permission persistence rolls back the in-memory account and keeps authorization unchanged', async t => {
  const { ctx, tokens } = await fixture(t)
  const save = ctx.auth.persistAccounts
  ctx.auth.persistAccounts = async () => { throw new Error('disk unavailable') }
  await assert.rejects(ctx.auth.updateRole('limited', 'subadmin', null, { serverPermissions: { a: ['base.ui.player-tools'] } }), /disk unavailable/)
  ctx.auth.persistAccounts = save
  const user = await ctx.auth.authenticateToken(tokens.limited)
  assert.equal(user.usergroup, 'subadmin')
  assert.equal(user.serverId, 'b')
  assert.equal(user.serverPermissions.b.includes('base.ui.player-tools'), false)
})

test('identity provider replacement and disposal preserve mounted API contracts and personal grants', async t => {
  const { ctx, request } = await fixture(t)
  await ctx.auth.updateRole('limited', 'subadmin', 'b', scoped(ctx, ['base.ui.player-tools']))
  const access = ctx.auth.access, revision = access.revision
  const first = ctx.auth.registerIdentityProvider({})
  const provider = {}, second = ctx.auth.registerIdentityProvider(provider)
  first()
  assert.equal(ctx.auth.identityProvider, provider)
  second()
  assert.equal(ctx.auth.identityProvider, null)
  assert.equal(ctx.auth.access, access)
  assert.equal(access.revision, revision)
  assert.equal((await request('/api/base/presets/list', { user: 'limited' })).status, 200)
  const context = await request('/api/ui/context', { user: 'limited', method: 'POST', body: { serverId: 'b' } })
  assert.equal(context.data.features['base:player-tools'], true)
})

test('uncommitted permission grants stay invisible while persistence is pending or fails', async t => {
  const { ctx, tokens, request } = await fixture(t)
  let rejectSave, started
  const saving = new Promise(resolve => { started = resolve })
  const persist = ctx.auth.persistAccounts
  ctx.auth.persistAccounts = () => { started(); return new Promise((_resolve, reject) => { rejectSave = reject }) }
  const mutation = ctx.auth.updateRole('limited', 'subadmin', 'b', scoped(ctx, ['base.ui.player-tools']))
  const rejected = assert.rejects(mutation, /disk unavailable/)
  await saving
  assert.equal((await ctx.auth.authenticateToken(tokens.limited)).serverPermissions.b.includes('base.ui.player-tools'), false)
  assert.equal((await request('/api/base/presets/list', { user: 'limited' })).status, 403)
  rejectSave(new Error('disk unavailable'))
  await rejected
  ctx.auth.persistAccounts = persist
  assert.equal((await ctx.auth.authenticateToken(tokens.limited)).serverPermissions.b.includes('base.ui.player-tools'), false)
  await ctx.auth.updateRole('limited', 'subadmin', 'b', scoped(ctx, ['base.ui.player-tools']))
  assert.equal((await request('/api/base/presets/list', { user: 'limited' })).status, 200)
})

test('roles: global mutations are superadmin-only; server APIs scope subadmin even without a selected header', async t => {
  const { request, calls } = await fixture(t)
  for (const user of ['root', 'manager', 'limited']) {
    assert.equal((await request('/test/backend', { user, method: 'POST' })).status, user === 'root' ? 200 : 403)
    assert.equal((await request('/api/auth/accounts', { user })).status, user === 'root' ? 200 : 403)
    assert.equal((await request('/api/base/presets/list', { user })).status, user === 'root' ? 200 : 403)
    const own = await request('/api/base/players/list', { user })
    assert.equal(own.status, 200)
    assert.equal(own.data.serverId, user === 'limited' ? 'b' : 'a')
  }
  const before = calls.length
  for (const options of [
    { headers: { 'x-server-id': 'a' } },
    { body: { serverId: 'a' } },
    { body: { serverIds: ['b', 'a'] } },
    { body: { serverIds: ['a'] }, headers: { 'x-server-id': 'b' } },
  ]) assert.equal((await request('/test/scoped', { user: 'limited', method: 'POST', ...options })).status, 403)
  assert.equal((await request('/test/scoped?serverId=a', { user: 'limited', method: 'POST' })).status, 403)
  assert.equal((await request('/test/server/a', { user: 'limited' })).status, 403)
  assert.equal((await request('/api/anticheat/config', { user: 'limited', headers: { 'x-server-id': 'a' } })).status, 403)
  assert.equal((await request('/api/anticheat/config', { user: 'anonymous' })).status, 401)
  assert.equal(calls.length, before, 'denied requests must never reach a game server')
  assert.equal((await request('/api/anticheat/config', { user: 'limited' })).status, 200)
  assert.equal(calls.at(-1).id, 'b')
})

test('subadmin lists, audit and empty/all bulk pushes stay on its assigned server', async t => {
  const { ctx, request } = await fixture(t)
  for (const plugin of ['status-panel', 'task-scheduler']) {
    const status = await request(`/api/${plugin}/status`, { user: 'limited' })
    assert.equal(status.status, 200)
    assert.deepEqual(status.data.servers.map(s => s.id ?? s.serverId), ['b'])
    if (plugin === 'status-panel') continue // This plugin now saves directly to the selected game server; no push route.
    for (const body of [{}, { onlyPending: true }, { serverIds: [] }]) {
      const pushed = await request(`/api/${plugin}/push`, { user: 'limited', method: 'POST', body })
      assert.equal(pushed.status, 200)
      const results = pushed.data.push.servers ?? pushed.data.push.results
      assert.ok(results.every(s => (s.id ?? s.serverId) === 'b'))
      assert.ok(pushed.data.push.total <= 1)
    }
    assert.equal((await request(`/api/${plugin}/push`, { user: 'limited', method: 'POST', body: { serverIds: ['a'] } })).status, 403)
  }
  const user = { usergroup: 'subadmin', serverPermissions: { b: ['base.ui.players'] } }
  assert.deepEqual(ctx.auth.filterAudit(user, [
    { serverId: 'a' }, { serverId: 'b' }, { serverIds: ['a', 'b'] }, { serverIds: ['b'] }, { serverIds: 'all' }, {},
  ]), [{ serverId: 'b' }, { serverIds: ['b'] }])
  ctx.auth.serverExists = () => false
  assert.equal((await request('/api/anticheat/config', { user: 'limited' })).status, 403, 'deleted assignment cannot fall back to another server')
})

test('sessions revoke on role, password, deletion and same-name recreation; last superadmin is protected', async t => {
  const { ctx, tokens, request } = await fixture(t)
  await assert.rejects(ctx.auth.updateRole('root', 'admin'), /superadmin/)
  await assert.rejects(ctx.auth.deleteAccount('root'), /superadmin/)
  assert.equal((await request('/api/auth/accounts/manager', { user: 'manager', method: 'PUT', body: { role: 'superadmin' } })).status, 403)
  await ctx.auth.updateRole('manager', 'subadmin', 'a')
  await assert.rejects(ctx.auth.authenticateToken(tokens.manager), /会话/)
  const current = await ctx.auth.issueToken(await ctx.auth.getAccount('manager'))
  await ctx.auth.resetPassword('manager')
  await assert.rejects(ctx.auth.authenticateToken(current), /会话/)
  const old = await ctx.auth.issueToken(await ctx.auth.getAccount('limited'))
  await ctx.auth.deleteAccount('limited')
  await ctx.auth.createAccount('limited', 'pass', 'superadmin')
  await assert.rejects(ctx.auth.authenticateToken(old), /会话/)
  const forgedRole = signToken({ username: 'manager', usergroup: 'superadmin', sessionVersion: (await ctx.auth.getAccount('manager')).sessionVersion }, await ctx.auth.getJwtSecret())
  assert.equal((await ctx.auth.authenticateToken(forgedRole)).usergroup, 'subadmin', 'live account determines privileges')
})

test('different plugin grants on different servers filter aggregate lists and empty batch pushes by the actual operation', async t => {
  const { ctx, request, tokens } = await fixture(t)
  const permissions = ctx.auth.access.entries('modules')
  const task = permissions.find(module => module.owner === 'task-scheduler' && module.scope === 'server').permission
  const status = permissions.find(module => module.owner === 'status-panel' && module.scope === 'server').permission
  await ctx.auth.updateRole('limited', 'subadmin', null, { globalPermissions: [], serverPermissions: { a: [task], b: [status] } })
  for (const [plugin, expected] of [['task-scheduler', 'a'], ['status-panel', 'b']]) {
    const response = await request('/api/' + plugin + '/status', { user: 'limited' })
    assert.equal(response.status, 200)
    assert.deepEqual(response.data.servers.map(server => server.id ?? server.serverId), [expected])
  }
  for (const body of [{}, { serverIds: [] }]) {
    const response = await request('/api/task-scheduler/push', { user: 'limited', method: 'POST', body })
    assert.equal(response.status, 200)
    const rows = response.data.push.servers ?? response.data.push.results
    assert.ok(rows.every(row => (row.id ?? row.serverId) === 'a'))
  }
  assert.equal((await request('/api/task-scheduler/push', { user: 'limited', method: 'POST', body: { serverIds: ['a', 'b'] } })).status, 403)
  const user = await ctx.auth.authenticateToken(tokens.limited)
  assert.equal(ctx.auth.access.authorize(user, ctx.auth.access.action('task-scheduler.post.task.scheduler.push'), 'b'), false)
})

test('permission preset endpoints require hard superadmin authority and snapshot no credentials', async t => {
  const { request } = await fixture(t)
  for (const user of ['manager', 'limited', 'anonymous']) {
    const expected = user === 'anonymous' ? 401 : 403
    assert.equal((await request('/api/auth/permission-presets', { user })).status, expected)
    assert.equal((await request('/api/auth/permission-presets/unknown', { user, method: 'PUT', body: {} })).status, expected)
    assert.equal((await request('/api/auth/permission-presets', { user, method: 'POST', body: { username: 'root', name: 'root' } })).status, expected)
  }
  const saved = await request('/api/auth/permission-presets', { method: 'POST', body: { username: 'limited', name: '指定服' } })
  assert.equal(saved.status, 200)
  const preset = saved.data.preset
  assert.equal(JSON.stringify(preset).includes('password'), false)
  const created = await request('/api/auth/accounts', { method: 'POST', body: { username: 'preset-copy', password: 'pass', role: 'subadmin', presetId: preset.id } })
  assert.equal(created.status, 400, 'snapshots cannot be assigned to individual users')
  const group = (await request('/api/auth/permission-groups', { method: 'POST', body: preset })).data.group
  assert.equal((await request('/api/auth/accounts', { method: 'POST', body: { username: 'preset-copy', password: 'pass', groupId: group.id } })).status, 200)
  const body = { name: '  全服管理  ', role: 'admin', globalPermissions: [], serverPermissions: {} }
  const updated = await request('/api/auth/permission-presets/' + preset.id, { method: 'PUT', body: { ...body, password: 'ignored', id: 'other' } })
  assert.equal(updated.status, 200)
  assert.deepEqual(updated.data.preset, { ...preset, ...body, name: '全服管理' })
  const accounts = (await request('/api/auth/accounts')).data.accounts
  assert.equal(accounts.find(a => a.username === 'preset-copy').role, 'subadmin')
  const fresh = await request('/api/auth/permission-presets', { method: 'POST', body })
  assert.equal(fresh.status, 200)
  assert.notEqual(fresh.data.preset.id, preset.id)
  assert.equal((await request('/api/auth/permission-presets/' + preset.id, { method: 'DELETE' })).status, 200)
  assert.equal((await request('/api/auth/permission-presets/' + preset.id, { method: 'PUT', body })).status, 400)
})

test('old account role is not upgraded; concurrent setup creates only one account', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tsweb-migration-'))
  const ctx = new Context()
  t.after(async () => { await ctx.dispose?.(); await rm(dir, { recursive: true, force: true }) })
  await writeFile(path.join(dir, 'accounts.json'), JSON.stringify({ old: { username: 'old', role: 'admin', passwordHash: hashPassword('pass') } }))
  const auth = new AuthService(ctx, { dataDir: dir })
  assert.equal((await auth.getAccount('old')).role, 'admin')
  await auth.createAccount('new', 'pass', 'admin')
  auth.accounts = null
  assert.equal((await auth.getAccount('new')).role, 'admin')
  await auth.createAccount('blank', 'pass', 'subadmin'); assert.deepEqual(Object.keys((await auth.getAccount('blank')).serverPermissions), [])
  auth.accounts = Object.create(null)
  const result = await Promise.allSettled(['first', 'second'].map(name => auth.createAccount(name, 'pass', 'superadmin', { bootstrap: true })))
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1)
})

test('account wizard works without optional QQ plugin and protects its discovery and checks', async t => {
  const { ctx, request } = await fixture(t)
  assert.equal((await request('/api/auth/accounts')).data.qqBindAvailable, false)
  assert.deepEqual((await request('/api/auth/accounts/qq-options')).data, { available: false, rows: [], total: 0, page: 1, pageSize: 20 })
  const check = body => request('/api/auth/accounts/check', { method: 'POST', body })
  assert.equal((await check({ username: 'new-local' })).data.available, true)
  assert.equal((await check({ username: 'ROOT' })).data.available, false)
  assert.equal((await check({ source: 'qq', qq: '12345678' })).data.available, false)
  const imported = await request('/api/auth/accounts', { method: 'POST', body: { source: 'qq', qq: '12345678', role: 'admin' } })
  assert.equal(imported.status, 400)
  assert.match(imported.data.error, /QQ/)
  assert.equal((await request('/api/auth/accounts', { method: 'POST', body: { source: 'local', username: 'new-local', password: 'secret', role: 'admin' } })).status, 200)
  assert.ok(await ctx.auth.verifyAccount('new-local', 'secret'))
  for (const user of ['manager', 'limited', 'anonymous']) {
    const expected = user === 'anonymous' ? 401 : 403
    assert.equal((await request('/api/auth/accounts/check', { user, method: 'POST', body: { username: 'probe' } })).status, expected)
    assert.equal((await request('/api/auth/accounts/qq-options', { user })).status, expected)
  }
})

test('QQ import rejects numeric admin collisions, projects safe choices and uses canonical logins', async t => {
  const { ctx, request } = await fixture(t)
  await ctx.auth.createAccount('12345678', 'local-secret', 'admin')
  const dispose = applyQq(ctx)
  t.after(() => dispose?.())
  await ctx.qqBind.ready
  const hash = await bcrypt.hash('qq-secret', 4)
  await ctx.qqBind.ledger.bind({ qq: '12345678', username: 'BoundPlayer', passwordHash: hash })
  await ctx.qqBind.ledger.bind({ qq: '87654321', username: 'NoPassword' })
  assert.equal((await request('/api/auth/accounts')).data.qqBindAvailable, true)
  let choices = (await request('/api/auth/accounts/qq-options')).data
  assert.equal(choices.available, true)
  assert.equal(choices.rows.find(row => row.qq === '12345678').available, false)
  assert.match(choices.rows.find(row => row.qq === '12345678').reason, /冲突.*先处理/)
  assert.match(choices.rows.find(row => row.qq === '87654321').reason, /尚未设置密码/)
  assert.equal(JSON.stringify(choices).includes(hash), false)
  assert.deepEqual(Object.keys(choices.rows[0]).sort(), ['available', 'qq', 'reason', 'username'])
  const body = { source: 'qq', qq: '12345678', username: 'IgnoredAlias', password: 'ignored-password', role: 'admin' }
  assert.equal((await request('/api/auth/accounts', { method: 'POST', body })).status, 400)
  await ctx.auth.deleteAccount('12345678')
  assert.equal((await request('/api/auth/accounts/check', { method: 'POST', body: { username: '12345678' } })).data.available, false)
  await assert.rejects(ctx.auth.createAccount('12345678', 'local-secret', 'admin'), /QQ.*重名/)
  const filtered = (await request('/api/auth/accounts/qq-options?keyword=BoundPlayer')).data
  assert.equal(filtered.total, 1)
  assert.equal(filtered.rows[0].available, true)
  assert.equal((await request('/api/auth/accounts', { method: 'POST', body })).data.username, 'BoundPlayer')
  assert.equal((await ctx.auth.getAccount('BoundPlayer')).passwordHash, undefined)
  assert.equal(await ctx.auth.getAccount('IgnoredAlias'), null)
  assert.equal(await ctx.auth.verifyAccount('IgnoredAlias', 'qq-secret'), null)
  for (const identifier of ['BoundPlayer', '12345678']) assert.equal((await ctx.auth.verifyAccount(identifier, 'qq-secret')).username, 'BoundPlayer')
  assert.equal((await request('/api/auth/accounts', { method: 'POST', body })).status, 400)
  await ctx.qqBind.ledger.rename('BoundPlayer', 'RenamedPlayer')
  assert.equal(await ctx.auth.verifyAccount('BoundPlayer', 'qq-secret'), null)
  assert.ok(await ctx.auth.verifyAccount('RenamedPlayer', 'qq-secret'))
  assert.ok(await ctx.auth.verifyAccount('12345678', 'qq-secret'))
  await assert.rejects(ctx.auth.createAccount('RenamedPlayer', 'pass', 'admin'), /重名/)
})

test('QQ options paginate and import rechecks collisions and plugin removal at submission', async t => {
  const { ctx, request } = await fixture(t)
  const dispose = applyQq(ctx)
  t.after(() => dispose?.())
  await ctx.qqBind.ready
  const hash = await bcrypt.hash('qq-secret', 4)
  for (let index = 0; index < 21; index++) await ctx.qqBind.ledger.bind({ qq: String(10000000 + index), username: `Player${index}`, passwordHash: hash })
  const page = (await request('/api/auth/accounts/qq-options?page=2')).data
  assert.equal(page.total, 21)
  assert.equal(page.rows.length, 1)
  assert.equal(page.page, 2)
  const body = { source: 'qq', qq: '10000000', role: 'admin' }
  assert.equal((await request('/api/auth/accounts/check', { method: 'POST', body })).data.available, true)
  await ctx.auth.createAccount('Player0', 'pass', 'admin')
  const collided = await request('/api/auth/accounts', { method: 'POST', body })
  assert.equal(collided.status, 400)
  assert.match(collided.data.error, /冲突/)
  dispose()
  assert.equal((await request('/api/auth/accounts')).data.qqBindAvailable, false)
  assert.equal((await request('/api/auth/accounts/qq-options')).data.available, false)
  assert.equal((await request('/api/auth/accounts', { method: 'POST', body: { source: 'qq', qq: '10000001' } })).status, 400)
  assert.equal((await request('/api/auth/accounts', { method: 'POST', body: { source: 'local', username: 'still-local', password: 'pass', role: 'admin' } })).status, 200)
})

test('availability is advisory: serialized creation rejects concurrent case-insensitive duplicates', async t => {
  const { ctx } = await fixture(t)
  assert.equal((await ctx.auth.checkAccountIdentity({ username: 'Racing' })).available, true)
  const results = await Promise.allSettled(['Racing', 'racing'].map(username => ctx.auth.createAccount(username, 'pass', 'admin')))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.match(results.find(result => result.status === 'rejected').reason.message, /已存在/)
})

test('numeric game usernames cannot shadow an authorized QQ identity', async t => {
  const { ctx } = await fixture(t)
  const dispose = applyQq(ctx)
  t.after(() => dispose?.())
  await ctx.qqBind.ready
  const victimHash = await bcrypt.hash('victim-password', 4)
  const attackerHash = await bcrypt.hash('attacker-password', 4)
  await ctx.qqBind.ledger.bind({ qq: '12345678', username: 'VictimPlayer', passwordHash: victimHash })
  await ctx.auth.createAccount('VictimPlayer', '', 'superadmin', { linkedTo: 'VictimPlayer' })
  const account = await ctx.auth.getAccount('VictimPlayer')
  const token = await ctx.auth.issueToken(account)
  await ctx.qqBind.ledger.bind({ qq: '87654321', username: '12345678', passwordHash: attackerHash })
  await assert.rejects(ctx.auth.createAccount('qq-selected', '', 'admin', { linkedTo: '12345678' }), /该 QQ 已有面板账户/, 'creating by QQ must select the QQ owner rather than a colliding game username')
  for (const identifier of ['VictimPlayer', '12345678']) {
    assert.equal(await ctx.auth.verifyAccount(identifier, 'attacker-password'), null, 'another QQ must never authenticate the privileged panel account')
    assert.equal((await ctx.auth.verifyAccount(identifier, 'victim-password')).username, 'VictimPlayer')
  }
  assert.equal((await ctx.auth.authenticateToken(token)).usergroup, 'superadmin', 'a colliding username must not invalidate the real owner session')
  const forged = signToken({ username: account.username, sessionVersion: account.sessionVersion, identityVersion: crypto.createHash('sha256').update(attackerHash).digest('hex') }, await ctx.auth.getJwtSecret())
  await assert.rejects(ctx.auth.authenticateToken(forged), /密码/)

  const provider = ctx.auth.identityProvider
  ctx.auth.registerIdentityProvider({ ...provider, findByQq: () => ctx.qqBind.ledger.secretsOf('12345678') })
  assert.equal(await ctx.auth.verifyAccount('VictimPlayer', 'attacker-password'), null, 'reject a provider record whose QQ does not match the authorized QQ')
  await assert.rejects(ctx.auth.issueToken(account), /QQ/)
  await assert.rejects(ctx.auth.authenticateToken(token), /QQ/)
  ctx.auth.registerIdentityProvider(provider)

  await ctx.qqBind.ledger.unbind({ qq: '12345678' })
  assert.equal(await ctx.auth.verifyAccount('VictimPlayer', 'attacker-password'), null, 'missing QQ must not fall back to the numeric game username')
  await assert.rejects(ctx.auth.issueToken(account), /QQ/)
  await assert.rejects(ctx.auth.authenticateToken(token), /QQ/)
})

test('optional real qq-bind provider supports authorized QQ/password RSA login and live revocation', async t => {
  const { ctx, request } = await fixture(t)
  await assert.rejects(ctx.auth.createAccount('Player', '', 'admin', { linkedTo: '12345678' }), /QQ/)
  const dispose = applyQq(ctx)
  t.after(() => dispose?.())
  await ctx.qqBind.ready
  const hash = await bcrypt.hash('qq-pass', 4)
  await ctx.qqBind.ledger.bind({ qq: '12345678', username: 'Player', passwordHash: hash })
  assert.equal(await ctx.auth.verifyAccount('12345678', 'qq-pass'), null, 'binding alone never grants panel privileges')
  await ctx.auth.createAccount('Player', '', 'subadmin', { linkedTo: 'Player', serverId: 'b' })
  assert.equal((await ctx.auth.verifyAccount('12345678', 'qq-pass')).role, 'subadmin')
  assert.ok(await ctx.auth.verifyAccount('Player', 'qq-pass'))
  assert.equal(await ctx.auth.verifyAccount('Player', 'wrong'), null)
  assert.equal((await ctx.auth.getAccount('Player')).passwordHash, undefined)
  await assert.rejects(ctx.auth.resetPassword('Player'), /QQ/)
  const key = (await request('/api/auth/get-server-key', { user: 'anonymous' })).data
  const encryptedPassword = crypto.publicEncrypt({ key: key.publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from('qq-pass')).toString('base64')
  const logged = await request('/api/auth/login', { user: 'anonymous', method: 'POST', body: { username: '12345678', keyId: key.keyId, encryptedPassword } })
  assert.equal(logged.status, 200)
  assert.equal((await ctx.auth.authenticateToken(logged.data.token)).serverId, 'b')
  await ctx.qqBind.ledger.setPasswordHash('Player', await bcrypt.hash('changed', 4))
  await assert.rejects(ctx.auth.authenticateToken(logged.data.token), /密码/)
  assert.equal(await ctx.auth.verifyAccount('12345678', 'qq-pass'), null)
  const token = await ctx.auth.issueToken(await ctx.auth.verifyAccount('12345678', 'changed'))
  await ctx.qqBind.ledger.unbind({ qq: '12345678' })
  await assert.rejects(ctx.auth.authenticateToken(token), /QQ/)
  await ctx.qqBind.ledger.bind({ qq: '12345678', username: 'Player', passwordHash: hash })
  const token2 = await ctx.auth.issueToken(await ctx.auth.getAccount('Player'))
  dispose()
  await assert.rejects(ctx.auth.authenticateToken(token2), /QQ/)
})

test('only superadmins change the current QQ binding password, invalidating the target session alone', async t => {
  const { ctx, tokens, request } = await fixture(t)
  const dispose = applyQq(ctx)
  t.after(() => dispose?.())
  await ctx.qqBind.ready
  const qq = '12345678'
  const passwordHash = await bcrypt.hash('first-password', 4)
  await ctx.qqBind.ledger.bind({ qq, username: 'Player', passwordHash })
  await ctx.auth.createAccount('Player', '', 'admin', { qq })
  const token = await ctx.auth.issueToken(await ctx.auth.getAccount('Player'))
  const url = '/api/auth/accounts/Player/qq-password'
  const body = { qq, linkedTo: 'Player', newPassword: 'second-password' }
  const change = (input, user = 'root') => request(url, { method: 'POST', body: input, user })
  for (const user of ['manager', 'limited', 'anonymous'])
    assert.equal((await change(body, user)).status, user === 'anonymous' ? 401 : 403)
  assert.equal((await request('/api/auth/accounts/manager/qq-password', { method: 'POST', body })).status, 400)
  for (const patch of [{ qq: '87654321' }, { linkedTo: undefined }, { newPassword: '12345' }, { newPassword: '字'.repeat(25) }])
    assert.equal((await change({ ...body, ...patch })).status, 400)
  await ctx.qqBind.ledger.rename('Player', 'NewPlayer')
  assert.equal((await change(body)).status, 400)
  await ctx.qqBind.ledger.bind({ qq: '87654321', username: 'Player', passwordHash })
  const row = (await request('/api/auth/accounts')).data.accounts.find(a => a.username === 'Player')
  assert.equal(row.linkedTo, 'NewPlayer')
  assert.equal(row.qqPasswordAvailable, true)
  assert.equal((await ctx.auth.authenticateToken(token)).username, 'Player')
  const revised = { ...body, linkedTo: row.linkedTo }
  // The panel always authenticates against the QQ ledger, including in center mode.
  ctx.dimensionAccounts = { enabled: true, owned: () => { throw Error('wrong credential store') } }
  const write = ctx.qqBind.changeBoundPassword
  ctx.qqBind.changeBoundPassword = undefined
  assert.equal((await change(revised)).status, 400, 'legacy QQ service must not redirect to a center password')
  ctx.qqBind.changeBoundPassword = write
  const result = await change(revised)
  assert.equal(result.status, 200, JSON.stringify(result.data))
  assert.deepEqual(result.data, { success: true, pendingServers: 2 }, 'both fixture servers are offline')
  assert.equal((await ctx.auth.getAccount('Player')).passwordHash, undefined)
  assert.equal(ctx.qqBind.ledger.secretsOf('Player').passwordHash, passwordHash)
  await assert.rejects(ctx.auth.authenticateToken(token), /密码/)
  assert.equal((await ctx.auth.authenticateToken(tokens.root)).username, 'root')
  assert.equal(await ctx.auth.verifyAccount(qq, 'first-password'), null)
  assert.ok(await ctx.auth.verifyAccount('NewPlayer', body.newPassword))
  assert.ok(await ctx.auth.verifyAccount(qq, body.newPassword))
  await ctx.qqBind.ledger.unbind({ qq })
  assert.equal((await change(revised)).status, 400)
  dispose()
  assert.equal((await change(revised)).status, 400)
})

test('Cordis resolves the optional QQ password service without requiring qqBind at accounts startup', async t => {
  const root = new Context()
  let auth
  const scope = root.plugin(ctx => {
    auth = new AuthService(ctx, { dataDir: tmpdir() })
    auth.registerIdentityProvider({ findByQq() {} })
  })
  t.after(() => scope.dispose())
  await scope.await()
  assert.equal(auth.linkedPasswordWriter(), null)
  const binding = root.plugin(ctx => {
    ctx.provide('qqBind', { changeBoundPassword: () => 'bound' })
  })
  await binding.await()
  assert.equal(auth.linkedPasswordWriter()(), 'bound')
  await binding.dispose()
  assert.equal(auth.linkedPasswordWriter(), null)
})

test('live groups replace rather than merge permissions, including existing sessions and queued actors', async t => {
  const { ctx, request, tokens } = await fixture(t)
  const auth = ctx.auth
  const pathGroups = '/api/auth/permission-groups'
  const previous = await auth.authenticateToken(tokens.limited)
  const list = await request('/api/auth/accounts')
  const id = list.data.accounts.find(a => a.username === 'limited').groupId
  for (const account of list.data.accounts.filter(a => a.role !== 'subadmin')) assert.equal(account.groupId, null)
  const original = list.data.permissionGroups.find(g => g.id === id)
  assert.ok(original)
  const body = { name: '夜班', role: 'subadmin', globalPermissions: [], serverPermissions: { a: ['base.ui.player-tools'] } }
  for (const user of ['manager', 'limited']) {
    for (const method of ['POST', 'PUT', 'DELETE']) {
      assert.equal((await request(pathGroups + (method === 'POST' ? '' : '/' + id), { user, method, body })).status, 403)
    }
  }
  for (const bad of [{role:'admin'}, {role:'superadmin'}, {globalPermissions:['accounts.ui.manage']}, {serverPermissions:{unknown:['base.ui.player-tools']}}])
    assert.equal((await request(pathGroups, { method: 'POST', body: {...body, ...bad} })).status, 400)
  const group = (await request(pathGroups, { method:'POST', body })).data.group
  assert.equal((await request(pathGroups, {method:'POST',body})).status, 400)
  const assign = (username, body) => request('/api/auth/accounts/' + username, { method: 'PUT', body })
  for (const bad of [{role:'subadmin'}, {groupId:id,groupIds:[id,group.id]}, {groupId:'unknown'}, {role:'admin',groupId:id}, {role:'superadmin',groupId:id},
    {groupId:id, globalPermissions:[]}, {role:'admin',serverPermissions:{}}, {role:'admin',presetId:id}]) {
    assert.equal((await assign('limited', bad)).status,400)
    assert.equal((await request('/api/auth/accounts', { method:'POST',body:{username:'invalid',password:'p',...bad} })).status,400)
  }
  assert.equal((await assign('root', {groupId:id})).status,400)
  assert.equal((await assign('limited', {groupId:group.id})).status,200)
  assert.equal((await request('/api/auth/accounts',{method:'POST',body:{username:'second',password:'password',groupId:group.id}})).status,200)
  const secondToken = await auth.issueToken(await auth.getAccount('second'))
  assert.equal(auth.canAccessServer(await auth.authenticateToken(tokens.limited), 'b'),false)
  assert.equal(auth.canAccessServer(await auth.authenticateActor(previous), 'a'),true)
  assert.equal((await request(pathGroups+'/'+group.id,{method:'DELETE'})).status,400)
  const changed = {...group, name:'早班', serverPermissions: { b:['base.ui.player-tools'] }}
  assert.equal((await request(pathGroups+'/'+group.id,{method:'PUT',body:changed})).status,200)
  assert.equal((await request(pathGroups+'/'+group.id,{method:'PUT',body:group})).status,400)
  const stale = {groupId:group.id, groupRevision:group.revision}
  assert.equal((await assign('manager', stale)).status,400)
  assert.equal((await auth.getAccount('manager')).role,'admin')
  assert.equal((await request('/api/auth/accounts',{method:'POST',body:{username:'late',password:'password',...stale}})).status,400)
  assert.equal(await auth.getAccount('late'), null)
  for (const member of [await auth.authenticateToken(tokens.limited), await auth.authenticateActor(previous), await auth.authenticateToken(secondToken)]) {
    assert.equal(auth.canAccessServer(member,'a'),false)
    assert.equal(auth.canAccessServer(member,'b'),true)
  }
  assert.equal((await request('/api/base/plr/list', {user:'limited',headers:{'x-server-id':'b'}})).status,200)
  assert.equal((await request('/api/base/plr/list', {user:'limited',headers:{'x-server-id':'a'}})).status,403)
  const storage = JSON.parse(await readFile(auth.accountsPath,'utf8'))
  assert.equal(storage.limited.groupId, group.id)
  assert.equal(storage.limited.serverPermissions,undefined)
  assert.equal(storage.limited.globalPermissions,undefined)
  const restarted = new AuthService(new Context(),{dataDir:auth.dataDir})
  assert.deepEqual((await restarted.authenticateToken(secondToken)).serverPermissions,changed.serverPermissions)
  assert.equal((await assign('second', {role:'admin'})).status,200)
  assert.equal((await auth.getAccount('second')).groupId,undefined)
  assert.equal((await assign('limited',{groupId:id})).status,200)
  assert.equal((await request(pathGroups+'/'+group.id,{method:'DELETE'})).status,200)
})

test('group writes stay invisible until committed and failed edits preserve effective grants', async t => {
  const {ctx,tokens} = await fixture(t)
  const auth=ctx.auth
  const member=await auth.getAccount('limited')
  const before=auth.groups[member.groupId]
  const save=auth.persistGroups
  let rejectWrite, start
  const ready = new Promise(resolve=>{ start=resolve })
  auth.persistGroups=()=>new Promise((resolve,reject)=>{rejectWrite=reject;start()})
  const failed=assert.rejects(auth.writeGroup(before.id,{...before, serverPermissions:{}}),/write failed/)
  await ready
  assert.equal(auth.canAccessServer(await auth.authenticateToken(tokens.limited),'b'),true)
  rejectWrite(new Error('write failed'))
  await failed
  auth.persistGroups=save
  assert.equal(auth.canAccessServer(await auth.authenticateToken(tokens.limited),'b'),true)
  assert.equal(auth.groups[before.id],before)
})

test('version 2 migration groups identical scopes, preserves fixed identities and survives restart', async t => {
  const dir=await mkdtemp(path.join(tmpdir(),'tsweb-group-migration-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}))
  const service=()=>new AuthService(new Context(),{dataDir:dir})
  const auth=service()
  const user={role:'subadmin',permissionVersion:2,sessionVersion:'keep',globalPermissions:['global'],serverPermissions:{a:['one','two']}}
  await writeFile(auth.accountsPath, JSON.stringify({
    first:{...user,username:'first'}, second:{...user,username:'second',serverPermissions:{a:['two','one']},qq:'1234567',linkedTo:'player'},
    other:{...user,username:'other',serverPermissions:{b:['one','two']}},
    manager:{...user,username:'manager',role:'admin',serverPermissions:{}},
    root:{...user,username:'root',role:'superadmin',serverPermissions:{},globalPermissions:[]},
  }))
  await auth.ensurePermissions()
  const reloaded=service()
  const accounts=await reloaded.loadAccounts()
  assert.equal(Object.keys(reloaded.groups).length,2)
  assert.equal(accounts.first.groupId,accounts.second.groupId)
  assert.notEqual(accounts.other.groupId,accounts.first.groupId)
  assert.equal(accounts.second.linkedTo,'player')
  assert.equal(accounts.first.sessionVersion,'keep')
  assert.equal(accounts.manager.groupId,undefined)
  assert.equal(accounts.root.groupId,undefined)
  assert.deepEqual(accounts.manager.globalPermissions,['global'])
  assert.deepEqual(accounts.first.serverPermissions,user.serverPermissions)
  await rm(auth.groupsPath)
  await assert.rejects(service().loadAccounts(),/权限组丢失/)
})

test('moving between fixed and grouped roles never reuses extra grants', async t => {
  const { ctx, request } = await fixture(t)
  const auth = ctx.auth
  await applyWeb(ctx)
  await auth.updateRole('manager', 'admin', null, { globalPermissions: ['web.ui.sidebar'] })
  const group = await auth.writeGroup(null, { name: '值班', role: 'subadmin', globalPermissions: [], serverPermissions: {} })
  const move = body => request('/api/auth/accounts/manager', { method: 'PUT', body })
  assert.equal((await move({ groupId: group.id, groupRevision: group.revision })).status, 200)
  assert.deepEqual((await auth.getAccount('manager')).globalPermissions, [])
  await auth.writeGroup(group.id, { ...group, globalPermissions: ['web.ui.sidebar'] })
  assert.equal((await move({role: 'admin'})).status, 200)
  assert.deepEqual((await auth.getAccount('manager')).globalPermissions, [])
})

test('batch membership moves only selected server administrators from multiple groups in one write', async t => {
  const { ctx, tokens, request } = await fixture(t)
  const auth = ctx.auth
  const details = {role:'subadmin', globalPermissions:[], serverPermissions:{}}
  const donor = await auth.writeGroup(null,{...details, name:'后勤'})
  const target = await auth.writeGroup(null,{...details, name:'值班', serverPermissions:{a:['base.ui.player-tools']}})
  await auth.createAccount('second','password','subadmin',{groupId:donor.id})
  await auth.createAccount('keep','password','subadmin',{groupId:donor.id})
  const second = await auth.issueToken(await auth.getAccount('second'))
  const all = (await request('/api/auth/accounts')).data.accounts
  const member = username => ({username, membershipKey:all.find(a=>a.username===username).membershipKey})
  const members = [member('limited'),member('second')]
  const path = '/api/auth/permission-groups/'+target.id+'/members'
  const transfer = (rows, user='root', revision=target.revision) =>
    request(path, {user,method:'POST',body:{revision,members:rows}})
  const before = await readFile(auth.accountsPath,'utf8')
  for(const user of ['manager','limited','anonymous'])
    assert.equal((await transfer(members,user)).status,user==='anonymous'?401:403)
  for (const rows of [[], null, [members[0],members[0]], [members[0],member('root')],
    [members[0],member('manager')], [members[0],{username:'gone'}], [members[0],{...members[1],membershipKey:'old'}]]) {
    assert.equal((await transfer(rows)).status,400)
  }
  assert.equal((await transfer(members,'root',0)).status,400)
  assert.equal(await readFile(auth.accountsPath,'utf8'),before)
  const persist = auth.persistAccounts.bind(auth)
  let writes = 0
  auth.persistAccounts = async () => {writes++; await persist()}
  const result = await transfer(members)
  assert.equal(result.status,200)
  assert.equal(result.data.moved,2)
  assert.equal(writes,1)
  for(const session of [tokens.limited,second]){
    const account = await auth.authenticateToken(session)
    assert.equal(auth.canAccessServer(account,'a'),true)
    assert.equal(auth.canAccessServer(account,'b'),false)
    assert.equal(account.serverId,null)
  }
  assert.equal((await auth.getAccount('keep')).groupId,donor.id)
  const restored = new AuthService(new Context(),{dataDir:auth.dataDir})
  for(const row of members) assert.equal((await restored.getAccount(row.username)).groupId,target.id)
  assert.equal((await transfer(members)).status,400)
  assert.equal(writes,1)
})

test('batch transfers do not publish failed writes and reject stale selections after a competing transfer', async t => {
  const { ctx, tokens } = await fixture(t)
  const auth = ctx.auth
  const original = (await auth.getAccount('limited')).groupId
  await auth.createAccount('peer','password','subadmin',{groupId:original})
  const make = name => auth.writeGroup(null,{name,role:'subadmin',globalPermissions:[],serverPermissions:{}})
  const first = await make('早班'), second = await make('晚班')
  const members = (await auth.listAccounts()).filter(a=>a.groupId===original)
    .map(({username,membershipKey})=>({username,membershipKey}))
  assert.equal(members.length,2)
  const pre = await readFile(auth.accountsPath,'utf8')
  const persist = auth.persistAccounts
  auth.persistAccounts = async () => {throw new Error('write failed')}
  await assert.rejects(auth.moveGroupMembers(first.id,{revision:1,members}),/write failed/)
  auth.persistAccounts = persist
  for(const {username} of members) assert.equal((await auth.getAccount(username)).groupId,original)
  assert.equal(await readFile(auth.accountsPath,'utf8'),pre)
  assert.equal(auth.canAccessServer(await auth.authenticateToken(tokens.limited),'b'),true)
  const [one,two]=await Promise.allSettled([
    auth.moveGroupMembers(first.id,{revision:1,members:[members[1]]}),
    auth.moveGroupMembers(second.id,{revision:1,members}),
  ])
  assert.equal(one.status,'fulfilled')
  assert.equal(two.status,'rejected')
  assert.equal((await auth.getAccount(members[0].username)).groupId,original)
  assert.equal((await auth.getAccount(members[1].username)).groupId,first.id)
})
