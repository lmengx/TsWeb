import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { defaults, validateConfig } from '../config.js'
import { DimensionsService } from '../service.js'
import { LogBuffer } from '../logs.js'
import { buildingFile } from '../../world-preview/test/fixtures/building.mjs'
import { maintenanceDefaults } from '../maintenance.js'

export const target = (id = 'hall', port = 27771) => ({ id, name: id, command: id, host: '127.0.0.1', port, serverId: id, enabled: true, entry: true, hidden: false })
export const config = () => ({ ...defaults(), enabled: true, listenHost: '127.0.0.1', listenPort: 27770, fallbackId: 'hall', targets: [target()] })

test('projectile diagnostics retain bounded counters without identity secrets or raw packets', async t => {
  const { service, supervisor } = await fixture(t)
  supervisor.emit('event', { type: 'projectile.tracking', sessionId: 's', targetId: 'hall', fromServer: true,
    slots: 1, bytes: 5000, replacements: 4096, updates: 4097, staleUpdates: 2, staleDestroys: 3,
    secret: 'private-secret', rawPacket: 'private-packet', owner: -1, index: Infinity })
  const entry = service.events.at(-1)
  assert.equal(entry.slots, 1); assert.equal(entry.replacements, 4096); assert.equal(entry.fromServer, true)
  for (const key of ['secret', 'rawPacket', 'owner', 'index']) assert.equal(entry[key], undefined)
})

test('independent game addresses, topology validation and secret stripping', () => {
  const value = config(); value.targets[0].bridgeKey = 'never from browser'
  assert.equal(validateConfig(value).targets[0].bridgeKey, undefined)
  assert.deepEqual(validateConfig(defaults()), defaults())
  for (const modify of [c => c.targets.push(target()), c => c.targets[0].port = c.listenPort, c => c.targets[0].host = 'http://host', c => c.targets[0].command = 'dimensions', c => c.fallbackId = '', c => c.targets[0].entry = false, c => c.targets[0].enabled = 'true']) {
    const invalid = config(); modify(invalid); assert.throws(() => validateConfig(invalid), { status: 400 })
  }
})

test('multiline password failure text survives configuration validation', () => {
  const value = config(), message = '密码错误\n请私信机器人\n改密码 新密码'
  value.identity = { ...value.identity, passwordFailure: message }
  assert.equal(validateConfig(value).identity.passwordFailure, message)
})

test('center callback URL is explicit, normalized and cannot contain credentials or request parameters', () => {
  assert.equal(validateConfig(config()).centerBaseUrl, '')
  assert.equal(validateConfig({ ...config(), centerBaseUrl: 'https://panel.example.com/panel/' }).centerBaseUrl, 'https://panel.example.com/panel')
  for (const centerBaseUrl of [null, 123, 'file:///tmp/test', 'http://user:secret@panel.example.com', 'https://panel.example.com/?token=secret', 'https://panel.example.com/#x', 'not a URL']) assert.throws(() => validateConfig({ ...config(), centerBaseUrl }), { status: 400 })
})

test('cross-machine callback URL persists and reaches child policy while entry stays stopped', async t => {
  const { service, state, supervisor, dir } = await fixture(t)
  const saved = await service.save({ ...config(), enabled: false, centerBaseUrl: 'https://panel.example.com/' }, {})
  assert.equal(saved.config.centerBaseUrl, 'https://panel.example.com')
  assert.equal(JSON.parse(state.calls.at(-1).body.policy).hookBase, saved.config.centerBaseUrl)
  assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'state.json'), 'utf8')).config.centerBaseUrl, saved.config.centerBaseUrl)
  assert.equal(supervisor.status.phase, 'stopped')
  const candidate = structuredClone(service.state.config); candidate.centerBaseUrl = 'https://other.example.com'
  state.offline = true
  await service.save(candidate, {})
  assert.equal(service.bridges.hall.ready, false)
  state.offline = false
  await service.reconcile()
  assert.equal(service.bridges.hall.ready, true)
  assert.equal(JSON.parse(state.calls.at(-1).body.policy).hookBase, candidate.centerBaseUrl)
})

test('captcha defaults off for new and legacy configurations and only accepts booleans', () => {
  assert.equal(defaults().captchaEnabled, false)
  const legacy = config(); delete legacy.captchaEnabled
  assert.equal(validateConfig(legacy).captchaEnabled, false)
  assert.equal(validateConfig({ ...legacy, captchaEnabled: true }).captchaEnabled, true)
  for (const invalid of ['true', 1, null, {}]) assert.throws(() => validateConfig({ ...legacy, captchaEnabled: invalid }), { status: 400 })
})

test('captcha world settings migrate to builtin and reject paths, missing assets and invalid coordinate pairs', () => {
  const legacy = config(); delete legacy.captchaWorld
  assert.deepEqual(validateConfig(legacy).captchaWorld, defaults().captchaWorld)
  const world = { source: 'trb', assetId: 'a'.repeat(64), spawnX: 4, spawnY: 10 }
  assert.deepEqual(validateConfig({ ...legacy, captchaWorld: world }).captchaWorld, world)
  assert.throws(() => validateConfig({ ...legacy, captchaWorld: { ...world, source: 'tsb' } }), /来源无效/)
  for (const invalid of [null, [], { ...world, source: 'path' }, { ...world, assetId: '../state.json' }, { ...world, assetId: '' }, { ...world, spawnX: -1 }, { ...world, spawnX: 1.5 }, { ...world, spawnY: null }]) assert.throws(() => validateConfig({ ...legacy, captchaWorld: invalid }), { status: 400 })
})

test('complete switch commands support distinct arguments, normalize spacing and reject duplicates or reserved roots', () => {
  const value = config(); value.targets[0].command = ' WORLD \t BUILD '
  value.targets.push({ ...target('farm', 27772), command: 'world farm' }, { ...target('root', 27773), command: 'world' })
  assert.deepEqual(validateConfig(value).targets.map(t => t.command), ['world build', 'world farm', 'world'])
  for (const command of ['World  BUILD', 'dimensions build', 'ping test', '/world build', 'world\nbuild', 'world build!', 'a'.repeat(129)]) {
    const invalid = structuredClone(value); invalid.targets[1].command = command
    assert.throws(() => validateConfig(invalid), { status: 400 })
  }
})

class Supervisor extends EventEmitter {
  logs = new LogBuffer()
  log(level, message) { this.logs.append(level, message) }
  status = { phase: 'stopped' }; applied = []
  async apply(c) { this.applied.push(structuredClone(c)); this.publish({ phase: c.enabled ? 'running' : 'stopped', appliedRevision: c.revision }) }
  publish(patch) { Object.assign(this.status, patch) }
  async rpc() { return [] }
  async close() { this.closed = true }
}
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimensions-service-')); const supervisor = new Supervisor()
  const state = { offline: false, malformed: false, calls: [] }
  const servers = new Map(['hall', 'world'].map(id => [id, { id, enabled: true, host: '127.0.0.1', port: 7878, token: 'private-token' }]))
  const ctx = { paths: { dataOf: () => dir }, auth: { canAccessServer: (user, id) => user?.denied !== id }, servers: { getRaw: id => servers.get(id) }, tshock: { async postFor(server, url, body) {
    state.calls.push({ server, url, body }); if (state.offline) throw new Error('REST temporarily offline')
    return { ok: true, data: { status: '200', protocol: 1, enabled: body.enabled === 'true' && !state.malformed, dimension: body.dimension, keyId: createHash('sha256').update(body.key).digest('hex') } }
  } } }
  const service = new DimensionsService(ctx, { supervisor, intervalMs: 1000000 }); await service.init(); await service.reconcile()
  t.after(async () => { await service.close(); await fs.rm(dir, { recursive: true, force: true }) })
  return { service, state, servers, supervisor, dir }
}

test('upgrade reads configurations with an obsolete disabled protocol package', async t => {
  const { service, dir } = await fixture(t)
  await service.save(config(), {})
  const file = path.join(dir, 'state.json')
  const saved = JSON.parse(await fs.readFile(file, 'utf8'))
  await service.close()
  await fs.writeFile(file, JSON.stringify({ ...saved, protocolPackage: { revision: 2, payload: null, enabled: false } }))
  const migrated = new DimensionsService(service.ctx, { supervisor: new Supervisor(), intervalMs: 1000000 })
  t.after(() => migrated.close())
  await migrated.init()
  await migrated.reconcile()
  assert.deepEqual(migrated.state.config, saved.config)
  assert.deepEqual(migrated.state.keys, saved.keys)
  assert.equal(migrated.supervisor.status.phase, 'running')
  await migrated.save({ ...migrated.state.config, connectionLimit: 10 }, {})
  const updated = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.equal(updated.config.connectionLimit, 10)
  assert.equal(Object.hasOwn(updated, 'protocolPackage'), false)
})

test('stopped entry still synchronizes direct-login policy and Users backup without launching the proxy', async t => {
  const { service, state, supervisor } = await fixture(t)
  await service.save({ ...config(), enabled: false }, {})
  state.calls.length = 0
  const candidate = structuredClone(service.state.config)
  candidate.targets[0].allowDirect = true
  candidate.targets[0].backupUsers = true
  const result = await service.save(candidate, {})
  assert.equal(state.calls.length, 1)
  const policy = JSON.parse(state.calls[0].body.policy)
  assert.equal(policy.allowDirect, true)
  assert.equal(policy.backupUsers, true)
  assert.equal(result.bridges.hall.ready, true)
  assert.equal(supervisor.status.phase, 'stopped')
  assert.equal(supervisor.status.entryReady, false)
  assert.equal(supervisor.applied.some(c => c.enabled), false)
  state.calls.length = 0
  await service.save({ ...service.state.config, targets: [{ ...service.state.config.targets[0], allowDirect: false, backupUsers: false }] }, {})
  assert.equal(JSON.parse(state.calls[0].body.policy).allowDirect, false)
  assert.equal(JSON.parse(state.calls[0].body.policy).backupUsers, false)
})

test('stopping the entry precedes bridge requests and an offline child reports unsynchronized policy', async t => {
  const { service, state, supervisor } = await fixture(t)
  await service.save(config(), {})
  const originalBridge = service.bridge.bind(service)
  service.bridge = (...args) => { assert.equal(supervisor.status.phase, 'stopped'); return originalBridge(...args) }
  state.offline = true
  const candidate = structuredClone(service.state.config)
  candidate.enabled = false
  candidate.targets[0].allowDirect = true
  candidate.targets[0].backupUsers = true
  const result = await service.save(candidate, {})
  assert.equal(result.bridges.hall.ready, false)
  assert.equal(result.bridges.hall.degraded, true)
  assert.match(result.bridges.hall.error, /offline/)
  state.offline = false
  await service.reconcile()
  assert.equal(service.bridges.hall.ready, true)
  assert.equal(service.bridges.hall.degraded, undefined)
  assert.equal(supervisor.status.phase, 'stopped')
})

test('enabling maintenance with live players requires an explicit choice and never persists transient transfers', async t => {
  const { service, supervisor, dir } = await fixture(t)
  await service.save({ ...config(), targets: [target(), target('world', 27772)] }, {})
  const calls = []
  supervisor.rpc = async (type, data) => { calls.push({ type, data }); return type === 'sessions' ? [{ id: 'p', targetId: 'hall' }] : { results: [{ sessionId: 'p', maintenance: true }] } }
  const candidate = structuredClone(service.state.config)
  candidate.targets[0].maintenance = { ...maintenanceDefaults(), enabled: true }
  await assert.rejects(service.save(candidate, {}), { status: 409 })
  assert.equal(service.state.config.targets[0].maintenance.enabled, false)
  await assert.rejects(service.save({ ...candidate, maintenanceTransfers: [{ targetId: 'hall', destinationId: 'unknown' }] }, {}), { status: 400 })
  await assert.rejects(service.save({ ...candidate, maintenanceTransfers: [{ targetId: 'hall', destinationId: 'maintenance' }, { targetId: 'hall', destinationId: 'keep' }] }, {}), { status: 400 })
  const result = await service.save({ ...candidate, maintenanceTransfers: [{ targetId: 'hall', destinationId: 'maintenance' }] }, {})
  assert.equal(result.maintenanceTransfer.results[0].maintenance, true)
  assert.deepEqual(calls.at(-1), { type: 'maintenanceTransfer', data: [{ targetId: 'hall', destinationId: 'maintenance' }] })
  const persisted = JSON.parse(await fs.readFile(path.join(dir, 'state.json'), 'utf8'))
  assert.equal(persisted.config.maintenanceTransfers, undefined)
  assert.equal(persisted.config.targets[0].maintenance.enabled, true)
})

test('maintenance allows keep or a ready real destination and reports post-save RPC failure honestly', async t => {
  for (const destinationId of ['keep', 'world']) {
    const { service, supervisor } = await fixture(t)
    await service.save({ ...config(), targets: [target(), target('world', 27772)] }, {})
    const calls = []
    supervisor.rpc = async (type, data) => { calls.push({ type, data }); if (type === 'sessions') return [{ targetId: 'hall' }]; throw new Error('移动超时') }
    const candidate = structuredClone(service.state.config)
    candidate.targets[0].maintenance.enabled = true
    const result = await service.save({ ...candidate, maintenanceTransfers: [{ targetId: 'hall', destinationId }] }, {})
    assert.equal(result.saved, true); assert.equal(service.state.config.targets[0].maintenance.enabled, true)
    if (destinationId === 'keep') assert.equal(calls.some(c => c.type === 'maintenanceTransfer'), false)
    else assert.match(result.maintenanceTransfer.error, /移动超时/)
  }
})

test('maintenance can keep an entry available with an unpaired offline backend', async t => {
  const { service, state, supervisor } = await fixture(t)
  state.offline = true
  const candidate = config(); candidate.targets[0].maintenance = { ...maintenanceDefaults(), enabled: true, mode: 'world' }
  await service.save(candidate, {})
  const applied = supervisor.applied.at(-1)
  assert.equal(applied.enabled, true); assert.equal(applied.targets[0].enabled, true)
  assert.equal(applied.targets[0].backendReady, false); assert.equal(supervisor.status.phase, 'running')
})

test('TSB maintenance assets enforce scope, reference protection and preparation without leaking terrain into saved configuration', async t => {
  const { service, supervisor, dir } = await fixture(t)
  await service.save(config(), {})
  const file = buildingFile(20, 12, (raw, i, x, y) => { raw.fill(0, i, i + 14); if (y === 11) { raw.writeUInt16LE(0x20, i + 5); raw.writeUInt16LE(1, i) } })
  const body = { name: '维护.tsb', data: file.bytes.toString('base64') }
  await assert.rejects(service.maintenanceWorld('upload', body, { denied: 'hall' }), { status: 403 })
  const { asset } = await service.maintenanceWorld('upload', body, {})
  assert.equal(asset.name, '维护.tsb')
  assert.equal((await service.captchaWorld('list', null, {})).assets.length, 0)
  const candidate = structuredClone(service.state.config)
  candidate.targets[0].maintenance = { ...maintenanceDefaults(), enabled: true, mode: 'world', world: { source: 'tsb', assetId: asset.id, spawnX: 4, spawnY: 10 } }
  await service.save(candidate, {})
  assert.equal(supervisor.applied.at(-1).targets[0].maintenancePreparedWorld.spawnX, 4)
  const persisted = JSON.parse(await fs.readFile(path.join(dir, 'state.json'), 'utf8'))
  assert.equal(persisted.config.targets[0].maintenancePreparedWorld, undefined)
  await assert.rejects(service.maintenanceWorld('remove', { id: asset.id }, {}), { status: 409 })
  await fs.rm(path.join(dir, 'maintenance-worlds', asset.id + '.trb'))
  await service.save({ ...service.state.config, enabled: false }, {})
  assert.equal(supervisor.status.phase, 'stopped')
  await assert.rejects(service.save({ ...service.state.config, enabled: true }, {}), { status: 404 })
  const disabled = structuredClone(service.state.config); disabled.enabled = true; disabled.targets[0].maintenance.enabled = false
  await service.save(disabled, {})
  assert.equal(supervisor.status.phase, 'running')
  await assert.rejects(service.maintenanceWorld('remove', { id: asset.id }, {}), { status: 409 })
  const cleared = structuredClone(service.state.config); cleared.targets[0].maintenance = maintenanceDefaults()
  await service.save(cleared, {})
  await service.maintenanceWorld('remove', { id: asset.id }, {})
  assert.equal((await service.maintenanceWorld('list', null, {})).assets.length, 0)
})

test('disabled maintenance with a missing old building cannot block healthy enabled targets', async t => {
  const { service, supervisor, dir } = await fixture(t)
  const file = buildingFile(20, 12, (raw, i, x, y) => { raw.fill(0, i, i + 14); if (y === 11) { raw.writeUInt16LE(0x20, i + 5); raw.writeUInt16LE(1, i) } })
  const { asset } = await service.maintenanceWorld('upload', { name: 'maintenance.tsb', data: file.bytes.toString('base64') }, {})
  const maintained = { ...target('world', 27772), maintenance: { ...maintenanceDefaults(), enabled: true, world: { source: 'tsb', assetId: asset.id, spawnX: null, spawnY: null } } }
  await service.save({ ...config(), targets: [target(), maintained] }, {})
  await fs.rm(path.join(dir, 'maintenance-worlds', asset.id + '.trb'))
  const candidate = structuredClone(service.state.config); candidate.targets[1].enabled = false
  await service.save(candidate, {})
  assert.equal(supervisor.status.appliedRevision, service.state.config.revision)
  assert.equal(supervisor.applied.at(-1).targets[0].enabled, true)
  assert.equal(supervisor.applied.at(-1).targets[1].enabled, false)
  assert.equal(supervisor.applied.at(-1).targets[1].maintenancePreparedWorld, undefined)
})

test('deleted management servers permit incremental repair, durable removal and stopping, but reject activation and new broken bindings', async t => {
  const { service, servers, dir } = await fixture(t)
  await service.save({ ...config(), targets: [target(), target('world', 27772)] }, {})
  servers.delete('hall'); servers.delete('world')
  assert.deepEqual(service.targetIssues().map(issue => [issue.id, issue.reason]), [['hall', 'missing'], ['world', 'missing']])
  const edited = structuredClone(service.state.config); edited.targets[1].name = '可编辑的残留'
  await service.save(edited, {})
  await assert.rejects(service.save({ ...service.state.config, targets: service.state.config.targets.map(row => ({ ...row, serverId: 'unknown' + row.id })) }, {}), /管理服务器不存在/)
  await assert.rejects(service.save({ ...service.state.config, connectionLimit: 7 }, { denied: 'hall' }), { status: 403 })
  await assert.rejects(service.control('restart', { revision: service.state.config.revision, confirm: true }, {}), { status: 400 })
  assert.equal(service.state.config.enabled, true, 'failed restart must not stop the current proxy')
  await service.control('stop', { revision: service.state.config.revision, confirm: true }, {})
  assert.equal(service.state.config.enabled, false)
  await assert.rejects(service.control('start', { revision: service.state.config.revision }, {}), { status: 400 })
  await service.save({ ...service.state.config, targets: service.state.config.targets.filter(row => row.id !== 'world') }, {})
  assert.deepEqual(service.state.config.targets.map(row => row.id), ['hall'])
  const removed = await service.save({ ...service.state.config, targets: [], fallbackId: '' }, {})
  assert.equal(removed.saved, true)
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'state.json'), 'utf8')).config.targets, [])
  assert.deepEqual((await service.status({})).targetIssues, [])
})

test('disabled management servers preserve editable drafts and cannot be activated', async t => {
  const { service, servers } = await fixture(t)
  await service.save(config(), {})
  servers.get('hall').enabled = false
  assert.equal(service.targetIssues()[0].reason, 'disabled')
  await service.save({ ...service.state.config, connectionLimit: 6 }, {})
  await service.control('stop', { revision: service.state.config.revision, confirm: true }, {})
  await assert.rejects(service.save({ ...service.state.config, enabled: true }, {}), /已删除或停用/)
  servers.get('hall').enabled = true
  await service.control('start', { revision: service.state.config.revision }, {})
  assert.equal(service.state.config.enabled, true)
})

test('TRB upload and selection honor scope, persist separately, validate before config save and reach the proxy only after saving', async t => {
  const { service, supervisor, dir } = await fixture(t)
  const file = buildingFile(20, 12, (raw, i, x, y) => { raw.fill(0, i, i + 14); if (y === 11) { raw.writeUInt16LE(0x20, i + 5); raw.writeUInt16LE(1, i) } })
  await service.save(config(), {})
  const body = { name: '入服.trb', data: file.bytes.toString('base64') }
  await assert.rejects(service.captchaWorld('upload', body, { denied: 'hall' }), { status: 403 })
  const uploaded = await service.captchaWorld('upload', body, {})
  assert.equal(service.state.config.revision, 1)
  assert.equal(supervisor.applied.at(-1).captchaPreparedWorld, undefined)
  const world = { source: 'trb', assetId: uploaded.asset.id, spawnX: 4, spawnY: 10 }
  await assert.rejects(service.save({ ...service.state.config, captchaWorld: { ...world, spawnX: 0 } }, {}), /出生点/)
  assert.equal(service.state.config.revision, 1)
  await service.save({ ...service.state.config, captchaEnabled: true, captchaWorld: world }, {})
  assert.equal(supervisor.applied.at(-1).captchaPreparedWorld.spawnX, 4)
  const persisted = JSON.parse(await fs.readFile(path.join(dir, 'state.json'), 'utf8'))
  assert.deepEqual(persisted.config.captchaWorld, world)
  assert.equal(persisted.config.captchaPreparedWorld, undefined)
  assert.ok(!JSON.stringify(persisted).includes('tile.encoding'))
  await assert.rejects(service.captchaWorld('remove', { id: uploaded.asset.id }, {}), { status: 409 })
  await assert.rejects(service.captchaWorld('read', { id: uploaded.asset.id }, { denied: 'hall' }), { status: 403 })
  await service.save({ ...service.state.config, captchaWorld: { ...defaults().captchaWorld } }, {})
  await service.captchaWorld('remove', { id: uploaded.asset.id }, {})
  assert.equal((await service.captchaWorld('list', null, {})).assets.length, 0)
})
test('missing or corrupted selected terrain cannot block stopping or disabling captcha, but still blocks activation', async t => {
  for (const damaged of ['missing', 'corrupted']) {
    const { service, supervisor, dir } = await fixture(t)
    const file = buildingFile(20, 12, (raw, i, x, y) => { raw.fill(0, i, i + 14); if (y === 11) { raw.writeUInt16LE(0x20, i + 5); raw.writeUInt16LE(1, i) } })
    const { asset } = await service.captchaWorld('upload', { name: 'admission.trb', data: file.bytes.toString('base64') }, {})
    const world = { source: 'trb', assetId: asset.id, spawnX: null, spawnY: null }
    await service.save({ ...config(), captchaEnabled: true, captchaWorld: world }, {})
    const resource = path.join(dir, 'captcha-worlds', asset.id + '.trb')
    if (damaged === 'missing') await fs.rm(resource)
    else await fs.writeFile(resource, 'damaged')
    const failure = { status: damaged === 'missing' ? 404 : 422 }
    const stopped = await service.control('stop', { revision: service.state.config.revision, confirm: true }, {})
    assert.equal(stopped.config.enabled, false)
    assert.equal(supervisor.status.phase, 'stopped')
    assert.deepEqual(stopped.config.captchaWorld, world)
    await assert.rejects(service.control('start', { revision: service.state.config.revision }, {}), failure)
    assert.equal(service.state.config.enabled, false)
    await fs.writeFile(resource, file.bytes)
    await service.control('start', { revision: service.state.config.revision }, {})
    if (damaged === 'missing') await fs.rm(resource)
    else await fs.writeFile(resource, 'damaged again')
    const disabled = await service.save({ ...service.state.config, captchaEnabled: false }, {})
    assert.equal(disabled.config.enabled, true)
    assert.equal(disabled.config.captchaEnabled, false)
    assert.equal(supervisor.status.phase, 'running')
    assert.equal(supervisor.applied.at(-1).captchaPreparedWorld, undefined)
    await assert.rejects(service.save({ ...service.state.config, captchaEnabled: true }, {}), failure)
    assert.equal(service.state.config.captchaEnabled, false)
    const persisted = JSON.parse(await fs.readFile(path.join(dir, 'state.json'), 'utf8'))
    assert.equal(persisted.config.captchaEnabled, false)
    assert.deepEqual(persisted.config.captchaWorld, world)
  }
})

test('durable revision, scope enforcement, paired activation, REST outage and changed endpoint', async t => {
  const { service, state, supervisor, dir } = await fixture(t)
  await assert.rejects(service.save(config(), { denied: 'hall' }), { status: 403 })
  const saved = await service.save(config(), { username: 'admin' })
  assert.equal(saved.config.revision, 1); assert.equal(saved.runtime.phase, 'running')
  assert.equal(state.calls[0].body.enabled, 'true')
  const disk = JSON.parse(await fs.readFile(path.join(dir, 'state.json'), 'utf8'))
  assert.match(disk.keys.hall, /^[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(saved).includes(disk.keys.hall))
  assert.ok(!JSON.stringify(await service.status({})).includes('private-token'))
  await assert.rejects(service.save(config(), {}), { status: 409 })
  state.offline = true; const count = supervisor.applied.length; await service.reconcile()
  assert.equal(service.bridges.hall.ready, true); assert.equal(service.bridges.hall.degraded, true)
  assert.equal(supervisor.applied.length, count)
  const changed = structuredClone(saved.config); changed.targets[0].port++
  await service.save(changed, {}); assert.equal(service.bridges.hall.ready, false); assert.equal(supervisor.status.phase, 'running'); assert.equal(supervisor.status.entryReady, false)
  state.offline = false; await service.reconcile(); assert.equal(supervisor.status.phase, 'running')
})

test('losing the only default keeps healthy worlds running, population and sessions active; explicit stop still stops', async t => {
  const { service, servers, supervisor } = await fixture(t)
  await service.save({ ...config(), targets: [target(), { ...target('world', 27772), entry: false }] }, {})
  servers.get('hall').enabled = false
  await service.reconcile()
  const applied = supervisor.applied.at(-1)
  assert.equal(applied.enabled, true)
  assert.equal(applied.targets.find(row => row.id === 'world').enabled, true)
  assert.equal(applied.targets.find(row => row.id === 'hall').enabled, false)
  assert.equal(supervisor.status.phase, 'running'); assert.equal(supervisor.status.entryReady, false)
  const calls = []; supervisor.rpc = async method => { calls.push(method); return [] }
  await service.status({}); await service.refreshPopulation()
  assert.deepEqual(calls, ['sessions', 'population'])
  servers.get('hall').enabled = true; await service.reconcile()
  assert.equal(supervisor.status.entryReady, true); assert.equal(supervisor.status.error, '')
  await service.control('stop', { revision: service.state.config.revision, confirm: true }, {})
  assert.equal(supervisor.applied.at(-1).enabled, false)
})

test('a saved stop during population polling cannot be overwritten by an older enabled snapshot', async t => {
  const { service, supervisor } = await fixture(t)
  await service.save(config(), {})
  let release, entered
  const started = new Promise(resolve => { entered = resolve })
  service.readPopulation = () => { entered(); return new Promise(resolve => { release = resolve }) }
  service.lastApplied = ''
  const sync = service.reconcile(); await started
  const stopped = service.save({ ...service.state.config, enabled: false }, {})
  await service.queue; release([]); await Promise.all([sync, stopped])
  assert.equal(supervisor.applied.at(-1).enabled, false)
  assert.equal(supervisor.status.phase, 'stopped')
})

test('process controls require scope, current revision and confirmation, and stop persists', async t => {
  const { service, supervisor } = await fixture(t)
  await service.save(config(), {})
  supervisor.status.pid = 123
  await assert.rejects(service.control('stop', { revision: 1, confirm: true }, { denied: 'hall' }), { status: 403 })
  await assert.rejects(service.control('stop', { revision: 0, confirm: true }, {}), { status: 409 })
  await assert.rejects(service.control('restart', { revision: 1 }, {}), { status: 409 })
  const restarted = await service.control('restart', { revision: 1, confirm: true }, {})
  assert.equal(restarted.config.enabled, true); assert.equal(restarted.runtime.phase, 'running')
  const stopped = await service.control('stop', { revision: restarted.config.revision, confirm: true }, {})
  assert.equal(stopped.config.enabled, false)
  const count = supervisor.applied.length; await service.reconcile(); assert.equal(supervisor.applied.length, count + 1)
  assert.equal(supervisor.applied.at(-1).enabled, false)
  const started = await service.control('start', { revision: stopped.config.revision }, {})
  assert.equal(started.runtime.phase, 'running')
  assert.throws(() => service.logs({}, { denied: 'hall' }), { status: 403 })
  assert.ok(service.logs({}, {}).logs.length >= 3)
})
test('unproven or malformed bridge never opens entry; removal revocation retries durably', async t => {
  const { service, state, supervisor } = await fixture(t)
  state.malformed = true; await service.save(config(), {}); assert.equal(supervisor.status.phase, 'waiting')
  state.malformed = false; await service.reconcile(); assert.equal(supervisor.status.phase, 'running')
  state.offline = true
  await service.save({ ...defaults(), revision: 1 }, {})
  assert.equal(service.state.retired.length, 1); assert.equal(supervisor.status.phase, 'stopped')
  state.offline = false; await service.reconcile()
  assert.equal(service.state.retired.length, 0); assert.equal(state.calls.at(-1).body.enabled, 'false')
})

test('authority changes preflight native connections even while the proxy is stopped; failure never persists', async t => {
  const { service, state, supervisor } = await fixture(t)
  await service.save(config(), {})
  let online = 1, malformed = false
  service.ctx.tshock.fetchFor = async () => ({ ok: true, data: { protocol: 1, online: malformed ? '0' : online, sessions: [] } })
  const candidate = structuredClone(service.state.config); candidate.enabled = false; candidate.identity.enabled = true
  await assert.rejects(service.save(candidate, {}), { status: 409 })
  assert.equal(service.state.config.identity.enabled, false)
  malformed = true; await assert.rejects(service.save(candidate, {}), { status: 502 })
  assert.equal(service.state.config.revision, 1)
  malformed = false; online = 0; await service.save(candidate, {})
  assert.equal(supervisor.status.phase, 'stopped')
  service.accounts.center.sessions.set('active', { sessionId: 'direct' })
  await assert.rejects(service.save({ ...service.state.config, identity: { ...service.state.config.identity, enabled: false } }, {}), { status: 409 })
  service.accounts.center.sessions.clear()
  const removal = { ...defaults(), revision: service.state.config.revision }
  online = 1; await assert.rejects(service.save(removal, {}), { status: 409 })
  assert.equal(service.state.config.targets.length, 1)
  assert.equal(state.calls.filter(c => c.body.enabled === 'false').length, 0)
})

test('managed accounts require an exact-name bridge before routes become ready', async t => {
  const { service } = await fixture(t)
  service.state.config.identity.enabled = true
  const key = 'a'.repeat(64), row = target()
  let nameMatching
  service.ctx.tshock.postFor = async (_server, _url, body) => ({ ok: true, data: { status: '200', protocol: 1, identityProtocol: 1, nameMatching, version: '1.2.4', enabled: true, dimension: body.dimension, keyId: createHash('sha256').update(key).digest('hex') } })
  await assert.rejects(service.bridge(row, key), /原名精确匹配/)
  nameMatching = 'ordinal'
  assert.equal((await service.bridge(row, key)).ready, true)
  service.state.config.identity.enabled = false; nameMatching = undefined
  assert.equal((await service.bridge(row, key)).ready, true)
})

test('changed account policy cannot reuse bridge readiness proven under an older policy', async t => {
  const { service, state, supervisor } = await fixture(t)
  await service.save(config(), {})
  assert.equal(service.bridges.hall.ready, true)
  state.offline = true
  const candidate = structuredClone(service.state.config); candidate.targets[0].backupUsers = true
  await service.save(candidate, {})
  assert.equal(service.bridges.hall.ready, false)
  assert.equal(supervisor.status.entryReady, false)
  state.offline = false; await service.reconcile()
  assert.equal(service.bridges.hall.ready, true)
})

test('disabling a managed target revokes the old bridge after checking native population', async t => {
  const { service, state } = await fixture(t)
  service.ctx.tshock.fetchFor = async () => ({ ok: true, data: { protocol: 1, online: 0, sessions: [] } })
  const initial = config(); initial.identity.enabled = true
  await service.save(initial, {})
  const candidate = structuredClone(service.state.config); candidate.enabled = false; candidate.targets[0].enabled = false; candidate.fallbackId = ''
  await service.save(candidate, {})
  assert.ok(state.calls.some(c => c.body.enabled === 'false' && JSON.parse(c.body.policy).managed === false))
  assert.equal(service.state.retired.length, 0)
})

test('transfer audit retains bounded evidence summaries and excludes arbitrary IPC fields', async t => {
  const { service, supervisor } = await fixture(t)
  for (let i = 0; i < 105; i++) supervisor.emit('event', { type: 'transfer.finished', sessionId: 's1', targetId: 'hall', secret: 'private-secret', transfer: { id: String(i), targetId: 'hall', result: 'superseded_by_next_switch', confirmationAmbiguous: true, c2sSpawnConfirmed: false, secret: 'private-secret', rawPacket: 'private-packet' } })
  const { events } = await service.status({})
  assert.equal(events.length, 100); assert.equal(events[0].transfer.id, '104')
  assert.equal(events[0].transfer.confirmationAmbiguous, true)
  assert.ok(!JSON.stringify(events).includes('private-'))
})

test('removing a deleted managed binding keeps revocation queued and still checks active sessions', async t => {
  const { service, servers } = await fixture(t)
  service.ctx.tshock.fetchFor = async () => ({ ok: true, data: { protocol: 1, online: 0, sessions: [] } })
  const initial = config(); initial.identity.enabled = true
  await service.save(initial, {})
  servers.delete('hall')
  const removal = { ...service.state.config, enabled: false, targets: [], fallbackId: '' }
  service.accounts.center.sessions.set('active', { sessionId: 'direct' })
  await assert.rejects(service.save(removal, {}), { status: 409 })
  service.accounts.center.sessions.clear()
  const result = await service.save(removal, {})
  assert.equal(result.config.targets.length, 0)
  assert.deepEqual(service.state.retired.map(row => row.serverId), ['hall'])
})

test('stopping clears obsolete population and prevents late poll results from reaching the proxy', async t => {
  const { service, supervisor } = await fixture(t)
  const response = online => ({ ok: true, data: { protocol: 1, online, sessions: [] } })
  service.ctx.tshock.fetchFor = async () => response(7)
  await service.save(config(), {})
  assert.equal((await service.status({})).population[0].online, 7)
  let release
  service.ctx.tshock.fetchFor = () => new Promise(resolve => { release = resolve })
  const sent = []
  supervisor.rpc = async (method, rows) => { if (method === 'population') sent.push(rows); return [] }
  const poll = service.refreshPopulation()
  await service.control('stop', { revision: 1, confirm: true }, {})
  release(response(8)); await poll
  assert.deepEqual((await service.status({})).population, [])
  assert.deepEqual(sent, [])
})

test('a slower population read cannot replace a newer successful result for the same revision', async t => {
  const { service } = await fixture(t)
  await service.save(config(), {})
  let release
  service.ctx.tshock.fetchFor = () => new Promise(resolve => { release = resolve })
  const first = service.readPopulation()
  const response = online => ({ ok: true, data: { protocol: 1, online, sessions: [] } })
  service.ctx.tshock.fetchFor = async () => response(3)
  await service.readPopulation()
  release(response(10))
  await first
  assert.equal((await service.status({})).population[0].online, 3)
})

test('a stale poll cannot deliver old counts during a new configuration or failed reapply', async t => {
  const { service, supervisor } = await fixture(t)
  const response = online => ({ ok: true, data: { protocol: 1, online, sessions: [] } })
  service.ctx.tshock.fetchFor = async () => response(7)
  await service.save(config(), {})
  let release
  service.ctx.tshock.fetchFor = () => new Promise(resolve => { release = resolve })
  const sent = []
  supervisor.rpc = async (method, rows) => { if (method === 'population') sent.push(rows); return [] }
  const poll = service.refreshPopulation()
  service.ctx.tshock.fetchFor = async () => response(3)
  await service.save({ ...service.state.config, connectionLimit: 8 }, {})
  release(response(10)); await poll
  assert.deepEqual(sent, [])
  assert.equal((await service.status({})).population[0].online, 3)
  supervisor.status.appliedRevision = 1
  await service.refreshPopulation()
  assert.deepEqual(sent, [])
  supervisor.status.appliedRevision = 2
  await service.refreshPopulation()
  assert.equal(sent[0][0].online, 3)
})

test('active city preparation failures surface in runtime status and recover after terrain is restored', async t => {
  const { service, supervisor } = await fixture(t)
  service.ctx.tshock.fetchFor = async () => ({ ok: true, data: { protocol: 1, online: 0, sessions: [] } })
  const initial = config()
  initial.identity.enabled = true
  initial.identity.mainCity.enabled = true
  await service.save(initial, {})
  const prepare = service.mainCityWorlds.prepare.bind(service.mainCityWorlds)
  service.mainCityWorlds.prepare = async () => { throw new Error('建筑丢失') }
  await assert.rejects(service.reconcile(), /建筑丢失/)
  assert.match(supervisor.status.error, /虚拟主城加载失败.*建筑丢失/)
  service.mainCityWorlds.prepare = prepare
  await service.reconcile()
  assert.doesNotMatch(supervisor.status.error, /虚拟主城加载失败/)
})
