import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { GroupService, GROUP_PREVIEW_TTL_MS, GROUP_POLL_MS } from '../groups.js'
import { GroupMappingStore } from '../bind/identity/group-map.js'
import { CorrespondenceEngine } from '../bind/identity/correspond.js'

async function fixture(t, initial = 'hybrid') {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'qq-groups-'))
  let mode = initial, appId = '123', now = 10000, adapter
  const groups = new GroupService({ dataDir, getMode: () => mode, getAppId: () => appId, getOnebot: () => adapter, now: () => now })
  await groups.load()
  const mapping = new GroupMappingStore({ file: path.join(dataDir, 'group-map.json'), now: () => now })
  const engine = new CorrespondenceEngine({ mapping, memoize: true, now: () => now })
  groups.attachIdentity(engine, mapping)
  t.after(async () => { await mapping.flush(); await groups.dispose(); await rm(dataDir, { recursive: true, force: true }) })
  return { groups, dataDir, mapping, engine, mode: value => { mode = value }, app: value => { appId = value },
    clock: value => { now = value }, adapter: value => { adapter = value } }
}
const event = (id, content = `消息-${id}`, group = 1234567) => ({ post_type: 'message', message_type: 'group', group_id: group,
  self_id: 55555, user_id: 10001, message_id: id, message: [{ type: 'text', data: { text: content } }] })
const read = (id, content = `消息-${id}`) => ({ scene: 'group', sceneKey: 'OPENID', subject: 'MEMBER', messageId: `official-${id}`,
  receivedAt: 10000, content: { text: content, attachmentCount: 0 } })

test('new groups default disabled; enabled numeric flags persist and work in both numeric modes', async t => {
  const f = await fixture(t), { groups } = f
  groups.observeNumeric(event(1)); assert.equal(groups.allowsNumeric('1234567'), false)
  await groups.setEnabled({ mode: 'hybrid', id: '1234567', enabled: true })
  f.mode('onebot'); assert.equal(groups.allowsNumeric('1234567'), true)
  const saved = JSON.parse(await readFile(groups.file, 'utf8'))
  assert.equal(saved.numeric[0].enabled, true)
  const reload = new GroupService({ dataDir: f.dataDir, getMode: () => 'onebot', getAppId: () => '123', getOnebot: () => null })
  await reload.load(); assert.equal(reload.allowsNumeric('1234567'), true)
  await reload.dispose()
})

test('official groups are application scoped and previews expire without being written to disk', async t => {
  const f = await fixture(t, 'official'), { groups } = f
  groups.observeOfficial('OPENID', { content: '只存在内存的消息', author: '群主昵称', role: 'owner' })
  groups.updateOfficialInfo('OPENID', '123', { group_name: '目标群', group_member_num: 8 })
  assert.equal(groups.allowsOfficial('OPENID'), false)
  await groups.setEnabled({ mode: 'official', id: 'OPENID', enabled: true })
  assert.equal(groups.allowsOfficial('OPENID'), true)
  assert.equal(groups.snapshot().pollMs, 2000)
  assert.equal(GROUP_POLL_MS, 2000)
  assert.equal(groups.snapshot().groups[0].owner, '群主昵称')
  assert.equal((await readFile(groups.file, 'utf8')).includes('只存在内存的消息'), false)
  f.app('456'); assert.equal(groups.snapshot().groups.length, 0); assert.equal(groups.allowsOfficial('OPENID', '123'), false)
  f.app('123'); f.clock(10000 + GROUP_PREVIEW_TTL_MS)
  assert.equal(groups.snapshot().groups[0].preview, null)
  groups.observeOfficial('OPENID', { content: '<@!bot> /改密码 secret-password' })
  assert.equal(groups.snapshot().groups[0].preview.text, '/改密码 [已隐藏]')
  for (const command of ['改密码', '修改密码']) {
    groups.observeOfficial('OPENID', { content: `<@!bot> /${command}secret-password` })
    assert.equal(groups.snapshot().groups[0].preview.text, `/${command} [已隐藏]`)
  }
})

test('authorization rejects unknown, departed, invalid and stale-mode requests and rolls back failed writes', async t => {
  const { groups, mode } = await fixture(t, 'official')
  await assert.rejects(groups.setEnabled({ mode: 'official', id: 'UNKNOWN', enabled: true }), { status: 404 })
  groups.observeOfficial('OPENID', { joined: false })
  await assert.rejects(groups.setEnabled({ mode: 'official', id: 'OPENID', enabled: true }), { status: 409 })
  groups.observeOfficial('OPENID', { joined: true })
  await assert.rejects(groups.setEnabled({ mode: 'official', id: 'OPENID', enabled: 'true' }), { status: 400 })
  mode('hybrid'); await assert.rejects(groups.setEnabled({ mode: 'official', id: 'OPENID', enabled: true }), { status: 409 })
  groups.observeNumeric(event(1)); const write = groups.write
  groups.write = async () => { throw new Error('disk full') }
  await assert.rejects(groups.setEnabled({ mode: 'hybrid', id: '1234567', enabled: true }), { status: 500 })
  assert.equal(groups.allowsNumeric('1234567'), false); groups.write = write
})

test('OneBot group refresh merges names and flags; leave/rejoin requires new authorization', async t => {
  const f = await fixture(t), { groups } = f
  let rows = [{ group_id: 1234567, group_name: '群一', member_count: 3 }]
  f.adapter({ config: { enabled: true, endpoint: 'http://offline', botQq: '55555' }, events: { generation: 1 },
    client: () => ({ getGroupList: async () => rows }) })
  await groups.refreshNumeric({ force: true })
  await groups.setEnabled({ mode: 'hybrid', id: '1234567', enabled: true })
  rows[0].group_name = '新群名'; await groups.refreshNumeric({ force: true })
  assert.equal(groups.snapshot().groups[0].name, '新群名'); assert.equal(groups.allowsNumeric('1234567'), true)
  groups.observeNumericMembership({ post_type: 'notice', notice_type: 'group_decrease', user_id: 55555, group_id: 1234567 }, '55555')
  assert.equal(groups.allowsNumeric('1234567'), false)
  groups.observeNumeric(event(2)); assert.equal(groups.snapshot().groups[0].joined, true)
  assert.equal(groups.allowsNumeric('1234567'), false)
  rows = []; await groups.refreshNumeric({ force: true }); assert.equal(groups.snapshot().groups[0].joined, false)
})

test('failed authorization writes cannot restore access revoked by a concurrent leave and rejoin', async t => {
  for (const mode of ['onebot', 'official']) {
    const { groups } = await fixture(t, mode)
    const id = mode === 'official' ? 'OPENID' : '1234567'
    if (mode === 'official') groups.observeOfficial(id)
    else groups.observeNumeric(event(1))
    await groups.setEnabled({ mode, id, enabled: true })
    const write = groups.write
    let started, rejectWrite
    const writing = new Promise(resolve => { started = resolve })
    groups.write = () => new Promise((resolve, reject) => { rejectWrite = reject; started() })
    const pending = assert.rejects(groups.setEnabled({ mode, id, enabled: false }), { status: 500 })
    await writing
    if (mode === 'official') {
      groups.observeOfficial(id, { joined: false })
      groups.observeOfficial(id, { joined: true, content: '重新入群' })
    } else {
      groups.observeNumericMembership({ post_type: 'notice', notice_type: 'group_decrease', user_id: 55555, group_id: 1234567 }, '55555')
      groups.observeNumeric(event(2))
    }
    groups.write = write
    rejectWrite(new Error('disk full'))
    await pending
    assert.equal(mode === 'official' ? groups.allowsOfficial(id) : groups.allowsNumeric(id), false, mode)
    await groups.write()
    const saved = JSON.parse(await readFile(groups.file, 'utf8'))
    assert.equal(saved[mode === 'official' ? 'official' : 'numeric'][0].enabled, false)
  }
})

test('stale OneBot success or failure cannot update the next adapter generation', async t => {
  const f = await fixture(t), { groups } = f
  let finish, reject
  const adapter = { config: { enabled: true, endpoint: 'http://old', botQq: '55555' }, events: { generation: 1 },
    client: () => ({ getGroupList: () => new Promise((yes, no) => { finish = yes; reject = no }) }) }
  f.adapter(adapter)
  const first = groups.refreshNumeric({ force: true }); adapter.events.generation++
  finish([{ group_id: 1234567 }]); await first
  assert.equal(groups.snapshot().groups.length, 0)
  const second = groups.refreshNumeric({ force: true }); adapter.events.generation++; reject(new Error('old connection failed')); await second
  assert.equal(groups.snapshot().syncError, '')
})

test('enable-before-mapping becomes active after five unique matches, both event arrival orders work', async t => {
  const f = await fixture(t), { groups, engine, mapping } = f
  groups.observeNumeric(event(1)); await groups.setEnabled({ mode: 'hybrid', id: '1234567', enabled: true })
  for (let i = 1; i <= 5; i++) {
    const incoming = read(i)
    let result
    if (i % 2) { engine.observeOneBot(event(i)); result = await engine.waitForMatch(incoming) }
    else { const pending = engine.waitForMatch(incoming); engine.observeOneBot(event(i)); result = await pending }
    assert.equal(result.status, 'matched')
    // 业务身份判断复用观测，不会重复累计群映射确认。
    assert.equal(engine.match(incoming).evidence.confirmations, i)
    assert.equal(engine.observeOneBot(event(i)), null)
    assert.equal(groups.allowsOfficial('OPENID'), i === 5)
  }
  await mapping.flush(); assert.equal(mapping.isConfirmed('OPENID'), true)
  await groups.setEnabled({ mode: 'hybrid', id: '1234567', enabled: false })
  assert.equal(groups.allowsOfficial('OPENID'), false)
})

test('deletion clears candidates, old buffers and in-flight waits; fresh evidence can learn again', async t => {
  const { groups, engine, mapping } = await fixture(t)
  for (let i = 1; i <= 5; i++) { engine.observeOneBot(event(i)); engine.match(read(i)) }
  engine.observeOneBot(event(90, '缓存消息'))
  const waiting = engine.waitForMatch(read(91, '尚未到达'), { timeoutMs: 1000 })
  await groups.deleteMappings({ id: 'OPENID' })
  assert.equal((await waiting).status, 'pending')
  assert.equal(groups.snapshot().mappings.length, 0); assert.equal(mapping.isConfirmed('OPENID'), false)
  assert.equal(engine.match(read(90, '缓存消息')).status, 'pending')
  assert.equal(engine.observeOneBot(event(1)), null)
  for (let i = 101; i <= 105; i++) { engine.observeOneBot(event(i)); engine.match(read(i)) }
  assert.equal(mapping.isConfirmed('OPENID'), true)
  await groups.deleteMappings({ all: true }); assert.deepEqual(groups.snapshot().mappings, [])
  assert.deepEqual(JSON.parse(await readFile(mapping.file, 'utf8')).groups, {})
})

test('corrupted own data is preserved and unrelated old configuration is never imported', async t => {
  const { groups, dataDir } = await fixture(t)
  await writeFile(path.join(dataDir, 'old-groups.json'), JSON.stringify({ enabled: ['1234567'] }))
  await groups.load(); assert.equal(groups.snapshot().groups.length, 0)
  await writeFile(groups.file, '{broken')
  await assert.rejects(groups.load(), /已保留原文件/)
  assert.equal(await readFile(groups.file, 'utf8'), '{broken')
})
