import { parentPort, workerData } from 'node:worker_threads'
import { createHash, randomBytes } from 'node:crypto'
import { Runtime } from '../plugins/dimensions/engine/runtime.ts'
import { CenterCoordinator } from '../plugins/dimensions/center-service.js'
import { ingress, flush } from './transport.mjs'
import { checkpoint, restore } from './checkpoint.mjs'
import { applyPolicy, readPolicy } from './policy.mjs'
import path from 'node:path'
import { advance, effect, complete, emit } from './replica.mjs'
import { storage, delta } from './storage.mjs'
import { difference, observeEquipment } from './equipment.mjs'
import { archiveOperation } from '../plugins/dimensions/automation-archives.js'
import { management, publicConfig } from './admin.mjs'
import { departures } from './departures.mjs'

const { home, backends, cold } = workerData
workerData.config.requirePopulation = true
let config = applyPolicy(structuredClone(workerData.config), workerData.policy)
let busy = 0,
  active = false,
  sequence = 0
const counters = { input: 0, center: 0, commits: 0, equipmentChecks: 0 }
const runtime = new Runtime((event) => {
  if (event.type === 'joined') {
    const id = runtime.clients.get(event.sessionId)?.socket.id
    if (id) emit({ type: 'admitted', id })
  }
  if (event.type === 'maintenance.entered') {
    const source = accounts.observations.get(event.sessionId)
    if (source) source.detached = true
  }
  if (event.type === 'connection.failed') emit({ type: 'audit', event: event.code })
  if (
    ['joined', 'left', 'switching', 'fallback', 'maintenance.entered', 'maintenance.returning'].includes(
      event.type,
    )
  )
    emit({ type: 'log', event: { type: event.type, targetId: event.targetId, sessionId: event.sessionId } })
  if (event.type === 'left') emit({ type: 'left', sessionId: event.sessionId })
})
let draining = false
runtime.backend326 = true
const move = runtime.switch.bind(runtime)
// Commands issued inside Terraria use the same barrier as the HTTP API.
runtime.switch = async (sessionId, targetId, automatic = false) => {
  const client = runtime.clients.get(sessionId)
  if (automatic || !client) return move(sessionId, targetId, automatic)
  const meta = runtime.meta(client)
  if (meta.pending || meta.preparing) throw Error('当前切服尚未完成')
  emit({ type: 'intent', data: { sessionId, targetId } })
  if (draining) client.sendChatMessage('正在更新维度，切服请求将在更新结束后处理。')
  return { sessionId, targetId, result: 'queued' }
}
function progress() {
  const waiting = []
  for (const c of runtime.clients.values()) {
    const m = runtime.meta(c)
    const stage = m.preparing
      ? 'saving'
      : m.pending
        ? 'joining'
        : !m.networkReady || !m.ack || m.identityBusy || m.isolation?.active
          ? 'login'
          : null
    if (stage) waiting.push({ sessionId: c.ID, stage })
  }
  for (const [id, job] of accounts.imports) if (job.expiresAt <= Date.now()) accounts.imports.delete(id)
  return { waiting, busy, jobs: accounts.accountJobs.size, dirty: center.unsaved.size }
}
const service = {
  ...departures(),
  // Virtual maintenance closes the real TCP leg before another ticket
  // can be issued. Only wait for its fenced leave proof, never flush a
  // TShock object in the middle of native logout.
  sourceDetached: (session) => {
    const seen = accounts.observations.get(session.sessionId)
    return seen?.detached === true && seen.targetId === session.targetId && seen.fence === session.fence
  },
  serial: (fn) => fn(),
  archiveFile: (action, id, bytes) => effect('archiveFile', { action, id, bytes }),
  ctx: { paths: { dataOf: () => home } },
  state: { config },
  supervisor: { rpc: (method, data) => handle(method, data) },
  audit: (event, details) => emit({ type: 'audit', event: details ? { type: event, ...details } : event }),
  async ackArchive(target, { sessionId, fence, revision }) {
    const receipt = {
      sessionId,
      fence: String(fence),
      revision: String(revision),
    }
    // A missing transport response does not undo the commit. Resend only
    // the identical idempotent receipt, never a snapshot or a validation error.
    for (let i = 0; ; i++) {
      let reply
      try {
        reply = await this.remote(target.serverId, '/data/dimensions/session/ack', receipt)
      } catch (err) {
        if (i >= 2 || ![502, 503, 504].includes(err.status)) throw err
        await new Promise((resolve) => setTimeout(resolve, 100 * (i + 1)))
        continue
      }
      if (reply.acknowledged !== true) throw Error('子服未确认归档')
      return
    }
  },
  async remote(id, route, body) {
    const backend = backends[id]
    if (!active || !backend || !route.startsWith('/data/dimensions/')) throw Error('子服未就绪')
    if (route === '/data/dimensions/session/flush' && body?.kick === 'false' && body.departing !== 'true') {
      const observed = accounts.observations.get(body.sessionId)
      if (
        observed?.requestedLoadout != null &&
        String(observed.fence) === body.fence &&
        (observed.maintenancePending || runtime.clients.get(body.sessionId)?.tswebManaged?.pending)
      ) {
        body = { ...body, expectedLoadout: String(observed.requestedLoadout) }
        const result = await effect('bridge', { id, route, body })
        // This explicit rejection precedes freezing, saving and issuing a
        // target ticket. A timeout or any other 409 is never treated this way.
        if (result?.loadoutPending === true)
          throw Object.assign(Error('原服尚未应用最新配装，请确认配装后重试切服'), {
            status: 409,
            sourceRetained: true,
          })
        return result
      }
    }
    return effect('bridge', { id, route, body })
  },
}
const accounts = new CenterCoordinator(service)
accounts.observations = new Map()
const barriers = new Map()
const finishing = new Map()
async function sourceBarrier(data, closing = false) {
  const c = runtime.clients.get(data.sessionId)
  const meta = c && runtime.meta(c)
  if (
    accounts.observations.get(data.sessionId)?.detached ||
    !c?.connected ||
    (!closing && !meta.pending) ||
    !c.ingame ||
    !accounts.observations.has(c.ID) ||
    data.unusedFence
  )
    return
  const socket = c.server.socket
  if (!socket.writable) throw Error('原服连接已关闭')
  const frame = Buffer.alloc(21)
  frame.writeUInt16LE(frame.length)
  frame[2] = 67
  frame.writeInt16LE(-17005, 3)
  randomBytes(16).copy(frame, 5)
  const gate = { ...Promise.withResolvers(), socket, frame }
  barriers.set(c.ID, gate)
  const timeout = setTimeout(() => gate.reject(Error('原服尚未确认收到最后一批物品操作')), 4000)
  try {
    c.server.sendDirect(frame)
    await gate.promise
    if (closing) counters.leaveBarriers = (counters.leaveBarriers ?? 0) + 1
    else counters.sourceBarriers = (counters.sourceBarriers ?? 0) + 1
  } finally {
    clearTimeout(timeout)
    barriers.delete(c.ID)
  }
}
runtime.beforeMaintenance = async (client) => {
  const meta = runtime.meta(client)
  const state = accounts.observations.get(client.ID)
  if (!state || state.detached) return
  if (!meta.networkReady || meta.pending || meta.preparing || barriers.has(client.ID))
    throw Error('玩家仍在进服或交档，请稍后重试')
  if (client.bufferPacket?.length || state.chest >= 0 || state.openingUntil > Date.now())
    throw Error('请等待游戏消息完整并关闭箱子后再维护转移')
  const socket = client.server.socket
  meta.preparing = true
  try {
    await sourceBarrier({ sessionId: client.ID }, true)
    if (client.socket.destroyed || client.server.socket !== socket || !socket.writable)
      throw Error('维护转移前连接已变化')
    // A virtual destination has no ticket. Freeze a local character just
    // like a normal switch before TShock can release and reuse the slot.
    if (config.targets.find((t) => t.id === state.targetId)?.sscMode === 'local') {
      const accountId = accounts.attempts.get(client.ID)?.accountId
      if (!accountId) throw Error('维护转移缺少中心账号')
      await accounts.accountJob(accountId, async () => {
        const session = center.sessions.get(accountId)
        if (
          !session ||
          session.sessionId !== client.ID ||
          session.targetId !== state.targetId ||
          session.fence !== state.fence ||
          client.socket.destroyed ||
          client.server.socket !== socket ||
          !socket.writable
        )
          throw Error('维护前原服会话已变化')
        state.maintenancePending = true
        try {
          await accounts.flush(session)
          counters.maintenanceCommits = (counters.maintenanceCommits ?? 0) + 1
        } catch (error) {
          // A lost response could mean the old writer is already frozen.
          if (!error.sourceRetained) runtime.disconnect(client, '维护交档未确认，请核对存档后重连')
          throw error
        } finally {
          delete state.maintenancePending
        }
      })
    }
  } finally {
    meta.preparing = false
  }
}
for (const name of ['clientPacket', 'serverPacket']) {
  const original = runtime[name].bind(runtime)
  runtime[name] = (client, packet) => {
    const meta = runtime.meta(client)
    if (
      name === 'serverPacket' &&
      packet.packetType === 67 &&
      packet.data.length === 21 &&
      packet.data.readInt16LE(3) === -17005
    ) {
      const gate = barriers.get(client.ID)
      if (gate?.socket === client.server.socket && gate.frame.equals(packet.data)) gate.resolve()
      return true
    }
    const state = accounts.observations.get(client.ID)
    if (state && meta.networkReady && !meta.preparing && meta.targetId === state.targetId) {
      if (name === 'clientPacket' && packet.packetType === 31) state.openingUntil = Date.now() + 2000
      if (packet.packetType === 33 && packet.data.length >= 5) {
        state.openingUntil = 0
        state.chest = packet.data.readInt16LE(3)
      }
      observeEquipment(state, packet, client.player.id, name === 'serverPacket')
    }
    return original(client, packet)
  }
}
service.verifyHandoff = (target, write) => {
  const state = accounts.observations.get(write.sessionId)
  if (!state) return
  if (state.targetId !== target.id || state.fence !== write.fence)
    throw Object.assign(Error('配装观察记录来源不一致'), { status: 503 })
  if (state.items.size) counters.equipmentChecks++
  const slot = difference(state, write.data)
  if (slot !== undefined) {
    service.audit('archive.equipmentMismatch.' + slot)
    throw Object.assign(Error('配装变更与原服快照不一致，已保留写入权等待核对'), { status: 503 })
  }
}
const center = accounts.center
if (cold) {
  center.storage = storage(home, center.state, true)
  await accounts.init()
  center.storage.close()
  emit({ type: 'initialized' })
  process.exit(0)
}
center.storage = {
  commit: (prev, next) => effect('commit', delta(prev, next)),
  removeJournal: (file) => effect('remove', { name: path.basename(file) }),
}
center.atomicWrite = (file, data) =>
  effect('write', { name: path.basename(file), bytes: JSON.stringify(data) })
if (workerData.initial) center.state = workerData.initial
const save = center.saveArchive.bind(center)
center.saveArchive = async (...args) => {
  if (!active) throw Error('旧版本已冻结')
  // The game's native save can run before the proxy receives the handoff.
  // Never let it bypass the same conflict check used by session/flush.
  const [, accountId, write, source] = args
  const lease = center.sessions.get(accountId)
  if (
    source &&
    lease?.sessionId === write.sessionId &&
    lease.fence === write.fence &&
    lease.targetId === source.id
  )
    service.verifyHandoff(source, write)
  const row = await save(...args)
  counters.commits++
  return row
}
async function track(fn) {
  if (!active) throw Error('当前版本未激活')
  busy++
  try {
    return await fn()
  } finally {
    busy--
  }
}
runtime.authority = (method, data) =>
  track(async () => {
    // Only an already closed transport can put its name here. Keep the
    // original lease until its normal departure, then run full admission.
    if (method === 'begin' && finishing.has(data.name)) await finishing.get(data.name).promise
    if (method === 'prepare') await sourceBarrier(data)
    const result = await accounts.dispatch(method, data)
    if (method === 'prepare') {
      accounts.observations.delete(data.sessionId)
      const target = runtime.config.targets.find((t) => t.id === data.targetId)
      const group = target?.archiveGroupId
      if ((group || target?.sscMode === 'local') && result.accountId) {
        const index =
          center.state.archiveRows.find((r) => r.groupId === group && r.accountId === result.accountId)?.data
            ?.currentLoadoutIndex ?? 0
        accounts.observations.set(data.sessionId, {
          targetId: data.targetId,
          fence: result.fence,
          active: index,
          items: new Map(),
        })
      }
    }
    if (method === 'depart' && ![...center.sessions.values()].some((s) => s.sessionId === data.sessionId))
      accounts.observations.delete(data.sessionId)
    return result
  })

await runtime.configure(config)
const manage = management(service, accounts, runtime, workerData.initialBans ?? [], sourceBarrier)
function summary(checkArchives = false) {
  return {
    archiveDigest: checkArchives
      ? createHash('sha256').update(JSON.stringify(center.state.archiveRows)).digest('hex')
      : undefined,
    version: __DIMENSIONS_RELEASE__,
    sequence,
    counters,
    population: populations,
    players: runtime.sessions().map((s) => {
      const c = runtime.clients.get(s.id)
      return {
        ...s,
        front: c.socket.id,
        back: c.server?.socket?.id,
        partialBytes: c.bufferPacket?.length ?? 0,
      }
    }),
    leases: [...center.sessions.values()].map(({ accountId, sessionId, targetId, fence }) => ({
      accountId,
      sessionId,
      targetId,
      fence,
    })),
    logins: center.sessions.size,
    automationBusy: Object.keys(center.state.automationLocks ?? {}).length > 0,
    pendingDepartures: [...center.sessions.values()].filter((s) => accounts.pendingSaves.get(s)?.departed)
      .length,
    dirty: center.unsaved.size,
    observedPlayers: [...accounts.observations.values()].filter((row) => row.items.size > 0).length,
    jobs: accounts.accountJobs.size,
    revision: center.state.revision,
    archives: center.state.archiveRows.map((r) => ({
      accountId: r.accountId,
      groupId: r.groupId,
      revision: r.revision,
    })),
  }
}
// Direct players are not present in the proxy socket table. Refresh the
// existing entry router from one agreed set of bridge replies.
let populations = [],
  readingPopulation = false,
  populationDue = 0
async function populationTick() {
  if (
    !active ||
    draining ||
    readingPopulation ||
    populationDue > Date.now() ||
    !config.targets.some((t) => t.enabled)
  )
    return
  populationDue = Date.now() + 2000
  readingPopulation = true
  try {
    await track(async () => {
      const source = config
      const rows = await Promise.all(
        source.targets
          .filter((t) => t.enabled)
          .map(async (t) => {
            try {
              const result = await service.remote(t.serverId, '/data/dimensions/status')
              if (
                result.protocol !== 1 ||
                !Number.isSafeInteger(result.online) ||
                !Array.isArray(result.sessions)
              )
                return
              return {
                id: t.id,
                online: result.online,
                sessions: result.sessions.slice(0, 255),
                checkedAt: Date.now(),
              }
            } catch {
              return
            }
          }),
      )
      if (config === source) {
        populations = rows.filter(Boolean)
        runtime.population(populations)
      }
    })
  } finally {
    readingPopulation = false
  }
}
function timer() {
  clearInterval(runtime.maintenanceTimer)
  runtime.maintenanceTimer = setInterval(() => {
    runtime.returnMaintainedPlayers()
    void populationTick()
  }, 1000)
  runtime.maintenanceTimer.unref()
}
clearInterval(runtime.maintenanceTimer)
async function handle(method, d) {
  if (method === 'barrier') {
    draining = d.closed
    return progress()
  }
  if (method === 'progress') return progress()
  if (method === 'health') {
    for (const t of [...config.targets, ...workerData.config.targets]) {
      const row = d.find((r) => r.id === t.id)
      if (row) t.backendReady = row.ready
    }
    return true
  }
  if (method === 'policyForNode') {
    const base = { ...workerData.config, targets: [...workerData.config.targets, d.target] }
    const next = applyPolicy(base, d.policy)
    return { ...readPolicy(next), advanced: d.policy.advanced }
  }
  if (method === 'applyBindings') {
    workerData.config.targets = d.targets
    for (const id of Object.keys(backends)) delete backends[id]
    for (const t of d.targets) backends[t.serverId] = true
    return handle('applySettings', d.policy)
  }
  if (method === 'applyNode') {
    workerData.config.targets.push(d.target)
    backends[d.target.serverId] = true
    return handle('applySettings', d.policy)
  }
  if (method === 'policy') {
    const advanced = d.advanced ?? workerData.policy?.advanced
    const next = applyPolicy(workerData.config, { ...d, advanced })
    return { ...readPolicy(next), ...(advanced ? { advanced } : {}) }
  }
  if (method === 'applySettings') {
    const next = applyPolicy(workerData.config, d)
    for (const t of next.targets) {
      const previous = config.targets.find((old) => old.id === t.id)
      if (previous && previous.serverId === t.serverId && t.backendReady !== false)
        t.backendReady = previous.backendReady
    }
    next.sessionBans = service.sessionBans.list()
    await runtime.configure(next)
    workerData.policy = d
    config = next
    service.state.config = next
    populationDue = 0
    return readPolicy(next)
  }
  if (method === 'activate') {
    draining = false
    active = true
    // A cold start has no reservations or backend counts. A hot handoff
    // restores EntryRouter snapshots and must not wait for REST under pause.
    if (workerData.initial && !populationDue) await populationTick()
    timer()
    return summary(true)
  }
  if (method === 'restore') {
    if (active || cold) throw Error('cannot restore an active writer')
    restore(runtime, accounts, d.bytes)

    sequence = d.sequence
    return summary(true)
  }
  if (method === 'freeze') {
    flush()
    if (!active || busy) throw Object.assign(Error('正在处理请求'), { status: 409 })
    const bytes = checkpoint(runtime, accounts)
    active = false
    clearInterval(runtime.maintenanceTimer)
    return { bytes, ...summary(true) }
  }
  return track(async () => {
    switch (method) {
      case 'maintenanceTransfer':
        return runtime.maintenanceTransfer(d)
      case 'admin':
        return manage(d)
      case 'configuration':
        return publicConfig(config, d.revision)
      case 'player-session':
        return runtime.playerSession(d)
      case 'session-bans':
        runtime.setSessionBans(d)
        return true
      case 'directory': {
        const { op, owner, name, id, password, group } = d
        const safe = ({ id, name, group, owners, hasPassword }) => ({ id, name, group, owners, hasPassword })
        switch (op) {
          case 'find':
            return (
              center
                .list(name)
                .filter((a) => a.name === name)
                .map(safe)[0] ?? null
            )
          case 'owned':
            return accounts.owned(owner).map(safe)
          case 'bind':
            return safe(await accounts.bindOwner(owner, name))
          case 'register':
            return safe(await center.create({ name, owner, group: accounts.policy.registrationGroup }))
          case 'password':
            return safe(await center.update(id, { owner, password }, { ownerRequired: true }))
          case 'pending':
            return center.pending(owner)
          case 'confirm':
            return center.confirm(id, owner)
          case 'notifications':
            return [...center.requests.values()]
              .filter((r) => !r.used && !r.approved && r.expiresAt > Date.now())
              .map(({ id, accountId, ip, expiresAt }) => {
                const { name, owners } = center.account(accountId)
                return {
                  id,
                  accountId,
                  name,
                  owners,
                  ip,
                  expiresAt,
                  groups: accounts.policy.notificationGroups,
                }
              })
          case 'list':
            return {
              accounts: center
                .list(d.query ?? '')
                .slice(0, 100)
                .map((a) => ({ ...safe(a), online: center.sessions.has(a.id) })),
              locks: Object.values(center.state.automationLocks ?? {}).map(({ id, groups, phase }) => ({
                id,
                groups,
                phase,
              })),
            }
          case 'create':
            return safe(await center.create({ name, password, group }))
          case 'update':
            return accounts.accountJob(id, async () => {
              if (center.sessions.has(id))
                throw Object.assign(Error('请等待玩家离线后再修改账号'), { status: 409 })
              return safe(await center.update(id, { group, password }))
            })
          case 'archive':
            await archiveOperation(accounts, d.step, d.plan)
            return true
          default:
            throw Object.assign(Error('未知账号操作'), { status: 400 })
        }
      }
      case 'machine':
        counters.center++
        return accounts.machine(d.target, d.body)
      case 'status':
        accounts.expireDirect()
        return summary(true)
      case 'sessions':
        return summary().players
      case 'switch': {
        const current = runtime.clients.get(d.sessionId)
        const state = accounts.observations.get(d.sessionId)
        if (current?.bufferPacket?.length)
          throw Object.assign(Error('仍有未收完整的游戏消息，请稍后切服'), { status: 409 })
        if (state?.chest >= 0 || state?.openingUntil > Date.now())
          throw Object.assign(Error('请先关闭箱子再切服'), { status: 409 })
        return move(d.sessionId, d.targetId)
      }
      case 'notice':
        runtime.clients.get(d.sessionId)?.sendChatMessage('切服未执行，请稍后重试。')
        return true
      case 'chat':
        return runtime.relayChat(d)
      case 'kick':
        return runtime.kick(d.sessionId)
      case 'stop':
        if (runtime.clients.size || center.sessions.size || center.unsaved.size || busy > 1)
          throw Object.assign(Error('请等待会话和写入结束'), { status: 409 })
        await accounts.close()

        return true
      default:
        throw Error('未知命令')
    }
  })
}
parentPort.on('message', async (msg) => {
  advance(msg, msg.type === 'tick' && active)
  if (msg.type === 'tick') return
  if (msg.type === 'effectResult') return complete(msg)
  if (msg.type === 'input') {
    if (!active || msg.seq !== ++sequence) throw Error('入口事件顺序错误')
    counters.input++
    // A TCP close can reach TShock before its game loop has consumed the
    // final inventory frames. Drain the same stream before native logout.
    // Keep processing backend input while waiting for the signed-in peer.
    if (msg.event === 'close') {
      const client = [...runtime.clients.values()].find((c) => c.socket.id === msg.id)
      const meta = client && runtime.meta(client)
      if (
        meta?.networkReady &&
        !meta.pending &&
        !meta.preparing &&
        !client.disconnecting &&
        !client.socket.destroyed &&
        !barriers.has(client.ID) &&
        accounts.observations.has(client.ID)
      ) {
        // The virtual socket must still receive the backend acknowledgement.
        // The kernel has already removed the actual front socket.
        const name = client.getName()
        const done = Promise.withResolvers()
        finishing.set(name, done)
        delete client.globalTracking.names[name]
        client.player.name = ''
        meta.preparing = true
        try {
          await track(() => sourceBarrier({ sessionId: client.ID }, true))
        } catch {
          service.audit('session.leaveBarrierUnavailable')
        } finally {
          meta.preparing = false
          finishing.delete(name)
          done.resolve()
        }
      }
    }
    ingress(msg)
    flush()
    if (msg.event === 'data') emit({ type: 'consumed', id: msg.id, size: msg.arg.byteLength })
    return
  }
  const { id, method, data } = msg
  try {
    emit({ type: 'reply', id, value: await handle(method, data) })
  } catch (e) {
    emit({ type: 'reply', id, error: e.message, status: e.status ?? 503 })
  }
})
emit({
  type: 'ready',
  version: __DIMENSIONS_RELEASE__,
  schema: 1,
  barrier: 1,
  policy: readPolicy(config),
})
