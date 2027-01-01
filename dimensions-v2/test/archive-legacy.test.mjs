import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { archiveOperation } from '../../plugins/dimensions/automation-archives.js'
import { executor } from '../effects.mjs'
import { storage } from '../storage.mjs'

test('旧版已解锁备份无法区分任务范围，原校验文件也相同，2.x 拒绝覆盖当前共享角色', async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), 'dimensions-archive-legacy-'))
  let effects
  t.after(async () => {
    effects?.close()
    await rm(home, { recursive: true, force: true })
  })
  const serial = (fn) => fn()
  const targets = ['a', 'b'].map((id) => ({ id, serverId: id, enabled: true, archiveGroupId: id }))
  const service = { serial, state: { config: { identity: { enabled: true }, targets } } }
  const center = {
    serial,
    file: path.join(home, 'accounts.json'),
    sessions: new Map(),
    state: { archiveRows: [] },
    commit(next) {
      this.state = next
    },
  }
  const run = (step, plan) => archiveOperation({ service, center }, step, plan)
  const task = (...groups) => ({ id: randomUUID(), ids: groups, groups })
  const empty = task('a')
  const single = task('a')
  const multiple = task('a', 'b')
  const row = { groupId: 'a', accountId: 'one', revision: 1, data: { inventory: ['sword'] } }
  const snapshots = []
  for (const job of [empty, single, multiple]) {
    center.state.archiveRows = job === empty ? [] : [row]
    await run('backup', job)
    await run('release', job)
    assert.deepEqual(center.state.automationLocks, {})
    const file = path.join(home, 'archive-backups', job.id + '.json')
    const data = await readFile(file, 'utf8')
    const digest = await readFile(file + '.sha256', 'utf8')
    assert.deepEqual(JSON.parse(data), center.state.archiveRows)
    assert.equal(digest, createHash('sha256').update(data).digest('hex'))
    snapshots.push({ data, digest })
  }
  // Group b had no characters. The two different scopes leave identical files.
  assert.deepEqual(snapshots[1], snapshots[2])

  storage(home, { revision: 0, archiveRows: [] }, true).close()
  effects = executor(home, {})
  service.archiveFile = (action, id, bytes) =>
    effects.execute({ op: 'archiveFile', data: { action, id, bytes } })
  const current = task('a')
  center.state.archiveRows = [{ ...row, revision: 2, data: { inventory: ['shield'] } }]
  await run('backup', current)
  const before = structuredClone(center.state)
  for (const prior of [empty.id, single.id, multiple.id]) {
    await assert.rejects(run('historical', { ...current, prior }), /备份范围不符/)
    assert.deepEqual(center.state, before)
  }
  await run('release', current)

  const rollback = task('a')
  center.state.archiveRows = []
  await run('backup', rollback)
  await run('historical', { ...rollback, prior: current.id })
  assert.deepEqual(center.state.archiveRows, before.archiveRows)
  await run('release', rollback)
})
