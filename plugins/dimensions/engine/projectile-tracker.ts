// Source slots are bounded by the Terraria wire protocol. A 326 generation is
// an incarnation of that slot, not another live slot. Compact lazy owner tables
// also retain tombstones without an unbounded history or a time-to-live that
// could forget a long-lived pet before a world/player-slot change.
const SLOTS = 1000, OWNERS = 256, GENERATIONS = 16384
type Projectile = { owner: number, projectileId: number, packedKey?: number }
type OwnerTable = { keys: Uint32Array, state: Uint8Array }
export class ProjectileTracker {
  private owners = new Map<number, OwnerTable>()
  private modern: boolean | undefined
  size = 0
  stats = { updates: 0, replacements: 0, staleUpdates: 0, staleDestroys: 0 }
  get allocatedBytes() { return this.owners.size * SLOTS * 5 }
  *keys(): Generator<string> {
    for (const [owner, table] of this.owners) for (let index = 0; index < SLOTS; index++)
      if (table.state[index] === 1) yield this.modern ? String(table.keys[index]) : `${owner}:${index}`
  }
  observe(projectile: Projectile, version: string, destroy = false): boolean {
    const { owner, projectileId: index } = projectile, modern = version === 'Terraria326'
    if (!['Terraria319', 'Terraria326'].includes(version)
      || !Number.isInteger(owner) || owner < 0 || owner >= OWNERS
      || !Number.isInteger(index) || index < 0 || index >= SLOTS) return false
    const key = modern ? projectile.packedKey : ((index << 8) | owner) >>> 0
    if (!Number.isInteger(key) || key! < 0 || key! > 0xffffffff
      || (key! & 255) !== owner || ((key! >>> 8) & 1023) !== index) return false
    if (this.modern !== undefined && this.modern !== modern) return false
    let table = this.owners.get(owner)
    if (!table && destroy) return true
    this.modern = modern
    if (!table) { table = { keys: new Uint32Array(SLOTS), state: new Uint8Array(SLOTS) }; this.owners.set(owner, table) }
    const oldState = table.state[index], oldKey = table.keys[index]
    if (modern && oldState && key !== oldKey) {
      // TCP directions can interleave echoes and delayed deletes. Serial-number
      // arithmetic handles 16383 -> 0; the ambiguous half range is kept stale.
      const advance = ((key! >>> 18) - (oldKey >>> 18) + GENERATIONS) % GENERATIONS
      if (advance >= GENERATIONS / 2) {
        if (destroy) this.stats.staleDestroys++; else this.stats.staleUpdates++
        return true
      }
      this.stats.replacements++
    } else if (modern && oldState === 2 && !destroy) {
      this.stats.staleUpdates++
      return true // A delayed echo cannot resurrect a destroyed incarnation.
    }
    if (oldState === 1) this.size--
    table.keys[index] = key!
    table.state[index] = destroy ? 2 : 1
    if (!destroy) { this.size++; this.stats.updates++ }
    return true
  }
  *drain(owner?: number): Generator<Projectile> {
    for (const [source, table] of this.owners) {
      if (owner !== undefined && source !== owner) continue
      // Release before yielding: send callbacks can re-enter tracking.
      this.owners.delete(source)
      let count = 0
      for (const state of table.state) if (state === 1) count++
      this.size -= count
      for (let index = 0; index < SLOTS; index++) if (table.state[index] === 1)
        yield { owner: source, projectileId: index, ...(this.modern ? { packedKey: table.keys[index] } : {}) }
    }
    if (!this.owners.size) this.modern = undefined
  }
}
