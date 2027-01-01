import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { apply } from '../index.js'
import { assemblyIdentity } from '../receiver-files.js'

test('local setup updates config once, retires renamed receivers and verifies runtime rather than disk presence', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tsweb-setup-api-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  await fs.mkdir(path.join(root, 'tshock'))
  const configPath = path.join(root, 'tshock/config.json')
  await fs.writeFile(configPath, JSON.stringify({ Settings: { RestApiPort: 7878, RestApiEnabled: false }, preserved: 42 }))
  const source = new URL('../../tsweb-host/bin/Release/net9.0/TsWebHost.dll', import.meta.url)
  // Pin the receiver source so a local resources/TsWebHost.dll cannot change the expected identity.
  const previousDll = process.env.TSWEB_HOST_DLL
  process.env.TSWEB_HOST_DLL = fileURLToPath(source)
  t.after(() => { if (previousDll === undefined) delete process.env.TSWEB_HOST_DLL; else process.env.TSWEB_HOST_DLL = previousDll })
  const identity = assemblyIdentity(await fs.readFile(source)), instance = { receiverSession: 'current' }
  const records = [], sync = { reports: new Map(), poke() {} }, base = { enabled: true, sync: {} }
  const app = express(); app.use(express.json())
  const ctx = { webServer: { app }, auth: { access: { policyApp: app => app }, verifyAuth: () => (_q, _s, next) => next(), requireAdmin: () => (_q, _s, next) => next() },
    terminal: { register() {} },
    servers: { list: async () => records, getRaw: () => records[0], add: async data => { const row = { ...data, id: 'server' }; records.push(row); return row } },
    tshock: { testConnectionWith: async () => ({ success: true }), getServerInstance: () => instance },
    plugins: { get: () => base, sync } }
  await apply(ctx)
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const post = async (route, body) => (await fetch(`http://127.0.0.1:${server.address().port}/api/setup/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
  const input = { processPath: path.join(root, 'TShock.Server.exe') }
  const first = await post('auto-read', input)
  assert.equal(first.copyNote.status, 'copied'); assert.equal(first.configChanged, true); assert.equal(first.needsRestart, true)
  const before = await fs.stat(configPath)
  const second = await post('auto-read', input)
  assert.equal(second.copyNote.status, 'exists'); assert.equal(second.configChanged, false); assert.equal(second.needsRestart, false)
  assert.equal(first.tokenKey, second.tokenKey); assert.equal((await fs.stat(configPath)).mtimeMs, before.mtimeMs)
  assert.equal(JSON.parse(await fs.readFile(configPath)).preserved, 42)
  await fs.copyFile(source, path.join(root, 'ServerPlugins/renamed-old.dll'))
  const third = await post('auto-read', input)
  assert.equal(third.copyNote.status, 'replaced'); assert.equal(third.copyNote.retired.length, 2); assert.equal(third.warning, null)
  const verify = { host: '127.0.0.1', port: 7878, apiKey: first.tokenKey }
  instance.receiverIdentity = { moduleId: 'old', instances: 1 }
  const pending = await post('auto-verify', verify)
  assert.equal(pending.success, false); assert.match(pending.error, /不一致/)
  instance.receiverIdentity = { moduleId: identity.moduleId, instances: 1 }
  base.sync.server = { phase: 'synced', desiredHash: 'base-hash', runningHash: 'base-hash', installedHash: 'base-hash' }
  sync.reports.set('server', { sessionId: 'current', plugins: new Map([['base', { runningHash: 'base-hash', installedHash: 'base-hash' }]]) })
  assert.equal((await post('auto-verify', verify)).ready, true)
  assert.equal(records.length, 1)
})
