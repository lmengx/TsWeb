import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, existsSync } from 'node:fs'
import path from 'node:path'

// Keep account metadata, fences, mappings and character deltas in one
// transaction. The external intent journal is still written before each save.
function snapshot(db) {
  const meta = db.prepare('SELECT revision,body FROM root WHERE id=1').get()
  if (!meta) throw Error('缺少中心状态')
  const state = JSON.parse(meta.body)
  if (state.revision !== meta.revision) throw Error('中心版本不一致')
  const rows = new Map(
    db
      .prepare('SELECT id,body FROM characters')
      .all()
      .map((r) => [r.id, JSON.parse(r.body)]),
  )
  if (rows.size !== state.archiveRows.length) throw Error('角色行数不一致')
  state.archiveRows = state.archiveRows.map(({ groupId, accountId, revision }) => {
    const id = JSON.stringify([groupId, accountId])
    const row = rows.get(id)
    if (!row || row.groupId !== groupId || row.accountId !== accountId || row.revision !== revision)
      throw Error('角色索引不匹配')
    rows.delete(id)
    return row
  })
  return state
}
export function readStorage(home) {
  const db = new DatabaseSync(path.join(home, 'center.db'), { readOnly: true })
  try {
    db.exec('BEGIN')
    return snapshot(db)
  } finally {
    db.close()
  }
}
const key = (r) => JSON.stringify([r.groupId, r.accountId])
export function delta(previous, next) {
  if (next.revision !== previous.revision + 1) throw Error('中心版本不连续')
  const old = new Map(previous.archiveRows.map((r) => [key(r), r]))
  const index = next.archiveRows.map(({ accountId, groupId, revision }) => ({ accountId, groupId, revision }))
  const body = JSON.stringify({ ...next, archiveRows: index })
  const rows = []
  for (const row of next.archiveRows) {
    const id = key(row),
      prior = old.get(id)
    if (
      !prior ||
      prior.data !== row.data ||
      prior.revision !== row.revision ||
      prior.updatedAt !== row.updatedAt
    )
      rows.push([id, JSON.stringify(row)])
    old.delete(id)
  }
  return { revision: next.revision, body, rows, removed: [...old.keys()] }
}
export function storage(home, initial, cold) {
  mkdirSync(home, { recursive: true })
  const file = path.join(home, 'center.db')
  if (existsSync(path.join(home, 'accounts.json'))) throw Error('检测到旧版中心文件，请使用独立目录')
  const fresh = !existsSync(file)
  if (fresh && !cold) throw Error('运行中的中心库缺失')
  const db = new DatabaseSync(file)
  db.exec('PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
  if (fresh) {
    db.exec(
      'BEGIN IMMEDIATE; CREATE TABLE root(id INTEGER PRIMARY KEY,revision INTEGER,body TEXT); CREATE TABLE characters(id TEXT PRIMARY KEY,body TEXT)',
    )
    db.prepare('INSERT INTO root VALUES(1,0,?)').run(JSON.stringify(initial))
    db.exec('COMMIT')
  }
  const revision = db.prepare('SELECT revision FROM root WHERE id=1')
  const commit = db.prepare('UPDATE root SET revision=?,body=? WHERE id=1 AND revision=?')
  const save = db.prepare('INSERT OR REPLACE INTO characters VALUES(?,?)')
  const remove = db.prepare('DELETE FROM characters WHERE id=?')
  return {
    read: () => snapshot(db),
    verify: (expected) => {
      if (revision.get()?.revision !== expected) throw Error('中心库写入代次已变化')
    },
    commit(previous, next) {
      this.apply(delta(previous, next))
    },
    apply({ revision, body, rows, removed }) {
      db.exec('BEGIN IMMEDIATE')
      try {
        if (commit.run(revision, body, revision - 1).changes !== 1) throw Error('中心库拒绝过期写入')
        for (const [id, bytes] of rows) save.run(id, bytes)
        for (const id of removed) remove.run(id)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    close: () => db.close(),
  }
}
