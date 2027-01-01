// Wire slot IDs, not TShock database indexes. Keep the reserved gaps out of
// both directions so a spare loadout cannot alias a safe or a bank.
const forward = [
  ...Array.from({ length: 139 }, (_, i) => i),
  ...Array.from({ length: 40 }, (_, i) => 299 + i),
  499,
  ...Array.from({ length: 40 }, (_, i) => 500 + i),
  ...Array.from({ length: 40 }, (_, i) => 700 + i),
  ...Array.from({ length: 90 }, (_, i) => 900 + i),
]
const reverse = new Map(forward.map((slot, i) => [slot, i]))

export function inventory319(packet: Buffer, inbound: boolean): Buffer | null {
  if (packet.length < 11) throw Error('物品栏数据不完整')
  const slot = packet.readInt16LE(4)
  const target = inbound ? forward[slot] : reverse.get(slot)
  if (target === undefined) {
    if (inbound) throw Error('319 客户端物品栏槽位无效')
    return null
  }
  if (target === slot) return packet
  const result = Buffer.from(packet)
  result.writeInt16LE(target, 4)
  return result
}
