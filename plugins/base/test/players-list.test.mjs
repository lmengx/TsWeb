import test from 'node:test'
import assert from 'node:assert/strict'
import { listQqBoundPlayers } from '../players-list.js'

function fixture({ names = ['Alice', 'Bob'], rows, allowed = true, ready = true, old = false } = {}) {
  const calls = []
  const records = names.map((name, i) => ({ ID: i + 1, Username: name, IsOnline: i === names.length - 1, HasCharacter: i % 2 === 0 }))
  const index = new Map(names.map(name => [name.toLowerCase(), '123456']))
  index.set('official-only', '')
  const ctx = {
    auth: { access: { action: id => ({ id }), authorize: () => allowed } },
    qqBind: { ready: Promise.resolve(), ledger: ready ? { qqIndex: () => index, usernames: () => names } : null },
    tshock: { fetchFor: async (server, pathname, params) => {
      calls.push({ server, pathname, params })
      const keys = new Set(JSON.parse(params.accountNames).map(name => name.toLowerCase()))
      let users = (rows || records).filter(row => keys.has(row.Username.toLowerCase()))
      if (params.onlineOnly === 'true') users = users.filter(row => row.IsOnline)
      if (params.hasCharacter === 'true') users = users.filter(row => row.HasCharacter)
      if (params.keyword) users = users.filter(row => row.Username.includes(params.keyword))
      const total = users.length
      users = users.slice((params.page - 1) * 100, params.page * 100)
      return { ok: true, status: 200, data: { users, total, onlineCount: 7, accountNamesFiltered: !old } }
    } },
  }
  return { ctx, calls }
}

test('QQ filter orders online first across chunks, then paginates the complete intersection', async () => {
  const f = fixture({ names: Array.from({ length: 125 }, (_, i) => `Player${i}`) })
  const first = await listQqBoundPlayers(f.ctx, {}, { id: 'a' }, { page: '1', pageSize: '20' })
  assert.equal(first.total, 125)
  assert.equal(first.onlineCount, 7)
  assert.equal(first.users[0].Username, 'Player124')
  assert.equal(first.users.length, 20)
  const second = await listQqBoundPlayers(f.ctx, {}, { id: 'a' }, { page: '2', pageSize: '20' })
  assert.equal(second.users[0].ID, 20)
  assert.equal(second.users.some(row => first.users.some(other => other.ID === row.ID)), false)
  assert.ok(f.calls.every(call => JSON.parse(call.params.accountNames).length <= 100))
  assert.ok(f.calls.every(call => !call.params.accountNames.includes('official-only')))
})

test('QQ, online, character and keyword filters compose before totals and paging', async () => {
  const f = fixture({ names: ['Alice', 'Bob', 'Carol'] })
  const result = await listQqBoundPlayers(f.ctx, {}, {}, { onlineOnly: 'true', hasCharacter: 'true', keyword: 'Carol' })
  assert.equal(result.total, 1)
  assert.equal(result.users[0].Username, 'Carol')
  assert.equal(f.calls[0].params.keyword, 'Carol')
})

test('empty QQ ledger never falls back to unfiltered accounts and preserves live count', async () => {
  const f = fixture({ names: [] })
  const result = await listQqBoundPlayers(f.ctx, {}, {}, {})
  assert.equal(result.total, 0)
  assert.equal(result.onlineCount, 7)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].params.accountNames, '[]')
})

test('QQ permission, availability and old DLL failures are explicit', async () => {
  const denied = fixture({ allowed: false })
  await assert.rejects(listQqBoundPlayers(denied.ctx, {}, {}, {}), error => error.status === 403)
  assert.equal(denied.calls.length, 0)
  const missing = fixture({ ready: false })
  await assert.rejects(listQqBoundPlayers(missing.ctx, {}, {}, {}), error => error.status === 503)
  const old = fixture({ old: true })
  await assert.rejects(listQqBoundPlayers(old.ctx, {}, {}, {}), /Base.dll/)
})

test('Chinese names and quotes stay JSON parameters within the REST URL budget', async () => {
  const f = fixture({ names: Array.from({ length: 90 }, (_, i) => `${'中文'.repeat(14)}'${i}`) })
  const result = await listQqBoundPlayers(f.ctx, {}, {}, {})
  assert.equal(result.total, 90)
  assert.ok(f.calls.length > 2)
  assert.ok(f.calls.every(call => encodeURIComponent(call.params.accountNames).length <= 5000))
  assert.ok(f.calls.every(call => call.pathname === '/data/base/players/list'))
})
