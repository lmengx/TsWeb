import test from 'node:test'
import assert from 'node:assert/strict'
import { verifySetup } from '../readiness.js'
import { Context } from '@deepseek-ai/cordis'
import { TshockService } from '../../servers/index.js'

function fixture() {
  const records = [], expected = { moduleId: 'current-build' }, instance = {}
  const base = { enabled: true, sync: {} }, reports = new Map()
  let adds = 0
  const ctx = {
    servers: { list: async () => records, getRaw: id => records.find(r => r.id === id),
      add: async data => { adds++; const s = { ...data, id: 'one' }; records.push(s); return s },
      update: async (id, patch) => Object.assign(records.find(r => r.id === id), patch) },
    tshock: { testConnectionWith: async () => ({ success: true }), getServerInstance: () => instance },
    plugins: { get: () => base, sync: { reports, poke() {} } },
  }
  const input = { host: 'localhost', port: 7878, apiKey: 'test', name: '测试服' }
  const verify = () => verifySetup(ctx, input, expected, { timeout: 0 })
  function ready() {
    instance.receiverSession = 'fresh-session'
    instance.receiverIdentity = { moduleId: expected.moduleId, instances: 1 }
    base.sync.one = { phase: 'synced', desiredHash: 'hash', installedHash: 'hash', runningHash: 'hash' }
    reports.set('one', { sessionId: instance.receiverSession, plugins: new Map([['base', { runningHash: 'hash', installedHash: 'hash' }]]) })
  }
  return { ctx, input, expected, instance, base, reports, verify, ready, records, adds: () => adds }
}
test('REST success alone remains pending; concurrent retries register only once', async () => {
  const f = fixture(), results = await Promise.all([f.verify(), f.verify(), f.verify()])
  assert.equal(f.adds(), 1)
  assert.ok(results.every(r => r.success === false && r.pending === true && r.serverId === 'one'))
  f.ready(); assert.equal((await f.verify()).ready, true); assert.equal(f.adds(), 1)
})
test('old, mismatched and duplicate receivers cannot complete onboarding', async () => {
  for (const identity of [null, { moduleId: 'old-build', instances: 1 }, { moduleId: 'current-build', instances: 2 }]) {
    const f = fixture(); f.ready(); f.instance.receiverIdentity = identity
    const result = await f.verify()
    assert.equal(result.success, false); assert.match(result.error, /版本|不一致|多个/)
  }
})
test('stale session, pending Base, missing/disabled Base, and hash mismatches cannot report success', async () => {
  for (const mutate of [
    f => { f.reports.get('one').sessionId = 'old-session' },
    f => { f.base.sync.one.phase = 'applying' },
    f => { f.base.sync.one.runningHash = 'old-hash' },
    f => { f.base.sync.one.installedHash = 'old-hash' },
    f => { f.base.sync.one.desiredHash = null },
    f => { f.reports.get('one').plugins.clear() },
    f => { f.reports.get('one').plugins.get('base').installedHash = 'old-hash' },
    f => { f.base.enabled = false },
  ]) {
    const f = fixture(); f.ready(); mutate(f)
    assert.equal((await f.verify()).success, false)
  }
})
test('waits for actual Base convergence on the same persistent receiver session', async () => {
  const f = fixture(); f.ready(); f.base.sync.one.phase = 'applying'
  const timer = setTimeout(() => { f.base.sync.one.phase = 'synced' }, 20)
  try {
    const result = await verifySetup(f.ctx, f.input, f.expected, { timeout: 300, interval: 10 })
    assert.equal(result.ready, true); assert.equal(f.adds(), 1)
  } finally { clearTimeout(timer) }
})

test('receiver connected before world startup explains the required action and resumes after startup', async () => {
  const f = fixture(); f.ready()
  f.base.sync.one.phase = 'checking'
  f.reports.clear()
  f.instance.cache = { status: { world: '', port: 7777 } }
  const pending = await f.verify()
  assert.equal(pending.pending, true)
  assert.match(pending.error, /世界未启动不应阻止插件下发/)
  assert.doesNotMatch(pending.error, /正在热加载/)
  f.instance.cache.status.world = 'Test World'
  const checking = await f.verify()
  assert.match(checking.error, /等待游戏服返回插件清单/)
  assert.doesNotMatch(checking.error, /正在热加载/)
  f.ready()
  assert.equal((await f.verify()).ready, true)
  assert.equal(f.adds(), 1)
})

test('verified staged Base completes registration without claiming it is running', async () => {
  const f = fixture(); f.ready()
  f.base.sync.one.phase = 'staged'
  f.base.sync.one.runningHash = null
  const actual = f.reports.get('one').plugins.get('base')
  actual.runningHash = null
  actual.activation = 'waiting-for-world'
  const result = await f.verify()
  assert.equal(result.success, true)
  assert.equal(result.ready, false)
  assert.equal(result.deployed, true)
  assert.equal(result.activation, 'waiting-for-world')
  for (const mutate of [
    () => { actual.installedHash = 'wrong' },
    () => { actual.activation = null },
    () => { f.reports.get('one').sessionId = 'stale' },
  ]) {
    mutate(); assert.equal((await f.verify()).success, false)
    actual.installedHash = 'hash'; actual.activation = 'waiting-for-world'
    f.reports.get('one').sessionId = f.instance.receiverSession
  }
  f.ready()
  assert.equal((await f.verify()).ready, true)
})
test('bad REST credentials do not add records and invalid input is refused', async () => {
  const f = fixture()
  f.ctx.tshock.testConnectionWith = async () => ({ success: false, error: 'bad token' })
  await assert.rejects(f.verify(), /bad token/)
  assert.equal(f.adds(), 0)
  assert.equal((await verifySetup(f.ctx, { ...f.input, port: 0 }, f.expected)).success, false)
})

test('server metadata updates retain the exact SSE instance and receiver identity', () => {
  const tshock = new TshockService(new Context())
  const server = { id: 'one', host: 'localhost', port: 7878, token: 'test' }
  const original = tshock.registerServer(server)
  original.receiverSession = 'active'
  original.receiverIdentity = { moduleId: 'current-build', instances: 1 }
  const updated = tshock.registerServer({ ...server, name: 'renamed' })
  assert.equal(updated, original)
  assert.equal(updated.receiverIdentity.moduleId, 'current-build')
  assert.equal(updated.receiverSession, 'active')
  original.lastSeen = 123
  assert.equal(tshock.getServerInstance('one').lastSeen, 123)
})
