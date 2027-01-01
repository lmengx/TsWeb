import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OnlineStatsService } from '../../plugins/online-stats/index.js'

function fixture(reply) {
  const service = Object.create(OnlineStatsService.prototype)
  const publicServer = { id: 'alpha', name: 'Test', enabled: true }
  const rawServer = { ...publicServer, token: 'private-test-token' }
  const calls = []
  service.servers = { list: async () => [publicServer], getRaw: id => id === 'alpha' ? rawServer : null }
  service.tshock = { fetchFor: async (server, path, params) => {
    calls.push({ server, path, params })
    assert.equal(server.token, rawServer.token)
    return reply(path)
  } }
  service.serverHalfState = new Map()
  service.currentCache = new Map()
  service.snapshots = new Map()
  return { service, calls }
}

test('online statistics resolve private credentials without exposing them in aggregate responses', async () => {
  const { service, calls } = fixture(path => ({ ok: true, status: 200, data:
    path.includes('/status') ? { playercount: 1, maxplayers: 8 }
      : path.includes('/hourly') ? { hours: [] }
      : { ranking: [{ name: 'Alice', value: 12 }], total: 1 },
  }))
  const result = {
    ranking: await service.getRankingStats('alpha'),
    hourly: await service.getHourly('alpha', '2026-10-13'),
    current: await service.getCurrent('alpha'),
  }
  assert.equal(result.ranking.ranking[0].value, 12)
  assert.equal(result.current.total, 1)
  assert.equal(calls.length, 3)
  assert.doesNotMatch(JSON.stringify(result), /private-test-token/)
})

test('online statistics retain upstream authentication errors instead of assuming missing permission', async () => {
  const { service } = fixture(() => ({ ok: false, status: 403, data: { error: 'Invalid token' } }))
  await assert.rejects(service.getRankingStats('alpha'), error => {
    assert.match(error.message, /Invalid token/)
    assert.doesNotMatch(error.message, /data.rest.invsee/)
    return true
  })
})

test('hourly statistics separate concurrent connections from logged-in activity and keep legacy data', async () => {
  const { service } = fixture(() => ({ ok: true, data: {
    server_hour_ts: 2026121918,
    hours: [
      { hour_ts: 2026121917, online_players: ['Old'] },
      { hour_ts: 2026121918, online_players: ['Red Fox', 'Guest', 'Guest'], latest_players: [],
        activity_players: ['Red Fox', 'Late'], legacy: false },
    ],
  } }))
  const { hours, server_hour_ts } = await service.getHourly('alpha', '2026-12-19')
  assert.equal(server_hour_ts, 2026121918)
  assert.deepEqual(hours[0].activity_players, ['Old'])
  assert.equal(hours[0].legacy, true)
  assert.equal(hours[1].count, 3)
  assert.equal(hours[1].latest_count, 0)
  assert.equal(hours[1].legacy, false)
  assert.deepEqual(hours[1].activity_players, ['Late', 'Red Fox'])
  assert.deepEqual(hours[1].online_players, ['Guest', 'Guest', 'Red Fox'])
})

test('multi-server hourly results keep per-server counts and deduplicate names independently', async () => {
  const { service } = fixture(() => ({ ok: true, data: {
    hours: [{ hour_ts: 2026121918, online_players: ['A','B'], latest_players: ['B'], activity_players: ['C'], legacy: false }],
  } }))
  service.servers.list = async () => [{id:'alpha'}, {id:'beta'}]
  service.servers.getRaw = id => ({ id, token: 'private-test-token' })
  const { hours } = await service.getHourly(undefined, '2026-12-19')
  assert.deepEqual(hours[0].perServer, { alpha: 2, beta: 2 })
  assert.equal(hours[0].count, 2)
  assert.equal(hours[0].latest_count, 1)
  assert.deepEqual(hours[0].activity_players, ['C'])
})
