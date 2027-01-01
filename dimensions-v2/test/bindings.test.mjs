import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { defaults, validateConfig } from '../../plugins/dimensions/config.js'
import { installedBindings, baseEntries, checkBindings, planBindings, configurePeer } from '../bindings.mjs'

test('兼容 2.0.3 预装后启用和下发后停用的实际生效状态，优先采用 2.0.4 已提交的绑定', () => {
  const a = peer(1),
    b = peer(2)
  a.target.enabled = false
  const config = { targets: [a.target] },
    backends = { [a.target.serverId]: a.backend }
  const targets = [
    { ...a.target, enabled: true, bridgeKey: 'ignored' },
    { ...b.target, enabled: false },
  ]
  const legacy = { additions: [b], policy: { advanced: { settings: { targets } } } }
  const rows = installedBindings(config, backends, legacy)
  assert.deepEqual(
    rows.map((r) => r.target.enabled),
    [true, false],
  )
  assert.equal(rows[0].target.bridgeKey, a.target.bridgeKey)
  assert.equal(rows[1].backend, b.backend)
  assert.deepEqual(installedBindings(config, backends, { ...legacy, bindings: [] }), [])
})

const control = 18000
const managementKey = 'f'.repeat(64)
function peer(n) {
  const id = 'world' + n
  return {
    target: {
      id,
      serverId: 'node' + n,
      name: id,
      command: id,
      enabled: true,
      entry: true,
      hidden: false,
      host: '127.0.0.1',
      port: 7800 + n,
      allowDirect: false,
      backupUsers: false,
      archiveGroupId: '',
      sscMode: 'local',
      bridgeKey: String(n).repeat(64),
      backendReady: true,
    },
    backend: { endpoint: 'http://127.0.0.1:' + (8000 + n), token: 'fixture-' + n },
  }
}

// Pass public settings through the same normalization as the panel.
function settings(targets, managed = true) {
  const fallbackId = targets.find((t) => t.enabled)?.id ?? ''
  const identity = {
    enabled: managed,
    archiveGroups: [
      { id: 'a', name: '组一' },
      { id: 'b', name: '组二' },
    ],
  }
  return validateConfig({ ...defaults(), targets, identity, fallbackId, enabled: !!fallbackId })
}

function plan(previous, targets, retired = [], addition) {
  const before = settings(previous.map((x) => x.target))
  const after = settings(targets)
  const result = planBindings(previous, retired, before, after, addition)
  checkBindings(result.entries, after, control, managementKey)
  return result
}

test('单个移除和批量移除保留剩余绑定的顺序与配对信息，撤销队列不重复', () => {
  const [a, b, c, d] = [1, 2, 3, 4].map(peer)
  const config = { targets: [a.target, b.target, c.target, d.target] }
  const previous = baseEntries(
    config,
    Object.fromEntries([d, a, b, c].map((x) => [x.target.serverId, x.backend])),
  )
  const one = plan(previous, [d.target, a.target, c.target])
  assert.deepEqual(
    one.entries.map((e) => e.backend),
    [d.backend, a.backend, c.backend],
  )
  assert.deepEqual(one.detached, [{ ...b, pending: true }])
  assert.deepEqual(one.changed, [])
  const batch = plan(one.entries, [a.target], one.retired)
  assert.deepEqual(
    batch.detached.map((e) => e.target.id),
    [d.target.id, c.target.id],
  )
  assert.deepEqual(batch.retired, [...one.retired, ...batch.detached])
  assert.equal(batch.entries[0].target.backendReady, true)
  assert.equal(one.retired.length, 1)
})

test('关闭入口后可清空绑定，空表重复保存保留待撤销项', () => {
  const previous = [peer(1), peer(2)]
  const cleared = plan(previous, [])
  assert.deepEqual(cleared.entries, [])
  assert.deepEqual(
    cleared.retired,
    previous.map((x) => ({ ...x, pending: true })),
  )
  assert.deepEqual(cleared.detached, cleared.retired)
  assert.deepEqual(plan([], [], cleared.retired), {
    entries: [],
    changed: [],
    detached: [],
    retired: cleared.retired,
  })
  assert.deepEqual(plan([], []).retired, [])
})

test('停用后保留原绑定，确认撤销前禁止重新启用，确认后重新核对子服', () => {
  const a = peer(1),
    b = peer(2)
  const off = { ...a.target, enabled: false }
  const stopped = plan([a, b], [off, b.target])
  assert.equal(stopped.entries[0].target.enabled, false)
  assert.deepEqual(stopped.detached, [{ ...a, pending: true }])
  const repeat = plan(stopped.entries, [off, b.target], stopped.retired)
  assert.deepEqual(repeat.detached, [])
  assert.throws(() => plan(repeat.entries, [a.target, b.target], repeat.retired), /撤销/)
  const confirmed = [{ ...a, pending: false }]
  const resumed = plan(repeat.entries, [a.target, b.target], confirmed)
  assert.deepEqual(resumed.retired, [])
  assert.equal(resumed.changed.length, 1)
  assert.ok(resumed.changed[0].ownership)
  assert.equal(resumed.changed[0].adding, false)
  assert.equal(resumed.changed[0].restoring, true)
  assert.equal(resumed.entries[0].target.backendReady, false)
  assert.equal(resumed.entries[0].target.bridgeKey, a.target.bridgeKey)
  assert.deepEqual(resumed.entries[0].backend, a.backend)
  assert.deepEqual(plan(repeat.entries, [b.target], confirmed).detached, [])
})

test('同一世界 ID 改绑到另一子服时分别撤销旧配对和核对新配对', () => {
  const old = peer(1),
    next = peer(2)
  next.target.id = old.target.id
  assert.throws(() => plan([old], [next.target]), /配对/)
  const rebound = plan([old], [next.target], [], next)
  assert.deepEqual(rebound.detached, [{ ...old, pending: true }])
  assert.deepEqual(rebound.retired, rebound.detached)
  assert.equal(rebound.changed.length, 1)
  assert.ok(rebound.changed[0].adding)
  assert.equal(rebound.changed[0].restoring, false)
  assert.deepEqual(rebound.entries[0].backend, next.backend)
  assert.equal(rebound.entries[0].target.bridgeKey, next.target.bridgeKey)
  assert.equal(rebound.entries[0].target.backendReady, false)
})

test('已删除的子服须先完成撤销，再经向导以原配对恢复', () => {
  const a = peer(1),
    other = peer(2)
  const { retired } = plan([a], [])
  assert.throws(() => plan([], [a.target], retired, a), /撤销/)
  retired[0].pending = false
  assert.throws(() => plan([], [a.target], retired), /配对/)
  const mismatch = { ...a, target: { ...a.target, bridgeKey: other.target.bridgeKey } }
  assert.throws(() => plan([], [a.target], retired, mismatch), /密钥/)
  const restored = plan([], [a.target], retired, a)
  assert.deepEqual(restored.retired, [])
  assert.equal(restored.changed[0].adding, true)
  assert.equal(restored.changed[0].restoring, true)
  assert.equal(restored.entries[0].target.backendReady, false)
  assert.equal(retired.length, 1)
})

test('表单不能指定桥接密钥、REST 地址、令牌、角色来源或同步状态', () => {
  const a = peer(1),
    other = peer(2)
  a.target.backendReady = false
  const row = {
    ...a.target,
    ...other.backend,
    backend: other.backend,
    bridgeKey: other.target.bridgeKey,
    sscMode: 'client',
    backendReady: true,
    host: 'game.example.test',
    port: 7950,
  }
  const after = settings([row])
  for (const key of ['backend', 'endpoint', 'token', 'bridgeKey', 'sscMode', 'backendReady'])
    assert.ok(!(key in after.targets[0]))
  // The planner independently pins installation metadata even for a raw row.
  const result = planBindings([a], [], settings([a.target]), { ...after, targets: [row] })
  assert.deepEqual(result.entries[0].backend, a.backend)
  const actual = result.entries[0].target
  assert.equal(actual.bridgeKey, a.target.bridgeKey)
  assert.equal(actual.sscMode, 'local')
  assert.equal(actual.backendReady, false)
  assert.equal(actual.host, row.host)
  assert.equal(actual.port, row.port)
  assert.equal(result.changed[0].address, true)
  assert.throws(() => plan([], [row], [], other), /配对/)
  assert.throws(() => plan([a], [row], [], a), /不匹配/)
})

test('加入、换组及退出共享存档均重新核对角色来源', () => {
  const a = peer(1)
  let previous = [a]
  for (const [archiveGroupId, mode] of [
    ['a', 'shared'],
    ['b', 'shared'],
    ['', 'auto'],
  ]) {
    const next = plan(previous, [{ ...a.target, archiveGroupId }])
    assert.equal(next.changed.length, 1)
    assert.equal(next.changed[0].ownership, true)
    assert.equal(next.entries[0].target.sscMode, mode)
    assert.equal(next.entries[0].target.archiveGroupId, archiveGroupId)
    assert.equal(next.entries[0].target.backendReady, false)
    assert.deepEqual(next.detached, [])
    previous = next.entries
  }
  assert.equal(a.target.sscMode, 'local')
  assert.equal(a.target.archiveGroupId, '')
})

test('备份可以独立开启，允许直连时必须备份，切换无需更换角色来源', () => {
  const a = peer(1)
  a.target.sscMode = 'client'
  let previous = [a]
  for (const [allowDirect, backupUsers] of [
    [false, true],
    [true, true],
    [false, true],
    [false, false],
  ]) {
    const next = plan(previous, [{ ...a.target, allowDirect, backupUsers }])
    assert.equal(next.changed.length, 1)
    assert.equal(next.changed[0].ownership, false)
    const target = next.entries[0].target
    assert.equal(target.allowDirect, allowDirect)
    assert.equal(target.backupUsers, backupUsers)
    assert.equal(target.sscMode, 'client')
    assert.equal(target.backendReady, false)
    previous = next.entries
  }
  assert.throws(() => plan(previous, [{ ...a.target, allowDirect: true, backupUsers: false }]), /备份/)
})

test('中心账号开关变化只重新核对启用中的子服', () => {
  const a = peer(1),
    b = peer(2)
  b.target.enabled = false
  const rows = [a.target, b.target]
  for (const enabled of [false, true]) {
    const result = planBindings([a, b], [], settings(rows, !enabled), settings(rows, enabled))
    assert.deepEqual(
      result.changed.map((c) => [c.entry.target.id, c.ownership]),
      [[a.target.id, true]],
    )
    assert.deepEqual(result.detached, [])
  }
})

test('绑定检查拒绝重复密钥、端口冲突和存档模式与分组不一致', () => {
  const a = peer(1),
    b = peer(2)
  const check = (extra) =>
    checkBindings(
      [a, { ...b, target: { ...b.target, ...extra } }],
      settings([a.target, b.target]),
      control,
      managementKey,
    )
  check({})
  for (const bridgeKey of [a.target.bridgeKey, managementKey, 'invalid'])
    assert.throws(() => check({ bridgeKey }), /绑定/)
  for (const port of [a.target.port, 8001, control, 7777]) assert.throws(() => check({ port }), /端口/)
  for (const sscMode of ['auto', 'local', 'client'])
    assert.throws(() => check({ sscMode, archiveGroupId: 'a' }), /绑定/)
  assert.throws(() => check({ sscMode: 'shared' }), /绑定/)
  assert.throws(() => check({ allowDirect: true, backupUsers: false }), /绑定/)
})

function mockBridge(t, entry, overrides = {}) {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, entry.backend.endpoint)
    assert.equal(url.pathname, '/data/dimensions/configure')
    assert.equal(url.searchParams.get('token'), entry.backend.token)
    assert.equal(init.method, 'POST')
    assert.equal(init.redirect, 'error')
    const request = Object.fromEntries(init.body)
    requests.push(request)
    return Response.json({
      status: '200',
      protocol: 1,
      dimension: request.dimension,
      keyId: request.keyId,
      enabled: request.enabled === 'true',
      managed: request.managed === 'true',
      storage: request.storage,
      dryRun: request.dryRun === 'true',
      ...overrides,
    })
  })
  return requests
}

test('桥接预检传递共享组、直连、备份和反代前缀，撤销只发送绑定标识和状态', async (t) => {
  const a = peer(1)
  Object.assign(a.target, { sscMode: 'shared', archiveGroupId: 'a', allowDirect: true, backupUsers: true })
  const cfg = settings([a.target])
  a.backend.hook = ''
  assert.throws(() => checkBindings([a], cfg, control, managementKey), /回连地址/)
  cfg.centerBaseUrl = 'https://center.example.test/proxy'
  checkBindings([a], cfg, control, managementKey)
  const requests = mockBridge(t, a)
  await configurePeer(a, cfg, control, { dryRun: true })
  await configurePeer(a, cfg, control, { revoke: true })
  const identity = {
    dimension: a.target.id,
    serverId: a.target.serverId,
    keyId: createHash('sha256').update(a.target.bridgeKey).digest('hex'),
  }
  assert.deepEqual(requests, [
    {
      ...identity,
      enabled: 'true',
      dryRun: 'true',
      storage: 'shared',
      group: 'a',
      direct: 'true',
      backup: 'true',
      managed: 'true',
      hook: cfg.centerBaseUrl,
      guest: cfg.identity.guestGroup,
    },
    { ...identity, enabled: 'false', dryRun: 'false' },
  ])
})

test('非托管模式仍启用桥接，空组预检只接受子服实际的本地或客户端模式', async (t) => {
  const a = peer(1)
  a.target.sscMode = 'auto'
  const cfg = settings([a.target], false)
  const reply = { storage: 'local' }
  const requests = mockBridge(t, a, reply)
  for (const storage of ['local', 'client']) {
    reply.storage = storage
    const result = await configurePeer(a, cfg, control, { dryRun: true })
    assert.equal(result.storage, storage)
    const request = requests.at(-1)
    assert.equal(request.storage, 'auto')
    assert.equal(request.group, '')
    assert.equal(request.enabled, 'true')
    assert.equal(request.managed, 'false')
    assert.equal(request.hook, 'http://127.0.0.1:' + control)
  }
  for (const storage of ['shared', 'auto', undefined]) {
    reply.storage = storage
    await assert.rejects(configurePeer(a, cfg, control, { dryRun: true }), /未确认/)
  }
})

test('预检拒绝与当前绑定或预期策略不一致的回执', async (t) => {
  const a = peer(1)
  const cfg = settings([a.target])
  const reply = {}
  mockBridge(t, a, reply)
  for (const [key, value] of Object.entries({
    dimension: 'other',
    keyId: 'other',
    enabled: false,
    managed: false,
    storage: 'client',
    dryRun: false,
    protocol: 2,
  })) {
    reply[key] = value
    await assert.rejects(configurePeer(a, cfg, control, { dryRun: true }), /未确认/)
    delete reply[key]
  }
  reply.status = '409'
  await assert.rejects(configurePeer(a, cfg, control, { dryRun: true }), /拒绝/)
})
