import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { SessionBans } from './session-bans.js'
const { defaults, validateConfig, fail } = await import('./config.js' + new URL(import.meta.url).search)
const { ProxySupervisor } = await import('./supervisor.js' + new URL(import.meta.url).search)
const { CaptchaWorldAssets } = await import('./captcha-worlds.js' + new URL(import.meta.url).search)
const { maintenanceActive } = await import('./maintenance.js' + new URL(import.meta.url).search)
const { CenterCoordinator } = await import('./center-service.js' + new URL(import.meta.url).search)

const fingerprint = key => createHash('sha256').update(key).digest('hex')
export class DimensionsService {
  constructor(ctx, { supervisor = new ProxySupervisor(), intervalMs = 10000 } = {}) {
    this.ctx = ctx; this.supervisor = supervisor; this.file = path.join(ctx.paths.dataOf('dimensions'), 'state.json')
    this.state = { config: defaults(), keys: {}, retired: [] }; this.closed = false
    this.queue = Promise.resolve(); this.syncing = null; this.bridges = {}; this.verified = new Map(); this.events = []; this.lastApplied = ''; this.intervalMs = intervalMs; this.processQueue = Promise.resolve()
    this.populationRows = []; this.populationTask = null; this.populationRead = 0; this.populationCommitted = 0
    this.accounts = new CenterCoordinator(this)
    this.sessionBans = new SessionBans(ctx.paths.dataOf('dimensions'))
    supervisor.centerRequest = (method, data) => this.accounts.dispatch(method, data)
    let proxyPid = null
    supervisor.on('status', status => {
      if (proxyPid && proxyPid !== status.pid) for (const sessionId of [...this.accounts.attempts.keys(), ...this.accounts.arrivals.keys()]) this.accounts.dispatch('depart', { sessionId }).catch(() => {})
      proxyPid = status.pid
    })
    this.captchaWorlds = new CaptchaWorldAssets(path.join(path.dirname(this.file), 'captcha-worlds'))
    this.maintenanceWorlds = new CaptchaWorldAssets(path.join(path.dirname(this.file), 'maintenance-worlds'), { allowTsb: true })
    this.mainCityWorlds = new CaptchaWorldAssets(path.join(path.dirname(this.file), 'main-city-worlds'), { allowTsb: true })
    supervisor.on('event', event => {
      // Whitelist diagnostic fields. Never retain packet bytes, login information or keys.
      const details = { sessionId: event.sessionId, targetId: event.targetId }
      if (['projectile.tracking', 'projectile.invalid'].includes(event.type)) {
        details.fromServer = event.fromServer === true
        for (const key of ['owner', 'index', 'slots', 'bytes', 'updates', 'replacements', 'staleUpdates', 'staleDestroys'])
          if (Number.isSafeInteger(event[key]) && event[key] >= 0) details[key] = event[key]
      }
      if (event.type === 'transfer.finished' && event.transfer) {
        const { id, targetId, startedAt, mapReady, tileSections, playerSpawnSelfSeen, c2sSpawnConfirmed, confirmationAmbiguous, result, switchMs } = event.transfer
        details.transfer = { id, targetId, startedAt, mapReady, tileSections, playerSpawnSelfSeen, c2sSpawnConfirmed, confirmationAmbiguous, result, switchMs }
      }
      this.audit(event.type, details)
    })
  }
  audit(type, details = {}) { this.events.push({ type, at: Date.now(), ...details }); if (this.events.length > 100) this.events.shift() }
  active() { if (this.closed) throw fail(503, '维度中转已停用') }
  async init() {
    try {
      const state = JSON.parse(await fs.readFile(this.file, 'utf8'))
      this.state = { config: validateConfig(state.config), keys: state.keys, retired: state.retired ?? [] }
      for (const row of this.state.config.targets) if (!/^[a-f0-9]{64}$/.test(this.state.keys?.[row.id] ?? '')) throw new Error('子服密钥记录损坏')
    } catch (err) { if (err.code !== 'ENOENT') throw fail(500, '中转配置无法读取，请保留原文件并检查备份：' + err.message) }
    await this.accounts.init()
    await this.sessionBans.init()
    this.timer = setInterval(() => this.reconcile().catch(() => {}), this.intervalMs); this.timer.unref?.()
    this.populationTimer = setInterval(() => this.refreshPopulation().catch(() => {}), 2000); this.populationTimer.unref?.()
    this.reconcile().catch(() => {})
  }
  serial(action) { const result = this.queue.then(() => { this.active(); return action() }); this.queue = result.catch(() => {}); return result }
  async persist(state) {
    await fs.mkdir(path.dirname(this.file), { recursive: true })
    const temp = this.file + '.' + randomUUID() + '.tmp'
    try { await fs.writeFile(temp, JSON.stringify(state, null, 2), { flag: 'wx', mode: 0o600 }); this.active(); await fs.rename(temp, this.file)
      if (state.config.revision !== this.state.config.revision) this.populationRows = []
      this.state = state
    } finally { await fs.rm(temp, { force: true }) }
  }
  assertScope(user, targets = this.state.config.targets) {
    if (targets.some(row => !this.ctx.auth.canAccessServer(user, row.serverId))) throw fail(403, '需要具有全部已配置子服的管理范围')
  }
  targetIssues() {
    return this.state.config.targets.flatMap(row => {
      const server = this.ctx.servers.getRaw(row.serverId)
      if (!server) return [{ id: row.id, reason: 'missing', message: '管理服务器已删除，可移除此残留配置' }]
      if (server.enabled === false) return [{ id: row.id, reason: 'disabled', message: '管理服务器已停用，请先在服务器管理中启用' }]
      return []
    })
  }
  async save(input, user, prepared = {}) {
    return this.serial(async () => {
      const config = validateConfig(input); this.assertScope(user); this.assertScope(user, config.targets)
      if (Object.keys(this.accounts.center.state.automationLocks || {}).length) throw fail(409, '共享角色组正在开档维护，请在完成后修改维度配置')
      if (config.revision !== this.state.config.revision) throw fail(409, '配置已被其他管理员更新，请重新读取后再保存')
      const affected = new Map()
      for (const id of new Set([...this.state.config.targets, ...config.targets].map(t => t.id))) {
        const old = this.state.config.targets.find(t => t.id === id), next = config.targets.find(t => t.id === id)
        const before = !!old?.enabled && this.state.config.identity.enabled, after = !!next?.enabled && config.identity.enabled
        if (before !== after || (before || after) && (old?.serverId !== next?.serverId || old?.archiveGroupId !== next?.archiveGroupId)) {
          for (const row of [old, next]) if (row) affected.set(row.serverId, row)
        }
      }
      if (affected.size) {
        if (this.accounts.center.sessions.size) throw fail(409, '切换账号权威或共享存档组前，请先让在线玩家退出。')
        if (this.supervisor.status.phase === 'running' && (await this.supervisor.rpc('sessions', null)).length) throw fail(409, '入口仍有连接，请先让玩家退出再切换账号或存档来源。')
        for (const row of affected.values()) {
          // A deleted server has no REST endpoint. Only allow detaching its old
          // route; the retired key stays queued for revocation if it reappears.
          if (!this.ctx.servers.getRaw(row.serverId) &&
              !config.targets.some(t => t.id === row.id || t.serverId === row.serverId) &&
              this.state.config.targets.some(t => t.id === row.id && t.serverId === row.serverId)) continue
          const population = await this.remote(row.serverId, '/data/dimensions/status')
          if (population.protocol !== 1 || !Number.isSafeInteger(population.online) || population.online < 0) throw fail(502, '无法确认子服在线状态，请检查桥接后再切换账号或存档来源。')
          if (population.online) throw fail(409, `「${row.name}」仍有连接，请先让本服玩家退出再切换账号或存档来源。`)
        }
      }
      // Validate new selections and active admission, but never block a stop or
      // captcha disable because the previously selected resource is damaged.
      const worldChanged = JSON.stringify(config.captchaWorld) !== JSON.stringify(this.state.config.captchaWorld)
      const cityChanged = JSON.stringify(config.identity.mainCity.world) !== JSON.stringify(this.state.config.identity.mainCity.world)
      if (cityChanged || config.enabled && config.identity.enabled && config.identity.mainCity.enabled && config.identity.mainCity.virtual) await this.mainCityWorlds.prepare(config.identity.mainCity.world)
      if ((config.enabled && config.captchaEnabled) || worldChanged) await this.captchaWorlds.prepare(config.captchaWorld)
      for (const row of config.targets) {
        const previous = this.state.config.targets.find(old => old.id === row.id && old.serverId === row.serverId)
        const maintenanceWorldChanged = JSON.stringify(row.maintenance.world) !== JSON.stringify(previous?.maintenance?.world ?? { source: 'builtin', assetId: '', spawnX: null, spawnY: null })
        if ((config.enabled && row.enabled && maintenanceActive(row)) || maintenanceWorldChanged) await this.maintenanceWorlds.prepare(row.maintenance.world)
        const server = this.ctx.servers.getRaw(row.serverId)
        // Existing broken references must remain editable and removable one at a time.
        // New bindings and activation still require an available management server.
        if (!server && !previous) throw fail(400, `管理服务器不存在：${row.name}`)
        if (server?.enabled === false && !previous) throw fail(400, `管理服务器已停用：${row.name}，请选择可用服务器`)
        if (config.enabled && row.enabled && (!this.state.config.enabled || !previous?.enabled) && (!server || server.enabled === false)) throw fail(400, `管理服务器已删除或停用：${row.name}，请先修复或移除此配置`)
      }
      const transfers = input.maintenanceTransfers ?? []
      if (!Array.isArray(transfers) || transfers.length > 32) throw fail(400, '维护转移选择格式无效')
      const seen = new Set()
      for (const change of transfers) {
        const source = config.targets.find(row => row.id === change?.targetId && row.enabled && maintenanceActive(row))
        if (!source || seen.has(source.id)) throw fail(400, '维护转移来源无效或重复')
        seen.add(source.id)
        if (!['maintenance', 'keep'].includes(change.destinationId) && !config.targets.some(row => row.id === change.destinationId && row.enabled && !maintenanceActive(row) && this.bridges[row.id]?.ready)) throw fail(400, '请选择已就绪且未维护的转移世界')
      }
      if (this.supervisor.status.phase === 'running') {
        const enabling = config.targets.filter(row => row.enabled && maintenanceActive(row) && !maintenanceActive(this.state.config.targets.find(old => old.id === row.id)))
        if (enabling.length) {
          const sessions = await this.supervisor.rpc('sessions', null)
          for (const row of enabling) {
            const count = sessions.filter(session => session.targetId === row.id && !session.maintenanceTargetId).length
            if (count && !seen.has(row.id)) throw fail(409, `「${row.name}」有 ${count} 个中转玩家，请确认维护时转入维护世界、指定世界或保留在线`)
          }
        }
      }
      const keys = {}, retired = [...this.state.retired]
      for (const row of this.state.config.targets) {
        const next = config.targets.find(t => t.id === row.id && t.serverId === row.serverId && (t.enabled || !row.enabled))
        if (!next) retired.push({ serverId: row.serverId, dimension: row.id, key: this.state.keys[row.id] })
      }
      for (const row of config.targets) keys[row.id] = this.state.config.targets.some(old => old.id === row.id && old.serverId === row.serverId) ? this.state.keys[row.id] : prepared[row.id] ?? randomBytes(32).toString('hex')
      config.revision++
      await this.persist({ ...this.state, config, keys, retired }); this.audit('config.saved', { actor: user?.username ?? '', revision: config.revision })
      return { config: structuredClone(config), saved: true, transfers: structuredClone(transfers) }
    }).then(async result => {
      await this.reconcile().catch(() => {})
      let maintenanceTransfer
      if (result.transfers.some(change => change.destinationId !== 'keep')) {
        try {
          if (this.supervisor.status.phase !== 'running') throw new Error('配置已保存，代理尚未运行，玩家转移未执行')
          if (this.state.config.revision !== result.config.revision) throw new Error('配置已再次变更，请刷新并核对玩家转移状态')
          if (this.supervisor.status.appliedRevision !== result.config.revision) throw new Error('维护配置尚未应用到代理，请刷新并重试转移')
          maintenanceTransfer = await this.supervisor.rpc('maintenanceTransfer', result.transfers, this.transferTimeout())
        } catch (error) { maintenanceTransfer = { error: error.message } }
      }
      const { transfers, ...saved } = result
      return { ...saved, maintenanceTransfer, runtime: { ...this.supervisor.status }, bridges: this.bridges }
    })
  }
  bridgePolicy(row, revoke = false) {
    const identity = this.state.config.identity
    return { managed: !revoke && identity.enabled, serverId: row.serverId, allowDirect: row.allowDirect ?? false, backupUsers: row.backupUsers ?? false, archiveGroupId: row.archiveGroupId ?? '', guestGroup: identity.guestGroup,
      hookBase: this.state.config.centerBaseUrl || this.ctx.servers.connection?.backendBase || process.env.TSWEB_BACKEND_BASE || `http://127.0.0.1:${this.ctx.webServer?.port || 3000}` }
  }
  async bridge(row, key, revoke = false) {
    const server = this.ctx.servers.getRaw(row.serverId)
    if (!server || (!revoke && server.enabled === false)) throw fail(502, '管理服务器已删除或停用')
    const identity = this.state.config.identity, policy = this.bridgePolicy(row, revoke)
    const response = await this.ctx.tshock.postFor(server, '/data/dimensions/configure', { dimension: row.id ?? row.dimension, key, enabled: revoke ? 'false' : 'true', policy: JSON.stringify(policy) }, { timeoutMs: 5000 })
    this.active()
    if (!response.ok || Number(response.data?.status) >= 400 || response.data?.protocol !== 1 || (!revoke && (response.data?.keyId !== fingerprint(key) || response.data?.enabled !== true || response.data?.dimension !== row.id))) throw fail(502, '子服未完成对接，请检查 DimensionsBridge.dll 下发状态及令牌的 tsweb.dimensions.manage 权限')
    if (!revoke && identity.enabled && response.data.identityProtocol !== 1) throw fail(502, '子服 DimensionsBridge.dll 不支持中心账号，请先更新游戏服插件')
    if (!revoke && identity.enabled && response.data.nameMatching !== 'ordinal') throw fail(502, '子服 DimensionsBridge.dll 不支持原名精确匹配，请先更新到 1.2.4 或更新版本')
    return { ready: !revoke, checkedAt: Date.now(), version: response.data.version, ...(response.data.centerSync ? { centerSync: response.data.centerSync } : {}) }
  }
  async captchaWorld(action, body, user) {
    this.active(); this.assertScope(user)
    if (action === 'list') return this.captchaWorlds.list()
    if (action === 'read') return this.captchaWorlds.describe(body?.id)
    return this.serial(async () => {
      this.assertScope(user)
      if (action === 'upload') return this.captchaWorlds.upload(body)
      if (action === 'remove') return this.captchaWorlds.remove(body?.id, this.state.config.captchaWorld)
      throw fail(400, '验证码建筑操作无效')
    })
  }
  async maintenanceWorld(action, body, user) {
    this.active(); this.assertScope(user)
    try {
      if (action === 'list') return await this.maintenanceWorlds.list()
      if (action === 'read') return await this.maintenanceWorlds.describe(body?.id)
      return await this.serial(async () => {
        this.assertScope(user)
        if (action === 'upload') return this.maintenanceWorlds.upload(body)
        if (action === 'remove') {
          if (this.state.config.targets.some(row => row.maintenance?.world.source !== 'builtin' && row.maintenance?.world.assetId === body?.id)) throw fail(409, '此建筑仍在已保存的维护世界配置中，请先更换并保存配置')
          return this.maintenanceWorlds.remove(body?.id)
        }
        throw fail(400, '维护建筑操作无效')
      })
    } catch (error) { error.message = error.message.replaceAll('验证码', '维护'); throw error }
  }
  async mainCityWorld(action, body, user) {
    this.active(); this.assertScope(user)
    if (action === 'list') return this.mainCityWorlds.list()
    if (action === 'read') return this.mainCityWorlds.describe(body?.id)
    return this.serial(() => {
      if (action === 'upload') return this.mainCityWorlds.upload(body)
      if (action === 'remove') return this.mainCityWorlds.remove(body?.id, this.state.config.identity.mainCity.world)
      throw fail(400, '主城建筑操作无效')
    })
  }
  async remote(serverId, pathname, body) {
    const server = this.ctx.servers.getRaw(serverId)
    if (!server || server.enabled === false) throw fail(404, '管理服务器不存在或已停用')
    const response = body === undefined ? await this.ctx.tshock.fetchFor(server, pathname, {}, { timeoutMs: 4000 }) : await this.ctx.tshock.postFor(server, pathname, body, { timeoutMs: 4000 })
    this.active()
    if (!response.ok || Number(response.data?.status) >= 400) throw fail(Number(response.data?.status) === 409 ? 409 : 502, response.data?.error || '子服管理接口未就绪，请检查 DLL 与权限')
    return response.data
  }
  async readPopulation() {
    if (!this.ctx.tshock.fetchFor) return []
    const config = this.state.config
    const read = ++this.populationRead
    const rows = await Promise.all(config.targets.filter(t => t.enabled).map(async row => {
      try {
        const data = await this.remote(row.serverId, '/data/dimensions/status')
        if (data.protocol !== 1 || !Number.isSafeInteger(data.online) || data.online < 0 || !Array.isArray(data.sessions)) throw new Error('人数上报无效')
        return { id: row.id, online: data.online, sessions: data.sessions.filter(s => typeof s === 'string' && s.length <= 64).slice(0, 255), checkedAt: Date.now() }
      } catch { return null }
    }))
    // Reconfiguration and interval polling can overlap. Never let the older
    // request win just because its slowest server replied last.
    if (this.state.config.revision !== config.revision || read < this.populationCommitted) return this.populationRows
    this.populationCommitted = read
    this.populationRows = rows.filter(Boolean)
    return this.populationRows
  }
  refreshPopulation() {
    if (this.closed || !this.state.config.enabled || this.supervisor.status.phase !== 'running') return Promise.resolve()
    if (this.populationTask) return this.populationTask
    const revision = this.state.config.revision
    this.populationTask = this.readPopulation().then(rows => {
      if (this.closed || this.state.config.revision !== revision || this.supervisor.status.phase !== 'running') return
      if (this.supervisor.status.appliedRevision !== revision) return
      return this.supervisor.rpc('population', rows)
    }).finally(() => { this.populationTask = null })
    return this.populationTask
  }
  async admission(id, user, body) {
    this.assertScope(user)
    const row = this.state.config.targets.find(t => t.id === id)
    if (!row) throw fail(404, '子服不存在')
    if (body !== undefined) {
      if (!/^[a-f0-9]{64}$/.test(body?.revision ?? '') || !Number.isInteger(body.maxSlots) || body.maxSlots < 1 || body.maxSlots > 255 || !Number.isInteger(body.reservedSlots) || body.reservedSlots < 0 || body.reservedSlots > 255 || typeof body.serverFullReason !== 'string' || !body.serverFullReason.trim() || body.serverFullReason.length > 500) throw fail(400, '人数上限参数无效')
      body = { revision: body.revision, maxSlots: body.maxSlots, reservedSlots: body.reservedSlots, serverFullReason: body.serverFullReason }
    }
    return this.remote(row.serverId, '/data/dimensions/settings', body)
  }
  reconcile() {
    if (this.closed) return Promise.resolve()
    if (this.syncing) return this.syncing.then(() => {
      if (!this.closed && this.syncedRevision !== this.state.config.revision) return this.reconcile()
    })
    this.syncing = (async () => {
      const snapshot = structuredClone(this.state), { config } = snapshot
      const current = () => !this.closed && config.revision === this.state.config.revision
      const markSynced = () => { this.syncedRevision = config.revision }
      const remaining = []
      await Promise.all(snapshot.retired.map(async retired => {
        try { await this.bridge(retired, retired.key, true) } catch { remaining.push(retired) }
      }))
      if (!current()) return
      if (remaining.length !== snapshot.retired.length) await this.serial(async () => {
        if (config.revision === this.state.config.revision) await this.persist({ ...this.state, retired: remaining })
      })
      if (!config.enabled) {
        // Stop the listener immediately, but keep child account policies in sync.
        this.lastApplied = ''; await this.supervisor.apply({ ...config, enabled: false }); this.supervisor.publish({ entryReady: false })
      }
      const bridges = {}
      await Promise.all(config.targets.filter(t => t.enabled).map(async row => {
        const server = this.ctx.servers.getRaw(row.serverId)
        const identity = fingerprint(JSON.stringify([row.serverId, row.host, row.port, snapshot.keys[row.id], server?.host, server?.port, server?.token, this.bridgePolicy(row)]))
        try { bridges[row.id] = await this.bridge(row, snapshot.keys[row.id]); this.verified.set(row.id, identity) }
        catch (error) {
          // A REST outage does not invalidate a proven game connection. The game handshake
          // still verifies the current key on every new connection and switch.
          bridges[row.id] = { ready: !!server && server.enabled !== false && this.verified.get(row.id) === identity, degraded: true, checkedAt: Date.now(), error: error.message }
        }
      }))
      if (!current()) return
      this.bridges = bridges
      if (!config.enabled) { markSynced(); return }
      const effective = { ...config, requirePopulation: !!this.ctx.tshock.fetchFor, targets: config.targets.map(row => ({ ...row, enabled: row.enabled && (bridges[row.id]?.ready === true || maintenanceActive(row)), backendReady: bridges[row.id]?.ready === true, bridgeKey: snapshot.keys[row.id] })) }
      try { if (config.captchaEnabled) effective.captchaPreparedWorld = await this.captchaWorlds.prepare(config.captchaWorld) }
      catch (error) { this.supervisor.publish({ error: '验证码世界加载失败：' + error.message }); throw error }
      if (config.identity.enabled && config.identity.mainCity.enabled && config.identity.mainCity.virtual) {
        try { effective.mainCityPreparedWorld = await this.mainCityWorlds.prepare(config.identity.mainCity.world) }
        catch (error) { this.supervisor.publish({ error: '虚拟主城加载失败：' + error.message }); throw error }
      }
      try { for (const row of effective.targets) if (row.enabled && maintenanceActive(row)) row.maintenancePreparedWorld = await this.maintenanceWorlds.prepare(row.maintenance.world) }
      catch (error) { this.supervisor.publish({ error: '维护世界加载失败：' + error.message }); throw error }
      if (!current()) return
      const entryReady = effective.targets.some(t => t.enabled && t.entry)
      if (!entryReady && this.supervisor.status.phase !== 'running') {
        await this.supervisor.apply({ ...effective, enabled: false }); this.lastApplied = ''; this.supervisor.publish({ phase: 'waiting', entryReady: false, error: '暂无完成对接的入口子服，正在重试' }); markSynced(); return
      }
      const hash = fingerprint(JSON.stringify(effective))
      effective.sessionBans = this.sessionBans.list()
      if (hash !== this.lastApplied || this.supervisor.status.phase !== 'running') {
        effective.population = await this.readPopulation()
        if (!current()) return
        await this.supervisor.apply(effective); this.lastApplied = hash
      }
      this.supervisor.publish({ entryReady, error: entryReady ? '' : '暂无完成对接的入口子服，新玩家暂时无法进入，现有连接继续运行' })
      if (this.supervisor.status.phase === 'running' && this.sessionBans.needsSync) {
        const revision = this.sessionBans.revision
        await this.supervisor.rpc('session-bans', this.sessionBans.list())
        if (revision === this.sessionBans.revision) this.sessionBans.needsSync = false
      }
      markSynced()
    })().finally(() => { this.syncing = null })
    return this.syncing
  }
  async status(user) {
    this.active(); this.assertScope(user)
    let sessions = [], error = ''
    if (this.supervisor.status.phase === 'running') {
      try { sessions = await this.supervisor.rpc('sessions', null) } catch (err) { error = err.message }
    }
    return { runtime: { ...this.supervisor.status }, revision: this.state.config.revision, targetIssues: this.targetIssues(), bridges: structuredClone(this.bridges), population: this.populationRows.map(({ id, online, checkedAt }) => ({ id, online, checkedAt })), sessions, events: this.events.slice().reverse(), error, pendingRevocations: this.state.retired.length }
  }
  logs(query, user) {
    this.active(); this.assertScope(user)
    return this.supervisor.logs.read(query.after === undefined ? 0 : Number(query.after), query.limit === undefined ? 200 : Number(query.limit))
  }
  control(action, body, user) {
    const operation = this.processQueue.then(async () => {
      this.active(); this.assertScope(user)
      if (!['start', 'stop', 'restart'].includes(action)) throw fail(400, '未知进程操作')
      if (!Number.isSafeInteger(body?.revision) || body.revision !== this.state.config.revision) throw fail(409, '配置已被更新，请刷新后再操作')
      if (['stop', 'restart'].includes(action) && this.supervisor.status.pid && body.confirm !== true) throw fail(409, '此操作会断开当前中转玩家，请确认后重试')
      if (action !== 'stop') {
        const issue = this.targetIssues().find(issue => this.state.config.targets.some(row => row.id === issue.id && row.enabled))
        if (issue) throw fail(400, `${this.state.config.targets.find(row => row.id === issue.id).name}：${issue.message}；处理后再启动`)
      }
      if (action === 'restart') {
        if (!this.state.config.enabled) throw fail(409, '中转已停用，请先启动进程')
        await this.save({ ...this.state.config, enabled: false }, user)
      }
      this.supervisor.log('info', ({ start: '管理员请求启动维度进程', stop: '管理员请求停止维度进程', restart: '管理员请求重启维度进程' })[action])
      await this.save({ ...this.state.config, enabled: action !== 'stop' }, user)
      this.audit('process.' + action)
      return { ...(await this.status(user)), config: structuredClone(this.state.config) }
    })
    this.processQueue = operation.catch(() => {}); return operation
  }
  transferTimeout() {
    // The proxy allows 15s for center preparation before connecting to the destination.
    return this.state.config.connectTimeoutMs + (this.state.config.identity.enabled ? 15000 : 0) + 5000
  }
  async switch(body, user) {
    this.active(); this.assertScope(user)
    if (typeof body?.sessionId !== 'string' || typeof body?.targetId !== 'string') throw fail(400, '请选择玩家连接和目标子服')
    const sessions = await this.supervisor.rpc('sessions', null)
    const current = sessions.find(row => row.id === body.sessionId), target = this.state.config.targets.find(row => row.id === body.targetId && row.enabled)
    if (!current || !target) throw fail(404, '玩家连接或目标子服不存在')
    this.audit('switch.requested', { actor: user?.username ?? '', sessionId: body.sessionId, targetId: target.id })
    return this.supervisor.rpc('switch', { sessionId: body.sessionId, targetId: target.id }, this.transferTimeout())
  }
  async kick(body, user) { this.active(); this.assertScope(user); if (typeof body?.sessionId !== 'string') throw fail(400, '请选择玩家连接'); const result = await this.supervisor.rpc('kick', { sessionId: body.sessionId }); this.audit('kick', { actor: user?.username ?? '', sessionId: body.sessionId }); return result }
  async close() { if (this.closed) return; this.closed = true; clearInterval(this.timer); clearInterval(this.populationTimer); await this.queue; await this.syncing?.catch(() => {}); await this.populationTask?.catch(() => {}); await this.supervisor.close(); await this.accounts.close() }
}
