/**
 * 跨通道消息对应测试
 *
 * 关注点只有一个：**什么时候能确定"这条官方消息 = 那条框架机器人消息"**，
 * 以及在不能确定时是否老老实实拒绝。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CorrespondenceEngine, MATCH, oneBotObservation } from '../identity/correspond.js'

const GROUP_OPENID = 'ABCDEF00ABCDEF00ABCDEF0000000001'
const GROUP_ID = '9000000002'
const GROUP_MAP = { [GROUP_OPENID]: GROUP_ID }

function onebotEvent({ qq = 10001, text = '获取qq号', messageId = 900001, groupId = GROUP_ID, images = 0 } = {}) {
  const message = [{ type: 'text', data: { text } }]
  for (let i = 0; i < images; i += 1) message.push({ type: 'image', data: { file: `f${i}.png` } })
  return {
    post_type: 'message',
    message_type: 'group',
    self_id: 9000000004,
    user_id: qq,
    group_id: Number(groupId),
    message_id: messageId,
    time: 1793000000,
    raw_message: text,
    message,
    sender: { user_id: qq, nickname: '阿强', role: 'member' },
  }
}

/** 官方消息读取结果（只给对应需要的字段） */
function officialRead({ text = '获取qq号', messageId = 'ROBOT1.0_A', receivedAt = 1000, attachments = 0, sceneKey = GROUP_OPENID } = {}) {
  return {
    scene: 'group',
    sceneKey,
    messageId,
    receivedAt,
    content: { text, attachmentCount: attachments },
  }
}

test('OneBot 观测提取：只认群消息，且必须有群号/QQ/消息号', () => {
  assert.ok(oneBotObservation(onebotEvent()))
  assert.equal(oneBotObservation({ post_type: 'notice' }), null)
  assert.equal(oneBotObservation({ post_type: 'message', message_type: 'private', user_id: 10001, message_id: 1 }), null)
  assert.equal(oneBotObservation({ post_type: 'message', message_type: 'group', user_id: 10001, group_id: 1, message_id: '' }), null)
  assert.equal(oneBotObservation({ post_type: 'message', message_type: 'group', user_id: 'abc', group_id: 1, message_id: 1 }), null)
})

test('正常对应：官方消息 → 框架机器人同一条 → 取到 QQ', () => {
  const engine = new CorrespondenceEngine({ groupMap: GROUP_MAP, now: () => 1000 })
  engine.observeOneBot(onebotEvent({ qq: 9000000006 }))

  const result = engine.match(officialRead())
  assert.equal(result.status, MATCH.MATCHED)
  assert.equal(result.observation.qq, '9000000006')
  assert.equal(result.evidence.groupId, GROUP_ID)
  assert.equal(result.evidence.oneBotMessageId, '900001')
  assert.equal(result.evidence.officialMessageId, 'ROBOT1.0_A')
})

test('顺序无关：官方先到则等待，框架随后到达即完成对应', async () => {
  let clock = 1000
  const engine = new CorrespondenceEngine({ groupMap: GROUP_MAP, now: () => clock })
  const read = officialRead({ receivedAt: 1000 })

  const waiting = engine.waitForMatch(read, { timeoutMs: 2000 })
  clock = 1100
  engine.observeOneBot(onebotEvent({ qq: 10001 }))

  const result = await waiting
  assert.equal(result.status, MATCH.MATCHED)
  assert.equal(result.observation.qq, '10001')
})

test('同群同文本同窗口内有两个候选 → 歧义，拒绝而不是挑一个', () => {
  const engine = new CorrespondenceEngine({ groupMap: GROUP_MAP, now: () => 1000 })
  engine.observeOneBot(onebotEvent({ qq: 10001, messageId: 1 }))
  engine.observeOneBot(onebotEvent({ qq: 10002, messageId: 2 }))
  const result = engine.match(officialRead())
  assert.equal(result.status, MATCH.AMBIGUOUS)
  assert.equal(result.candidates.length, 2)
})

test('一条框架观测只能被一条官方消息占用（防重复使用）', () => {
  const engine = new CorrespondenceEngine({ groupMap: GROUP_MAP, now: () => 1000 })
  engine.observeOneBot(onebotEvent({ qq: 10001 }))
  assert.equal(engine.match(officialRead({ messageId: 'A' })).status, MATCH.MATCHED)
  const second = engine.match(officialRead({ messageId: 'B' }))
  assert.equal(second.status, MATCH.PENDING, '同一观测不能再次被占用')
})

test('文本不同 / 附件数不同 / 超出时间窗 → 都不算对应', () => {
  const engineGap = new CorrespondenceEngine({ groupMap: GROUP_MAP, now: () => 1000 })
  engineGap.observeOneBot(onebotEvent({ text: '别的消息' }))
  assert.equal(engineGap.match(officialRead()).status, MATCH.PENDING)

  const engineImage = new CorrespondenceEngine({ groupMap: GROUP_MAP, now: () => 1000 })
  engineImage.observeOneBot(onebotEvent({ text: '看图', images: 1 }))
  assert.equal(engineImage.match(officialRead({ text: '看图', attachments: 0 })).status, MATCH.PENDING)
  assert.equal(engineImage.match(officialRead({ text: '看图', attachments: 1 })).status, MATCH.MATCHED)

  const engineLate = new CorrespondenceEngine({ groupMap: GROUP_MAP, windowMs: 3000, now: () => 1000 })
  engineLate.observeOneBot(onebotEvent())
  assert.equal(engineLate.match(officialRead({ receivedAt: 1000 })).status, MATCH.MATCHED)
  const engineFar = new CorrespondenceEngine({ groupMap: GROUP_MAP, windowMs: 3000, now: () => 9000 })
  engineFar.observeOneBot(onebotEvent())
  assert.equal(engineFar.match(officialRead({ receivedAt: 1000 })).status, MATCH.PENDING, '超出窗口不算对应')
})

test('没有群对应时：靠自动发现；纯图片没有文本 → 明确拒绝', () => {
  // 新设计：不再要求事先配置 groupMap。唯一吻合的消息会顺带确定群对应关系
  const engine = new CorrespondenceEngine({ now: () => 1000 })
  engine.observeOneBot(onebotEvent())
  const auto = engine.match(officialRead())
  assert.equal(auto.status, MATCH.MATCHED)
  assert.equal(auto.evidence.mappingSource, 'auto-discovered')

  const mapped = new CorrespondenceEngine({ groupMap: GROUP_MAP, now: () => 1000 })
  const noText = mapped.match(officialRead({ text: '' }))
  assert.equal(noText.status, MATCH.NO_COMPARABLE_TEXT)
})

test('等待超时：框架机器人没送来就报 pending，不编造', async () => {
  let clock = 1000
  const engine = new CorrespondenceEngine({ groupMap: GROUP_MAP, now: () => clock })
  const t0 = clock
  const result = await engine.waitForMatch(officialRead({ receivedAt: t0 }), { timeoutMs: 300 })
  // 用真实时钟推进（waitForMatch 内部用 setTimeout，clock 注入只用于窗口判断）
  assert.equal(result.status, MATCH.PENDING)
})

test('归一化：多余空白不影响对应', () => {
  const engine = new CorrespondenceEngine({ groupMap: GROUP_MAP, now: () => 1000 })
  engine.observeOneBot(onebotEvent({ text: '获取  qq号 ' }))
  assert.equal(engine.match(officialRead({ text: ' 获取 qq号' })).status, MATCH.MATCHED)
})
