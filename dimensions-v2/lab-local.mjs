import { storage } from './storage.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs/promises'
import path from 'node:path'

export async function seed({ work, users, targets, report }) {
  const n = process.argv.includes('--real-size') ? 2012 : 64
  const state = { schema: 1, revision: 0, accounts: [], mappings: [], archiveRows: [], fences: {} }
  for (let i = 0; i < n; i++) {
    const u = users[i],
      id = randomUUID()
    if (u) u.centerId = id
    const name = u?.name || 'Offline' + i
    state.accounts.push({
      id,
      name,
      passwordHash: null,
      group: 'default',
      uuids: [{ value: u?.uuid || randomUUID(), enrolledAt: 1 }],
      owners: [],
      registeredAt: 1,
      lastAccessedAt: null,
      knownIPs: [],
      lastTargetId: null,
    })
    for (const target of targets) {
      const localId = target.id === 'a' || i >= 1977 ? i + 1 : 1 + ((i + 1) % Math.min(1977, n))
      state.mappings.push({ accountId: id, serverId: target.serverId, localId })
    }
  }
  storage(work + '/data', state, true).close()
  report.accounts = n
  report.mappings = n * 2
  if (process.argv.includes('--real-size')) {
    const names = new Map(state.accounts.map((a) => [a.id, a.name]))
    for (const t of targets) {
      const db = new DatabaseSync(path.join(work, t.id, 'tshock/tshock.sqlite'), { timeout: 4000 })
      try {
        db.exec('BEGIN IMMEDIATE')
        const insert = db.prepare(
          "INSERT INTO Users(ID,Username,Usergroup,Password,UUID,KnownIPs) VALUES(?,?,'default','!lab!','','[]')",
        )
        for (const m of state.mappings)
          if (m.serverId === t.serverId) insert.run(m.localId, names.get(m.accountId))
        db.exec('COMMIT')
      } finally {
        db.close()
      }
    }
    report.historicalUsers = n * targets.length
    report.differentLocalIds = 1977
  }
}

export async function exercise({
  work,
  lab,
  users,
  targets,
  report,
  config,
  servers,
  allSlots,
  archiveSlots,
  expected,
  joinPlayers,
  wait,
  change,
  delay,
  rounds,
  walk,
  wire,
}) {
  const progress = { a: 0, b: 0 }
  report.reconnects = 0
  report.diskChecks = 0
  report.quickMs = []
  const check = async (world, spawns) => {
    await wait(
      async () => {
        for (const u of users)
          if (u.failure || u.closed) throw Error(u.name + ' ' + (u.failure || 'closed') + ' at ' + world)
        const sessions = await lab.rpc('sessions')
        return (
          sessions.length === users.length &&
          users.every((u) => {
            const s = sessions.find((x) => x.name === u.name)
            if (
              !s?.connected ||
              s.targetId !== world ||
              s.transfer.result !== 'completed' ||
              u.spawns < spawns
            )
              return false
            u.sid = s.id
            return true
          })
        )
      },
      'all local clients ' + world,
      100000,
    )
    await delay(250)
    const step = progress[world]
    const saved = new DatabaseSync(path.join(work, world, 'tshock/tshock.sqlite'), {
      readOnly: true,
      timeout: 4000,
    })
    const vitals = new Map(
      saved
        .prepare('SELECT Account AS id,Health AS hp,Mana AS mp FROM tsCharacter')
        .all()
        .map((r) => [r.id, [r.hp, r.mp]]),
    )
    saved.close()
    for (const u of users) {
      assert.equal(u.ssc, true)
      const want = expected(u, step)
      for (const slot of allSlots)
        assert.deepEqual(
          u.bag.get(slot),
          want.get(slot),
          world + ' ' + u.name + ' step ' + step + ' slot ' + slot,
        )
      assert.equal(u.loadout, step % 3)
      if (step)
        assert.deepEqual(
          [u.hp, u.mp],
          vitals.get(world === 'a' ? u.i + 1 : u.i + 2),
          'vitals vs native save ' + world + ' ' + u.name,
        )
      report.visits++
    }
    const s = await lab.rpc('status')
    assert.equal(s.pendingDepartures, 0)
    assert.equal(s.dirty, 0)
    assert.equal(s.logins, users.length)
    assert.equal(s.archives.length, 0)
    console.log('local', world, step, report.visits, s.loopP99Ms, s.loopMaxMs)
  }
  const disk = async (world) => {
    const target = targets.find((t) => t.id === world),
      d = path.join(work, world, 'tshock')
    const db = new DatabaseSync(path.join(d, 'tshock.sqlite'), { readOnly: true, timeout: 4000 })
    try {
      for (const u of users) {
        const id = world === 'a' ? u.i + 1 : u.i + 2
        const row = db
          .prepare('SELECT LocalId, Username FROM DimensionIdentities WHERE AccountId=?')
          .get(u.centerId)
        assert.equal(row.LocalId, id)
        assert.equal(row.Username, u.name)
        const ch = db
          .prepare('SELECT Inventory AS bag,currentLoadoutIndex AS equip FROM tsCharacter WHERE Account=?')
          .get(id)
        const bag = ch.bag.split('~')
        const want = expected(u, progress[world])
        assert.equal(bag.length, archiveSlots.length)
        for (const [i, slot] of archiveSlots.entries()) {
          const [item, n] = bag[i].split(',').map(Number)
          assert.deepEqual(
            item ? [item, n] : undefined,
            want.get(slot),
            'disk ' + world + ' ' + u.name + ' slot ' + slot + ' raw ' + bag[i],
          )
        }
        assert.equal(ch.equip, progress[world] % 3)
        const proof = JSON.parse(
          await fs.readFile(path.join(d, 'tsweb/dimensions/local-checkpoints', id + '.json')),
        )
        assert.equal(proof.serverId, target.serverId)
        assert.equal(proof.accountId, u.centerId)
        assert.ok(!proof.pending)
        report.diskChecks++
      }
    } finally {
      db.close()
    }
  }
  async function disconnect() {
    for (const u of users) u.socket.destroy()
    await wait(() => users.every((u) => u.closed), 'client closes')
  }
  const write = async (world, step) => {
    users.forEach((u) => {
      change(u, step)
      walk(u)
    })
    if (world === 'a' && step <= rounds && process.argv.includes('--instant-logout')) {
      // Send no follow-up state or artificial delay before the TCP close.
      await Promise.all(users.map((u) => new Promise((resolve) => u.socket.end(resolve))))
    } else if (!process.argv.includes('--immediate') || world === 'a') await delay(550)
    progress[world] = step
  }
  const jump = async (from, to) => {
    const spawns = users[0].spawns + 1
    await Promise.all(
      users.map(async (u) => {
        if (process.argv.includes('--buff')) u.buff = 298
        const result = await lab.rpc('switch', { sessionId: u.sid, targetId: to })
        assert.equal(result.result, 'completed')
        report.switches++
      }),
    )
    await check(to, spawns)
    if (process.argv.includes('--buff'))
      for (const u of users) {
        assert.notEqual(u.buff, 298, '旧光女 Buff 跨服残留')
        report.buffProbes = (report.buffProbes ?? 0) + 1
      }
    await disk(from)
  }
  await joinPlayers()
  await check('a', 1)
  report.slotsPerCharacter = allSlots.length
  const api = servers.get('a').api
  const a = targets.find((t) => t.id === 'a'),
    b = targets.find((t) => t.id === 'b')
  const authorize = (patch) =>
    api('/data/dimensions/session/authorize', {
      grant: JSON.stringify({
        sessionId: randomUUID(),
        uuid: randomUUID(),
        fence: 1,
        serverId: a.serverId,
        sscMode: 'local',
        id: users[0].centerId,
        name: users[0].name,
        localId: 1,
        group: 'default',
        archiveGroupId: '',
        ...patch,
      }),
    })
  for (const patch of [
    { serverId: b.serverId },
    { sscMode: 'shared' },
    { localId: 2 },
    { id: randomUUID(), localId: null },
  ])
    await assert.rejects(authorize(patch), { status: 409 })
  report.rejectedGrants = 4
  if (process.argv.includes('--items')) {
    await (await import('./lab-items.mjs')).items(lab, users, wire, wait, api)
  }
  async function refusedWrite() {
    const dir = path.join(work, 'a', 'tshock')
    const db = new DatabaseSync(path.join(dir, 'tshock.sqlite'), { timeout: 4000 })
    const u = users[0]
    const lease = (await lab.rpc('status')).leases.find((s) => s.sessionId === u.sid)
    const send = (id, expectedLoadout) =>
      api('/data/dimensions/session/flush', {
        sessionId: u.sid,
        fence: String(lease.fence),
        localId: String(id),
        ...(expectedLoadout === undefined ? {} : { expectedLoadout: String(expectedLoadout) }),
        kick: 'false',
      })
    const bag = () => db.prepare('SELECT Inventory FROM tsCharacter WHERE Account=1').get().Inventory
    try {
      const old = bag()
      const receipt = path.join(dir, 'tsweb/dimensions/local-checkpoints/1.json')
      const before = await fs.readFile(receipt, 'utf8')
      await assert.rejects(send(1, (u.loadout + 1) % 3), { status: 409 })
      assert.equal(await fs.readFile(receipt, 'utf8'), before)
      assert.equal(bag(), old)
      report.staleLoadoutRejected = true
      await assert.rejects(send(2), { status: 409 })
      assert.equal(bag(), old)
      report.wrongLocalIdRejected = true
      db.exec(
        "CREATE TRIGGER lab_refuse BEFORE UPDATE ON tsCharacter WHEN NEW.Account=1 BEGIN SELECT RAISE(ABORT,'lab write denied'); END",
      )
      try {
        await assert.rejects(send(1), { status: 409 })
        assert.equal(bag(), old)
        assert.equal(await fs.readFile(receipt, 'utf8'), before)
        const row = JSON.parse(await fs.readFile(receipt + '.pending'))
        assert.equal(
          (await lab.rpc('bridges')).find((x) => x.serverId === targets.find((t) => t.id === 'a').serverId)
            .unconfirmed,
          1,
        )
        assert.equal(row.sessionId, u.sid)
        assert.equal(row.fence, lease.fence)
        assert.equal(row.pending.inventory.length, archiveSlots.length)
        assert.deepEqual(
          (await lab.rpc('status')).leases.find((s) => s.sessionId === u.sid),
          lease,
        )
        report.refusedWriteProtected = true
      } finally {
        db.exec('DROP TRIGGER lab_refuse')
      }
    } finally {
      db.close()
    }
  }
  for (let r = 1; r <= rounds; r++) {
    await write('a', r)
    await disconnect()
    const then = Date.now()
    await delay(r % 2 ? 50 : 1000)
    await joinPlayers()
    await check('a', 1)
    report.quickMs.push(Date.now() - then)
    report.reconnects += users.length
    await disk('a')
    const before = await lab.rpc('status')
    assert.ok(before.counters.leaveBarriers >= users.length, 'SSC leave must drain every player stream')
    report.leaveBarriers = (report.leaveBarriers ?? 0) + before.counters.leaveBarriers
    const version =
      before.version === process.env.DIMENSIONS_TEST_START
        ? process.env.DIMENSIONS_TEST_RELEASE
        : process.env.DIMENSIONS_TEST_START
    const reload = await lab.rpc('reload', {
      version,
      expectedEpoch: before.epoch,
      operationId: randomUUID(),
    })
    assert.equal(reload.stage, 'complete')
    report.reloads.push({ version, pauseMs: reload.pauseMs })
    if (r === 1 && process.argv.includes('--refuse-write')) {
      await write('a', 20)
      await refusedWrite()
    }
    await jump('a', 'b')
    if (report.refusedWriteProtected) {
      for (const peer of await lab.rpc('bridges')) assert.equal(peer.unconfirmed, 0)
      report.writeRetryVerified = true
    }
    await write('b', 300 + r)
    await jump('b', 'a')
  }
  await disconnect()
  await lab.logout()
  await disk('a')
  await lab.restart(config)
  await joinPlayers()
  await check('a', 1)
  await jump('a', 'b')
  if (process.argv.includes('--maintenance')) {
    async function setMaintenance(enabled) {
      const { config: settings } = await lab.rpc('configuration')
      const { policy, epoch } = await lab.rpc('options')
      Object.assign(settings.targets.find((t) => t.id === 'b').maintenance, { mode: 'world', enabled })
      return lab.rpc('configure', {
        operationId: randomUUID(),
        expectedEpoch: epoch,
        policy: { ...policy, advanced: { settings } },
      })
    }
    const enabled = await setMaintenance(true)
    const result = await lab.rpc('maintenanceTransfer', {
      expectedEpoch: enabled.epoch,
      changes: [{ targetId: 'b', destinationId: 'maintenance' }],
    })
    assert.equal(result.results.length, users.length)
    for (const entry of result.results) assert.equal(entry.maintenance, true, entry.error)
    report.maintenanceCommits = (await lab.rpc('status')).counters.maintenanceCommits
    assert.equal(report.maintenanceCommits, users.length)
    await disk('b')
    await wait(
      async () =>
        (await lab.rpc('sessions')).filter((s) => s.maintenanceTargetId === 'b' && s.connected).length ===
        users.length,
      'maintenance',
    )
    await setMaintenance(false)
    await check('b', 3)
    report.maintenance = true
  }
  await disconnect()
  await lab.logout()
  await disk('b')
  const state = lab.disk()
  assert.equal(state.archiveRows.length, 0)
  assert.equal(state.mappings.length, report.mappings)
  if (report.historicalUsers) {
    for (const t of targets) {
      const db = new DatabaseSync(path.join(work, t.id, 'tshock/tshock.sqlite'), {
        readOnly: true,
        timeout: 4000,
      })
      try {
        const users = db.prepare('SELECT ID,Username FROM Users').all()
        assert.equal(users.length, report.accounts)
        const count = db.prepare('SELECT count(*) AS n FROM DimensionIdentities')
        // A second SQLite implementation may be committing a rollback
        // journal. A read-only observer must never try to recover it.
        let last = -1
        await wait(() => {
          try {
            const n = count.get().n
            if (Math.floor(n / 500) !== last) {
              console.log('directory', t.id, n)
              last = Math.floor(n / 500)
            }
            return n === report.accounts
          } catch (e) {
            if (e.errcode === 776 || e.errcode === 5) return false
            throw e
          }
        }, 'offline directory ' + t.id, 240000)
        assert.equal(
          db
            .prepare(
              'SELECT count(*) AS n FROM DimensionIdentities d LEFT JOIN Users u ON u.ID=d.LocalId WHERE u.Username IS NULL OR u.Username<>d.Username',
            )
            .get().n,
          0,
        )
        report.directory ??= {}
        report.directory[t.id] = count.get().n
      } finally {
        db.close()
      }
    }
  }
  if (report.items) {
    const saved = new DatabaseSync(path.join(work, 'a', 'tshock/tshock.sqlite'), {
      readOnly: true,
      timeout: 4000,
    })
    try {
      const total = saved
        .prepare('SELECT Inventory FROM tsCharacter')
        .all()
        .reduce(
          (sum, row) =>
            sum +
            row.Inventory.split('~').reduce((s, v) => {
              const [id, n] = v.split(',').map(Number)
              return s + (id === 3 ? n : 0)
            }, 0),
          0,
        )
      assert.equal(total, report.items.initial)
      report.items.diskTotal = total
    } finally {
      saved.close()
    }
  }
}
