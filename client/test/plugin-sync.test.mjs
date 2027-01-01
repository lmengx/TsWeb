import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { PluginSync, releaseHash } from '../../src/plugin-sync.js'

const dll = text => ({ fileName: 'plugin/Business.dll', base64: Buffer.from(text).toString('base64'),
  sha256: createHash('sha256').update(text).digest('hex'), size: text.length })

function fixture(saved) {
  let now = 1000, content = dll('current'), session = 'session-1', online = true
  const calls = []
  const registry = {
    entries: saved || [{ name: 'business', version: '1.0.0', enabled: true, dlls: [{}] }],
    servers: { servers: [{ id: 'game', enabled: true }, { id: 'disabled', enabled: false }] },
    get(name) { return this.entries.find(e => e.name === name) },
    async persist() { this.saved = structuredClone(this.entries) },
    async _collectDlls() { return [content] },
    push: {
      session: id => online && id === 'game' ? session : null,
      send: (id, event, payload) => calls.push({ id, event, payload }),
      install: (id, payload) => calls.push({ id, event: 'plugin.install', payload }),
      unload: (id, name, task) => calls.push({ id, event: 'plugin.unload', payload: { name, ...task } }),
    },
  }
  const sync = new PluginSync(registry, { now: () => now, timeout: 100 })
  return { registry, sync, calls, state: () => registry.entries[0].sync.game,
    change(text, version = '1.0.0') { content = dll(text); registry.entries[0].version = version },
    advance(ms) { now += ms }, offline() { online = false }, reconnect() { online = true; session += '-new' },
    async report(plugins = []) {
      await sync.report({ serverId: 'game', sessionId: session, protocol: 2, plugins })
      await sync.tail
    },
    ack(payload = {}) {
      const task = this.state().task
      return sync.ack({ serverId: 'game', pluginName: 'business', operation: 'install', sessionId: session,
        taskId: task.id, runningHash: task.hash, installedHash: task.hash, ok: true, ...payload })
    },
  }
}

test('automatic sync queries inventory first, accepts higher game versions and sends current bytes', async () => {
  const f = fixture()
  await f.sync.tick()
  assert.deepEqual(f.calls.map(c => c.event), ['plugin.inventory'])
  await f.report([{ name: 'business', version: '99.0.0', runningHash: 'f'.repeat(64), installedHash: 'f'.repeat(64) }])
  assert.equal(f.calls[1].event, 'plugin.install')
  assert.equal(f.calls[1].payload.version, '1.0.0')
  assert.equal(f.state().phase, 'applying')
  assert.ok(f.registry.saved[0].sync.game.task, 'intent persisted before sending')
  await f.ack()
  assert.equal(f.state().phase, 'synced')
  await f.sync.tick()
  assert.equal(f.calls.length, 2, 'matching hashes must not retransmit')
})

test('same-version and lower-version content changes both sync automatically', async () => {
  const f = fixture()
  await f.report()
  await f.ack()
  f.change('different-same-version')
  await f.sync.tick()
  assert.equal(f.calls.at(-1).event, 'plugin.install')
  assert.equal(f.calls.at(-1).payload.version, '1.0.0')
  await f.ack()
  f.change('rollback-content', '0.1.0')
  await f.sync.tick()
  assert.equal(f.calls.at(-1).payload.version, '0.1.0')
})

test('verified staged install waits for activation without reuploading or claiming running success', async () => {
  const f = fixture()
  await f.report()
  const hash = f.state().task.hash
  await f.ack({ runningHash: null, activation: 'waiting-for-world' })
  assert.equal(f.state().phase, 'staged')
  assert.equal(f.state().runningHash, null)
  assert.equal(f.registry.entries[0].servers.game, 'staged')
  await f.sync.tick()
  assert.equal(f.calls.filter(c => c.event === 'plugin.install').length, 1)
  await f.report([{ name: 'business', runningHash: hash, installedHash: hash }])
  assert.equal(f.state().phase, 'synced')
  assert.equal(f.calls.filter(c => c.event === 'plugin.install').length, 1)
})

test('offline intent survives host restart; reconnect checks actual running hash before sending', async () => {
  const f = fixture()
  f.offline()
  await f.sync.tick()
  assert.equal(f.state().phase, 'waiting')
  const restarted = fixture(f.registry.saved)
  await restarted.sync.tick()
  assert.equal(restarted.calls[0].event, 'plugin.inventory')
  const hash = releaseHash([dll('current')])
  await restarted.report([{ name: 'business', runningHash: hash, installedHash: hash }])
  assert.equal(restarted.state().phase, 'synced')
  assert.equal(restarted.calls.length, 1)
})

test('file landed but old code running does not count as synced; wrong and stale acknowledgements are ignored', async () => {
  const f = fixture(), hash = releaseHash([dll('current')])
  await f.report([{ name: 'business', runningHash: 'e'.repeat(64), installedHash: hash }])
  const id = f.state().task.id
  await f.ack({ taskId: 'old-task' })
  await f.ack({ sessionId: 'old-session' })
  assert.equal(f.state().task.id, id)
  await f.ack({ runningHash: 'e'.repeat(64) })
  assert.equal(f.state().phase, 'retry')
  assert.notEqual(f.registry.entries[0].servers.game, 'loaded')
  f.advance(10000)
  await f.sync.tick()
  assert.equal(f.state().phase, 'applying')
})

test('lost ack is recovered by inventory instead of reapplying an already running release', async () => {
  const f = fixture()
  await f.report()
  const hash = f.state().task.hash
  f.advance(101)
  await f.sync.tick()
  assert.equal(f.calls.at(-1).event, 'plugin.inventory')
  await f.report([{ name: 'business', runningHash: hash, installedHash: hash }])
  assert.equal(f.state().phase, 'synced')
  assert.equal(f.calls.filter(c => c.event === 'plugin.install').length, 1)
})

test('new content waits for the in-flight operation, then converges to current hash', async () => {
  const f = fixture()
  await f.report()
  const oldTask = structuredClone(f.state().task)
  f.change('newer-content')
  await f.sync.tick()
  assert.equal(f.calls.filter(c => c.event === 'plugin.install').length, 1)
  await f.ack({ taskId: oldTask.id, runningHash: oldTask.hash, installedHash: oldTask.hash })
  assert.equal(f.state().phase, 'applying')
  assert.notEqual(f.state().task.hash, oldTask.hash)
  await f.ack()
  assert.equal(f.state().phase, 'synced')
})

test('only one plugin applies per server at a time, across repeated reconciliation', async () => {
  const f = fixture()
  f.registry.entries.push({ name: 'second', version: '1', enabled: true, dlls: [{}] })
  await f.report()
  await f.sync.tick()
  assert.equal(f.calls.filter(c => c.event === 'plugin.install').length, 1)
  await f.ack()
  assert.equal(f.calls.filter(c => c.event === 'plugin.install').length, 2)
  assert.equal(f.calls.at(-1).payload.name, 'second')
})

test('transport errors retry; reconnect ignores callbacks from the previous session', async () => {
  const f = fixture()
  f.registry.push.install = () => { throw new Error('socket closed') }
  await f.report()
  assert.equal(f.state().phase, 'retry')
  f.registry.push.install = (id, payload) => f.calls.push({ id, event: 'plugin.install', payload })
  f.reconnect()
  await f.sync.tick()
  await f.sync.report({ serverId: 'game', sessionId: 'session-1', protocol: 2, plugins: [] })
  assert.equal(f.state().phase, 'checking')
  f.advance(10000)
  await f.report()
  assert.equal(f.state().phase, 'applying')
})

test('hash canonical form detects changed and removed files, rejects filename collisions', () => {
  const a = dll('a'), b = { ...dll('b'), fileName: 'plugin/Other.dll' }
  assert.equal(releaseHash([a, b]), releaseHash([b, a]))
  assert.notEqual(releaseHash([a, b]), releaseHash([a]))
  assert.throws(() => releaseHash([a, { ...b, fileName: 'other/BUSINESS.dll' }]), /重复/)
})

test('removal waits for an in-flight install, persists offline intent and finishes only after unload confirmation', async () => {
  const f = fixture()
  await f.report()
  f.registry.entries[0].removing = true
  f.state().excluded = true
  f.state().manual = true
  await f.sync.tick()
  assert.equal(f.calls.at(-1).event, 'plugin.install')
  await f.ack()
  assert.equal(f.calls.at(-1).event, 'plugin.unload')
  assert.equal(f.registry.entries.length, 1)
  await f.ack({ operation: 'unload', runningHash: null, installedHash: null })
  assert.equal(f.registry.entries.length, 0)
})

test('explicit withdrawal survives reconciliation until a manual resync requests the plugin again', async () => {
  const f = fixture()
  await f.report()
  await f.ack()
  await f.sync.exclude('business', 'game')
  assert.equal(f.state().desiredHash, null)
  await f.ack({ operation: 'unload', runningHash: null, installedHash: null })
  await f.sync.tick()
  assert.equal(f.state().phase, 'unloaded')
  await f.sync.request('business', 'game')
  assert.equal(f.state().phase, 'applying')
  assert.equal(f.calls.at(-1).event, 'plugin.install')
})

test('removing all DLL declarations withdraws the old runtime and permits future automatic installs', async () => {
  const f = fixture()
  await f.report()
  await f.ack()
  f.registry.entries[0].dlls = []
  await f.sync.tick()
  assert.equal(f.calls.at(-1).event, 'plugin.unload')
  assert.equal(f.state().desiredHash, null)
  assert.equal(f.state().phase, 'applying', 'withdrawal must wait for actual confirmation')
  assert.equal(f.state().excluded, undefined, 'removing DLLs must not become a permanent manual exclusion')
  await f.ack({ operation: 'unload', runningHash: null, installedHash: null })
  assert.equal(f.state().phase, 'unloaded')
  f.registry.entries[0].dlls = [{}]
  await f.sync.tick()
  assert.equal(f.calls.at(-1).event, 'plugin.install')
  await f.ack()
  assert.equal(f.state().phase, 'synced')
})

test('removing DLLs waits for an in-flight install and keeps withdrawal intent across offline restart', async () => {
  const f = fixture()
  await f.report()
  const hash = f.state().task.hash
  f.registry.entries[0].dlls = []
  await f.sync.tick()
  assert.equal(f.calls.at(-1).event, 'plugin.install')
  await f.ack()
  assert.equal(f.calls.at(-1).event, 'plugin.unload')
  f.offline()
  await f.sync.tick()
  assert.equal(f.state().phase, 'waiting')
  const restarted = fixture(f.registry.saved)
  await restarted.report([{ name: 'business', runningHash: hash, installedHash: hash }])
  assert.equal(restarted.calls.at(-1).event, 'plugin.unload')
  await restarted.ack({ operation: 'unload', runningHash: null, installedHash: null })
  assert.equal(restarted.state().phase, 'unloaded')
})

test('backend-only packages without any game deployment do not acquire synthetic sync targets', async () => {
  const f = fixture()
  f.registry.entries[0].dlls = []
  await f.report()
  assert.equal(f.registry.entries[0].sync, undefined)
  assert.equal(f.calls.filter(c => c.event !== 'plugin.inventory').length, 0)
})

test('old stuck removal records ignore untouched disabled and newly added servers', async () => {
  const f = fixture()
  const entry = f.registry.entries[0]
  Object.assign(entry, { enabled: false, removing: true, dlls: [], sync: {
    game: { phase: 'queued', excluded: true, manual: true },
    disabled: { phase: 'queued', excluded: true, manual: true },
  } })
  f.registry.servers.servers.push({ id: 'new-game', enabled: true })
  await f.report()
  assert.equal(f.registry.entries.length, 0, 'no never-deployed server should block completed removal')
  assert.equal(f.calls.filter(c => c.event === 'plugin.install' || c.event === 'plugin.unload').length, 0)
})

test('removal still waits for a disabled server with a possibly delivered install', async () => {
  const f = fixture()
  Object.assign(f.registry.entries[0], { enabled: false, removing: true, sync: {
    game: { phase: 'queued', excluded: true, manual: true },
    disabled: { phase: 'waiting', excluded: true, manual: true, attempts: 1 },
  } })
  await f.report()
  assert.equal(f.registry.entries.length, 1)
  assert.equal(f.registry.entries[0].sync.disabled.attempts, 1)
  f.registry.servers.servers.find(s => s.id === 'disabled').enabled = true
  const hash = releaseHash([dll('current')])
  f.registry.push.session = () => 'session-1'
  await f.sync.report({ serverId: 'disabled', sessionId: 'session-1', protocol: 2,
    plugins: [{ name: 'business', runningHash: hash, installedHash: hash }] })
  const task = f.registry.entries[0].sync.disabled.task
  assert.equal(f.calls.at(-1).event, 'plugin.unload')
  await f.sync.ack({ serverId: 'disabled', pluginName: 'business', sessionId: 'session-1', taskId: task.id,
    operation: 'unload', ok: true, runningHash: null, installedHash: null })
  assert.equal(f.registry.entries.length, 0)
})

test('install delivery remains tracked after a content change resets attempts and the server goes offline', async () => {
  const f = fixture()
  await f.report()
  f.change('replacement-before-first-ack')
  await f.sync.tick()
  assert.equal(f.state().attempts, 0)
  f.offline()
  await f.sync.tick()
  const entry = f.registry.entries[0]
  entry.removing = true
  f.state().manual = true
  f.state().excluded = true
  f.registry.servers.servers.find(s => s.id === 'game').enabled = false
  await f.sync.tick()
  assert.equal(f.registry.entries.length, 1, 'a possibly delivered old install must still be withdrawn')
  assert.equal(f.sync.mayHavePlugin(entry, 'game'), true)
})

test('slow uploads do not block other servers, acknowledgements or withdrawal intent', { timeout: 3000 }, async () => {
  const f = fixture()
  f.registry.servers.servers.push({ id: 'fast', enabled: true })
  f.registry.push.session = id => id === 'disabled' ? null : `session-${id}`
  let releaseUpload
  f.registry.push.install = (id, payload) => {
    f.calls.push({ id, event: 'plugin.install', payload })
    if (id === 'game') return new Promise(resolve => { releaseUpload = resolve })
  }
  await f.sync.report({ serverId: 'game', sessionId: 'session-game', protocol: 2, plugins: [] })
  const slowTask = structuredClone(f.state().task)
  await f.sync.report({ serverId: 'fast', sessionId: 'session-fast', protocol: 2, plugins: [] })
  assert.equal(f.calls.filter(c => c.event === 'plugin.install').length, 2)
  const fastTask = f.registry.entries[0].sync.fast.task
  await f.sync.ack({ serverId: 'fast', sessionId: 'session-fast', pluginName: 'business', taskId: fastTask.id,
    operation: 'install', ok: true, runningHash: fastTask.hash, installedHash: fastTask.hash })
  assert.equal(f.registry.entries[0].sync.fast.phase, 'synced')
  await f.sync.exclude('business', 'game')
  f.advance(1000)
  await f.sync.tick()
  assert.equal(f.state().task.id, slowTask.id, 'receipt timeout must not expire an active upload')
  assert.equal(f.calls.filter(c => c.id === 'game' && c.event === 'plugin.unload').length, 0)
  assert.equal(f.calls.filter(c => c.id === 'game' && c.event === 'plugin.inventory').length, 0,
    'inventory must not interrupt a chunk upload')
  releaseUpload()
  await new Promise(resolve => setImmediate(resolve))
  await f.sync.tail
  assert.equal(f.state().task.deadline, 2100, 'receipt timeout starts after upload acceptance')
  await f.sync.ack({ serverId: 'game', sessionId: 'session-game', pluginName: 'business', taskId: slowTask.id,
    operation: 'install', ok: true, runningHash: slowTask.hash, installedHash: slowTask.hash })
  assert.equal(f.calls.filter(c => c.id === 'game' && c.event === 'plugin.unload').length, 1)
})

test('late failure from an old upload cannot overwrite a replacement session task', { timeout: 3000 }, async () => {
  const f = fixture()
  let rejectOld
  f.registry.push.install = () => new Promise((resolve, reject) => { rejectOld = reject })
  await f.sync.report({ serverId: 'game', sessionId: 'session-1', protocol: 2, plugins: [] })
  f.reconnect()
  f.registry.push.install = () => new Promise(() => {})
  await f.sync.report({ serverId: 'game', sessionId: 'session-1-new', protocol: 2, plugins: [] })
  const replacement = structuredClone(f.state().task)
  rejectOld(new Error('old upload failed'))
  await new Promise(resolve => setImmediate(resolve))
  await f.sync.tail
  assert.deepEqual(f.state().task, replacement)
  assert.equal(f.state().error, null)
  assert.equal(f.sync.transfers.get('game').sessionId, 'session-1-new')
  await f.sync.stop()
})

test('重连后不沿用上一会话的已同步结论，按新清单重新核对并收敛', async () => {
  const f = fixture(), hash = releaseHash([dll('current')])
  await f.report([{ name: 'business', runningHash: hash, installedHash: hash }])
  assert.equal(f.state().phase, 'synced')
  f.reconnect()
  await f.sync.tick()
  assert.equal(f.state().phase, 'checking', '新会话没有清单前不能沿用上一会话的已同步')
  assert.equal(f.state().runningHash ?? null, null)
  assert.equal(f.state().installedHash ?? null, null)
  assert.equal(f.calls.at(-1).event, 'plugin.inventory')
  // 服上仍是旧版：连接核对后必须下发当前版本（宿主侧先停旧版再装新版）
  const stale = 'a'.repeat(64)
  await f.report([{ name: 'business', runningHash: stale, installedHash: stale }])
  assert.equal(f.calls.at(-1).event, 'plugin.install')
  assert.equal(f.calls.at(-1).payload.hash, hash)
  await f.ack()
  assert.equal(f.state().phase, 'synced')
})

test('停用插件的旧 DLL 在连接核对时被撤下，撤下成功后不重复空转', async () => {
  const f = fixture(), hash = releaseHash([dll('current')])
  Object.assign(f.registry.entries[0], { enabled: false, servers: { game: 'loaded' },
    sync: { game: { phase: 'synced', runningHash: hash, installedHash: hash } } })
  await f.report([{ name: 'business', runningHash: hash, installedHash: hash }])
  assert.equal(f.calls.filter(c => c.event === 'plugin.install').length, 0, '停用插件不得被重新下发')
  assert.equal(f.calls.at(-1).event, 'plugin.unload')
  await f.ack({ operation: 'unload', runningHash: null, installedHash: null })
  assert.equal(f.state().phase, 'unloaded')
  f.advance(20000)
  await f.report()
  assert.equal(f.calls.filter(c => c.event === 'plugin.unload').length, 1, '服上已没有该插件时不应在每次连接重复撤下')
})

test('从未下发过的停用插件不制造无意义的撤下任务', async () => {
  const f = fixture()
  f.registry.entries[0].enabled = false
  await f.sync.tick()
  assert.equal(f.calls.filter(c => c.event === 'plugin.unload').length, 0)
  assert.equal(f.registry.entries[0].sync, undefined)
})

test('全局禁用优先于逐服启用，重启及恢复均保留逐服选择', async () => {
  const first = fixture()
  await first.sync.request('business', 'game')
  await first.report()
  await first.ack()
  const hash = first.state().runningHash
  first.registry.entries[0].enabled = false
  first.offline()
  await first.sync.tick()
  const f = fixture(first.registry.saved)
  await f.report([{ name: 'business', runningHash: hash, installedHash: hash }])
  assert.equal(f.state().task?.operation, 'unload')
  await f.ack({ operation: 'unload', runningHash: null, installedHash: null })
  await f.sync.request('business', 'game')
  assert.equal(f.state().phase, 'unloaded')
  assert.equal(f.state().excluded, false)
  assert.equal(f.state().manual, true)
  assert.deepEqual(f.calls.map(c => c.event), ['plugin.unload'])
  f.registry.entries[0].enabled = true
  await f.sync.tick()
  assert.equal(f.state().task.operation, 'install')
  await f.ack()
  await f.sync.exclude('business', 'game')
  await f.ack({ operation: 'unload', runningHash: null, installedHash: null })
  f.registry.entries[0].enabled = false
  await f.sync.tick()
  f.registry.entries[0].enabled = true
  await f.sync.tick()
  assert.equal(f.state().phase, 'unloaded')
  assert.equal(f.state().excluded, true)
})

test('全局禁用可仅据新清单撤下残留，无需本地 DLL 或旧登记', async () => {
  const f = fixture()
  f.registry.entries[0].enabled = false
  f.registry._collectDlls = async () => []
  await f.report([{ name: 'business', installedHash: 'a'.repeat(64) }])
  assert.equal(f.calls.at(-1)?.event, 'plugin.unload')
})

test('逐服启用不能跳过后端等待或失败，逐服撤下仍可执行', async () => {
  const f = fixture()
  const backend = { state: 'waiting' }
  f.registry.loader = { loaded: new Map([['business', backend]]) }
  await f.report()
  await f.sync.request('business', 'game')
  backend.state = 'failed'
  await f.sync.tick()
  f.registry.loader.loaded.clear()
  await f.sync.tick()
  assert.deepEqual(f.calls, [])
  f.registry.loader.loaded.set('business', backend)
  backend.state = 'ready'
  await f.sync.tick()
  assert.equal(f.state().task.operation, 'install')
  await f.ack()
  backend.state = 'waiting'
  await f.sync.exclude('business', 'game')
  assert.equal(f.state().task.operation, 'unload')
})
