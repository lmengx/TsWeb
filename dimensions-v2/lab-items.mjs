import assert from 'node:assert/strict'

import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

// Vanilla game packets only. The separate test plugin creates an empty
// temporary chest and observes the game thread. It cannot move an item.
const marker = 3
const slot = 15
function packet(type, size, ...fields) {
  const b = Buffer.alloc(size)
  b.writeUInt16LE(size)
  b[2] = type
  fields.forEach((v, i) => b.writeInt16LE(v, 3 + i * 2))
  return b
}
export async function items(lab, users, wire, wait, api) {
  const report = (lab.report.items = { checks: [], rolls: 0 })
  const counts = new Map(users.map((u, i) => [u.name, 100 + i]))
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0)
  report.initial = total
  const players = (s, u) => s.players.find((p) => p.name === u.name)
  let s
  async function until(label, predicate) {
    try {
      return await wait(
        async () => {
          const raw = (await api('/data/dimensions/lab')).state
          if (!raw) return false
          s = JSON.parse(raw)
          return s.players.length === users.length && predicate(s)
        },
        label,
        6500,
      )
    } catch (e) {
      console.log('item observation', label, JSON.stringify(s)?.slice(0, 550))
      throw e
    }
  }
  const update = (u, n) => wire(u.id, slot, n ? marker : 0, n)
  const send = (u, ...packets) => u.socket.write(Buffer.concat(packets))
  const chest = (amount) => {
    const b = packet(32, 11, s.index)
    b.writeInt16LE(amount, 6)
    b.writeInt16LE(amount ? marker : 0, 9)
    return b
  }
  const change = (u, delta) => {
    const n = counts.get(u.name) + delta
    counts.set(u.name, n)
    return update(u, n)
  }
  const check = async (label, box, ground) => {
    await until(
      label,
      (r) =>
        r.chests === report.baseChests + box &&
        r.slot === box &&
        r.ground.reduce((a, g) => a + g.count, 0) === ground &&
        r.players.every((p) => counts.get(p.name) === p.count),
    )
    const n = s.players.reduce((a, p) => a + p.count, 0)
    assert.equal(n + s.chests + ground, total + report.baseChests)
    report.checks.push({ label, players: n, chest: box, ground, total })
    console.log('conserved', label, n, box, ground)
  }
  async function rollover(during) {
    const old = await lab.rpc('status')
    const initial = process.env.DIMENSIONS_TEST_START || '2.0.0-a'
    const target = old.version === initial ? process.env.DIMENSIONS_TEST_RELEASE || '2.0.0-b' : initial
    const action = lab.rpc('reload', { version: target, expectedEpoch: old.epoch, operationId: randomUUID() })
    action.catch(() => {})
    await wait(async () => (await lab.rpc('status')).updating, 'live publication', 2000)
    during?.()
    const done = await action
    assert.equal(done.stage, 'complete')
    const after = await lab.rpc('status')
    assert.equal(after.pid, old.pid)
    assert.deepEqual(after.players, old.players)
    assert.deepEqual(after.leases, old.leases)
    report.rolls++
  }
  await until('initial', (r) => r.players.every((p) => p.count === 0) && !r.slot && !r.ground.length)
  report.baseChests = s.chests
  for (const u of users) send(u, update(u, counts.get(u.name)))
  await check('seed', 0, 0)
  const [seller, buyer, donor] = users
  send(seller, packet(31, 7, s.x, s.y))
  await until('seller open', (r) => players(r, seller).chest === r.index)
  // Leave exactly half the chest frame inside the old worker.
  const deposit = chest(17)
  seller.holding = true
  send(seller, deposit.subarray(0, 6))
  await wait(
    async () => (await lab.rpc('status')).players.find((p) => p.id === seller.sid).partialBytes === 6,
    'partial chest',
  )
  await rollover()
  const switchAway = (user) => lab.rpc('switch', { sessionId: user.sid, targetId: 'b' })
  await assert.rejects(switchAway(seller), { status: 409, message: /未收完整/ })
  report.partialGuard = true
  send(seller, deposit.subarray(6), change(seller, -17))
  seller.holding = false
  await check('chest deposit', 17, 0)
  await assert.rejects(switchAway(seller), { status: 409, message: /关闭箱子/ })
  report.openChestGuard = true
  send(seller, packet(33, 10, -1, s.x, s.y))
  await until('seller close', (r) => players(r, seller).chest === -1)
  send(buyer, packet(31, 7, s.x, s.y))
  await until('buyer open', (r) => players(r, buyer).chest === r.index)
  await rollover(() => send(buyer, chest(0), change(buyer, 17)))
  await check('chest withdrawal by peer', 0, 0)
  send(buyer, packet(33, 10, -1, s.x, s.y))
  await until('buyer close', (r) => players(r, buyer).chest === -1)
  // Terraria transfers between players using world items. Let the server
  // select the actual recipient, never assume who got the reservation.
  for (const [u, cross] of [
    [donor, true],
    [buyer, false],
  ]) {
    const n = cross ? 11 : 7
    const drop = packet(21, 27, 400)
    const p = players(s, u)
    drop.writeFloatLE(p.x + 4, 5)
    drop.writeFloatLE(p.y, 9)
    drop.writeInt16LE(n, 21)
    drop[24] = cross ? 2 : 1
    drop.writeInt16LE(marker, 25)
    await rollover(() => send(u, change(u, -n), drop))
    await check(cross ? 'give' : 'drop', 0, n)
    await until(
      'reservation',
      (r) =>
        r.ground.length === 1 &&
        r.players.some((q) => q.id === r.ground[0].owner && (cross ? q.name !== u.name : q.name === u.name)),
    )
    const [{ id, owner }] = s.ground
    const receiver = users.find((r) => players(s, r).id === owner)
    assert.equal(receiver !== u, cross)
    if (cross) report.exchange = [u.name, receiver.name]
    const take = packet(151, 5, id)
    receiver.holding = true
    send(receiver, take.subarray(0, 4))
    await wait(
      async () => (await lab.rpc('status')).players.find((row) => row.id === receiver.sid).partialBytes === 4,
      'partial pickup',
    )
    if (cross) {
      const recover = await lab.arm('now')
      await recover(true)
    } else await rollover()
    send(receiver, take.subarray(4), change(receiver, n))
    receiver.holding = false
    await check(cross ? 'peer pickup after crash' : 'pickup after reload', 0, 0)
  }
  await sleep(200)
  await check('settled', 0, 0)
  for (const u of users) {
    u.trade = counts.get(u.name)
    u.bag.set(slot, [marker, u.trade])
  }
  report.final = Object.fromEntries(counts)
}
