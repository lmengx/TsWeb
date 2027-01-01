import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DimensionCenter } from '../center.js'
import { CenterCoordinator } from '../center-service.js'
import { identityDefaults } from '../identity-config.js'

const badName = '1.\u00A0荒漠灾虫\n\u200B\n2.\u00A0菌生蟹\n\u200B\n3'
const source = (Username, ID) => ({ Username, ID, UUID: 'device', Usergroup: 'default', Password: null })
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimension-policy-'))
  const service = { ctx: { paths: { dataOf: () => dir } }, state: { config: { identity: { ...identityDefaults(), enabled: true }, targets: [{ id: 'world', serverId: 'original', enabled: true, allowDirect: true, backupUsers: true }] } }, active() {}, assertScope() {}, audit() {}, remote: async () => ({ accounts: [] }) }
  const coordinator = new CenterCoordinator(service); await coordinator.init()
  t.after(async () => { await coordinator.close(); await fs.rm(dir, { recursive: true, force: true }) })
  return { dir, coordinator, center: coordinator.center, service }
}

test('only a lone star is rejected; names containing stars retain exact identity during registration, rename and import', async t => {
  const { center } = await fixture(t)
  const names = ['玩*家', '*玩家', '玩家*', '**', 'Ciallo～(∠*ω< )⌒☆']
  for (const name of names) {
    const account = await center.create({ name })
    assert.equal(center.get(account.id).name, name)
    await center.update(account.id, { name: name + '2' })
    assert.equal(center.get(account.id).name, name + '2')
  }
  const rows = [source('*', 100), ...names.map((name, i) => source(name, i + 101))]
  const preview = center.previewImport(rows)
  assert.equal(preview[0].rejected, true)
  assert.match(preview[0].reason, /玩家名不能使用 \*/)
  assert.ok(preview.slice(1).every(a => !a.rejected))
  const result = await center.import('original', rows)
  assert.equal(result.rejected, 1)
  assert.equal(result.processed, names.length)
  assert.deepEqual(center.snapshot('original').accounts.filter(a => a.localId !== null).map(a => a.name), names)
})

test('mixed migration skips rejected names in every mode and preserves exact identity, owners and local mappings on restart', async t => {
  const { center, dir } = await fixture(t)
  const existing = await center.create({ name: 'QAQ', owner: { provider: 'onebot', subject: '12345678' } })
  const rows = [source('QAQ', 11), source(badName, 3394), source('qaq', 12), source('SERVER', 13)]
  const untouched = structuredClone(rows), preview = center.previewImport(rows)
  assert.equal(preview[1].rejected, true)
  assert.match(preview[1].displayName, /\\u000A\\u200B/)
  assert.doesNotMatch(preview[1].displayName, /[\n\r\u200B]/u)
  for (const mode of ['skip', 'replace', 'select', 'mapping']) {
    const result = await center.import('original', rows, { mode, choices: { QAQ: 'replace', qaq: 'skip', [badName]: 'replace', SERVER: 'replace' } })
    assert.equal(result.rejected, 2); assert.equal(result.processed, 2)
    assert.deepEqual(result.results.map(r => r.result === 'rejected'), [false, true, false, true])
    assert.equal(center.get(existing.id).owners[0].subject, '12345678')
    assert.equal(center.find('QAQ').id, existing.id)
    assert.equal(center.find(badName), undefined); assert.equal(center.find('SERVER'), undefined)
    assert.deepEqual(center.snapshot('original').accounts.map(a => a.localId), [11, 12])
  }
  assert.deepEqual(rows, untouched)
  const loaded = new DimensionCenter(dir); await loaded.init(); t.after(() => loaded.close())
  assert.deepEqual(loaded.list().map(a => a.name), ['QAQ', 'qaq'])
  assert.deepEqual(loaded.state.mappings, center.state.mappings)
})

test('all-rejected imports do not write; corruption and ID conflicts in valid records remain atomic', async t => {
  const { center, dir } = await fixture(t)
  const result = await center.import('original', [source('all', 1), source(badName, 3394)], { mode: 'select' })
  assert.equal(result.revision, 0); assert.equal(result.rejected, 2)
  await assert.rejects(fs.stat(path.join(dir, 'accounts.json')), { code: 'ENOENT' })
  await assert.rejects(center.import('original', [source('常', 1), source(badName, 3394), { ...source('李', 2), Password: 'broken-hash' }]), { status: 400 })
  await assert.rejects(center.import('original', [source('常', 1), source(badName, 3394), source('李', 1)]), { status: 409 })
  assert.equal(center.state.revision, 0); assert.equal(center.list().length, 0)
  await center.create({ name: '新' })
  await assert.rejects(center.import('original', [source('常', 1), source(badName, 3394)], { expectedRevision: 0 }), { status: 409 })
  assert.equal(center.list().length, 1)
})

test('registration, rename and each unregistered admission mode deny unsafe names before guest sessions', async t => {
  const { center, coordinator, service } = await fixture(t)
  const account = await center.create({ name: '安全玩家' })
  let flushed = 0; coordinator.flush = async () => { flushed++ }
  center.sessions.set(account.id, { sessionId: 'existing' })
  for (const name of ['*', 'all', 'HELP', 'Me', 'server', badName, '玩\u2028家', '玩\u202E家']) {
    await assert.rejects(center.create({ name }), /用户名被拒绝/)
    await assert.rejects(coordinator.admin('update', { id: account.id, name }, {}), /用户名被拒绝/)
    for (const mode of ['auto', 'qq', 'kick']) {
      service.state.config.identity.unregistered = mode
      const result = await coordinator.begin({ name, uuid: 'device', sessionId: 'bad', ip: '' })
      assert.equal(result.state, 'kick'); assert.match(result.message, /用户名被拒绝/)
      assert.equal(coordinator.attempts.size, 0)
    }
  }
  assert.equal(flushed, 0); assert.equal(center.sessions.get(account.id).sessionId, 'existing')
  assert.equal(center.get(account.id).name, '安全玩家')
})

test('historical reserved accounts load safely but cannot authenticate until renamed', async t => {
  const { center, coordinator, service } = await fixture(t)
  const account = await center.create({ name: '合法名字' })
  const snapshot = structuredClone(center.state); snapshot.accounts[0].name = 'server'
  snapshot.accounts[0].uuids = [{ value: 'device', enrolledAt: 1 }]
  await center.commit(snapshot)
  const reloaded = new DimensionCenter(path.dirname(center.file)); await reloaded.init(); t.after(() => reloaded.close())
  assert.equal(reloaded.get(account.id).name, 'server')
  assert.equal(center.trusted('server', 'device'), false)
  await assert.rejects(center.password('server', 'secret'), /用户名被拒绝/)
  await assert.rejects(center.login(account.id, { sessionId: 'new', uuid: 'device', ip: '' }), /用户名被拒绝/)
  let flushed = 0; coordinator.flush = async () => { flushed++ }
  center.sessions.set(account.id, { sessionId: 'old', kind: 'proxy' })
  await assert.rejects(coordinator.machine('world', { action: 'direct', accountId: account.id, sessionId: 'new', uuid: 'device', ip: '', authMode: 'uuid' }), /用户名被拒绝/)
  assert.equal(flushed, 0)
  await center.update(account.id, { name: '已改名' })
  assert.equal(center.trusted('已改名', 'device'), true)
})

test('coordinator preview retains rejected reasons and imports only valid source rows with correct audit counts', async t => {
  const { coordinator, center, service } = await fixture(t)
  service.remote = async () => ({ accounts: [source('正常玩家', 12), source(badName, 3394)] })
  const events = []; service.audit = (...args) => events.push(args)
  const preview = await coordinator.admin('preview', { targetId: 'world' }, {})
  assert.equal(preview.accounts[1].rejected, true)
  const result = await coordinator.admin('import', { jobId: preview.jobId, mode: 'replace' }, {})
  assert.equal(result.rejected, 1); assert.equal(result.processed, 1)
  assert.deepEqual(events, [['accounts.imported', { serverId: 'original', count: 1, rejected: 1, uuidSkipped: 0 }]])
  assert.equal(center.find('正常玩家').name, '正常玩家')
  await assert.rejects(coordinator.admin('import', { jobId: preview.jobId, mode: 'skip' }, {}), { status: 409 })
})
