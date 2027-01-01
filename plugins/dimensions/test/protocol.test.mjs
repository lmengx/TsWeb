import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { Parser } from 'terraria-packet'
import { frame, projectileKey, projectile326, destroy326, npc326, gameplay326 } from './fixtures/vanilla-326.mjs'

// Exercise the source adapter as well as the separately built TCP runtime.
const bundle = await build({ entryPoints: [fileURLToPath(new URL('../engine/netmodules.ts', import.meta.url))], bundle: true, platform: 'node', format: 'esm', write: false })
const { parsePacket } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))

test('native projectile fixtures reproduce the dependency defect and decode every optional flag combination', () => {
  const key = projectileKey(255, 999, 16383), data = projectile326(key)
  assert.equal(Parser.parse(data, false).TAG, 'Error', 'pre-fix parser must reject a complete native frame')
  for (let flags = 0; flags < 128; flags++) for (const flags2 of (flags & 4 ? [0, 1] : [0])) {
    const wire = projectile326(key, { flags, flags2 }), original = Buffer.from(wire)
    for (const fromServer of [false, true]) {
      const parsed = parsePacket(wire, fromServer, 'Terraria326')
      assert.equal(parsed.TAG, 'Ok', `flags=${flags}, flags2=${flags2}, server=${fromServer}`)
      const value = parsed._0._0
      assert.deepEqual([value.packedKey, value.owner, value.projectileId, value.generation, value.x, value.y, value.vx, value.vy, value.projectileType], [key, 255, 999, 16383, 100, 200, 1, -2, 256])
      assert.deepEqual(value.ai, [flags & 1 ? 1.5 : undefined, flags & 2 ? -2.5 : undefined, flags2 & 1 ? 9.5 : undefined])
      assert.equal(value.bannerIdToRespondTo, flags & 8 ? 400 : undefined)
      assert.equal(value.damage, flags & 16 ? 123 : undefined)
      assert.equal(value.knockback, flags & 32 ? 3.5 : undefined)
      assert.equal(value.originalDamage, flags & 64 ? 456 : undefined)
    }
    assert.deepEqual(wire, original, 'decoding must not mutate wire data')
    for (let end = 3; end < wire.length; end++) assert.equal(parsePacket(frame(27, wire.subarray(3, end)), false, 'Terraria326').TAG, 'Error')
    assert.equal(parsePacket(frame(27, Buffer.concat([wire.subarray(3), Buffer.from([0])])), false, 'Terraria326').TAG, 'Error')
  }
  const destroyed = parsePacket(destroy326(key), true, 'Terraria326')
  assert.equal(destroyed.TAG, 'Ok'); assert.equal(destroyed._0._0.packedKey, key)
  for (let size = 0; size < 12; size++) assert.equal(parsePacket(frame(29, Buffer.alloc(size)), false, 'Terraria326').TAG, 'Error')
  assert.equal(parsePacket(frame(29, Buffer.alloc(13)), false, 'Terraria326').TAG, 'Error')
})

test('native projectile source indices outside the 1000 game slots cannot reach tracking', () => {
  for (const index of [1000, 1023]) for (const data of [projectile326(projectileKey(0, index, 1)), destroy326(projectileKey(0, index, 1))])
    assert.equal(parsePacket(data, true, 'Terraria326').TAG, 'Error')
})

test('native NPC generations remain unsigned bytes while legacy slots retain their original meaning', () => {
  for (const generation of [0, 1, 127, 128, 255]) for (const optional of [false, true]) {
    const wire = npc326(199, generation, { optional, releaseOwner: 0 })
    const parsed = parsePacket(wire, true, 'Terraria326')
    assert.equal(parsed.TAG, 'Ok'); assert.equal(parsed._0._0.npcSlotId, 199)
    assert.equal(parsed._0._0.generation, generation)
    const legacy = parsePacket(wire, true, 'Terraria319')
    assert.equal(legacy.TAG, 'Ok'); assert.equal(legacy._0._0.npcSlotId, wire.readInt16LE(3))
  }
})

test('independent native gameplay fixtures decode without depending on matching dependency encoders', () => {
  for (const { name, data } of gameplay326()) assert.equal(parsePacket(data, false, 'Terraria326').TAG, 'Ok', name)
})
