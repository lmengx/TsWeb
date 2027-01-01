import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createServer } from 'node:http'
import { c as tarCreate } from 'tar'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { LoaderService } from '../../src/loader.js'
import { PluginRegistryService } from '../../src/registry.js'
import { recoverPluginTransactions, writeJsonAtomic } from '../../src/plugin-transactions.js'
import { TshockService, ServerRegistryService } from '../../plugins/servers/index.js'
import { requestJson } from '../../plugins/servers/rest-request.js'
import { compareVersions, pluginCompatibility } from '../../src/plugin-contract.js'
import { MarketService } from '../../plugins/market/index.js'

async function fixture(t) {
  await fs.mkdir(path.resolve('tmp'), { recursive: true })
  const root = await fs.mkdtemp(path.resolve('tmp/architecture-recovery-'))
  const pluginsDir = path.join(root, 'plugins'), dataDir = path.join(root, 'data')
  await fs.mkdir(pluginsDir)
  const ctx = new Context(), disposers = [], app = express()
  for (const [name, value] of Object.entries({ paths: { pluginsDir, dataDir }, webServer: { app }, terminal: { register() {}, unregister() {} } })) disposers.push(ctx.provide(name, value))
  const loader = new LoaderService(ctx, { pluginsDir })
  const registry = new PluginRegistryService(ctx)
  registry.loader = loader
  registry.servers = { loaded: true, servers: [], getRaw() {} }
  registry.push = { session() { return null } }
  t.after(async () => {
    await registry.sync.stop()
    for (const name of [...loader.loaded.keys()]) await loader.disable(name)
    await registry._persistTail
    for (const dispose of disposers.reverse()) await dispose()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  async function pkg(name, { version = '1.0.0', autoload = true, source = 'export function apply() {}', helper, accessApi = 1, styles } = {}) {
    const dir = path.join(pluginsDir, name)
    await fs.mkdir(dir, { recursive: true })
    await writeJsonAtomic(path.join(dir, 'package.json'), { name, version, type: 'module', tsweb: { accessApi, autoload, styles } })
    await fs.writeFile(path.join(dir, 'index.js'), source)
    if (helper) await fs.writeFile(path.join(dir, 'helper.js'), helper)
    return dir
  }
  return { root, pluginsDir, dataDir, ctx, app, loader, registry, pkg }
}

test('startup honors disabled autoload and enabled manual intent, and ignores transaction/runtime directories', async t => {
  const f = await fixture(t)
  await f.pkg('disabled')
  await f.pkg('manual', { autoload: false })
  await f.pkg('idle', { autoload: false })
  for (const name of ['.tsweb-runtime-abandoned', 'disabled.tmp', 'disabled.bak-1.0.0']) await f.pkg(name)
  await writeJsonAtomic(f.registry.file, { plugins: [{ name: 'disabled', enabled: false }, { name: 'manual', enabled: true }] })
  await f.loader.loadAll()
  assert.deepEqual([...f.loader.loaded.keys()], ['manual'])
  assert.deepEqual((await f.loader.scan()).map(p => p.name).sort(), ['disabled', 'idle', 'manual'])
})

test('concurrent enables produce one fiber and disabling removes all owned routes', async t => {
  const f = await fixture(t)
  await f.pkg('business', { source: `export const inject=['webServer']; export function apply(ctx) {ctx.webServer.app.get('/owned', (req,res)=>res.json({ok:true}));}` })
  const results = await Promise.all(Array.from({ length: 12 }, () => f.loader.enable('business')))
  assert.ok(results.every(entry => entry === results[0]))
  assert.equal(f.app.router.stack.filter(layer => layer.route?.path === '/owned').length, 1)
  await f.loader.disable('business')
  assert.equal(f.app.router.stack.filter(layer => layer.route?.path === '/owned').length, 0)
})

test('registry serializes enable/disable intent for the same plugin', async t => {
  const f = await fixture(t)
  await f.pkg('business')
  await f.registry.installFromDir('business', { enable: false })
  await Promise.all([f.registry.enable('business'), f.registry.enable('business'), f.registry.disable('business')])
  assert.equal(f.loader.loaded.has('business'), false)
  assert.equal(f.registry.get('business').enabled, false)
  assert.equal(JSON.parse(await fs.readFile(f.registry.file)).plugins[0].status, 'disabled')
})

test('reload versions nested ESM helpers without writing installed files, even when asset validation fails', async t => {
  const f = await fixture(t)
  const source = `import { value } from './helper.js'; export { value }; export function apply() {}`
  const dir = await f.pkg('business', { source, helper: 'export const value=1' })
  assert.equal((await f.loader.enable('business')).meta.value, 1)
  await f.loader.disable('business')
  await fs.writeFile(path.join(dir, 'helper.js'), 'export const value=2')
  assert.equal((await f.loader.enable('business')).meta.value, 2)
  await f.loader.disable('business')
  await f.pkg('broken', { styles: ['./absent.css'] })
  await assert.rejects(f.loader.enable('broken'), /样式不存在/)
  assert.equal((await fs.readdir(f.pluginsDir)).some(name => name.startsWith('.tsweb-runtime-')), false)
})

test('waiting dependencies and late initialization errors never appear as a ready backend', async t => {
  const f = await fixture(t)
  await f.pkg('business', { source: `export const inject=['lateService']; export function apply() {throw new Error('late failure')}` })
  await f.registry.installFromDir('business')
  let view = (await f.registry.list())[0]
  assert.equal(view.enabled, false)
  assert.equal(view.requestedEnabled, true)
  assert.equal(view.backendState, 'waiting')
  const dispose = f.ctx.provide('lateService', {})
  await assert.rejects(f.loader.loaded.get('business').handle.await(), /late failure/)
  view = (await f.registry.list())[0]
  assert.equal(view.enabled, false)
  assert.equal(view.backendLoaded, false)
  assert.equal(view.backendState, 'failed')
  assert.match(view.error, /late failure/)
  await dispose()
})

test('corrupt registries preserve original bytes and refuse later writes', async t => {
  const f = await fixture(t)
  await fs.mkdir(f.dataDir, { recursive: true })
  await fs.writeFile(f.registry.file, '{broken intent')
  await assert.rejects(f.registry.load(), /停止写入/)
  await assert.rejects(f.registry.enable('business'), /停止写入/)
  await assert.rejects(f.loader.loadAll(), /注册表损坏/)
  assert.equal(await fs.readFile(f.registry.file, 'utf8'), '{broken intent')
  const servers = new ServerRegistryService(f.ctx, { dataDir: path.join(f.dataDir, 'servers') })
  await fs.mkdir(servers.dataDir)
  await fs.writeFile(servers.file, '{broken servers')
  await servers.load()
  await assert.rejects(servers.add({ name: 'new', host: 'localhost', port: 7878, token: 'x' }), /停止写入/)
  assert.equal(await fs.readFile(servers.file, 'utf8'), '{broken servers')
})

test('server writes publish memory only after durable rename; concurrent changes survive', async t => {
  const f = await fixture(t)
  const servers = new ServerRegistryService(f.ctx, { dataDir: path.join(f.dataDir, 'servers') })
  await servers.load()
  servers.tshock = { registerServer() {}, getServerInstance() {}, unregisterServer() {} }
  servers.connection = { async connect() {}, async disconnect() {} }
  const original = fs.rename
  const mock = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === servers.file) throw new Error('disk fault')
    return original(from, to)
  })
  await assert.rejects(servers.add({ name: 'failed', host: 'localhost', port: 7878, token: 'x' }), /disk fault/)
  assert.deepEqual(servers.servers, [])
  mock.mock.restore()
  await Promise.all(['one', 'two', 'three'].map(name => servers.add({ name, host: 'localhost', port: 7878, token: 'x' })))
  const persisted = JSON.parse(await fs.readFile(servers.file, 'utf8')).servers
  assert.deepEqual(persisted.map(server => server.name), ['one', 'two', 'three'])
  assert.deepEqual(servers.servers, persisted)
})

test('failure of the second rename restores the old package and all registration intent', async t => {
  const f = await fixture(t)
  const dir = await f.pkg('business')
  await f.registry.installFromDir('business', { enable: false })
  const entry = f.registry.get('business')
  entry.custom = { excludes: ['game'] }
  entry.source = 'market'
  entry.status = 'disabled'
  await f.registry.persist()
  const before = structuredClone(entry)
  const archive = path.join(f.root, 'new.tgz')
  const source = path.join(f.root, 'new/business')
  await fs.mkdir(source, { recursive: true })
  await writeJsonAtomic(path.join(source, 'package.json'), { name: 'business', version: '2.0.0', type: 'module', tsweb: { accessApi: 1 } })
  await fs.writeFile(path.join(source, 'index.js'), 'export function apply() {}')
  await tarCreate({ cwd: path.dirname(source), file: archive, gzip: true }, ['business'])
  const original = fs.rename
  t.mock.method(fs, 'rename', async (from, to) => {
    if (from === `${dir}.tmp` && to === dir) throw new Error('second rename fault')
    return original(from, to)
  })
  await assert.rejects(f.registry.updateFromTgz('business', await fs.readFile(archive)), error => error.rolledBack === true)
  assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'package.json'))).version, '1.0.0')
  assert.deepEqual(f.registry.get('business'), before)
  assert.deepEqual(await fs.readdir(path.join(f.pluginsDir, '.transactions')), [])
})

test('startup replays an interrupted package switch before loading plugins', async t => {
  const f = await fixture(t)
  const dir = await f.pkg('business')
  const snapshot = { name: 'business', version: '1.0.0', enabled: false, custom: { excluded: ['game'] } }
  await fs.rename(dir, `${dir}.bak-1.0.0`)
  await f.pkg('business', { version: '2.0.0' })
  await f.pkg('business.tmp', { version: '2.0.0' })
  await writeJsonAtomic(f.registry.file, { plugins: [{ ...snapshot, version: '2.0.0', enabled: true }] })
  await writeJsonAtomic(path.join(f.pluginsDir, '.transactions/business.json'), { name: 'business', backup: 'business.bak-1.0.0', stage: 'business.tmp', snapshot })
  await recoverPluginTransactions(f.pluginsDir, f.registry.file)
  assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'package.json'))).version, '1.0.0')
  assert.deepEqual(JSON.parse(await fs.readFile(f.registry.file)).plugins, [snapshot])
  await f.loader.loadAll()
  assert.equal(f.loader.loaded.has('business'), false)
})

test('an incompatible package fails preflight while the current backend remains running', async t => {
  const f = await fixture(t)
  await f.pkg('business')
  await f.registry.installFromDir('business')
  const before = f.loader.loaded.get('business')
  const source = path.join(f.root, 'old/business')
  await fs.mkdir(source, { recursive: true })
  await writeJsonAtomic(path.join(source, 'package.json'), { name: 'business', version: '0.1.0' })
  await fs.writeFile(path.join(source, 'index.js'), 'export function apply() {}')
  const archive = path.join(f.root, 'incompatible.tgz')
  await tarCreate({ cwd: path.dirname(source), file: archive, gzip: true }, ['business'])
  await assert.rejects(f.registry.updateFromTgz('business', await fs.readFile(archive)), /accessApi/)
  assert.equal(f.loader.loaded.get('business'), before)
  assert.equal(before.state, 'ready')
})

test('REST deadlines include unfinished bodies, reject invalid JSON and honor logical authorization errors', async t => {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url.startsWith('/stalled')) { res.write('{'); return }
    res.end(req.url.startsWith('/invalid') ? '<html>bad gateway</html>' : '{"status":"403","error":"denied"}')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const raw = { host: '127.0.0.1', port: server.address().port, token: 'x' }
  const service = new TshockService(new Context())
  for (const method of ['fetchFor', 'postFor']) {
    await assert.rejects(service[method](raw, '/stalled', {}, { timeoutMs: 80 }), error => error.type === 'timeout')
    await assert.rejects(service[method](raw, '/invalid'), error => error.type === 'protocol')
    const result = await service[method](raw, '/denied')
    assert.equal(result.ok, false)
    assert.equal(result.status, 403)
  }
  const connection = await service.testConnectionWith(raw.host, raw.port, raw.token)
  assert.equal(connection.success, false)
  assert.equal(connection.type, 'auth')
  await assert.rejects(requestJson(`http://${raw.host}:${raw.port}/stalled`, {}, 80), error => error.type === 'timeout')
})

test('market never labels an older package an upgrade and compares numeric prerelease identifiers', async () => {
  const ctx = new Context()
  // dirExists 是依赖机制判定「登记且目录存在」的接口，假服务必须提供
  ctx.provide('plugins', { entries: [{ name: 'business', version: '2.1.5', packageHash: 'a'.repeat(64) }], dirExists: async () => true })
  const market = new MarketService(ctx)
  market.fetchIndex = async () => ({ packages: [{ name: 'business', version: '0.1.0', sha256: 'b'.repeat(64) }] })
  const entry = (await market.list())[0]
  assert.equal(entry.hasUpdate, false)
  assert.equal(entry.olderThanInstalled, true)
  assert.equal(entry.compatible, false)
  assert.match(entry.compatibilityError, /accessApi/)
  assert.equal(compareVersions('1.0.0-beta.10', '1.0.0-beta.2'), 1)
  assert.equal(compareVersions('1.0.0+build.3', '1.0.0+build.2'), 0)
  assert.equal(pluginCompatibility({ tsweb: { accessApi: 1, client: './dist/index.js', clientApi: 1 } }).includes('clientApi=2'), true)
})
