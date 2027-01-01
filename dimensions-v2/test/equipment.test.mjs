import assert from 'node:assert/strict'
import test from 'node:test'
import { difference, observeEquipment } from '../equipment.mjs'
function equipment(player, slot, id) {
  const data = Buffer.alloc(12)
  data[3] = player
  data.writeInt16LE(slot, 4)
  data.writeInt16LE(1, 6)
  data.writeInt16LE(id, 9)
  return { packetType: 5, data }
}
test('跨账号的三处备用配装变更不能作为原服交接结果接受', () => {
  const state = { items: new Map(), active: 1 }
  const role = { inventory: Array.from({ length: 350 }, () => ({ netID: 0, stack: 0, prefix: 0 })) }
  for (const [slot, id] of [
    [920, 1903],
    [960, 1906],
    [980, 1907],
  ]) {
    observeEquipment(state, equipment(87, slot, id), 87, false)
    observeEquipment(state, equipment(60, slot, id - 270), 87, true)
    role.inventory[slot - 640] = { netID: id - 270, stack: 1, prefix: 0 }
  }
  for (const slot of [920, 960, 980]) {
    assert.equal(difference(state, role), slot)
    role.inventory[slot - 640].netID += 270
  }
  assert.equal(difference(state, role), undefined)
})
test('Terraria 326 的模具转钥匙仅影响 1803 到 1807，数量冲突仍拒绝', () => {
  const state = { items: new Map(), active: 1 }
  for (let id = 1802; id <= 1808; id++) {
    observeEquipment(state, equipment(87, 920, id), 87, false)
    const role = { inventory: { 280: { netID: id - 270, stack: 1 } } }
    assert.equal(difference(state, role), id === 1802 || id === 1808 ? 920 : undefined)
    role.inventory[280].stack = 2
    assert.equal(difference(state, role), 920)
  }
})
test('合法配装切换只清除可能被交换的槽位，其他玩家广播不能覆盖本人的变更', () => {
  const state = { items: new Map(), active: 0 }
  for (const slot of [59, 79, 900, 930, 960]) observeEquipment(state, equipment(3, slot, 1), 3, false)
  observeEquipment(state, { packetType: 147, data: Buffer.from([7, 0, 147, 3, 1, 0, 0]) }, 3, false)
  assert.deepEqual([...state.items.keys()], [960])
  assert.equal(state.requestedLoadout, 1)
  observeEquipment(state, { packetType: 147, data: Buffer.from([7, 0, 147, 4, 0, 0, 0]) }, 3, true)
  assert.equal(state.requestedLoadout, 1)
  observeEquipment(state, { packetType: 147, data: Buffer.from([7, 0, 147, 3, 1, 0, 0]) }, 3, true)
  assert.equal(state.requestedLoadout, undefined)
  observeEquipment(state, equipment(3, 960, 5), 3, true)
  assert.equal(state.items.size, 0)
})
