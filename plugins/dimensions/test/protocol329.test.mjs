import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { frame, projectile326, projectileKey } from './fixtures/vanilla-326.mjs'
const bundle = await build({ entryPoints: [fileURLToPath(new URL('../engine/protocol329.ts', import.meta.url))], bundle: true, platform: 'node', format: 'esm', write: false })
const { Protocol329, itemTweaker329, emote329 } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
const hello = version => frame(1, Buffer.concat([Buffer.from([version.length]), Buffer.from(version)]))
const activate = () => { const codec = new Protocol329(), replies = []; codec.ingress(hello('Terraria329'), p => replies.push(p)); return { codec, replies } }

test('329 hello normalizes exactly once while old clients and source buffers remain untouched', () => {
  const { codec, replies } = activate()
  assert.equal(codec.clientVersion, 'Terraria329'); assert.equal(replies[0][2], 163)
  assert.deepEqual(codec.ingress(hello('Terraria329'), () => {}), hello('Terraria326'))
  assert.throws(() => codec.ingress(hello('Terraria326'), () => {}))
  for (const version of ['Terraria319', 'Terraria326']) {
    const old = new Protocol329(), packet = hello(version)
    assert.strictEqual(old.ingress(packet, () => assert.fail('unexpected reply')), packet)
    const animation = frame(41, Buffer.alloc(7)); assert.strictEqual(old.outbound(animation), animation)
  }
  const original = hello('Terraria329'), saved = Buffer.from(original)
  new Protocol329().ingress(original, () => {}); assert.deepEqual(original, saved)
})

test('animation maxima survive ingress and signed-backend hints; slot changes cannot retain another world hints', () => {
  const { codec } = activate(), original = frame(41, Buffer.alloc(9)); original[3] = 7; original.writeInt16LE(30, 10)
  const old = codec.ingress(original, () => {}); assert.equal(old.length, 10); assert.equal(old.readUInt16LE(), 10)
  assert.equal(codec.outbound(old).readInt16LE(10), 30)
  const hint = frame(67, Buffer.from([190, 127, 1, 7, 80, 0])); codec.hint(hint)
  assert.equal(codec.outbound(old).readInt16LE(10), 80)
  codec.resetBackend(); assert.equal(codec.outbound(old).readInt16LE(10), 0)
  const bad = Buffer.from(original); bad.writeInt16LE(-1, 10); assert.throws(() => codec.ingress(bad, () => {}))
  assert.throws(() => codec.ingress(frame(41, Buffer.alloc(8)), () => {}))
})

test('every item-tweaker optional combination preserves retained values and clears only removed dimensions', () => {
  let checked = 0
  for (let first = 0; first < 128; first++) for (let second = 0; second < 64; second++) {
    const prefix = Buffer.alloc(3); prefix.writeInt16LE(23); prefix[2] = first | 128
    const fields = [prefix]
    for (const [bit, width] of [4, 2, 4, 2, 2, 2, 4].entries()) if (first & 1 << bit) fields.push(Buffer.alloc(width, bit + 1))
    const flagOffset = 3 + fields.reduce((n, b) => n + b.length, 0)
    fields.push(Buffer.from([second]))
    if (second & 1) fields.push(Buffer.alloc(2, 0xA1))
    if (second & 2) fields.push(Buffer.alloc(2, 0xA2))
    const expected = []
    for (const [bit, width] of [4, 2, 2, 1].entries()) if (second & 1 << bit + 2) { const field = Buffer.alloc(width, bit + 11); fields.push(field); expected.push(field) }
    const raw = frame(88, Buffer.concat(fields)), copy = Buffer.from(raw), out = itemTweaker329(raw)
    assert.deepEqual(raw, copy); assert.equal(out[flagOffset], second & ~3)
    assert.equal(out.length, raw.length - (second & 1 ? 2 : 0) - (second & 2 ? 2 : 0))
    assert.deepEqual(out.subarray(flagOffset + 1), Buffer.concat(expected))
    for (const truncated of [raw.subarray(0, raw.length - 1), Buffer.concat([raw, Buffer.from([0])])]) assert.throws(() => itemTweaker329(truncated))
    checked++
  }
  assert.equal(checked, 8192)
})

test('emote players and projectiles use correct 329 widths and discard expired metadata without leaking hints', () => {
  const emote = (anchor, index = 12, extra = false) => { const b = Buffer.alloc(extra ? 12 : 10); b.writeInt32LE(123); b[4] = anchor; b.writeUInt16LE(index, 5); b.writeUInt16LE(60, 7); b[9] = 4; return frame(91, b) }
  const player = emote329(emote(1), () => undefined); assert.equal(player.length, 12); assert.equal(player[8], 12)
  assert.equal(emote329(emote(0), () => undefined).length, 13)
  assert.equal(emote329(emote(2), () => undefined), null)
  assert.throws(() => emote329(emote(1, 255), () => undefined))
  const { codec } = activate(), body = Buffer.alloc(9); body.writeInt16LE(32702); body[2] = 2; body.writeUInt16LE(12, 3); body.writeInt32LE(0x12345678, 5)
  codec.hint(frame(67, body)); const out = codec.outbound(emote(2)); assert.equal(out.length, 15); assert.equal(out.readInt32LE(8), 0x12345678)
  assert.equal(codec.outbound(emote(2)), null)
  const removed = emote329(emote(0, 12, true), () => undefined); assert.equal(removed.length, 8); assert.equal(removed[7], 255)
})

test('platform validation consumes identity hints without accepting another slot, invalid utf8 or permission claims', () => {
  const { codec } = activate(); codec.outbound(Buffer.from([5, 0, 3, 7, 0]))
  const platform = frame(164, Buffer.from([7, 0, 1, 65, 1])); assert.equal(codec.ingress(platform, () => {}), null)
  for (const platformId of [8, 9, 10, 11]) assert.equal(codec.ingress(frame(164, Buffer.from([7, platformId, 0, 0])), () => {}), null)
  for (const body of [[8, 0, 1, 65, 1], [7, 12, 0, 0], [7, 5, 0, 0], [7, 0, 1, 255, 0], [7, 0, 0, 2]]) assert.throws(() => codec.ingress(frame(164, Buffer.from(body)), () => {}))
  for (const body of [[0], [127], [128, 1], [255, 255, 255, 255, 15]]) assert.equal(codec.ingress(frame(165, Buffer.from(body)), () => {}), null)
  for (const body of [[], [128], [0, 0], [255, 255, 255, 255, 16]]) assert.throws(() => codec.ingress(frame(165, Buffer.from(body)), () => {}))
})

test('unsupported new projectiles cancel only their owner and all other frames remain stable', () => {
  const { codec, replies } = activate(); codec.outbound(Buffer.from([5, 0, 3, 7, 0]))
  const packet = projectile326(projectileKey(7, 25, 9), { type: 1136 })
  assert.equal(codec.ingress(packet, p => replies.push(p)), null); assert.equal(replies.at(-1)[2], 29)
  assert.throws(() => codec.ingress(projectile326(projectileKey(8, 25, 9), { type: 1136 }), () => {}))
  const normal = projectile326(projectileKey(7, 25, 9), { type: 1 }); assert.strictEqual(codec.ingress(normal, () => {}), normal)
  const batch = Buffer.concat([frame(49, Buffer.alloc(0)), frame(41, Buffer.alloc(7)), frame(14, Buffer.from([7, 0]))])
  const out = codec.outboundBatch(batch); assert.equal(out.length, batch.length + 2); assert.equal(batch.readUInt16LE(3), 10)
  assert.throws(() => codec.outboundBatch(batch.subarray(0, -1)))
})
