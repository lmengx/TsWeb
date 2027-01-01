import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OneBotClient } from '../client.js'

test('OneBot client routes group and private replies and rejects missing targets before any API call', async () => {
  const client = new OneBotClient({}), calls = []
  client.call = async (action, params) => { calls.push({ action, params }); return { message_id: 1 } }
  for (const target of [undefined, {}]) {
    assert.throws(() => client.sendMessage(target, 'must not send'), /缺少 OneBot 回复目标/)
  }
  assert.deepEqual(calls, [])
  await client.sendMessage({ group_id: '1234567' }, 'group reply')
  await client.sendMessage({ user_id: '123456' }, 'password changed')
  assert.deepEqual(calls, [{ action: 'send_group_msg', params: { group_id: '1234567', message: 'group reply' } }, { action: 'send_private_msg', params: { user_id: '123456', message: 'password changed' } }])
})
