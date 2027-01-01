#!/usr/bin/env node
// Exercise the actual installer and guarded loader with real package archives.
// No game process or live panel is connected.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { readPackageFromTgz } from './pack-plugin.mjs'
import { LoaderService } from '../src/loader.js'
import { PluginRegistryService } from '../src/registry.js'
import { apply as applyAccounts } from '../plugins/accounts/index.js'

const compatible = path.resolve(process.argv[2] || 'dist/plugin-fixes/20261024/anti-cheat-2.1.5.tgz')
const legacy = path.resolve('../../tsweb-plugins/packages/anti-cheat-0.1.0.tgz')
const dir = await fs.mkdtemp(path.resolve('tmp/anti-cheat-installer-'))
const pluginsDir = path.join(dir, 'plugins'), dataDir = path.join(dir, 'data')
await fs.mkdir(pluginsDir, { recursive: true })
const ctx = new Context(), app = express().use(express.json()), calls = []
const raw = { id: 'test-game', enabled: true, token: 'not-a-real-token' }
const servers = { loaded: true, servers: [], list: async () => [raw], getRaw: id => id === raw.id ? raw : null }
for (const [name, value] of Object.entries({
  webServer: { app }, terminal: { register() {}, unregister() {} },
  paths: { pluginsDir, dataDir, dataOf: name => path.join(dataDir, name) },
  servers,
  tshock: { fetchFor: async (target, route) => { calls.push([target.id, route]); return { ok: true, status: 200, data: { '启用': false, '限制列表': [] } } } },
})) ctx.provide(name, value)
await applyAccounts(ctx)
const loader = new LoaderService(ctx, { pluginsDir })
const registry = new PluginRegistryService(ctx, { pluginsDir, dataDir })
Object.assign(registry, { loader, servers, push: {} })
let http
try {
  await assert.rejects(registry.installFromTgz(await fs.readFile(legacy)), /accessApi|auth\.access\.policyApp.*\/api\/anticheat\/config/)
  assert.equal(registry.get('anti-cheat'), null, 'Preflight rejects legacy packages before registration')
  assert.equal(loader.loaded.has('anti-cheat'), false)
  assert.equal(app.router.stack.some(layer => layer.route?.path === '/api/anticheat/config'), false, 'Legacy failure must leave no partial route')
  const installed = await registry.installFromTgz(await fs.readFile(compatible))
  assert.equal(installed.version, (await readPackageFromTgz(compatible)).version)
  assert.equal(installed.enabled, true, 'Replacement of failed install must actually enable the new backend')
  assert.equal(loader.loaded.has('anti-cheat'), true)
  assert.equal(loader.loaded.get('anti-cheat').clientApi, 2)
  assert.equal(app.router.stack.filter(layer => layer.route?.path === '/api/anticheat/config').length, 1)
  await ctx.auth.createAccount('package-test-admin', 'isolated-test-password', 'superadmin')
  const token = await ctx.auth.issueToken(await ctx.auth.getAccount('package-test-admin'))
  http = app.listen(0, '127.0.0.1'); await new Promise(resolve => http.once('listening', resolve))
  const url = `http://127.0.0.1:${http.address().port}/api/anticheat/config`
  assert.equal((await fetch(url)).status, 401)
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}`, 'x-server-id': raw.id } })
  assert.equal(response.status, 200, await response.clone().text())
  assert.deepEqual(calls.at(-1), [raw.id, '/data/anticheat/item-config/getitemconfig'])
  await registry.disable('anti-cheat')
  assert.equal((await fetch(url, { headers: { Authorization: `Bearer ${token}` } })).status, 404)
  await registry.enable('anti-cheat')
  assert.equal((await fetch(url, { headers: { Authorization: `Bearer ${token}`, 'x-server-id': raw.id } })).status, 200)
  const report = { testedAt: new Date().toISOString(), compatible, legacy, result: 'passed', checks: ['legacy rejection and cleanup', 'replacement enables compatible backend', 'guarded loader', 'real JWT and HTTP routes', 'disable and re-enable'], gameSide: 'not tested; no live game connected' }
  await fs.writeFile(path.join(path.dirname(compatible), 'installation-validation.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
} finally {
  await registry.sync.stop()
  for (const name of [...loader.loaded.keys()]) await loader.disable(name)
  if (http) { http.closeAllConnections(); await new Promise(resolve => http.close(resolve)) }
  await ctx.dispose?.()
  await fs.rm(dir, { recursive: true, force: true })
}
