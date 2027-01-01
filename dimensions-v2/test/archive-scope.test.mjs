import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { archiveOperation } from '../../plugins/dimensions/automation-archives.js'
import { apply } from '../panel/index.js'

test('market edition refuses a running legacy edition before registration or disk access', async () => {
  await assert.rejects(apply({ plugins: { entries: [{ name: 'dimensions', enabled: true }] } }), /同时启用/)
})

test('a different group cannot release, reuse or import even an empty backup', async () => {
  const files = new Map()
  const row = { groupId: 'b', accountId: 'player', revision: 8 }
  const serial = (fn) => fn()
  const targets = ['a', 'b'].map((id) => ({ id, serverId: id, enabled: true, archiveGroupId: id }))
  const service = {
    serial,
    state: { config: { identity: { enabled: true }, targets } },
    archiveFile(action, id, body) {
      if (action === 'backup') return files.set(id, body)
      if (action === 'digest') return createHash('sha256').update(files.get(id)).digest('hex')
      return files.get(id)
    },
  }
  const center = {
    file: 'test',
    serial,
    state: { archiveRows: [row] },
    sessions: new Map(),
    commit(next) {
      this.state = next
    },
  }
  const run = (step, args) => archiveOperation({ service, center }, step, args)
  const a = { id: randomUUID(), ids: ['a'], groups: ['a'] }
  const b = { id: randomUUID(), ids: ['b'], groups: ['b'] }
  await run('backup', a)
  for (const op of ['backup', 'apply', 'restore', 'release'])
    await assert.rejects(run(op, { ...b, id: a.id }), /共享组与备份不符/)
  assert.ok(center.state.automationLocks[a.id])
  await run('release', a)
  await run('backup', b)
  await assert.rejects(run('historical', { ...b, prior: a.id }), /备份范围不符/)
  assert.deepEqual(center.state.archiveRows, [row])
  await run('apply', b)
  assert.deepEqual(center.state.archiveRows, [])
  await run('restore', b)
  assert.deepEqual(center.state.archiveRows, [row])
  await run('release', b)
})
