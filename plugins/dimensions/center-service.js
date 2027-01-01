import { randomUUID, timingSafeEqual } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
const { DimensionCenter, ownerKey } = await import('./center.js' + new URL(import.meta.url).search)
import { DimensionChannels } from './channels.js'
import { fail } from './config.js'
import { nameRejection, assertPlayerName } from './name-policy.js'
import { accountUuid } from './uuid.js'

export class CenterCoordinator {
  constructor(service) {
    this.service = service; this.ctx = service.ctx; this.imports = new Map(); this.attempts = new Map(); this.prepares = new Map(); this.accountJobs = new Map(); this.cancelled = new Set(); this.arrivals = new Map()
    this.pendingSaves = new WeakMap()
    this.center = new DimensionCenter(service.ctx.paths.dataOf('dimensions'), { policy: () => this.policy })
    this.channels = new DimensionChannels(() => this.policy)
    this.center.on('confirmation', request => { this.notifyConfirmation(request).catch(() => {}) })
    this.center.on('changed', () => { this.syncDirty = true })
  }
  get policy() { return this.service.state.config.identity }
  target(id) { const row = this.service.state.config.targets.find(t => t.id === id && t.enabled); if (!row) throw fail(404, '子服不存在或已停用'); return row }
  manages(serverId) { return this.policy.enabled && this.service.state.config.targets.some(t => t.serverId === serverId && t.enabled) }
  async init() {
    await this.center.init(row => this.service.state.config.targets.some(t =>
      t.id === row.targetId && t.serverId === row.serverId && t.archiveGroupId === row.groupId))
  }
  async reserveUpdate() {
    this.updating = true
    try {
      await Promise.allSettled([...this.arrivals.values(), ...this.prepares.values(), ...this.accountJobs.values()])
      await this.center.queue
      for (const session of [...this.center.sessions.values()]) {
        if (!this.pendingSaves.get(session)?.departed && !this.center.unsaved.has(session.accountId)) continue
        await this.accountJob(session.accountId, async () => {
          if (this.center.sessions.get(session.accountId) !== session) return
          if (this.pendingSaves.get(session)?.departed) {
            await this.flush(session)
            this.center.logout(session.accountId, session.sessionId)
          } else if (!this.pendingSaves.has(session)) {
            await this.center.retryArchive(session.accountId)
          }
        }).catch(() => {
          throw fail(409, '仍有共享角色未写入，请检查存储后再更新维度')
        })
      }
      this.expireDirect()
      if (this.center.unsaved.size || [...this.center.sessions.values()].some(s => this.pendingSaves.has(s)))
        throw fail(409, '仍有共享角色未写入，请检查存储后再更新维度')
      if ([...this.center.sessions.values()].some(s => this.service.state.config.targets.some(t => t.id === s.targetId && t.archiveGroupId)))
        throw fail(409, '共享角色仍在线，请等待角色保存退出后再更新维度')
      return () => { this.updating = false }
    } catch (error) {
      this.updating = false
      throw error
    }
  }
  owned(owner) { const key = ownerKey(owner); return this.center.list().filter(a => a.owners.some(o => ownerKey(o) === key)) }
  async bindOwner(owner, name) { const a = this.center.find(name); if (!a) throw fail(404, '中心没有该账号，请先使用“注册 玩家名”'); return this.center.bind(a.id, owner) }
  notificationGroups() {
    let qq
    try { qq = this.ctx.get?.('qqServe') } catch { return [] }
    const groups = qq?.groups
    if (!groups) return []
    return [...groups.numeric.values()].filter(g => g.enabled && g.joined !== false).map(g => ({ id: 'onebot:' + g.id, name: g.name || g.id }))
      .concat([...groups.official.values()].filter(g => g.enabled && g.joined !== false).map(g => ({ id: `official:${g.appId}:${g.id}`, name: (g.name || g.id) + '（官方）' })))
  }
  async admin(action, body, user) {
    this.service.active(); this.service.assertScope(user)
    if (action === 'list') return { revision: this.center.state.revision, accounts: this.center.list(body?.query ?? ''), mappings: structuredClone(this.center.state.mappings), sessions: [...this.center.sessions.values()] }
    if (action === 'create') return { account: await this.center.create(body) }
    if (action === 'update') return this.accountJob(body.id, async () => {
      if (body.name !== undefined) assertPlayerName(body.name, fail)
      const current = this.center.account(body.id), session = this.center.sessions.get(body.id)
      if (body.name !== undefined && body.name !== current.name && session) { await this.flush(session, true); this.center.logout(body.id, session.sessionId) }
      return { account: await this.center.update(body.id, body) }
    })
    if (action === 'bind') return { account: await this.center.bind(body.id, body.owner) }
    if (action === 'preview') {
      const target = this.target(body.targetId), result = await this.service.remote(target.serverId, '/data/dimensions/accounts/export')
      let ledger
      try { ledger = this.ctx.get?.('qqBind')?.ledger } catch {}
      if (this.service.importLedger) ledger=this.service.importLedger(body)
      const rows = result.accounts.map(row => {
        // Legacy QQ aliases fold case. Only inherit the exact original record;
        // a binding for QAQ must never grant ownership of the distinct qaq.
        const name = row.Username ?? row.name, records = ledger?.records
        const linked = records && Object.hasOwn(records, name) ? records[name] : null, owners = []
        if (linked?.qq) owners.push({ provider: 'onebot', subject: String(linked.qq) })
        const identity = linked?.identity
        if (identity?.provider && (identity.subject || identity.openid)) owners.push({ provider: identity.provider, subject: identity.subject || identity.openid, appId: identity.appId || identity.botId })
        return { ...row, owners }
      }), preview = this.center.previewImport(rows), jobId = randomUUID()
      for (const [id, job] of this.imports) if (job.expiresAt <= Date.now()) this.imports.delete(id)
      if (this.imports.size >= 8) throw fail(429, '待确认导入过多，请稍后重试')
      this.imports.set(jobId, { targetId: target.id, serverId: target.serverId, rows, revision: this.center.state.revision, expiresAt: Date.now() + 300000 })
      return { jobId, revision: this.center.state.revision, accounts: preview }
    }
    if (action === 'import') {
      const job = this.imports.get(body.jobId)
      if (!job || job.expiresAt <= Date.now()) throw fail(409, '导入预览已过期，请重新读取来源')
      if (this.target(job.targetId).serverId !== job.serverId) throw fail(409, '来源服务器已变化')
      const result = await this.center.import(job.serverId, job.rows, { mode: body.mode, choices: body.choices, uuidChoices: body.uuidChoices, expectedRevision: job.revision })
      this.imports.delete(body.jobId); this.service.audit('accounts.imported', { serverId: job.serverId, count: result.processed, rejected: result.rejected, uuidSkipped: result.uuidSkipped }); return result
    }
    if (action === 'archive-info') {
      const target = this.target(body.targetId); this.center.account(body.accountId)
      if (!target.archiveGroupId) throw fail(400, '该服未加入共享存档')
      const row = this.center.archive(target.archiveGroupId, body.accountId)
      return { groupId: target.archiveGroupId, revision: row.revision, exists: !!row.data, updatedAt: row.updatedAt ?? null }
    }
    if (action === 'archive-import') {
      const target = this.target(body.targetId), account = this.center.account(body.accountId)
      if (!target.archiveGroupId) throw fail(400, '该服务器未加入共享存档')
      if (this.center.sessions.has(account.id)) throw fail(409, '玩家在线，不能初始化存档')
      const old = this.center.archive(target.archiveGroupId, account.id)
      if (old.revision !== body.revision) throw fail(409, '存档已更新，请重新读取')
      if (old.data && body.replace !== true) throw fail(409, '已有中心存档，替换需要明确确认')
      const mapping = this.center.state.mappings.find(m => m.serverId === target.serverId && m.accountId === account.id)
      if (!mapping) throw fail(400, '请先导入来源服身份映射')
      const { serverId, archiveGroupId } = target, { localId } = mapping
      const before = this.center.state.fences[account.id]
      const result = await this.service.remote(serverId, '/data/dimensions/archive/export', { localId: String(localId) })
      if (!result.data) throw fail(404, '该服没有此账号的本地角色存档')
      return this.center.serial(async () => {
        const current = this.target(body.targetId)
        if (current.serverId !== serverId || current.archiveGroupId !== archiveGroupId ||
          !this.center.state.mappings.some(m => m.serverId === serverId && m.accountId === account.id && m.localId === localId))
          throw fail(409, '来源服务器、存档组或角色映射已变化')
        if (this.center.sessions.has(account.id) || this.center.state.fences[account.id] !== before ||
          this.center.archive(archiveGroupId, account.id).revision !== old.revision) throw fail(409, '账号或存档已变化')
        this.center.validateArchive(archiveGroupId, result.data)
        const next = structuredClone(this.center.state), row = { groupId: archiveGroupId, accountId: account.id, revision: old.revision + 1, data: structuredClone(result.data), updatedAt: Date.now() }
        const index = next.archiveRows.findIndex(r => r.groupId === row.groupId && r.accountId === row.accountId)
        if (index < 0) next.archiveRows.push(row); else next.archiveRows[index] = row
        await this.center.commit(next); return { imported: true, revision: row.revision }
      })
    }
    throw fail(400, '未知中心账号操作')
  }
  async begin(data) {
    this.expireDirect()
    data = { ...data, uuid: accountUuid(data.uuid) }
    const { name, uuid, sessionId, ip } = data
    if (typeof name !== 'string' || typeof sessionId !== 'string' || !sessionId || sessionId.length > 64 || typeof uuid !== 'string' || !uuid || uuid.length > 128 || uuid.startsWith('bunnyloader-sync:') || typeof ip !== 'string' || ip.length > 45) throw fail(400, '入服身份参数无效')
    if (!this.policy.enabled) throw fail(409, '中心账号未启用')
    const rejection = nameRejection(name)
    if (rejection) return { state: 'kick', message: '用户名被拒绝：' + rejection }
    let a = this.center.find(name), automatic = false
    if (!a) {
      if (this.policy.unregistered === 'kick') return { state: 'kick', message: this.policy.whitelistMessage }
      if (this.policy.unregistered === 'qq') { this.attempts.set(sessionId, { ...data, guest: true }); return { state: 'guest', message: this.policy.loginMethod === 'password' ? '请在 QQ 端注册或绑定角色并设置密码，再使用 /login 密码 登录。' : '请在 QQ 端注册或绑定账号后完成验证。' } }
      try { await this.center.create({ name, group: this.policy.registrationGroup }); automatic = true } catch (error) { if (error.status !== 409) throw error }
      a = this.center.find(name)
    }
    // A new connection may arrive before the departure's final write completes.
    const leaving = this.center.sessions.get(a.id)
    if (leaving?.kind === 'proxy' && !this.cancelled.has(leaving.sessionId) && this.service.reconnectWindow &&
        this.attempts.get(leaving.sessionId)?.uuid === uuid && this.center.trusted(name, uuid)) {
      await this.service.reconnectWindow()
      if (this.cancelled.has(sessionId)) throw fail(409, '连接已结束')
    }
    if (leaving && (this.cancelled.has(leaving.sessionId) || this.pendingSaves.get(leaving)?.departed)) {
      await this.accountJob(a.id, async () => {
        if (this.center.sessions.get(a.id) !== leaving || !this.pendingSaves.get(leaving)?.departed) return
        await this.flush(leaving)
        this.center.logout(a.id, leaving.sessionId)
      })
    }
    const old = this.center.sessions.get(a.id), duplicate = !!old && old.sessionId !== sessionId
    if (duplicate && !this.policy.mainCity.enabled) return { state: 'kick', message: '你已经在此服务器中，不可重复登录' }
    this.attempts.set(sessionId, { ...data, accountId: a.id, duplicate })
    if (!duplicate && (automatic || this.center.trusted(name, uuid) || this.policy.loginMethod === 'qq' && this.center.consume(a.id, uuid))) return this.complete(sessionId)
    if (this.policy.loginMethod === 'qq') this.center.request(a.id, uuid, ip)
    return { state: 'verify', duplicate, location: duplicate ? 'mainCity' : this.policy.loginLocation, method: this.policy.loginMethod,
      message: this.policy.loginMethod === 'qq' ? '你的登录请求已记录，请在群里查看消息确认登录后重新进入' : this.policy.loginPrompt }
  }
  async flush(session, kick = false, departing = false) {
    if (!session) return
    if (!session.targetId) { if (kick && session.kind === 'proxy') await this.service.supervisor.rpc('kick', { sessionId: session.sessionId }).catch(() => {}); return }
    const target = this.service.state.config.targets.find(t => t.id === session.targetId)
    if (!target) throw fail(409, '旧会话目标不存在，暂时无法安全交接角色')
    const { accountId, sessionId, fence } = session
    let pending = this.pendingSaves.get(session)
    if (pending && (pending.groupId !== target.archiveGroupId || pending.serverId !== target.serverId))
      throw fail(409, '待保存角色的来源服或存档组已变化')
    if (!pending?.write && this.center.unsaved.has(accountId)) await this.center.retryArchive(accountId)
    if (!pending?.write) {
      const local = target.sscMode === 'local'
      const localId = local && this.center.state.mappings.find(m => m.serverId === target.serverId && m.accountId === accountId)?.localId
      if (local && !localId) throw fail(409, '独立 SSC 身份映射缺失')
      const waitForLeave = local && (departing || !!pending?.departed)
      const request = () => this.service.remote(target.serverId, '/data/dimensions/session/flush', {
        sessionId, fence: String(fence), kick: String(kick),
        ...(local && { localId: String(localId), departing: String(waitForLeave) }),
      })
      let result
      try { result = (departing || waitForLeave) && this.service.departureRead ? await this.service.departureRead(request, waitForLeave) : await request() }
      catch (error) {
        if (!departing || !target.archiveGroupId || this.closed || error.status === 409) throw error
        result = await request()
      }
      if (local) {
        const proof = result?.local
        const unvisited = (pending?.unvisitedFence ?? this.attempts.get(sessionId)?.unvisitedFence) === fence
        if (!proof || proof.accountId !== accountId || proof.serverId !== target.serverId || proof.localId !== localId ||
            proof.sessionId !== sessionId || proof.fence !== fence || proof.pending != null ||
            (proof.unused === true ? !unvisited || proof.digest != null : typeof proof.digest !== 'string' || !/^[0-9a-f]{64}$/.test(proof.digest)))
          throw fail(409, '独立 SSC 离服存档未确认，请核查子服')
        this.pendingSaves.delete(session)
        pending = null
      }
      // The bridge freezes and removes this writer before replying. A second
      // flush can be empty, so retry the original snapshot with its original CAS.
      if (target.archiveGroupId && (!result || !Object.hasOwn(result, 'data'))) throw fail(502, '子服未返回角色交接结果')
      if (target.archiveGroupId && result.data !== null) {
        pending = { groupId: target.archiveGroupId, serverId: target.serverId, departed: pending?.departed || (kick && session.kind === 'direct'), write: { sessionId, fence, revision: result.revision, data: result.data } }
        this.pendingSaves.set(session, pending)
      } else if (pending) {
        this.pendingSaves.delete(session)
        pending = null
      }
    }
    if (pending) {
      try {
        this.service.verifyHandoff?.(target, pending.write)
        // The bridge may have lost the response after its final save committed.
        // A retry must match both the original lease and the exact committed payload.
        const current = this.center.archive(pending.groupId, accountId)
        if (current.revision !== pending.write.revision + 1 || !isDeepStrictEqual(current.data, pending.write.data) ||
            this.center.sessions.get(accountId) !== session || pending.write.fence !== fence || pending.write.sessionId !== sessionId)
          await this.center.saveArchive(pending.groupId, accountId, pending.write, target)
        // Standalone bridges retain the original CAS until the durable save
        // (or its byte-equivalent retry) has been confirmed.
        if (this.service.ackArchive) await this.service.ackArchive(target, pending.write)
      }
      catch (error) {
        // Invalid snapshots and stale revisions cannot be retried against a newer save.
        if (error.status === 400 || error.status === 409) {
          if (pending.departed) delete pending.write
          else this.pendingSaves.delete(session)
        }
        throw error
      }
      this.pendingSaves.delete(session)
    }
    if (kick && session.kind === 'proxy') await this.service.supervisor.rpc('kick', { sessionId: session.sessionId }).catch(() => {})
  }
  accountJob(accountId, action) {
    const result = (this.accountJobs.get(accountId) ?? Promise.resolve()).catch(() => {}).then(action)
    this.accountJobs.set(accountId, result); result.finally(() => { if (this.accountJobs.get(accountId) === result) this.accountJobs.delete(accountId) }).catch(() => {})
    return result
  }
  expireDirect() {
    const now = this.center.now()
    for (const session of this.center.sessions.values()) if (session.kind === 'direct' && !this.accountJobs.has(session.accountId) && !this.pendingSaves.has(session) && session.seenAt + 45000 < now) this.center.logout(session.accountId, session.sessionId)
  }
  complete(sessionId) {
    const attempt = this.attempts.get(sessionId)
    if (!attempt || this.cancelled.has(sessionId)) throw fail(409, '验证请求已失效')
    return this.accountJob(attempt.accountId, async () => {
      if (this.cancelled.has(sessionId) || this.attempts.get(sessionId) !== attempt) throw fail(409, '连接已结束')
      const old = this.center.sessions.get(attempt.accountId)
      if (attempt.authenticated) {
        if (old?.sessionId !== sessionId) throw fail(409, '该账号已在其他连接登录')
        return { state: 'authenticated', account: this.center.get(attempt.accountId), session: structuredClone(old) }
      }
      if (old && old.sessionId !== sessionId) await this.flush(old, true)
      if (this.cancelled.has(sessionId)) throw fail(409, '连接已结束')
      const result = await this.center.login(attempt.accountId, { ...attempt, replace: true })
      if (attempt.trustDevice === false) for (const request of this.center.requests.values())
        if (request.accountId === attempt.accountId && request.uuid === attempt.uuid) request.used = true
      if (this.cancelled.has(sessionId)) { this.center.logout(attempt.accountId, sessionId); throw fail(409, '连接已结束') }
      attempt.authenticated = true
      return { state: 'authenticated', account: result.account, session: result.session }
    })
  }
  async password(data) {
    const attempt = this.attempts.get(data.sessionId)
    if (!attempt) throw fail(409, '验证请求已失效')
    if (attempt.adminAllowUntil) {
      const until = attempt.adminAllowUntil
      delete attempt.adminAllowUntil
      if (until > this.center.now() && !attempt.authenticated && !this.cancelled.has(data.sessionId) && attempt.accountId) {
        attempt.trustDevice = false
        return this.complete(data.sessionId)
      }
    }
    if (!attempt.accountId) { const a = this.center.find(attempt.name); if (a) attempt.accountId = a.id }
    const a = await this.center.password(attempt.name, data.password, attempt.ip)
    if (!a || a.id !== attempt.accountId) return { state: 'verify', message: this.policy.passwordFailure }
    return this.complete(data.sessionId)
  }
  async poll(data) {
    const attempt = this.attempts.get(data.sessionId)
    if (!attempt) return { state: 'expired' }
    if (!attempt.accountId) {
      const a = this.center.find(attempt.name)
      if (!a) return { state: 'waiting' }
      attempt.accountId = a.id
      if (this.policy.loginMethod === 'qq') this.center.request(a.id, attempt.uuid, attempt.ip)
    }
    if (this.policy.loginMethod !== 'qq') return { state: 'waiting' }
    return this.center.consume(attempt.accountId, attempt.uuid) ? this.complete(data.sessionId) : { state: 'waiting' }
  }
  prepare(data) {
    const previous = this.prepares.get(data.sessionId) ?? Promise.resolve()
    const attempt = this.attempts.get(data.sessionId)
    const run = () => previous.catch(() => {}).then(() => this.prepareNow(data))
    const result = attempt?.accountId ? this.accountJob(attempt.accountId, run) : run()
    this.prepares.set(data.sessionId, result); result.finally(() => { if (this.prepares.get(data.sessionId) === result) this.prepares.delete(data.sessionId) }).catch(() => {})
    return result
  }
  async prepareNow({ sessionId, targetId, displayName, unusedFence }) {
    if (this.cancelled.has(sessionId)) throw fail(409, '连接已结束')
    const attempt = this.attempts.get(sessionId), target = this.target(targetId)
    if (!attempt?.authenticated) {
      const city = this.policy.mainCity
      if (!attempt || !city.enabled || city.virtual || city.targetId !== targetId) throw fail(403, '尚未通过中心账号验证')
      if (typeof displayName !== 'string' || displayName.length < 2 || displayName.length > 20) throw fail(400, '访客名称无效')
      const grant = { id: '', name: displayName, group: this.policy.guestGroup, sessionId, uuid: attempt.uuid, fence: 1, guest: true }
      await this.service.remote(target.serverId, '/data/dimensions/session/authorize', { grant: JSON.stringify(grant) })
      attempt.guestTargetId = targetId
      return { accountId: '', name: grant.name, fence: 1, guest: true }
    }
    const account = this.center.account(attempt.accountId), session = this.center.sessions.get(account.id)
    if (!session || session.sessionId !== sessionId) throw fail(409, '该账号已在其他连接登录')
    // Only the proxy knows whether it sent the signed HELLO to this backend.
    // A never-presented ticket cannot have created a character writer.
    if (unusedFence !== session.fence || attempt.unvisitedFence !== session.fence || this.pendingSaves.has(session)) await this.flush(session, false, !!this.service.sourceDetached?.(session))
    let revokeFence = session.fence
    try {
      if (this.cancelled.has(sessionId)) throw fail(409, '连接已结束')
      const moved = await this.center.move(account.id, sessionId, targetId, revokeFence)
      revokeFence = moved.fence
      if (this.cancelled.has(sessionId)) throw fail(409, '连接已结束')
      const archive = target.archiveGroupId ? this.center.archive(target.archiveGroupId, account.id) : null
      const snapshot = this.center.forTarget(target.serverId, account, target.backupUsers)
      if (target.sscMode && !snapshot.localId) snapshot.mappingFloor = this.center.state.mappings.reduce((n, m) => m.serverId === target.serverId ? Math.max(n, m.localId) : n, 0)
      const grant = { ...snapshot, ...(target.sscMode && { serverId: target.serverId, sscMode: target.sscMode }), sessionId, uuid: attempt.uuid, fence: moved.fence, archiveGroupId: target.archiveGroupId, archiveRevision: archive?.revision ?? 0, data: archive?.data ?? null }
      let result
      try { result = await this.service.remote(target.serverId, '/data/dimensions/session/authorize', { grant: JSON.stringify(grant) }) }
      catch (error) { throw Object.assign(new Error(error.message, { cause: error }), { routeUnavailable: true, status: error.status }) }
      await this.center.map(target.serverId, account.id, result.localId)
      if (this.cancelled.has(sessionId)) throw fail(409, '连接已结束')
      attempt.unvisitedFence = moved.fence
      return { accountId: account.id, name: account.name, fence: moved.fence }
    } catch (error) {
      // The source is already frozen even if a new maintenance lock blocked
      // move(). Revoke that writer or the unissued ticket, never a later lease.
      if (session.targetId) await this.center.move(account.id, sessionId, null, revokeFence)
      throw error
    }
  }
  async depart(sessionId) {
    const a = this.attempts.get(sessionId)
    if (a?.authenticated) await this.accountJob(a.accountId, async () => {
      const session = this.center.sessions.get(a.accountId)
      if (session?.sessionId !== sessionId) return
      try {
        const flush = () => this.flush(session, false, true)
        if (this.service.scheduleDeparture) await this.service.scheduleDeparture(flush)
        else await flush()
      }
      catch {
        let pending = this.pendingSaves.get(session)
        const target = this.service.state.config.targets.find(t => t.id === session.targetId)
        // Losing the management connection is not evidence of a successful
        // logout. Keep the lease until the source can answer a fenced retry.
        if (!pending && (target?.sscMode === 'local' || (target?.archiveGroupId && a.unvisitedFence !== session.fence))) {
          pending = { groupId: target.archiveGroupId, serverId: target.serverId, departed: true, unvisitedFence: a.unvisitedFence }
          this.pendingSaves.set(session, pending)
        }
        this.service.audit?.('archive.departFailed', { targetId: session.targetId, pending: !!pending, ...(target?.sscMode && { mode: target.sscMode, fence: session.fence }) })
        if (pending) { pending.departed = true; return }
      }
      this.center.logout(a.accountId, sessionId)
    })
    this.attempts.delete(sessionId); this.channels.release(sessionId); return {}
  }
  async dispatch(method, data = {}) {
    if (this.updating && ['begin', 'password', 'poll', 'prepare'].includes(method)) throw fail(503, '维度正在更新，请稍后重试')
    if (this.closed && method !== 'depart') throw fail(503, '维度中心正在关闭')
    if (method === 'begin') {
      if (this.cancelled.has(data.sessionId) || this.arrivals.has(data.sessionId) || this.attempts.has(data.sessionId)) throw fail(409, '连接请求已处理')
      const job = this.begin(data); this.arrivals.set(data.sessionId, job)
      try { return await job } finally { this.arrivals.delete(data.sessionId) }
    }
    if (method === 'password') return this.password(data)
    if (method === 'poll') return this.poll(data)
    if (method === 'prepare') return this.prepare(data)
    if (method === 'visit') {
      const a = this.attempts.get(data.sessionId)
      if (a?.authenticated) {
        await this.center.visit(a.accountId, data.sessionId, data.targetId)
        delete a.unvisitedFence
      }
      return {}
    }
    if (method === 'depart') {
      this.cancelled.add(data.sessionId); if (this.cancelled.size > 10000) this.cancelled.delete(this.cancelled.values().next().value)
      if (!this.attempts.get(data.sessionId)?.authenticated) {
        await this.arrivals.get(data.sessionId)?.catch(() => {})
        await this.prepares.get(data.sessionId)?.catch(() => {})
      }
      return this.depart(data.sessionId)
    }
    if (method === 'chat') return this.chat(data)
    throw fail(400, '未知维度身份请求')
  }
  async chat(data) {
    const attempt = this.attempts.get(data.sessionId)
    if (!attempt) return {}
    const session = attempt.authenticated ? this.center.sessions.get(attempt.accountId) : null
    const messages = this.channels.route({ ...data, source: session?.targetId ?? attempt.guestTargetId ?? '$mainCity', name: session ? attempt.name : data.displayName ?? attempt.name, verified: !!session && session.sessionId === data.sessionId })
    await this.deliver(messages); return {}
  }
  async deliver(messages) {
    await Promise.allSettled(messages.map(async message => {
      if (message.targetId === '$mainCity') return this.service.supervisor.rpc('chat', message)
      const t = this.target(message.targetId); return this.service.remote(t.serverId, '/data/dimensions/chat', { message: JSON.stringify(message) })
    }))
  }
  async machine(targetId, body) {
    const target = this.target(targetId)
    if (!this.policy.enabled) throw fail(409, '中心账号未启用')
    this.expireDirect()
    if (body.action === 'account-devices') {
      // The authenticated bridge selects its own server. Never use client-supplied
      // names, device values or server IDs as the source of a moderation action.
      const ids = body.localIds
      if (ids !== null && (!Array.isArray(ids) || ids.length > 1000 ||
          ids.some(id => !Number.isSafeInteger(id) || id <= 0)))
        throw fail(400, '无效的本服账号编号')
      const wanted = ids === null ? null : new Set(ids)
      const accounts = new Map(this.center.state.accounts.map(a => [a.id, a]))
      const devices = []
      for (const m of this.center.state.mappings) {
        if (m.serverId !== target.serverId || (wanted && !wanted.has(m.localId))) continue
        const a = accounts.get(m.accountId)
        if (!a) continue
        devices.push({ localId: m.localId, name: a.name,
          uuids: [...new Set(a.uuids.map(u => accountUuid(u.value)).filter(Boolean))] })
      }
      return { devices }
    }
    if (body.action === 'snapshot') {
      if (Array.isArray(body.sessions) && body.sessions.length <= 255) for (const live of body.sessions) {
        const session = this.center.sessions.get(live.accountId)
        if (session?.kind === 'direct' && session.targetId === targetId && session.sessionId === live.sessionId && session.fence === live.fence) session.seenAt = this.center.now()
      }
      return { ...this.center.snapshot(target.serverId, target.backupUsers), directSessions: [...this.center.sessions.values()].filter(s => s.targetId === targetId && s.kind === 'direct').map(s => ({ sessionId: s.sessionId, fence: s.fence })), characters: target.archiveGroupId ? this.center.state.archiveRows.filter(r => r.groupId === target.archiveGroupId && r.data).map(r => ({ accountId: r.accountId, deathsPVE: r.data.deathsPVE ?? 0, questsCompleted: r.data.questsCompleted ?? 0 })) : [] }
    }
    if (body.action === 'archive-read') {
      if (!target.archiveGroupId) throw fail(400, '该服未加入中心存档')
      this.center.account(body.accountId)
      return this.center.archive(target.archiveGroupId, body.accountId)
    }
    if (body.action === 'map') return this.center.map(target.serverId, body.accountId, body.localId)
    if (body.action === 'archive') {
      if (!target.archiveGroupId) throw fail(400, '该服未加入中心存档')
      const session = this.center.sessions.get(body.accountId)
      if (session?.targetId !== targetId) throw fail(409, '此服不再持有角色写入权')
      return this.center.saveArchive(target.archiveGroupId, body.accountId, body, target)
    }
    if (body.action === 'direct') {
      if (this.updating) throw fail(503, '维度正在更新，请稍后重试')
      if (!target.allowDirect || !target.backupUsers) throw fail(403, '此服不允许跳过维度直连')
      return this.accountJob(body.accountId, async () => {
        this.expireDirect()
        const account = this.center.account(body.accountId), old = this.center.sessions.get(account.id)
        assertPlayerName(account.name, fail)
        if (!(body.authMode === 'uuid' && this.center.trusted(account.name, body.uuid)) && !(body.authMode === 'password' && account.passwordHash && body.credentialProof === account.passwordHash)) throw fail(403, '本地凭据已过期，请同步中心账号后重新登录')
        if (old && old.sessionId !== body.sessionId) await this.flush(old, true)
        const login = await this.center.login(account.id, { sessionId: body.sessionId, uuid: body.uuid, ip: body.ip, targetId, kind: 'direct', replace: true })
        return { ...login, archive: target.archiveGroupId ? this.center.archive(target.archiveGroupId, account.id) : null }
      })
    }
    if (body.action === 'logout') return this.accountJob(body.accountId, async () => {
      const s = this.center.sessions.get(body.accountId)
      if (s?.kind === 'direct' && s.targetId === targetId && s.sessionId === body.sessionId) {
        if (body.fence !== undefined && body.fence !== s.fence) throw fail(409, '直连会话已变化')
        if (this.pendingSaves.has(s)) await this.flush(s)
        if (this.center.unsaved.has(body.accountId)) await this.center.retryArchive(body.accountId)
        if (body.data !== undefined) {
          if (!target.archiveGroupId || body.fence !== s.fence) throw fail(409, '共享角色写入权已变化')
          const current = this.center.archive(target.archiveGroupId, body.accountId)
          // The last save may have succeeded with a lost HTTP response.
          // Never rebase a delayed departure onto a newer revision.
          if (current.revision !== body.revision + 1 || !isDeepStrictEqual(current.data, body.data))
            await this.center.saveArchive(target.archiveGroupId, body.accountId, body, target)
        }
        this.center.logout(body.accountId, body.sessionId)
      }
      return {}
    })
    if (body.action === 'chat') {
      const session = this.center.sessions.get(body.accountId)
      if (!session || session.targetId !== targetId || session.sessionId !== body.sessionId) throw fail(403, '聊天会话无效')
      await this.deliver(this.channels.route({ id: body.id, source: targetId, name: this.center.account(body.accountId).name, text: body.text })); return {}
    }
    throw fail(400, '未知子服请求')
  }
  async notifyConfirmation(request) {
    if (this.policy.loginMethod !== 'qq') return
    const qq = this.ctx.get?.('qqBind'), account = this.center.account(request.accountId)
    // The QQ service owns platform delivery and authenticates callback identities.
    if (qq?.notifyDimensionLogin) await qq.notifyDimensionLogin({ ...request, name: account.name, owners: account.owners, groups: this.policy.notificationGroups })
  }
  async close() {
    this.closed = true
    for (const id of [...this.attempts.keys(), ...this.arrivals.keys()]) this.cancelled.add(id)
    await Promise.allSettled([...this.prepares.values(), ...this.accountJobs.values(), ...this.arrivals.values()])
    this.imports.clear(); this.attempts.clear(); await this.center.close()
  }
}

export function mountCenterTransport(ctx, coordinator) {
  const machine = Object.assign((req, res, next) => {
    const target = coordinator.service.state.config.targets.find(t => t.id === req.params.targetId && t.enabled)
    const expected = target && coordinator.service.state.keys[target.id], actual = req.headers.authorization?.replace(/^Bearer /, '')
    if (!expected || typeof actual !== 'string' || Buffer.byteLength(actual) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) return res.status(401).json({ error: 'Invalid dimension secret' })
    res.setHeader('Cache-Control', 'no-store'); next()
  }, { [Symbol.for('tsweb.access.machine')]: 'dimension-secret' })
  const app = ctx.webServer.app
  app.post('/tsweb/dimensions/:targetId', machine, async (req, res) => {
    try { coordinator.service.active(); res.json(await coordinator.machine(req.params.targetId, req.body)) }
    catch (error) { res.status(error.status || 503).json({ error: error.message }) }
  })
  return () => { const stack = app.router?.stack || app._router?.stack; if (stack) for (let i = stack.length - 1; i >= 0; i--) if (stack[i].route?.stack?.some(layer => layer.handle === machine)) stack.splice(i, 1) }
}
