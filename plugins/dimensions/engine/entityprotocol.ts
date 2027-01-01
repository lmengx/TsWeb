// Terraria326 NetMessage / MessageBuffer: projectiles use a packed 32-bit key
// (spawner:8, index:10, generation:14). The dependency still uses the old layout.
export function parseProjectile326(data: Buffer) {
  const invalid = () => ({ TAG: 'Error', _0: { TAG: 'InvalidPacketLength', _0: data.length } } as const)
  if (data.length < 7 || data.readUInt16LE(0) !== data.length) return invalid()
  const packedKey = data.readUInt32LE(3)
  const identity = { packedKey, owner: packedKey & 255, projectileId: (packedKey >>> 8) & 1023, generation: packedKey >>> 18 }
  if (identity.projectileId >= 1000) return invalid()
  if (data[2] === 29) {
    if (data.length !== 15) return invalid()
    return { TAG: 'Ok', _0: { TAG: 'ProjectileDestroy', _0: { ...identity, x: data.readFloatLE(7), y: data.readFloatLE(11) } } } as const
  }
  if (data[2] !== 27 || data.length < 26) return invalid()
  const flags = data[25]
  let offset = 26, flags2 = 0
  if (flags & 4) {
    if (offset >= data.length) return invalid()
    flags2 = data[offset++]
  }
  const sizes = [[1, 4], [2, 4], [8, 2], [16, 2], [32, 4], [64, 2]]
  const expected = offset + sizes.reduce((sum, [flag, size]) => sum + ((flags & flag) ? size : 0), 0) + ((flags2 & 1) ? 4 : 0)
  if (data.length !== expected) return invalid()
  const single = () => { const value = data.readFloatLE(offset); offset += 4; return value }
  const short = () => { const value = data.readInt16LE(offset); offset += 2; return value }
  const ai0 = flags & 1 ? single() : undefined, ai1 = flags & 2 ? single() : undefined
  const bannerIdToRespondTo = flags & 8 ? data.readUInt16LE(offset) : undefined
  if (flags & 8) offset += 2
  const damage = flags & 16 ? short() : undefined, knockback = flags & 32 ? single() : undefined
  const originalDamage = flags & 64 ? short() : undefined, ai2 = flags2 & 1 ? single() : undefined
  return { TAG: 'Ok', _0: { TAG: 'ProjectileSync', _0: {
    ...identity, x: data.readFloatLE(7), y: data.readFloatLE(11), vx: data.readFloatLE(15), vy: data.readFloatLE(19),
    projectileType: data.readInt16LE(23), ai: [ai0, ai1, ai2], bannerIdToRespondTo, damage, knockback, originalDamage,
  } } } as const
}

export function projectileRemoval(projectile: { packedKey?: number, projectileId: number, owner: number }, version: string) {
  const data = Buffer.alloc(version === 'Terraria326' ? 15 : 6)
  data.writeUInt16LE(data.length); data[2] = 29
  if (version === 'Terraria326') {
    data.writeUInt32LE(projectile.packedKey!, 3)
    // Vanilla 326 treats a non-finite death position as silent deactivation.
    // Finite positions run Kill(), which can spawn damaging child projectiles.
    data.writeFloatLE(NaN, 7); data.writeFloatLE(NaN, 11)
  } else {
    data.writeInt16LE(projectile.projectileId, 3); data[5] = projectile.owner
  }
  return data
}
