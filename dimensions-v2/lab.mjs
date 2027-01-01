import fs from 'node:fs/promises'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { connect } from './manage.mjs'
import { readStorage } from './storage.mjs'

export class Lab {
  constructor(work, controlPort, report, wait) {
    this.work = work
    this.controlPort = controlPort
    this.report = report
    this.wait = wait
    this.backends = {}
    report.reloads = []
  }
  async apply(config) {
    const managementKey = randomBytes(32).toString('hex')
    if (process.env.DIMENSIONS_TEST_SERVICE) {
      for (const f of await fs.readdir(process.env.DIMENSIONS_TEST_SERVICE))
        await fs.cp(process.env.DIMENSIONS_TEST_SERVICE + '/' + f, this.work + '/' + f, {
          recursive: true,
          errorOnExist: true,
          force: false,
        })
      this.report.package = process.env.DIMENSIONS_TEST_SHA
    } else
      for (const version of ['2.0.0-a', '2.0.0-b'])
        execFileSync(process.execPath, ['dimensions-v2/build.mjs', this.work, version], { windowsHide: true })
    await fs.writeFile(
      this.work + '/service.json',
      JSON.stringify({
        version: process.env.DIMENSIONS_TEST_START || '2.0.0-a',
        controlPort: this.controlPort,
        config,
        managementKey,
        backends: this.backends,
      }),
      { mode: 0o600 },
    )
    this.rpc = await connect(pathToFileURL(this.work + '/manage.mjs'))
    await this.boot(config)
  }
  async boot(config) {
    this.expectedEvents = []
    this.child = spawn(process.execPath, ['kernel.mjs'], {
      windowsHide: true,
      cwd: this.work,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...process.env, DIMENSIONS_FAULT_LAB: '1' },
    })
    const child = this.child
    child.stdout.on('data', (d) => console.log(d.toString().slice(0, 140)))
    child.stderr.on('data', (d) => console.log(d.toString().slice(-350)))
    await this.wait(async () => {
      if (child.exitCode !== null) throw Error('kernel exited')
      return this.rpc('status').catch(() => false)
    }, 'service')
    const denied = await fetch('http://127.0.0.1:' + this.controlPort + '/control', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + config.targets[0].bridgeKey },
      body: JSON.stringify({ method: 'stop' }),
    })
    assert.equal(denied.status, 403)
    this.report.bridgeDeniedAdmin = true
  }
  async arm(op) {
    const before = await this.rpc('status')
    assert.equal(before.replicas, 2)
    const first = once(this.child, 'message', { signal: AbortSignal.timeout(5000) })
    this.child.send({ type: 'arm', op })
    const [armed] = await first
    assert.equal(armed.type, 'armed')
    return async (stable = false) => {
      const after = await this.wait(async () => {
        const s = await this.rpc('status')
        return s.failovers === before.failovers + 1 && s.replicas === 2 && !s.updating && s
      }, 'worker failover ' + op)
      assert.equal(after.pid, before.pid)
      assert.notEqual(after.workerId, before.workerId)
      assert.equal(after.connections, before.connections)
      if (stable) {
        assert.deepEqual(after.leases, before.leases)
        assert.deepEqual(after.players, before.players)
        assert.equal(after.epoch, before.epoch)
      }
      ;(this.report.faults ??= []).push({
        op,
        replicas: after.replicas,
        failovers: after.failovers,
        repairs: after.repairs,
      })
    }
  }
  async restart(config) {
    const before = await this.rpc('status')
    const previous = await this.rpc('options')
    const end = once(this.child, 'exit')
    await this.rpc('stop')
    assert.equal((await end)[0], 0)
    await this.boot(config)
    const now = await this.rpc('status')
    this.report.pids.push(now.pid)
    assert.equal(now.epoch, before.epoch + 1)
    assert.equal(now.version, before.version)
    assert.equal(now.archiveDigest, before.archiveDigest)
    assert.deepEqual((await this.rpc('options')).policy, previous.policy)
    this.report.coldRestart = true
  }
  async read(center) {
    // Each visit is also a checkpoint for the source-stream barrier.
    const status = await this.rpc('status')
    assert.equal(status.dirty, 0)
    ;(this.report.load ??= []).push({
      loopP99Ms: status.loopP99Ms,
      loopMaxMs: status.loopMaxMs,
      pendingBytes: status.pendingBytes,
    })
    this.report.peak = Math.max(this.report.peak ?? 0, status.replicaPeak)
    this.report.barriersObserved = Math.max(
      this.report.barriersObserved ?? 0,
      status.counters.sourceBarriers ?? 0,
    )
    center.state = this.disk()
    assert.equal(
      createHash('sha256').update(JSON.stringify(center.state.archiveRows)).digest('hex'),
      status.archiveDigest,
    )
    this.report.memoryChecks = (this.report.memoryChecks ?? 0) + 1
    center.sessions = new Map(status.leases.map((s) => [s.accountId, s]))
    assert.deepEqual(status.events, this.expectedEvents)
  }
  async conflict(config, api, user, other) {
    const before = await this.rpc('status')
    const lease = before.leases.find((s) => s.sessionId === user.sid)
    const source = await api('/data/dimensions/session/flush', {
      sessionId: user.sid,
      fence: String(lease.fence),
      kick: 'false',
    })
    // Only tamper with the returned test copy. The source retains its frozen original.
    const item = source.data.inventory[280]
    assert.equal(item.netID, user.bag.get(920)[0])
    item.netID = other.bag.get(920)[0]
    assert.notEqual(item.netID, user.bag.get(920)[0])
    const res = await fetch('http://127.0.0.1:' + this.controlPort + '/tsweb/dimensions/a', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + config.targets.find((t) => t.id === 'a').bridgeKey },
      body: JSON.stringify({ ...lease, action: 'archive', data: source.data, revision: source.revision }),
    })
    assert.equal(res.status, 503)
    assert.match((await res.json()).error, /配装变更与原服快照不一致/)
    const after = await this.rpc('status')
    assert.deepEqual(
      after.events.map((e) => e.event),
      ['archive.equipmentMismatch.920'],
    )
    assert.deepEqual(after.leases, before.leases)
    assert.equal(after.archiveDigest, before.archiveDigest)
    assert.equal((await this.rpc('bridges'))[1].unconfirmed, 1)
    this.expectedEvents = after.events
    this.report.conflictingArchiveRejected = true
  }
  disk() {
    return readStorage(this.work + '/data')
  }
  async reload() {
    const old = await this.rpc('status')
    const version = old.version === (process.env.DIMENSIONS_TEST_START || '2.0.0-a') ? process.env.DIMENSIONS_TEST_RELEASE || '2.0.0-b' : process.env.DIMENSIONS_TEST_START || '2.0.0-a'
    if (!this.report.reloads.length) {
      await assert.rejects(this.rpc('stop'), { status: 409 })
      await assert.rejects(this.rpc('reload', { version: 'bad-version' }))
      const marker =
        this.work + '/solo/tshock/tsweb/dimensions/releases/' + version + '/Dimensions.Core.dll.sha256'
      const hash = await fs.readFile(marker)
      await fs.writeFile(marker, 'invalid')
      try {
        await assert.rejects(this.rpc('reload', { version }))
      } finally {
        await fs.writeFile(marker, hash)
      }
      for (const p of await this.rpc('bridges')) {
        assert.equal(p.active, old.version)
        assert.equal(p.candidate, '')
      }
      assert.deepEqual((await this.rpc('status')).players, old.players)
      this.report.invalidBridgeRejected = true
      assert.equal((await this.rpc('status')).epoch, old.epoch)
    }
    const result = await this.rpc('reload', { version })
    const peers = await this.rpc('bridges')
    assert.equal(peers.length, 4)
    for (const p of peers) assert.equal(p.active, version)
    result.bridges = peers.map((p) => [p.active, p.generation])
    const live = await this.rpc('status')
    assert.equal(live.pid, old.pid)
    assert.equal(live.epoch, old.epoch + 1)
    assert.equal(live.version, version)
    assert.equal(live.connections, this.report.users * 2)
    assert.deepEqual(live.leases, old.leases)
    assert.deepEqual(live.archives, old.archives)
    assert.deepEqual(live.players, old.players)
    this.report.reloads.push(result)
    console.log('swapped', live.version, live.epoch, result.pauseMs, 'ms')
  }
  async logout() {
    const start = Date.now()
    await this.wait(async () => {
      const s = await this.rpc('status')
      this.report.exitState = {
        logins: s.logins,
        jobs: s.jobs,
        connections: s.connections,
        pendingDepartures: s.pendingDepartures,
        dirty: s.dirty,
        events: s.events.map((e) => e.event),
        elapsedMs: Date.now() - start,
      }
      return !s.logins && !s.jobs && !s.connections
    }, 'logout')
    assert.deepEqual(
      this.report.exitState.events,
      this.expectedEvents.map((e) => e.event),
    )
  }
  async assertHandoff() {
    const [hall, a, b, solo] = await this.rpc('bridges')
    assert.ok(
      a.handoffs >= this.report.users && b.reads >= this.report.users,
      'Core must handle SSC transfer after activation',
    )
    const status = await this.rpc('status')
    assert.ok(status.counters.commits >= this.report.users && status.counters.input > 0)
    Object.assign(this.report.reloads.at(-1), {
      handoffs: a.handoffs,
      reads: b.reads,
      commits: status.counters.commits,
    })
  }
  async close() {
    if (this.child) {
      const p = this.child
      if (p.exitCode === null) {
        const end = once(p, 'exit')
        try {
          await this.logout()
          this.report.bridgeDiagnostics = (await this.rpc('bridges')).map(
            ({ serverId, conflicts, errors, lastError, unconfirmed }) => ({
              serverId,
              conflicts,
              errors,
              lastError,
              unconfirmed,
            }),
          )
          await this.rpc('stop')
          this.report.gracefulStop = true
        } catch (e) {
          this.report.blockedPeers = await this.rpc('bridges').catch(() => [])
          this.report.stopFailure = e.message
          p.kill()
          this.report.gracefulStop = false
        }
        await end
      }
      this.child = null
    }
    await fs.rm(this.work + '/service.json', { force: true })
    await fs.rm(this.work + '/panel/data/dimensions-v2/gateway.json', { force: true })
  }
}
