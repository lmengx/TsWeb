import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { c as tarCreate } from 'tar'
import { createHash } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { PluginRegistryService } from '../../src/registry.js'
import { PluginSync } from '../../src/plugin-sync.js'

test('real package replacement allows same/lower versions, persists hashes and queues automatic convergence', async t => {
  await mkdir(path.resolve('tmp'), { recursive: true })
  const dir = await mkdtemp(path.resolve('tmp/registry-sync-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const ctx = new Context(), pluginsDir = path.join(dir, 'plugins'), dataDir = path.join(dir, 'data')
  ctx.provide('paths', { pluginsDir, dataDir })
  const registry = new PluginRegistryService(ctx)
  let rejectEnable = false
  registry.loader = { async enable() { if (rejectEnable) { rejectEnable = false; throw new Error('new backend failed') } }, async disable() {}, scan: async () => [], loaded: new Map() }
  registry.servers = { servers: [{ id: 'game', enabled: true }], getRaw: id => ({ id }) }
  registry.push = { session: () => null }
  registry.sync = new PluginSync(registry)
  async function pkg(version, text) {
    const source = await mkdtemp(path.join(dir, 'package-'))
    const target = path.join(source, 'business')
    await mkdir(path.join(target, 'plugin'), { recursive: true })
    await writeFile(path.join(target, 'package.json'), JSON.stringify({ name: 'business', version, type: 'module', tsweb: { accessApi: 1, dll: text === null ? [] : ['./plugin/*.dll'] } }))
    await writeFile(path.join(target, 'index.js'), 'export function apply() {}')
    if (text !== null) await writeFile(path.join(target, 'plugin/Business.dll'), text)
    const file = path.join(source, 'package.tgz')
    await tarCreate({ file, cwd: source, gzip: true }, ['business'])
    return readFile(file)
  }
  const original = await pkg('9.0.0', 'first')
  await registry.installFromTgz(original)
  await registry.sync.tail
  assert.equal(registry.get('business').sync.game.phase, 'waiting')
  const oldHash = registry.get('business').sync.game.desiredHash
  const configDir = path.join(dataDir, 'business')
  await mkdir(configDir, { recursive: true })
  await writeFile(path.join(configDir, 'config.json'), 'user settings')
  const equal = await pkg('9.0.0', 'same-version-changed-content')
  await registry.installFromTgz(equal)
  await registry.sync.tail
  assert.notEqual(registry.get('business').sync.game.desiredHash, oldHash)
  assert.equal(registry.get('business').packageHash, createHash('sha256').update(equal).digest('hex'))
  await registry.updateFromTgz('business', await pkg('0.1.0', 'lower-version'))
  await registry.sync.tail
  assert.equal(registry.get('business').version, '0.1.0')
  const hashBeforeFailure = registry.get('business').packageHash
  rejectEnable = true
  await assert.rejects(registry.updateFromTgz('business', await pkg('0.0.1', 'broken')), /已回滚/)
  await registry.sync.tail
  assert.equal(registry.get('business').version, '0.1.0')
  assert.equal(registry.get('business').packageHash, hashBeforeFailure)
  assert.equal(await readFile(path.join(configDir, 'config.json'), 'utf8'), 'user settings')
  const persisted = JSON.parse(await readFile(registry.file, 'utf8')).plugins[0]
  assert.equal(persisted.sync.game.phase, 'waiting')
  assert.equal(persisted.packageHash, hashBeforeFailure)
  // A real package update that removes its C# part must keep the withdrawal on later uninstall.
  const calls = []
  registry.push = { session: () => 'session', send() {}, unload: (...args) => calls.push(args) }
  await registry.sync.report({ serverId: 'game', sessionId: 'session', protocol: 2, plugins: [{ name: 'business',
    runningHash: registry.get('business').sync.game.desiredHash, installedHash: registry.get('business').sync.game.desiredHash }] })
  await registry.updateFromTgz('business', await pkg('0.2.0', null))
  await registry.sync.tail
  assert.equal(registry.get('business').sync.game.task.operation, 'unload')
  assert.equal(calls.length, 1)
  await registry.uninstall('business')
  await registry.sync.tail
  const task = registry.get('business').sync.game.task
  assert.equal(registry.get('business').removing, true, 'uninstall must retain outstanding withdrawal even without DLL declarations')
  await registry.sync.ack({ serverId: 'game', sessionId: 'session', pluginName: 'business', taskId: task.id,
    operation: 'unload', ok: true, runningHash: null, installedHash: null })
  assert.equal(registry.get('business'), null)
  assert.equal(await readFile(path.join(configDir, 'config.json'), 'utf8'), 'user settings')
  await registry.sync.stop()
})

test('actual uninstall omits untouched disabled servers and completes once active targets confirm removal', async t => {
  await mkdir(path.resolve('tmp'), { recursive: true })
  const dir = await mkdtemp(path.resolve('tmp/registry-removal-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const ctx = new Context(), pluginsDir = path.join(dir, 'plugins'), dataDir = path.join(dir, 'data')
  ctx.provide('paths', { pluginsDir, dataDir })
  const registry = new PluginRegistryService(ctx)
  t.after(() => registry.sync.stop())
  registry.loader = { async disable() {} }
  registry.servers = { servers: [{ id: 'game', enabled: true }, { id: 'disabled', enabled: false }] }
  registry.push = { session: () => 'session', send() {}, unload() {} }
  await mkdir(path.join(pluginsDir, 'business'), { recursive: true })
  const hash = 'a'.repeat(64)
  registry.entries = [{ name: 'business', enabled: false, dlls: [{}], servers: { game: 'loaded' },
    sync: { game: { phase: 'synced', runningHash: hash, installedHash: hash },
      disabled: { phase: 'waiting', attempts: 0 } } }]
  await registry.uninstall('business')
  await registry.sync.tail
  assert.equal(registry.get('business').sync.disabled, undefined)
  await assert.rejects(registry.uninstall('business'), { status: 409 })
  const snapshot = structuredClone(registry.get('business'))
  registry.servers.getRaw = id => ({ id })
  await assert.rejects(registry.enable('business'), { status: 409 })
  await assert.rejects(registry.deploy('business', 'game'), { status: 409 })
  await assert.rejects(registry.undeploy('business', 'new-server'), { status: 409 })
  await assert.rejects(registry.updateFromTgz('business', Buffer.alloc(0)), { status: 409 })
  assert.deepEqual(registry.get('business'), snapshot)
  await registry.sync.report({ serverId: 'game', sessionId: 'session', protocol: 2,
    plugins: [{ name: 'business', runningHash: hash, installedHash: hash }] })
  const task = registry.get('business').sync.game.task
  assert.equal(task.operation, 'unload')
  await registry.sync.ack({ serverId: 'game', sessionId: 'session', pluginName: 'business', taskId: task.id,
    operation: 'unload', ok: true, runningHash: null, installedHash: null })
  assert.equal(registry.entries.length, 0)
  assert.deepEqual(JSON.parse(await readFile(registry.file, 'utf8')).plugins, [])
})

async function diskFixture(t, entries) {
  await mkdir(path.resolve('tmp'), { recursive: true })
  const dir = await mkdtemp(path.resolve('tmp/registry-disk-'))
  const pluginsDir = path.join(dir, 'plugins'), dataDir = path.join(dir, 'data')
  await mkdir(pluginsDir, { recursive: true })
  await mkdir(dataDir, { recursive: true })
  const ctx = new Context()
  ctx.provide('paths', { pluginsDir, dataDir })
  const registry = new PluginRegistryService(ctx)
  registry.loader = { loaded: new Map(), scan: async () => [] }
  registry.servers = { loaded: true, servers: [{ id: 'game', enabled: true }, { id: 'disabled', enabled: false }] }
  const calls = []
  registry.push = { session: () => null, send() {}, unload: (...args) => calls.push(args),
    install: (...args) => calls.push(args) }
  const original = JSON.stringify({ plugins: entries }, null, 2)
  await writeFile(registry.file, original)
  async function pkg(name, version = '2.0.0', dlls = ['./plugin/*.dll'], content = 'current') {
    const target = path.join(pluginsDir, name)
    await mkdir(path.join(target, 'plugin'), { recursive: true })
    await writeFile(path.join(target, 'package.json'), JSON.stringify({ name, version, tsweb: { accessApi: 1, dll: dlls } }))
    if (content !== null) await writeFile(path.join(target, 'plugin/Business.dll'), content)
  }
  t.after(async () => { await registry.sync.stop(); await rm(dir, { recursive: true, force: true }) })
  return { registry, pluginsDir, dataDir, original, pkg, calls }
}

test('目录安装和旧登记恢复都保留反向依赖保护', async t => {
  const f = await diskFixture(t, [])
  for (const name of ['world-preview', 'house']) {
    await f.pkg(name, '1.0.0', [], null)
    const dir = path.join(f.pluginsDir, name)
    await writeFile(path.join(dir, 'index.js'), 'export function apply() {}')
    if (name === 'house') await writeFile(path.join(dir, 'package.json'), JSON.stringify({
      name, version: '1.0.0', tsweb: { accessApi: 1, requires: ['world-preview'] },
    }))
    await f.registry.installFromDir(name, { enable: false })
  }
  assert.deepEqual(f.registry.get('house').requires, ['world-preview'])
  await assert.rejects(f.registry.uninstall('world-preview'), { status: 409 })
  delete f.registry.get('house').requires
  await f.registry.persist()
  await f.registry.load()
  assert.deepEqual(f.registry.get('house').requires, ['world-preview'])
  await assert.rejects(f.registry.uninstall('world-preview'), { status: 409 })
})

test('拒绝卸载开发工作副本前不改变后端状态或触发同步', async t => {
  const f = await diskFixture(t, [{ name: 'business', version: '1', enabled: true, dlls: [{}] }])
  await f.pkg('business')
  await mkdir(path.join(f.pluginsDir, 'business', '.git'))
  await f.registry.load()
  let disabled = 0
  f.registry.loader.disable = async () => { disabled++ }
  const before = await readFile(f.registry.file, 'utf8')
  await assert.rejects(f.registry.uninstall('business'), { status: 403 })
  assert.equal(disabled, 0)
  assert.equal(f.registry.get('business').enabled, true)
  assert.equal(await readFile(f.registry.file, 'utf8'), before)
  assert.deepEqual(f.calls, [])
})

test('disk reconciliation refreshes existing metadata but preserves scopes, source, data and enable intent', async t => {
  const f = await diskFixture(t, [{ name: 'business', version: '1.0.0', enabled: false, source: 'upload',
    installedAt: 'original', dlls: [{ glob: './plugin/*.dll', sha256: 'old' }],
    sync: { game: { excluded: true } }, servers: { game: 'loaded' } }])
  await f.pkg('business', '2.0.0', ['./plugin/Business.dll'])
  await f.registry.load()
  const entry = f.registry.get('business')
  assert.equal(entry.version, '2.0.0')
  assert.equal(entry.enabled, false)
  assert.equal(entry.source, 'upload')
  assert.equal(entry.installedAt, 'original')
  assert.equal(entry.sync.game.excluded, true)
  assert.deepEqual(entry.dlls, [{ glob: './plugin/Business.dll', fileName: null, sha256: null }])
  assert.equal(JSON.parse(await readFile(f.registry.file, 'utf8')).plugins[0].version, '2.0.0')
})

test('enable retries a stale enabled registration when its backend is not actually loaded', async t => {
  const f = await diskFixture(t, [{ name: 'business', version: '1', enabled: true, dlls: [] }])
  await f.pkg('business', '2', [], null)
  await f.registry.load()
  assert.equal((await f.registry.list())[0].backendLoaded, false)
  let loads = 0
  f.registry.loader.enable = async name => { loads++; f.registry.loader.loaded.set(name, {}) }
  await f.registry.enable('business')
  await f.registry.sync.tail
  await f.registry.enable('business')
  assert.equal(loads, 1)
  assert.equal((await f.registry.list())[0].backendLoaded, true)
})

test('loading base never migrates or retires old players configuration', async t => {
  const f = await diskFixture(t, [
    { name: 'players', version: '1', enabled: true, dlls: [{}] },
    { name: 'base', version: '1', enabled: true, dlls: [] },
  ])
  await f.pkg('base', '2', [], null)
  f.registry.loader.loaded.set('base', {})
  await mkdir(path.join(f.dataDir, 'players'))
  await writeFile(path.join(f.dataDir, 'players/settings.json'), 'keep me')
  await f.registry.load()
  await f.registry.sync.tick()
  assert.equal(f.registry.get('players').removing, undefined)
  assert.equal(f.registry.get('players').retiredBy, undefined)
  assert.equal(f.registry.get('players').enabled, true)
  assert.equal(await readFile(path.join(f.dataDir, 'players/settings.json'), 'utf8'), 'keep me')
  await assert.rejects(readFile(path.join(f.dataDir, 'migration-backups/players-to-base.plugins.json')), { code: 'ENOENT' })
  assert.deepEqual(f.calls, [])
})

test('unknown missing plugin stays registered, tracks actual remote hash and recovers after files return', async t => {
  const f = await diskFixture(t, [{ name: 'business', version: '1', enabled: true,
    dlls: [{ glob: './plugin/*.dll' }], servers: { game: 'loaded' } }])
  await f.registry.load()
  await f.registry.sync.tick()
  let entry = f.registry.get('business')
  assert.equal(entry.fileIssue.code, 'missing-directory')
  assert.equal(entry.sync.game.phase, 'blocked')
  assert.equal(entry.sync.game.inventoryKnown, false)
  assert.equal(entry.sync.game.desiredUnavailable, true)
  assert.equal((await f.registry.list())[0].missing, true)
  f.registry.push.session = () => 'current'
  await f.registry.sync.report({ serverId: 'game', sessionId: 'current', protocol: 2,
    plugins: [{ name: 'business', runningHash: 'a'.repeat(64), installedHash: 'a'.repeat(64) }] })
  assert.equal(entry.sync.game.runningHash, 'a'.repeat(64))
  assert.equal(entry.sync.game.inventoryKnown, true)
  assert.equal(f.calls.length, 0, 'missing files never cause install or unload')
  await f.pkg('business', '2')
  await f.registry.sync.tick()
  assert.equal(entry.fileIssue, undefined)
  assert.equal(entry.version, '2')
  assert.equal(f.calls.length, 0, '文件恢复后仍须等待后端加载')
  f.registry.loader.loaded.set('business', { state: 'ready' })
  await f.registry.sync.tick()
  assert.equal(entry.sync.game.phase, 'applying')
  assert.equal(entry.sync.game.desiredUnavailable, undefined)
  assert.equal(f.calls[0][1].name, 'business')
})

test('missing DLL and invalid manifest never imply removal; explicit withdrawal still works without local DLLs', async t => {
  const f = await diskFixture(t, [{ name: 'business', version: '1', enabled: true,
    dlls: [{ glob: './plugin/*.dll' }] }])
  await f.pkg('business', '2', ['./plugin/*.dll'], null)
  await f.registry.load()
  await f.registry.sync.tick()
  const entry = f.registry.get('business')
  assert.equal(entry.fileIssue.code, 'missing-dll')
  await f.pkg('business', '2')
  await f.registry.sync.tick()
  assert.equal(entry.fileIssue, undefined, 'building the DLL must automatically unblock synchronization')
  assert.equal(entry.sync.game.phase, 'waiting')
  await rm(path.join(f.pluginsDir, 'business/plugin/Business.dll'))
  await f.registry.sync.tick()
  assert.equal(entry.fileIssue.code, 'missing-dll')
  f.registry.push.session = () => 'current'
  await f.registry.sync.report({ serverId: 'game', sessionId: 'current', protocol: 2,
    plugins: [{ name: 'business', runningHash: 'a'.repeat(64), installedHash: 'a'.repeat(64) }] })
  assert.equal(f.calls.length, 0)
  await writeFile(path.join(f.pluginsDir, 'business/package.json'), '{bad json')
  await f.registry.sync.tick()
  assert.equal(entry.fileIssue.code, 'invalid-package')
  assert.equal(entry.dlls.length, 1, 'unreadable declaration must not erase deployment intent')
  assert.equal(f.calls.length, 0)
  await f.registry.sync.exclude('business', 'game')
  assert.equal(entry.sync.game.task.operation, 'unload')
  assert.equal(entry.sync.game.desiredUnavailable, undefined)
  assert.equal(f.calls[0][1], 'business')
})
