import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { businessAuth } from '../../accounts/test/business-auth.mjs'
import * as legacy from '../../legacy-import/index.js'
import * as statusPanel from '../index.js'
import { createStatusPanelImportModule, parseLegacyStatusPanel } from '../legacy-import.js'
import { defaultConfig } from '../config.js'
import { makeGameHalf } from './support/fake-host.mjs'

const source = () => ({ enabled: true, spacerWidth: 85, logLevel: 'INFO', panelSpacers: { default: 15, boss: 90 }, panels: {
  default: [{ typeName: 'DynamicText', text: '[c/FF0000:{PlayerName}] [i:757]', updateInterval: 120, custom: 'preserve' }],
  boss: [{ typeName: 'StaticText', text: '进度面板', updateInterval: 60 }],
} })

test('explicit import preserves multi-panel content and converts the verified old single-panel format', () => {
  assert.deepEqual(parseLegacyStatusPanel({ text: '\uFEFF' + JSON.stringify(source()) }).config, source())
  const old = { enabled: true, spacerWidth: 70, statusTextSettings: source().panels.default }
  assert.deepEqual(parseLegacyStatusPanel({ data: old }).config.panels.default, old.statusTextSettings)
  assert.deepEqual(parseLegacyStatusPanel({ data: { ...old, panels: {}, panelSpacers: null } }).config.panels.default, old.statusTextSettings)
  assert.ok(old.statusTextSettings, 'conversion must not mutate the uploaded object')
  for (const invalid of [null, [], {}, { records: {} }, { panels: [] }, { panels: { default: [null] } }, { panels: { default: [{ text: 'missing type' }] } }, { ...source(), statusTextSettings: source().panels.default }]) {
    assert.throws(() => parseLegacyStatusPanel({ data: invalid }), { status: 400 })
  }
  assert.throws(() => parseLegacyStatusPanel({ text: '{broken' }), { status: 400 })
  for (const text of ['{"panels":{"__proto__":[]}}', '{"panels":{"default":[]},"panelSpacers":{"__proto__":10}}']) {
    assert.throws(() => parseLegacyStatusPanel({ text }), { status: 400, message: /__proto__/ })
  }
})

for (const order of ['import-first', 'status-first']) test(`real Cordis ${order}: selected target, preview, backup, failures, permission and hot unload`, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'status-panel-import-'))
  const game = makeGameHalf({ serverIds: ['alpha', 'beta'] })
  const calls = [], ctx = new Context(), app = express()
  app.use(express.json())
  const servers = [{ id: 'alpha', name: '开荒服' }, { id: 'beta', name: '建筑服' }]
  let allowed = ['alpha', 'beta']
  const admin = { username: 'tester', usergroup: 'superadmin' }
  let actor = admin
  const auth = businessAuth({
    authenticateToken: async () => actor,
    verifyAuth: () => (req, _res, next) => { req.user = actor; next() },
    requireServerManager: () => (_req, _res, next) => next(),
    canAccessServer: (_user, id) => allowed.includes(String(id)),
    filterServers: (_user, list) => list.filter(server => allowed.includes(String(server.id))),
    filterAudit: (_user, list) => list,
  })
  ctx.provide('webServer', { app })
  ctx.provide('paths', { dataOf: name => path.join(dir, name) })
  ctx.provide('auth', auth)
  ctx.provide('servers', { list: async () => servers, getRaw: id => servers.find(server => server.id === id) })
  ctx.provide('tshock', { fetchFor: (...args) => { calls.push(args); return game.fetchFor(...args) } })
  let legacyFork, statusFork
  const startLegacy = async () => { legacyFork = await ctx.plugin(legacy) }
  const startStatus = async () => { statusFork = await ctx.plugin(statusPanel) }
  if (order === 'import-first') { await startLegacy(); await startStatus() }
  else { await startStatus(); await startLegacy() }
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  t.after(async () => {
    await statusFork?.dispose(); await legacyFork?.dispose(); await ctx.fiber.dispose()
    await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true })
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const modules = async () => (await (await fetch(base + '/api/legacy-import/modules')).json())
  const run = async (body = {}) => {
    const response = await fetch(base + '/api/legacy-import/run', { method: 'POST', headers: { 'content-type': 'application/json', 'x-server-id': 'alpha' }, body: JSON.stringify({ module: 'status-panel', data: source(), serverId: 'beta', ...body }) })
    return { status: response.status, body: await response.json() }
  }
  const listing = await modules()
  assert.equal(listing.modules.find(module => module.id === 'status-panel').requiresServer, true)
  assert.deepEqual(listing.modules.find(module => module.id === 'status-panel').serverIds, ['alpha', 'beta'])
  assert.deepEqual(listing.servers.map(server => server.id), ['alpha', 'beta'])
  assert.equal((await run({ serverId: '' })).status, 400)
  assert.equal((await run({ serverId: 'missing' })).status, 403)
  const preview = await run({ dryRun: true })
  assert.equal(preview.status, 200, JSON.stringify(preview.body))
  assert.equal(preview.body.serverId, 'beta')
  assert.equal(preview.body.applied, false)
  assert.equal(preview.body.imported.length, 2)
  assert.equal(calls.some(([, url]) => url.endsWith('/config/set')), false)
  await assert.rejects(readdir(path.join(dir, 'status-panel/legacy-backups')), { code: 'ENOENT' })
  const imported = await run()
  assert.equal(imported.status, 200, JSON.stringify(imported.body))
  assert.equal(imported.body.applied, true)
  assert.equal(imported.body.serverName, '建筑服')
  assert.deepEqual(game.applied.get('beta'), source())
  assert.equal(game.applied.has('alpha'), false, 'current header must not change the explicitly selected import target')
  const backups = path.join(dir, 'status-panel/legacy-backups')
  const backup = JSON.parse(await readFile(path.join(backups, imported.body.backupId), 'utf8'))
  assert.equal(backup.serverId, 'beta')
  assert.equal(backup.actor, 'tester')
  assert.deepEqual(backup.config, defaultConfig())
  const history = await readFile(path.join(dir, 'legacy-import/history.jsonl'), 'utf8')
  assert.equal(JSON.parse(history.trim().split('\n').at(-1)).serverId, 'beta')
  assert.equal(JSON.parse(history.trim().split('\n').at(-1)).serverModule, 'status-panel.status-panel')
  const rows = async () => (await (await fetch(base + '/api/legacy-import/history?limit=1')).json()).rows
  actor = { username: 'delegate', usergroup: 'subadmin', globalPermissions: ['legacy-import.ui.legacy-import'],
    serverPermissions: { alpha: ['status-panel.ui.status-panel'], beta: ['other.ui.other'] } }
  const restricted = await modules()
  assert.deepEqual(restricted.servers.map(server => server.id), ['alpha'])
  assert.deepEqual(restricted.modules.find(module => module.id === 'status-panel').serverIds, ['alpha'])
  assert.deepEqual(await rows(), [])
  const previousCalls = calls.length
  for (const dryRun of [true, false]) {
    assert.equal((await run({ dryRun, serverModule: 'other.other' })).status, 403)
  }
  assert.equal(calls.length, previousCalls, 'visibility without a module grant cannot authorize preview or save')
  assert.equal((await run({ dryRun: true, serverId: 'alpha' })).status, 200)
  const delegate = actor
  actor = admin
  assert.equal((await run({ dryRun: true })).status, 200)
  actor = delegate
  assert.deepEqual((await rows()).map(row => row.serverId), ['alpha'], 'filter before applying history limit')
  actor.globalPermissions = []
  assert.equal((await run({ dryRun: true, serverId: 'alpha' })).status, 403)
  actor = admin
  allowed = ['alpha']
  assert.deepEqual((await modules()).servers.map(server => server.id), ['alpha'])
  const before = calls.length
  assert.equal((await run()).status, 403)
  assert.equal(calls.length, before, 'unauthorized target must not even be contacted')
  allowed = ['alpha', 'beta']
  game.setBehavior('beta', 'missing')
  assert.equal((await run({ dryRun: true })).status, 501, 'missing game plugin must be reported as unavailable')
  game.setBehavior('beta', 'ok')
  game.setSaveError('beta', '磁盘只读')
  assert.notEqual((await run()).status, 200, 'game write failures must not be reported as a successful import')
  await statusFork.dispose()
  assert.equal((await modules()).modules.some(module => module.id === 'status-panel'), false)
  await startStatus()
  assert.equal((await modules()).modules.filter(module => module.id === 'status-panel').length, 1)
  await legacyFork.dispose()
  // The production loader owns Express route cleanup; a bare Cordis test host must do it explicitly.
  app.router.stack.splice(0, app.router.stack.length, ...app.router.stack.filter(layer => !layer.route?.path?.startsWith('/api/legacy-import/')))
  await startLegacy()
  assert.equal((await modules()).modules.filter(module => module.id === 'status-panel').length, 1)
})

test('failed local backup never begins a game save', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'status-panel-backup-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const blocked = path.join(dir, 'blocked'); await writeFile(blocked, 'file')
  let saves = 0
  const service = { _queueEdit: work => work(), readConfig: async () => ({ serverId: 'beta', serverName: '建筑服', config: defaultConfig() }), _setConfig: async () => { saves++ }, _assertActive() {} }
  await assert.rejects(createStatusPanelImportModule(service, blocked).run({ data: source(), serverId: 'beta' }, { actor: 'tester' }))
  assert.equal(saves, 0)
})
