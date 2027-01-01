import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { CenterCoordinator } from '../center-service.js'
import { identityDefaults } from '../identity-config.js'
import { Context } from '@deepseek-ai/cordis'
import { PluginRegistryService } from '../../../src/registry.js'

const login = { name: 'Player', uuid: 'device', ip: '', sessionId: 'old' }
const route = targetId => ({ sessionId: login.sessionId, targetId })
function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimension-handoff-'))
  const targets = ['a', 'b', 'hall'].map(id => ({ id, serverId: id, enabled: true, archiveGroupId: 'shared', backupUsers: true, allowDirect: true }))
  const grants = [], flushes = [], events = []
  const service = {
    ctx: { paths: { dataOf: () => dir } },
    state: { config: { identity: { ...identityDefaults(), enabled: true }, targets } },
    supervisor: { rpc: async () => ({}) }, active() {}, assertScope() {}, audit(type) { events.push(type) },
    async remote(id, url, body) {
      if (url.endsWith('/authorize')) {
        grants.push({ id, ...JSON.parse(body.grant) })
        return service.authorize(id)
      }
      assert.ok(url.endsWith('/flush'))
      flushes.push(id)
      return service.save(id)
    },
    authorize: () => ({ localId: 1 }),
    save: () => ({ data: null }),
  }
  const c = new CenterCoordinator(service)
  t.after(async () => { await c.close(); await fs.rm(dir, { recursive: true, force: true }) })
  await c.init()
  const { account } = await c.dispatch('begin', login)
  const first = await c.prepare(route('a'))
  await c.dispatch('visit', route('a'))
  const direct = () => c.machine('hall', { action: 'direct', accountId: account.id, sessionId: 'direct', uuid: login.uuid, ip: '', authMode: 'uuid' })
  return { c, service, grants, flushes, events, first, account, direct, targets }
}

test('failed authorization releases the destination and fallback loads the original frozen save', async t => {
  const { c, service, grants, flushes, account } = await fixture(t)
  service.save = id => { assert.equal(id, 'a'); return { revision: 0, data: { life: 320 } } }
  service.authorize = id => { if (id === 'b') throw new Error('offline'); return { localId: 1 } }
  await assert.rejects(c.prepare(route('b')), { message: 'offline', routeUnavailable: true })
  assert.equal(c.center.sessions.get(account.id).targetId, null)
  assert.equal(c.center.account(account.id).lastTargetId, 'a')
  await c.prepare(route('hall'))
  assert.deepEqual(flushes, ['a'])
  assert.equal(grants.at(-1).archiveRevision, 1)
  assert.equal(grants.at(-1).data.life, 320)
  assert.ok(grants.at(-1).fence > grants[1].fence)
})

test('depart and direct login share a queue so the second login sees the final save', async t => {
  const { c, service, flushes, direct } = await fixture(t)
  const started = deferred(), release = deferred()
  service.save = () => {
    if (flushes.length > 1) return { data: null }
    started.resolve()
    return release.promise
  }
  const left = c.dispatch('depart', login)
  await started.promise
  const replacement = direct()
  await new Promise(resolve => setImmediate(resolve))
  release.resolve({ revision: 0, data: { life: 400 } })
  const [, result] = await Promise.all([left, replacement])
  assert.deepEqual(flushes, ['a'])
  assert.equal(result.archive.data.life, 400)
  assert.equal(result.session.sessionId, 'direct')
})

test('trusted reconnect waits for departure even with the main city disabled', async t => {
  const { c, service } = await fixture(t)
  const started = deferred(), release = deferred()
  service.save = () => { started.resolve(); return release.promise }
  const left = c.dispatch('depart', login)
  await started.promise
  const next = c.dispatch('begin', { ...login, sessionId: 'next' })
  release.resolve({ revision: 0, data: { life: 220 } })
  await left
  assert.equal((await next).state, 'authenticated')
})

test('a disconnect while saving cancels the outbound grant and preserves progress', async t => {
  const { c, service, grants, account } = await fixture(t)
  const started = deferred(), release = deferred()
  service.save = () => { started.resolve(); return release.promise }
  const switching = assert.rejects(c.prepare(route('b')), { status: 409 })
  await started.promise
  const left = c.dispatch('depart', login)
  release.resolve({ revision: 0, data: { life: 200 } })
  await Promise.all([switching, left])
  assert.equal(grants.length, 1)
  assert.equal(c.center.sessions.size, 0)
  assert.equal(c.center.archive('shared', account.id).revision, 1)
})

test('a frozen one-shot save survives temporary center write failure and reconnect', async t => {
  const { c, service, grants, flushes } = await fixture(t)
  const save = c.center.saveArchive.bind(c.center)
  service.save = () => flushes.length === 1 ? { revision: 0, data: { life: 280 } } : { data: null }
  c.center.saveArchive = async () => { throw new Error('disk unavailable') }
  await assert.rejects(c.prepare(route('b')), /disk unavailable/)
  await c.dispatch('depart', login)
  c.center.saveArchive = save
  assert.equal((await c.dispatch('begin', { ...login, sessionId: 'next' })).state, 'authenticated')
  await c.prepare({ sessionId: 'next', targetId: 'hall' })
  assert.deepEqual(flushes, ['a'])
  assert.equal(grants.at(-1).data.life, 280)
})

test('a journal survives unload and restores the exact inventory once after accounts.json fails', async t => {
  const { c, service, first, account } = await fixture(t)
  await c.machine('a', { action: 'archive', accountId: account.id, sessionId: 'old', fence: first.fence, revision: 0, data: { life: 120 } })
  const data = { life: 300, currentLoadoutIndex: 2, inventory: [{ netId: 17, stack: 1 }, {}, { netId: 23, stack: 9 }] }
  service.save = () => ({ revision: 1, data })
  c.center.commit = async () => { throw new Error('accounts.json unavailable') }
  await c.dispatch('depart', login)
  assert.equal(c.center.unsaved.size, 1)
  await assert.rejects(c.reserveUpdate(), { status: 409, message: /未写入/ })
  assert.equal(c.updating, false)
  const file = path.join(c.center.journalDir, c.center.journalName(account.id))
  const journal = await fs.readFile(file)
  await c.close()
  for (let i = 0; i < 2; i++) {
    if (i) await fs.writeFile(file, journal) // process exited after rename but before journal cleanup
    const fresh = new CenterCoordinator(service)
    await fresh.init()
    const recovered = fresh.center.archive('shared', account.id)
    assert.equal(recovered.revision, 2)
    assert.deepEqual(recovered.data, data)
    assert.deepEqual(await fs.readdir(fresh.center.journalDir), [])
    assert.equal(fresh.center.sessions.size, 0)
    await fresh.close()
  }
})

for (const change of ['source', 'group', 'fence', 'revision']) test(`archive recovery refuses conflicting ${change} and retains evidence`, async t => {
  const { c, account, service, targets } = await fixture(t)
  service.save = () => ({ revision: 0, data: { inventory: ['old'] } })
  c.center.commit = async () => { throw new Error('write failure') }
  await c.dispatch('depart', login)
  await c.close()
  const file = path.join(c.center.journalDir, c.center.journalName(account.id))
  if (change === 'source') targets[0].serverId = 'replacement'
  if (change === 'group') targets[0].archiveGroupId = 'other'
  const state = JSON.parse(await fs.readFile(c.center.file))
  if (change === 'fence') state.fences[account.id]++
  if (change === 'revision') state.archiveRows.push({ groupId: 'shared', accountId: account.id, revision: 1, data: { inventory: ['new'] } })
  await fs.writeFile(c.center.file, JSON.stringify(state))
  const fresh = new CenterCoordinator(service)
  await assert.rejects(fresh.init(), { status: 409 })
  assert.deepEqual(JSON.parse(await fs.readFile(c.center.file)), state)
  await fs.access(file)
  await fresh.close()
})

test('registry refuses unsafe updates before disposal, then releases admission on failure', async t => {
  const { c, service, account, direct } = await fixture(t)
  const ctx = new Context()
  ctx.provide('paths', { dataDir: service.ctx.paths.dataOf(), pluginsDir: service.ctx.paths.dataOf() })
  const registry = new PluginRegistryService(ctx)
  const remove = registry.registerUpdateGuard('dimensions', () => c.reserveUpdate())
  t.after(async () => { remove(); await ctx.fiber.dispose() })
  let swaps = 0
  registry._updateFromTgz = async () => {
    swaps++
    await assert.rejects(c.dispatch('begin', { ...login, sessionId: 'new' }), { status: 503 })
    await assert.rejects(direct(), { status: 503 })
    throw new Error('invalid package')
  }
  await assert.rejects(registry.updateFromTgz('dimensions'), { status: 409 })
  assert.equal(swaps, 0)
  service.save = () => ({ revision: 0, data: { inventory: [1] } })
  const write = c.center.atomicWrite.bind(c.center)
  c.center.atomicWrite = async () => { throw new Error('no disk space') }
  await c.dispatch('depart', login)
  await assert.rejects(registry.updateFromTgz('dimensions'), { status: 409, message: /未写入/ })
  assert.equal(swaps, 0)
  c.center.atomicWrite = write
  await assert.rejects(registry.updateFromTgz('dimensions'), /invalid package/)
  assert.equal(swaps, 1)
  assert.equal(c.center.archive('shared', account.id).revision, 1)
  assert.equal((await c.dispatch('begin', { ...login, sessionId: 'new' })).state, 'authenticated')
})

test('a direct player cannot lose an uncommitted archive on logout or lease expiry', async t => {
  const { c, direct, account } = await fixture(t)
  const { session } = await direct()
  const commit = c.center.commit.bind(c.center)
  c.center.commit = async () => { throw new Error('write failure') }
  const snapshot = { action: 'archive', ...session, revision: 0, data: { inventory: ['ring'] } }
  await assert.rejects(c.machine('hall', snapshot), /write failure/)
  await assert.rejects(c.machine('hall', { ...snapshot, data: { inventory: [] } }), { status: 503 })
  c.center.now = () => session.seenAt + 60000
  c.expireDirect()
  assert.equal(c.center.sessions.get(account.id).sessionId, session.sessionId)
  c.center.commit = commit
  await c.machine('hall', { action: 'logout', ...session })
  assert.deepEqual(c.center.archive('shared', account.id).data, snapshot.data)
  assert.equal(c.center.sessions.size, 0)
})

for (const committed of [true, false]) test(`direct logout with a final snapshot is idempotent (committed=${committed})`, async t => {
  const { c, direct, account } = await fixture(t)
  const { session } = await direct()
  const final = { ...session, revision: 0, data: { inventory: ['ore'] } }
  if (committed) await c.machine('hall', { ...final, action: 'archive' })
  await assert.rejects(c.machine('hall', { ...final, action: 'logout', fence: session.fence - 1 }), { status: 409 })
  if (committed) await assert.rejects(c.machine('hall', { ...final, action: 'logout', data: { inventory: [] } }), { status: 409 })
  await c.machine('hall', { ...final, action: 'logout' })
  await c.machine('hall', { ...final, action: 'logout' })
  assert.equal(c.center.sessions.size, 0)
  const saved = c.center.archive('shared', account.id)
  assert.equal(saved.revision, 1)
  assert.deepEqual(saved.data, final.data)
})

test('only an unused grant with the current fence can skip a dead backend', async t => {
  const { c, service, first, grants } = await fixture(t)
  service.save = () => { throw new Error('unreachable') }
  await assert.rejects(c.prepare({ ...route('b'), unusedFence: first.fence - 1 }), /unreachable/)
  assert.equal(grants.length, 1)
  await assert.rejects(c.prepare({ ...route('hall'), unusedFence: first.fence }), /unreachable/)
  service.save = () => ({ data: null })
  const next = await c.prepare(route('b'))
  service.save = () => { throw new Error('unreachable') }
  await c.prepare({ ...route('hall'), unusedFence: next.fence })
  assert.equal(grants.at(-1).id, first.accountId)
  assert.ok(grants.at(-1).fence > first.fence)
})

test('a delayed source save cannot overwrite the destination after a takeover', async t => {
  const { c, service, first, direct, flushes, account } = await fixture(t)
  const started = deferred(), release = deferred()
  service.save = id => {
    if (id !== 'a') return { data: null }
    started.resolve()
    return release.promise
  }
  const switching = c.prepare(route('b'))
  await started.promise
  const replacement = direct()
  release.resolve({ revision: 0, data: { life: 345 } })
  const [moved, loginResult] = await Promise.all([switching, replacement])
  assert.deepEqual(flushes, ['a', 'b'])
  assert.equal(loginResult.archive.data.life, 345)
  assert.ok(loginResult.session.fence > moved.fence)
  await assert.rejects(c.complete('old'), { status: 409 })
  await c.dispatch('depart', login)
  assert.equal(c.center.sessions.get(account.id).sessionId, 'direct')
  await assert.rejects(c.machine('a', { action: 'archive', accountId: account.id, sessionId: 'old', fence: first.fence, revision: 1, data: { life: 10 } }), { status: 409 })
  assert.equal(c.center.archive('shared', account.id).data.life, 345)
})

test('mapping failure revokes the ticket and a stale rollback cannot clear a later visit', async t => {
  const { c, service, account } = await fixture(t)
  service.authorize = () => ({ localId: 0 })
  await assert.rejects(c.prepare(route('b')), { status: 400 })
  const fence = c.center.sessions.get(account.id).fence
  assert.equal(c.center.sessions.get(account.id).targetId, null)
  service.authorize = () => ({ localId: 1 })
  await c.prepare(route('hall'))
  await assert.rejects(c.center.move(account.id, 'old', null, fence), { status: 409 })
  assert.equal(c.center.sessions.get(account.id).targetId, 'hall')
})

for (const change of ['server', 'group', 'login', 'oversize', 'array']) test('archive import rejects a stale or invalid export: ' + change, async t => {
  const { c, service, account, targets } = await fixture(t)
  await c.dispatch('depart', login)
  service.remote = async () => {
    if (change === 'server') targets[0].serverId = 'other'
    if (change === 'group') targets[0].archiveGroupId = 'other'
    if (change === 'login') {
      await c.dispatch('begin', { ...login, sessionId: 'temporary' })
      await c.dispatch('depart', { sessionId: 'temporary' })
    }
    return { data: change === 'array' ? [] : { item: change === 'oversize' ? 'x'.repeat(262145) : 'item' } }
  }
  await assert.rejects(c.admin('archive-import', { targetId: 'a', accountId: account.id, revision: 0 }), { status: ['oversize', 'array'].includes(change) ? 400 : 409 })
  assert.equal(c.center.state.archiveRows.length, 0)
})

test('departure retries a lost snapshot response with exactly the original session and fence', async t => {
  const { c, service, first, account } = await fixture(t)
  const calls = []
  service.remote = async (id, url, body) => {
    calls.push({ id, url, body })
    if (calls.length === 1) throw new Error('response lost')
    return { data: { life: 385 }, revision: 0 }
  }
  await c.dispatch('depart', login)
  const request = { id: 'a', url: '/data/dimensions/session/flush', body: { sessionId: 'old', fence: String(first.fence), kick: 'false' } }
  assert.deepEqual(calls, [request, request])
  const saved = c.center.archive('shared', account.id)
  assert.equal(saved.revision, 1)
  assert.equal(saved.data.life, 385)
  assert.equal(c.center.sessions.size, 0)
})

test('a confirmed visit with an unreachable source blocks stale re-entry until the final save is recovered', async t => {
  const { c, service, first, account, events } = await fixture(t)
  await c.machine('a', { action: 'archive', accountId: account.id, sessionId: 'old', fence: first.fence, revision: 0, data: { life: 305 } })
  service.save = () => { throw new Error('offline') }
  await c.dispatch('depart', login)
  assert.deepEqual(events, ['archive.departFailed'])
  await assert.rejects(c.dispatch('begin', { ...login, sessionId: 'early' }), /offline/)
  await assert.rejects(c.reserveUpdate(), { status: 409 })
  assert.equal(c.center.archive('shared', account.id).data.life, 305)
  service.save = () => ({ revision: 1, data: { life: 240 } })
  assert.equal((await c.dispatch('begin', { ...login, sessionId: 'next' })).state, 'authenticated')
  assert.equal(c.center.archive('shared', account.id).data.life, 240)
})

test('a conflicting departure retry cannot orphan the account or rebase the stale snapshot', async t => {
  const { c, service, first, account } = await fixture(t)
  await c.machine('a', { action: 'archive', accountId: account.id, sessionId: 'old', fence: first.fence, revision: 0, data: { life: 250 } })
  service.save = () => { throw new Error('offline') }
  await c.dispatch('depart', login)
  service.save = () => ({ revision: 0, data: { life: 400 } })
  await assert.rejects(c.dispatch('begin', { ...login, sessionId: 'stale' }), { status: 409 })
  assert.equal(c.center.archive('shared', account.id).data.life, 250)
  service.save = () => ({ data: null })
  assert.equal((await c.dispatch('begin', { ...login, sessionId: 'after' })).state, 'authenticated')
})

test('a frozen retry of an already committed save does not advance its revision twice', async t => {
  const { c, service, first, account, grants } = await fixture(t)
  const data = { inventory: [{ netID: 8, stack: 7 }] }
  await c.machine('a', { action: 'archive', accountId: account.id, sessionId: 'old', fence: first.fence, revision: 0, data })
  service.save = () => ({ revision: 0, data: structuredClone(data) })
  await c.prepare(route('b'))
  assert.equal(grants.at(-1).archiveRevision, 1)
  assert.deepEqual(grants.at(-1).data, data)
})

test('empty management replies are not proof that the old character was frozen', async t => {
  const { c, service, grants, account } = await fixture(t)
  service.save = () => ({})
  await assert.rejects(c.prepare(route('b')), { status: 502 })
  assert.equal(grants.length, 1)
  assert.equal(c.center.sessions.get(account.id).targetId, 'a')
})

test('maintenance starting after the source snapshot revokes the frozen writer without replaying its save', async t => {
  const { c, service, first, account, flushes, grants } = await fixture(t)
  service.save = () => ({ data: { life: 340 }, revision: 0 })
  const check = c.center.checkMaintenance.bind(c.center)
  c.center.checkMaintenance = id => {
    if (id === 'b') throw Object.assign(new Error('maintenance'), { status: 409 })
    check(id)
  }
  await assert.rejects(c.prepare(route('b')), /maintenance/)
  assert.equal(c.center.sessions.get(account.id).targetId, null)
  await assert.rejects(c.machine('a', { action: 'archive', accountId: account.id, sessionId: login.sessionId, fence: first.fence, revision: 1, data: { life: 10 } }), { status: 409 })
  await c.prepare(route('hall'))
  assert.deepEqual(flushes, ['a'])
  assert.equal(grants.at(-1).archiveRevision, 1)
  assert.equal(grants.at(-1).data.life, 340)
})
