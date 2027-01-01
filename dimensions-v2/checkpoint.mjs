// V8 preserves Buffers, sparse equipment arrays, Maps, Sets and typed arrays.
// Never copy callbacks, socket objects or an unfinished game operation.
import { serialize, deserialize } from 'node:v8'
import { Socket } from './transport.mjs'
import { SpawnAttempt } from '../plugins/dimensions/runtime/spawn-attempt.mjs'
import ClientState from '../plugins/dimensions/engine/upstream/dimensions/clientstate.ts'

const data = (object, ...omit) =>
  Object.fromEntries(Object.entries(object).filter(([k, v]) => !omit.includes(k) && typeof v !== 'function'))
function requireIdle(condition) {
  if (!condition) throw Object.assign(Error('存在尚未完成的连接、切服或写入'), { status: 409 })
}
export function checkpoint(runtime, accounts) {
  const { listener } = runtime,
    center = accounts.center
  requireIdle(
    !accounts.prepares.size &&
      !accounts.arrivals.size &&
      !accounts.accountJobs.size &&
      !center.unsaved.size &&
      !Object.keys(center.state.automationLocks ?? {}).length,
  )
  for (const s of center.sessions.values()) requireIdle(!accounts.pendingSaves.has(s))
  for (const info of Object.values(runtime.details)) requireIdle(!info.disabledTimeout)
  const clients = []
  for (const client of runtime.clients.values()) {
    const meta = client.tswebManaged,
      server = client.server
    requireIdle(
      client.state === ClientState.FullyConnected &&
        client.ingame &&
        meta.networkReady &&
        meta.ack &&
        !meta.isolation?.active &&
        !meta.pending &&
        !meta.preparing &&
        !meta.identityBusy &&
        !meta.timer &&
        !meta.authPoll &&
        !meta.maintenance &&
        !meta.maintenanceReturn &&
        !client.disconnecting &&
        client.socket.writable &&
        server.socket.writable &&
        !server.afterClosed &&
        !client.disconnectTimeout &&
        !client.packetQueue.length &&
        !server.packetQueue.length &&
        !client.queuedPacketsWhileConnecting.length,
    )
    clients.push({
      front: client.socket.id,
      back: server.socket.id,
      client: data(
        client,
        'options',
        'servers',
        'socket',
        'player',
        'globalHandlers',
        'server',
        'serversDetails',
        'logging',
        'globalTracking',
        'tswebManaged',
        'protocol',
      ),
      player: data(client.player, 'client'),
      protocol: data(client.protocol),
      server: data(server, 'client', 'socket'),
      meta: data(meta, 'isolation', 'projectiles', 'attempt'),
      projectiles: data(meta.projectiles),
      attempt: meta.attempt && data(meta.attempt),
    })
  }
  return serialize({
    schema: 1,
    clients,
    bans: accounts.service.sessionBans.list(),
    details: runtime.details,
    router: data(runtime.entryRouter),
    names: listener.globalTracking.names,
    connections: listener.connectionsTracker,
    rates: listener.connectRateTracker,
    accounts: {
      imports: accounts.imports,
      attempts: accounts.attempts,
      cancelled: accounts.cancelled,
      observations: accounts.observations,
    },
    channels: data(accounts.channels),
    center: {
      state: center.state,
      sessions: center.sessions,
      requests: center.requests,
      failures: center.failures,
    },
  })
}

export function restore(runtime, accounts, bytes) {
  const snapshot = deserialize(Buffer.from(bytes)),
    listener = runtime.listener
  if (snapshot.schema !== 1 || runtime.clients.size) throw Error('无法读取会话格式')
  Object.assign(accounts, snapshot.accounts)
  if (snapshot.bans) {
    accounts.service.sessionBans.rows = snapshot.bans
    runtime.setSessionBans(snapshot.bans)
  }
  Object.assign(accounts.channels, snapshot.channels)
  Object.assign(accounts.center, snapshot.center)
  Object.assign(runtime.entryRouter, snapshot.router)
  Object.assign(runtime.details, snapshot.details)
  Object.assign(listener.globalTracking.names, snapshot.names)
  listener.connectionsTracker = snapshot.connections
  listener.connectRateTracker = snapshot.rates
  for (const row of snapshot.clients) {
    const route = runtime.routes[row.server.name]
    if (
      !route ||
      route.targetId !== row.meta.targetId ||
      route.serverIP !== row.server.ip ||
      route.serverPort !== row.server.port
    )
      throw Error('子服绑定变化')
    const client = listener.resumeClient(row.client.ID, new Socket(row.front, row.client.ip), route)
    runtime.connected(client, true)
    Object.assign(client, row.client)
    Object.assign(client.player, row.player)
    Object.assign(client.protocol, row.protocol)
    Object.assign(client.server, row.server)
    client.server.socket = new Socket(row.back, row.server.ip)
    client.attachServerSocket()
    const meta = Object.assign(client.tswebManaged, row.meta)
    Object.assign(meta.projectiles, row.projectiles)
    if (row.attempt) meta.attempt = Object.assign(Object.create(SpawnAttempt.prototype), row.attempt)
  }
  if (runtime.clients.size !== snapshot.clients.length) throw Error('重复会话')
}
