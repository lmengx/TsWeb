import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'

// This exact canonical form is shared with TsWebHost.PluginReleaseStore.
export function releaseHash(files) {
  const names = new Set()
  const rows = files.map(file => {
    const name = path.posix.basename(file.fileName.replaceAll('\\', '/'))
    if (!name || /[\r\n:]/.test(name) || names.has(name.toLowerCase())) throw new Error('DLL 文件名重复或无效')
    names.add(name.toLowerCase())
    if (!/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error('DLL SHA-256 无效')
    return `${name}:${file.sha256}\n`
  }).sort()
  return createHash('sha256').update(rows.join('')).digest('hex')
}

/** Hash convergence belongs to the host, never to the market or a browser session. */
export class PluginSync {
  constructor(registry, { now = Date.now, timeout = 60000, interval = 10000 } = {}) {
    this.registry = registry
    this.now = now
    this.timeout = timeout
    this.interval = interval
    this.reports = new Map()
    this.requests = new Map()
    this.sessions = new Map()
    this.paused = new Set()
    this.tail = Promise.resolve()
    this.transfers = new Map()
    this.stopped = false
  }

  run(fn) {
    const work = this.tail.then(() => this.stopped ? undefined : fn())
    this.tail = work.catch(error => console.error('[sync]', error.message))
    return work
  }

  start() {
    this.timer = setInterval(() => this.tick().catch(() => {}), this.interval)
    this.timer.unref?.()
    this.poke()
  }

  stop() { this.stopped = true; clearInterval(this.timer); this.transfers.clear(); return this.tail }
  poke() { if (!this.stopped) this.tick().catch(() => {}) }
  tick() { return this.run(() => this.reconcile()) }

  // Serialize state changes, but never hold that queue while waiting for HTTP.
  // One transfer per server also keeps inventory from interrupting chunk uploads.
  transfer(serverId, sessionId, send, complete = () => {}) {
    const transfer = { sessionId }
    this.transfers.set(serverId, transfer)
    const finish = error => this.run(async () => {
      if (this.transfers.get(serverId) !== transfer) return
      this.transfers.delete(serverId)
      if (this.registry.push.session(serverId) === sessionId) await complete(error)
      await this.reconcile()
    }).catch(() => {})
    try { Promise.resolve(send()).then(() => finish(), finish) }
    catch (error) { finish(error) }
  }

  state(entry, serverId) {
    entry.sync ||= {}
    return entry.sync[serverId] ||= { phase: 'queued', attempts: 0 }
  }

  mayHavePlugin(entry, serverId) {
    const state = entry.sync?.[serverId]
    const actual = this.reports.get(serverId)?.plugins.get(entry.name)
    const legacy = entry.servers?.[serverId]
    return !!(actual?.runningHash || actual?.installedHash || state?.runningHash || state?.installedHash ||
      state?.task || state?.mayBeInstalled || state?.attempts > 0 || (legacy && legacy !== 'unloaded' && legacy !== 'no-dll'))
  }

  async request(name, serverId) {
    await this.run(async () => {
      const entry = this.registry.get(name)
      if (!entry.dlls?.length) throw new Error('插件没有游戏服 DLL')
      const state = this.state(entry, serverId)
      state.excluded = false
      state.manual = true
      state.nextRetry = 0
      await this.registry.persist()
      await this.reconcile()
    })
    return this.registry.get(name)
  }

  report({ serverId, sessionId, protocol, plugins }) {
    return this.run(async () => {
      if (this.registry.push.session(serverId) !== sessionId || protocol !== 2) return
      this.reports.set(serverId, { sessionId, at: this.now(), plugins: new Map(plugins.map(p => [p.name, p])) })
      this.requests.delete(serverId)
      await this.reconcile()
    })
  }

  ack(ack) {
    return this.run(async () => {
      const { serverId, pluginName, sessionId, taskId, ok, runningHash, installedHash, error, operation, activation, activationError } = ack
      if (this.registry.push.session(serverId) !== sessionId) return
      const entry = this.registry.get(pluginName), state = entry?.sync?.[serverId]
      if (!state?.task || state.task.id !== taskId || state.task.sessionId !== sessionId) return
      if ((operation || 'install') !== state.task.operation) return
      state.runningHash = runningHash || null
      state.installedHash = installedHash || null
      state.inventoryKnown = true
      state.mayBeInstalled = !!(runningHash || installedHash)
      const success = ok && (operation === 'unload' ? !runningHash && !installedHash
        : runningHash === state.task.hash && installedHash === state.task.hash)
      const staged = ok && state.task.operation === 'install' && !runningHash && installedHash === state.task.hash && activation === 'waiting-for-world'
      this.reports.get(serverId)?.plugins.set(pluginName, { name: pluginName, runningHash, installedHash, activation, activationError })
      state.task = null
      state.error = success || staged ? null : error || '游戏服运行哈希与下发内容不一致'
      state.phase = staged ? 'staged' : success ? (operation === 'unload' ? 'unloaded' : 'synced') : 'retry'
      state.nextRetry = success || staged ? 0 : this.now() + this.backoff(state)
      if (success || staged) state.attempts = 0
      entry.servers ||= {}
      entry.servers[serverId] = staged ? 'staged' : success ? (operation === 'unload' ? 'unloaded' : 'loaded') : `error: ${state.error}`
      await this.registry.persist()
      await this.reconcile()
    })
  }

  backoff(state) { return Math.min(60000, 2000 * 2 ** Math.min(state.attempts || 0, 5)) }

  async exclude(name, serverId) {
    return this.run(async () => {
      const entry = this.registry.get(name), state = this.state(entry, serverId)
      state.excluded = true
      state.manual = true
      state.nextRetry = 0
      await this.registry.persist()
      await this.reconcile()
      return entry
    })
  }

  async reconcile() {
    const registry = this.registry, push = registry.push
    if (!Array.isArray(registry.servers?.servers)) return
    const before = JSON.stringify(registry.entries)
    await registry._reconcilePluginFiles?.()
    const releases = new Map()
    for (const entry of registry.entries) {
      if (this.paused.has(entry.name)) continue
      if (entry.removing) {
        // Repair old removal records created for disabled servers that never received an install.
        for (const server of registry.servers.servers) {
          if (server.enabled === false && !this.mayHavePlugin(entry, server.id)) {
            delete entry.sync?.[server.id]
            delete entry.servers?.[server.id]
          }
        }
      }
      // 全局停用和卸载只依赖服端清单，即使本地 DLL 缺失也能撤下。
      if (entry.removing || entry.enabled === false) {
        releases.set(entry.name, { hash: null })
        continue
      }
      if (entry.fileIssue && entry.fileIssue.code !== 'missing-dll') {
        releases.set(entry.name, { error: entry.fileIssue.message })
        continue
      }
      if (!entry.dlls?.length) {
        releases.set(entry.name, { hash: null })
        continue
      }
      try {
        const dlls = await registry._collectDlls(entry)
        if (!dlls.length) {
          entry.fileIssue = { code: 'missing-dll', message: '本地插件缺少 DLL，请重新构建或安装插件' }
          throw new Error(entry.fileIssue.message)
        }
        const hash = releaseHash(dlls)
        delete entry.fileIssue
        releases.set(entry.name, { name: entry.name, version: entry.version, hash, dlls })
      } catch (error) {
        releases.set(entry.name, { error: error.message })
      }
    }
    for (const server of registry.servers.servers.filter(s => s.enabled !== false)) {
      if (this.stopped) return
      const sessionId = push.session?.(server.id)
      if (this.sessions.get(server.id) !== sessionId) {
        this.sessions.set(server.id, sessionId)
        // 每次连接/断连都重新核对：上一会话的运行事实一律作废，只信本会话的清单。
        for (const entry of registry.entries) {
          const state = entry.sync?.[server.id]
          if (!state) continue
          delete state.runningHash
          delete state.installedHash
          delete state.checkingSession
          delete state.checkingSince
          if (state.phase !== 'retry') state.phase = sessionId ? 'checking' : 'waiting'
          state.error = null
        }
      }
      if (this.transfers.get(server.id)?.sessionId !== sessionId) this.transfers.delete(server.id)
      const transferring = this.transfers.has(server.id)
      const report = this.reports.get(server.id)
      let busy = transferring || (sessionId && registry.entries.some(e => e.sync?.[server.id]?.task?.sessionId === sessionId && e.sync[server.id].task.deadline > this.now()))
      for (const entry of registry.entries) {
        let release = releases.get(entry.name)
        if (!release) continue
        // A removal has a fixed set of targets; newly added servers must not prolong it.
        if (entry.removing && !entry.sync?.[server.id]) continue
        // 停用或不含 DLL 的插件只核对曾登记的服，或本次连接新发现的残留。
        if (release.hash === null && !entry.sync?.[server.id] && !entry.servers?.[server.id] &&
            !(sessionId && report?.sessionId === sessionId && report.plugins.has(entry.name))) continue
        const state = this.state(entry, server.id)
        state.inventoryKnown = !!sessionId && report?.sessionId === sessionId
        if (state.inventoryKnown) {
          const actual = report.plugins.get(entry.name)
          state.runningHash = actual?.runningHash || null
          state.installedHash = actual?.installedHash || null
          state.mayBeInstalled = !!(state.runningHash || state.installedHash || state.task?.operation === 'install')
        }
        // 缺少本地文件时仅允许显式撤下，不能推断该服应该卸载。
        if (state.excluded) release = { hash: null }
        if (release.error) {
          delete state.desiredHash
          state.desiredUnavailable = true
          state.phase = 'blocked'
          state.error = release.error
          if (state.task && (state.task.sessionId !== sessionId || (!transferring && state.task.deadline <= this.now()))) state.task = null
          continue
        }
        delete state.desiredUnavailable
        const unload = release.hash === null
        if (state.desiredHash !== release.hash) {
          state.nextRetry = 0
          state.attempts = 0
          state.error = null
        }
        state.desiredHash = release.hash
        if (!sessionId) { state.phase = 'waiting'; state.task = null; state.error = push.channelError?.(server.id) || null; continue }
        if (!report || report.sessionId !== sessionId) {
          state.phase = 'checking'
          state.task = null
          if (state.checkingSession !== sessionId) {
            state.checkingSession = sessionId
            state.checkingSince = this.now()
          }
          if (state.checkingSince + 30000 <= this.now()) state.error = '接收端未返回插件清单，请检查 TShock 是否已启动世界、游戏线程是否正常运行'
          continue
        }
        if (state.task && state.task.sessionId !== sessionId) state.task = null
        if (state.task) {
          if (transferring || state.task.deadline > this.now()) { busy = true; continue }
          state.task = null
          state.phase = 'retry'
          state.error = '同步回执超时，正在重新核对'
          state.nextRetry = this.now() + this.backoff(state)
          this.reports.delete(server.id)
          break
        }
        // manual 仅记录逐服选择。后端尚未加载、等待依赖或失败时不下发，仍允许撤下。
        const loaded = registry.loader?.loaded
        const backend = loaded?.get(entry.name)
        if (!unload && (!entry.enabled || (loaded && !backend) || (backend?.state && backend.state !== 'ready'))) {
          state.phase = 'queued'
          continue
        }
        const actual = report.plugins.get(entry.name)
        state.mayBeInstalled = !!(state.runningHash || state.installedHash)
        const matches = unload ? !state.runningHash && !state.installedHash
          : state.runningHash === release.hash && state.installedHash === release.hash
        if (!unload && !state.runningHash && state.installedHash === release.hash && actual?.activation === 'waiting-for-world') {
          state.phase = 'staged'
          state.error = null
          state.attempts = 0
          state.nextRetry = 0
          entry.servers ||= {}
          entry.servers[server.id] = 'staged'
          continue
        }
        if (matches) {
          state.phase = unload ? 'unloaded' : 'synced'
          state.error = null
          state.attempts = 0
          entry.servers ||= {}
          entry.servers[server.id] = unload ? 'unloaded' : 'loaded'
          continue
        }
        if (busy || (state.nextRetry || 0) > this.now()) { if (state.phase !== 'retry') state.phase = 'queued'; continue }
        state.task = { id: randomUUID(), sessionId, hash: release.hash,
          operation: unload ? 'unload' : 'install', deadline: this.now() + this.timeout }
        state.phase = 'applying'
        state.error = null
        state.attempts = (state.attempts || 0) + 1
        if (!unload) state.mayBeInstalled = true
        // Persist the operation before transport: a host crash must not lose intent.
        await registry.persist()
        if (this.stopped) return
        const taskId = state.task.id
        this.transfer(server.id, sessionId,
          () => unload ? push.unload(server.id, entry.name, { taskId, sessionId })
            : push.install(server.id, { ...release, taskId, sessionId }),
          async error => {
            const current = registry.get(entry.name)?.sync?.[server.id]
            if (current?.task?.id !== taskId || current.task.sessionId !== sessionId) return
            if (!error) current.task.deadline = this.now() + this.timeout
            else {
              current.task = null
              current.phase = 'retry'
              current.error = error.message
              current.nextRetry = this.now() + this.backoff(current)
            }
            await registry.persist()
          })
        busy = true
      }
      if (sessionId && !this.transfers.has(server.id) && (this.reports.get(server.id)?.sessionId !== sessionId || this.reports.get(server.id).at + 30000 <= this.now()) &&
          (this.requests.get(server.id)?.sessionId !== sessionId || this.requests.get(server.id).at + 10000 <= this.now())) {
        this.requests.set(server.id, { sessionId, at: this.now() })
        this.transfer(server.id, sessionId, () => push.send(server.id, 'plugin.inventory', { sessionId, protocol: 2 }))
      }
    }
    registry.entries = registry.entries.filter(entry => !entry.removing ||
      Object.values(entry.sync || {}).some(state => state.phase !== 'unloaded'))
    if (!this.stopped && before !== JSON.stringify(registry.entries)) await registry.persist()
  }
}
