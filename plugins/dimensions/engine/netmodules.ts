import { Parser } from 'terraria-packet'
import { parseProjectile326 } from './entityprotocol.js'

// Terraria 1.4.5.8 (release 326), NetworkInitializer.Load(): CreativeUnlocks
// occupies slot 5 and TagEffectState is absent. The bundled parser uses the
// release-319 layout. Translate a COPY for parsing; forwarded bytes stay intact.
const wire326ToParser = new Map([[6, 5], [7, 6], [8, 7], [9, 8], [10, 9], [11, 10], [12, 11]])
const parserToWire326 = new Map([...wire326ToParser].map(([wire, parser]) => [parser, wire]))

export function parsePacket(data: Buffer, fromServer: boolean, version: string, ignored?: any) {
  if (version === 'Terraria326' && (data[2] === 27 || data[2] === 29)) {
    if (ignored?.includes(data[2] === 27 ? 'ProjectileSync' : 'ProjectileDestroy'))
      return { TAG: 'Error', _0: 'IgnoredPacket' } as const
    return parseProjectile326(data)
  }
  // Vanilla CatchNPC contains only an Int16 NPC index. The dependency also
  // reads a playerId byte which is not on the wire: the backend uses whoAmI.
  // Keep this gameplay packet opaque, with its exact frame length checked.
  if (!fromServer && data[2] === 70) {
    if (data.length !== 5 || data.readUInt16LE(0) !== data.length)
      return { TAG: 'Error', _0: { TAG: 'InvalidPacketLength', _0: data.length } } as const
    return { TAG: 'Error', _0: 'IgnoredPacket' } as const
  }
  if (version === 'Terraria326' && data[2] === 82 && data.length >= 5) {
    const moduleId = data.readUInt16LE(3)
    // The dependency has no CreativeUnlocks decoder. Keep the module opaque.
    if (moduleId === 5) return { TAG: 'Error', _0: 'IgnoredPacket' } as const
    const mapped = wire326ToParser.get(moduleId)
    if (mapped !== undefined) {
      data = Buffer.from(data)
      data.writeUInt16LE(mapped, 3)
    }
  }
  const parsed = Parser.parse(data, fromServer, ignored)
  if (version === 'Terraria326' && parsed.TAG === 'Ok' && parsed._0.TAG === 'NpcUpdate') {
    // Same total width as the legacy Int16, but these are two separate bytes.
    Object.assign(parsed._0._0, { npcSlotId: data[3], generation: data[4] })
  }
  return parsed
}

// Only apply to proxy-generated dependency output, never forwarded wire data.
export function generatedNetModule(data: Buffer, version: string): Buffer {
  if (version !== 'Terraria326' || data[2] !== 82 || data.length < 5) return data
  const moduleId = data.readUInt16LE(3), mapped = parserToWire326.get(moduleId)
  if (moduleId === 12) throw new Error('Terraria 1.4.5.8 不支持 TagEffectState 模块')
  if (mapped === undefined) return data
  const wire = Buffer.from(data)
  wire.writeUInt16LE(mapped, 3)
  return wire
}
