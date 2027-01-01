/**
 * 自动发现群对应：不依赖人工配置 groupMap
 *
 * 原理：官方群的一条消息，与框架机器人在某个数字群里收到的同一条消息，
 * 在"文本 + 附件数 + 接收时刻"上唯一吻合，那么这个数字群就是该官方群的对应群。
 * 一旦发现，后续消息直接复用该对应关系（内存内，不落盘）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CorrespondenceEngine, MATCH } from '../identity/correspond.js'

const GROUP_OPENID = 'ABCDEF00ABCDEF00ABCDEF0000000001'
const GROUP_ID_A = '9000000002'
const GROUP_ID_B = '900000003'

function onebotEvent({ qq = 10001, text = '获取qq号', messageId = 1, groupId = GROUP_ID_A } = {}) {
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

function officialRead({ text = '获取qq号', messageId = 'R1', receivedAt = 1000 } = {}) {
  return { scene: 'group', sceneKey: GROUP_OPENID, messageId, receivedAt, content: { text, attachmentCount: 0 } }
}

test('没有配置 groupMap 也能自动确定群对应并取到 QQ', () => {
  const engine = new CorrespondenceEngine({ now: () => 1000 }) // 注意：不传 groupMap
  engine.observeOneBot(onebotEvent({ qq: 9000000005, groupId: GROUP_ID_A }))

  const result = engine.match(officialRead())
  assert.equal(result.status, MATCH.MATCHED)
  assert.equal(result.observation.qq, '9000000005')
  assert.equal(result.evidence.groupId, GROUP_ID_A)
  assert.equal(result.evidence.mappingSource, 'auto-discovered')
  // 发现结果被记住
  assert.equal(engine.numericGroupOf(GROUP_OPENID), GROUP_ID_A)
  assert.equal(engine.discoveredMappings().length, 1)
})

test('发现之后复用：第二条消息直接在已确定群里判定（不再全群搜索）', () => {
  const engine = new CorrespondenceEngine({ now: () => 1000 })
  engine.observeOneBot(onebotEvent({ qq: 10001, messageId: 1 }))
  assert.equal(engine.match(officialRead({ messageId: 'R1' })).status, MATCH.MATCHED)

  // 另一个群也出现同文本（模拟别的群同时有人发同样的话），但已确定对应关系 → 不受干扰
  engine.observeOneBot(onebotEvent({ qq: 20002, messageId: 2, groupId: GROUP_ID_B }))
  engine.observeOneBot(onebotEvent({ qq: 10001, messageId: 3 }))
  const second = engine.match(officialRead({ messageId: 'R2' }))
  assert.equal(second.status, MATCH.MATCHED)
  assert.equal(second.observation.qq, '10001', '不会把另一个群的 20002 当成发送者')
  assert.equal(second.evidence.mappingSource, 'provisional-mapping')
})

test('两个群同时出现相同文本且尚无对应关系 → 拒绝（不猜是哪个群）', () => {
  const engine = new CorrespondenceEngine({ now: () => 1000 })
  engine.observeOneBot(onebotEvent({ qq: 10001, messageId: 1, groupId: GROUP_ID_A }))
  engine.observeOneBot(onebotEvent({ qq: 20002, messageId: 2, groupId: GROUP_ID_B }))
  const result = engine.match(officialRead())
  assert.equal(result.status, MATCH.AMBIGUOUS)
  assert.match(result.reason, /多个群/)
  assert.equal(engine.numericGroupOf(GROUP_OPENID), '', '歧义时不得写入对应关系')
})

test('同一群里多人同时发相同文本 → 身份判歧义，且该条不计入群对应确认', () => {
  const engine = new CorrespondenceEngine({ now: () => 1000 })
  engine.observeOneBot(onebotEvent({ qq: 10001, messageId: 1 }))
  engine.observeOneBot(onebotEvent({ qq: 20002, messageId: 2 }))
  const result = engine.match(officialRead())
  assert.equal(result.status, MATCH.AMBIGUOUS)
  assert.equal(result.candidates.length, 2)
  // 保守策略：身份都判不了的这条消息不计入"连续一致"，群对应保持未知
  assert.equal(engine.numericGroupOf(GROUP_OPENID), '')
})

test('配置的 groupMap 仍可作为提示使用（不冲突时）', () => {
  const engine = new CorrespondenceEngine({ groupMap: { [GROUP_OPENID]: GROUP_ID_A }, now: () => 1000 })
  engine.observeOneBot(onebotEvent({ qq: 10001, messageId: 1 }))
  const result = engine.match(officialRead())
  assert.equal(result.evidence.mappingSource, 'provisional-mapping')
  assert.equal(engine.numericGroupOf(GROUP_OPENID), GROUP_ID_A)
})
