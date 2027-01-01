import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPlayerApi } from '../../plugins/base/ui/original/utils/player-api.js'

function fixture(respond, pages = []) {
  const calls = []
  const host = { state: { serverId: 'alpha' }, registry: { pages }, api: async (url, options = {}) => {
    calls.push([url, options])
    return respond(url, options)
  } }
  return { api: createPlayerApi(host), calls, host }
}

test('unverified sessions use the dedicated Base endpoint and retain authentication and connection fields', async () => {
  const players = [
    { index: 3, nickname: 'New', ip: '203.0.113.1', uuid: 'new-uuid', hasAccount: false, accountName: null, isLoggedIn: false, state: 2, stateText: '正在接收角色信息', group: 'guest' },
    { index: 8, nickname: 'Existing', ip: '198.51.100.2', uuid: 'old-uuid', hasAccount: true, accountName: 'Existing', isLoggedIn: false, state: 10, stateText: '已进入世界', group: 'guest' },
  ]
  const f = fixture(() => ({ players }))
  const result = await (await f.api.get('/api/unverified/list')).json()
  assert.deepEqual(result.players.map(({ feedback, ...player }) => player), players)
  assert.equal(result.players[0].feedback.status, '身份状态待确认')
  assert.deepEqual(f.calls, [['/api/base/players/unverified', {}]])
})

test('a missing unverified payload reports an incompatible game plugin instead of an empty list', async () => {
  const f = fixture(() => ({ players: undefined }))
  await assert.rejects(f.api.get('/api/unverified/list'), /更新游戏服 Base/)
})

test('dimension sessions are de-duplicated only by provider session ID, never by claimed player name', async () => {
  const f = fixture(url => url.startsWith('/api/dimensions/') ? { players: [
    { source: 'dimensions', sessionId: 'same', nickname: 'alias', authentication: { owner: 'dimensions', method: 'password', location: 'mainCity' } },
  ] } : { players: [
    { nickname: 'alias', authentication: { providerSessionId: 'same' } },
    { nickname: 'alias', authentication: { owner: 'native' }, sessionId: 'different' },
  ] })
  f.host.canAction = id => id === 'dimensions.player-sessions.read'
  const result = await (await f.api.get('/api/unverified/list')).json()
  assert.equal(result.players.length, 2)
  assert.equal(result.players[0].sessionId, 'different')
  assert.equal(result.players[1].sessionId, 'same')
})

test('game-side failure retains known dimension pre-entry sessions with an explicit partial-result warning', async () => {
  const f = fixture(url => {
    if (url.startsWith('/api/base/')) throw new Error('game unavailable')
    return { players: [{ source: 'dimensions', sessionId: 'before', authentication: { owner: 'dimensions', method: 'password', location: 'before' } }] }
  })
  f.host.canAction = () => true
  const result = await (await f.api.get('/api/unverified/list')).json()
  assert.equal(result.players[0].feedback.status, '进服前待密码验证')
  assert.match(result.warning, /game unavailable/)
})

test('immediate login and ordinary actions use their own source-specific permission routes', async () => {
  const f = fixture(() => ({ state: 'awaiting-client-password' }))
  await f.api.post('/api/unverified/action', { source: 'game', action: 'login', sessionId: 'game' })
  await f.api.post('/api/unverified/action', { source: 'dimensions', action: 'login', sessionId: 'proxy' })
  await f.api.post('/api/unverified/action', { source: 'dimensions', action: 'kick', sessionId: 'proxy' })
  assert.deepEqual(f.calls.map(([path]) => path), ['/api/base/players/session-login', '/api/dimensions/player-sessions/login', '/api/dimensions/player-sessions/action'])
  assert.ok(f.calls.every(([, options]) => options.method === 'POST'))
})

test('give items sends the complete typed batch in one command-route request', async () => {
  const f = fixture(() => ({ results: [{ id: 9, status: 'success' }] }))
  const give = { player: 'Alice', items: [{ id: 9, amount: 3, prefix: 81 }, { id: 19, amount: 7, prefix: 0 }] }
  const result = await (await f.api.post('/api/tshock/give-items', give)).json()
  assert.deepEqual(f.calls, [['/api/base/players/command', { method: 'POST', json: { give } }]])
  assert.equal(result.results[0].status, 'success')
})

test('original player list retains pagination, account identity and optional QQ columns', async () => {
  const f = fixture(url => url.includes('/lookup')
    ? { qq: { Alice: '123456' }, nickname: { Alice: '昵称' } }
    : { users: [{ ID: 42, Username: 'Alice', Usergroup: 'vip', IsOnline: true }], total: 101, onlineCount: 3 },
  [{ owner: 'qq-bind' }])
  const result = await (await f.api.get('/api/tshock/users?page=2&pageSize=100&keyword=Alice')).json()
  assert.equal(result.total, 101)
  assert.equal(result.onlineCount, 3)
  assert.equal(result.users[0].name, 'Alice')
  assert.equal(result.users[0].isOnline, true)
  assert.equal(result.users[0].qqNickname, '昵称')
  assert.match(f.calls[0][0], /page=2&pageSize=100&keyword=Alice/)
})

test('online status excludes offline accounts when onlineOnly returns an unfiltered list', async () => {
  const f = fixture(() => ({ users: [
    { Username: 'Offline', IsOnline: false },
    { Username: 'Online', IsOnline: true },
    { Username: 'Unknown' },
  ] }))
  const result = await (await f.api.get('/api/tshock/activeusers')).json()
  assert.equal(result.activeusers, 'Online')
})

test('account without SSC remains readable while inventory and stats fail explicitly', async () => {
  const f = fixture(() => ({ document: { account: { id: 1, username: 'A / B', group: 'default', knownIPs: ['127.0.0.1'] }, exists: false } }))
  const result = await (await f.api.get('/api/tshock/userdata?username=A%20%2F%20B')).json()
  assert.equal(result.users[0].Username, 'A / B')
  assert.equal(result.users[0].KnownIPs, '["127.0.0.1"]')
  assert.equal(f.calls[0][0], '/api/base/players/by-name/detail?player=A%20%2F%20B')
  await assert.rejects(f.api.get('/api/tshock/invsee?player=A'), /SSC/)
  await assert.rejects(f.api.get('/api/tshock/stats?player=A'), /SSC/)
})

test('item edit preserves slot identity and favorite flag in JSON Patch', async () => {
  const f = fixture((url, options) => options.method === 'PATCH' ? { applied: 1 }
    : { document: { inventory: [{ slot: 0, netID: 1, stack: 2, prefix: 3, favorited: true }] } })
  await f.api.post('/api/tshock/editinv', { player: 'Alice', slotIndex: 0, itemId: 123, stack: 4, prefix: 5 })
  const [, options] = f.calls.at(-1)
  assert.equal(options.method, 'PATCH')
  assert.deepEqual(options.json.ops, [{ op: 'replace', path: '/inventory/0', value: { slot: 0, netID: 123, stack: 4, prefix: 5, favorited: true } }])
})

test('timed bans use a separate POST and permanent bans retain the original endpoint', async () => {
  const f = fixture(() => ({ response: 'ok' }))
  await f.api.post('/api/tshock/ban', { name: 'Alice', reason: 'test', durationSeconds: 3600 })
  await f.api.post('/api/tshock/ban', { name: 'Alice', reason: 'test' })
  assert.deepEqual(f.calls, [
    ['/api/base/players/timed-ban', { method: 'POST', json: { player: 'Alice', reason: 'test', durationSeconds: 3600 } }],
    ['/api/base/players/ban?player=Alice&reason=test', {}],
  ])
})

test('unsupported multi-server operations and invalid durations fail before any account mutation', async () => {
  const f = fixture(() => { throw new Error('must not call') })
  for (const durationSeconds of [undefined, null, 0, -1, 1.3, NaN, Infinity, '1e3', '', true, 3153600001])
    await assert.rejects(f.api.post('/api/tshock/ban', { name: 'Alice', durationSeconds }), /正整数秒/)
  await assert.rejects(f.api.post('/api/useradmin/rename', { username: 'Alice', newName: 'Bob', mode: 'qq' }), /所选服务器/)
  await assert.rejects(f.api.post('/api/useradmin/uuid', { username: 'Alice', broadcast: true }), /所选服务器/)
  assert.equal(f.calls.length, 0)
})

test('batch actions return each failure and retain successful work', async () => {
  const f = fixture(url => { if (url.includes('player=Bob')) throw new Error('找不到玩家'); return { status: '200' } })
  const result = await (await f.api.post('/api/useradmin/batch', { action: 'group', users: ['Alice', 'Bob'], params: { group: 'vip' } })).json()
  assert.equal(result.ok, 1)
  assert.equal(result.total, 2)
  assert.deepEqual(result.failed, [{ username: 'Bob', error: '找不到玩家' }])
})

test('QQ lookup failure preserves list and detail and reports a separate warning', async () => {
  const f = fixture(url => {
    if (url.includes('/lookup')) throw new Error('台账不可用')
    if (url.includes('/list')) return { users: [{ ID: 1, Username: 'Alice', Usergroup: 'vip' }], total: 1 }
    return { document: { account: { id: 1, username: 'Alice', group: 'vip' } } }
  }, [{ owner: 'qq-bind' }])
  const list = await (await f.api.get('/api/tshock/users')).json()
  const detail = await (await f.api.get('/api/tshock/userdata?username=Alice')).json()
  assert.equal(list.users[0].name, 'Alice')
  assert.equal(detail.users[0].Username, 'Alice')
  assert.match(list.warning, /台账不可用/)
  assert.match(detail.warning, /台账不可用/)
})

test('without QQ plugin no lookup is requested and no warning is shown', async () => {
  const f = fixture(() => ({ users: [{ Username: 'Alice' }], total: 1 }))
  const list = await (await f.api.get('/api/tshock/users')).json()
  assert.equal(list.users[0].name, 'Alice')
  assert.equal(list.warning, undefined)
  assert.equal(f.calls.length, 1)
})

test('QQ filter is passed to the paginated backend and never applied only to visible rows', async () => {
  const f = fixture(() => ({ users: [{ ID: 8, Username: 'Bound' }], total: 120, qqOnly: true }))
  const list = await (await f.api.get('/api/tshock/users?page=2&pageSize=100&qqOnly=true&onlineOnly=true&hasCharacter=true')).json()
  assert.match(f.calls[0][0], /page=2&pageSize=100&qqOnly=true&onlineOnly=true&hasCharacter=true/)
  assert.equal(list.total, 120)
  assert.equal(list.users[0].name, 'Bound')
})

test('switching server during a batch stops remaining mutations', async () => {
  const f = fixture(() => { f.host.state.serverId = 'beta'; return { status: '200' } })
  const result = await (await f.api.post('/api/useradmin/batch', { action: 'group', users: ['Alice', 'Bob'], params: { group: 'vip' } })).json()
  assert.equal(f.calls.length, 1)
  assert.equal(result.ok, 1)
  assert.match(result.failed[0].error, /服务器已切换/)
})

test('online pagination includes last page, offline kicks are skipped and timed batch bans never use permanent route', async () => {
  const f = fixture(url => url.includes('/list?') ? { total: 101,
    users: url.includes('page=2') ? [{ Username: 'Last', IsOnline: true }] : Array.from({ length: 100 }, (_, i) => ({ Username: 'Player' + i, IsOnline: true })) } : { online: false })
  assert.equal((await (await f.api.get('/api/tshock/activeusers')).json()).activeusers.split('\t').at(-1), 'Last')
  const batch = async (action, params) => (await f.api.post('/api/useradmin/batch', { action, params, users: ['Alice'] })).json()
  const kick = await batch('kick', {})
  assert.equal(kick.ok, 0)
  assert.deepEqual(kick.skipped, ['Alice'])
  await batch('ban', { durationSeconds: 120 })
  assert.equal(f.calls.at(-1)[0], '/api/base/players/timed-ban')
  assert.equal(f.calls.at(-1)[1].json.durationSeconds, 120)
  assert.equal((await batch('ban', {})).failed.length, 1)
})
