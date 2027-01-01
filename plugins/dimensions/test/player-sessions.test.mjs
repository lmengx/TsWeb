import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { CenterCoordinator } from '../center-service.js'
import { SessionBans } from '../session-bans.js'
import { playerSessions, sessionAction, unbanSession } from '../player-sessions.js'
import { identityDefaults } from '../identity-config.js'
import { DimensionsService } from '../service.js'
import accessContract from '../access.js'
import { businessAuth } from '../../accounts/test/business-auth.mjs'

const user = { username: 'tester', usergroup: 'superadmin' }
async function fixture(t, overrides = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimension-player-sessions-'))
  const calls = [], events = [], live = []
  const policy = { ...identityDefaults(), enabled: true, loginLocation: 'before', loginMethod: 'password', ...overrides }
  const auth = businessAuth()
  auth.access.policyApp({}, accessContract)
  const service = { ctx: { paths: { dataOf: () => dir }, auth, get: () => null },
    state: { config: { identity: policy, targets: [{ id: 'world', serverId: 's', enabled: true }] } },
    active() {}, assertScope: DimensionsService.prototype.assertScope, audit: (...args) => events.push(args), remote: async () => ({}),
    supervisor: { status: { phase: 'running' }, rpc: async (method, data) => { calls.push({ method, data }); return method === 'sessions' ? structuredClone(live) : { response: 'applied' } } },
  }
  service.sessionBans = new SessionBans(dir); await service.sessionBans.init()
  service.accounts = new CenterCoordinator(service); await service.accounts.init()
  t.after(async () => { await service.accounts.close(); await service.sessionBans.queue.catch(() => {}); await fs.rm(dir, { recursive: true, force: true }) })
  const account = await service.accounts.center.create({ name: 'Registered', password: 'correct-secret' })
  await service.accounts.begin({ name: 'Registered', sessionId: 'current', uuid: 'untrusted-device', ip: '203.0.113.7' })
  live.push({ id: 'current', name: 'Registered_0001（未验证）', originalName: 'Registered', uuid: 'untrusted-device', ip: '203.0.113.7',
    authenticationState: 'verify', authenticationLocation: policy.loginLocation, chatAvailable: policy.loginLocation === 'mainCity', mainCity: policy.loginLocation === 'mainCity' })
  return { service, calls, events, account, live, dir, coordinator: service.accounts }
}

test('pre-entry immediate login accepts any next password once, never changing the password or trusting UUID', async t => {
  const f = await fixture(t)
  const result = await sessionAction(f.service, { sessionId: 'current', confirmed: true }, user, true)
  assert.equal(result.state, 'awaiting-client-password')
  assert.equal(f.coordinator.center.sessions.size, 0)
  const view = await playerSessions(f.service, 's', user)
  assert.equal(view.players[0].authentication.adminAllowed, true)
  assert.equal((await f.coordinator.password({ sessionId: 'current', password: 'anything-at-all' })).state, 'authenticated')
  assert.equal(f.coordinator.attempts.get('current').adminAllowUntil, undefined)
  assert.deepEqual(f.coordinator.center.account(f.account.id).uuids, [])
  assert.equal(await f.coordinator.center.password('Registered', 'anything-at-all'), null)
  assert.ok(await f.coordinator.center.password('Registered', 'correct-secret'))
  f.coordinator.center.logout(f.account.id, 'current'); f.coordinator.attempts.delete('current')
  assert.equal((await f.coordinator.begin({ name: 'Registered', sessionId: 'next', uuid: 'untrusted-device', ip: '203.0.113.7' })).state, 'verify')
  assert.equal((await f.coordinator.password({ sessionId: 'next', password: 'wrong' })).state, 'verify')
})

test('expired allowance falls back to normal password verification', async t => {
  const f = await fixture(t)
  await sessionAction(f.service, { sessionId: 'current', confirmed: true }, user, true)
  f.coordinator.attempts.get('current').adminAllowUntil = f.coordinator.center.now() - 1
  assert.equal((await f.coordinator.password({ sessionId: 'current', password: 'wrong' })).state, 'verify')
  assert.equal(f.coordinator.center.sessions.size, 0)
  assert.equal((await f.coordinator.password({ sessionId: 'current', password: 'correct-secret' })).state, 'authenticated')
  assert.ok(f.coordinator.center.account(f.account.id).uuids.some(device => device.value === 'untrusted-device'), 'expired override retains normal trusted-device enrollment on a later correct password')
})

test('restarting normal verification revokes an armed pre-entry administrator allowance', async t => {
  const f = await fixture(t)
  await sessionAction(f.service, { sessionId: 'current', confirmed: true }, user, true)
  await sessionAction(f.service, { sessionId: 'current', action: 'challenge' }, user)
  assert.equal((await f.coordinator.password({ sessionId: 'current', password: 'wrong' })).state, 'verify')
  assert.equal(f.coordinator.center.sessions.size, 0)
})

test('main-city immediate login completes through the center and applies the result to the same proxy session', async t => {
  const f = await fixture(t, { loginLocation: 'mainCity', mainCity: { ...identityDefaults().mainCity, enabled: true, virtual: true } })
  assert.equal((await sessionAction(f.service, { sessionId: 'current', confirmed: true }, user, true)).state, 'authenticated')
  assert.ok(f.coordinator.center.sessions.has(f.account.id))
  const request = f.calls.find(call => call.method === 'player-session' && call.data.action === 'login')
  assert.equal(request.data.sessionId, 'current')
  assert.equal(request.data.result.account.name, 'Registered')
  assert.deepEqual(f.coordinator.center.account(f.account.id).uuids, [])
})

test('a disconnected QQ request is shown as a request with unavailable live-player actions', async t => {
  const f = await fixture(t, { loginMethod: 'qq' })
  f.live.length = 0
  const result = await playerSessions(f.service, 's', user)
  assert.equal(result.players.length, 1)
  assert.equal(result.players[0].authentication.stage, 'disconnected')
  assert.ok(result.players[0].operations.every(operation => operation.enabled === false))
  assert.doesNotMatch(JSON.stringify(result), /passwordHash|correct-secret/)
  await assert.rejects(sessionAction(f.service, { sessionId: result.players[0].sessionId, confirmed: true }, user, true), { status: 409 })
})

test('session actions require live identity, explicit confirmation, supported transport and correct permission', async t => {
  const f = await fixture(t)
  await assert.rejects(sessionAction(f.service, { sessionId: 'current' }, user, true), { status: 400 })
  await assert.rejects(sessionAction(f.service, { sessionId: 'old', confirmed: true }, user, true), { status: 409 })
  await assert.rejects(sessionAction(f.service, { sessionId: 'current', action: 'message', message: 'hello' }, user), { status: 409 })
  await assert.rejects(sessionAction(f.service, { sessionId: 'current', action: 'login', confirmed: true }, user), { status: 400 })
  await assert.rejects(sessionAction(f.service, { sessionId: 'current', confirmed: true }, { ...user, usergroup: 'subadmin' }, true), { status: 403 })
  assert.deepEqual((await playerSessions(f.service, 'unrelated', user)).players, [])
  f.service.ctx.auth.canAccessServer = () => false
  await assert.rejects(playerSessions(f.service, 's', user), { status: 403 })
})

test('delegated session management requires the dimension grant and every configured world', async t => {
  const { service, calls } = await fixture(t)
  service.state.config.targets.push({ id: 'second', serverId: 's2', enabled: false })
  service.ctx.auth.canAccessServer = (actor, id) => actor.servers.includes(id)
  const delegated = { username: 'delegate', usergroup: 'subadmin', globalPermissions: ['dimensions.manage'], servers: ['s', 's2'] }
  const login = actor => sessionAction(service, { sessionId: 'current', confirmed: true }, actor, true)
  const ban = actor => sessionAction(service, { sessionId: 'current', action: 'ban', identifierKind: 'ip', confirmed: true, message: 'reason' }, actor)
  for (const denied of [
    { ...delegated, globalPermissions: [] },
    { ...delegated, usergroup: 'admin', globalPermissions: [] },
    { ...delegated, servers: ['s'] },
  ]) {
    await assert.rejects(playerSessions(service, 's', denied), { status: 403 })
    await assert.rejects(login(denied), { status: 403 })
    await assert.rejects(ban(denied), { status: 403 })
    await assert.rejects(unbanSession(service, { id: 'ban', confirmed: true }, denied), { status: 403 })
  }
  assert.deepEqual(calls, [])
  assert.equal((await playerSessions(service, 's', delegated)).players.length, 1)
  assert.equal((await login(delegated)).state, 'awaiting-client-password')
  const { banId } = await ban(delegated)
  await unbanSession(service, { id: banId, confirmed: true }, delegated)
  assert.deepEqual(service.sessionBans.list(), [])
})

test('proxy bans persist only the selected live IP/UUID and can be independently lifted', async t => {
  const f = await fixture(t)
  await assert.rejects(sessionAction(f.service, { action: 'ban', sessionId: 'current', confirmed: true, identifierKind: 'account', message: 'reason' }, user), { status: 400 })
  const result = await sessionAction(f.service, { action: 'ban', sessionId: 'current', confirmed: true, identifierKind: 'ip', message: 'test reason' }, user)
  assert.equal(result.state, 'banned')
  const stored = f.service.sessionBans.list()
  assert.equal(stored[0].value, '203.0.113.7')
  assert.equal(stored[0].kind, 'ip')
  const reloaded = new SessionBans(f.dir); await reloaded.init(); assert.deepEqual(reloaded.list(), stored)
  assert.ok(f.calls.some(call => call.method === 'session-bans'))
  await unbanSession(f.service, { id: result.banId, confirmed: true }, user)
  assert.equal(f.service.sessionBans.list().length, 0)
  assert.equal(f.events.at(-1)[0], 'player-session.unban')
})

test('a saved ban with an unavailable proxy reports pending application, never guaranteed disconnection', async t => {
  const f = await fixture(t)
  const rpc = f.service.supervisor.rpc
  f.service.supervisor.rpc = (method, data) => method === 'session-bans' ? Promise.reject(new Error('offline')) : rpc(method, data)
  const result = await sessionAction(f.service, { action: 'ban', sessionId: 'current', confirmed: true, identifierKind: 'uuid', message: 'test' }, user)
  assert.equal(result.state, 'saved-pending-apply')
  assert.match(result.response, /不保证已断开/)
  assert.equal(f.service.sessionBans.list().length, 1)
})
