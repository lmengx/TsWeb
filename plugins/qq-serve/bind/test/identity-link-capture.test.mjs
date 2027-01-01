/**
 * 连接层与采集测试
 *
 * 连接层测两件事：未认证连接不能创建；echo 必须能对上（否则复核结果会串台）。
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createOneBotLink, EventCapture, REJECT } from '../identity/index.js'

const BOT = '3000000001'

/** 内存传输：记录发出去的帧，并允许手工喂回执 */
function memoryTransport() {
  const sent = []
  return {
    sent,
    send: (text) => sent.push(JSON.parse(text)),
  }
}

test('连接层：未完成第一方认证直接拒绝创建', () => {
  assert.throws(
    () => createOneBotLink({ botId: BOT, transport: memoryTransport() }),
    (err) => err.code === REJECT.UNKNOWN_BOT,
  )
  assert.throws(
    () => createOneBotLink({ authorized: true, botId: '', transport: memoryTransport() }),
    (err) => err.code === REJECT.UNKNOWN_BOT,
  )
})

test('连接层：动作经 echo 对上回执后 resolve', async () => {
  const transport = memoryTransport()
  const link = createOneBotLink({ authorized: true, botId: BOT, transport })
  const pending = link.callAction('get_msg', { message_id: 880001 })
  assert.equal(transport.sent.length, 1)
  assert.equal(transport.sent[0].action, 'get_msg')
  assert.equal(transport.sent[0].params.message_id, 880001)
  const echo = transport.sent[0].echo
  await link.handleFrame(
    JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 880001 }, echo }),
  )
  const result = await pending
  assert.equal(result.data.message_id, 880001)
  assert.equal(link.pendingCount, 0)
})

test('连接层：retcode 非 0 的回执按失败处理', async () => {
  const transport = memoryTransport()
  const link = createOneBotLink({ authorized: true, botId: BOT, transport })
  const pending = link.callAction('get_msg', { message_id: 1 })
  await link.handleFrame({ echo: transport.sent[0].echo, status: 'failed', retcode: 100, wording: 'no' })
  await assert.rejects(pending, (err) => err.status === 'failed' || err.retcode === 100)
})

test('连接层：未知 echo 的回执被忽略（不串台）', async () => {
  const link = createOneBotLink({ authorized: true, botId: BOT, transport: memoryTransport() })
  const out = await link.handleFrame({ echo: 'not-mine', retcode: 0 })
  assert.equal(out, null)
  assert.equal(link.stats.ignored, 1)
})

test('连接层：动作超时带 timeout 标记', async () => {
  const link = createOneBotLink({
    authorized: true,
    botId: BOT,
    transport: memoryTransport(),
    actionTimeoutMs: 20,
  })
  await assert.rejects(link.callAction('get_msg', { message_id: 1 }), (err) => err.timeout === true)
  assert.equal(link.stats.actionTimeouts, 1)
})

test('连接层：非 message 事件与坏帧被忽略，消息事件交给 onEvent', async () => {
  const seen = []
  const link = createOneBotLink({
    authorized: true,
    botId: BOT,
    transport: memoryTransport(),
    onEvent: async (event) => {
      seen.push(event)
      return { ok: true }
    },
  })
  assert.equal(await link.handleFrame('not json'), null)
  assert.equal(await link.handleFrame({ post_type: 'meta_event', meta_event_type: 'heartbeat' }), null)
  const result = await link.handleFrame({
    post_type: 'message',
    message_type: 'group',
    self_id: Number(BOT),
    user_id: 10001,
    group_id: 200000001,
    message_id: 1,
    sender: { user_id: 10001 },
  })
  assert.deepEqual(result, { ok: true })
  assert.equal(seen.length, 1)
  assert.equal(link.stats.events, 1)
})

test('连接层：关闭时挂起的动作全部拒绝', async () => {
  const link = createOneBotLink({ authorized: true, botId: BOT, transport: memoryTransport() })
  const pending = link.callAction('get_msg', { message_id: 1 })
  link.close('test')
  await assert.rejects(pending, /关闭/)
  assert.equal(link.pendingCount, 0)
})

test('采集：原样落盘并可重放', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tsweb-capture-'))
  const file = join(dir, 'captured.jsonl')
  try {
    const capture = new EventCapture({ file, now: () => 1234 })
    await capture.record(
      { post_type: 'message', message_type: 'private', user_id: 10001, message_id: 5, raw_message: '查询在线' },
      { transport: 'onebot', note: '自测' },
    )
    const entries = await EventCapture.replay(file)
    assert.equal(entries.length, 1)
    assert.equal(entries[0].transport, 'onebot')
    assert.equal(entries[0].at, 1234)
    assert.equal(entries[0].payload.raw_message, '查询在线')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('采集：redact 隐去正文但保留结构', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tsweb-capture-'))
  const file = join(dir, 'captured.jsonl')
  try {
    const capture = new EventCapture({ file })
    await capture.record(
      {
        t: 'GROUP_AT_MESSAGE_CREATE',
        d: {
          id: 'ROBOT1.0_x',
          content: '请隐藏这段合成消息',
          group_openid: 'G1',
          author: { member_openid: 'O1', username: '小明', bot: false },
        },
      },
      { transport: 'qq-official', redact: true },
    )
    const [entry] = await EventCapture.replay(file)
    assert.equal(entry.redacted, true)
    assert.equal(entry.payload.d.content, '[已隐去]')
    assert.equal(entry.payload.d.author.username, '[已隐去]')
    // 标识字段必须保留，否则无法重放身份判定
    assert.equal(entry.payload.d.author.member_openid, 'O1')
    assert.equal(entry.payload.d.group_openid, 'G1')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('采集：transport 缺失即拒绝（避免把两类事件混在一个文件里）', async () => {
  const capture = new EventCapture({ file: join(tmpdir(), 'never-written.jsonl') })
  await assert.rejects(capture.record({ a: 1 }, {}), (err) => err.code === REJECT.MALFORMED)
})
