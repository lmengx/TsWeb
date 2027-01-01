import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { nameRejection } from '../name-policy.js'
import { accountUuid } from '../uuid.js'
import ListenServer from './upstream/dimensions/listenserver.js'
import ClientPacketHandler from './upstream/dimensions/clientpackethandler.js'
import TerrariaServerPacketHandler, { PacketSource } from './upstream/dimensions/terrariaserverpackethandler.js'
import ClientState from './upstream/dimensions/clientstate.js'
import { chinese } from './upstream/dimensions/language.js'
import PacketWriter from '@popstarfreas/packetfactory/packetwriter'
import { Parser } from 'terraria-packet'
import { SpawnAttempt } from '../runtime/spawn-attempt.mjs'
import { EntryRouter } from '../runtime/routing.mjs'
import { CaptchaGate, captchaRoute, captchaTerrain } from './captcha.js'
import { maintenanceActive } from '../maintenance.js'
import { parsePacket } from './netmodules.js'
import { projectileRemoval } from './entityprotocol.js'
import { ProjectileTracker } from './projectile-tracker.js'
import NetworkText from '@popstarfreas/packetfactory/networktext'
import { PROTOCOL_HINT } from './protocol329.js'
export { Protocol329, itemTweaker329, emote329 } from './protocol329.js'
import { backendRejection, failureLine, failureMessage, joinNetworkText, transportFailure, type ConnectionFailure, type FailureStage } from './failures.js'

const HELLO = 32700, ACK = 32701
const PASSWORD_TIMEOUT_MS = 60000
// Only the new connection's login traffic may leave the already playable
// virtual world while the destination is still establishing its session.
const ADMISSION_HANDSHAKE_PACKETS = new Set([1, 4, 5, 6, 8, 12, 16, 38, 42, 50, 68, 147, 161])
const normalizeIp = (ip = '') => ip.startsWith('::ffff:') ? ip.slice(7) : ip
function signed(key, text) { return createHmac('sha256', key).update(text).digest('hex') }
function safe(a, b) { return typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b)) }
function wire(type, text) { return new PacketWriter().setType(67).packInt16(type).packString(text).data }
function stringOf(buf) {
  let size = 0, shift = 0, offset = 5
  for (let i = 0; i < 5; i++) { if (offset >= buf.length) throw new Error('invalid bridge frame'); const byte = buf[offset++]; size |= (byte & 127) << shift; if (!(byte & 128)) { if (size < 0 || size > 8192 || offset + size !== buf.length) throw new Error('invalid bridge length'); return buf.toString('utf8', offset, offset + size) }; shift += 7 }
  throw new Error('invalid bridge string')
}

export class Runtime {
  backend326 = false
  authority: (method: string, data: any) => Promise<any> = async () => { throw new Error('中心账号未连接') }
  listener: any = null
  config: any
  clients = new Map<string, any>()
  details: any = Object.create(null)
  routes: any = Object.create(null)
  stopping = false
  entryRouter = new EntryRouter()
  captchaTerrain = captchaTerrain()
  cityTerrain = captchaTerrain(undefined, '维度 · 主城')
  maintenanceTerrains = new Map<string, any>()
  maintenanceTimer: ReturnType<typeof setInterval> | null = null
  population(rows: any[]) { this.entryRouter.update(rows); return { updated: rows.length } }
  maintenanceRoute(target: any) { return { ...captchaRoute, name: '__maintenance__' + target.id, maintenanceTargetId: target.id } }
  chooseEntry(excluded = new Set<string>()) {
    const row = this.entryRouter.choose(this.config, this.clients, excluded)
    if (row) return this.routes[row.command]
    const maintained = this.config.targets.find((t: any) => t.enabled && t.entry && !excluded.has(t.id) && maintenanceActive(t))
    return maintained ? this.maintenanceRoute(maintained) : null
  }
  constructor(private notify: (event: any) => void = () => {}) {}
  // Upstream diagnostics may contain raw packet data; only emit fixed categories.
  log = { info: (_: any) => {}, debug: (_: any) => {}, warn: (_: any) => {}, error: (_: any) => this.event('protocol.error') }
  meta(client: any) { return client.tswebManaged }
  event(type: string, extra = {}) { this.notify({ type, at: Date.now(), ...extra }) }
  options() {
    return {
      socketTimeout: 120000, socketNoDelay: true,
      fakeVersion: { enabled: false, terrariaVersion: 0 },
      restApi: { enabled: false, port: 0 }, blockInvis: false, blacklist: { enabled: false },
      log: { clientError: true, tServerError: true, extensionError: true },
      connectionLimit: { enabled: true, connectionLimitPerIP: this.config.connectionLimit, kickReason: '同一 IP 连接数超过上限' },
      connectionRateLimit: { enabled: true, connectionRateLimitPerIP: this.config.connectionRate, connectionRateLimitWindowSeconds: 10 },
      redis: { enabled: false }, tcpRtt: { enabled: false },
      language: chinese, debuffOnSwitch: { enabled: true, buffTypes: [149, 156], debuffTimeInSeconds: 2 },
      disconnectOnKick: { type: 'always' }, nameChanges: { mode: this.config.identity?.enabled ? 'rewrite' : 'legacy', exclusions: [] }, hotReload: false,
    }
  }
  async configure(config: any) {
    if (config.captchaEnabled && ['trb', 'tsb'].includes(config.captchaWorld?.source) && !config.captchaPreparedWorld) throw new Error('验证码 TRB 世界尚未完成校验，无法开放入口')
    const terrain = captchaTerrain(config.captchaPreparedWorld)
    if (config.identity?.enabled && config.identity.mainCity?.enabled && config.identity.mainCity.virtual && ['trb', 'tsb'].includes(config.identity.mainCity.world.source) && !config.mainCityPreparedWorld) throw new Error('虚拟主城建筑尚未完成校验')
    const cityTerrain = captchaTerrain(config.mainCityPreparedWorld, '维度 · 主城')
    // Retain the terrain of existing residents while their original server recovers.
    const residentIds = new Set([...this.clients.values()].map(client => this.meta(client)?.maintenance?.targetId ?? this.meta(client)?.maintenanceReturn?.targetId))
    const maintenanceTerrains = new Map([...this.maintenanceTerrains].filter(([id]) => residentIds.has(id)))
    for (const target of config.targets) {
      if (!target.enabled || !maintenanceActive(target)) continue
      if (['tsb', 'trb'].includes(target.maintenance.world?.source) && !target.maintenancePreparedWorld) throw new Error('维护世界尚未完成建筑校验')
      maintenanceTerrains.set(target.id, captchaTerrain(target.maintenancePreparedWorld, '维度 · 维护等待'))
    }
    if (this.listener && (config.listenHost !== this.config.listenHost || config.listenPort !== this.config.listenPort)) {
      if (this.clients.size) throw new Error('入口地址变更会断开玩家，请先停止中转')
      await this.close()
    }
    this.entryRouter.reconfigure(this.config?.targets ?? [], config.targets)
    this.stopping = false; this.config = config; this.captchaTerrain = terrain; this.cityTerrain = cityTerrain; this.maintenanceTerrains = maintenanceTerrains
    if (config.population) this.population(config.population)
    const next: any = Object.create(null)
    for (const target of config.targets.filter((t: any) => t.enabled)) {
      next[target.command] = { name: target.command, serverIP: target.host, serverPort: target.port, isVanilla: false, hidden: target.hidden, targetId: target.id }
      this.details[target.command] ??= { clientCount: 0, disabled: false, disabledTimeout: null, failedConnAttempts: 0 }
    }
    for (const key of Object.keys(this.routes)) if (!next[key]) delete this.routes[key]
    Object.assign(this.routes, next)
    const info: any = { listenHost: config.listenHost, listenPort: config.listenPort, routingServers: config.targets.filter((t: any) => t.enabled && t.entry).map((t: any) => this.routes[t.command]) }
    if (this.listener) {
      this.listener.updateInfo(info); Object.assign(this.listener.options, this.options())
      for (const client of this.clients.values()) {
        if (this.meta(client)?.isolation?.active || this.meta(client)?.maintenance) continue
        const target = this.target(client)
        if (!target || !target.enabled || target.host !== client.server.ip || target.port !== client.server.port) this.fallback(client, '当前子服已移除或连接地址变更')
      }
    } else {
      const extension = {
        name: 'tsweb', version: '1', author: 'lmengx', reloadable: false,
        clientConnectEvent: (client: any) => this.connected(client),
        socketClosePostHandler: (_: any, client: any) => this.departed(client),
        clientFullyConnectedHandler: (client: any) => this.ready(client),
        serverDisconnectHandler: (server: any) => { this.serverClosed(server); return true },
        sendPacketToClientEvent: (client: any, data: Buffer) => {
          this.meta(client)?.attempt?.observeServer(data[2])
          this.projectilePacket(client, data, true)
        },
        priorPacketHandlers: {
          clientHandler: { handlePacket: (client: any, packet: any) => {
            if (packet.packetType === 67) return true
            const meta = this.meta(client)
            if (packet.packetType === 27 || packet.packetType === 29) {
              const parsed = parsePacket(packet.data, false, client.version)
              if (parsed.TAG !== 'Ok') return true
              const projectile = (parsed._0 as any)._0
              // A player slot is owned by the current backend connection, not
              // by the previous world or by another player's pet.
              if (!meta?.networkReady || !client.playerIdAssigned || projectile.owner !== client.player.id) {
                if (packet.packetType === 27) client.sendDirect(projectileRemoval(projectile, client.version))
                return true
              }
              this.projectilePacket(client, packet.data, false)
            }
            if (this.config.identity?.enabled && this.identityChat(client, packet)) return true
            // Never replay a password into another world after a retry. A
            // native reply is admissible only for the current challenge.
            if (packet.packetType === 38 && !meta?.passwordChallenged) return true
            if (meta?.passwordChatPending && (packet.packetType === 25 || (packet.packetType === 82 && packet.data.length >= 5 && packet.data.readUInt16LE(3) === 1))) {
              this.passwordChat(client, packet)
              return true
            }
            // The client is already playing in the virtual world, but the new
            // backend is still handshaking. Do not expose repeated captcha text
            // or other chat to a server that cannot accept chat yet.
            if ((meta?.admissionPending || client.ingame) && !meta.networkReady && !ADMISSION_HANDSHAKE_PACKETS.has(packet.packetType)) {
              if (packet.packetType === 25 || (packet.packetType === 82 && packet.data.length >= 5 && packet.data.readUInt16LE(3) === 1)) this.admissionProgress(client, 'chat_waiting')
              return true
            }
            return false
          } },
          serverHandler: { handlePacket: (server: any, packet: any, source: any) => source === PacketSource.TerrariaServer && this.serverPacket(server.client, packet) },
        },
      }
      const commands = {
        // Match the complete configured command, never just its first word.
        parseCommand: (message: string) => ({ name: message.slice(1).trim().replace(/[ \t]+/g, ' ').toLowerCase(), args: [] }),
        handle: (command: any, client: any) => {
          if (command.name === 'dimensions' || command.name === '维度') {
            this.listWorlds(client); return true
          }
          const route = this.routes[command.name]
          if (route) { this.switch(client.ID, route.targetId).catch(error => client.sendChatMessage(error.message)); return true }
          return false
        },
      }
      this.listener = new ListenServer({ info, selectServer: () => this.config.identity?.enabled || this.config.captchaEnabled ? captchaRoute : this.chooseEntry(), options: this.options(), servers: this.routes, serversDetails: this.details, globalTracking: { names: Object.create(null), tcpRtt: { clients: {} } }, globalHandlers: { command: commands, clientPacketHandler: new ClientPacketHandler(), terrariaServerPacketHandler: new TerrariaServerPacketHandler(), extensions: { tsweb: extension } }, connectionsTracker: new Map(), connectRateTracker: new Map(), logging: this.log } as any)
      await new Promise<void>((resolve, reject) => {
        const socket = this.listener.server
        socket.once('listening', () => { socket.off('error', reject); resolve() })
        socket.once('error', reject)
      }).catch(async error => { await this.close(); throw error })
    }
    if (!this.maintenanceTimer) { this.maintenanceTimer = setInterval(() => this.returnMaintainedPlayers(), 1000); this.maintenanceTimer.unref?.() }
    this.returnMaintainedPlayers()
    return { appliedRevision: config.revision, sessions: this.clients.size }
  }
  target(client: any) { return this.config.targets.find((t: any) => t.id === this.meta(client)?.targetId) }
  connected(client: any, restoring = false) {
    client.protocol.backend326 = this.backend326
    Object.assign(client.protocol.info, { port: this.config.listenPort, currentPlayers: this.clients.size + 1 })
    client.protocol.resolveAnimation = (data: Buffer) => {
      const target = this.target(client)?.id
      if (!target) return
      for (const peer of this.clients.values()) {
        if (this.target(peer)?.id !== target || peer.player.id !== data[3] || !peer.protocol.active) continue
        const maximum = peer.protocol.inputMaximum(data)
        if (maximum !== undefined) return maximum
      }
    }
    const meta: any = { targetId: this.routes[client.server.name]?.targetId, timer: null, ack: false, fallbackUsed: false, initialRouting: true, excluded: new Set<string>(), failures: [], attemptRole: 'default', startedAt: Date.now(), pending: null, projectiles: new ProjectileTracker(), confirmationAmbiguous: false }
    client.tswebManaged = meta; meta.onClientPacket = (packet: any) => this.clientPacket(client, packet); this.clients.set(client.ID, client)
    meta.nameRequested = (name: string) => this.identityName(client, name)
    const change = client.changeServer.bind(client)
    meta.change = (route: any, options?: any) => {
      const generation = meta.changeGeneration = (meta.changeGeneration ?? 0) + 1
      const apply = () => { if (generation !== meta.changeGeneration || client.socket.destroyed || client.disconnecting) return; this.clearProjectiles(client); meta.targetId = route.targetId; change(route, options) }
      if (this.config.identity?.enabled && route.targetId && !options?.virtualWorld) {
        // The old socket may close during a slow flush. The center RPC has its
        // own deadline. Start the network timeout only once we have a ticket.
        clearTimeout(meta.timer)
        meta.preparing = true
        this.authority('prepare', { sessionId: client.ID, targetId: route.targetId, displayName: client.getName(), unusedFence: meta.unusedFence }).then(ticket => {
          if (generation !== meta.changeGeneration || client.socket.destroyed || client.disconnecting) return
          meta.preparing = false
          meta.identityTicket = ticket
          meta.unusedFence = ticket.guest ? undefined : ticket.fence
          this.armNetworkTimeout(client)
          apply()
        }).catch(error => {
          if (generation !== meta.changeGeneration || client.socket.destroyed || client.disconnecting) return
          meta.preparing = false
          if (error.sourceRetained === true && meta.pending && meta.targetId && client.ingame && client.server?.socket?.writable) {
            const pending = meta.pending
            meta.pending = null; meta.ack = true; meta.networkReady = true
            meta.attempt?.finish('rejected'); meta.maintenanceReturn = null
            pending.reject(error)
            return
          }
          if (!error.routeUnavailable || meta.identity?.state !== 'authenticated') { this.disconnect(client, error.message); return }
          meta.unusedFence = undefined
          meta.targetId = route.targetId
          this.rejectBackend(client, '目标世界暂时无法完成中心授权', 'authorization_unavailable')
        })
      } else { meta.preparing = false; apply() }
    }
    // Keep the close event attached so malformed backend streams and queue limits
    // use the same fallback path as transport failures.
    client.disconnectFromServer = () => client.server.socket.destroy()
    // All switching paths, including backend-issued legacy packets, go through the allowlist.
    client.changeServer = (route: any) => {
      const target = this.config.targets.find((t: any) => t.enabled && t.command === route.name && t.host === route.serverIP && t.port === route.serverPort)
      if (target) this.switch(client.ID, target.id).catch(error => client.sendChatMessage(error.message))
    }
    // A retained transport already completed admission. Bind fresh handlers
    // without issuing another login, ticket or initial character upload.
    if (restoring) return
    if (this.config.identity?.enabled) { this.startIdentity(client); return }
    if (this.config.captchaEnabled) {
      meta.targetId = undefined
      meta.isolation = new CaptchaGate(client, () => {
        if (client.disconnecting || client.socket.destroyed || this.stopping) return
        const route = this.chooseEntry()
        if (!route) { this.disconnect(client, '暂无可用的默认世界，请稍后重新连接'); return }
        meta.admissionPending = true; meta.admissionStages = new Set()
        client.sendChatMessage('验证码正确，正在连接默认世界，请稍候。')
        client.completeVirtualAdmission()
        if (route.maintenanceTargetId) this.enterMaintenance(client, this.config.targets.find((t: any) => t.id === route.maintenanceTargetId), true)
        else { this.arm(client); meta.attempt.targetId = route.targetId; meta.change(route) }
        this.admissionProgress(client, 'connecting')
        this.event('captcha.passed', { sessionId: client.ID })
      }, reason => this.disconnect(client, reason), this.captchaTerrain)
    } else {
      const maintained = this.config.targets.find((t: any) => '__maintenance__' + t.id === client.server.name)
      if (maintained) this.enterMaintenance(client, maintained, false)
      else this.arm(client)
    }
  }
  identityName(client: any, name: string) {
    const rejected = (this.config.sessionBans || []).find((ban: any) => ban.kind === 'ip' ? ban.value === normalizeIp(client.ip) : ban.kind === 'uuid' && client.UUID && ban.value === accountUuid(client.UUID))
    if (rejected) { this.disconnect(client, '维度入口已封禁此连接：' + rejected.reason); return '' }
    if (!this.config.identity?.enabled) return name
    const rejection = nameRejection(name)
    if (rejection) { this.disconnect(client, '用户名被拒绝：' + rejection); return '' }
    const meta = this.meta(client)
    if (!meta.originalName) meta.originalName = name
    if (meta.identity?.state === 'authenticated') {
      const realName = meta.identity.account.name
      // The old session has already been saved and revoked by the center.
      for (const other of this.clients.values()) if (other !== client && other.getName() === realName) {
        delete other.globalTracking.names[other.player.name]; other.player.name = ''
        this.disconnect(other, '账号已在另一连接验证登录，本次会话已结束。')
      }
      return realName
    }
    const used = [...this.clients.values()].some(c => c !== client && c.getName() === name)
    if (!used) return meta.alias ?? name
    if (!this.config.identity.mainCity.enabled) { this.disconnect(client, '你已经在此服务器中，不可重复登录'); return '' }
    if (!meta.alias) {
      for (let i = 0; i < 100; i++) {
        const alias = `${name.slice(0, 10)}_${randomInt(0, 10000).toString().padStart(4, '0')}（未验证）`
        if (![...this.clients.values()].some(c => c.getName() === alias)) { meta.alias = alias; break }
      }
      if (!meta.alias) { this.disconnect(client, '访客名称分配失败，请稍后重试'); return '' }
    }
    return meta.alias
  }
  startIdentity(client: any) {
    const meta = this.meta(client), city = this.config.identity.mainCity
    meta.targetId = undefined
    const terrain = city.enabled && city.virtual ? this.cityTerrain : this.captchaTerrain
    let resumeWorld = () => {}
    meta.isolation = new CaptchaGate(client, () => {
      meta.captchaPassed = true; this.finishIdentity(client)
    }, reason => this.disconnect(client, reason), terrain, undefined, {
      check: resume => {
        resumeWorld = resume
        this.authority('begin', { name: meta.originalName ?? client.getName(), uuid: accountUuid(client.UUID), ip: normalizeIp(client.ip), sessionId: client.ID }).then(result => this.identityResult(client, result, resume)).catch(error => this.disconnect(client, error.message))
      },
      password: data => {
        try {
          let length = 0, shift = 0, offset = 3
          for (let i = 0; i < 5; i++) { const byte = data[offset++]; if (byte === undefined) throw new Error(); length |= (byte & 127) << shift; if (!(byte & 128)) break; shift += 7 }
          if (length < 0 || length > 1024 || offset + length !== data.length) throw new Error()
          this.identityPassword(client, data.toString('utf8', offset), resumeWorld)
        } catch { this.disconnect(client, '密码输入格式无效，请重新连接') }
      },
    })
  }
  identityResult(client: any, result: any, resumeWorld?: () => void) {
    const meta = this.meta(client)
    if (client.disconnecting || client.socket.destroyed) return
    if (result.state === 'kick') { this.disconnect(client, result.message); return }
    meta.identity = result
    if (result.state === 'authenticated') {
      clearInterval(meta.authPoll); meta.authPoll = null
      client.setName(result.account.name)
      if (this.config.captchaEnabled && !meta.captchaPassed && !client.ingame && resumeWorld) { meta.isolation.setTerrain(this.captchaTerrain); resumeWorld(); return }
      if (this.config.captchaEnabled && !meta.captchaPassed && client.ingame) {
        if (meta.isolation?.active) meta.isolation.challenge()
        else {
          meta.city = true
          meta.isolation = new CaptchaGate(client, () => { meta.captchaPassed = true; this.finishIdentity(client) }, reason => this.disconnect(client, reason), this.captchaTerrain,
            { warm: true, message: '账号已验证，正在准备入服验证码。', command: () => {}, quiet: true, ready: () => meta.isolation.challenge() })
        }
        return
      }
      this.finishIdentity(client); return
    }
    const city = this.config.identity.mainCity
    const inCity = result.state === 'guest' || result.location === 'mainCity'
    meta.identityLocation = inCity ? 'mainCity' : 'before'
    if (!inCity) {
      if (result.method === 'qq') { this.disconnect(client, result.message); return }
      meta.isolation.waitIdentity(); meta.identityChallenged = true
      client.sendDirect(Buffer.from([3, 0, 37])); return
    }
    if (!city.enabled) { this.disconnect(client, '此登录方案需要启用主城'); return }
    meta.city = true
    if (result.duplicate && !meta.alias) {
      meta.alias = `${meta.originalName.slice(0, 10)}_${randomInt(0, 10000).toString().padStart(4, '0')}（未验证）`
      client.setName(meta.alias)
    }
    const message = `${result.message}\n当前身份未验证，不具有原账号权限。`
    if (city.virtual) {
      meta.isolation.setTerrain(this.cityTerrain)
      meta.isolation.lobby(message, (text: string) => this.identityCommand(client, text), () => this.pollIdentity(client))
      resumeWorld?.()
    } else this.connectIdentity(client, city.targetId, true)
    if (!meta.authPoll) { meta.authPoll = setInterval(() => this.pollIdentity(client), 2000); meta.authPoll.unref?.() }
  }
  identityPassword(client: any, password: string, resumeWorld?: () => void) {
    const meta = this.meta(client)
    if (meta.identityBusy || meta.identity?.state === 'authenticated' || !meta.identity) return
    meta.identityBusy = true
    this.authority('password', { sessionId: client.ID, password }).then(result => {
      if (result.state !== 'authenticated') {
        if (meta.identityLocation === 'before') this.disconnect(client, result.message)
        else client.sendChatMessage(result.message, 'FF3333')
      } else this.identityResult(client, result, resumeWorld)
    }).catch(error => {
      if (meta.identityLocation === 'before') this.disconnect(client, error.message)
      else client.sendChatMessage(error.message, 'FF3333')
    }).finally(() => { meta.identityBusy = false })
  }
  pollIdentity(client: any) {
    const meta = this.meta(client)
    if (meta.identityBusy || meta.identity?.state === 'authenticated' || client.disconnecting || client.socket.destroyed) return
    meta.identityBusy = true
    this.authority('poll', { sessionId: client.ID }).then(result => { if (result.state === 'authenticated') this.identityResult(client, result) }).catch(() => {}).finally(() => { meta.identityBusy = false })
  }
  identityCommand(client: any, text: string) {
    const meta = this.meta(client), verified = meta.identity?.state === 'authenticated'
    if (!verified && /^\/(?:login|登录)(?:\s|$)/i.test(text)) {
      if (this.config.identity.loginMethod !== 'password') { client.sendChatMessage('请在绑定的 QQ 端确认本次登录请求。', 'FF3333'); return }
      const password = text.replace(/^\/(?:login|登录)\s?/i, '')
      this.identityPassword(client, password); return
    }
    if (['允许登录', '/confirm', '/确认登录'].includes(text.trim()) && !verified) { this.pollIdentity(client); return }
    if (text === '/维度' || text.toLowerCase() === '/dimensions') { this.listWorlds(client); return }
    const route = this.routes[text.replace(/^\//, '').trim().replace(/[ \t]+/g, ' ').toLowerCase()]
    if (text.startsWith('/') && route) {
      if (!verified) client.sendChatMessage('请先完成中心账号验证。', 'FF3333')
      else this.switch(client.ID, route.targetId).catch(error => client.sendChatMessage(error.message))
      return
    }
    if (!/^[/.]/.test(text)) this.authority('chat', { sessionId: client.ID, displayName: client.getName(), text }).catch(() => {})
  }
  identityChat(client: any, packet: any) {
    if (packet.packetType !== 82 || packet.data.length < 5 || packet.data.readUInt16LE(3) !== 1) return false
    const meta = this.meta(client)
    // A backend world-password reply is never chat or a center password.
    if (meta.passwordChatPending || meta.passwordPending) return false
    const parsed = Parser.parse(packet.data, false)
    if (parsed.TAG !== 'Ok' || parsed._0.TAG !== 'NetModuleLoad' || parsed._0._0.TAG !== 'ClientText' || parsed._0._0._0 !== 'Say') return meta.identity?.state !== 'authenticated'
    const text = parsed._0._0._1
    if (meta.identity?.state !== 'authenticated') { this.identityCommand(client, text); return true }
    if (!/^[/.]/.test(text)) this.authority('chat', { sessionId: client.ID, text }).catch(() => {})
    return false
  }
  finishIdentity(client: any) {
    const meta = this.meta(client), city = this.config.identity.mainCity
    if (meta.identity?.state !== 'authenticated') return
    if (this.config.identity.verifiedDestination === 'mainCity' && city.enabled && city.virtual) {
      meta.city = true
      if (!meta.isolation?.active) {
        meta.isolation = new CaptchaGate(client, () => {}, reason => this.disconnect(client, reason), this.cityTerrain,
          { warm: true, message: '中心账号验证成功。可使用 /维度 选择服务器。', command: (text: string) => this.identityCommand(client, text), ready: () => {}, quiet: true })
        return
      }
      meta.isolation.lobby('中心账号验证成功。可使用 /维度 选择服务器。', (text: string) => this.identityCommand(client, text))
      meta.isolation.resumeWorld(); return
    }
    const available = (t: any) => t?.enabled && t.backendReady !== false && !maintenanceActive(t)
    const last = this.config.targets.find((t: any) => t.id === meta.identity.account.lastTargetId && available(t))
    const preferredCity = this.config.identity.verifiedDestination === 'mainCity' && city.enabled ? this.config.targets.find((t: any) => t.id === city.targetId && available(t)) : null
    const route = preferredCity ? this.routes[preferredCity.command] : last ? this.routes[last.command] : this.chooseEntry()
    if (!route) { this.disconnect(client, '暂无可用的目标世界，请稍后重试'); return }
    if (route.maintenanceTargetId) { meta.isolation.close(); client.completeVirtualAdmission(); this.enterMaintenance(client, this.config.targets.find((t: any) => t.id === route.maintenanceTargetId), !!client.ingame); return }
    this.connectIdentity(client, route.targetId)
  }
  connectIdentity(client: any, targetId: string, guest = false) {
    const meta = this.meta(client), target = this.config.targets.find((t: any) => t.id === targetId && t.enabled)
    if (!target) { this.disconnect(client, '主城或目标服务器不可用'); return }
    meta.isolation?.close(); meta.city = guest; meta.identityGuest = guest
    meta.admissionPending = true; meta.admissionStages = new Set(); client.completeVirtualAdmission()
    this.arm(client); meta.attempt.targetId = targetId; meta.change(this.routes[target.command])
  }
  relayChat(message: any) {
    for (const client of this.clients.values()) {
      const meta = this.meta(client)
      if (!meta?.city || !meta.isolation?.active) continue
      if (meta.identity?.state !== 'authenticated' && (!this.config.identity.unverifiedChat || !this.config.identity.unverifiedChannels.includes(message.channelId))) continue
      client.sendChatMessage(message.text, message.color)
    }
    return { delivered: true }
  }
  listWorlds(client: any) {
    client.sendChatMessage('可前往：' + this.config.targets.filter((t: any) => t.enabled && !t.hidden).map((t: any) => `${t.name}${maintenanceActive(t) ? '（维护中）' : ''} /${t.command}`).join('、'))
  }
  enterMaintenance(client: any, target: any, warm = true, message?: string | NetworkText) {
    const meta = this.meta(client)
    const alreadyPlaying = warm && !!client.ingame
    meta.isolation?.close(); clearTimeout(meta.timer); meta.timer = null
    meta.attempt?.finish('maintenance'); meta.pending?.resolve({ sessionId: client.ID, maintenance: true, targetId: target.id, connected: false, result: 'maintenance' }); meta.pending = null
    meta.ack = false; meta.networkReady = false; meta.admissionPending = false; meta.passwordPending = false; meta.passwordChatPending = false; meta.initialRouting = false
    const waiting = { targetId: target.id, ready: false, retryAt: 0 }
    meta.maintenance = waiting; meta.maintenanceReturn = null; meta.targetId = undefined
    const terrain = this.maintenanceTerrains.get(target.id) ?? captchaTerrain(undefined, '维度 · 维护等待')
    const start = () => {
      if (client.disconnecting || client.socket.destroyed || this.stopping) return
      meta.isolation = new CaptchaGate(client, () => {}, reason => this.disconnect(client, reason), terrain, {
        warm: alreadyPlaying, message: message ?? `【${target.name} · 维护中】${target.maintenance?.message ?? '服务器正在维护，请稍后再试。'}`,
        command: text => {
          const command = text.trim().replace(/^[/.]/, '').replace(/[ \t]+/g, ' ').toLowerCase()
          if (command === 'dimensions' || command === '维度') { this.listWorlds(client); return }
          const route = /^[/.]/.test(text) ? this.routes[command] : null
          if (route) this.switch(client.ID, route.targetId).catch(error => client.sendChatMessage(error.message))
          else client.sendChatMessage('当前为维护等待世界，可输入 /维度 查看可前往的世界。')
        },
        ready: () => { waiting.ready = true; this.event('maintenance.waiting', { sessionId: client.ID, targetId: target.id }); this.returnMaintainedPlayers() },
      })
    }
    if (warm || (client.version && client.version !== 'unknown')) meta.change(this.maintenanceRoute(target), { virtualWorld: start })
    else start()
    this.event('maintenance.entered', { sessionId: client.ID, targetId: target.id })
    return { sessionId: client.ID, targetId: target.id, maintenance: true, connected: false, result: 'maintenance' }
  }
  returnMaintainedPlayers() {
    if (this.stopping || !this.config) return
    for (const client of this.clients.values()) {
      const waiting = this.meta(client)?.maintenance
      if (!waiting?.ready || waiting.retryAt > Date.now() || client.disconnecting || client.socket.destroyed) continue
      const target = this.config.targets.find((t: any) => t.id === waiting.targetId)
      if (!target?.enabled || target.backendReady === false || maintenanceActive(target) || !this.routes[target.command]) continue
      waiting.retryAt = Date.now() + 10000
      client.sendChatMessage(`「${target.name}」维护已结束，正在自动返回。`)
      this.event('maintenance.returning', { sessionId: client.ID, targetId: target.id })
      this.switch(client.ID, target.id, true).catch(() => {})
    }
  }
  // A standalone backend can confirm that it consumed the last spawn
  // and inventory frames before the virtual world closes this TCP leg.
  beforeMaintenance?: (client: any) => Promise<void>
  async transferToMaintenance(client: any, target: any) {
    if (this.beforeMaintenance) await this.beforeMaintenance(client)
    return this.enterMaintenance(client, target)
  }
  async maintenanceTransfer(changes: any[]) {
    const plans = changes.map(change => {
      const target = this.config.targets.find((t: any) => t.id === change.targetId && t.enabled && maintenanceActive(t))
      if (!target) throw new Error('维护配置已变化，请刷新后重试转移')
      const destination = change.destinationId === 'maintenance' ? null : this.config.targets.find((t: any) => t.id === change.destinationId && t.enabled && t.backendReady !== false && !maintenanceActive(t))
      if (change.destinationId !== 'keep' && change.destinationId !== 'maintenance' && !destination) throw new Error('维护转移目标不可用')
      return { change, target, destination }
    })
    const tasks: Promise<any>[] = []
    for (const { change, target, destination } of plans) {
      if (change.destinationId === 'keep') continue
      const clients = [...this.clients.values()].filter(c => this.target(c)?.id === target.id && !c.socket.destroyed && !this.meta(c)?.maintenance)
      for (const client of clients) {
        tasks.push((async () => {
          try {
            if (!destination) return await this.transferToMaintenance(client, target)
            this.meta(client).maintenanceReturn = { targetId: target.id }
            return await this.switch(client.ID, destination.id)
          } catch (error: any) { this.meta(client).maintenanceReturn = null; return { sessionId: client.ID, error: error.message } }
        })())
      }
    }
    return { results: await Promise.all(tasks) }
  }
  admissionProgress(client: any, stage: string) {
    const meta = this.meta(client)
    if (!meta?.admissionPending || meta.admissionStages.has(stage)) return
    meta.admissionStages.add(stage)
    this.event('captcha.route.' + stage, { sessionId: client.ID, targetId: meta.targetId })
  }
  failureStage(client: any): FailureStage {
    const meta = this.meta(client)
    return meta.networkReady ? 'playing' : meta.passwordChallenged ? 'password' : meta.slotSeen ? 'handshake' : 'connecting'
  }
  failure(client: any, value: { code: string, reason: NetworkText, retryable: boolean }): ConnectionFailure {
    const meta = this.meta(client), target = this.target(client)
    return { targetId: target?.id ?? '', targetName: target?.name ?? '目标子服', attemptId: meta.attempt?.id ?? '', role: meta.attemptRole, stage: this.failureStage(client), ...value }
  }
  serverClosed(server: any) {
    const client = server.client, meta = this.meta(client)
    if (!meta || meta.preparing || client.server !== server || client.disconnecting || client.socket.destroyed) return
    const reason = meta.timeoutFailure ?? this.failure(client, transportFailure(server.getDisconnectReason().code, this.failureStage(client)))
    this.fallback(client, reason)
  }
  arm(client: any) {
    const meta = this.meta(client); clearTimeout(meta.timer); meta.ack = false; meta.networkReady = false; meta.passwordPending = false; meta.passwordChatPending = false; meta.passwordChallenged = false; meta.slotSeen = false; meta.timeoutFailure = null; meta.payload = null; meta.key = null
    if (meta.attempt) {
      if (meta.attempt.playerSpawnSelfSeen && !meta.attempt.c2sSpawnConfirmed) meta.confirmationAmbiguous = true
      meta.attempt.finish('superseded_by_next_switch')
      this.event('transfer.finished', { sessionId: client.ID, targetId: meta.attempt.targetId, transfer: meta.attempt.snapshot() })
    }
    meta.attempt = new SpawnAttempt(randomBytes(12).toString('hex'), this.target(client)?.id ?? '', Date.now(), meta.confirmationAmbiguous)
    this.armNetworkTimeout(client)
  }
  armNetworkTimeout(client: any) {
    const meta = this.meta(client), attempt = meta.attempt
    clearTimeout(meta.timer)
    meta.timer = setTimeout(() => {
      if (client.socket.destroyed || this.stopping || meta.attempt !== attempt || meta.failedAttemptId === attempt.id) return
      if (meta.networkReady) {
        meta.attempt.finish('original_spawn_unconfirmed'); this.settle(client)
        this.event('spawn.unconfirmed', { sessionId: client.ID, targetId: this.target(client)?.id }); return
      }
      // Closing the old backend first lets the normal afterClosed switch path finish cleanly.
      meta.timeoutFailure = this.failure(client, { code: meta.slotSeen && !meta.ack ? 'bridge_timeout' : 'connect_timeout', reason: new NetworkText(0, meta.slotSeen && !meta.ack ? '子服未确认可信连接（等待超时）' : '连接超时（等待子服完成进入）'), retryable: true })
      client.server.socket.destroy()
    }, this.config.connectTimeoutMs)
    meta.timer.unref?.()
  }
  clientPacket(client: any, packet: any) {
    if (packet.packetType === 6) this.admissionProgress(client, 'inventory')
    if (packet.packetType === 8) this.admissionProgress(client, 'tiles_requested')
    if (packet.packetType === 12) this.admissionProgress(client, 'spawn_confirmed')
    if (packet.packetType === 67) return true
    if (packet.packetType === 38 && this.meta(client)?.passwordPending) {
      const meta = this.meta(client); meta.passwordPending = false; meta.passwordChatPending = false
      const attempt = meta.attempt
      clearTimeout(meta.timer); meta.timer = setTimeout(() => {
        if (meta.attempt !== attempt || client.disconnecting || client.socket.destroyed || this.stopping) return
        if (meta.networkReady) {
          meta.attempt.finish('original_spawn_unconfirmed'); this.settle(client)
          this.event('spawn.unconfirmed', { sessionId: client.ID, targetId: this.target(client)?.id }); return
        }
        meta.timeoutFailure = this.failure(client, { code: 'connect_timeout', reason: new NetworkText(0, '提交世界密码后等待子服响应超时'), retryable: true })
        client.server.socket.destroy()
      }, this.config.connectTimeoutMs); meta.timer.unref?.()
    }
    if (packet.packetType === 12) {
      const parsed = Parser.parse(packet.data, false)
      if (parsed.TAG === 'Ok' && parsed._0.TAG === 'PlayerSpawn' && this.meta(client)?.attempt?.observeClient(parsed._0._0, client.player.id)) {
        this.settle(client)
      }
    }
    return false
  }
  passwordChat(client: any, packet: any) {
    // A client already playing in the virtual world cannot open the native
    // password menu. Consume its reply before commands/chat handlers and send
    // only the password protocol packet to the currently challenged backend.
    try {
      const parsed = Parser.parse(packet.data, false)
      if (parsed.TAG !== 'Ok' || parsed._0.TAG !== 'NetModuleLoad' || parsed._0._0.TAG !== 'ClientText' || parsed._0._0._0 !== 'Say') {
        this.disconnect(client, '密码输入无效，请重新连接'); return
      }
      const data = new PacketWriter().setType(38).packString(parsed._0._0._1).data
      this.clientPacket(client, { packetType: 38, data })
      client.server.sendDirect(data)
    } catch { this.disconnect(client, '密码输入无效，请重新连接') }
  }
  projectilePacket(client: any, data: Buffer, fromServer: boolean) {
    const meta = this.meta(client)
    if (!meta || ![27, 29].includes(data[2])) return
    const parsed = parsePacket(data, fromServer, client.version)
    if (parsed.TAG !== 'Ok' || !['ProjectileSync', 'ProjectileDestroy'].includes(parsed._0.TAG)) return
    const projectile = (parsed._0 as any)._0
    const previous = meta.projectiles.stats.replacements
    if (!meta.projectiles.observe(projectile, client.version, data[2] === 29)) {
      this.event('projectile.invalid', { sessionId: client.ID, targetId: meta.targetId, fromServer, owner: projectile.owner, index: projectile.projectileId })
      this.disconnect(client, '弹幕同步标识异常'); return
    }
    if (meta.projectiles.stats.replacements > previous && meta.projectiles.stats.replacements % 4096 === 0)
      this.event('projectile.tracking', { sessionId: client.ID, targetId: meta.targetId, fromServer, slots: meta.projectiles.size, bytes: meta.projectiles.allocatedBytes, ...meta.projectiles.stats })
  }
  clearProjectiles(client: any, owner?: number) {
    const meta = this.meta(client)
    if (!meta) return
    for (const projectile of meta.projectiles.drain(owner)) {
      client.sendDirect(projectileRemoval(projectile, client.version))
    }
  }
  settle(client: any) {
    const meta = this.meta(client)
    if (!meta.networkReady || !meta.attempt || meta.attempt.result === 'connecting') return
    if (meta.attempt.result === 'completed') { clearTimeout(meta.timer); meta.timer = null }
    meta.pending?.resolve({ sessionId: client.ID, targetId: this.target(client)?.id, connected: true, ...meta.attempt.snapshot() }); meta.pending = null
  }
  serverPacket(client: any, packet: any) {
    const meta = this.meta(client)
    if (!meta) return false
    if (packet.packetType === 67 && packet.data.length >= 5 && packet.data.readInt16LE(3) === PROTOCOL_HINT) {
      if (meta.ack) client.protocol.hint(packet.data)
      return true
    }
    // Run before PlayerSlotSet changes Main.myPlayer or PlayerActive allows a
    // slot to be reused. Pets on a reused slot otherwise become the new owner.
    if (packet.packetType === 3 && packet.data.length === 5) this.clearProjectiles(client)
    if (packet.packetType === 14 && packet.data.length === 5 && packet.data[4] === 0) this.clearProjectiles(client, packet.data[3])
    if (packet.packetType === 3) { meta.slotSeen = true; this.admissionProgress(client, 'slot') }
    if (packet.packetType === 7) this.admissionProgress(client, 'world')
    if (packet.packetType === 49) this.admissionProgress(client, 'spawn_requested')
    if (packet.packetType === 37) {
      this.admissionProgress(client, 'password')
      // Password challenge is ordinary login, never a failed route. Do not retain passwords.
      clearTimeout(meta.timer); meta.passwordPending = true; meta.passwordChallenged = true
      meta.passwordChatPending = !!meta.admissionPending || !!client.ingame
      const attempt = meta.attempt
      meta.timer = setTimeout(() => {
        if (meta.attempt !== attempt || !meta.passwordPending) return
        this.fallback(client, this.failure(client, { code: 'password_timeout', reason: new NetworkText(0, '60 秒内未输入世界密码，请重新连接'), retryable: false }))
      }, PASSWORD_TIMEOUT_MS); meta.timer.unref?.()
      if (meta.passwordChatPending) {
        client.sendChatMessage('【世界密码】目标世界需要密码，请在 60 秒内直接在聊天框输入世界密码。此次输入仅用于目标世界的密码验证，不会作为聊天或命令发送。', 'FFD166')
        return true
      }
      return false
    }
    if (packet.packetType === 2) {
      this.admissionProgress(client, 'rejected')
      const parsed = Parser.parse(packet.data, true)
      const rejection = backendRejection(parsed.TAG === 'Ok' && parsed._0.TAG === 'Disconnect' ? parsed._0._0.reason : null)
      // A normal in-game kick always ends the session. Only an explicit,
      // pre-admission full-server code may try another route.
      if (meta.networkReady || meta.passwordChallenged) rejection.retryable = false
      this.fallback(client, this.failure(client, rejection)); return true
    }
    if (packet.packetType === 3 && packet.data.length >= 4) {
      const target = this.target(client)
      if (!target?.bridgeKey) { this.rejectBackend(client, '子服尚未完成对接', 'bridge_missing'); return true }
      const ip = normalizeIp(client.ip)
      if (!isIP(ip)) { this.disconnect(client, '无法确认连接来源'); return true }
      meta.nonce = randomBytes(18).toString('hex')
      const payload = Buffer.from(JSON.stringify({ v: 1, ip, at: Date.now(), nonce: meta.nonce, session: client.ID, dimension: target.id, protocol329: client.protocol.active, ...(meta.identityTicket ?? {}) })).toString('base64url')
      meta.unusedFence = undefined
      meta.payload = payload; meta.key = target.bridgeKey
      client.server.sendDirect(wire(HELLO, payload + '.' + signed(meta.key, payload)))
    }
    if (packet.packetType !== 67 || packet.data.length < 5 || packet.data.readInt16LE(3) !== ACK) return false
    try {
      const value = stringOf(packet.data), expected = meta.payload + '.' + signed(meta.key, 'ack:' + meta.payload)
      if (!safe(value, expected)) throw new Error('invalid ack')
      meta.ack = true
    } catch { this.rejectBackend(client, '子服身份验证失败', 'bridge_invalid') }
    return true
  }
  ready(client: any) {
    const meta = this.meta(client)
    if (!meta?.ack) { this.rejectBackend(client, '子服未确认可信连接，请检查配套插件', 'bridge_unconfirmed'); return }
    if (meta.failures.length) client.sendChatMessage(`已连接到「${this.target(client)?.name ?? '目标世界'}」。`, '7FE39B')
    meta.failures = []; meta.excluded.clear(); meta.failedAttemptId = null; meta.attemptRole = 'current'
    this.admissionProgress(client, 'ready'); meta.admissionPending = false; meta.maintenanceReturn = null
    meta.networkReady = true; meta.fallbackUsed = false; meta.initialRouting = false
    if (meta.attempt.result === 'completed') this.settle(client)
    this.event('joined', { sessionId: client.ID, targetId: this.target(client)?.id })
    if (this.config.identity?.enabled) {
      if (meta.identity?.state === 'authenticated') this.authority('visit', { sessionId: client.ID, targetId: this.target(client)?.id }).catch(() => {})
      else if (meta.city) client.sendChatMessage(meta.identity?.message ?? this.config.identity.loginPrompt, 'FF3333')
    }
  }
  switch(sessionId: string, targetId: string, automaticReturn = false) {
    const client = this.clients.get(sessionId), target = this.config.targets.find((t: any) => t.id === targetId && t.enabled)
    if (!client || client.socket.destroyed) return Promise.reject(new Error('玩家连接已结束'))
    if (!target || !this.routes[target.command]) return Promise.reject(new Error('目标子服不可用'))
    const meta = this.meta(client)
    if (this.config.identity?.enabled && meta.identity?.state !== 'authenticated') return Promise.reject(new Error('玩家尚未完成中心账号验证'))
    if (meta.isolation?.active && !meta.maintenance && !meta.city) return Promise.reject(new Error('玩家尚未完成入服验证码验证'))
    if (meta.preparing || ![ClientState.FullyConnected, ClientState.Disconnected].includes(client.state) || (meta.pending && !meta.networkReady)) return Promise.reject(new Error('正在连接，请稍后再试'))
    if (maintenanceActive(target)) {
      const message = `【${target.name} · 维护中】${target.maintenance.message}`
      if (target.maintenance.mode === 'world') return this.transferToMaintenance(client, target)
      client.sendChatMessage(message, 'FFD166'); this.event('maintenance.rejected', { sessionId, targetId })
      return Promise.resolve({ sessionId, targetId, connected: client.connected, rejected: true, maintenance: true, message, result: 'maintenance_rejected' })
    }
    if (target.backendReady === false) return Promise.reject(new Error('目标子服尚未完成对接'))
    if (client.connected && meta.targetId === target.id) {
      client.sendChatMessage(`你已在「${target.name}」`)
      return Promise.resolve({ sessionId, targetId, connected: true })
    }
    if (meta.pending) { meta.attempt.finish('superseded_by_next_switch'); this.settle(client) }
    return new Promise((resolve, reject) => {
      if (meta.city && meta.isolation?.active) { meta.isolation.close(); meta.city = false; meta.admissionPending = true; meta.admissionStages = new Set(); client.completeVirtualAdmission() }
      if (meta.maintenance) {
        const original = meta.maintenance.targetId
        meta.isolation?.close(); meta.maintenance = null
        meta.maintenanceReturn = automaticReturn ? { targetId: original } : null
        meta.admissionPending = true; meta.admissionStages = new Set(); client.completeVirtualAdmission()
      }
      client.sendChatMessage(`正在前往「${target.name}」`)
      meta.failures = []; meta.excluded.clear(); meta.attemptRole = 'switch'
      meta.pending = { resolve, reject }; meta.fallbackUsed = false
      this.arm(client); meta.attempt.targetId = target.id; meta.change(this.routes[target.command]); this.event('switching', { sessionId, targetId })
    })
  }
  fallback(client: any, reason: string | ConnectionFailure) {
    if (this.stopping || client.disconnecting || client.socket.destroyed) return
    const meta = this.meta(client); if (!meta) return
    if (meta.isolation?.active) return
    const failure = typeof reason === 'string' ? this.failure(client, { code: 'configuration_changed', reason: new NetworkText(0, reason), retryable: true }) : reason
    if (meta.failedAttemptId === failure.attemptId) return
    meta.failedAttemptId = failure.attemptId
    if (meta.failures.length === 32) meta.failures.splice(1, 1)
    meta.failures.push(failure)
    clearTimeout(meta.timer)
    // Diagnostics contain categories and attempt IDs, never passwords, signed
    // frames or arbitrary backend text which could echo a credential.
    this.event('connection.failed', { sessionId: client.ID, targetId: failure.targetId, attemptId: failure.attemptId, role: failure.role, stage: failure.stage, code: failure.code, retryable: failure.retryable })
    if (meta.maintenanceReturn) {
      const target = this.config.targets.find((t: any) => t.id === meta.maintenanceReturn.targetId)
      if (target) { this.enterMaintenance(client, target, true, joinNetworkText(['原世界暂未恢复连接，已保留在维护等待世界。\n', failureLine(failure)])); meta.maintenance.retryAt = Date.now() + 10000; return }
    }
    if (!failure.retryable) {
      meta.pending?.reject(new Error(`「${failure.targetName}」拒绝进入，请查看游戏中的具体提示`)); meta.pending = null
      this.disconnect(client, failureMessage(meta.failures, false)); return
    }
    if (meta.initialRouting) {
      const current = this.target(client); if (current) meta.excluded.add(current.id)
      const route = this.chooseEntry(meta.excluded)
      if (route) {
        if (route.maintenanceTargetId) { this.enterMaintenance(client, this.config.targets.find((t: any) => t.id === route.maintenanceTargetId), !!client.ingame); return }
        client.state = ClientState.Disconnected; meta.attemptRole = 'default'; this.arm(client); meta.attempt.targetId = route.targetId
        meta.change(route); this.event('routing.retry', { sessionId: client.ID, targetId: route.targetId }); return
      }
      const lobby = this.config.targets.find((t: any) => t.id === this.config.fallbackId && t.enabled && !meta.excluded.has(t.id))
      if (lobby) {
        if (maintenanceActive(lobby)) { this.enterMaintenance(client, lobby, !!client.ingame); return }
        meta.excluded.add(lobby.id); client.state = ClientState.Disconnected; meta.attemptRole = 'fallback'; this.arm(client); meta.attempt.targetId = lobby.id
        meta.change(this.routes[lobby.command]); this.event('fallback', { sessionId: client.ID, targetId: lobby.id }); return
      }
      this.disconnect(client, failureMessage(meta.failures, true)); return
    }
    meta.attempt?.finish('target_stalled')
    const target = this.config.targets.find((t: any) => t.id === this.config.fallbackId && t.enabled)
    const canFallback = !meta.fallbackUsed && target && target.id !== meta.targetId
    meta.pending?.reject(new Error(`前往「${failure.targetName}」失败` + (canFallback ? `，正在尝试备用大厅「${target.name}」` : '，暂无可用备用大厅'))); meta.pending = null
    if (canFallback) {
      if (maintenanceActive(target)) { this.enterMaintenance(client, target); return }
      meta.fallbackUsed = true; client.state = ClientState.Disconnected
      client.sendChatMessage(joinNetworkText([failureLine(failure), `。正在连接备用世界「${target.name}」……`]), 'FFD166')
      meta.attemptRole = 'fallback'
      this.arm(client)
      meta.attempt.targetId = target.id
      meta.change(this.routes[target.command])
      this.event('fallback', { sessionId: client.ID, targetId: target.id })
    } else this.disconnect(client, failureMessage(meta.failures, true))
  }
  rejectBackend(client: any, reason: string, code = 'bridge_rejected') {
    this.fallback(client, this.failure(client, { code, reason: new NetworkText(0, reason), retryable: true }))
  }
  disconnect(client: any, reason: string | NetworkText) {
    this.meta(client)?.isolation?.close()
    clearTimeout(this.meta(client)?.timer)
    client.disconnect(reason); client.server.socket.destroy()
  }
  departed(client: any) {
    const meta = this.meta(client); if (!meta) return
    meta.isolation?.close()
    clearInterval(meta.authPoll)
    if (this.config.identity?.enabled) this.authority('depart', { sessionId: client.ID }).catch(() => {})
    clearTimeout(meta.timer); meta.attempt?.finish('disconnected'); meta.pending?.reject(new Error('玩家连接已结束')); this.clients.delete(client.ID)
    this.event('left', { sessionId: client.ID })
  }
  sessions() {
    return [...this.clients.values()].filter(c => !c.socket.destroyed).map(client => {
      const meta = this.meta(client), cityReady = !!meta?.city && !!client.ingame && !!meta.isolation?.active
      return { id: client.ID, name: client.getName(), originalName: meta?.originalName ?? client.getName(), uuid: client.UUID ? accountUuid(client.UUID) : '', ip: normalizeIp(client.ip), targetId: this.target(client)?.id ?? '', maintenanceTargetId: meta?.maintenance?.targetId ?? '', mainCity: !!meta?.city, authenticationState: meta?.identity?.state ?? '', authenticationLocation: meta?.identityLocation ?? '', chatAvailable: !!client.ingame && client.state === ClientState.FullyConnected, verifying: !!meta?.isolation?.active && !meta?.maintenance && !(meta?.city && meta.identity?.state === 'authenticated'), connected: client.state === ClientState.FullyConnected && (!!meta?.ack || !!meta?.maintenance?.ready || cityReady), startedAt: meta?.startedAt, transfer: meta?.attempt?.snapshot() }
    })
  }
  kick(id: string) { const client = this.clients.get(id); if (!client) throw new Error('玩家连接已结束'); this.disconnect(client, '管理员已结束此连接'); return { disconnected: true } }
  setSessionBans(rows: any[]) {
    if (!Array.isArray(rows) || rows.length > 1000 || rows.some(row => !row || !['ip','uuid'].includes(row.kind) || typeof row.value !== 'string' || !row.value || typeof row.reason !== 'string')) throw new Error('入口封禁列表无效')
    this.config.sessionBans = rows.map(row => ({ kind: row.kind, value: row.value, reason: row.reason }))
  }
  async playerSession(data: any) {
    const client = this.clients.get(data.sessionId)
    if (!client || client.socket.destroyed || client.disconnecting) throw new Error('入口连接已结束')
    const meta = this.meta(client)
    if (data.action === 'kick') { this.disconnect(client, data.message || '管理员已结束当前入口连接'); return { state: 'disconnected', response: '已断开整个维度入口连接' } }
    if (data.action === 'login') {
      if (meta.identity?.state === 'authenticated' || data.result?.state !== 'authenticated') throw new Error('当前验证状态已变化，请刷新')
      await this.identityResult(client, data.result)
      return { state: 'authenticated', response: '中心验证已通过，正在进入目标世界' }
    }
    if (data.action === 'challenge' && meta.identityLocation === 'before' && this.config.identity?.loginMethod === 'password') {
      if (meta.identity?.state === 'authenticated') throw new Error('此连接已验证')
      client.sendDirect(Buffer.from([3,0,37])); return { state: 'awaiting-verification', response: '已重新显示密码框，等待玩家输入' }
    }
    if (!client.ingame || client.state !== ClientState.FullyConnected) throw new Error('当前入口阶段无法显示聊天提示')
    if (data.action === 'message' || data.action === 'challenge') {
      client.sendChatMessage(data.action === 'message' ? data.message : this.config.identity?.loginMethod === 'qq' ? '请在绑定的 QQ 端确认本次登录。' : '请使用 /login 密码 完成中心账号验证。')
      return { state: 'sent', response: '已向当前入口连接发送提示，尚未完成身份验证' }
    }
    throw new Error('不支持此入口会话操作')
  }
  async close() {
    this.stopping = true
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer); this.maintenanceTimer = null
    const listener = this.listener; this.listener = null
    for (const client of this.clients.values()) { this.meta(client)?.isolation?.close(); clearInterval(this.meta(client)?.authPoll); clearTimeout(this.meta(client)?.timer); this.meta(client)?.pending?.reject(new Error('中转已停止')); client.server.socket.destroy(); client.socket.destroy() }
    for (const detail of Object.values(this.details) as any[]) clearTimeout(detail.disabledTimeout)
    if (listener) await new Promise<void>(resolve => { listener.server.once('close', resolve); listener.shutdown(); for (const client of listener.checkingClients ?? []) client.socket?.destroy(); if (!listener.server.listening) setTimeout(resolve, 10) })
    this.clients.clear()
  }
}
