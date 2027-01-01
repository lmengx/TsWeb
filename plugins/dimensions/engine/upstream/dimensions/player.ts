import Item from './item.js';
import type Client from './client.js';
import { PlayerBuffsSetPacket, PlayerInfoPacket, PlayerInventorySlotPacket } from 'terraria-packet';

// 319 reserves 40 wire IDs per bank, 326 and normalized 329 reserve 200.
// TShock uses a separate compact index for saved items.
const ACTIVE = 59, WIDTH = 30;

class Player {
  private get spare() { return this.client?.version === 'Terraria319' && !this.client.protocol?.compactInventory ? 260 : 900; }
  public validSlot(slot: number) { return Number.isInteger(slot) && slot >= 0 && slot < this.spare + 3 * WIDTH; }
  public id = 0;
  public name = "";
  public allowedNameChange = false;
  public position = { x: 0, y: 0 };
  public inventory: (Item | undefined)[] = [];
  public questStats: { anglerQuestsFinished: number, golferScoreAccumulated: number } | null = null;
  private info?: PlayerInfoPacket.t;
  private frames = new Map<number, Buffer>();
  private touched = new Set<number>();

  constructor(private client: Client | null) {}

  public rememberInfo(info: PlayerInfoPacket.t) { this.info = info; }

  public rememberFrame(data: Buffer) {
    const type = data[2];
    if (type === 147) {
      const old = this.frames.get(type)?.[4], next = data[4];
      // Switching loadouts swaps the active array twice. Vanilla updates its
      // client clone too, so there may be no subsequent equipment deltas.
      if (old !== undefined && old !== next) {
        for (const index of [old, next]) {
          for (let i = 0; i < WIDTH; i++) {
            const a = ACTIVE + i, b = this.spare + index * WIDTH + i;
            const active = this.inventory[a], spare = this.inventory[b];
            if (active) active.slot = b;
            if (spare) spare.slot = a;
            this.inventory[a] = spare;
            this.inventory[b] = active;
          }
        }
      }
    }
    this.frames.set(type, Buffer.from(data));
  }

  public markSSCSlot(slot: number) {
    if (this.validSlot(slot)) this.touched.add(slot);
  }

  // The client re-uploads its current character as soon as it receives a
  // new player ID, before WorldInfo reveals the destination's SSC mode.
  public localFrame(type: number, slot?: number): Buffer | null {
    if (type === 5 && slot !== undefined && this.validSlot(slot)) {
      const item = this.inventory[slot];
      const result = PlayerInventorySlotPacket.toBuffer({
        playerId: this.id, slot, stack: item?.stack ?? 0, prefix: item?.prefix ?? 0,
        itemType: item?.netID ?? 0, favorited: item?.favorited ?? false, blocked: item?.blocked ?? false
      });
      return result.TAG === 'Ok' ? result._0 : null;
    }
    if (type === 4 && this.info) {
      const result = PlayerInfoPacket.toBuffer({ ...this.info, playerId: this.id, name: this.name });
      return result.TAG === 'Ok' ? result._0 : null;
    }
    const saved = this.frames.get(type);
    if (!saved) return null;
    const data = Buffer.from(saved);
    data[3] = this.id;
    return data;
  }

  public clearBuffs() {
    const empty = PlayerBuffsSetPacket.toBuffer({ playerId: this.id, buffs: [] });
    if (empty.TAG === 'Ok') this.client?.sendDirect(empty._0);
  }

  public restoreLocalCharacter() {
    const send = (type: number, slot?: number) => {
      const data = this.localFrame(type, slot);
      if (data) this.client?.sendDirect(data);
    };
    // The client still has the source SSC flag here. Switch arrays first,
    // then overwrite both the active equipment and every spare loadout.
    send(147);
    for (let slot = 0; slot < this.spare + 3 * WIDTH; slot++) {
      if (this.inventory[slot] || this.touched.has(slot)) send(5, slot);
    }
    this.touched.clear();
    for (const type of [16, 42, 4, 76]) send(type);
    // Vanilla ignores self buff snapshots once the non-SSC WorldInfo arrives.
    this.clearBuffs();
  }
}

export default Player;
