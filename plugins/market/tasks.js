import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { prepareUpdate, verifyPreparedUpdate } from './prepared.js'

const pending = job => ['waiting', 'active', 'preparing', 'scheduled'].includes(job.state)
const installing = job => ['waiting', 'active'].includes(job.state)
const conflict = message => Object.assign(new Error(message), { status: 409 })
const publicJob = ({ actor, prepared, ...job }) => ({ ...job, ...(actor ? { actor: { username: actor.username } } : {}) })

/** One durable queue per runtime data directory. The controller survives market's
 * own hot replacement; only its service adapter is replaced by the new fiber. */
export async function attachTaskQueue(service) {
  const key = Symbol.for('tsweb.market.task-queues.v1')
  const queues = globalThis[key] ||= new Map()
  const directory = path.resolve(service.dataDir)
  let queue = queues.get(directory)
  if (!queue) {
    queue = new MarketTaskQueue(path.join(directory, 'tasks.json'))
    queues.set(directory, queue)
  }
  await queue.ready
  // The global controller may have been created by the previously installed
  // market. Upgrade its methods in place so an in-flight pump retains its
  // identity, execution lock and write chains across the hot replacement.
  if (Object.getPrototypeOf(queue) !== MarketTaskQueue.prototype)
    Object.setPrototypeOf(queue, MarketTaskQueue.prototype)
  queue.preparations ||= new Map()
  if (!Object.hasOwn(queue, 'wakeTimer')) queue.wakeTimer = null
  queue.service = service
  service.taskQueue = queue
  queue.resumePreparations()
  queue.schedule()
  service.ctx.on('dispose', () => {
    if (queue.service !== service) return
    queue.service = null
    clearTimeout(queue.timer); queue.timer = null
    clearTimeout(queue.wakeTimer); queue.wakeTimer = null
  })
  return queue
}

export class MarketTaskQueue {
  constructor(file) {
    this.file = file
    this.jobs = []
    this.paused = false
    this.revision = 0
    this.service = null
    this.running = false
    this.executingId = null
    this.timer = null
    this.wakeTimer = null
    this.preparations = new Map()
    this.writeChain = Promise.resolve()
    this.changeChain = Promise.resolve()
    this.ready = this.load()
  }

  async load() {
    let snapshot
    try { snapshot = JSON.parse(await fs.readFile(this.file, 'utf8')) }
    catch (error) {
      if (error.code === 'ENOENT') return
      // Never erase an unreadable queue and silently start again.
      throw new Error(`更新任务读取失败，原文件已保留：${error.message}`)
    }
    if (snapshot.schema !== 1 || !Array.isArray(snapshot.jobs)) throw new Error('更新任务文件格式无效，原文件已保留')
    this.jobs = snapshot.jobs
    this.paused = snapshot.paused === true
    this.revision = Number(snapshot.revision) || 0
    // A process crash may have committed the installation. Require an explicit
    // retry and recheck the registry instead of executing it a second time.
    for (const job of this.jobs) if (job.state === 'active') {
      job.state = 'failed'
      job.error = '面板在任务执行期间停止，请核对安装状态后重试。'
      job.finishedAt = Date.now()
      this.paused = true
    }
    for (const job of this.jobs) if (['preparing', 'scheduled'].includes(job.state) && job.scheduledAt <= Date.now()) {
      job.state = 'failed'; job.finishedAt = Date.now()
      job.error = '面板停机期间错过预约时间，请重新预约。'
    }
    await this.persist()
  }

  persist() {
    const snapshot = JSON.stringify({ schema: 1, jobs: this.jobs, paused: this.paused, revision: this.revision }, null, 2)
    const write = async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${crypto.randomUUID()}.tmp`
      try { await fs.writeFile(tmp, snapshot); await fs.rename(tmp, this.file) }
      finally { await fs.rm(tmp, { force: true }).catch(() => {}) }
    }
    const result = this.writeChain.then(write)
    this.writeChain = result.catch(() => {})
    return result
  }

  change(action) {
    const result = this.changeChain.then(action)
    this.changeChain = result.catch(() => {})
    return result
  }

  assertAvailable(taskId) {
    if ((this.running || this.jobs.some(installing)) && taskId !== this.executingId)
      throw conflict('更新任务队列正在使用安装通道，请先等待完成或取消待执行任务。')
  }

  assertPluginMutable(name) {
    if (this.jobs.some(job => job.name === name && pending(job))) throw conflict('该插件已在更新任务中，请先完成或取消任务。')
  }

  async plan(name, action, installDeps) {
    const svc = this.service
    if (!svc) throw conflict('插件市场正在重新加载，请稍后重试')
    if (!['install', 'update', 'host-ui'].includes(action)) throw Object.assign(new Error('无效任务类型'), { status: 400 })
    if (action === 'host-ui' && name !== 'web') throw conflict('前端投放通道仅适用于 web 插件')
    const index = await svc.fetchIndex()
    const entry = svc.findEntry(index, name)
    const installed = await svc.installedNames()
    if (action === 'install' && installed.has(name)) throw conflict('该插件已安装，请使用更新')
    if (action !== 'install' && !installed.has(name)) throw conflict('该插件尚未安装')
    const closure = name === 'web' ? [] : svc.dependencyClosure(index, name)
    const missing = closure.filter(dep => !installed.has(dep.name))
    if (missing.length && !installDeps) throw svc.missingDepsError(name, missing)
    return { version: entry.version, sha256: entry.sha256 || '', size: entry.size || 0,
      hasClient: !!entry.hasClient, dependencies: missing.map(dep => dep.name) }
  }

  async enqueue({ name, action, installDeps = false, scheduledAt, timezone }, actor) {
    return this.change(async () => {
      name = String(name || '').trim()
      if (name === 'web' && action === 'update') action = 'host-ui'
      const existing = this.jobs.find(job => job.name === name && pending(job))
      if (existing) return { task: publicJob(existing), duplicate: true }
      if (this.jobs.filter(pending).length >= 100) throw conflict('待执行任务最多 100 项，请先处理已有任务')
      let at = null
      if (scheduledAt != null) {
        if (!this.service?.config?.experimentalEnabled || !this.service?.config?.scheduledUpdatesEnabled)
          throw conflict('请先在关于页的实验性功能中开启预约更新')
        at = Number(scheduledAt)
        if (!Number.isFinite(at) || at < Date.now() + 60000 || at > Date.now() + 365 * 86400000)
          throw conflict('预约时间须在一分钟后、一年以内')
        if (!['update', 'host-ui'].includes(action)) throw conflict('预约更新仅适用于已安装插件')
        if (timezone) {
          try { new Intl.DateTimeFormat('zh-CN', { timeZone: timezone }).format() }
          catch { throw conflict('无效的预约时区') }
        }
      }
      const plan = await this.plan(name, action, installDeps === true)
      const before = (this.service.ctx.plugins.entries || []).find(entry => entry.name === name)
      const task = { id: crypto.randomUUID(), name, action, ...plan, installDeps: installDeps === true,
        ...(actor ? { actor: { username: actor.username, sessionVersion: actor.sessionVersion, identityVersion: actor.identityVersion } } : {}),
        ...(at ? { scheduledAt: at, timezone: typeof timezone === 'string' ? timezone.slice(0, 80) : '', beforeVersion: before?.version, beforeHash: before?.packageHash || '', beforeHostUi: name === 'web' ? structuredClone(this.service.config.hostUi || {}) : undefined } : {}),
        state: at ? 'preparing' : 'waiting', createdAt: Date.now(), refreshRequired: false, refreshAcknowledged: false, error: '' }
      this.jobs.push(task)
      this.revision++
      try { await this.persist() } catch (error) { this.jobs.pop(); this.revision++; throw error }
      this.schedule()
      if (at) this.startPreparation(task)
      return { task: publicJob(task), duplicate: false }
    })
  }

  async control({ action, id, ids, revision, scheduledAt }, actor) {
    return this.change(async () => {
      if (action === 'reorder') {
        const waiting = this.jobs.filter(job => job.state === 'waiting')
        if (revision !== this.revision || !Array.isArray(ids) || ids.length !== waiting.length || new Set(ids).size !== ids.length || waiting.some(job => !ids.includes(job.id)))
          throw conflict('任务状态已变化，已重新读取顺序，请再拖动一次。')
        const byId = new Map(waiting.map(job => [job.id, job]))
        let position = 0
        this.jobs = this.jobs.map(job => job.state === 'waiting' ? byId.get(ids[position++]) : job)
      } else if (action === 'pause') this.paused = true
      else if (action === 'resume') this.paused = false
      else if (action === 'cancel') {
        const job = this.jobs.find(job => job.id === id)
        if (!job || !['waiting', 'preparing', 'scheduled'].includes(job.state)) throw conflict('只能取消尚未开始的任务，当前任务会安全完成。')
        job.state = 'cancelled'; job.finishedAt = Date.now()
      } else if (action === 'reschedule') {
        const job = this.jobs.find(job => job.id === id)
        const at = Number(scheduledAt)
        if (!job?.scheduledAt || !['scheduled', 'preparing'].includes(job.state)) throw conflict('只能修改尚未执行的预约')
        if (!Number.isFinite(at) || at < Date.now() + 60000 || at > Date.now() + 365 * 86400000) throw conflict('预约时间须在一分钟后、一年以内')
        job.scheduledAt = at
      } else if (action === 'retry') {
        const job = this.jobs.find(job => job.id === id)
        if (!job || !['failed', 'cancelled'].includes(job.state) || this.jobs.some(other => other.name === job.name && pending(other))) throw conflict('该任务不能重试或已经在队列中')
        if (job.scheduledAt) throw conflict('预约任务请重新选择时间，不会立即重试安装')
        // Retry uses the current published package, including versions that were
        // published while the interrupted task was waiting.
        const installed = await this.service.installedNames()
        const nextAction = job.name === 'web' ? 'host-ui' : installed.has(job.name) ? 'update' : 'install'
        Object.assign(job, await this.plan(job.name, nextAction, job.installDeps), { action: nextAction,
          ...(actor ? { actor: { username: actor.username, sessionVersion: actor.sessionVersion, identityVersion: actor.identityVersion } } : {}),
          state: 'waiting', error: '', finishedAt: null, startedAt: null })
      } else if (action === 'clear') {
        for (const job of this.jobs) if (!pending(job) && job.scheduledAt) await this.removePrepared(job)
        this.jobs = this.jobs.filter(job => pending(job) || (job.state === 'done' && ((job.refreshRequired && !job.refreshAcknowledged) || this.restartIds(job).length)))
      } else if (action === 'acknowledge-refresh') {
        if (!Array.isArray(ids)) throw Object.assign(new Error('缺少待生效任务'), { status: 400 })
        for (const job of this.jobs) if (ids.includes(job.id) && job.state === 'done') job.refreshAcknowledged = true
      } else throw Object.assign(new Error('无效任务操作'), { status: 400 })
      this.revision++
      try { await this.persist() }
      catch (error) { this.paused = true; this.revision++; throw error }
      if (action === 'cancel') {
        const job = this.jobs.find(job => job.id === id)
        if (job?.scheduledAt && !this.preparations.has(job.id)) await this.removePrepared(job)
      }
      this.schedule()
    })
  }

  restartIds(job) {
    if (job.state !== 'done') return []
    const entry = this.service?.ctx.plugins.entries?.find(entry => entry.name === job.name)
    return Object.entries(entry?.servers || {}).filter(([, state]) => state === 'pending').map(([id]) => id)
  }

  snapshot(allowServer = () => true) {
    return { serverNow: Date.now(), revision: this.revision, paused: this.paused, jobs: this.jobs.map(job => {
      const op = job.state === 'active' ? this.service?.listOperations().find(op => op.name === job.name) : null
      return { ...publicJob(job), refreshRequired: job.refreshRequired && !job.refreshAcknowledged,
        restartServerIds: this.restartIds(job).filter(allowServer), progress: op || null }
    }) }
  }

  schedule() {
    this.scheduleReservations()
    if (this.timer || this.running || this.paused || !this.service || !this.jobs.some(job => job.state === 'waiting')) return
    // Let enqueue/reorder HTTP responses finish before starting the next item.
    this.timer = setTimeout(() => { this.timer = null; this.pump().catch(error => console.error('[market] 更新任务异常：' + error.message)) }, 100)
    this.timer.unref?.()
  }

  async execute(job, svc) {
    const auth = svc.ctx.auth
    if (!auth) throw new Error('账户服务不可用，任务未执行')
    let user
    if (typeof auth.authenticateActor === 'function') user = await auth.authenticateActor(job.actor)
    else {
      // Old cores cannot recheck delegated scopes or QQ identity versions.
      // Keep the local superadmin upgrade path, with its live session nonce.
      const account = job.actor?.username && await auth.getAccount?.(job.actor.username)
      if (!job.actor?.sessionVersion || !account || account.role !== 'superadmin' ||
        account.linkedTo || account.sessionVersion !== job.actor.sessionVersion)
        throw new Error('请先升级账户核心并重启面板，或由本地 superadmin 重新加入任务')
      user = { username: account.username, usergroup: account.role }
    }
    const action = auth.access.action('market.post.market.tasks')
    if (!auth.access.authorize(user, action)) throw new Error('任务发起人的插件市场权限已撤销')
    if (job.scheduledAt) {
      if (!svc.config?.experimentalEnabled || !svc.config?.scheduledUpdatesEnabled) throw new Error('预约更新已关闭，任务未执行')
      if (Date.now() < job.scheduledAt) throw new Error('尚未到预约时间')
      if (!job.prepared) throw new Error('预下载未完成，请重新预约')
      await verifyPreparedUpdate(job.prepared)
      const current = (svc.ctx.plugins.entries || []).find(entry => entry.name === job.name)
      if (!current || !(await svc.ctx.plugins.dirExists(job.name))) throw new Error('预约插件已被卸载，请重新预约')
      if (current.version !== job.beforeVersion || (current.packageHash || '') !== job.beforeHash ||
        (job.name === 'web' && JSON.stringify(svc.config.hostUi || {}) !== JSON.stringify(job.beforeHostUi)))
        throw new Error('预约后插件已被其它操作变更，请重新预约')
    }
    const index = job.prepared?.index || await svc.fetchIndex()
    const entry = svc.findEntry(index, job.name)
    if (entry.version !== job.version || (job.sha256 && entry.sha256 !== job.sha256)) throw new Error('等待期间市场版本已变化，请重试以确认最新版本。')
    const installed = (svc.ctx.plugins.entries || []).find(entry => entry.name === job.name)
    if (job.action === 'install' && installed && await svc.ctx.plugins.dirExists(job.name)) {
      if (installed.version === job.version) return { warning: '已由先前任务安装，无需重复安装', refreshRequired: job.hasClient }
      throw new Error('插件已由其它操作安装，请取消此任务后重新加入更新。')
    }
    const opts = { installDeps: job.installDeps, taskId: job.id, ...(job.prepared ? { prepared: job.prepared } : {}) }
    // Persisted generic Web jobs must also use the frontend-only channel.
    if (job.name === 'web') return svc.applyHostUi(opts)
    if (job.name === 'market') {
      const plan = await svc.prepareSelfUpdate(opts)
      return { ...(await svc.applySelfUpdate(plan)), refreshRequired: true }
    }
    const result = job.action === 'install' ? await svc.install(job.name, opts) : await svc.update(job.name, opts)
    return { ...result, refreshRequired: result.refreshRequired || job.hasClient || (result.dependencies || []).some(dep => index.packages.find(p => p.name === dep.name)?.hasClient) }
  }

  async pump() {
    await this.activateReservations()
    if (this.running || this.paused || !this.service) return
    if (this.service.listOperations().some(op => !['done', 'failed'].includes(op.phase))) {
      this.schedule()
      return
    }
    const job = this.jobs.find(job => job.state === 'waiting')
    if (!job) return
    this.running = true
    this.executingId = job.id
    job.state = 'active'; job.startedAt = Date.now(); this.revision++
    try {
      await this.persist()
      const result = await this.execute(job, this.service)
      job.state = 'done'
      job.refreshRequired = !!result.refreshRequired
      job.warning = result.warning || ''
      job.version = result.to || result.version || job.version
    } catch (error) {
      job.state = 'failed'; job.error = String(error.message || error)
      // A failed dependency or update must not let later dependent tasks run.
      this.paused = true
    } finally {
      job.finishedAt = Date.now(); this.revision++
      try { await this.persist() }
      catch (error) { this.paused = true; console.error('[market] 更新任务保存失败：' + error.message) }
      this.executingId = null
      this.running = false
      if (job.scheduledAt) await this.removePrepared(job)
      this.schedule()
    }
  }

  resumePreparations() {
    for (const job of this.jobs) if (job.state === 'preparing') this.startPreparation(job)
  }

  startPreparation(job) {
    if (this.preparations.has(job.id) || !this.service) return
    const service = this.service
    const operation = (async () => {
      try {
        const prepared = await prepareUpdate(service, job, progress => {
          if (job.state === 'preparing') job.preparationProgress = progress
        })
        await this.change(async () => {
          if (job.state !== 'preparing') return
          if (Date.now() >= job.scheduledAt) throw new Error('预下载完成时已错过预约时间，请重新预约')
          job.prepared = prepared; job.state = 'scheduled'; delete job.preparationProgress
          this.revision++
          try { await this.persist() } catch (error) { job.state = 'preparing'; throw error }
        })
      } catch (error) {
        await this.change(async () => {
          if (job.state !== 'preparing') return
          job.state = 'failed'; job.error = '预下载失败：' + error.message; job.finishedAt = Date.now()
          delete job.preparationProgress; this.revision++; await this.persist()
        }).catch(error => console.error('[market] 预约保存失败：' + error.message))
      } finally {
        this.preparations.delete(job.id)
        if (job.state !== 'scheduled' && job.state !== 'active') await this.removePrepared(job)
        this.schedule()
      }
    })()
    this.preparations.set(job.id, operation)
  }

  scheduleReservations() {
    clearTimeout(this.wakeTimer); this.wakeTimer = null
    if (!this.service) return
    const jobs = this.jobs.filter(job => ['preparing', 'scheduled'].includes(job.state))
    if (!jobs.length) return
    const wait = Math.max(100, Math.min(2147483647, Math.min(...jobs.map(job => job.scheduledAt)) - Date.now()))
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null
      this.activateReservations().then(() => this.schedule()).catch(error => console.error('[market] 预约执行失败：' + error.message))
    }, wait)
    this.wakeTimer.unref?.()
  }

  async activateReservations() {
    if (!this.service) return
    return this.change(async () => {
      let changed = false
      const blocked = this.paused || this.running || this.jobs.some(installing) ||
        this.service.listOperations().some(op => !['done', 'failed'].includes(op.phase))
      for (const job of this.jobs) if (['preparing', 'scheduled'].includes(job.state) && job.scheduledAt <= Date.now()) {
        if (job.state === 'scheduled' && !blocked && this.service.config.experimentalEnabled && this.service.config.scheduledUpdatesEnabled) {
          job.state = 'waiting'
        } else {
          job.state = 'failed'; job.finishedAt = Date.now()
          job.error = '预约时间已到，但' + (job.prepared ? '安装通道暂停、忙碌或预约功能已关闭' : '预下载尚未完成') + '，请重新预约。'
          if (!this.preparations.has(job.id)) await this.removePrepared(job)
        }
        changed = true
      }
      if (changed) { this.revision++; await this.persist() }
    })
  }

  async cancelReservations() {
    return this.change(async () => {
      for (const job of this.jobs) if (job.scheduledAt && ['preparing', 'scheduled', 'waiting'].includes(job.state)) {
        job.state = 'cancelled'; job.finishedAt = Date.now(); job.warning = '预约更新已关闭'
        if (!this.preparations.has(job.id)) await this.removePrepared(job)
      }
      this.revision++; await this.persist(); this.schedule()
    })
  }

  async removePrepared(job) {
    // Only task UUID directories under this queue's own cache can be removed.
    if (!/^[a-f0-9-]{36}$/i.test(job.id)) return
    await fs.rm(path.join(path.dirname(this.file), 'prepared', job.id), { recursive: true, force: true }).catch(() => {})
  }
}
