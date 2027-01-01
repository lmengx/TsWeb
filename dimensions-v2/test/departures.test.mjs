import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { CenterCoordinator } from '../../plugins/dimensions/center-service.js'
import { departures } from '../departures.mjs'

test('100 人断线按序分批交档，单人失败不会阻塞队尾或占用额外名额', async () => {
  const { scheduleDeparture } = departures()
  const started = []
  let active = 0,
    peak = 0
  const results = await Promise.allSettled(
    Array.from({ length: 100 }, (_, i) =>
      scheduleDeparture(async () => {
        started.push(i)
        peak = Math.max(++active, peak)
        await setImmediate()
        active--
        if (i === 1) throw Error('conflict')
      }),
    ),
  )
  assert.deepEqual(
    started,
    Array.from({ length: 100 }, (_, i) => i),
  )
  assert.equal(results.filter((r) => r.status === 'rejected').length, 1)
  assert.equal(peak, 4)
  assert.equal(active, 0)
})

function fixture(remote) {
  const service = {
    ...departures(),
    state: {
      config: {
        identity: { enabled: true },
        targets: [{ id: 'a', serverId: 'a', archiveGroupId: 'shared' }],
      },
    },
    ctx: { paths: { dataOf: () => '.' } },
    remote,
  }
  const coordinator = new CenterCoordinator(service)
  const s = { accountId: 'player', sessionId: 'test', targetId: 'a', fence: 7 }
  coordinator.center.sessions.set(s.accountId, s)
  coordinator.attempts.set(s.sessionId, { authenticated: true, accountId: s.accountId })
  return { coordinator, s, service }
}

function localFixture() {
  let local
  const { coordinator, s, service } = fixture(async (server, route, data) => {
    assert.equal(server, 'server-A')
    assert.equal(route, '/data/dimensions/session/flush')
    assert.equal(data.localId, '13')
    return { local }
  })
  Object.assign(service.state.config.targets[0], {
    serverId: 'server-A',
    archiveGroupId: '',
    sscMode: 'local',
  })
  const valid = {
    serverId: 'server-A',
    accountId: s.accountId,
    localId: 13,
    sessionId: s.sessionId,
    fence: 7,
    digest: 'e'.repeat(64),
  }
  coordinator.center.state.mappings = [
    { serverId: 'server-B', accountId: s.accountId, localId: 17 },
    { serverId: 'server-A', accountId: s.accountId, localId: 13 },
  ]
  service.scheduleDeparture = (fn) => fn()
  return {
    coordinator,
    s,
    reply: (patch) => {
      local = { ...valid, ...patch }
    },
  }
}

test('独立 SSC 必须确认原服、原账号、原角色、原会话和写入结果，重查仍使用原代次', async () => {
  const { coordinator, s, reply } = localFixture()
  for (const patch of [
    { serverId: 'server-B' },
    { accountId: 'other' },
    { localId: 17 },
    { sessionId: 'new' },
    { fence: 6 },
    { digest: null },
    { pending: {} },
    { unused: true, digest: null },
  ]) {
    reply(patch)
    await assert.rejects(coordinator.flush(s), /未确认/)
  }
  await coordinator.depart(s.sessionId)
  assert.equal(coordinator.center.sessions.get(s.accountId), s)
  assert.equal(coordinator.pendingSaves.get(s).departed, true)
  coordinator.center.find = () => ({ id: s.accountId })
  const login = { name: 'Player', uuid: 'new', sessionId: 'next', ip: '127.0.0.1' }
  await assert.rejects(coordinator.begin(login), /未确认/)
  assert.equal(coordinator.center.sessions.get(s.accountId), s)
  reply({})
  coordinator.center.trusted = () => false
  assert.equal((await coordinator.begin(login)).state, 'verify')
  assert.equal(coordinator.center.sessions.has(s.accountId), false)
  assert.equal(coordinator.pendingSaves.has(s), false)
})

test('只有同代次尚未进服且子服确认未使用的授权可以免写角色', async () => {
  const { coordinator, s, reply } = localFixture()
  coordinator.attempts.get(s.sessionId).unvisitedFence = s.fence
  reply({ unused: true, digest: null })
  await coordinator.depart(s.sessionId)
  assert.equal(coordinator.center.sessions.has(s.accountId), false)
})

test('快速重连先等旧连接离服，离服重查不得改成在线切服或踢出请求', async () => {
  const { coordinator, s, reply } = localFixture()
  const { service } = coordinator
  coordinator.center.find = () => ({ id: s.accountId })
  coordinator.center.trusted = () => true
  coordinator.attempts.get(s.sessionId).uuid = 'same'
  s.kind = 'proxy'
  const requests = []
  const remote = service.remote
  service.remote = (...args) => {
    requests.push(args[2])
    return remote(...args)
  }
  service.reconnectWindow = async () => {
    reply({ fence: 6 })
    await coordinator.dispatch('depart', { sessionId: s.sessionId })
    reply({})
  }
  coordinator.complete = async () => {
    assert.equal(coordinator.center.sessions.has(s.accountId), false)
    return 'ok'
  }
  const next = { name: 'Player', uuid: 'same', sessionId: 'next', ip: '127.0.0.1' }
  assert.equal(await coordinator.begin(next), 'ok')
  assert.deepEqual(
    requests,
    Array(2).fill({ sessionId: s.sessionId, fence: '7', localId: '13', kick: 'false', departing: 'true' }),
  )
})

test('旧连接仍活跃时同一设备也不能抢占独立 SSC', async () => {
  const { coordinator, s } = localFixture()
  coordinator.center.find = () => ({ id: s.accountId })
  coordinator.center.trusted = () => true
  coordinator.attempts.get(s.sessionId).uuid = 'same'
  s.kind = 'proxy'
  coordinator.service.state.config.identity.mainCity = { enabled: false }
  coordinator.service.reconnectWindow = async () => {}
  const next = { name: 'Player', uuid: 'same', sessionId: 'next', ip: '127.0.0.1' }
  assert.equal((await coordinator.begin(next)).state, 'kick')
  assert.equal(coordinator.center.sessions.get(s.accountId), s)
})

test('最后一批玩家离线超过旧的 920 毫秒窗口仍只查询回执，等待响应不能放行', async () => {
  const { coordinator, s, reply } = localFixture()
  const seen = []
  const remote = coordinator.service.remote
  coordinator.service.remote = (...args) => {
    seen.push(args[2])
    return seen.length < 5 ? { waiting: true } : remote(...args)
  }
  reply({})
  await coordinator.depart(s.sessionId)
  assert.equal(seen.length, 5)
  assert.ok(
    seen.every((req) => req.departing === 'true' && req.fence === '7' && req.sessionId === s.sessionId),
  )
  assert.equal(coordinator.center.sessions.has(s.accountId), false)
  assert.equal(coordinator.pendingSaves.has(s), false)
})

test('离线桥接忙后只重查原代次，提交和确认各一次', async () => {
  const calls = []
  const { coordinator, s, service } = fixture(async (target, path, data) => {
    calls.push({ target, path, data })
    if (calls.length === 1) throw Object.assign(Error('busy'), { status: 409 })
    return { revision: 1, data: { health: 100 } }
  })
  let writes = 0,
    acks = 0
  coordinator.center.saveArchive = async () => {
    writes++
  }
  service.ackArchive = async () => {
    acks++
  }
  await coordinator.depart('test')
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], calls[1])
  assert.equal(calls[1].data.fence, '7')
  assert.equal(writes, 1)
  assert.equal(acks, 1)
  assert.equal(coordinator.center.sessions.has(s.accountId), false)
})

test('存档提交与观察值冲突时不重试、不确认，保留原会话', async () => {
  let reads = 0,
    writes = 0,
    acks = 0
  const { coordinator, s, service } = fixture(async () => {
    reads++
    return { revision: 1, data: { inventory: [] } }
  })
  service.verifyHandoff = () => {
    throw Object.assign(Error('mismatch'), { status: 503 })
  }
  coordinator.center.saveArchive = async () => {
    writes++
  }
  service.ackArchive = async () => {
    acks++
  }
  await coordinator.depart('test')
  assert.deepEqual([reads, writes, acks], [1, 0, 0])
  assert.equal(coordinator.center.sessions.get(s.accountId), s)
  assert.equal(coordinator.pendingSaves.get(s).departed, true)
  assert.equal(coordinator.pendingSaves.get(s).write.fence, 7)
})
