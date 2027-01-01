/**
 * 身份解析测试：精确键查表，以及"绝不猜测"的负向断言
 *
 * 负向断言是本文件的重点：旧方案靠昵称/时间窗/编码去补身份，
 * 这里必须证明——即使昵称与某个已绑定角色完全一致，也不会被匹配。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CONFIDENCE,
  readOfficialEvent,
  readOneBotEvent,
  REJECT,
  resolveIdentity,
  ROLE,
  SCENE,
  toPrincipal,
} from '../identity/index.js'

const APPID = '102000000'

/** 台账替身：与 Ledger 的读接口同形（getByQq / getByUsername） */
function fakeLedger(rows) {
  const byQq = new Map(rows.map((r) => [r.qq, { ...r }]))
  const byName = new Map(rows.map((r) => [r.username, { ...r }]))
  return {
    getByQq: (qq) => byQq.get(String(qq)) || null,
    getByUsername: (name) => byName.get(String(name)) || null,
  }
}

/** 主体登记替身：按 (platform,botId,sceneKey,subject) 精确命中 */
function fakeSubjects(rows) {
  const key = (q) => [q.platform, q.botId, q.sceneKey, q.subject].join(':')
  const map = new Map(rows.map((r) => [key(r), { ...r }]))
  return { get: (q) => map.get(key(q)) || null }
}

const GROUP_OPENID = 'ABCDEF00ABCDEF00ABCDEF0000000008'
const USER_OPENID = 'ABCDEF00ABCDEF00ABCDEF0000000009'

function officialGroupMessage(overrides = {}) {
  return readOfficialEvent(
    {
      t: 'GROUP_AT_MESSAGE_CREATE',
      d: {
        id: `ROBOT1.0_msg${overrides.id || '1'}`,
        author: {
          id: USER_OPENID,
          member_openid: USER_OPENID,
          member_role: 'member',
          username: '小明',
          bot: false,
        },
        content: '查询在线',
        group_openid: GROUP_OPENID,
        message_type: 0,
        timestamp: '2026-07-21T10:00:00+08:00',
        message_scene: { source: 'default', ext: [] },
      },
    },
    { botId: APPID },
  )
}

function oneBotGroupMessage({ qq = 10001, nickname = '阿强', messageId = 880001 } = {}) {
  return readOneBotEvent(
    {
      post_type: 'message',
      message_type: 'group',
      self_id: 3000000001,
      user_id: qq,
      group_id: 200000001,
      message_id: messageId,
      time: 1790000000,
      raw_message: '查询在线',
      message: [{ type: 'text', data: { text: '查询在线' } }],
      sender: { user_id: qq, nickname, role: 'admin' },
    },
    { botId: '3000000001' },
  )
}

test('OneBot：QQ 号在台账精确命中 → exact', () => {
  const ledger = fakeLedger([{ qq: '10001', username: '小明' }])
  const resolved = resolveIdentity(oneBotGroupMessage(), { ledger, subjects: fakeSubjects([]) })
  assert.equal(resolved.verified, true)
  assert.equal(resolved.confidence, CONFIDENCE.EXACT)
  assert.equal(resolved.qq, '10001')
  assert.equal(resolved.username, '小明')
  assert.equal(resolved.via, 'ledger.qq')
  assert.equal(resolved.role, ROLE.ADMIN)
})

test('OneBot：未绑定 → none + 可执行下一步，不给假身份', () => {
  const ledger = fakeLedger([])
  const resolved = resolveIdentity(oneBotGroupMessage(), { ledger, subjects: fakeSubjects([]) })
  assert.equal(resolved.verified, false)
  assert.equal(resolved.confidence, CONFIDENCE.NONE)
  assert.equal(resolved.code, REJECT.UNBOUND)
  assert.match(resolved.requireAction, /绑定/)
})

test('反例（关键）：昵称与他人完全相同，也不得被匹配', () => {
  // 台账里 10001 叫「小明」；现在另一条 99999 的群名片/昵称也叫「小明」
  const ledger = fakeLedger([{ qq: '10001', username: '小明' }])
  const spoof = oneBotGroupMessage({ qq: 99999, nickname: '小明', messageId: 880999 })
  const resolved = resolveIdentity(spoof, { ledger, subjects: fakeSubjects([]) })
  assert.equal(resolved.verified, false)
  assert.equal(resolved.code, REJECT.UNBOUND)
  assert.equal(resolved.username, undefined, '不得把他人角色名填进 principal')
})

test('反例（关键）：官方通道的昵称命中台账，也不得被匹配', () => {
  const ledger = fakeLedger([{ qq: '10001', username: '小明' }])
  // 消息里 author.username = 小明，但没有主体登记 → 必须拒绝
  const resolved = resolveIdentity(officialGroupMessage(), { ledger, subjects: fakeSubjects([]) })
  assert.equal(resolved.verified, false)
  assert.equal(resolved.code, REJECT.UNBOUND)
})

test('官方：OpenID 主体登记精确命中 → 携带 QQ 与角色', () => {
  const ledger = fakeLedger([{ qq: '10001', username: '小明' }])
  const subjects = fakeSubjects([
    { platform: 'qq-official', botId: APPID, sceneKey: GROUP_OPENID, subject: USER_OPENID, qq: '10001', username: '小明' },
  ])
  const resolved = resolveIdentity(officialGroupMessage(), { ledger, subjects })
  assert.equal(resolved.verified, true)
  assert.equal(resolved.qq, '10001')
  assert.equal(resolved.username, '小明')
  assert.equal(resolved.via, 'subjects.openid')
  // 群场景的 member_openid 只同群稳定 → 降级说明必须留痕
  assert.equal(resolved.confidence, CONFIDENCE.DEGRADED)
  assert.match(resolved.reasons.join(), /subject-scope=group/)
})

test('官方单聊：命中登记且无降级原因 → exact', () => {
  const ledger = fakeLedger([{ qq: '10001', username: '小明' }])
  const read = readOfficialEvent(
    {
      t: 'C2C_MESSAGE_CREATE',
      d: {
        id: 'ROBOT1.0_c2c',
        author: { id: USER_OPENID, user_openid: USER_OPENID, union_openid: '', bot: false },
        content: '查询在线',
        message_type: 0,
        timestamp: '2026-07-21T10:00:00+08:00',
        message_scene: { source: 'default', ext: [] },
      },
    },
    { botId: APPID },
  )
  assert.equal(read.scene, SCENE.PRIVATE)
  const subjects = fakeSubjects([
    { platform: 'qq-official', botId: APPID, sceneKey: USER_OPENID, subject: USER_OPENID, qq: '10001', username: '小明' },
  ])
  const resolved = resolveIdentity(read, { ledger, subjects })
  assert.equal(resolved.confidence, CONFIDENCE.EXACT)
  assert.equal(resolved.verified, true)
})

test('官方：主体登记还在但台账角色已消失 → 拒绝（不拿陈旧登记授权）', () => {
  const ledger = fakeLedger([])
  const subjects = fakeSubjects([
    { platform: 'qq-official', botId: APPID, sceneKey: GROUP_OPENID, subject: USER_OPENID, qq: '10001', username: '小明' },
  ])
  const resolved = resolveIdentity(officialGroupMessage(), { ledger, subjects })
  assert.equal(resolved.verified, false)
  assert.equal(resolved.code, REJECT.UNBOUND)
  assert.match(resolved.reason, /已不存在/)
})

test('官方：同群登记不串到另一个群（主体键含场景）', () => {
  const ledger = fakeLedger([{ qq: '10001', username: '小明' }])
  const subjects = fakeSubjects([
    {
      platform: 'qq-official',
      botId: APPID,
      sceneKey: 'OTHERGROUP00000000000000000000000',
      subject: USER_OPENID,
      qq: '10001',
      username: '小明',
    },
  ])
  const resolved = resolveIdentity(officialGroupMessage(), { ledger, subjects })
  assert.equal(resolved.verified, false, '别的群登记不能在本群生效')
})

test('台账自相矛盾（同角色多 QQ）→ ambiguous，而不是挑一个', () => {
  const ledger = {
    getByQq: () => ({ qq: '10001', username: '小明' }),
    getByUsername: () => ({ qq: '10002', username: '小明' }),
  }
  const resolved = resolveIdentity(oneBotGroupMessage(), { ledger, subjects: fakeSubjects([]) })
  assert.equal(resolved.verified, false)
  assert.equal(resolved.code, REJECT.AMBIGUOUS)
})

test('toPrincipal：带 identity 结构，且 boundUsername 兼容既有能力', () => {
  const ledger = fakeLedger([{ qq: '10001', username: '小明' }])
  const resolved = resolveIdentity(oneBotGroupMessage(), { ledger, subjects: fakeSubjects([]) })
  const principal = toPrincipal(resolved, { adapter: 'ingress:onebot' })
  assert.equal(principal.kind, 'user')
  assert.equal(principal.adapter, 'ingress:onebot')
  assert.equal(principal.qq, '10001')
  assert.equal(principal.boundUsername, '小明')
  assert.equal(principal.identity.verified, true)
  assert.equal(principal.identity.confidence, CONFIDENCE.EXACT)
  assert.equal(principal.identity.messageId, '880001')
  assert.equal(principal.identity.scene, SCENE.GROUP)
})

test('resolveIdentity：缺少读取结果直接拒绝', () => {
  assert.throws(() => resolveIdentity(null, {}), (err) => err.code === REJECT.MALFORMED)
})
