// Independent read-only audit of a stopped --independent --real-size lab.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readStorage } from './storage.mjs'

const work = path.resolve(process.argv[2])
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const run = read(path.join(work, 'result.json'))
assert.ok(run.pass && run.childrenExited && run.gracefulStop && run.route === 'local-ssc')
const center = readStorage(path.join(work, 'data'))
assert.equal(center.archiveRows.length, 0)
const names = new Map(center.accounts.map(row => [row.id, row.name]))
const verified = { package: run.package, identities: 0, receipts: 0, slots: 0, differingIds: 0 }
const mappings = new Map()
const servers = new Set()
for (const world of ['a', 'b']) {
  const dir = path.join(work, world, 'tshock')
  const receipts = path.join(dir, 'tsweb/dimensions/local-checkpoints')
  assert.ok(!readdirSync(receipts).some(f => /\.(pending|tmp)$/.test(f)))
  const db = new DatabaseSync(path.join(dir, 'tshock.sqlite'), { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    const players = db.prepare('SELECT * FROM tsCharacter').all()
    assert.equal(players.length, run.users)
    const server = read(path.join(receipts, players[0].Account + '.json')).serverId
    assert.ok(!servers.has(server))
    servers.add(server)
    const local = new Map(center.mappings.filter(m => m.serverId === server).map(m => [m.localId, m.accountId]))
    assert.equal(local.size, run.accounts)
    const directory = db.prepare('SELECT d.AccountId,d.LocalId,d.Username,u.Username AS historical FROM DimensionIdentities d LEFT JOIN Users u ON u.ID=d.LocalId').all()
    assert.equal(directory.length, local.size)
    for (const r of directory) {
      assert.equal(local.get(r.LocalId), r.AccountId)
      assert.equal(r.Username, r.historical)
      assert.equal(names.get(r.AccountId), r.Username)
      if (world === 'a') mappings.set(r.AccountId, r.LocalId)
      else if (mappings.get(r.AccountId) !== r.LocalId) verified.differingIds++
      verified.identities++
    }
    for (const r of players) {
      const proof = read(path.join(receipts, r.Account + '.json'))
      assert.equal(proof.accountId, local.get(r.Account))
      assert.equal(proof.localId, r.Account)
      assert.equal(proof.serverId, server)
      assert.ok(proof.sessionId && proof.fence > 0 && !proof.pending)
      const slots = r.Inventory.split('~')
      assert.equal(slots.length, 350)
      const bytes = [r.Health, r.MaxHealth, r.Mana, r.MaxMana, r.currentLoadoutIndex, r.Inventory].join('|')
      assert.equal(proof.digest, createHash('sha256').update(bytes).digest('hex'))
      verified.slots += slots.length
      verified.receipts++
    }
  } finally {
    db.close()
  }
}
assert.equal(verified.differingIds, run.differentLocalIds)
assert.equal(verified.identities, run.mappings)
console.log(JSON.stringify(verified, null, 2))
