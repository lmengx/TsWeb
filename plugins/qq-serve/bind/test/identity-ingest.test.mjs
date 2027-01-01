/**
 * 端到端测试：从平台事件到可授权身份
 *
 * 覆盖三件最容易出错、也最容易被"看起来跑通了"掩盖的事：
 *   1. 重复推送只生效一次（官方文档明确同 msg_id 会重复推送）
 *   2. 机器人自报的 { qq } 请求体进不了身份判定（旧方案的入口）
 *   3. 复核不一致时宁可不执行
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  createIdentityService,
  PLATFORM,
  REJECT,
  TRUST,
} from '../identity/index.js'

const APPID = '102000000'
const BOT = '3000000001'
const GROUP_OPENID = 'ABCDEF00ABCDEF00ABCDEF0000000008'
const USER_OPENID = 'ABCDEF00ABCDEF00ABCDEF0000000009'

/** 台账替身 */
function fakeLedger(rows) {
  const byQq = new Map(rows.map((r) => [r.qq, { ...r }]))
  const byName = new Map(rows.map((r) => [r.username, { ...r }]))
  return { getByQq: (qq) => byQq.get(String(qq)) || null, getByUsername: (n) => byName.get(String(n)) || null }
}

function officialGroupFrame({ msgId = 'ROBOT1.0_a', msgIdx = 'REFIDX_a==', text = '查询在线' } = {}) {
  return {
    t: 'GROUP_AT_MESSAGE_CREATE',
    d: {
      id: msgId,
      author: {
        id: USER_OPENID,
        member_openid: USER_OPENID,
        member_role: 'member',
        username: '小明',
        bot: false,
      },
      content: text,
      group_openid: GROUP_OPENID,
      message_type: 0,
      timestamp: '2026-07-21T10:00:00+08:00',
      message_scene: { source: 'default', ext: [`msg_idx=${msgIdx}`] },
    },
  }
}

function oneBotGroupEvent({ qq = 10001, text = '查询在线', messageId = 880001 } = {}) {
  return {
    post_type: 'message',
    message_type: 'group',
    self_id: Number(BOT),
    user_id: qq,
    group_id: 200000001,
    message_id: messageId,
    time: 1790000000,
    raw_message: text,
    message: [{ type: 'text', data: { text } }],
    sender: { user_id: qq, nickname: '阿强', role: 'admin' },
  }
}

const BASE_CONFIG = {
  official: { enabled: true, botId: APPID },
  onebot: { enabled: true, botId: BOT },
  corroboration: { enabled: true, checkMember: true, timeoutMs: 50 },
}

async function service({ config = BASE_CONFIG, ledgerRows = [{ qq: '10001', username: '小明' }], subjects = [], callAction } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'tsweb-identity-'))
  let clock = 1_000
  const svc = await createIdentityService({
    dataDir: dir,
    ledger: fakeLedger(ledgerRows),
    config,
    callAction,
    now: () => (clock += 1),
  })
  for (const row of subjects) await svc.subjects.bind(row)
  return { dir, svc, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

const BOUND_SUBJECT = {
  platform: PLATFORM.QQ_OFFICIAL,
  botId: APPID,
  sceneKey: GROUP_OPENID,
  subject: USER_OPENID,
  qq: '10001',
  username: '小明',
  proof: 'panel',
}

test('官方消息 + 主体登记 → 接受，principal 带已验证身份', async () => {
  const { svc, dir, cleanup } = await service({ subjects: [BOUND_SUBJECT] })
  try {
    const result = await svc.ingress.ingest(officialGroupFrame())
    assert.equal(result.accepted, true)
    assert.equal(result.identity.verified, true)
    assert.equal(result.principal.qq, '10001')
    assert.equal(result.principal.boundUsername, '小明')
    assert.equal(result.principal.identity.verified, true)
    assert.equal(result.principal.identity.messageId, 'ROBOT1.0_a')
    assert.equal(result.read.trust, TRUST.PLATFORM_VERIFIED)

    const lines = (await readFile(join(dir, 'identity-attribution.jsonl'), 'utf8')).trim().split('\n')
    assert.equal(lines.length, 1)
    const record = JSON.parse(lines[0])
    assert.equal(record.decision, 'accepted')
    assert.equal(record.qq, '10001')
    assert.match(record.rawDigest, /^[0-9a-f]{64}$/)
    // 正文只留摘要与预览，不落全文
    assert.match(record.textPreview, /查询在线/)
    assert.equal('text' in record, false, '不得把正文全文写进归因日志')
  } finally {
    await cleanup()
  }
})

test('重复推送：同 msg_id 第二次被拒绝，业务只执行一次', async () => {
  const { svc, cleanup } = await service({ subjects: [BOUND_SUBJECT] })
  try {
    const first = await svc.ingress.ingest(officialGroupFrame())
    const second = await svc.ingress.ingest(officialGroupFrame())
    assert.equal(first.accepted, true)
    assert.equal(second.accepted, false)
    assert.equal(second.code, REJECT.DUPLICATE)
    assert.equal(svc.ingress.stats.accepted, 1)
    assert.equal(svc.ingress.stats.duplicated, 1)
  } finally {
    await cleanup()
  }
})

test('重复推送：msg_id 变了但 msg_idx 相同，同样只生效一次', async () => {
  const { svc, cleanup } = await service({ subjects: [BOUND_SUBJECT] })
  try {
    const a = await svc.ingress.ingest(officialGroupFrame({ msgId: 'ROBOT1.0_a', msgIdx: 'REFIDX_same==' }))
    const b = await svc.ingress.ingest(officialGroupFrame({ msgId: 'ROBOT1.0_b', msgIdx: 'REFIDX_same==' }))
    assert.equal(a.accepted, true)
    assert.equal(b.code, REJECT.DUPLICATE)
  } finally {
    await cleanup()
  }
})

test('旧方案入口被关闭：机器人自报 { qq } 的请求体无法产生身份', async () => {
  const { svc, cleanup } = await service({ subjects: [BOUND_SUBJECT] })
  try {
    // 旧 Koishi 路径的形状：这些字段全部来自机器人进程自述，没有平台事件体
    const forged = await svc.ingress.ingest({ qq: '10001', command: '绑定 小明', player: '小明' })
    assert.equal(forged.accepted, false)
    assert.equal(forged.code, REJECT.MALFORMED)
    assert.equal(forged.principal, null)

    const forgedMessage = await svc.ingress.ingest({
      post_type: 'message',
      message_type: 'group',
      qq: '10001',
      command: '绑定 小明',
    })
    assert.equal(forgedMessage.accepted, false)
    assert.equal(forgedMessage.code, REJECT.MALFORMED)
  } finally {
    await cleanup()
  }
})

test('OneBot：复核通过后接受，trust 升为 corroborated', async () => {
  const { svc, cleanup } = await service({
    callAction: async (action) => {
      if (action === 'get_msg') {
        return { data: { sender: { user_id: 10001 }, group_id: 200000001, message_type: 'group', raw_message: '查询在线' } }
      }
      return { data: { user_id: 10001, role: 'admin' } }
    },
  })
  try {
    const result = await svc.ingress.ingest(oneBotGroupEvent())
    assert.equal(result.accepted, true)
    assert.equal(result.read.trust, TRUST.CORROBORATED)
    assert.equal(result.corroboration.corroborated, true)
    assert.equal(result.principal.identity.subject, '10001')
  } finally {
    await cleanup()
  }
})

test('OneBot：复核发现发送者不同 → 拒绝执行', async () => {
  const { svc, cleanup } = await service({
    callAction: async (action) =>
      action === 'get_msg'
        ? { data: { sender: { user_id: 10009 }, raw_message: '查询在线' } }
        : { data: { user_id: 10001 } },
  })
  try {
    const result = await svc.ingress.ingest(oneBotGroupEvent())
    assert.equal(result.accepted, false)
    assert.equal(result.code, REJECT.CORROBORATION_MISMATCH)
    assert.equal(result.principal, null)
  } finally {
    await cleanup()
  }
})

test('OneBot：未绑定的 QQ → 拒绝并给出可执行下一步', async () => {
  const { svc, cleanup } = await service({
    callAction: async () => {
      throw new Error('unsupported')
    },
  })
  try {
    const result = await svc.ingress.ingest(oneBotGroupEvent({ qq: 55555 }))
    assert.equal(result.accepted, false)
    assert.equal(result.code, REJECT.UNBOUND)
    assert.match(result.requireAction, /绑定/)
  } finally {
    await cleanup()
  }
})

test('官方消息未登记主体 → 拒绝，且审计留下 rejected 记录', async () => {
  const { svc, dir, cleanup } = await service({})
  try {
    const result = await svc.ingress.ingest(officialGroupFrame())
    assert.equal(result.accepted, false)
    assert.equal(result.code, REJECT.UNBOUND)
    const record = JSON.parse((await readFile(join(dir, 'identity-attribution.jsonl'), 'utf8')).trim())
    assert.equal(record.decision, 'rejected')
    assert.equal(record.code, REJECT.UNBOUND)
    assert.equal(record.subject, USER_OPENID)
  } finally {
    await cleanup()
  }
})

test('通道未启用时不放行（默认最小放行）', async () => {
  const { svc, cleanup } = await service({
    config: { official: { enabled: false }, onebot: { enabled: false }, corroboration: { enabled: false } },
  })
  try {
    const official = await svc.ingress.ingest(officialGroupFrame())
    const onebot = await svc.ingress.ingest(oneBotGroupEvent())
    assert.equal(official.code, REJECT.UNSUPPORTED_SCENE)
    assert.equal(onebot.code, REJECT.UNSUPPORTED_SCENE)
  } finally {
    await cleanup()
  }
})

test('强制性复核但无动作通道 → 直接拒绝（不静默降级）', async () => {
  const { svc, cleanup } = await service({
    config: { ...BASE_CONFIG, corroboration: { enabled: true, required: true } },
  })
  try {
    const result = await svc.ingress.ingest(oneBotGroupEvent())
    assert.equal(result.accepted, false)
    assert.equal(result.code, REJECT.CORROBORATION_MISMATCH)
  } finally {
    await cleanup()
  }
})

test('运行实例的真实形状：SDK 归一化消息走官方通道被接受（群内降级）', async () => {
  const { svc, cleanup } = await service({ subjects: [BOUND_SUBJECT] })
  try {
    // 与 plugins/qq-official handleMessage 拿到的对象同形
    const sdkMessage = {
      kind: 'group',
      messageId: 'ROBOT1.0_SDK000000000000000000000000000000000000',
      senderId: USER_OPENID,
      groupOpenid: GROUP_OPENID,
      content: ' ping ',
      rawEventType: 'GROUP_MESSAGE_CREATE',
      replyTarget: { scope: 'group', targetId: GROUP_OPENID, msgId: 'ROBOT1.0_SDK', eventId: 'EVENT_1' },
    }
    const result = await svc.ingress.ingest(sdkMessage)
    assert.equal(result.accepted, true)
    assert.equal(result.read.content.text, 'ping')
    assert.equal(result.read.eventType, 'GROUP_MESSAGE_CREATE')
    assert.equal(result.identity.qq, '10001')
    // 归一化丢了角色等信息，可信度按降级处理，不冒充 exact
    assert.equal(result.identity.confidence, 'degraded')
    assert.ok(result.read.partial.missing.includes('member_role'))
  } finally {
    await cleanup()
  }
})

test('运行实例的真实形状：关掉 acceptSdkMessages 后归一化消息不再被接受', async () => {
  const { svc, cleanup } = await service({
    subjects: [BOUND_SUBJECT],
    config: { ...BASE_CONFIG, official: { ...BASE_CONFIG.official, acceptSdkMessages: false } },
  })
  try {
    const result = await svc.ingress.ingest({
      kind: 'group',
      messageId: 'ROBOT1.0_SDK',
      senderId: USER_OPENID,
      groupOpenid: GROUP_OPENID,
      content: 'ping',
    })
    assert.equal(result.accepted, false)
    assert.equal(result.code, REJECT.MALFORMED)
  } finally {
    await cleanup()
  }
})
