import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateGiveBatch, executeGiveBatch } from '../give-items.js'

const draft = () => ({ player: 'Alice', items: [{ id: 9, amount: 5, prefix: 81 }, { id: 19, amount: 7, prefix: 0 }] })
const ok = { ok: true, status: 200, data: { status: '200', response: '已给予' } }

test('give batch validates every item before sending, preserves order, quantities and prefixes', async () => {
  const calls = []
  const result = await executeGiveBatch(draft(), async cmd => { calls.push(cmd); return ok })
  assert.deepEqual(calls, ['/give 9 Alice 5 81', '/give 19 Alice 7'])
  assert.deepEqual({ total: result.total, succeeded: result.succeeded, failed: result.failed, unknown: result.unknown, notSent: result.notSent },
    { total: 2, succeeded: 2, failed: 0, unknown: 0, notSent: 0 })
  assert.deepEqual(result.results.map(row => row.status), ['success', 'success'])
})

for (const [name, change] of [
  ['empty list', d => { d.items = [] }], ['too many items', d => { d.items = Array.from({ length: 101 }, (_, i) => ({ id: i + 1, amount: 1 })) }],
  ['duplicate ID', d => { d.items[1].id = 9 }], ['zero ID', d => { d.items[1].id = 0 }], ['string ID', d => { d.items[1].id = '19' }],
  ['overflow ID', d => { d.items[1].id = 2147483648 }], ['zero amount', d => { d.items[1].amount = 0 }],
  ['fractional amount', d => { d.items[1].amount = 1.5 }], ['overflow amount', d => { d.items[1].amount = 2147483648 }],
  ['invalid prefix', d => { d.items[1].prefix = 85 }], ['fractional prefix', d => { d.items[1].prefix = 1.5 }],
  ['empty player', d => { d.player = ' ' }], ['control in player', d => { d.player = 'Alice\n/give 1 Bob' }],
  ['missing item', d => { d.items[1] = null }],
]) test(`give batch rejects ${name} before the first mutation`, async () => {
  const give = draft(); change(give)
  let calls = 0
  await assert.rejects(executeGiveBatch(give, async () => { calls++; return ok }), error => error.status === 400)
  assert.equal(calls, 0)
})

test('give batch safely quotes player names and permits future catalog IDs without a stale catalog limit', () => {
  const give = draft(); give.player = 'Alice "A" \\ B'; give.items[0].id = 7000
  assert.equal(validateGiveBatch(give)[0].cmd, `/give 7000 ${JSON.stringify(give.player)} 5 81`)
  assert.equal(validateGiveBatch({ player: 'Alice', items: [{ id: 9, amount: 2147483647 }] })[0].prefix, 0)
})

test('give batch executes sequentially and retains clear failures alongside successes', async () => {
  let active = 0, index = 0
  const result = await executeGiveBatch(draft(), async () => {
    assert.equal(active++, 0)
    await Promise.resolve(); active--
    return index++ ? { ok: true, status: 200, data: { status: '400', error: '玩家已离线' } } : ok
  })
  assert.equal(result.succeeded, 1); assert.equal(result.failed, 1)
  assert.match(result.results[1].message, /离线/)
})

for (const [name, reply] of [
  ['HTTP 500', { ok: false, status: 500, data: { error: 'down' } }],
  ['timeout', { ok: false, status: 408 }], ['missing HTTP status', { ok: false }],
  ['missing body', { ok: true, status: 200, data: null }], ['empty body', { ok: true, status: 200, data: {} }],
  ['array body', { ok: true, status: 200, data: [] }], ['missing reply', undefined], ['thrown connection error', new Error('connection reset')],
  ['malformed status', { ok: true, status: 200, data: { status: 'invalid', response: 'ok' } }],
  ['null status', { ok: true, status: 200, data: { status: null } }],
]) test(`give batch stops after uncertain ${name}, without retries or later mutations`, async () => {
  let calls = 0
  const result = await executeGiveBatch(draft(), async () => { calls++; if (reply instanceof Error) throw reply; return reply })
  assert.equal(calls, 1)
  assert.deepEqual(result.results.map(row => row.status), ['unknown', 'not-sent'])
  assert.equal(result.unknown, 1); assert.equal(result.notSent, 1)
})

test('give batch treats explicit HTTP rejection as failed and continues with the next item', async () => {
  let calls = 0
  const result = await executeGiveBatch(draft(), async () => ++calls === 1 ? { ok: false, status: 403, data: { error: '权限不足' } } : ok)
  assert.equal(calls, 2)
  assert.deepEqual(result.results.map(row => row.status), ['failed', 'success'])
})

test('HTTP 200 text errors and ambiguous command output cannot be reported as delivered', async () => {
  for (const [response, status] of [['玩家不存在','failed'], ['ok','unknown'], ['Gave Bob 5 Wood.', 'unknown']]) {
    const result = await executeGiveBatch(draft(), async () => ({ ok: true, status: 200, data: { status: '200', response } }))
    assert.equal(result.succeeded, 0)
    assert.equal(result.results[0].status, status)
  }
})
