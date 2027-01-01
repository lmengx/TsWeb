import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import bcrypt from 'bcryptjs'
import { Ledger } from '../ledger.js'
import { installOfficialAccounts } from '../official.js'
import { CredentialDelivery } from '../credential-delivery.js'

const alice = { provider: 'qq-official', appId: '123', subject: 'alice' }
const bob = { ...alice, subject: 'bob' }
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'official-core-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const ledger = new Ledger({ file: path.join(dir, 'bindings.json') }); await ledger.load()
  const server = { id: 's1', name: '测试', enabled: true }
  const state = { found: false, proof: null, pushes: 0, compatible: true }
  const core = { ledger, ready: Promise.resolve(), config: { binding: { allowSelfRegister: true }, servers: { s1: { syncCredentials: true } } },
    ctx: { tshock: { fetchFor: async (_server, route) => ({ ok: true, status: 200,
      data: route.endsWith('/status') ? { officialAccounts: state.compatible } : state.proof || { found: false } }) } },
    gameOps: { enabledServers: async () => [server], rawOf: id => id === 's1' ? server : null,
      findAccount: async () => ({ found: state.found }), locateAccount: async () => ({ server, info: { found: true } }) },
    _ensurePushed: async () => { state.pushes++; return { ok: true } }, audit: { append: async () => {} } }
  installOfficialAccounts(core)
  const delivery = new CredentialDelivery(dir); await delivery.load()
  const options = (identity = alice, player = 'Hero') => ({ identity, player, prepareDelivery: value => delivery.put(identity, value) })
  return { dir, core, ledger, state, delivery, options }
}
test('registration stores real OpenID separately, persists hash, pushes credentials and never returns password', async t => {
  const f = await fixture(t), result = await f.core.registerOfficial(f.options())
  assert.equal(result.username, 'Hero'); assert.equal(result.password, undefined)
  assert.equal(f.state.pushes, 1)
  const record = f.ledger.getByIdentity(alice), secret = f.ledger.secretsOf('Hero')
  assert.equal(record.qq, ''); assert.equal(record.passwordHash, undefined)
  assert.deepEqual(record.identity, alice)
  const delivered = await f.delivery.get(alice)
  assert.match(delivered.password, /^[a-z0-9]{6}$/)
  assert.match(delivered.password, /[a-z]/); assert.match(delivered.password, /[0-9]/)
  assert.equal(await bcrypt.compare(delivered.password, secret.passwordHash), true)
  assert.equal(f.core.officialPasswordMatches(bob, 'Hero', delivered.passwordHash), false)
  assert.equal((await fs.readFile(f.ledger.file, 'utf8')).includes(delivered.password), false)
  assert.equal((await fs.readFile(f.delivery.file, 'utf8')).includes(delivered.password), false)
  const reopened = new Ledger({ file: f.ledger.file }); await reopened.load()
  assert.deepEqual(reopened.getByIdentity(alice).identity, alice)
  await assert.rejects(() => f.core.registerOfficial(f.options()), /已经绑定/)
  await assert.rejects(() => f.core.registerOfficial(f.options(bob)), /角色已经绑定/)
  await f.core.registerOfficial(f.options(bob, 'Other'))
  assert.equal(f.ledger.size, 2)
})
test('registration rejects disabled registration, delivery persistence failure and cancellation before central commit', async t => {
  const f = await fixture(t)
  f.core.config.binding.allowSelfRegister = false
  await assert.rejects(() => f.core.registerOfficial(f.options()), /未开放/)
  f.core.config.binding.allowSelfRegister = true
  await assert.rejects(() => f.core.registerOfficial({ ...f.options(), prepareDelivery: async () => { throw new Error('disk full') } }), /disk full/)
  await assert.rejects(() => f.core.registerOfficial({ ...f.options(), signal: AbortSignal.abort() }), /断开/)
  assert.equal(f.ledger.size, 0); assert.equal(f.state.pushes, 0)
})
test('offline replicas and missing game plugins never block a new central registration or trigger local account lookup/creation', async t => {
  const f = await fixture(t)
  let remoteCalls = 0
  f.core.ctx.tshock.fetchFor = async () => { remoteCalls++; throw new Error('ECONNREFUSED') }
  f.core.gameOps.findAccount = async () => { remoteCalls++; throw new Error('offline replica') }
  f.core._ensurePushed = async () => { throw new Error('all replicas offline') }
  const result = await f.core.registerOfficial(f.options())
  assert.equal(result.username, 'Hero'); assert.equal(result.snapshot.ok, false)
  assert.equal(remoteCalls, 0); assert.equal(f.ledger.size, 1)
  const value = await f.delivery.get(alice)
  assert.equal(await bcrypt.compare(value.password, f.ledger.secretsOf('Hero').passwordHash), true)
  assert.equal(f.ledger.secretsOf('Hero').uuid, '')
  const reopened = new Ledger({ file: f.ledger.file }); await reopened.load()
  assert.equal(reopened.getByIdentity(alice).username, 'Hero')
  await assert.rejects(() => f.core.registerOfficial(f.options(bob, 'hErO')), /角色已经绑定/)
})
test('binding an existing game account still requires a reachable compatible game and an authenticated proof', async t => {
  const f = await fixture(t)
  f.state.compatible = false
  await assert.rejects(() => f.core.prepareOfficialBinding(f.options()), /更新 QqBind/)
  f.core.ctx.tshock.fetchFor = async () => { throw new Error('private token must not be echoed') }
  await assert.rejects(() => f.core.prepareOfficialBinding(f.options()), error => {
    assert.match(error.publicMessage, /测试.*连接失败/)
    assert.equal(error.publicMessage.includes('private token'), false)
    return true
  })
  assert.equal(f.ledger.size, 0)
})
test('a stalled replica push cannot hold central registration or password delivery indefinitely', async t => {
  const f = await fixture(t)
  let finish
  f.core._ensurePushed = () => new Promise(resolve => { finish = resolve })
  t.after(() => finish?.({ ok: true }))
  const registration = f.core.registerOfficial(f.options())
  let timer
  const result = await Promise.race([registration, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('central registration blocked on replica')), 3000)
  })]).finally(() => clearTimeout(timer))
  assert.equal(result.snapshot.pending, true)
  assert.equal(f.ledger.getByIdentity(alice).username, 'Hero')
  assert.ok(await f.delivery.get(alice))
  finish({ ok: true })
})
test('own profile resolves identity and projects only owner-visible fields even when a replica is offline', async t => {
  const f = await fixture(t)
  await f.core.registerOfficial(f.options())
  f.core.playerInfo = async name => ({ server: '测试', username: name, passwordHash: 'hidden', uuid: 'hidden',
    game: { found: true, group: 'default', deaths: 2, fishing_quests: 3, passwordHash: 'hidden' }, onlineMinutes: 12 })
  const profile = await f.core.officialProfile(alice)
  assert.equal(profile.username, 'Hero'); assert.equal(profile.game.deaths, 2)
  assert.doesNotMatch(JSON.stringify(profile), /hidden|passwordHash|uuid|subject|appId/)
  assert.deepEqual(await f.core.officialProfile(bob), { bound: false })
  f.core.playerInfo = async () => { throw new Error('offline') }
  const offline = await f.core.officialProfile(alice)
  assert.equal(offline.bound, true); assert.equal(offline.game, null)
})
test('binding never trusts a claimed name: pending proof, wrong account, then exact in-game proof', async t => {
  const f = await fixture(t)
  const pending = await f.core.prepareOfficialBinding(f.options())
  assert.equal(pending.serverId, 's1'); assert.equal(f.ledger.size, 0)
  const options = { ...f.options(), serverId: 's1', proofHash: 'a'.repeat(64) }
  assert.equal(await f.core.completeOfficialBinding(options), null)
  f.state.proof = { found: true, username: 'SomeoneElse', uuid: 'abcd' }
  await assert.rejects(() => f.core.completeOfficialBinding(options), /不一致/)
  assert.equal(f.ledger.size, 0)
  f.state.proof.username = 'Hero'
  const result = await f.core.completeOfficialBinding(options)
  assert.equal(result.username, 'Hero'); assert.equal(f.ledger.secretsOf('Hero').uuid, 'abcd')
  assert.equal(f.state.pushes, 1)
})
test('encrypted pending delivery survives reload, separates app and user, expires and detects tampering', async t => {
  const f = await fixture(t)
  await f.delivery.put(alice, { username: 'Hero', password: 'private-test-password', passwordHash: 'test-hash' })
  const reopened = new CredentialDelivery(f.dir); await reopened.load()
  assert.equal((await reopened.get(alice)).password, 'private-test-password')
  assert.equal(await reopened.get(bob), null)
  assert.equal(await reopened.get({ ...alice, appId: '456' }), null)
  reopened.rows[reopened.keyOf(alice)].ciphertext = 'tampered'
  await assert.rejects(() => reopened.get(alice))
  const expired = new CredentialDelivery(f.dir, () => Date.now() + 25 * 60 * 60 * 1000); await expired.load()
  assert.equal(await expired.get(alice), null)
})
test('concurrent claims of the same username commit once and invalid pending passwords cannot be disclosed', async t => {
  const f = await fixture(t)
  const results = await Promise.allSettled([f.core.registerOfficial(f.options()), f.core.registerOfficial(f.options(bob))])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(f.ledger.size, 1); assert.equal(f.state.pushes, 1)
  assert.equal(await f.delivery.get(bob), null)
  const first = await f.delivery.get(alice)
  await f.ledger.setPasswordHash('Hero', 'changed-by-admin')
  assert.equal(f.core.officialPasswordMatches(alice, 'Hero', first.passwordHash), false)
})
test('the requesting official identity resets only its own password without the old password or a reachable replica', async t => {
  const f = await fixture(t)
  await f.core.registerOfficial(f.options())
  await f.core.registerOfficial(f.options(bob, 'Other'))
  const old = await f.delivery.get(alice), otherHash = f.ledger.secretsOf('Other').passwordHash
  const events = []
  f.core.audit.append = async (...args) => { events.push(args) }
  f.core._ensurePushed = async () => { throw new Error('all replicas offline') }
  const result = await f.core.changeOfficialPassword({ identity: alice, password: 'newpass6', username: 'Other' })
  assert.equal(result.username, 'Hero'); assert.equal(result.snapshot.ok, false)
  assert.equal(await bcrypt.compare('newpass6', f.ledger.secretsOf('Hero').passwordHash), true)
  assert.equal(f.ledger.secretsOf('Other').passwordHash, otherHash)
  assert.equal(f.core.officialPasswordMatches(alice, 'Hero', old.passwordHash), false)
  assert.doesNotMatch(JSON.stringify(result) + JSON.stringify(events) + await fs.readFile(f.ledger.file, 'utf8'), /newpass6/)
  await assert.rejects(() => f.core.changeOfficialPassword({ identity: { ...alice, appId: '456' }, password: 'otherpass6' }), /没有绑定/)
})
test('password reset validates input and cancellation without changing the stored hash', async t => {
  const f = await fixture(t)
  await f.core.registerOfficial(f.options())
  const before = f.ledger.secretsOf('Hero').passwordHash
  for (const password of ['', 'short', 'with space', 'x'.repeat(73), '密'.repeat(25), 'line\nfeed'])
    await assert.rejects(() => f.core.changeOfficialPassword({ identity: alice, password }), /新密码/)
  await assert.rejects(() => f.core.changeOfficialPassword({ identity: alice, password: 'newpass6', signal: AbortSignal.abort() }), /断开/)
  assert.equal(f.ledger.secretsOf('Hero').passwordHash, before)
})
test('an administrator rebind while hashing prevents the former official owner from resetting the new owner password', async t => {
  const f = await fixture(t)
  await f.core.registerOfficial(f.options())
  const before = f.ledger.secretsOf('Hero').passwordHash
  const write = f.ledger.setPasswordHash.bind(f.ledger)
  f.ledger.setPasswordHash = async (...args) => {
    await f.ledger.rebind({ username: 'Hero', newQq: '12345' })
    return write(...args)
  }
  await assert.rejects(() => f.core.changeOfficialPassword({ identity: alice, password: 'newpass6' }), /绑定关系已变更/)
  assert.equal(f.ledger.secretsOf('Hero').passwordHash, before)
})
