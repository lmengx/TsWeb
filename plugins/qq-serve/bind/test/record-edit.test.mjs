import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Ledger } from '../ledger.js'

const identity = { provider: 'qq-official', appId: '123', subject: 'ORIGINAL_OPENID' }
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'qq-record-edit-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const ledger = new Ledger({ file: path.join(dir, 'bindings.json') })
  await ledger.load()
  await ledger.bind({ username: 'Original', identity, passwordHash: 'private-hash', uuid: 'abcd-1234', source: 'test' })
  await ledger.enrichOfficialIdentity({ identity, qq: '123456', nickname: '旧昵称' })
  await ledger.bind({ username: 'Other', qq: '654321', passwordHash: 'other-hash' })
  const edit = changes => ledger.editRecord({ username: 'Original', revision: ledger.adminRecord('Original').revision, changes })
  return { ledger, edit }
}

test('admin projection exposes editable metadata and revision but never password hashes', async t => {
  const { ledger } = await fixture(t)
  const row = ledger.adminRecord('original')
  assert.equal(row.username, 'Original'); assert.equal(row.nickname, '旧昵称')
  assert.equal(row.hasPasswordHash, true); assert.equal(row.uuid, 'abcd-1234')
  assert.equal(row.appId, '123'); assert.equal(row.openId, 'ORIGINAL_OPENID')
  assert.match(row.revision, /^[a-f0-9]{64}$/)
  assert.equal(JSON.stringify(row).includes('private-hash'), false)
  assert.equal(Object.hasOwn(row, 'passwordHash'), false)
})

test('clear QQ independently, retain official identity, hash and unrelated rows', async t => {
  const { ledger, edit } = await fixture(t)
  const other = ledger.secretsOf('Other')
  await edit({ qq: '' })
  assert.equal(ledger.getByQq('123456'), null)
  assert.equal(ledger.getByIdentity(identity).qq, '')
  assert.equal(ledger.secretsOf('Original').passwordHash, 'private-hash')
  assert.deepEqual(ledger.secretsOf('Other'), other)
  assert.equal(ledger.list({ status: 'official' }).total, 1)
})

test('clear either identity column separately; incomplete identity never authenticates and survives reload', async t => {
  const { ledger, edit } = await fixture(t)
  await edit({ openId: '' })
  assert.equal(ledger.getByIdentity(identity), null)
  assert.equal(ledger.getByUsername('Original').identity, undefined)
  assert.equal(ledger.adminRecord('Original').appId, '123')
  const reload = new Ledger({ file: ledger.file }); await reload.load()
  assert.equal(reload.adminRecord('Original').appId, '123')
  assert.equal(reload.adminRecord('Original').openId, '')
  assert.equal(reload.getByIdentity(identity), null)
  await edit({ openId: identity.subject, appId: '' })
  assert.equal(ledger.getByIdentity(identity), null)
  assert.equal(ledger.adminRecord('Original').openId, identity.subject)
  await edit({ appId: '123' })
  assert.equal(ledger.getByIdentity(identity).username, 'Original')
})

test('clear every optional column and preserve explicit empty values across disk reload', async t => {
  const { ledger, edit } = await fixture(t)
  const changes = Object.fromEntries(['qq', 'nickname', 'appId', 'openId', 'uuid', 'source', 'boundAt', 'updatedAt', 'passwordHash'].map(key => [key, '']))
  await edit(changes)
  const reload = new Ledger({ file: ledger.file }); await reload.load()
  const row = reload.adminRecord('Original')
  for (const key of Object.keys(changes).filter(key => key !== 'passwordHash')) assert.equal(row[key], '', key)
  assert.equal(row.hasPasswordHash, false)
  assert.equal(reload.size, 2); assert.equal(reload.list({ status: 'empty' }).total, 1)
  assert.equal(reload.getByIdentity(identity), null)
  const saved = JSON.parse(await readFile(ledger.file, 'utf8')).records.Original
  assert.equal(saved.boundAt, null); assert.equal(saved.updatedAt, null); assert.equal(saved.qqNickname, '')
})

test('edit all fields and rename the ledger key without mutating the other record', async t => {
  const { ledger, edit } = await fixture(t)
  const changes = { username: 'Renamed', qq: '123457', nickname: '新昵称', appId: '456', openId: 'NEW_OPENID',
    uuid: 'ff-1234', source: 'manual', passwordHash: 'replacement-hash', boundAt: '2026-10-27T12:00:00+08:00', updatedAt: '2026-10-27T05:00:00Z' }
  await edit(changes)
  assert.equal(ledger.getByUsername('Original'), null)
  assert.equal(ledger.getByQq('123457').username, 'Renamed')
  const row = ledger.adminRecord('renamed')
  for (const [key, value] of Object.entries(changes)) if (key !== 'passwordHash') assert.equal(row[key], value, key)
  assert.equal(ledger.secretsOf('Renamed').passwordHash, 'replacement-hash')
  assert.equal(ledger.secretsOf('Other').passwordHash, 'other-hash')
})

test('duplicate name, QQ and official identity reject atomically', async t => {
  const { ledger, edit } = await fixture(t)
  const secondIdentity = { provider: 'qq-official', appId: '456', subject: 'SECOND_OPENID' }
  await ledger.bind({ username: 'OfficialOther', identity: secondIdentity })
  const before = ledger.snapshot()
  for (const changes of [{ username: 'OTHER' }, { qq: '654321' }, { appId: '456', openId: 'SECOND_OPENID' }])
    await assert.rejects(edit(changes), error => error.status === 409)
  assert.deepEqual(ledger.snapshot(), before)
})

test('stale revisions and invalid fields are rejected without overwriting new data', async t => {
  const { ledger, edit } = await fixture(t)
  const revision = ledger.adminRecord('Original').revision
  await edit({ nickname: '新值' })
  await assert.rejects(ledger.editRecord({ username: 'Original', revision, changes: { qq: '' } }), error => error.status === 409)
  for (const changes of [{ username: '' }, { qq: 'bad' }, { appId: 'bad' }, { openId: 'a b' }, { uuid: 'invalid!' },
    { source: 'a'.repeat(129) }, { updatedAt: 'yesterday' }, { boundAt: '2026-20-90T00:00:00Z' }, { passwordHash: 'x'.repeat(129) }, { nickname: {} }, { unexpected: '' }])
    await assert.rejects(edit(changes), error => error.status === 400)
  assert.equal(ledger.adminRecord('Original').nickname, '新值')
  assert.equal(ledger.getByQq('123456').username, 'Original')
})

test('failed persistence rolls back rename and field values', async t => {
  const { ledger, edit } = await fixture(t)
  const before = ledger.snapshot(), revision = ledger.adminRecord('Original').revision
  ledger.save = async () => { throw new Error('disk failure') }
  await assert.rejects(edit({ username: 'FailedRename', qq: '' }), /disk failure/)
  assert.deepEqual(ledger.snapshot(), before)
  assert.equal(ledger.adminRecord('Original').revision, revision)
  assert.equal(ledger.getByUsername('FailedRename'), null)
})
