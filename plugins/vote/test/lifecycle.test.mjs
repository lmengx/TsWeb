import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { LoaderService } from '../../../src/loader.js'
import { businessAuth } from '../../accounts/test/business-auth.mjs'
import { CapabilityRegistry } from '../../qq-serve/bind/adapters/registry.js'
import { VoteStore } from '../service.js'

test('loader disable/re-enable removes owned APIs, static routes and QQ capabilities while preserving votes', async t => {
  await mkdir('tmp', { recursive: true })
  const dir = await mkdtemp(path.resolve('tmp/vote-lifecycle-'))
  const pluginsDir = path.join(dir, 'plugins'), pluginDir = path.join(pluginsDir, 'vote')
  await mkdir(pluginDir, { recursive: true })
  await writeFile(path.join(pluginDir, 'package.json'), JSON.stringify({ name: 'vote', type: 'module', version: '2.0.0' }))
  await writeFile(path.join(pluginDir, 'index.js'), `export * from ${JSON.stringify(new URL('../index.js', import.meta.url).href)}`)
  const ctx = new Context(), app = express(), caps = new CapabilityRegistry()
  ctx.provide('webServer', { app })
  ctx.provide('auth', businessAuth())
  ctx.provide('paths', { pluginsDir, dataDir: dir, dataOf: n => path.join(dir, n) })
  ctx.provide('terminal', { register() {}, unregister() {} })
  const loader = new LoaderService(ctx, { pluginsDir })
  t.after(async () => { for (const name of [...loader.loaded.keys()]) await loader.disable(name); await ctx.fiber.dispose(); await rm(dir, { recursive: true, force: true }) })
  app.get('/unrelated', (_req, res) => res.end())
  const baseline = app.router.stack.length
  const store = new VoteStore({ dir: path.join(dir, 'vote') })
  await store.create({ title: '保留数据', options: ['A'] }, 'root')
  await store.dispose()
  let provider
  for (let i = 0; i < 2; i++) {
    const entry = await loader.enable('vote')
    await entry.handle.await()
    if (!provider) {
      provider = ctx.plugin({ name: 'fixture-qq', apply(c) { c.provide('qqBind', { registerCapability: caps.register.bind(caps) }) } })
      await provider.await()
    }
    // Dependency injection may settle on a microtask after the provider.
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(caps.list().length, 3)
    assert.equal(app.router.stack.filter(l => l.route?.path === '/vote').length, 1)
    assert.equal(app.router.stack.filter(l => l.route?.path === '/api/vote/rounds').length, 2)
    assert.equal((await store.read()).rounds[0].title, '保留数据')
    await loader.disable('vote')
    assert.equal(caps.list().length, 0)
    assert.equal(app.router.stack.length, baseline)
  }
})
