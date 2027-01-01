import test from 'node:test'
import assert from 'node:assert/strict'
import { Runtime } from '../runtime/engine.mjs'
import { accountUuid } from '../uuid.js'

test('entry bans reject IP-mapped and canonical UUID matches and disappear after removal', () => {
  const runtime = new Runtime(), disconnected = []
  runtime.config = { identity: { enabled: false } }
  runtime.disconnect = (client, reason) => disconnected.push({ client, reason })
  const client = { ip: '::ffff:203.0.113.7', UUID: '11111111-1111-4111-8111-111111111111' }
  runtime.setSessionBans([{ kind: 'ip', value: '203.0.113.7', reason: 'reason' }])
  assert.equal(runtime.identityName(client, 'claim'), '')
  assert.match(disconnected[0].reason, /reason/)
  runtime.setSessionBans([{ kind: 'uuid', value: accountUuid(client.UUID), reason: 'device' }])
  assert.equal(runtime.identityName(client, 'different-name'), '')
  runtime.setSessionBans([])
  assert.equal(runtime.identityName(client, 'claim'), 'claim')
  assert.throws(() => runtime.setSessionBans([{ kind: 'account', value: 'claim', reason: '' }]))
})

test('pre-entry runtime can reissue password prompt but cannot claim to deliver game chat', async () => {
  const runtime = new Runtime(), sent = []
  runtime.config = { identity: { enabled: true, loginMethod: 'password' } }
  runtime.clients.set('current', { ID: 'current', socket: { destroyed: false }, ingame: false, tswebManaged: { identityLocation: 'before', identity: { state: 'verify' } }, sendDirect: frame => sent.push(frame) })
  await assert.rejects(runtime.playerSession({ action: 'message', sessionId: 'current', message: 'not visible' }), /无法显示聊天/)
  assert.equal((await runtime.playerSession({ action: 'challenge', sessionId: 'current' })).state, 'awaiting-verification')
  assert.deepEqual([...sent[0]], [3,0,37])
  await assert.rejects(runtime.playerSession({ action: 'kick', sessionId: 'gone' }), /连接已结束/)
})
