import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import express from 'express'
import { Context } from '@deepseek-ai/cordis'
import { AuthService, hashPassword } from '../index.js'
import { AccessControl } from '../access-control.js'
import voteContract from '../../vote/access.js'

const contract = {
  owner: 'matrix', version: 2,
  modules: [
    { id: 'matrix.basic', permission: 'basic', roles: ['subadmin', 'superadmin', 'admin'], scope: 'server', requires: ['matrix.basic.read', 'matrix.support'] },
    { id: 'matrix.admin', permission: 'admin', roles: ['admin', 'superadmin'], scope: 'server', requires: ['matrix.admin.read'] },
    { id: 'matrix.root', permission: 'root', roles: ['superadmin'], scope: 'global', requires: ['matrix.root.read', 'matrix.support'] },
    { id: 'matrix.hard', permission: 'hard', roles: ['superadmin'], superadminOnly: true, scope: 'global', requires: ['matrix.hard.read'] },
    { id: 'matrix.common', permission: 'common', roles: ['superadmin', 'admin', 'subadmin', 'custom'], grantable: false, scope: 'global', requires: ['matrix.common.read'] },
  ],
  actions: [
    { id: 'matrix.basic.read', module: 'matrix.basic', method: 'POST', path: '/api/matrix/basic', scope: 'server' },
    { id: 'matrix.admin.read', module: 'matrix.admin', method: 'GET', path: '/api/matrix/admin', scope: 'server' },
    { id: 'matrix.root.read', module: 'matrix.root', method: 'GET', path: '/api/matrix/root', scope: 'global' },
    { id: 'matrix.support', module: 'matrix.root', method: 'GET', path: '/api/matrix/support', scope: 'server' },
    { id: 'matrix.hard.read', module: 'matrix.hard', method: 'GET', path: '/api/matrix/hard', scope: 'global' },
    { id: 'matrix.common.read', module: 'matrix.common', method: 'GET', path: '/api/matrix/common', scope: 'global' },
  ],
  features: [
    { id: 'matrix:basic', module: 'matrix.basic', requires: ['matrix.basic.read', 'matrix.support'] },
    { id: 'matrix:root', module: 'matrix.root', requires: ['matrix.root.read', 'matrix.support'] },
  ],
}
function mount(access, raw = express(), ctx) {
  const app = access.policyApp(raw, contract, ctx)
  const calls = []
  for (const action of contract.actions) app[action.method.toLowerCase()](action.path, (req, res) => {
    calls.push(action.id)
    res.json({ serverId: req.headers['x-server-id'] || null })
  })
  return { raw, calls }
}
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'scoped-permissions-'))
  const ctx = new Context()
  const auth = new AuthService(ctx, { dataDir: dir })
  auth.serverExists = id => ['a', 'b', 'c'].includes(id)
  const raw = express(); raw.use(express.json())
  const { calls } = mount(auth.access, raw)
  t.after(async () => { await ctx.dispose?.(); await rm(dir, { recursive: true, force: true }) })
  return { auth, dir, raw, calls }
}

test('legacy declaration fields normalize once; admin inherits both lower levels, blank subadmin inherits only infrastructure', async t => {
  const { auth } = await fixture(t)
  assert.deepEqual(auth.access.entries('modules').slice(0, 3).map(m => m.level), ['subadmin', 'admin', 'superadmin'])
  await auth.createAccount('limited', 'pass', 'subadmin')
  const user = await auth.authenticateToken(await auth.issueToken(await auth.getAccount('limited')))
  const context = auth.access.context(user, 'a')
  assert.equal(context.actions['matrix.basic.read'], false)
  assert.equal(context.actions['matrix.common.read'], true)
  assert.equal(auth.canAccessServer(user, 'a'), false)
  for (const role of ['superadmin', 'admin']) {
    const principal = { usergroup: role }
    for (const id of ['matrix.basic.read', 'matrix.admin.read', 'matrix.support'])
      assert.equal(auth.access.authorize(principal, auth.access.action(id), 'b'), true, role + ' ' + id)
    assert.equal(auth.access.authorize(principal, auth.access.action('matrix.root.read')), role === 'superadmin')
  }
  assert.equal(auth.access.authorize({ usergroup: 'admin', globalPermissions: ['root'] }, auth.access.action('matrix.support'), 'c'), true)
  assert.equal(auth.access.authorize({ usergroup: 'admin', globalPermissions: ['hard'] }, auth.access.action('matrix.hard.read')), false)
  assert.throws(() => auth.access.validateGrants({ globalPermissions: ['hard'] }, 'admin'), /权限/)
  assert.throws(() => auth.access.validateGrants({ globalPermissions: ['common'] }, 'subadmin'), /权限/)
  assert.throws(() => new AccessControl(auth).policyApp(express(), { ...contract, modules: contract.modules.map(m => ({ ...m, level: 'admin' })) }), /冲突/)
})

test('pairs and dependency origins never form a Cartesian product; bulk and no-selection gates use the operation grant', async t => {
  const { auth, raw, calls } = await fixture(t)
  await auth.createAccount('limited', 'pass', 'subadmin', {
    globalPermissions: ['root'], serverPermissions: { a: ['basic'], b: ['admin'] },
  })
  const token = await auth.issueToken(await auth.getAccount('limited'))
  const user = await auth.authenticateToken(token)
  for (const [id, server, expected] of [
    ['matrix.basic.read', 'a', true], ['matrix.basic.read', 'b', false],
    ['matrix.admin.read', 'b', true], ['matrix.admin.read', 'a', false],
    ['matrix.support', 'a', true], ['matrix.support', 'b', false],
  ]) assert.equal(auth.access.authorize(user, auth.access.action(id), server), expected, id + ' ' + server)
  assert.equal(auth.access.context(user, 'a').features['matrix:basic'], true)
  assert.equal(auth.access.context(user, 'b').features['matrix:basic'], false)
  const http = raw.listen(0, '127.0.0.1')
  await new Promise(resolve => http.once('listening', resolve))
  t.after(() => new Promise(resolve => http.close(resolve)))
  const url = 'http://127.0.0.1:' + http.address().port + '/api/matrix/basic'
  const request = body => fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  assert.equal((await request({ serverIds: ['a', 'b'] })).status, 403)
  assert.equal(calls.length, 0)
  const response = await request({})
  assert.equal(response.status, 200)
  assert.equal((await response.json()).serverId, 'a')
  const revision = user.authorizationRevision
  await auth.updateRole('limited', 'subadmin', null, { globalPermissions: [], serverPermissions: { b: ['admin'] } })
  const fresh = await auth.authenticateToken(token)
  assert.ok(fresh.authorizationRevision > revision)
  assert.equal(auth.access.authorize(fresh, auth.access.action('matrix.support'), 'a'), false)
  assert.equal((await request({})).status, 403)
})

test('one-time migration freezes old defaults, preserves the original scope and records unresolved grants without granting them', async t => {
  const { auth, dir } = await fixture(t)
  const old = {
    limited: { username: 'limited', role: 'subadmin', serverId: 'a', extraServerIds: ['b'], extraPermissions: ['root', 'missing'], passwordHash: hashPassword('pass') },
    custom: { username: 'custom', role: 'custom', extraServerIds: ['b'], extraPermissions: ['admin'] },
    manager: { username: 'manager', role: 'admin' },
  }
  await writeFile(auth.accountsPath, JSON.stringify(old))
  await auth.migratePermissions()
  const limited = await auth.getAccount('limited')
  assert.equal(limited.permissionVersion, 2)
  assert.deepEqual(limited.globalPermissions, ['root'])
  assert.deepEqual(limited.serverPermissions.a, ['basic', 'root'])
  assert.deepEqual(limited.serverPermissions.b, ['basic', 'root'])
  assert.deepEqual(limited.unresolvedPermissions, ['missing'])
  assert.equal(limited.extraPermissions, undefined)
  assert.equal((await auth.getAccount('custom')).role, 'subadmin')
  assert.equal((await auth.getAccount('manager')).role, 'admin')
  const revision = limited.authorizationRevision
  await auth.migratePermissions()
  assert.equal((await auth.getAccount('limited')).authorizationRevision, revision)
  const reloaded = new AuthService(new Context(), { dataDir: dir })
  assert.equal((await reloaded.verifyAccount('limited', 'pass')).permissionVersion, 2)
  const stored = JSON.parse(await readFile(auth.accountsPath, 'utf8'))
  assert.ok(stored.limited.legacyPermissionState)
  assert.ok(stored.limited.sessionVersion)
})

test('presets copy independent role/grant snapshots only, enforce explicit role selection and revalidate hard limits', async t => {
  const { auth } = await fixture(t)
  await auth.createAccount('source', 'secret', 'subadmin', { serverPermissions: { a: ['basic'], b: ['admin'] } })
  const preset = await auth.savePreset('source', 'A基础、B管理')
  assert.deepEqual(Object.keys(preset).sort(), ['createdAt', 'globalPermissions', 'id', 'name', 'permissionVersion', 'role', 'serverPermissions'])
  await assert.rejects(auth.createAccount('wrong-role', 'pass', 'admin', { presetId: preset.id }), /角色/)
  await auth.createAccount('copy', 'copy-pass', 'subadmin', { presetId: preset.id })
  await auth.updateRole('source', 'subadmin', null, { serverPermissions: {} })
  const copy = await auth.getAccount('copy')
  assert.deepEqual({ ...copy.serverPermissions }, { a: ['basic'], b: ['admin'] })
  assert.notEqual(copy.passwordHash, (await auth.getAccount('source')).passwordHash)
  await auth.createAccount('other', 'pass', 'subadmin')
  await auth.updateRole('other', 'subadmin', null, { presetId: preset.id })
  assert.deepEqual({ ...(await auth.getAccount('other')).serverPermissions }, { ...copy.serverPermissions })
  // A changed declaration cannot be bypassed by a previously saved preset.
  const root = auth.access.contracts.get('matrix').contract.modules.find(m => m.id === 'matrix.basic')
  root.superadminOnly = true; auth.access.revision++
  await assert.rejects(auth.createAccount('stale', 'pass', 'subadmin', { presetId: preset.id }), /权限/)
  await auth.deletePreset(preset.id)
  assert.deepEqual(Object.keys(await auth.loadPresets()), [])
})

test('old write fields, individual APIs, wildcards, scope relocation and unsupported data versions fail closed', async t => {
  const { auth } = await fixture(t)
  await assert.rejects(auth.createAccount('old-api', 'pass', 'subadmin', { extraPermissions: ['basic'], extraServerIds: ['a'] }), /升级/)
  for (const permissions of [['*'], ['matrix.basic.read'], ['unknown'], ['hard']])
    assert.throws(() => auth.access.validateGrants({ serverPermissions: { a: permissions } }), /权限/)
  assert.throws(() => auth.access.validateGrants({ globalPermissions: ['basic'] }), /绑定/)
  assert.throws(() => auth.access.validateGrants({ serverPermissions: { missing: ['basic'] } }), /服务器/)
  assert.throws(() => auth.access.validateGrants({ serverPermissions: { b: ['disabled'] } }, 'subadmin', { serverPermissions: { a: ['disabled'] } }), /权限/)
  assert.deepEqual(Object.keys(auth.access.validateGrants({ serverPermissions: { a: ['disabled'] } }, 'subadmin', { serverPermissions: { a: ['disabled'] } }).serverPermissions), ['a'])
  await writeFile(auth.accountsPath, JSON.stringify({ future: { username: 'future', role: 'admin', permissionVersion: 99 } }))
  auth.accounts = null
  await assert.rejects(auth.migratePermissions(), /不兼容/)
  assert.equal(JSON.parse(await readFile(auth.accountsPath, 'utf8')).future.permissionVersion, 99)
})

test('failed migration never publishes staged grants or removes the legacy record', async t => {
  const { auth } = await fixture(t)
  const old = { limited: { username: 'limited', role: 'subadmin', serverId: 'a', extraPermissions: ['admin'], extraServerIds: [] } }
  await writeFile(auth.accountsPath, JSON.stringify(old))
  const before = await auth.loadAccounts()
  const persist = auth.persistAccounts
  auth.persistAccounts = async () => { throw new Error('migration disk unavailable') }
  await assert.rejects(auth.migratePermissions(), /migration disk unavailable/)
  assert.equal(auth.accounts, before)
  assert.deepEqual(await auth.loadAccounts(), before)
  assert.deepEqual(JSON.parse(await readFile(auth.accountsPath, 'utf8')), old)
  assert.equal((await auth.getAccount('limited')).permissionVersion, undefined)
  auth.persistAccounts = persist
  await auth.migratePermissions()
  assert.equal((await auth.getAccount('limited')).permissionVersion, 2)
})

test('preset save and deletion publish only after atomic file replacement succeeds', async t => {
  const { auth, dir } = await fixture(t)
  await auth.createAccount('source', 'pass', 'subadmin', { serverPermissions: { a: ['basic'] } })
  const saved = await auth.savePreset('source', 'retained')
  const before = auth.presets
  const file = auth.presetsPath
  const contents = await readFile(file, 'utf8')
  auth.presetsPath = await mkdtemp(path.join(dir, 'preset-block-'))
  await assert.rejects(auth.savePreset('source', 'uncommitted'))
  await assert.rejects(auth.writePreset(saved.id, { ...saved, name: 'uncommitted' }))
  assert.equal(auth.presets, before)
  await assert.rejects(auth.deletePreset(saved.id))
  assert.equal(auth.presets, before)
  assert.equal(await readFile(file, 'utf8'), contents)
  auth.presetsPath = file
  await auth.deletePreset(saved.id)
  assert.deepEqual(Object.keys(await auth.loadPresets()), [])
})

test('pure global vote grants never become server grants, including migration and retained invalid bindings', async t => {
  const { auth, raw, dir } = await fixture(t)
  const app = auth.access.policyApp(raw, voteContract)
  for (const action of voteContract.actions) app[action.method.toLowerCase()](action.path, (_req, res) => res.json({ ok: true }))
  const module = auth.access.module('vote.manage')
  assert.equal(auth.access.catalog().modules.find(item => item.id === 'vote.manage').serverScoped, false)
  assert.equal(auth.access.catalog().modules.find(item => item.id === 'matrix.root').serverScoped, true)
  assert.throws(() => auth.access.validateGrants({ serverPermissions: { a: ['vote.manage'] } }), /全局/)
  assert.throws(() => auth.access.validateGrants({ serverPermissions: { a: ['vote.manage'] } }, 'subadmin', { serverPermissions: { a: ['vote.manage'] } }), /全局/)
  const stale = { usergroup: 'subadmin', globalPermissions: [], serverPermissions: { a: ['vote.manage'] } }
  assert.equal(auth.canAccessServer(stale, 'a'), false)
  for (const id of ['constructor', '__proto__', 'prototype', 'missing']) assert.equal(auth.canAccessServer(stale, id), false)
  assert.equal(auth.access.hasModule(stale, module, 'a'), false)
  assert.equal(auth.access.context(stale, 'a').features['vote:manage'], false)
  await auth.createAccount('voter', 'pass', 'subadmin', { globalPermissions: ['vote.manage'] })
  const token = await auth.issueToken(await auth.getAccount('voter'))
  const voter = await auth.authenticateToken(token)
  for (const serverId of ['', 'a', 'b']) {
    assert.equal(auth.access.context(voter, serverId).features['vote:manage'], true)
    assert.equal(auth.access.context(voter, serverId).actions['vote.admin.list'], true)
    assert.equal(auth.canAccessServer(voter, serverId), false)
  }
  const http = raw.listen(0, '127.0.0.1')
  await new Promise(resolve => http.once('listening', resolve))
  t.after(() => new Promise(resolve => http.close(resolve)))
  for (const serverId of ['', 'a', 'b'])
    assert.equal((await fetch('http://127.0.0.1:' + http.address().port + '/api/vote/admin/rounds', { headers: { Authorization: 'Bearer ' + token, 'x-server-id': serverId } })).status, 200)
  const preset = await auth.savePreset('voter', 'global vote')
  await auth.createAccount('copy', 'pass', 'subadmin', { presetId: preset.id })
  assert.deepEqual((await auth.getAccount('copy')).globalPermissions, ['vote.manage'])
  assert.deepEqual(Object.keys((await auth.getAccount('copy')).serverPermissions), [])
  await writeFile(auth.accountsPath, JSON.stringify({ legacy: { username: 'legacy', role: 'custom', extraPermissions: ['vote.manage'], extraServerIds: ['a', 'b'] } }))
  auth.accounts = null
  await auth.migratePermissions()
  const legacy = await auth.getAccount('legacy')
  assert.deepEqual(legacy.globalPermissions, ['vote.manage'])
  assert.deepEqual(Object.keys(legacy.serverPermissions), [])
})

test('changing role clears dormant server grants instead of reviving them on a later demotion', async t => {
  const { auth } = await fixture(t)
  await auth.createAccount('limited', 'pass', 'subadmin', { serverPermissions: { a: ['basic'], b: ['root'] } })
  await auth.updateRole('limited', 'admin', null, { globalPermissions: ['root'] })
  const manager = await auth.getAccount('limited')
  assert.deepEqual(manager.serverPermissions, {})
  assert.deepEqual(manager.globalPermissions, ['root'])
  assert.equal(auth.access.authorize({ ...manager, usergroup: manager.role }, auth.access.action('matrix.support'), 'c'), true)
  await auth.updateRole('limited', 'subadmin', null, { globalPermissions: [] })
  const limited = await auth.getAccount('limited')
  assert.deepEqual(Object.keys(limited.serverPermissions), [])
  assert.equal(auth.canAccessServer({ ...limited, usergroup: limited.role }, 'a'), false)
})

test('preset edits persist independent scoped grants and reject invalid replacements without changing the snapshot', async t => {
  const { auth } = await fixture(t)
  const original = await auth.writePreset(null, { name: '初始', role: 'admin', globalPermissions: [], serverPermissions: {} })
  const changes = { name: '值班', role: 'subadmin', globalPermissions: ['root'], serverPermissions: { a: ['basic'], b: ['admin'] } }
  const saved = await auth.writePreset(original.id, changes)
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), { ...original, ...changes })
  for (const bad of [
    { name: ' ' }, { name: 'x'.repeat(81) }, { role: 'bad' }, { globalPermissions: undefined },
    { globalPermissions: ['hard'] }, { globalPermissions: ['basic'] }, { serverPermissions: { missing: ['admin'] } },
    { serverPermissions: { a: ['matrix.basic.read'] } },
  ]) await assert.rejects(auth.writePreset(saved.id, { ...changes, ...bad }))
  auth.presets = null
  assert.deepEqual((await auth.loadPresets())[saved.id], { ...original, ...changes })
  await auth.createAccount('test', 'pass', 'subadmin', { presetId: saved.id })
  assert.deepEqual((await auth.getAccount('test')).serverPermissions.a, ['basic'])
})
