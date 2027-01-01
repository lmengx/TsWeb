import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { DimensionsService } from '../service.js'
import { WorldOnboarding } from '../worlds.js'
const hash = value => createHash('sha256').update(value).digest('hex')
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimensions-onboarding-'))
  const supervisor = Object.assign(new EventEmitter(), { status: { phase: 'stopped' }, publish(patch) { Object.assign(this.status, patch) }, async apply(c) { this.status = { phase: c.enabled ? 'running' : 'stopped' } }, async close() {}, async rpc() { return [] } })
  const state = { sync: {}, deployments: [], probes: [], requests: [], badProbe: false, limits: { revision: 'a'.repeat(64), maxSlots: 20, reservedSlots: 2, serverFullReason: 'full' } }
  const servers = new Map(['a', 'b'].map(id => [id, { id, host: 'rest.example', port: 7878, enabled: true }]))
  const ctx = { paths: { dataOf: () => dir }, auth: { canAccessServer: (u, id) => u?.denied !== id }, servers: { getRaw: id => servers.get(id) },
    plugins: { deploy: async (name, id) => state.deployments.push([name, id]), get: () => ({ sync: state.sync }) },
    tshock: {
      async fetchFor(server, pathname) { state.requests.push(['GET', pathname]); return { ok: true, data: pathname.endsWith('settings') ? state.limits : { protocol: 1, gameVersion: 'Terraria319', online: 7, sessions: ['session-1'] } } },
      async postFor(server, pathname, body) {
        state.requests.push(['POST', pathname, body])
        if (pathname.endsWith('settings')) {
          if (body.revision !== state.limits.revision) return { ok: true, data: { status: 409, error: 'config.json 已更改' } }
          state.limits = { ...body, revision: 'b'.repeat(64) }; return { ok: true, data: { ...state.limits, effective: { ...body } } }
        }
        return { ok: true, data: { status: 200, protocol: 1, dimension: body.dimension, enabled: body.enabled === 'true', keyId: hash(body.key), version: '1.1.0' } }
      }
    } }
  const service = new DimensionsService(ctx, { supervisor, intervalMs: 1000000 }); await service.init()
  const worlds = new WorldOnboarding(service, async (row, key, options) => { state.probes.push({ row, key, options }); if (state.badProbe) throw new Error('游戏握手失败'); return { verified: true } })
  t.after(async () => { await worlds.close(); await service.close(); await fs.rm(dir, { recursive: true, force: true }) })
  const prepare = id => worlds.prepare({ revision: service.state.config.revision, target: { serverId: id, name: id, command: id, host: 'game.example', port: 7777 + (id === 'b' ? 1 : 0) } }, { username: 'admin' })
  const synced = id => { state.sync[id] = { phase: 'synced', desiredHash: 'release', runningHash: 'release', installedHash: 'release' } }
  return { service, worlds, state, prepare, synced }
}
test('onboarding waits for running DLL and game proof; first world defaults once; secrets stay internal', async t => {
  const f = await fixture(t), first = await f.prepare('a')
  assert.deepEqual(f.state.deployments, [['dimensions', 'a']]); assert.equal(f.service.state.config.targets.length, 0)
  assert.equal((await f.worlds.check(first.id, {}, { username: 'admin' })).phase, 'deploying')
  f.synced('a')
  const result = await f.worlds.check(first.id, { password: 'transient' }, { username: 'admin' })
  assert.equal(result.phase, 'complete'); assert.equal(result.config.targets[0].entry, true)
  assert.equal(result.config.fallbackId, result.targetId)
  assert.equal(f.state.probes[0].row.host, 'game.example')
  assert.equal(f.service.state.keys[result.targetId], f.state.probes[0].key)
  assert.ok(!JSON.stringify(result).includes('transient')); assert.ok(!JSON.stringify(result).includes(f.state.probes[0].key))
  const second = await f.prepare('b'); f.synced('b')
  const added = await f.worlds.check(second.id, {}, { username: 'admin' })
  assert.equal(added.config.targets[1].entry, false)
  assert.equal(added.config.targets[0].entry, true)
})
test('deployment submission failures leave no stuck job and do not blame the Host connection', async t => {
  const f = await fixture(t)
  const logged = t.mock.method(console, 'error', () => {})
  const deploy = f.service.ctx.plugins.deploy
  const cause = new Error('internal registry failure')
  f.service.ctx.plugins.deploy = async () => { throw cause }
  await assert.rejects(f.prepare('a'), error => error.status === 502 && /任务提交失败/.test(error.message) && !/internal registry|Host 连接/.test(error.message))
  assert.equal(logged.mock.calls[0].arguments[1], cause)
  assert.equal(f.worlds.jobs.size, 0)
  assert.equal(f.service.state.config.targets.length, 0)
  f.service.ctx.plugins.deploy = deploy
  assert.equal((await f.prepare('a')).phase, 'deploying')
})
test('failed proof does not add a world; cancelling revokes staging; jobs retain scope and ownership', async t => {
  const f = await fixture(t), job = await f.prepare('a'); f.synced('a'); f.state.badProbe = true
  await assert.rejects(f.worlds.check(job.id, {}, { username: 'other' }), { status: 404 })
  await assert.rejects(f.worlds.check(job.id, {}, { username: 'admin', denied: 'a' }), { status: 403 })
  const result = await f.worlds.check(job.id, {}, { username: 'admin' })
  assert.equal(result.phase, 'error'); assert.equal(f.service.state.config.targets.length, 0)
  await f.worlds.cancel(job.id, { username: 'admin' })
  assert.equal(f.state.requests.at(-1)[2].enabled, 'false')
})

test('abandoned jobs can be discovered, resumed or cancelled by their owner without leaking keys', async t => {
  const f = await fixture(t), first = await f.prepare('a')
  const key = f.worlds.jobs.get(first.id).key
  assert.deepEqual(f.worlds.list({ username: 'other' }).jobs, [])
  assert.deepEqual(f.worlds.list({ username: 'admin', denied: 'a' }).jobs, [])
  const recovered = f.worlds.list({ username: 'admin' }).jobs
  assert.equal(recovered.length, 1); assert.equal(recovered[0].target.serverId, 'a')
  assert.ok(!JSON.stringify(recovered).includes(key)); assert.equal(recovered[0].revision, 0)
  await assert.rejects(f.prepare('a'), { status: 409 })
  await f.worlds.cancel(first.id, { username: 'admin' })
  assert.equal(f.worlds.list({ username: 'admin' }).jobs.length, 0)
  const second = await f.prepare('a'); f.synced('a')
  assert.equal((await f.worlds.check(second.id, {}, { username: 'admin' })).phase, 'complete')
  assert.equal(f.worlds.list({ username: 'admin' }).jobs.length, 0)
})

test('stale recovered jobs remain cancellable and running jobs cannot be pruned or cancelled', async t => {
  const f = await fixture(t), first = await f.prepare('a'), job = f.worlds.jobs.get(first.id)
  job.at = Date.now() - 1200001; job.running = true
  await f.prepare('b')
  assert.equal(f.worlds.jobs.has(first.id), true)
  assert.equal(f.worlds.list({ username: 'admin' }).jobs[0].expired, true)
  await assert.rejects(f.worlds.cancel(first.id, { username: 'admin' }), { status: 409 })
  job.running = false
  await f.worlds.cancel(first.id, { username: 'admin' })
  assert.equal(job.phase, 'cancelled')
})
test('population includes all backend players and admission writes are separate, scoped and revision checked', async t => {
  const f = await fixture(t), job = await f.prepare('a'); f.synced('a')
  const added = await f.worlds.check(job.id, {}, { username: 'admin' }), id = added.targetId
  const rows = await f.service.readPopulation(); assert.equal(rows[0].online, 7); assert.deepEqual(rows[0].sessions, ['session-1'])
  const before = structuredClone(f.service.state.config), read = await f.service.admission(id, {})
  assert.equal(read.maxSlots, 20)
  await assert.rejects(f.service.admission(id, { denied: 'a' }), { status: 403 })
  await assert.rejects(f.service.admission(id, {}, { ...read, maxSlots: 0 }), { status: 400 })
  const saved = await f.service.admission(id, {}, { ...read, maxSlots: 21, arbitrary: 'strip' })
  assert.equal(saved.maxSlots, 21); assert.equal(f.state.requests.at(-1)[2].arbitrary, undefined)
  await assert.rejects(f.service.admission(id, {}, { ...read, maxSlots: 22 }), { status: 409 })
  assert.deepEqual(f.service.state.config, before)
})
