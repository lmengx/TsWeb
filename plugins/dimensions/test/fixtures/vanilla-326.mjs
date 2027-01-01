// Independent wire fixtures from Terraria 1.4.5.8 NetMessage.SendData.
// Do not use terraria-packet encoders: their entity layouts predate protocol 326.
export function frame(type, payload = Buffer.alloc(0)) {
  const data = Buffer.alloc(3 + payload.length)
  data.writeUInt16LE(data.length); data[2] = type; payload.copy(data, 3)
  return data
}

export const projectileKey = (owner, index, generation) => ((owner & 255) | ((index & 1023) << 8) | ((generation & 16383) << 18)) >>> 0

export function projectile326(key, { type = 256, x = 100, y = 200, flags = 0, flags2 = 0 } = {}) {
  const body = Buffer.alloc(64)
  body.writeUInt32LE(key); body.writeFloatLE(x, 4); body.writeFloatLE(y, 8)
  body.writeFloatLE(1, 12); body.writeFloatLE(-2, 16); body.writeInt16LE(type, 20)
  body[22] = flags
  let offset = 23
  if (flags & 4) body[offset++] = flags2
  for (const [bit, size, value] of [[1, 4, 1.5], [2, 4, -2.5], [8, 2, 400], [16, 2, 123], [32, 4, 3.5], [64, 2, 456]]) {
    if (!(flags & bit)) continue
    if (size === 4) body.writeFloatLE(value, offset)
    else body.writeInt16LE(value, offset)
    offset += size
  }
  if ((flags & 4) && (flags2 & 1)) { body.writeFloatLE(9.5, offset); offset += 4 }
  return frame(27, body.subarray(0, offset))
}

export function destroy326(key, x = 100, y = 200) {
  const body = Buffer.alloc(12)
  body.writeUInt32LE(key); body.writeFloatLE(x, 4); body.writeFloatLE(y, 8)
  return frame(29, body)
}

export function npc326(index, generation, { type = 1, life = 1, maxLife = false, optional = false, releaseOwner } = {}) {
  const body = Buffer.alloc(64)
  body[0] = index; body[1] = generation
  body.writeFloatLE(100, 2); body.writeFloatLE(200, 6)
  body.writeFloatLE(1, 10); body.writeFloatLE(-2, 14); body.writeUInt16LE(255, 18)
  body[20] = (maxLife ? 128 : 0) | (optional ? 60 : 0)
  body[21] = optional ? 5 : 0
  let offset = 22
  if (optional) for (const value of [1, 2, 3, 4]) { body.writeFloatLE(value, offset); offset += 4 }
  body.writeInt16LE(type, offset); offset += 2
  if (optional) { body[offset++] = 2; body.writeFloatLE(1.5, offset); offset += 4 }
  if (!maxLife) { body[offset++] = 2; body.writeInt16LE(life, offset); offset += 2 }
  if (releaseOwner !== undefined) body[offset++] = releaseOwner
  return frame(23, body.subarray(0, offset))
}

export function gameplay326() {
  const byte = value => Buffer.from([value])
  const short = value => { const b = Buffer.alloc(2); b.writeInt16LE(value); return b }
  const int = value => { const b = Buffer.alloc(4); b.writeInt32LE(value); return b }
  const float = value => { const b = Buffer.alloc(4); b.writeFloatLE(value); return b }
  const string = value => { const b = Buffer.from(value); return Buffer.concat([byte(b.length), b]) }
  const rows = [], add = (name, id, ...parts) => rows.push({ name, data: frame(id, Buffer.concat(parts)) })
  for (const unlock of [1, 2, 3]) add(`unlock-${unlock}`, 52, byte(unlock), short(100), short(200))
  for (const dodge of [1, 2, 4]) add(`dodge-${dodge}`, 62, byte(0), byte(dodge))
  for (const extra of [false, true]) add(`teleport-${extra}`, 65, byte(extra ? 8 : 0), short(0), float(100), float(200), byte(0), ...(extra ? [int(123)] : []))
  add('release-critter', 71, int(100), int(200), short(46), byte(0))
  add('fish-out-npc', 130, short(100), short(200), short(55))
  for (const slots of [[], [0, 1, 57, 58, 59]]) for (const smart of [0, 1]) add(`quick-stack-${slots.length}-${smart}`, 85, int(slots.length), ...slots.map(short), byte(smart))
  for (const command of [0, 1, 2, 3]) add(`display-doll-${command}`, 121, byte(0), int(123), byte(0), byte(command), ...(command === 2 ? [byte(7)] : [short(1), short(1), byte(0)]))
  for (const index of [0, 1, 2, 3]) add(`hat-rack-${index}`, 124, byte(0), int(123), byte(index), short(1), short(1), byte(0))
  // Both references are always key:uint32 + type:int16, even when empty.
  for (const value of [0, projectileKey(0, 51, 2), 65535, 0xffffffff]) {
    const reference = Buffer.alloc(6); reference.writeUInt32LE(value); reference.writeInt16LE(1, 4)
    add(`projectile-trackers-${value}`, 142, byte(0), reference, reference)
  }
  add('npc-buff', 53, short(42), short(20), short(60))
  add('npc-buff-removal', 137, short(42), short(20))
  add('npc-strike-generation', 28, byte(42), byte(255), short(10), float(1), byte(1), byte(0))
  add('npc-debuff-damage', 153, byte(42), short(5))
  add('shimmer-effect', 146, byte(0), float(100), float(200))
  add('shimmer-coin-luck', 146, byte(1), float(100), float(200), int(123))
  add('team-change', 157, byte(0), byte(1))
  add('team-spawn-section', 158, byte(0))
  add('section-request', 159, short(1), short(2))
  add('item-position', 160, short(1), float(100), float(200))
  add('host-token', 161, string('fixture'))
  for (const [id, name] of [[89, 'item-frame'], [123, 'weapon-rack'], [133, 'food-platter'], [149, 'display-jar']]) add(name, id, short(100), short(200), short(1), byte(0), short(0))
  add('leashed-entity', 156, short(100), short(200), short(0))
  // New ItemOwner includes two 7-bit integers and a grab-delay player before position.
  add('item-owner', 22, short(1), byte(0), byte(0), byte(255), byte(0), float(100), float(200))
  return rows
}
