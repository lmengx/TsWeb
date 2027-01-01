import fs from 'node:fs/promises'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { protectArchives } from './automation-archives.js'
import { isDeepStrictEqual } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { fail } from './config.js'
import { nameRejection, displayName, assertPlayerName } from './name-policy.js'
import { accountUuid } from './uuid.js'

// Account identity follows the original TShock name exactly, including case and width.
const keyOf = name => String(name)
const legacyHandshake = value => typeof value === 'string' && value.startsWith('bunnyloader-sync:') && value.length <= 65535
const own = (object, key) => Object.hasOwn(object, key) ? object[key] : undefined
// Keep the storage schema compatible with historical accounts. Admission uses
// the stricter policy, so an upgrade can load old data and an admin can rename it.
const validStoredName = name => typeof name === 'string' && name.length >= 1 && name.length <= 20 && name === name.trim() && !/[\x00-\x1f\x7f]/u.test(name)
const hashPattern = /^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/
const clone = value => structuredClone(value)
export const ownerKey = owner => {
  if (owner?.provider === 'onebot' && /^\d{5,20}$/.test(owner.subject ?? '')) return `onebot:${owner.subject}`
  if (['official', 'qq-official'].includes(owner?.provider) && typeof owner.appId === 'string' && owner.appId.length > 0 && owner.appId.length <= 100 && typeof owner.subject === 'string' && owner.subject.length > 0 && owner.subject.length <= 200) return `official:${owner.appId}:${owner.subject}`
  throw fail(400, 'QQ 身份无效；官方身份必须包含应用标识')
}
const cleanAccount = account => {
  const { passwordHash, legacyUuid, ...safe } = clone(account)
  return { ...safe, hasPassword: !!passwordHash }
}

// Credentials, stable identity mappings and archive revisions are committed in one
// atomic document. A failed write never mutates the live state. All mutation paths
// share one queue, including imports, UUID enrollment and archive lease changes.
export class DimensionCenter extends EventEmitter {
  constructor(directory, { now = Date.now, policy = () => ({ uuidLimit: 1 }) } = {}) {
    super(); this.file = path.join(directory, 'accounts.json'); this.now = now; this.policy = policy
    this.state = { schema: 1, revision: 0, accounts: [], mappings: [], archiveRows: [], fences: {} }
    this.unsaved = new Map()
    this.journalDir = path.join(directory, 'pending-archives')
    this.queue = Promise.resolve(); this.sessions = new Map(); this.requests = new Map(); this.failures = new Map(); this.closed = false
  }
  async init(checkSource) {
    try {
      const state = this.storage ? await this.storage.read() : JSON.parse(await fs.readFile(this.file, 'utf8'))
      if (state.schema !== 1 || !Number.isSafeInteger(state.revision) || state.revision < 0 || !Array.isArray(state.accounts) || !Array.isArray(state.mappings) || !Array.isArray(state.archiveRows) || !state.fences || Array.isArray(state.fences)) throw new Error('中心数据结构无效')
      const names = new Set(), ids = new Set(), local = new Set(), mapped = new Set()
      for (const a of state.accounts) {
        if (!validStoredName(a.name) || typeof a.id !== 'string' || ids.has(a.id) || names.has(keyOf(a.name)) || (a.passwordHash !== null && !hashPattern.test(a.passwordHash)) || !Array.isArray(a.uuids) || !Array.isArray(a.owners)) throw new Error('账号记录损坏或重复')
        if (!a.id || a.id.length > 64 || typeof a.group !== 'string' || !a.group.trim() || a.group.length > 100 || !Number.isFinite(a.registeredAt) || a.lastAccessedAt !== null && !Number.isFinite(a.lastAccessedAt) || !Array.isArray(a.knownIPs) || a.knownIPs.some(ip => typeof ip !== 'string' || ip.length > 45)) throw new Error('账号元数据损坏')
        if (a.uuids.some(u => typeof u?.value !== 'string' || !u.value || u.value.length > 128 || legacyHandshake(u.value) || !Number.isFinite(u.enrolledAt)) || new Set(a.uuids.map(u => u.value)).size !== a.uuids.length || new Set(a.owners.map(ownerKey)).size !== a.owners.length) throw new Error('账号 UUID 或 QQ 关联损坏')
        if (a.legacyUuid !== undefined && !legacyHandshake(a.legacyUuid)) throw new Error('历史 UUID 异常记录损坏')
        ids.add(a.id); names.add(keyOf(a.name))
      }
      for (const m of state.mappings) {
        const a = `${m.serverId}:${m.accountId}`, b = `${m.serverId}:${m.localId}`
        if (!ids.has(m.accountId) || !Number.isSafeInteger(m.localId) || m.localId < 1 || local.has(b) || mapped.has(a)) throw new Error('本地身份映射冲突')
        local.add(b); mapped.add(a)
      }
      const archives = new Set()
      for (const row of state.archiveRows) {
        const key = `${row.groupId}:${row.accountId}`
        if (typeof row.groupId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(row.groupId) || !ids.has(row.accountId) || !Number.isSafeInteger(row.revision) || row.revision < 1 || !row.data || typeof row.data !== 'object' || Array.isArray(row.data) || archives.has(key)) throw new Error('共享存档记录损坏或重复')
        archives.add(key)
      }
      for (const [id, fence] of Object.entries(state.fences)) if (!ids.has(id) || !Number.isSafeInteger(fence) || fence < 1) throw new Error('会话写入代次损坏')
      this.state = state
    } catch (error) { if (error.code !== 'ENOENT') throw fail(500, '维度中心数据无法读取，已保留原文件：' + error.message) }
    await this.recoverArchives(checkSource)
  }
  serial(action) {
    const result = this.queue.then(async () => { if (this.closed) throw fail(503, '维度中心已关闭'); return action() })
    this.queue = result.catch(() => {}); return result
  }
  // Archive payloads are immutable. Only clone the row envelopes when
  // the standalone store is enabled. Replace the payload on every write.
  nextState() {
    if (!this.storage) return clone(this.state)
    const { archiveRows, ...rest } = this.state
    return { ...clone(rest), archiveRows: archiveRows.map(row => ({ ...row })) }
  }
  async commit(next, automationId) {
    protectArchives(this.state, next, automationId)
    next.revision = this.state.revision + 1
    if (this.storage) await this.storage.commit(this.state, next)
    else await this.atomicWrite(this.file, next)
    this.state = next
    this.emit('changed', { revision: next.revision })
  }
  async atomicWrite(destination, value) {
    await fs.mkdir(path.dirname(destination), { recursive: true })
    const temporary = destination + '.' + randomUUID() + '.tmp'
    try {
      const file = await fs.open(temporary, 'wx', 0o600)
      try { await file.writeFile(JSON.stringify(value)); await file.sync() } finally { await file.close() }
      await fs.rename(temporary, destination)
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {})
      throw error
    }
  }
  find(name, state = this.state) { return state.accounts.find(a => keyOf(a.name) === keyOf(name)) }
  account(id, state = this.state) { const a = state.accounts.find(a => a.id === id); if (!a) throw fail(404, '中心账号不存在'); return a }
  list(query = '') { return this.state.accounts.filter(a => !query || keyOf(a.name).includes(keyOf(query))).map(cleanAccount) }
  get(id) { return cleanAccount(this.account(id)) }
  async create({ name, group = 'default', owner, password }) {
    assertPlayerName(name, fail)
    if (typeof group !== 'string' || !group.trim() || group.length > 100) throw fail(400, '权限组无效')
    if (password !== undefined && (typeof password !== 'string' || password.length < 6 || Buffer.byteLength(password) > 72)) throw fail(400, '密码至少 6 个字符，UTF-8 长度不能超过 72 字节')
    const passwordHash = password === undefined ? null : await bcrypt.hash(password, 12)
    const identity = owner ? ownerKey(owner) : null
    return this.serial(async () => {
      if (this.find(name)) throw fail(409, '玩家名已被占用')
      const next = this.nextState(), at = this.now()
      const account = { id: randomUUID(), name, passwordHash, group, uuids: [], registeredAt: at, lastAccessedAt: null, knownIPs: [], owners: identity ? [clone(owner)] : [], lastTargetId: null }
      next.accounts.push(account); await this.commit(next); return cleanAccount(account)
    })
  }
  async update(id, { name, group, password, owner }, { ownerRequired = false } = {}) {
    if (name !== undefined) assertPlayerName(name, fail)
    if (group !== undefined && (typeof group !== 'string' || !group.trim() || group.length > 100)) throw fail(400, '权限组无效')
    if (password !== undefined && (typeof password !== 'string' || password.length < 6 || Buffer.byteLength(password) > 72)) throw fail(400, '密码至少 6 个字符，UTF-8 长度不能超过 72 字节')
    const passwordHash = password === undefined ? undefined : await bcrypt.hash(password, 12)
    const identity = owner ? ownerKey(owner) : null
    return this.serial(async () => {
      const next = this.nextState(), a = this.account(id, next)
      if (ownerRequired && (!identity || !a.owners.some(o => ownerKey(o) === identity))) throw fail(403, '只能修改已绑定自己的账号')
      if (name !== undefined) { const conflict = this.find(name, next); if (conflict && conflict.id !== id) throw fail(409, '玩家名已被占用'); a.name = name }
      if (group !== undefined) a.group = group
      if (passwordHash !== undefined) a.passwordHash = passwordHash
      await this.commit(next); return cleanAccount(a)
    })
  }
  async bind(id, owner) {
    const identity = ownerKey(owner)
    return this.serial(async () => {
      const next = this.nextState(), a = this.account(id, next)
      if (a.owners.length && !a.owners.some(o => ownerKey(o) === identity)) throw fail(409, '该账号已被其他 QQ 身份绑定')
      if (!a.owners.some(o => ownerKey(o) === identity)) a.owners.push(clone(owner))
      await this.commit(next); return cleanAccount(a)
    })
  }
  async map(serverId, accountId, localId) {
    if (typeof serverId !== 'string' || !serverId || !Number.isSafeInteger(localId) || localId < 1) throw fail(400, '本地身份映射无效')
    return this.serial(async () => {
      this.account(accountId)
      const current = this.state.mappings.find(m => m.serverId === serverId && m.accountId === accountId)
      if (current) { if (current.localId !== localId) throw fail(409, '已有本地 ID 不可替换，以免房屋所有权改变'); return clone(current) }
      if (this.state.mappings.some(m => m.serverId === serverId && m.localId === localId)) throw fail(409, '本地 ID 已映射到另一个中心账号')
      const next = this.nextState(), mapping = { serverId, accountId, localId }; next.mappings.push(mapping)
      await this.commit(next); return clone(mapping)
    })
  }
  projection(a, localId, credentials) {
    return { id: a.id, name: a.name, group: a.group, localId: localId ?? null,
      registeredAt: a.registeredAt, lastAccessedAt: a.lastAccessedAt, knownIPs: [...a.knownIPs],
      ...(credentials ? { passwordHash: a.passwordHash, uuids: a.uuids.map(u => accountUuid(u.value)) } : {}) }
  }
  forTarget(serverId, account, credentials = false) {
    const row = this.state.mappings.find(m => m.serverId === serverId && m.accountId === account.id)
    return this.projection(account, row?.localId, credentials)
  }
  snapshot(serverId, credentials = false) {
    const ids = new Map(this.state.mappings.filter(m => m.serverId === serverId).map(m => [m.accountId, m.localId]))
    return { revision: this.state.revision, accounts: this.state.accounts.map(a => this.projection(a, ids.get(a.id), credentials)) }
  }
  normalizeImport(row) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw fail(400, '导入账号记录无效')
    const name = row.name ?? row.Username, group = row.group ?? row.Usergroup ?? 'default', passwordHash = row.passwordHash ?? row.Password ?? null
    const reason = nameRejection(name)
    if (reason) return { name: typeof name === 'string' ? name : '', displayName: displayName(name), localId: row.localId ?? row.ID ?? null, rejected: true, reason: '用户名被拒绝：' + reason }
    if (typeof group !== 'string' || !group.trim() || group.length > 100 || (passwordHash && !hashPattern.test(passwordHash))) throw fail(400, '导入账号权限组或密码哈希无效：' + name)
    let ips = row.knownIPs ?? row.KnownIPs ?? []
    if (typeof ips === 'string') { try { ips = JSON.parse(ips || '[]') } catch { throw fail(400, '已知 IP 数据无效：' + name) } }
    if (!Array.isArray(ips) || ips.some(ip => typeof ip !== 'string' || ip.length > 45)) throw fail(400, '已知 IP 数据无效：' + name)
    const at = value => { if (value === null || value === undefined || value === '') return null; const result = typeof value === 'number' ? value : Date.parse(typeof value === 'string' && /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?$/.test(value) ? value.replace(' ', 'T') + 'Z' : value); if (!Number.isFinite(result) || result < -62135596800000 || result > 253402300799999) throw fail(400, '日期数据无效：' + name); return result }
    const registeredAt = at(row.registeredAt ?? row.Registered) ?? this.now(), lastAccessedAt = at(row.lastAccessedAt ?? row.LastAccessed)
    const originalUuid = row.uuid ?? row.UUID ?? '', legacyUuid = legacyHandshake(originalUuid) ? originalUuid : undefined
    const uuid = legacyUuid ? '' : accountUuid(originalUuid)
    if (typeof uuid !== 'string' || uuid.length > 128) throw fail(400, 'UUID 数据无效：' + name)
    const localId = Number(row.localId ?? row.ID)
    if (!Number.isSafeInteger(localId) || localId < 1) throw fail(400, '原服账号 ID 无效')
    const owners = row.owners ?? []
    if (!Array.isArray(owners) || owners.length > 10) throw fail(400, '来源 QQ 关联无效')
    const distinct = new Map(owners.map(owner => [ownerKey(owner), clone(owner)]))
    return { name, group, passwordHash: passwordHash || null, uuids: uuid ? [{ value: uuid, enrolledAt: lastAccessedAt ?? registeredAt }] : [], ...(legacyUuid ? { legacyUuid } : {}), registeredAt, lastAccessedAt, knownIPs: [...new Set(ips)], localId, owners: [...distinct.values()] }
  }
  previewImport(rows) {
    if (!Array.isArray(rows) || rows.length > 100000) throw fail(400, '导入数据无效或超过十万条')
    const seen = new Set()
    return rows.map(row => { const a = this.normalizeImport(row); if (a.rejected) return a; if (seen.has(keyOf(a.name))) throw fail(409, '来源中存在重复账号名'); seen.add(keyOf(a.name)); const current = this.find(a.name); return { name: a.name, localId: a.localId, conflict: !!current, accountId: current?.id ?? null, group: a.group, ...(a.legacyUuid ? { warning: 'uuid-anomaly' } : {}) } })
  }
  async import(serverId, rows, { mode = 'skip', choices = {}, uuidChoices = {}, expectedRevision } = {}) {
    if (!['skip', 'replace', 'select', 'mapping'].includes(mode)) throw fail(400, '请选择替换、跳过、逐个选择或仅导入身份映射')
    if (!uuidChoices || typeof uuidChoices !== 'object' || Array.isArray(uuidChoices)) throw fail(400, 'UUID 异常账号的导入选择无效')
    this.previewImport(rows)
    return this.serial(async () => {
      if (expectedRevision !== undefined && expectedRevision !== this.state.revision) throw fail(409, '中心账号已更新，请重新预览导入')
      const next = this.nextState(), results = []
      for (const row of rows) {
        const source = this.normalizeImport(row)
        if (source.rejected) { results.push({ ...source, result: 'rejected' }); continue }
        if (source.legacyUuid) {
          const decision = own(uuidChoices, source.name)
          if (decision !== undefined && !['import', 'skip'].includes(decision)) throw fail(400, '请选择是否导入 UUID 异常账号：' + source.name)
          // An explicit opt-in is independent of conflict handling, including mapping-only imports.
          if (decision !== 'import') { results.push({ name: source.name, localId: source.localId, result: 'uuid-skipped', reason: 'UUID 异常，疑似使用修改工具；未选择导入' }); continue }
        }
        const localId = source.localId; delete source.localId
        let a = this.find(source.name, next)
        const choice = mode === 'select' ? own(choices, source.name) : mode
        if (!['skip', 'replace', 'mapping'].includes(choice)) throw fail(400, '请为每个账号选择处理方式：' + source.name)
        if (choice === 'mapping' && !a) { results.push({ name: source.name, result: 'missing' }); continue }
        if (!a) { a = { id: randomUUID(), ...source, lastTargetId: null }; next.accounts.push(a) }
        else if (choice === 'replace') { const owners = a.owners; Object.assign(a, source, { owners }); if (!source.legacyUuid) delete a.legacyUuid; } // Keep central ID, QQ bindings and last-world selection.
        const mapped = next.mappings.find(m => m.serverId === serverId && m.accountId === a.id)
        if (mapped && mapped.localId !== localId) throw fail(409, '来源 ID 与已保存映射冲突：' + source.name)
        if (next.mappings.some(m => m.serverId === serverId && m.localId === localId && m.accountId !== a.id)) throw fail(409, '来源本地 ID 冲突：' + source.name)
        if (!mapped) next.mappings.push({ serverId, accountId: a.id, localId })
        results.push({ name: source.name, result: choice, accountId: a.id })
      }
      const rejected = results.filter(r => r.result === 'rejected').length
      const uuidSkipped = results.filter(r => r.result === 'uuid-skipped').length
      if (results.some(r => r.accountId)) await this.commit(next)
      return { revision: this.state.revision, results, rejected, uuidSkipped, processed: results.length - rejected - uuidSkipped }
    })
  }
  trusted(name, uuid) { const a = this.find(name); return !nameRejection(name) && !!a && !!uuid && a.uuids.some(u => accountUuid(u.value) === accountUuid(uuid)) }
  async password(name, password, source = '') {
    assertPlayerName(name, fail)
    const rateKey = keyOf(name) + ':' + source, now = this.now(), limit = this.failures.get(rateKey)
    if (limit?.until > now && limit.count >= 5) throw fail(429, '登录尝试过多，请一分钟后重试')
    const a = this.find(name), hash = a?.passwordHash
    const ok = typeof password === 'string' && Buffer.byteLength(password) <= 72 && hash && await bcrypt.compare(password, hash.replace(/^\$2y\$/, '$2b$'))
    if (!ok) { this.failures.set(rateKey, { count: limit?.until > now ? limit.count + 1 : 1, until: now + 60000 }); if (this.failures.size > 10000) this.failures.delete(this.failures.keys().next().value); return null }
    this.failures.delete(rateKey); return cleanAccount(a)
  }
  async login(accountId, { sessionId, uuid, ip, targetId = null, kind = 'proxy', replace = false, trustDevice = true }) {
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 128 || typeof uuid !== 'string' || !uuid || uuid.length > 128 || legacyHandshake(uuid) || typeof ip !== 'string' || ip.length > 45) throw fail(400, '登录会话参数无效')
    uuid = accountUuid(uuid)
    return this.serial(async () => {
      this.checkMaintenance(targetId)
      assertPlayerName(this.account(accountId).name, fail)
      const old = this.sessions.get(accountId)
      if (this.unsaved.has(accountId)) throw fail(503, '共享角色尚未保存，暂时不能重登')
      if (old && old.sessionId !== sessionId && !replace) return { duplicate: true }
      const next = this.nextState(), a = this.account(accountId, next), at = this.now()
      const limit = this.policy().uuidLimit ?? 1
      // Old versions enrolled raw GUIDs after password login. Coalesce the same
      // device without consuming another UUID slot or changing its first date.
      const devices = new Map()
      for (const u of a.uuids) {
        const value = accountUuid(u.value), previous = devices.get(value)
        if (!previous || u.enrolledAt < previous.enrolledAt) devices.set(value, { ...u, value })
      }
      if (trustDevice) {
        a.uuids = [...devices.values()]
        if (!a.uuids.some(u => u.value === uuid)) a.uuids.push({ value: uuid, enrolledAt: at })
        a.uuids.sort((a, b) => a.enrolledAt - b.enrolledAt)
        while (a.uuids.length > limit) a.uuids.shift()
      }
      a.lastAccessedAt = at; if (ip && !a.knownIPs.includes(ip)) a.knownIPs.push(ip)
      // A session fence invalidates old archive writers before a replacement can restore.
      const fence = old?.sessionId === sessionId ? old.fence : (own(next.fences, accountId) ?? 0) + 1
      Object.defineProperty(next.fences, accountId, { value: fence, enumerable: true, configurable: true, writable: true })
      await this.commit(next)
      const session = { accountId, sessionId, targetId, kind, fence, seenAt: at }
      this.sessions.set(accountId, session)
      if (old && old.sessionId !== sessionId) this.emit('replaced', clone(old))
      return { account: cleanAccount(a), session: clone(session), replaced: old && old.sessionId !== sessionId ? clone(old) : null }
    })
  }
  async visit(accountId, sessionId, targetId) {
    return this.serial(async () => {
      this.checkMaintenance(targetId)
      const s = this.sessions.get(accountId); if (!s || s.sessionId !== sessionId || s.targetId !== targetId) throw fail(409, '登录会话或所在世界已失效')
      const next = this.nextState(); this.account(accountId, next).lastTargetId = targetId
      await this.commit(next); s.targetId = targetId; s.seenAt = this.now()
    })
  }
  async move(accountId, sessionId, targetId, expectedFence) {
    return this.serial(async () => {
      this.checkMaintenance(targetId)
      const session = this.sessions.get(accountId)
      if (!session || session.sessionId !== sessionId || (expectedFence !== undefined && session.fence !== expectedFence)) throw fail(409, '登录会话已失效')
      if (this.unsaved.has(accountId)) throw fail(503, '共享角色尚未保存，暂时不能切服')
      const next = this.nextState(), fence = (own(next.fences, accountId) ?? 0) + 1
      Object.defineProperty(next.fences, accountId, { value: fence, enumerable: true, configurable: true, writable: true })
      await this.commit(next); Object.assign(session, { targetId, fence, seenAt: this.now() }); return clone(session)
    })
  }
  logout(accountId, sessionId) { if (!this.unsaved.has(accountId) && this.sessions.get(accountId)?.sessionId === sessionId) this.sessions.delete(accountId) }
  request(accountId, uuid, ip) {
    this.account(accountId)
    if (!uuid || typeof uuid !== 'string' || uuid.length > 128 || legacyHandshake(uuid)) throw fail(400, 'UUID 无效')
    uuid = accountUuid(uuid)
    for (const [id, r] of this.requests) if (r.expiresAt <= this.now() || r.used) this.requests.delete(id)
    const existing = [...this.requests.values()].find(r => r.accountId === accountId && r.uuid === uuid)
    if (existing) return clone(existing)
    if (this.requests.size >= 1000) throw fail(429, '待确认请求过多，请稍后重试')
    const r = { id: randomUUID(), accountId, uuid, ip, approved: false, used: false, createdAt: this.now(), expiresAt: this.now() + 300000 }
    this.requests.set(r.id, r); this.emit('confirmation', clone(r)); return clone(r)
  }
  pending(owner) { const identity = ownerKey(owner); return [...this.requests.values()].filter(r => !r.used && !r.approved && r.expiresAt > this.now() && this.account(r.accountId).owners.some(o => ownerKey(o) === identity)).map(r => ({ id: r.id, name: this.account(r.accountId).name, ip: r.ip, expiresAt: r.expiresAt })) }
  confirm(id, owner) {
    const r = this.requests.get(id), identity = ownerKey(owner)
    if (!r || r.used || r.approved || r.expiresAt <= this.now()) throw fail(409, '请求已确认、已使用或已过期')
    if (!this.account(r.accountId).owners.some(o => ownerKey(o) === identity)) throw fail(403, '只能确认自己绑定账号的登录请求')
    r.approved = true; this.emit('approved', { id, accountId: r.accountId }); return { confirmed: true }
  }
  consume(accountId, uuid) {
    uuid = accountUuid(uuid)
    const r = [...this.requests.values()].find(r => r.accountId === accountId && r.uuid === uuid && r.approved && !r.used && r.expiresAt > this.now())
    if (!r) return false; r.used = true; return true
  }
  archive(groupId, accountId) { const row = this.state.archiveRows.find(r => r.groupId === groupId && r.accountId === accountId); return row ? clone(row) : { groupId, accountId, revision: 0, data: null } }
  validateArchive(groupId, data) {
    if (typeof groupId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(groupId) || !data || typeof data !== 'object' || Array.isArray(data) || Buffer.byteLength(JSON.stringify(data)) > 262144) throw fail(400, '角色存档数据无效或过大')
  }
  journalName(accountId) { return createHash('sha256').update(accountId).digest('hex') + '.json' }
  async recoverArchives(checkSource) {
    let files
    try { files = await fs.readdir(this.journalDir) }
    catch (error) { if (error.code === 'ENOENT') return; throw error }
    for (const name of files.filter(name => name.endsWith('.json'))) {
      const file = path.join(this.journalDir, name)
      const row = JSON.parse(await fs.readFile(file, 'utf8'))
      const { accountId, groupId, fence, revision, sessionId, data } = row
      if (row.schema !== 1 || typeof accountId !== 'string' || name !== this.journalName(accountId) ||
          typeof sessionId !== 'string' || !sessionId || !Number.isSafeInteger(fence) || fence < 1 ||
          !Number.isSafeInteger(revision) || revision < 0) throw fail(500, '待恢复角色记录损坏，已停止载入')
      this.account(accountId)
      this.validateArchive(groupId, data)
      const current = this.archive(groupId, accountId)
      // Crash after the atomic rename but before journal removal.
      if (current.revision === revision + 1 && isDeepStrictEqual(current.data, data)) {
        await fs.rm(file, { force: true })
        continue
      }
      if (current.revision !== revision || own(this.state.fences, accountId) !== fence || (checkSource && !checkSource(row)))
        throw fail(409, '待恢复角色的会话、来源或存档版本已变化，请核对 pending-archives，未覆盖现有角色')
      await this.commitArchive(row)
    }
  }
  async commitArchive(write) {
    const { groupId, accountId, revision, data } = write
    const next = this.nextState(), old = next.archiveRows.find(r => r.groupId === groupId && r.accountId === accountId)
    if ((old?.revision ?? 0) !== revision) throw fail(409, '存档已更新，请重新读取')
    const row = { groupId, accountId, revision: revision + 1, data: clone(data), updatedAt: this.now() }
    if (old) Object.assign(old, row); else next.archiveRows.push(row)
    protectArchives(this.state, next)
    const file = path.join(this.journalDir, this.journalName(accountId))
    this.unsaved.set(accountId, write)
    await this.atomicWrite(file, write)
    await this.commit(next)
    this.unsaved.delete(accountId)
    await (this.storage?.removeJournal ? this.storage.removeJournal(file) : fs.rm(file, { force: true })).catch(() => console.warn('[dimensions] 已提交角色的待恢复文件未清理'))
    return clone(row)
  }
  async saveArchive(groupId, accountId, { sessionId, fence, revision, data }, source) {
    this.validateArchive(groupId, data)
    return this.serial(async () => {
      const session = this.sessions.get(accountId)
      if (!session || session.sessionId !== sessionId || session.fence !== fence || (source && session.targetId !== source.id))
        throw fail(409, '旧会话禁止写入中心存档')
      const write = { schema: 1, groupId, accountId, sessionId, fence, revision, data: clone(data), targetId: session.targetId, serverId: source?.serverId }
      const pending = this.unsaved.get(accountId)
      if (pending && !isDeepStrictEqual(pending, write)) throw fail(503, '上一次角色写入尚未完成')
      return this.commitArchive(write)
    })
  }
  retryArchive(accountId) {
    return this.serial(async () => {
      const pending = this.unsaved.get(accountId)
      if (!pending) return
      const session = this.sessions.get(accountId)
      if (!session || session.sessionId !== pending.sessionId || session.fence !== pending.fence || session.targetId !== pending.targetId)
        throw fail(409, '待恢复角色写入权已变化')
      return this.commitArchive(pending)
    })
  }
  checkMaintenance(targetId) {
    if (targetId && Object.values(this.state.automationLocks || {}).some(lock => lock.targets.includes(targetId))) throw fail(409, '该世界正在开档维护')
  }
  async close() { await this.queue; this.closed = true; this.sessions.clear(); this.requests.clear(); this.removeAllListeners() }
}
