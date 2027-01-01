import { businessAuth } from '../../plugins/accounts/test/business-auth.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { c as tarCreate } from 'tar'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { LoaderService } from '../../src/loader.js'
import { registryPlugin } from '../../src/registry.js'

async function fixture(t) {
  await mkdir(path.resolve('tmp'), { recursive: true })
  const dir = await mkdtemp(path.resolve('tmp/loader-lifecycle-'))
  const pluginsDir = path.join(dir, 'plugins'), dataDir = path.join(dir, 'data')
  await mkdir(pluginsDir, { recursive: true })
  const ctx = new Context(), app = express(), commands = new Map()
  const pass = () => (_req, _res, next) => next()
  const terminal = {
    register(name, description, handler) {
      if (commands.has(name)) throw new Error(`重复命令: ${name}`)
      commands.set(name, { description, handler })
    },
    unregister(name) { commands.delete(name) },
  }
  const provided = Object.entries({
    webServer: { app }, terminal, push: {},
    auth: businessAuth({ verifyAuth: pass, requireAdmin: pass, requireServerManager: pass }),
    paths: { pluginsDir, dataDir, dataOf: name => path.join(dataDir, name) },
  }).map(([name, value]) => ctx.provide(name, value))
  const loader = new LoaderService(ctx, { pluginsDir })
  const handles = []
  t.after(async () => {
    for (const name of [...loader.loaded.keys()]) await loader.disable(name)
    for (const handle of handles.reverse()) await handle.dispose()
    for (const dispose of provided.reverse()) await dispose()
    await rm(dir, { recursive: true, force: true })
  })
  async function plugin(name, source) {
    const target = path.join(pluginsDir, name)
    await mkdir(target, { recursive: true })
    await writeFile(path.join(target, 'package.json'), JSON.stringify({ name, type: 'module', version: '1.0.0' }))
    await writeFile(path.join(target, 'index.js'), source)
    return loader.enable(name)
  }
  const routes = route => app.router.stack.filter(layer => layer.route?.path === route)
  async function request(route) {
    const layer = routes(route)[0]
    if (!layer) return { status: 404 }
    let status = 200, data
    const res = { status(code) { status = code; return this }, json(value) { data = value } }
    await layer.route.stack.at(-1).handle({ query: {}, user: { usergroup: 'superadmin' } }, res)
    return { status, data }
  }
  return { ctx, app, commands, loader, handles, plugin, routes, request, dataDir }
}

test('market self-update returns the actual replacement or rollback result after its fiber is disposed', { timeout: 15000 }, async t => {
  const f = await fixture(t)
  const provider = f.ctx.plugin({ apply(ctx) { ctx.provide('servers', { servers: [], loaded: true }) } })
  f.handles.push(provider)
  await provider.await()
  const catalog = path.join(f.dataDir, 'catalog')
  await mkdir(catalog, { recursive: true })
  const marketUrl = pathToFileURL(path.resolve('plugins/market/index.js')).href
  const original = `import * as market from ${JSON.stringify(marketUrl)}; export const name=market.name, inject=market.inject; export const apply=ctx=>market.apply(ctx,{localDir:ctx.paths.dataOf('catalog')});`
  await f.plugin('market', original)
  const registry = f.ctx.plugin(registryPlugin)
  f.handles.push(registry)
  await registry.await()
  await f.loader.loaded.get('market').handle.await()
  for (const broken of [false, true]) {
    const version = broken ? '3.0.0' : '2.0.0'
    const source = path.join(catalog, 'source/market')
    await mkdir(source, { recursive: true })
    await writeFile(path.join(source, 'package.json'), JSON.stringify({ name: 'market', version, type: 'module', tsweb: { accessApi: 1 } }))
    await writeFile(path.join(source, 'index.js'), broken ? `export function apply(){throw new Error('self update rejected')}` : original)
    await tarCreate({ cwd: path.dirname(source), file: path.join(catalog, 'market.tgz'), gzip: true }, ['market'])
    await writeFile(path.join(catalog, 'market.json'), JSON.stringify({ packages: [{ name: 'market', version, url: 'market.tgz' }] }))
    await f.ctx.market.fetchIndex(true)
    let status = 200, body
    const response = { status(code) { status = code; return this }, json(value) { body = value; return this } }
    await f.routes('/api/market/update')[0].route.stack.at(-1).handle({ body: { name: 'market' } }, response)
    assert.equal(status, broken ? 500 : 200)
    if (broken) assert.match(body.error, /已回滚.*self update rejected/)
    else assert.equal(body.success, true)
    assert.equal(f.ctx.plugins.get('market').version, '2.0.0')
    assert.equal(f.routes('/api/market/update').length, 1)
    assert.equal(f.loader.loaded.get('market').state, 'ready')
    assert.equal(JSON.parse(await readFile(f.ctx.plugins.file, 'utf8')).plugins.find(p => p.name === 'market').version, '2.0.0')
  }
})

test('server hot reload rebuilds registry and market without stale routes or duplicate commands', async t => {
  const f = await fixture(t)
  let provider = f.ctx.plugin({ name: 'test-servers', apply(ctx) { ctx.provide('servers', { servers: [], loaded: true }) } })
  f.handles.push(provider)
  await provider.await()
  const catalog = path.join(f.dataDir, 'catalog')
  await mkdir(catalog, { recursive: true })
  await writeFile(path.join(catalog, 'market.json'), JSON.stringify({ packages: [{ name: 'market', version: '1.1.0' }] }))
  const marketUrl = pathToFileURL(path.resolve('plugins/market/index.js')).href
  const market = await f.plugin('market', `import * as market from ${JSON.stringify(marketUrl)};
    export const name = market.name, inject = market.inject;
    export const apply = ctx => market.apply(ctx, { localDir: ctx.paths.dataOf('catalog') });`)
  const registry = f.ctx.plugin(registryPlugin)
  f.handles.push(registry)
  await registry.await()
  await market.handle.await()
  f.app.get('/unrelated', (_req, res) => res.json({ ok: true }))
  f.ctx.terminal.register('unrelated', '', () => {})
  for (let i = 0; i < 3; i++) {
    assert.equal((await f.request('/api/market/list')).status, 200)
    assert.equal((await f.request('/api/plugins')).status, 200)
    assert.equal(f.routes('/api/market/list').length, 1)
    assert.equal(f.routes('/api/plugins').length, 1)
    assert.ok(f.commands.has('plugins') && f.commands.has('market-list'))
    assert.ok(f.commands.has('unrelated'))
    await provider.restart()
    await registry.await()
    await market.handle.await()
  }
  await provider.dispose()
  await registry.await()
  await market.handle.await()
  assert.equal((await f.request('/api/market/list')).status, 404)
  assert.equal((await f.request('/api/plugins')).status, 404)
  assert.ok(!f.commands.has('plugins') && !f.commands.has('market-list'))
  assert.equal((await f.request('/unrelated')).status, 200)
  provider = f.ctx.plugin({ name: 'replacement-servers', apply(ctx) { ctx.provide('servers', { servers: [], loaded: true }) } })
  f.handles.push(provider)
  await provider.await()
  await registry.await()
  await market.handle.await()
  assert.equal((await f.request('/api/market/list')).status, 200)
  assert.equal(f.routes('/api/market/list').length, 1)
})

test('failed initialization rolls back only its own routes and commands, then can retry', async t => {
  const f = await fixture(t)
  let fail = true
  f.app.get('/unrelated', (_req, res) => res.json({ ok: true }))
  f.ctx.terminal.register('unrelated', '', () => {})
  const entry = await f.plugin('broken', `export const name = 'broken', inject = ['webServer', 'terminal', 'fixtureState'];
    export function apply(ctx) {
      ctx.webServer.app.get('/broken', (_req, res) => res.json({ ok: true }));
      ctx.terminal.register('broken', '', () => {});
      if (ctx.fixtureState.fail()) throw new Error('fixture setup failure');
    }`)
  f.ctx.provide('fixtureState', { fail: () => fail })
  await assert.rejects(entry.handle.await(), /fixture setup failure/)
  assert.equal(f.routes('/broken').length, 0)
  assert.ok(!f.commands.has('broken'))
  assert.equal((await f.request('/unrelated')).status, 200)
  assert.ok(f.commands.has('unrelated'))
  fail = false
  await entry.handle.restart()
  assert.equal((await f.request('/broken')).status, 200)
  assert.equal(f.routes('/broken').length, 1)
  assert.ok(f.commands.has('broken'))
})

test('immediate initialization failure removes the fiber and its static layer', async t => {
  const f = await fixture(t)
  const initialLayers = f.app.router.stack.length
  await assert.rejects(f.plugin('immediate-failure', `export const name = 'immediate-failure', inject = ['webServer', 'terminal'];
    export function apply(ctx) {
      ctx.webServer.app.get('/failed', (_req, res) => res.json({ ok: true }));
      ctx.terminal.register('failed', '', () => {});
      throw new Error('immediate failure');
    }`), /immediate failure/)
  assert.equal(f.app.router.stack.length, initialLayers)
  assert.ok(!f.commands.has('failed'))
  assert.ok(!f.loader.loaded.has('immediate-failure'))
  assert.ok(![...f.ctx.registry.values()].some(runtime => runtime.name === 'immediate-failure'))
})

test('asynchronous plugin registrations retain ownership without capturing unrelated work', async t => {
  const f = await fixture(t)
  let release, started
  const gate = new Promise(resolve => { release = resolve })
  const waiting = new Promise(resolve => { started = resolve })
  f.ctx.provide('gate', { wait() { started(); return gate } })
  const enabling = f.plugin('slow', `export const name = 'slow', inject = ['webServer', 'terminal', 'gate'];
    export async function apply(ctx) {
      await ctx.gate.wait();
      ctx.webServer.app.get('/slow', (_req, res) => res.json({ ok: true }));
      ctx.terminal.register('slow', '', () => {});
    }`)
  await waiting
  f.app.get('/unrelated', (_req, res) => res.json({ ok: true }))
  f.ctx.terminal.register('unrelated', '', () => {})
  release()
  const slow = await enabling
  await slow.handle.await()
  await f.loader.disable('slow')
  assert.equal(f.routes('/slow').length, 0)
  assert.ok(!f.commands.has('slow'))
  assert.equal((await f.request('/unrelated')).status, 200)
  assert.ok(f.commands.has('unrelated'))
})
