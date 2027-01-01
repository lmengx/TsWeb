import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import bcrypt from 'bcryptjs'
import { DimensionCenter } from '../center.js'
import { CenterCoordinator } from '../center-service.js'
import { DimensionChannels } from '../channels.js'
import { defaults, validateConfig } from '../config.js'
import { identityDefaults } from '../identity-config.js'

async function fixture(t, policy = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimension-center-'))
  let now = 1000
  const center = new DimensionCenter(dir, { now: () => now, policy: () => ({ uuidLimit: 1, ...policy }) }); await center.init()
  t.after(async () => { await center.close(); await fs.rm(dir, { recursive: true, force: true }) })
  return { center, dir, tick: () => ++now }
}
const source = (name, ID, Password = null) => ({ ID, Username: name, Password, UUID: 'old-device', Usergroup: 'member', Registered: '2020-01-02T00:00:00Z', LastAccessed: '2026-11-01T00:00:00Z', KnownIPs: '["127.0.0.1"]' })

test('password login never requests or consumes QQ approval and preserves multiline failure text', async t => {
  const { dir } = await fixture(t), notifications = []
  const policy = { ...identityDefaults(), enabled: true, unregistered: 'qq', loginMethod: 'password', passwordFailure: '密码错误\n请私聊机器人重设密码' }
  const service = { ctx: { paths: { dataOf: () => dir }, get: () => ({ notifyDimensionLogin: async value => notifications.push(value) }) }, state: { config: { identity: policy, targets: [] } } }
  const coordinator = new CenterCoordinator(service); await coordinator.init(); t.after(() => coordinator.close())
  const owner = { provider: 'onebot', subject: '12345678' }
  const account = await coordinator.center.create({ name: '密码玩家', owner, password: 'correct-secret' })
  const stale = coordinator.center.request(account.id, 'device', '')
  coordinator.center.confirm(stale.id, owner)
  assert.equal((await coordinator.begin({ name: account.name, uuid: 'device', ip: '', sessionId: 'password' })).method, 'password')
  assert.equal((await coordinator.poll({ sessionId: 'password' })).state, 'waiting')
  assert.equal(coordinator.center.consume(account.id, 'device'), true, 'password mode must leave old approval unused')
  const wrong = await coordinator.password({ sessionId: 'password', password: 'wrong-secret' })
  assert.equal(wrong.message, policy.passwordFailure)
  assert.equal(coordinator.center.sessions.size, 0)
  assert.equal((await coordinator.password({ sessionId: 'password', password: 'correct-secret' })).state, 'authenticated')
  const guest = await coordinator.begin({ name: '群内新玩家', uuid: 'new-device', ip: '', sessionId: 'guest' })
  assert.doesNotMatch(guest.message, /允许登录|确认登录/)
  const created = await coordinator.center.create({ name: '群内新玩家', owner, password: 'guest-secret' })
  assert.equal((await coordinator.poll({ sessionId: 'guest' })).state, 'waiting')
  assert.equal(coordinator.center.pending(owner).length, 0)
  assert.deepEqual(notifications, [])
  policy.loginMethod = 'qq'
  const result = await coordinator.begin({ name: created.name, uuid: 'qq-device', ip: '', sessionId: 'qq' })
  assert.equal(result.method, 'qq')
  const [pending] = coordinator.center.pending(owner)
  assert.ok(pending); assert.equal(notifications.length, 1)
  coordinator.center.confirm(pending.id, owner)
  assert.equal((await coordinator.poll({ sessionId: 'qq' })).state, 'authenticated')
})

test('single-character TShock names import, authenticate, map and survive a center restart', async t => {
  const { center, dir } = await fixture(t), hash = await bcrypt.hash('old-secret', 4)
  const rows = [source('常', 12, hash), source('李', 87, hash), source('A', 91, hash)]
  assert.deepEqual(center.previewImport(rows).map(a => a.name), ['常', '李', 'A'])
  await center.import('original', rows)
  for (const row of rows) {
    const a = await center.password(row.Username, 'old-secret')
    assert.equal(a.name, row.Username)
    assert.equal(center.snapshot('original').accounts.find(x => x.id === a.id).localId, row.ID)
    assert.equal(a.registeredAt, Date.parse(row.Registered))
    assert.deepEqual(a.knownIPs, ['127.0.0.1'])
  }
  const created = await center.create({ name: '新' }); await center.update(created.id, { name: '改' })
  const reloaded = new DimensionCenter(dir); await reloaded.init()
  assert.deepEqual(reloaded.list().map(a => a.name), ['常', '李', 'A', '改']); await reloaded.close()
})

test('invalid names are reported and skipped while compatible names import', async t => {
  const { center } = await fixture(t)
  for (const name of ['', ' ', ' 常', '常 ', '常\n', '\u0000', '常'.repeat(21)]) {
    assert.equal(center.previewImport([source(name, 1)])[0].rejected, true)
    await assert.rejects(center.create({ name }), { status: 400 })
  }
  const result = await center.import('original', [source('常', 1), source('', 2)])
  assert.deepEqual(result.results.map(a => a.result), ['skip', 'rejected'])
  assert.equal(center.list().length, 1)
  await center.import('original', [source('常'.repeat(20), 3)])
  assert.equal(center.list().length, 2)
})

test('original names preserve case, width and Unicode variants across import, credentials, ownership and restart', async t => {
  const { center, dir } = await fixture(t)
  const names = ['QAQ', 'qaq', '?', '？', '我是萌新³', '我是萌新3', '蘸豆，爽！', '蘸豆，爽!', 'é', 'e\u0301']
  const rows = await Promise.all(names.map(async (name, i) => ({ ...source(name, i + 1, await bcrypt.hash('secret-' + i, 4)), UUID: '', owners: [{ provider: 'onebot', subject: String(10000000 + i) }] })))
  assert.equal(center.previewImport(rows).length, names.length)
  await center.import('original', rows)
  for (let i = 0; i < names.length; i++) {
    const a = center.find(names[i]); assert.equal(a.name, names[i])
    assert.ok(await center.password(names[i], 'secret-' + i))
    assert.equal(await center.password(names[i], 'secret-' + ((i + 1) % names.length)), null)
    assert.equal(center.get(a.id).owners[0].subject, String(10000000 + i))
    assert.equal(center.snapshot('original').accounts.find(r => r.id === a.id).localId, i + 1)
    await center.login(a.id, { sessionId: 'session-' + i, uuid: 'device-' + i, ip: '' })
    assert.equal(center.trusted(names[i], 'device-' + i), true)
    assert.equal(center.trusted(names[i], 'device-' + ((i + 1) % names.length)), false)
  }
  assert.equal(center.find('Qaq'), undefined); assert.equal(center.sessions.size, names.length)
  assert.throws(() => center.previewImport([source('QAQ', 1), source('QAQ', 2)]), { status: 409 })
  assert.equal((await center.login(center.find('QAQ').id, { sessionId: 'duplicate', uuid: 'device-0', ip: '' })).duplicate, true)
  assert.equal(center.sessions.get(center.find('qaq').id).sessionId, 'session-1')
  await center.import('other', [source('QAQ', 100), source('qaq', 200)], { mode: 'skip' })
  assert.deepEqual(center.snapshot('other').accounts.slice(0, 2).map(r => r.localId), [100, 200])
  const reloaded = new DimensionCenter(dir); await reloaded.init()
  assert.deepEqual(reloaded.list().map(a => a.name), names); await reloaded.close()
})

test('source QQ ownership is inherited only from exact ledger names rather than legacy folded aliases', async t => {
  const { dir } = await fixture(t), rows = [source('QAQ', 1), source('qaq', 2), source('Qaq', 3)]
  const ledger = { records: { QAQ: { qq: '12345678' }, qaq: { qq: '87654321' } }, secretsOf: () => { throw Error('case-folded QQ lookup must not be used') } }
  const service = { ctx: { paths: { dataOf: () => dir }, get: () => ({ ledger }) }, state: { config: { identity: identityDefaults(), targets: [{ id: 'a', serverId: 'original', enabled: true }] } }, active() {}, assertScope() {}, audit() {}, remote: async () => ({ accounts: rows }) }
  const coordinator = new CenterCoordinator(service); await coordinator.init(); t.after(() => coordinator.close())
  const preview = await coordinator.admin('preview', { targetId: 'a' }, {})
  await coordinator.admin('import', { jobId: preview.jobId, mode: 'skip' }, {})
  assert.equal(coordinator.center.find('QAQ').owners[0].subject, '12345678')
  assert.equal(coordinator.center.find('qaq').owners[0].subject, '87654321')
  assert.deepEqual(coordinator.center.find('Qaq').owners, [])
})

test('legacy client sync payloads are preserved privately but never trusted as device UUIDs', async t => {
  const { center, dir } = await fixture(t), hash = await bcrypt.hash('old-secret', 4)
  const payload = 'bunnyloader-sync:' + JSON.stringify({ mods: [{ id: 'private-mod-id', name: 'm'.repeat(150) }], textures: 0 })
  const rows = [{ ...source('历史客户端', 2307, hash), UUID: payload }, source('正常设备', 2308)]
  const preview = center.previewImport(rows)
  assert.equal(preview[0].warning, 'uuid-anomaly'); assert.equal(preview[1].warning, undefined)
  assert.equal(JSON.stringify(preview).includes('private-mod-id'), false)
  await center.import('original', rows, { uuidChoices: { '历史客户端': 'import' } })
  const a = center.find('历史客户端')
  assert.equal(a.legacyUuid, payload); assert.deepEqual(a.uuids, [])
  assert.equal(center.trusted(a.name, payload), false)
  assert.ok(await center.password(a.name, 'old-secret'))
  assert.equal(center.get(a.id).legacyUuid, undefined)
  assert.equal(center.snapshot('original', true).accounts.find(r => r.id === a.id).legacyUuid, undefined)
  assert.equal(center.snapshot('original').accounts.find(r => r.id === a.id).localId, 2307)
  const reloaded = new DimensionCenter(dir); await reloaded.init()
  assert.equal(reloaded.find(a.name).legacyUuid, payload); await reloaded.close()
  await center.login(a.id, { sessionId: 'verified', uuid: 'real-device', ip: '' })
  assert.equal(center.trusted(a.name, 'real-device'), true)
  assert.equal(center.find(a.name).legacyUuid, payload)
  await center.import('original', [{ ...rows[0], UUID: 'replacement-device' }], { mode: 'replace' })
  assert.equal(center.find(a.name).id, a.id); assert.equal(center.find(a.name).legacyUuid, undefined)
})

test('unknown oversized UUIDs still fail with the original name and client sync records stay bounded', async t => {
  const { center } = await fixture(t)
  assert.throws(() => center.previewImport([{ ...source('未知来源', 1), UUID: 'x'.repeat(129) }]), { status: 400, message: 'UUID 数据无效：未知来源' })
  assert.throws(() => center.previewImport([{ ...source('超长握手', 2), UUID: 'bunnyloader-sync:' + 'x'.repeat(65536) }]), { status: 400 })
  const short = { ...source('空清单', 3), UUID: 'bunnyloader-sync:{"mods":[],"textures":0}' }
  assert.equal(center.previewImport([short])[0].warning, 'uuid-anomaly')
  await center.import('original', [short], { uuidChoices: { '空清单': 'import' } }); assert.deepEqual(center.find('空清单').uuids, [])
  const a = center.find('空清单')
  await assert.rejects(center.login(a.id, { sessionId: 'not-device', uuid: short.UUID, ip: '' }), { status: 400 })
  assert.throws(() => center.request(a.id, short.UUID, ''), { status: 400 })
})

test('UUID anomalies require an explicit opt-in in every conflict mode, including mapping-only', async t => {
  for (const mode of ['skip', 'replace', 'select', 'mapping']) {
    const { center } = await fixture(t)
    const payload = 'bunnyloader-sync:{"mods":[],"textures":0}'
    const rows = [{ ...source('异常设备', 10), UUID: payload }, source('正常设备', 20)]
    if (mode === 'mapping') await center.import('seed', [source('异常设备', 10), source('正常设备', 20)])
    const choices = { '异常设备': 'replace', '正常设备': 'skip' }
    const result = await center.import('original', rows, { mode, choices })
    assert.equal(result.uuidSkipped, 1); assert.equal(result.processed, 1)
    assert.equal(result.results[0].result, 'uuid-skipped')
    assert.equal(center.snapshot('original').accounts.some(a => a.name === '异常设备' && a.localId !== null), false)
    if (mode !== 'mapping') assert.equal(center.find('异常设备'), undefined)
    const accepted = await center.import('original', rows, { mode, choices, uuidChoices: { '异常设备': 'import' } })
    assert.equal(accepted.uuidSkipped, 0); assert.equal(accepted.processed, 2)
    assert.equal(center.snapshot('original').accounts.find(a => a.name === '异常设备').localId, 10)
    assert.equal(center.trusted('异常设备', payload), false)
    assert.equal(center.snapshot('original', true).accounts.some(a => a.uuids.includes(payload)), false)
  }
})

test('UUID opt-in cannot override invalid names; skipped-only imports do not write; invalid decisions stay atomic', async t => {
  const { center } = await fixture(t)
  const abnormal = { ...source('设备待选', 2), UUID: 'bunnyloader-sync:[]' }
  const result = await center.import('original', [abnormal, source('all', 3)], { uuidChoices: { all: 'import' } })
  assert.equal(result.revision, 0); assert.equal(result.uuidSkipped, 1); assert.equal(result.rejected, 1)
  assert.equal(center.list().length, 0)
  await assert.rejects(center.import('original', [source('合法玩家', 1), abnormal], { uuidChoices: { '设备待选': 'replace' } }), { status: 400 })
  assert.equal(center.list().length, 0); assert.equal(center.state.revision, 0)
  for (const value of [null, [], 'import']) await assert.rejects(center.import('original', [abnormal], { uuidChoices: value }), { status: 400 })
})

test('admin import forwards per-account UUID decisions and audits exclusions without revealing UUID contents', async t => {
  const { dir } = await fixture(t), events = [], payload = 'bunnyloader-sync:private-device-data'
  const rows = [{ ...source('不导入', 1), UUID: payload }, { ...source('选择导入', 2), UUID: payload }, source('正常账号', 3)]
  const service = { ctx: { paths: { dataOf: () => dir } }, state: { config: { identity: identityDefaults(), targets: [{ id: 'a', serverId: 'original', enabled: true }] } }, active() {}, assertScope() {}, audit: (...args) => events.push(args), remote: async () => ({ accounts: rows }) }
  const coordinator = new CenterCoordinator(service); await coordinator.init(); t.after(() => coordinator.close())
  const preview = await coordinator.admin('preview', { targetId: 'a' }, {})
  assert.equal(preview.accounts[0].warning, 'uuid-anomaly'); assert.equal(JSON.stringify(preview).includes('private-device-data'), false)
  const result = await coordinator.admin('import', { jobId: preview.jobId, mode: 'replace', uuidChoices: { '选择导入': 'import' } }, {})
  assert.equal(result.uuidSkipped, 1); assert.equal(result.processed, 2)
  assert.equal(coordinator.center.find('不导入'), undefined)
  assert.equal(coordinator.center.find('选择导入').legacyUuid, payload)
  assert.deepEqual(events, [['accounts.imported', { serverId: 'original', count: 2, rejected: 0, uuidSkipped: 1 }]])
})

test('automatic accounts have no password; first login enrolls UUID and persists original metadata', async t => {
  const { center, dir } = await fixture(t)
  const a = await center.create({ name: '玩家一', group: 'guest' })
  assert.equal(a.hasPassword, false); assert.equal('passwordHash' in a, false)
  assert.equal(await center.password(a.name, 'anything'), null)
  await center.login(a.id, { sessionId: 'one', uuid: 'first', ip: '127.0.0.1' })
  assert.equal(center.trusted(a.name, 'first'), true)
  const reloaded = new DimensionCenter(dir); await reloaded.init()
  assert.equal(reloaded.trusted(a.name, 'first'), true); assert.equal(reloaded.sessions.size, 0); await reloaded.close()
})

test('UUID limit evicts oldest enrollment, reuse does not consume another slot', async t => {
  const { center, tick } = await fixture(t, { uuidLimit: 2 }); const a = await center.create({ name: '玩家一' })
  for (const uuid of ['old', 'second', 'old', 'new']) { tick(); await center.login(a.id, { sessionId: 'same', uuid, ip: '' }) }
  assert.deepEqual(center.get(a.id).uuids.map(u => u.value), ['second', 'new'])
})

test('local IDs differ by server, never change on rename/import, and have no credential snapshot when backup is off', async t => {
  const { center } = await fixture(t); const hash = await bcrypt.hash('old-secret', 4)
  await center.import('a', [source('玩家一', 12, hash)])
  const a = center.find('玩家一'); await center.map('b', a.id, 87)
  await assert.rejects(center.map('a', a.id, 13), { status: 409 })
  await center.bind(a.id, { provider: 'onebot', subject: '12345678' })
  await center.import('a', [source('玩家一', 12, await bcrypt.hash('new-secret', 4))], { mode: 'replace' })
  assert.equal(center.find('玩家一').id, a.id); assert.equal(center.get(a.id).owners.length, 1)
  await center.update(a.id, { name: '更名玩家' })
  const record = center.snapshot('b').accounts[0]
  assert.equal(record.localId, 87); assert.equal(record.name, '更名玩家'); assert.equal(record.passwordHash, undefined); assert.equal(record.uuids, undefined)
  assert.ok(await center.password('更名玩家', 'new-secret'))
})

test('import supports skip/replace/per-account/mapping with durable revision and all-or-nothing conflicts', async t => {
  const { center } = await fixture(t); await center.import('a', [source('同名玩家', 12)])
  const first = center.find('同名玩家'), revision = center.state.revision
  await assert.rejects(center.import('b', [source('同名玩家', 87)], { expectedRevision: revision - 1 }), { status: 409 })
  await center.import('b', [{ ...source('同名玩家', 87), Usergroup: 'admin' }], { mode: 'skip' })
  assert.equal(center.find('同名玩家').group, 'member')
  await center.import('c', [source('同名玩家', 35), source('不存在玩家', 36)], { mode: 'mapping' })
  assert.equal(center.find('不存在玩家'), undefined); assert.equal(center.state.mappings.length, 3)
  await center.import('d', [{ ...source('同名玩家', 5), Usergroup: 'vip' }], { mode: 'select', choices: { 同名玩家: 'replace' } })
  assert.equal(center.find('同名玩家').group, 'vip'); assert.equal(center.find('同名玩家').id, first.id)
  const before = structuredClone(center.state)
  await assert.rejects(center.import('d', [source('新玩家', 9), source('同名玩家', 6)]), { status: 409 })
  assert.deepEqual(center.state, before)
})

test('QQ confirmations bind exact owner + UUID + request, expire and consume once', async t => {
  const { center } = await fixture(t); const a = await center.create({ name: '玩家一', owner: { provider: 'onebot', subject: '12345678' } })
  const r = center.request(a.id, 'device-A', '127.0.0.1')
  assert.equal(center.request(a.id, 'device-A', '').id, r.id)
  assert.throws(() => center.confirm(r.id, { provider: 'onebot', subject: '87654321' }), { status: 403 })
  center.confirm(r.id, { provider: 'onebot', subject: '12345678' })
  assert.equal(center.consume(a.id, 'device-B'), false); assert.equal(center.consume(a.id, 'device-A'), true); assert.equal(center.consume(a.id, 'device-A'), false)
  assert.throws(() => center.confirm(r.id, { provider: 'onebot', subject: '12345678' }), { status: 409 })
})

test('archive revisions and session/transfer fences reject delayed saves; independent archive groups stay separate', async t => {
  const { center } = await fixture(t); const a = await center.create({ name: '玩家一' })
  const login = await center.login(a.id, { sessionId: 'old', uuid: 'uuid', ip: '', targetId: 'a' })
  await center.saveArchive('shared', a.id, { sessionId: 'old', fence: login.session.fence, revision: 0, data: { inventory: ['sword'] } })
  const transfer = await center.move(a.id, 'old', 'b')
  await assert.rejects(center.saveArchive('shared', a.id, { sessionId: 'old', fence: login.session.fence, revision: 1, data: {} }), { status: 409 })
  await assert.rejects(center.saveArchive('shared', a.id, { sessionId: 'old', fence: transfer.fence, revision: 0, data: {} }), { status: 409 })
  await center.saveArchive('shared', a.id, { sessionId: 'old', fence: transfer.fence, revision: 1, data: { inventory: ['sword', 'pick'] } })
  assert.equal(center.archive('another', a.id).data, null)
  assert.equal((await center.login(a.id, { sessionId: 'new', uuid: 'new-uuid', ip: '' })).duplicate, true)
  await center.login(a.id, { sessionId: 'new', uuid: 'new-uuid', ip: '', replace: true })
  center.logout(a.id, 'old'); assert.equal(center.sessions.get(a.id).sessionId, 'new')
  await assert.rejects(center.saveArchive('shared', a.id, { sessionId: 'old', fence: transfer.fence, revision: 2, data: {} }), { status: 409 })
})

test('channels allow multiple memberships, use source affixes, deduplicate overlap/echoes, and limit unverified chat', () => {
  let now = 1000
  const policy = { ...identityDefaults(), channels: ['one', 'two'].map(id => ({ id, members: [{ targetId: 'a', prefix: '[A]', suffix: '!' }, { targetId: 'b' }, { targetId: '$mainCity' }] })), unverifiedChannels: ['one'] }
  const channels = new DimensionChannels(() => policy, { now: () => now })
  assert.equal(channels.route({ id: '1', source: 'a', name: '玩家', text: '你好' }).length, 2)
  assert.equal(channels.route({ id: '1', source: 'b', name: '玩家', text: '你好' }).length, 0)
  assert.equal(channels.route({ id: '2', source: 'a', name: '玩家', text: '/login secret' }).length, 0)
  const guest = id => channels.route({ id, source: 'a', name: '访客', text: '你好', verified: false, sessionId: 'guest' })
  assert.match(guest('3')[0].text, /^\[A\]访客（未验证）: 你好!$/)
  assert.equal(guest('4').length, 3); assert.equal(guest('5').length, 0)
  now += 60000; assert.equal(guest('6').length, 3)
  assert.equal(channels.route({ id: 'city', source: '$mainCity', name: '居民', text: '主城频道回显' }).filter(m => m.targetId === '$mainCity').length, 1)
})

test('new policies validate local Users backup separately from archive membership and main-city requirements', () => {
  const row = { id: 'a', name: 'a', command: 'a', host: '127.0.0.1', port: 7778, serverId: 'a', enabled: true, entry: true, hidden: false }
  const input = { ...defaults(), targets: [row] }
  assert.equal(validateConfig(input).targets[0].archiveGroupId, '')
  assert.equal(validateConfig({ ...input, targets: [{ ...row, allowDirect: true }] }).targets[0].backupUsers, true)
  assert.throws(() => validateConfig({ ...input, targets: [{ ...row, allowDirect: true, backupUsers: false }] }), /备份/)
  assert.throws(() => validateConfig({ ...input, identity: { ...identityDefaults(), enabled: true, unregistered: 'qq' } }), /主城/)
  const config = validateConfig({ ...input, targets: [{ ...row, archiveGroupId: 'shared', backupUsers: false }], identity: { ...identityDefaults(), archiveGroups: [{ id: 'shared', name: '互通' }] } })
  assert.equal(config.targets[0].backupUsers, false); assert.equal(config.targets[0].archiveGroupId, 'shared')
})

test('coordinator automatically registers AND logs in; a duplicate must verify before replacing', async t => {
  const { dir } = await fixture(t)
  const calls = [], policy = { ...identityDefaults(), enabled: true, mainCity: { ...identityDefaults().mainCity, enabled: true } }
  const service = { ctx: { paths: { dataOf: () => dir } }, state: { config: { identity: policy, targets: [] } }, supervisor: { rpc: async (...args) => { calls.push(args); return {} } }, remote: async () => ({ data: null }), active() {}, assertScope() {}, audit() {} }
  const coordinator = new CenterCoordinator(service); await coordinator.init(); t.after(() => coordinator.close())
  const first = await coordinator.begin({ name: '自动玩家', uuid: 'first', ip: '', sessionId: 'one' })
  assert.equal(first.state, 'authenticated'); assert.equal(coordinator.center.find('自动玩家').passwordHash, null)
  const duplicate = await coordinator.begin({ name: '自动玩家', uuid: 'first', ip: '', sessionId: 'two' })
  assert.equal(duplicate.state, 'verify'); assert.equal(duplicate.location, 'mainCity'); assert.equal(coordinator.center.sessions.get(first.account.id).sessionId, 'one')
  await coordinator.center.update(first.account.id, { password: 'real-secret' })
  assert.equal((await coordinator.password({ sessionId: 'two', password: 'real-secret' })).state, 'authenticated')
  assert.equal(coordinator.center.sessions.get(first.account.id).sessionId, 'two')
})

test('imports preserve QQ ownership and per-account mapping never registers a missing name', async t => {
  const { center } = await fixture(t)
  const owner = { provider: 'qq-official', subject: 'openid', appId: '12345' }
  await center.import('a', [{ ...source('旧绑定玩家', 12), owners: [owner] }])
  assert.deepEqual(center.get(center.find('旧绑定玩家').id).owners, [owner])
  await center.import('b', [source('仅映射玩家', 14)], { mode: 'select', choices: { 仅映射玩家: 'mapping' } })
  assert.equal(center.find('仅映射玩家'), undefined)
  const a = center.find('旧绑定玩家')
  await center.import('c', [{ ...source('旧绑定玩家', 15), owners: [{ provider: 'onebot', subject: '12345678' }] }], { mode: 'replace' })
  assert.deepEqual(center.get(a.id).owners, [owner])
})

test('disconnect during automatic registration cannot leave a late authenticated session', async t => {
  const { dir } = await fixture(t), policy = { ...identityDefaults(), enabled: true }
  const service = { ctx: { paths: { dataOf: () => dir } }, state: { config: { identity: policy, targets: [] } }, supervisor: { rpc: async () => ({}) }, active() {}, assertScope() {} }
  const coordinator = new CenterCoordinator(service); await coordinator.init(); t.after(() => coordinator.close())
  let release; const pending = new Promise(resolve => { release = resolve }), create = coordinator.center.create.bind(coordinator.center)
  coordinator.center.create = async data => { await pending; return create(data) }
  const login = coordinator.dispatch('begin', { name: '迟到玩家', uuid: 'device', ip: '', sessionId: 'gone' })
  const rejected = assert.rejects(login, { status: 409 })
  const departing = coordinator.dispatch('depart', { sessionId: 'gone' })
  release(); await rejected; await departing
  assert.equal(coordinator.center.sessions.size, 0); assert.equal(coordinator.attempts.size, 0)
})

test('moderation devices are scoped by server and mapping, independent of backup and refreshed after revocation', async t => {
  const { dir } = await fixture(t)
  const identity = { ...identityDefaults(), enabled: true, uuidLimit: 2 }
  const targets = ['a', 'b'].map(id => ({ id, serverId: 'server-' + id, enabled: true, backupUsers: id === 'b' }))
  const service = { ctx: { paths: { dataOf: () => dir } }, state: { config: { identity, targets } } }
  const c = new CenterCoordinator(service)
  await c.init()
  t.after(() => c.close())
  const a = await c.center.create({ name: 'Alice', password: 'fixture-secret' })
  const b = await c.center.create({ name: 'Bob' })
  await c.center.map('server-a', a.id, 17)
  await c.center.map('server-b', b.id, 17)
  const login = uuid => c.center.login(a.id, { sessionId: 'local', uuid, ip: '' })
  await login('first')
  await login('second')
  const get = (target, localIds) => c.machine(target, { action: 'account-devices', localIds, serverId: 'server-b' })
  assert.deepEqual(await get('a', [17]), { devices: [{ localId: 17, name: 'Alice', uuids: ['first', 'second'] }] })
  assert.deepEqual(await get('b', null), { devices: [{ localId: 17, name: 'Bob', uuids: [] }] })
  assert.deepEqual(await get('a', [9]), { devices: [] })
  assert.deepEqual(await get('a', []), { devices: [] })
  assert.equal((await c.machine('a', { action: 'snapshot' })).accounts[0].uuids, undefined)
  await login('third')
  assert.deepEqual((await get('a', null)).devices[0].uuids, ['second', 'third'])
  for (const invalid of [undefined, '17', [-1], [0], [1.5], Array(1001).fill(1)])
    await assert.rejects(get('a', invalid), { status: 400 })
  await assert.rejects(get('unpaired', null))
})

test('direct claims evict proxy city sessions and are serialized per central account', async t => {
  const { dir } = await fixture(t), policy = { ...identityDefaults(), enabled: true, mainCity: { ...identityDefaults().mainCity, enabled: true } }, kicks = []
  const service = { ctx: { paths: { dataOf: () => dir } }, state: { config: { identity: policy, targets: [{ id: 'a', serverId: 'server-a', enabled: true, allowDirect: true, backupUsers: true }] } }, remote: async () => ({ data: null }), supervisor: { rpc: async (name, body) => { kicks.push({ name, body }); return {} } } }
  const coordinator = new CenterCoordinator(service); await coordinator.init(); t.after(() => coordinator.close())
  const first = await coordinator.begin({ name: '互斥玩家', uuid: 'proxy-device', ip: '', sessionId: 'proxy' })
  await assert.rejects(coordinator.machine('a', { action: 'direct', accountId: first.account.id, sessionId: 'stale', uuid: 'revoked', authMode: 'uuid', ip: '' }), { status: 403 })
  await coordinator.machine('a', { action: 'direct', accountId: first.account.id, sessionId: 'direct', uuid: 'proxy-device', authMode: 'uuid', ip: '' })
  assert.equal(coordinator.center.sessions.get(first.account.id).sessionId, 'direct')
  assert.ok(kicks.some(k => k.name === 'kick' && k.body.sessionId === 'proxy'))
  await coordinator.machine('a', { action: 'logout', accountId: first.account.id, sessionId: 'proxy' })
  assert.equal(coordinator.center.sessions.get(first.account.id).sessionId, 'direct')
})

test('direct leases renew only for the matching target, session and fence; expired heartbeats cannot revive them', async t => {
  const { dir } = await fixture(t), policy = { ...identityDefaults(), enabled: true }
  const targets = ['a', 'b'].map(id => ({ id, serverId: `server-${id}`, enabled: true, allowDirect: true, backupUsers: true }))
  const service = { ctx: { paths: { dataOf: () => dir } }, state: { config: { identity: policy, targets } }, remote: async () => ({ data: null }), supervisor: { rpc: async () => ({}) } }
  const coordinator = new CenterCoordinator(service); await coordinator.init(); t.after(() => coordinator.close())
  let now = 1000; coordinator.center.now = () => now
  const a = await coordinator.center.create({ name: '直连心跳玩家' })
  await coordinator.center.login(a.id, { sessionId: 'initial', uuid: 'device', ip: '' })
  coordinator.center.logout(a.id, 'initial')
  const claim = { action: 'direct', accountId: a.id, sessionId: 'direct', uuid: 'device', authMode: 'uuid', ip: '' }
  const first = await coordinator.machine('a', claim)
  const live = { accountId: a.id, sessionId: 'direct', fence: first.session.fence }
  now += 30000
  await coordinator.machine('b', { action: 'snapshot', sessions: [live] })
  await coordinator.machine('a', { action: 'snapshot', sessions: [{ ...live, fence: live.fence + 1 }, { ...live, sessionId: 'other' }] })
  assert.equal(coordinator.center.sessions.get(a.id).seenAt, 1000)
  assert.equal((await coordinator.machine('a', { action: 'snapshot', sessions: [live] })).directSessions.length, 1)
  assert.equal(coordinator.center.sessions.get(a.id).seenAt, now)
  now += 45001
  assert.deepEqual((await coordinator.machine('a', { action: 'snapshot', sessions: [live] })).directSessions, [])
  assert.equal(coordinator.center.sessions.has(a.id), false)
  const next = await coordinator.machine('a', claim)
  assert.ok(next.session.fence > first.session.fence)
  await coordinator.machine('a', { action: 'snapshot', sessions: [live] })
  assert.equal(coordinator.center.sessions.get(a.id).fence, next.session.fence)
})
