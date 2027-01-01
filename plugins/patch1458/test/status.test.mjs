import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'

test('补丁状态保留已授权服务器的历史记录，只统计在线且已核对的 DLL', async t => {
  const sync = {
    inventoryKnown: true, phase: 'synced', desiredHash: 'current',
    runningHash: 'current', installedHash: 'current',
  }
  const cases = {
    ready: [{ sync }, 'synced'],
    offline: [{ online: false, sync }, 'unknown'],
    checking: [{ sync: { ...sync, phase: 'checking', inventoryKnown: false } }, 'unknown'],
    legacy: [{}, 'unknown'],
    runningOld: [{ sync: { ...sync, runningHash: 'old' } }, 'pending'],
    installedOld: [{ sync: { ...sync, installedHash: 'old' } }, 'pending'],
    excluded: [{ sync: { ...sync, excluded: true } }, 'pending'],
    removing: [{ sync: { ...sync, phase: 'applying', desiredHash: null } }, 'pending'],
    removed: [{ sync: { phase: 'unloaded', inventoryKnown: true, desiredHash: null, runningHash: null, installedHash: null } }, 'unloaded'],
    excludedRemoved: [{ sync: { ...sync, phase: 'unloaded', excluded: true, runningHash: null, installedHash: null } }, 'unloaded'],
    missing: [null, 'unknown'],
    error: [null, 'unknown'],
  }
  const servers = [...Object.keys(cases), 'denied'].map(id => ({ id, name: id }))
  const queried = []
  let handler
  const dispose = await apply({
    webServer: { app: { get(route, ...handlers) {
      assert.equal(route, '/api/patch1458/status')
      handler = handlers.at(-1)
    } } },
    auth: {
      access: { policyApp: app => app },
      verifyAuth: () => () => {},
      requireServerManager: () => () => {},
      filterServers: (_user, rows) => rows.filter(row => row.id !== 'denied'),
    },
    servers: { list: async () => servers },
    plugins: { async listForServer(id) {
      queried.push(id)
      if (id === 'error') throw new Error('registry unavailable')
      if (id === 'missing') return []
      return [{ name: 'patch1458', online: true, state: 'loaded', ...cases[id][0] }]
    } },
  })
  t.after(dispose)
  let result
  await handler({ user: {} }, { json(data) { result = data } })
  assert.deepEqual(queried, Object.keys(cases))
  assert.equal(result.deployMode, 'auto')
  assert.equal(result.gameHalf.command, '/patch1458')
  assert.deepEqual(result.summary, { total: Object.keys(cases).length, active: 1 })
  for (const row of result.servers) {
    const [input, expected] = cases[row.id]
    assert.equal(row.dllState, input ? 'loaded' : 'unknown', row.id)
    assert.equal(row.online, input ? input.online ?? true : null, row.id)
    assert.equal(row.syncState, expected, row.id)
    assert.equal(row.active, expected === 'synced', row.id)
  }
})
