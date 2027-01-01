/**
 * 服务端复核测试：get_msg / get_group_member_info 的比对与降级
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  corroborateOfficial,
  corroborateOneBot,
  readOneBotEvent,
  REJECT,
  TRUST,
} from '../identity/index.js'

const BOT = '3000000001'

function groupRead(overrides = {}) {
  return readOneBotEvent(
    {
      post_type: 'message',
      message_type: 'group',
      self_id: Number(BOT),
      user_id: overrides.userId ?? 10001,
      group_id: overrides.groupId ?? 200000001,
      message_id: 880001,
      time: 1790000000,
      raw_message: overrides.text ?? '查询在线',
      message: [{ type: 'text', data: { text: overrides.text ?? '查询在线' } }],
      sender: { user_id: overrides.userId ?? 10001, nickname: '阿强', role: 'admin' },
    },
    { botId: BOT },
  )
}

/** 造一个按 action 名回放结果的 callAction */
function actions(map) {
  return async (action, params) => {
    const handler = map[action]
    if (!handler) throw new Error(`未实现动作 ${action}`)
    return typeof handler === 'function' ? handler(params) : handler
  }
}

test('复核通过：get_msg 与群成员都一致 → corroborated', async () => {
  const result = await corroborateOneBot(groupRead(), {
    callAction: actions({
      get_msg: {
        status: 'ok',
        retcode: 0,
        data: {
          message_id: 880001,
          message_type: 'group',
          group_id: 200000001,
          raw_message: '查询在线',
          sender: { user_id: 10001 },
        },
      },
      get_group_member_info: { status: 'ok', retcode: 0, data: { user_id: 10001, role: 'admin' } },
    }),
  })
  assert.equal(result.corroborated, true)
  assert.equal(result.trust, TRUST.CORROBORATED)
  assert.equal(result.checks.getMsg, 'ok')
  assert.equal(result.checks.member, 'ok')
  assert.deepEqual(result.mismatches, [])
})

test('复核不一致：发送者不同 → 报 mismatch', async () => {
  const result = await corroborateOneBot(groupRead(), {
    callAction: actions({
      get_msg: { data: { sender: { user_id: 10009 }, raw_message: '查询在线' } },
      get_group_member_info: { data: { user_id: 10001 } },
    }),
  })
  assert.equal(result.corroborated, false)
  assert.equal(result.mismatches.length, 1)
  assert.match(result.mismatches[0], /发送者不一致/)
})

test('复核不一致：正文被改写 → 报 mismatch', async () => {
  const result = await corroborateOneBot(groupRead(), {
    callAction: actions({
      get_msg: { data: { sender: { user_id: 10001 }, raw_message: '绑定 管理员' } },
      get_group_member_info: { data: { user_id: 10001 } },
    }),
  })
  assert.match(result.mismatches.join(), /正文不一致/)
})

test('复核不一致：群号不同 → 报 mismatch', async () => {
  const result = await corroborateOneBot(groupRead(), {
    callAction: actions({
      get_msg: { data: { sender: { user_id: 10001 }, group_id: 200000002, raw_message: '查询在线' } },
      get_group_member_info: { data: { user_id: 10001 } },
    }),
  })
  assert.match(result.mismatches.join(), /群号不一致/)
})

test('实现不支持 get_msg → 不算复核通过，但也不判死', async () => {
  const result = await corroborateOneBot(groupRead(), {
    callAction: actions({ get_group_member_info: { data: { user_id: 10001 } } }),
  })
  assert.equal(result.corroborated, true, '群成员读成功仍算一次有效复核')
  assert.equal(result.checks.getMsg, 'unsupported')
})

test('两个动作都不支持 → corroborated=false 且 reason 明确', async () => {
  const result = await corroborateOneBot(groupRead(), { callAction: async () => { throw new Error('no') } })
  assert.equal(result.corroborated, false)
  assert.equal(result.reason, 'unsupported')
  assert.equal(result.trust, TRUST.PLATFORM_VERIFIED, '不能升级可信度')
})

test('超时：非强制模式降级；强制模式抛错', async () => {
  const never = () => new Promise(() => {})
  const soft = await corroborateOneBot(groupRead(), { callAction: never, timeoutMs: 20 })
  assert.equal(soft.corroborated, false)
  assert.equal(soft.checks.getMsg, 'timeout')
  assert.equal(soft.checks.member, 'timeout')

  await assert.rejects(
    corroborateOneBot(groupRead(), { callAction: never, timeoutMs: 20, required: true }),
    (err) => err.code === REJECT.CORROBORATION_MISMATCH,
  )
})

test('角色漂移只记痕不判死', async () => {
  const result = await corroborateOneBot(groupRead(), {
    callAction: actions({
      get_msg: { data: { sender: { user_id: 10001 }, raw_message: '查询在线' } },
      get_group_member_info: { data: { user_id: 10001, role: 'member' } },
    }),
  })
  assert.deepEqual(result.mismatches, [])
  assert.equal(result.checks.memberRole, 'admin->member')
})

test('群成员信息缺失（非群成员发来 @消息）→ mismatch', async () => {
  const result = await corroborateOneBot(groupRead(), {
    callAction: actions({
      get_msg: { data: { sender: { user_id: 10001 }, raw_message: '查询在线' } },
      get_group_member_info: { data: { user_id: 10009 } },
    }),
  })
  assert.match(result.mismatches.join(), /群成员不一致/)
})

test('官方平台：明确返回 unsupported，不假装复核过', async () => {
  const result = await corroborateOfficial()
  assert.equal(result.corroborated, false)
  assert.equal(result.reason, 'official-has-no-readback-api')
  assert.equal(result.trust, TRUST.PLATFORM_VERIFIED)
})
