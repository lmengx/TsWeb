import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import express from 'express'
import bcrypt from 'bcryptjs'
import { Ledger } from '../ledger.js'
import { createGameOps } from '../gameOps.js'
import { credentialDocument, credentialFingerprint, mountCredentialTransport, receiveCredentialLogin, loadCredentialSecret } from '../credentials.js'

test('plugin owns durable server-scoped machine credentials when current servers omit legacy pushSecret', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'qq-owned-secret-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'channel.key'), secretFor = await loadCredentialSecret(file)
  const server = { id: 'game', token: 'rest-only', enabled: true }
  const secret = secretFor(server)
  assert.match(secret, /^[a-f0-9]{64}$/)
  assert.equal((await loadCredentialSecret(file))(server), secret)
  assert.notEqual(secretFor({ ...server, id: 'other' }), secret)
  assert.notEqual(secretFor({ ...server, token: 'rotated' }), secret)
  assert.equal(secretFor({ ...server, pushSecret: 'legacy' }), 'legacy')
  const app = express()
  const remove = mountCredentialTransport({ webServer: { app }, servers: { getRaw: id => id === 'game' ? server : null } },
    { credentialSecretFor: secretFor, credentialSnapshot: () => credentialDocument([], true) }, Promise.resolve())
  const listener = app.listen(0, '127.0.0.1'); await new Promise(resolve => listener.once('listening', resolve))
  t.after(() => new Promise(resolve => listener.close(resolve)))
  const url = `http://127.0.0.1:${listener.address().port}/tsweb/qq-bind/credentials`
  assert.equal((await fetch(url, { headers: { 'X-Server-Id': 'game', Authorization: 'Bearer rest-only' } })).status, 401)
  assert.equal((await fetch(url, { headers: { 'X-Server-Id': 'game', Authorization: `Bearer ${secret}` } })).status, 200)
  remove()
})

test('TShock HTTP 200 with business error cannot be treated as a successful credential push', async () => {
  let data = { status: '500', error: '上游 SSE 未连接' }
  const ops = createGameOps({ ctx: { tshock: { fetchFor: async () => ({ ok: true, status: 200, data }) } } })
  const document = credentialDocument([], true)
  await assert.rejects(() => ops.pushSnapshot({ id: 'game' }, document), /上游 SSE 未连接/)
  data = { status: '401', error: 'Invalid token' }
  await assert.rejects(() => ops.pushSnapshot({ id: 'game' }, document), /token 权限不足/)
  data = { applied: true, protocol: 1, hash: document.hash }
  await assert.rejects(() => ops.pushSnapshot({ id: 'game' }, document), /未确认完整凭据快照/)
})

test('UUID ledger updates persist, reject stale credentials and keep secrets out of public views', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'qq-ledger-uuid-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let changes = 0
  const ledger = new Ledger({ file: path.join(dir, 'bindings.json'), onChange: () => changes++ })
  await ledger.load()
  await ledger.bind({ username: 'Hero', qq: '10001', passwordHash: 'hash1', uuid: 'abc' })
  const first = ledger.secretsOf('Hero')
  const event = { username: 'Hero', qq: '10001', uuid: 'def', fingerprint: credentialFingerprint(first) }
  assert.equal((await ledger.updateUuid(event)).accepted, true)
  assert.equal((await ledger.updateUuid(event)).accepted, false)
  assert.equal(changes, 2)
  const reopened = new Ledger({ file: ledger.file }); await reopened.load()
  assert.equal(reopened.secretsOf('hero').uuid, 'def')
  assert.equal(reopened.getByUsername('hero').uuid, undefined)
  assert.equal(reopened.getByUsername('hero').passwordHash, undefined)
  const current = ledger.secretsOf('Hero')
  const unchanged = await ledger.updateUuid({ ...event, fingerprint: credentialFingerprint(current) })
  assert.equal(unchanged.changed, false)
  assert.equal(changes, 2)
  const savedPath = ledger.file
  ledger.file = dir // Atomic rename over an existing directory fails on supported platforms.
  await assert.rejects(() => ledger.updateUuid({ ...event, uuid: '123', fingerprint: credentialFingerprint(current) }))
  ledger.file = savedPath
  assert.equal(ledger.secretsOf('Hero').uuid, 'def', 'failed disk save rolls back in-memory credentials')
  await ledger.setPasswordHash('Hero', 'hash2')
  assert.equal((await ledger.updateUuid({ ...event, uuid: 'aaa', fingerprint: credentialFingerprint(current) })).accepted, false)
  const beforeRename = ledger.secretsOf('Hero')
  await ledger.rename('Hero', 'NewHero')
  assert.equal((await ledger.updateUuid({ ...event, fingerprint: credentialFingerprint(beforeRename) })).accepted, false)
  const beforeRebind = ledger.secretsOf('NewHero')
  await ledger.rebind({ username: 'NewHero', newQq: '10002' })
  assert.equal((await ledger.updateUuid({ ...event, username: 'NewHero', fingerprint: credentialFingerprint(beforeRebind) })).accepted, false)
  const beforeUnbind = ledger.secretsOf('NewHero')
  await ledger.unbind({ username: 'NewHero' })
  assert.equal((await ledger.updateUuid({ ...event, username: 'NewHero', qq: '10002', fingerprint: credentialFingerprint(beforeUnbind) })).accepted, false)
})

test('machine hash/full endpoints authenticate per-server secrets and unmount cleanly', async t => {
  const app = express()
  const servers = { game: { id: 'game', enabled: true, pushSecret: 'fixture-secret' }, disabled: { id: 'disabled', enabled: false, pushSecret: 'fixture-secret' } }
  const snapshot = credentialDocument([{ username: 'Hero', qq: '10001', passwordHash: 'private-hash', uuid: 'abcdef' }], true)
  const remove = mountCredentialTransport({ webServer: { app }, servers: { getRaw: id => servers[id] } }, { credentialSnapshot: () => snapshot }, Promise.resolve())
  const listener = app.listen(0, '127.0.0.1'); await new Promise(resolve => listener.once('listening', resolve))
  t.after(() => new Promise(resolve => listener.close(resolve)))
  const base = `http://127.0.0.1:${listener.address().port}/tsweb/qq-bind/credentials`
  for (const suffix of ['', '/hash']) {
    assert.equal((await fetch(base + suffix)).status, 401)
    for (const [id, secret] of [['game', 'browser-token'], ['disabled', 'fixture-secret'], ['missing', 'fixture-secret']])
      assert.equal((await fetch(base + suffix, { headers: { 'X-Server-Id': id, Authorization: `Bearer ${secret}` } })).status, 401)
  }
  const headers = { 'X-Server-Id': 'game', Authorization: 'Bearer fixture-secret' }
  const full = await fetch(base, { headers }); assert.equal(full.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await full.json(), snapshot)
  const hash = await (await fetch(base + '/hash', { headers })).json()
  assert.equal(hash.hash, snapshot.hash)
  assert.equal(hash.records, undefined)
  remove()
  assert.equal((await fetch(base, { headers })).status, 404)
})

test('disabled servers, invalid events and disabled credential sync cannot update backend UUIDs', async () => {
  let updates = 0
  const service = { ctx: { servers: { getRaw: id => id === 'game' ? { enabled: true } : null } }, config: { servers: {} }, ledger: { updateUuid: () => { updates++; } } }
  const event = { serverId: 'game', data: { username: 'Hero', qq: '10001', uuid: 'abc', fingerprint: 'a'.repeat(64) } }
  assert.equal(await receiveCredentialLogin(service, event), false)
  service.config.servers.game = { syncCredentials: true }
  assert.equal(await receiveCredentialLogin(service, { ...event, serverId: 'missing' }), false)
  assert.equal(await receiveCredentialLogin(service, { ...event, data: { ...event.data, uuid: 'not-a-uuid' } }), false)
  assert.equal(updates, 0)
})

test('actual C# table, login hooks, offline persistence, SSE and hash reconciliation', { timeout: 300000 }, async t => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url))
  await mkdir(path.join(root, 'tmp'), { recursive: true })
  const dir = await mkdtemp(path.join(root, 'tmp/qq-credentials-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const records = [
    { username: 'Hero', qq: '10001', passwordHash: await bcrypt.hash('correct-password', 4), uuid: '123abc' },
    { username: '角色', qq: '10002', passwordHash: '', uuid: '' },
    { username: '😀', qq: '10003', passwordHash: '', uuid: '' },
    { username: 'OfficialA', qq: '', passwordHash: await bcrypt.hash('official-password', 4), uuid: '' },
    { username: 'OfficialB', qq: '', passwordHash: '', uuid: '' },
  ]
  const document = { ...credentialDocument(records, true), epoch: 'fixture', revision: 1 }
  const remote = { ...credentialDocument(records.map(r => r.username === 'Hero' ? { ...r, uuid: 'feed' } : r), true), epoch: 'fixture', revision: 2 }
  await writeFile(path.join(dir, 'source.json'), JSON.stringify(document))
  const app = express(); let hashes = 0, full = 0
  app.use((req, res, next) => { assert.equal(req.headers.authorization, 'Bearer fixture-secret'); assert.equal(req.headers['x-server-id'], 'game'); next() })
  app.get('/tsweb/qq-bind/credentials/hash', (req, res) => { hashes++; res.json({ protocol: 2, hash: remote.hash }) })
  app.get('/tsweb/qq-bind/credentials', (req, res) => { full++; res.json(remote) })
  const listener = app.listen(0, '127.0.0.1'); await new Promise(resolve => listener.once('listening', resolve))
  t.after(() => new Promise(resolve => listener.close(resolve)))
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const files = ['plugin/QqCredentialTable.cs', 'plugin/QqSnapshot.cs', 'plugin/QqCredentialSync.cs', 'plugin/QqCredentialChannel.cs', 'plugin/QqLogin.cs', 'plugin/QqUuid.cs', 'plugin/QqBindingProof.cs', 'bind/test/fixtures/credentials.cs', '../../shared/LoginProviders.cs', '../../shared/SessionPolicies.cs', '../registration/plugin/RegistrationPolicy.cs', '../registration/plugin/RegistrationPlugin.cs', '../registration/plugin/RegistrationConfig.cs', '../registration/plugin/OrdinaryLogin.cs', '../registration/test/fixtures/checks.cs']
  const project = path.join(dir, 'Checks.csproj')
  await writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map(f => `<Compile Include="${xml(path.join(root, 'plugins/qq-serve', f))}" />`).join('')}<PackageReference Include="Newtonsoft.Json" Version="13.0.3" /><PackageReference Include="Microsoft.Data.Sqlite" Version="9.0.0" /><PackageReference Include="BCrypt.Net-Next" Version="4.0.3" /></ItemGroup></Project>`)
  async function run(args) {
    const child = spawn('dotnet', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''; child.stdout.on('data', chunk => { output += chunk }); child.stderr.on('data', chunk => { output += chunk })
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
    assert.equal(code, 0, output); return output
  }
  await run(['build', project, '--nologo', '-v:q'])
  const result = await run([path.join(dir, 'bin/Debug/net9.0/Checks.dll'), dir, path.join(dir, 'source.json'), `http://127.0.0.1:${listener.address().port}`])
  assert.match(result, /credential login checks passed/)
  assert.equal(hashes, 1); assert.equal(full, 1)
})
