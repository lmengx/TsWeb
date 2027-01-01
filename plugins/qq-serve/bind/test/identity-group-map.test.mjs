/**
 * 群对应落盘测试：连续 5 条一致才确认并写文件
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { GroupMappingStore, REQUIRED_CONFIRMATIONS } from '../identity/group-map.js'
import { CorrespondenceEngine, MATCH } from '../identity/correspond.js'

const OPENID = 'ABCDEF00ABCDEF00ABCDEF0000000001'
const GROUP_A = '9000000002'
const GROUP_B = '900000003'

function onebotEvent({ qq = 10001, text = '获取qq号', messageId = 1, groupId = GROUP_A } = {}) {
  return {
    post_type: 'message',
    message_type: 'group',
    self_id: 9000000004,
    user_id: qq,
    group_id: Number(groupId),
    message_id: messageId,
    time: 1793000000,
    raw_message: text,
    message: [{ type: 'text', data: { text } }],
    sender: { user_id: qq, nickname: '阿强', role: 'member' },
  }
}

function officialRead({ text = '获取qq号', messageId = 'R', receivedAt = 1000 } = {}) {
  return { scene: 'group', sceneKey: OPENID, messageId, receivedAt, content: { text, attachmentCount: 0 } }
}

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'tsweb-groupmap-'))
  return { dir, file: join(dir, 'group-map.json'), cleanup: () => rm(dir, { recursive: true, force: true }) }
}

test('前 4 条一致只累计不落盘，第 5 条才确认并写文件', async () => {
  const { file, cleanup } = await fixture()
  try {
    let clock = 1000
    const store = new GroupMappingStore({ file, now: () => clock })
    await store.load()
    const engine = new CorrespondenceEngine({ mapping: store, now: () => clock })

    for (let i = 1; i <= 4; i += 1) {
      engine.observeOneBot(onebotEvent({ messageId: i }))
      const result = engine.match(officialRead({ messageId: `R${i}` }))
      assert.equal(result.status, MATCH.MATCHED)
      assert.equal(result.evidence.groupConfirmed, false)
      assert.equal(result.evidence.confirmations, i)
      // 未确认：文件不应存在
      await assert.rejects(readFile(file, 'utf8'), /ENOENT/)
      clock += 10
    }

    engine.observeOneBot(onebotEvent({ messageId: 5 }))
    const fifth = engine.match(officialRead({ messageId: 'R5' }))
    assert.equal(fifth.evidence.groupConfirmed, true)
    assert.equal(fifth.evidence.confirmations, REQUIRED_CONFIRMATIONS)
    await store.flush()

    // 已确认：文件落盘，且重启后可读回
    const doc = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(doc.groups[OPENID].groupId, GROUP_A)
    assert.equal(doc.groups[OPENID].confirmations, REQUIRED_CONFIRMATIONS)

    const reloaded = new GroupMappingStore({ file })
    await reloaded.load()
    assert.equal(reloaded.groupOf(OPENID), GROUP_A)
    assert.equal(reloaded.isConfirmed(OPENID), true)
  } finally {
    await cleanup()
  }
})

test('中途出现不同群则从头计数（不能靠东一条西一条凑满 5 条）', async () => {
  const { file, cleanup } = await fixture()
  try {
    const store = new GroupMappingStore({ file })
    await store.load()
    for (let i = 0; i < 3; i += 1) store.observe(OPENID, GROUP_A)
    assert.equal(store.groupOf(OPENID), GROUP_A)
    // 第 4 条指向另一个群 → 重置为 1
    const reset = store.observe(OPENID, GROUP_B)
    assert.equal(reset.confirmations, 1)
    assert.equal(reset.confirmed, false)
    assert.equal(store.groupOf(OPENID), GROUP_B)
    // 再累计 4 条也只到 5 才确认（当前 1 + 4 = 5）
    for (let i = 0; i < 3; i += 1) store.observe(OPENID, GROUP_B)
    assert.equal(store.isConfirmed(OPENID), false)
    store.observe(OPENID, GROUP_B)
    assert.equal(store.isConfirmed(OPENID), true)
    await store.flush()
    const doc = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(doc.groups[OPENID].groupId, GROUP_B, '落盘的是最终一致的那个群')
  } finally {
    await cleanup()
  }
})

test('已确认的群对应在引擎里直接生效（不再全群搜索）', async () => {
  const { file, cleanup } = await fixture()
  try {
    const store = new GroupMappingStore({ file })
    await store.load()
    for (let i = 0; i < REQUIRED_CONFIRMATIONS; i += 1) store.observe(OPENID, GROUP_A)
    assert.equal(store.isConfirmed(OPENID), true)

    const engine = new CorrespondenceEngine({ mapping: store, now: () => 1000 })
    engine.observeOneBot(onebotEvent({ qq: 10001, messageId: 1, groupId: GROUP_A }))
    // 另一个群同时有同文本，已确认关系不应被干扰
    engine.observeOneBot(onebotEvent({ qq: 20002, messageId: 2, groupId: GROUP_B }))
    const result = engine.match(officialRead())
    assert.equal(result.status, MATCH.MATCHED)
    assert.equal(result.observation.qq, '10001')
    assert.equal(result.evidence.groupConfirmed, true)
    assert.equal(result.evidence.groupId, GROUP_A)
  } finally {
    await cleanup()
  }
})

test('已确认群对不上时会退回全群搜索并重新累计（可自愈）', async () => {
  const { file, cleanup } = await fixture()
  try {
    const store = new GroupMappingStore({ file })
    await store.load()
    for (let i = 0; i < REQUIRED_CONFIRMATIONS; i += 1) store.observe(OPENID, GROUP_A)

    const engine = new CorrespondenceEngine({ mapping: store, now: () => 1000 })
    // 真实消息只出现在 GROUP_B → 已确认的 A 里查不到，应退回全群搜索
    engine.observeOneBot(onebotEvent({ qq: 30003, messageId: 9, groupId: GROUP_B }))
    const result = engine.match(officialRead())
    assert.equal(result.status, MATCH.MATCHED)
    assert.equal(result.evidence.groupId, GROUP_B)
    assert.equal(result.evidence.mappingSource, 're-discovered')
    assert.equal(result.evidence.groupConfirmed, false, '新群需要重新累计确认')
  } finally {
    await cleanup()
  }
})
