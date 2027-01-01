import test from 'node:test'
import assert from 'node:assert/strict'
import { availableSteps, createInitSession } from '../ui/flow.js'
const step = (key, extra = {}) => ({ key, title: key, requires: [key + '.read'], ...extra })

test('third-party steps are ordered and filtered by declared permissions without a fixed plugin list', () => {
  const definitions = [step('custom:two', { order: 2 }), step('custom:one', { order: 1 }), step('hidden')]
  assert.deepEqual(availableSteps(definitions, { 'custom:two.read': true, 'custom:one.read': true }).map(s => s.key), ['custom:one','custom:two'])
  assert.deepEqual(availableSteps(definitions), [])
})

test('session calls only registered providers and scopes all requests to the target server', async () => {
  const calls = []
  const definitions = [step('external:settings', { load: ({ request }) => request('/external/read'), initial: d => d.value,
    validate: d => typeof d === 'boolean', save: ({ request, draft }) => request('/external/save', { enabled: draft }) })]
  const session = createInitSession(async (url, options) => { calls.push({ url, ...options }); return { value: true } }, 'other-server', undefined, definitions)
  const loaded = await session.load({ audience: 'public' })
  assert.equal(loaded['external:settings'].draft, true)
  const result = await session.save({ 'external:settings': false }, {})
  assert.equal(result.success, true)
  assert.ok(calls.every(call => call.headers['x-server-id'] === 'other-server'))
  assert.deepEqual(calls.map(call => call.url), ['/external/read','/external/save'])
})

test('failed saves remain visible and only failed provider steps are retried', async () => {
  let fail = true; const calls = []
  const definitions = ['a','b'].map(key => step(key, { save: async () => { calls.push(key); if (key === 'b' && fail) throw new Error('同步失败'); return { needsRestart: key === 'a' } } }))
  const session = createInitSession(() => {}, 'target', undefined, definitions)
  const first = await session.save({}, {})
  assert.equal(first.success, false); assert.equal(first.needsRestart, true)
  assert.equal(first.results[1].error, '同步失败')
  fail = false
  assert.equal((await session.save({}, {})).success, true)
  assert.deepEqual(calls, ['a','b','b'])
})

test('invalid provider choices prevent every write', async () => {
  let called = false
  const session = createInitSession(() => {}, 'target', undefined, [step('one', { validate: d => typeof d === 'boolean', save: () => { called = true } })])
  await assert.rejects(session.save({ one: null }, {}), /请完成/)
  assert.equal(called, false)
})

test('reloading a failed provider refreshes its version without rerunning successful providers', async () => {
  let version = 'old', failRead = false, goodWrites = 0
  const session = createInitSession(() => {}, 'target', undefined, [
    step('good', { save: () => { goodWrites++; return {} } }),
    step('conflict', { load: () => { if (failRead) throw new Error('read failed'); return { version } },
      initial: () => null, validate: d => typeof d === 'boolean',
      save: ({ data }) => { if (data.version !== version) throw new Error('409'); return {} } }),
  ])
  await session.load({}); version = 'new'
  assert.equal((await session.save({ conflict: true }, {})).success, false)
  failRead = true
  await assert.rejects(session.reload('conflict', {}), /read failed/)
  failRead = false
  assert.deepEqual(await session.reload('conflict', {}), { key: 'conflict', data: { version: 'new' }, draft: null })
  assert.equal((await session.save({ conflict: false }, {})).success, true)
  assert.equal(goodWrites, 1)
  await assert.rejects(session.reload('good', {}), /无需重新读取/)
  await assert.rejects(session.reload('conflict', {}), /无需重新读取/)
})

test('a provider removed during reload cannot complete recovery', async () => {
  let active = true
  const session = createInitSession(() => {}, 'target', undefined, [step('one', {
    load: async () => { active = false; return {} }, save: () => ({}),
  })], { isActive: () => active })
  await assert.rejects(session.reload('one', {}), /流程已变化/)
})

test('load errors preserve provider titles and logical API failures are not success', async () => {
  const session = createInitSession(async () => ({ status: '500', error: '上游失败' }), 'target', undefined,
    [step('custom', { load: ({ request }) => request('/read') })])
  await assert.rejects(session.load({}), /custom：上游失败/)
})

test('plugin removal during execution cancels following calls and never reports success', async () => {
  let active = true; const calls = []
  const session = createInitSession(async url => { calls.push(url); active = false; return {} }, 'target', undefined,
    [step('custom', { save: async ({ request }) => { await request('/one'); await request('/two') } })], { isActive: () => active })
  await assert.rejects(session.save({}, {}), /流程已变化/)
  assert.deepEqual(calls, ['/one'])
})

test('cancellation and absent providers never perform fallback configuration writes', async () => {
  const calls = [], controller = new AbortController()
  const session = createInitSession(async url => { calls.push(url) }, 'target', controller.signal, [])
  assert.deepEqual(await session.load({}), {})
  assert.equal((await session.save({}, {})).success, true)
  controller.abort()
  await assert.rejects(session.save({}, {}), { name: 'AbortError' })
  assert.deepEqual(calls, [])
})
