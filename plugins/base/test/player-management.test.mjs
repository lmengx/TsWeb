import test from 'node:test'
import assert from 'node:assert/strict'
import { managePlayer } from '../player-management.js'

function fixture() {
  const calls = []
  const user = { username: 'admin' }
  const servers = ['a', 'b', 'c', 'd'].map(id => ({ id, name: id.toUpperCase() }))
  const panel = { username: 'linked', qq: '12345', linkedTo: 'Alice' }
  const qqBind = {
    config: { servers: { a: { syncCredentials: true }, b: { syncCredentials: true } } },
    ledger: { getByUsername: name => name === 'Alice' ? { username: 'Alice', qq: '12345' } : null },
    deleteAccount: async () => { calls.push('unbind'); return { snapshot: { ok: true } } },
    renameAccount: async () => { calls.push('ledger'); return { snapshot: { ok: true } } },
  }
  const ctx = {
    servers: { list: async () => servers, getRaw: id => servers.find(s => s.id === id) },
    auth: {
      access: { action: id => id, authorize: (_, action, id) => id !== 'd' },
      verifyAccount: async (username, password) => password === 'correct' ? { username } : null,
      loadAccounts: async () => ({ linked: panel }),
      protectLastSuperadmin: async () => {},
      deleteAccount: async name => { calls.push('remove ' + name) },
    },
    get: () => qqBind,
    tshock: { postFor: async (server, path, fields) => {
      assert.equal(path, '/data/base/players/manage')
      assert.ok(!fields.password)
      calls.push([server.id, fields.action])
      const data = { player: 'Alice', accountId: server.id === 'a' ? 42 : 55, online: false,
        deleted: true, archive: 'backup', rowsAffected: 10, to: 'NewName', uuid: fields.uuid }
      return { ok: true, status: 200, data }
    } },
  }
  const run = (action, fields = {}) => managePlayer(ctx, { user, headers: { 'x-server-id': 'a' },
    body: { serverId: 'a', action, accountId: 42, player: 'Alice', qq: '12345', ...fields } })
  return { ctx, calls, run, panel, qqBind }
}

test('bulk clear reauthenticates the logged-in panel account and never forwards panel credentials', async () => {
  const { run, calls } = fixture()
  const form = { username: 'admin', password: 'correct', confirmed: true, expected: 10 }
  for (const change of [{ username: 'other' }, { password: 'wrong' }, { confirmed: false }, { expected: 0 }])
    await assert.rejects(run('clearAll', { ...form, ...change }))
  assert.equal(calls.length, 0)
  assert.equal((await run('clearAll', form)).rowsAffected, 10)
  assert.deepEqual(calls, [['a','clearAll']])
})

test('deletion checks linked identity and permissions, executes core first, and reports partial failure', async () => {
  const { ctx, calls, run, panel, qqBind } = fixture()
  const opts = { unbindQq: true, deleteBackendAccount: true, deleteBans: true }
  await assert.rejects(run('delete', { ...opts, qq: 'wrong' }))
  panel.username = 'admin'
  await assert.rejects(run('delete', opts))
  panel.username = 'linked'
  const allowed = ctx.auth.access.authorize
  ctx.auth.access.authorize = () => false
  await assert.rejects(run('delete', opts))
  ctx.auth.access.authorize = allowed
  const post = ctx.tshock.postFor
  ctx.tshock.postFor = async () => ({ ok: true, status: 200, data: { status: '409', error: 'managed' } })
  await assert.rejects(run('delete', opts), /managed/)
  assert.equal(calls.length, 0)
  ctx.tshock.postFor = post
  assert.deepEqual((await run('delete', opts)).warnings, [])
  assert.deepEqual(calls, [['a','delete'], 'remove linked', 'unbind'])
  qqBind.deleteAccount = async () => { throw new Error('offline') }
  const partial = await run('delete', { unbindQq: true })
  assert.match(partial.warnings.join(), /offline/)
  assert.equal(partial.deleted, true)
})

test('UUID scope respects permission and credential flags and rechecks remote IDs before any mutation', async () => {
  const { run, calls } = fixture()
  const { targets } = await run('targets', { operation: 'uuid' })
  assert.deepEqual(targets.map(t => t.serverId), ['a','b'])
  const uuid = '1'.repeat(32)
  await assert.rejects(run('uuid', { uuid, targets: [targets[0], { ...targets[1], accountId: 42 }] }))
  await assert.rejects(run('uuid', { uuid, targets: [targets[0], { serverId: 'd', accountId: 55 }] }))
  assert.ok(calls.every(([,action]) => action === 'identify'))
  assert.equal((await run('uuid', { uuid, targets })).ok, 2)
})

test('QQ rename pushes ledger only after successful game writes', async () => {
  const { ctx, run, calls } = fixture()
  const newName = 'NewName'
  const { targets } = await run('targets', { operation: 'rename', newName })
  const result = await run('rename', { targets, newName })
  assert.equal(result.ledger, true)
  assert.equal(calls.at(-1), 'ledger')
  const post = ctx.tshock.postFor
  ctx.tshock.postFor = (server, path, fields) => server.id === 'b' && fields.action === 'rename'
    ? { ok: false, status: 409, data: { error: 'conflict' } } : post(server,path,fields)
  const partial = await run('rename', { targets, newName })
  assert.equal(partial.ok, 2)
  assert.equal(partial.ledger, false)
  assert.match(partial.warnings.join(), /conflict/)
  assert.equal(calls.filter(c => c === 'ledger').length, 1)
})
