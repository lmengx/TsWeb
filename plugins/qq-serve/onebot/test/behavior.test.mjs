import { test } from 'node:test'
import assert from 'node:assert/strict'
import { behaviorDefaults, normalizeBehavior } from '../behavior-config.js'
import { drawOnlineLottery } from '../lottery.js'

test('behavior defaults are opt-in, merge partial changes and validate without coercion', () => {
  const defaults = behaviorDefaults()
  assert.equal(defaults.lotteryEnabled, false); assert.equal(defaults.welcomeEnabled, false); assert.equal(defaults.recallPasswordEnabled, false)
  const config = normalizeBehavior({ welcomeEnabled: true, welcomeText: '欢迎' })
  assert.deepEqual(normalizeBehavior({ lotteryEnabled: true }, config), { ...config, lotteryEnabled: true })
  assert.deepEqual(normalizeBehavior(undefined, config), config)
  for (const value of [null, [], { lotteryEnabled: 'true' }, { welcomeText: '长'.repeat(501) }, { welcomeEnabled: true, welcomeText: ' ' }, { welcomeText: String.fromCharCode(0) }]) assert.throws(() => normalizeBehavior(value), { status: 400 })
  assert.equal(normalizeBehavior({ welcomeEnabled: false, welcomeText: '' }).welcomeText, '')
})

test('lottery samples online connections uniformly, filters loading players and cancels stale draws', async () => {
  const servers = { list: async () => [{ id: 'a' }, { id: 'b' }, { id: 'off', enabled: false }], getRaw: id => ({ id }) }
  const tshock = { fetchFor: async () => ({ ok: true, data: { players: [{ username: 'same', state: 10 }, { nickname: 'guest' }, { name: 'loading', state: 2 }, { name: 'gone', active: false }, {}] } }) }
  let choices = 0
  const result = await drawOnlineLottery({ servers, tshock }, { pick: length => { choices++; assert.equal(length, 4); return 3 } })
  assert.equal(choices, 1); assert.equal(result.winner.serverId, 'b'); assert.equal(result.winner.username, 'guest'); assert.equal(result.count, 4)
  choices = 0; let active = true
  const canceled = await drawOnlineLottery({ servers, tshock: { fetchFor: async () => { active = false; return { ok: true, data: { players: [{ name: 'test' }] } } } } }, { active: () => active, pick: () => { choices++; return 0 } })
  assert.equal(canceled, null); assert.equal(choices, 0)
  await assert.rejects(drawOnlineLottery({ servers, tshock: { fetchFor: async () => ({ ok: false }) } }), /未开奖/)
  await assert.rejects(drawOnlineLottery({ servers, tshock: { fetchFor: async () => ({ ok: true, data: { players: [] } }) } }), /没有可参与/)
})
