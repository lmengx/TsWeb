// These observations can veto a handoff. Never construct a character from
// client data. TShock remains the only source of the actual inventory.
export function observeEquipment(state, packet, owner, fromServer) {
  const { data: p, packetType: type } = packet
  if (type !== 5 && type !== 147) return
  if (p[3] !== owner) return
  if (type === 147) {
    if (p.length < 5 || p[4] > 2) return
    if (fromServer) delete state.requestedLoadout
    else state.requestedLoadout = p[4]
    if (p[4] !== state.active) {
      // A loadout swap changes both active and spare arrays. Keep only
      // slots outside the two sets that can be remapped.
      for (const slot of state.items.keys()) {
        if (
          (slot >= 59 && slot < 89) ||
          (slot >= 900 && [state.active, p[4]].includes(Math.floor((slot - 900) / 30)))
        )
          state.items.delete(slot)
      }
      state.active = p[4]
    }
    return
  }
  if (p.length < 11) return
  const slot = p.readInt16LE(4)
  if (!((slot >= 59 && slot < 89) || (slot >= 900 && slot < 990))) return
  if (fromServer) {
    state.items.delete(slot)
    return
  }
  // Terraria 326 Item.SetDefaults converts legacy biome key molds into keys.
  // Compare the canonical ID only. Never rewrite the server's archive.
  const id = p.readInt16LE(9)
  state.items.set(slot, [id >= 1803 && id <= 1807 ? 1533 + id - 1803 : id, p.readInt16LE(6), p[8]])
}
export function difference(state, role) {
  if (!state || !role?.inventory) return
  for (const [slot, [id, count, prefix]] of state.items) {
    const item = role.inventory[slot >= 900 ? 260 + slot - 900 : slot]
    if (!item || item.netID !== id || item.stack !== count || (item.prefix ?? item.prefixId ?? 0) !== prefix)
      return slot
  }
}
