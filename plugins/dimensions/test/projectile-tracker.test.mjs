import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { projectileKey } from './fixtures/vanilla-326.mjs'
const bundle = await build({ entryPoints: [fileURLToPath(new URL('../engine/projectile-tracker.ts', import.meta.url))], bundle: true, platform: 'node', format: 'esm', write: false })
const { ProjectileTracker } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
const p = (owner, projectileId, generation) => ({ owner, projectileId, packedKey: projectileKey(owner, projectileId, generation) })

test('long 326 sessions replace old incarnations across generation wraps using fixed storage', () => {
  const tracker = new ProjectileTracker()
  for (let generation = 0; generation < 100000; generation++) assert.ok(tracker.observe(p(0, 51, generation), 'Terraria326'))
  assert.equal(tracker.size, 1)
  assert.equal(tracker.allocatedBytes, 5000)
  assert.equal(tracker.stats.replacements, 99999)
  assert.deepEqual([...tracker.drain()].map(x => x.packedKey), [projectileKey(0, 51, 99999)])
  assert.equal(tracker.size, 0); assert.equal(tracker.allocatedBytes, 0)
})

test('late syncs and destroys cannot replace or erase a newer generation, including 16383 to zero', () => {
  for (const [old, current] of [[1, 2], [16383, 0]]) {
    const tracker = new ProjectileTracker()
    tracker.observe(p(3, 12, old), 'Terraria326'); tracker.observe(p(3, 12, current), 'Terraria326')
    tracker.observe(p(3, 12, old), 'Terraria326', true); tracker.observe(p(3, 12, old), 'Terraria326')
    assert.equal(tracker.size, 1)
    assert.deepEqual([...tracker.drain()].map(x => x.packedKey), [projectileKey(3, 12, current)])
  }
})

test('destroyed incarnations stay retired; a newer destroy also retires a superseded live incarnation', () => {
  const tracker = new ProjectileTracker()
  tracker.observe(p(0, 0, 0), 'Terraria326'); tracker.observe(p(0, 0, 0), 'Terraria326', true)
  tracker.observe(p(0, 0, 0), 'Terraria326'); assert.equal(tracker.size, 0)
  tracker.observe(p(0, 0, 1), 'Terraria326'); assert.equal(tracker.size, 1)
  tracker.observe(p(0, 0, 2), 'Terraria326', true); tracker.observe(p(0, 0, 2), 'Terraria326')
  assert.equal(tracker.size, 0)
})

test('all protocol source slots fit compact storage without a 4096-history disconnect or eviction', () => {
  const tracker = new ProjectileTracker()
  for (let owner = 0; owner < 256; owner++) for (let index = 0; index < 1000; index++)
    assert.ok(tracker.observe(p(owner, index, 1), 'Terraria326'))
  assert.equal(tracker.size, 256000)
  assert.equal(tracker.allocatedBytes, 1280000)
  let count = 0
  for (const item of tracker.drain()) { assert.equal(item.packedKey, projectileKey(item.owner, item.projectileId, 1)); count++ }
  assert.equal(count, 256000); assert.equal(tracker.size, 0); assert.equal(tracker.allocatedBytes, 0)
})

test('source departure clears its tombstones and long-lived pets without changing other sources', () => {
  const tracker = new ProjectileTracker()
  tracker.observe(p(1, 20, 99), 'Terraria326'); tracker.observe(p(2, 20, 100), 'Terraria326')
  tracker.observe(p(1, 21, 1), 'Terraria326', true)
  assert.deepEqual([...tracker.drain(1)], [p(1, 20, 99)])
  assert.equal(tracker.size, 1); assert.equal(tracker.allocatedBytes, 5000)
  tracker.observe(p(1, 20, 1), 'Terraria326') // new occupant has its own sequence
  assert.equal(tracker.size, 2)
  assert.deepEqual([...tracker.drain(2)], [p(2, 20, 100)])
})

test('legacy 319 source identities can be reused after deletion', () => {
  const tracker = new ProjectileTracker(), item = { owner: 3, projectileId: 20 }
  tracker.observe(item, 'Terraria319'); tracker.observe(item, 'Terraria319', true)
  tracker.observe(item, 'Terraria319'); assert.equal(tracker.size, 1)
  assert.deepEqual([...tracker.drain()], [item])
})

test('invalid source/index/key/version inputs cannot allocate storage', () => {
  const tracker = new ProjectileTracker()
  for (const item of [p(0, 1000, 1), p(0, 1023, 1), { ...p(0, 1, 1), owner: 256 },
    { ...p(0, 1, 1), projectileId: -1 }, { ...p(0, 1, 1), packedKey: -1 },
    { ...p(0, 1, 1), packedKey: 2 ** 32 }, { ...p(0, 1, 1), owner: 2 }])
    assert.equal(tracker.observe(item, 'Terraria326'), false)
  assert.equal(tracker.observe(p(0, 1, 1), 'Terraria329'), false)
  assert.equal(tracker.size, 0); assert.equal(tracker.allocatedBytes, 0)
})
