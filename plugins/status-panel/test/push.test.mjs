import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { defaultConfig } from '../config.js'
import { makeFakeHost, makeGameHalf, makeMemoryFs, makeOnlineStats, waitFor } from './support/fake-host.mjs'

const config = patch => ({ ...defaultConfig(), ...patch })
const configPath = '/api/status-panel/config'
const reads = h => h.fake.calls.filter(c => c.pathname === '/data/statuspanel/config')
const writes = h => h.fake.calls.filter(c => c.pathname === '/data/statuspanel/config/set')

async function mount(t, options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'status-panel-direct-'))
  const game = options.game || makeGameHalf({ serverIds: ['one', 'two'] })
  const fs = makeMemoryFs()
  // A historical backend copy must never be used, replaced or replayed.
  const oldFile = path.join(dir, 'config.json').split(path.sep).join('/')
  const oldContents = JSON.stringify({ servers: { one: config({ spacerWidth: 499 }) } })
  fs.files.set(oldFile, oldContents)
  const registrations = []
  const fake = makeFakeHost({
    dataDir: dir,
    servers: ['one', 'two'].map(id => ({ raw: { id, name: id, enabled: true } })),
    fetchFor: (server, url, params) => game.fetchFor(server, url, params),
    services: options.online ? { onlineStats: options.online } : {},
  })
  const app = fake.ctx.webServer.app
  fake.ctx.webServer.app = Object.fromEntries(['get', 'post'].map(method => [method, (url, ...handlers) => {
    registrations.push({ method, url, handlers })
    return app[method](url, ...handlers)
  }]))
  const dispose = await apply(fake.ctx, {
    dataDir: dir, configFile: oldFile, fsApi: fs,
    push: { reconcileIntervalMs: 1, retryIntervalMs: 5, retryMaxIntervalMs: 5,
      onlineReconcileIntervalMs: 0, onlineDebounceMs: 0, ...options.push },
  })
  t.after(async () => { await dispose(); await rm(dir, { recursive: true, force: true }) })
  return { fake, game, fs, oldFile, oldContents, dispose, registrations,
    get: (id = 'one') => fake.call('get', configPath, { headers: { 'x-server-id': id } }),
    save: (value, id = 'one') => fake.call('post', configPath, { headers: { 'x-server-id': id }, body: { config: value } }),
    patch: updates => fake.call('post', configPath, { headers: { 'x-server-id': 'one' }, body: { updates } }),
    auditFile: path.join(dir, 'audit.jsonl'),
  }
}

test('opening reads the selected game configuration every time, without importing or overwriting it', async t => {
  const h = await mount(t)
  h.game.setConfig('one', config({ spacerWidth: 75 }))
  h.game.setConfig('two', config({ spacerWidth: 85 }))
  assert.equal((await h.get()).data.config.spacerWidth, 75)
  assert.equal((await h.get('two')).data.config.spacerWidth, 85)
  h.game.setConfig('one', config({ spacerWidth: 95 }))
  assert.equal((await h.get()).data.config.spacerWidth, 95)
  assert.equal(reads(h).length, 3)
  assert.equal(writes(h).length, 0)
  assert.equal(h.fs.files.get(h.oldFile), h.oldContents)
  assert.equal(h.fake.hasRoute('post', '/api/status-panel/import'), false)
  assert.equal(h.fake.hasRoute('post', '/api/status-panel/push'), false)
})

test('save writes only the selected game, preserves row metadata and reports success after confirmation', async t => {
  const h = await mount(t)
  h.game.setConfig('two', config({ spacerWidth: 85 }))
  const edited = config({ enabled: true, spacerWidth: 90, panelSpacers: { default: 70 },
    panels: { default: [{ typeName: 'StaticText', text: 'custom', updateInterval: 120, extension: { keep: true } }] } })
  const result = await h.save(edited)
  assert.equal(result.status, 200)
  assert.equal(result.data.ok, true)
  assert.equal('push' in result.data, false)
  assert.equal(writes(h).length, 1)
  assert.equal(writes(h)[0].serverId, 'one')
  assert.deepEqual((await h.get()).data.config, edited)
  assert.equal((await h.get('two')).data.config.spacerWidth, 85)
  assert.equal(h.fake.calls.some(c => c.pathname.endsWith('/snapshot')), false)
  assert.equal(h.fs.files.get(h.oldFile), h.oldContents)
  const audit = (await readFile(h.auditFile, 'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(audit.at(-1).action, 'status-panel.config.set')
  assert.equal(audit.at(-1).actor, 'tester')
  assert.equal(audit.at(-1).serverId, 'one')
})

test('partial edits merge with current game values, including outside edits and concurrent updates', async t => {
  const h = await mount(t)
  h.game.setConfig('one', config({ enabled: true, spacerWidth: 95 }))
  await Promise.all([h.patch({ logLevel: 'DEBUG' }), h.patch({ 'panelSpacers.default': 40 })])
  const current = (await h.get()).data.config
  assert.equal(current.enabled, true)
  assert.equal(current.spacerWidth, 95)
  assert.equal(current.logLevel, 'DEBUG')
  assert.deepEqual(current.panelSpacers, { default: 40 })
  await h.patch({ 'panelSpacers.default': null })
  assert.deepEqual((await h.get()).data.config.panelSpacers, {})
  assert.equal((await h.patch({ unsupported: true })).status, 400)
})

test('startup, server loading, reconnect and retry never replay a backend configuration', async t => {
  const online = makeOnlineStats({ total: 12 })
  const h = await mount(t, { online, push: { onlineReconcileIntervalMs: 10 } })
  h.game.setConfig('one', config({ spacerWidth: 95 }))
  h.game.setBehavior('one', 'onlineFail')
  h.fake.fire('servers/loaded')
  h.fake.fire('push/connected', { serverId: 'one' })
  await waitFor(() => h.fake.calls.filter(c => c.pathname.endsWith('/online')).length >= 6)
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(writes(h).length, 0)
  assert.equal(h.fake.calls.some(c => c.pathname.endsWith('/snapshot')), false)
  assert.equal(h.fs.files.get(h.oldFile), h.oldContents)
  assert.equal((await h.get()).data.config.spacerWidth, 95)
})

for (const [mode, status, message] of [
  ['missing', 501, /未安装/], ['forbidden', 502, /权限不足/],
]) {
  test('game read failure is returned instead of editable defaults: ' + mode, async t => {
    const h = await mount(t)
    h.game.setBehavior('one', mode)
    const result = await h.get()
    assert.equal(result.status, status)
    assert.match(result.data.error, message)
    assert.equal('config' in result.data, false)
  })
}

test('unknown server is rejected without any game writes', async t => {
  const h = await mount(t)
  assert.equal((await h.get('unknown')).status, 404)
  assert.equal((await h.save(config(), 'unknown')).status, 404)
  assert.equal(writes(h).length, 0)
})

test('invalid edits are rejected before saving to the game', async t => {
  const h = await mount(t)
  const result = await h.save(config({ spacerWidth: -1 }))
  assert.equal(result.status, 400)
  assert.equal(writes(h).length, 0)
})

test('game disk failures never return success or produce a deferred configuration retry', async t => {
  const h = await mount(t)
  h.game.setSource('one', 'file')
  h.game.setSaveError('one', 'disk full')
  const result = await h.save(config({ spacerWidth: 80 }))
  assert.equal(result.status, 502)
  assert.match(result.data.error, /disk full/)
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(writes(h).length, 1)
  assert.equal(h.fs.files.get(h.oldFile), h.oldContents)
})

test('a game load failure blocks reading and all edit paths without overwriting defaults', async t => {
  const h = await mount(t)
  h.game.setSource('one', 'default')
  h.game.setSaveError('one', '配置文件读取失败：invalid JSON')
  for (const result of [await h.get(), await h.save(config()), await h.patch({ spacerWidth: 80 })]) {
    assert.equal(result.status, 502)
    assert.match(result.data.error, /读取配置失败.*invalid JSON/)
    assert.equal('config' in result.data, false)
  }
  assert.equal(writes(h).length, 0)
  h.game.setSaveError('one', '')
  assert.equal((await h.get()).status, 200)
  assert.equal((await h.save(config())).status, 200)
})

test('a previous disk failure is disclosed on read and still allows retrying save', async t => {
  const h = await mount(t)
  h.game.setSource('one', 'local-rest')
  h.game.setSaveError('one', 'disk full')
  const result = await h.get()
  assert.equal(result.status, 200)
  assert.equal(result.data.saveError, 'disk full')
  h.game.setSaveError('one', '')
  assert.equal((await h.save(config({ spacerWidth: 80 }))).status, 200)
  assert.equal((await h.get()).data.saveError, '')
})

test('configuration health check failure blocks reading and saving', async t => {
  const game = makeGameHalf({ serverIds: ['one', 'two'] })
  const original = game.fetchFor.bind(game)
  game.fetchFor = (server, url, params) => url.endsWith('/status')
    ? { ok: false, status: 500, data: { error: 'status unavailable' } } : original(server, url, params)
  const h = await mount(t, { game })
  assert.equal((await h.get()).status, 502)
  assert.equal((await h.save(config())).status, 502)
  assert.equal(writes(h).length, 0)
})

test('status never exposes unfiltered online servers to subadmins', async t => {
  const online = makeOnlineStats({ total: 12, servers: [
    { id: 'one', name: 'allowed', playercount: 5 },
    { id: 'two', name: 'restricted', playercount: 7 },
  ] })
  const h = await mount(t, { online })
  await waitFor(() => h.game.allOnline.get('one') === 12)
  h.fake.ctx.auth.canAccessServer = (user, id) => user.usergroup !== 'subadmin' || user.serverId === String(id)
  h.fake.ctx.auth.filterServers = (user, servers) => servers.filter(s => h.fake.ctx.auth.canAccessServer(user, s.id))
  const handler = h.registrations.find(r => r.url === '/api/status-panel/status').handlers.at(-1)
  const invoke = async user => {
    let data
    const res = { json(value) { data = value; return res }, status() { return res } }
    await handler({ user, headers: { 'x-server-id': 'one' }, query: {} }, res)
    return data
  }
  const limited = await invoke({ usergroup: 'subadmin', serverId: 'one' })
  assert.equal('servers' in limited.online, false)
  assert.deepEqual(limited.online.perServer.map(s => s.id), ['one'])
  assert.deepEqual(limited.servers.map(s => s.id), ['one'])
  assert.equal(limited.online.total, 5)
  assert.equal(JSON.stringify(limited).includes('restricted'), false)
  const full = await invoke({ usergroup: 'superadmin' })
  assert.deepEqual(full.online.perServer.map(s => s.id), ['one', 'two'])
  assert.equal(full.online.total, 12)
})

for (const response of [
  { status: '403', error: 'denied' }, { ok: false, error: 'denied' }, {},
]) {
  test('HTTP 200 without a successful game save cannot report success: ' + JSON.stringify(response), async t => {
    const game = makeGameHalf({ serverIds: ['one', 'two'] })
    const original = game.fetchFor.bind(game)
    game.fetchFor = (server, url, params) => url.endsWith('/config/set')
      ? { ok: true, status: 200, data: response } : original(server, url, params)
    const h = await mount(t, { game })
    const result = await h.save(config())
    assert.equal(result.status, 502)
    assert.equal(result.data.ok, undefined)
  })
}

test('all registered routes keep authentication and server manager authorization', async t => {
  const h = await mount(t)
  assert.equal(h.registrations.length, 7)
  for (const route of h.registrations) {
    assert.equal(route.handlers.length, 4, route.url)
    assert.ok(route.handlers[0][Symbol.for('tsweb.access.action')], 'registered policy gate precedes legacy guards')
  }
})

test('online counts continue independently and cannot modify game configuration', async t => {
  const online = makeOnlineStats({ total: 12 })
  const h = await mount(t, { online })
  await waitFor(() => h.game.allOnline.get('one') === 12)
  online.setTotal(25)
  online.fire('change')
  await waitFor(() => h.game.allOnline.get('one') === 25)
  assert.equal(h.game.allOnline.get('two'), 25)
  assert.equal(writes(h).length, 0)
  assert.equal((await h.fake.call('get', '/api/status-panel/online')).data.online.total, 25)
})
