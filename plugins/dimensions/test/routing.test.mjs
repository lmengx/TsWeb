import test from 'node:test'
import assert from 'node:assert/strict'
import { EntryRouter } from '../runtime/routing.mjs'
const rows = () => [{ id: 'a', command: 'a', enabled: true, entry: true, distributionValue: 10 }, { id: 'b', command: 'b', enabled: true, entry: true, distributionValue: 5 }]
const counts = (a, b) => [{ id: 'a', online: a, sessions: [] }, { id: 'b', online: b, sessions: [] }]
test('fill uses total backend occupancy and ordered thresholds, then configured weights', () => {
  const r = new EntryRouter(), config = { routingMode: 'fill', targets: rows() }, clients = new Map()
  r.update(counts(9, 0)); assert.equal(r.choose(config, clients).id, 'a')
  r.update(counts(10, 0)); assert.equal(r.choose(config, clients).id, 'b')
  r.update(counts(10, 5)); const result = Array.from({ length: 30 }, () => r.choose(config, clients).id)
  assert.equal(result.filter(id => id === 'a').length, 20); assert.equal(result.filter(id => id === 'b').length, 10)
})
test('pending allocations reserve capacity without double-counting reported sessions', () => {
  const r = new EntryRouter(), config = { routingMode: 'fill', targets: rows() }
  const clients = new Map([['s', { ID: 's', server: { name: 'a' }, socket: { destroyed: false } }]])
  r.update(counts(9, 0)); assert.equal(r.choose(config, clients).id, 'b')
  r.update([{ id: 'a', online: 9, sessions: ['s'] }]); assert.equal(r.choose(config, clients).id, 'a')
  clients.get('s').socket.destroyed = true; assert.equal(r.count(config.targets[0], clients), 9)
})

test('renamed commands and switches reserve the stable destination ID before upstream socket changes', () => {
  const r = new EntryRouter(), config = { routingMode: 'fill', targets: rows() }
  config.targets[0].command = 'world build'
  const clients = new Map([['s', { ID: 's', tswebManaged: { targetId: 'a' }, server: { name: 'old-command' }, socket: { destroyed: false } }]])
  r.update(counts(9, 0)); assert.equal(r.choose(config, clients).id, 'b')
  clients.get('s').tswebManaged.targetId = 'b'
  assert.equal(r.count(config.targets[0], clients), 9)
  assert.equal(r.count(config.targets[1], clients), 1)
  r.update([{ id: 'b', online: 1, sessions: ['s'] }])
  assert.equal(r.count(config.targets[1], clients), 1)
})
test('weight ignores fill thresholds, failed worlds are excluded per connection, stale counts stop routing', () => {
  const r = new EntryRouter(), config = { routingMode: 'weight', targets: rows() }, clients = new Map()
  r.update(counts(100, 0)); const result = Array.from({ length: 15 }, () => r.choose(config, clients).id)
  assert.equal(result.filter(id => id === 'a').length, 10)
  assert.equal(r.choose(config, clients, new Set(['a'])).id, 'b')
  assert.equal(r.choose(config, clients, new Set(['a', 'b'])), null)
  config.requirePopulation = true; r.snapshots.get('a').at = 0
  assert.equal(r.choose(config, clients).id, 'b')
  r.snapshots.get('b').at = 0; assert.equal(r.choose(config, clients), null)
})
