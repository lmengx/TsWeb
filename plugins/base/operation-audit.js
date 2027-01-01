import { createAuditService, cleanChanges, isProtectionEdit, evidenceLabels, operationStats } from './audit-events.js'
import { createReadStream } from 'node:fs'
import { appendFile, lstat, mkdir, readdir, readFile, rename } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { auditActionId, auditCategory, auditFields, categoryOrder, describeAudit } from './audit-actions.js'

const hiddenKey = /password|passwd|passphrase|token|secret|authorization|cookie|credential|(?:api|private|server)[_-]?key|hash|rawcmd|command|payload|^body$|^config$|^snapshot$|^(?:old|new|owner|bot|previous|from|to|proposer)?qq(?:id|number)?$|^openid$|^unionid$/i
const logName = /^(?:audit\.jsonl(?:\.\d+)?|audit-\d{4}-\d{2}-\d{2}(?:\.\d+)?\.jsonl)$/
const legacyMutations = /\/(?:kick|ban|unban|clearcharacter|password|group|rename|uuid|delete|import-from-server)(?:\/|$)/
const failure = message => Object.assign(new Error(message), { status: 400 })

// Existing plugin/legacy records can predate current credential hygiene. Redact on read too.
export function redactAudit(value, depth = 0) {
  if (depth > 8) return '[内容过深]'
  if (typeof value === 'string') return value.slice(0, 4000)
    .replace(/\bBearer\s+[^\s"'<>]+/gi, 'Bearer [已隐藏]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[已隐藏]@')
    .replace(/((?:password|passwd|token|secret|api[_-]?key)\s*[=:]\s*)[^\s&,;"']+/gi, '$1[已隐藏]')
  if (Array.isArray(value)) return value.slice(0, 100).map(item => redactAudit(item, depth + 1))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 100)
    .map(([key, item]) => [key, hiddenKey.test(key) ? '[已隐藏]' : redactAudit(item, depth + 1)]))
  return value
}

function options(raw = {}) {
  const text = name => {
    if (raw[name] === undefined || raw[name] === '') return ''
    if (typeof raw[name] !== 'string' || raw[name].length > 200) throw failure('筛选参数无效：' + name)
    return raw[name].trim()
  }
  const integer = (name, fallback, max) => {
    const value = text(name)
    if (!value) return fallback
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) throw failure('分页参数无效：' + name)
    return Number(value)
  }
  const date = name => {
    const value = text(name)
    if (!value) return null
    const timestamp = Date.parse(value)
    if (!Number.isFinite(timestamp)) throw failure('时间参数无效：' + name)
    return timestamp
  }
  const result = { page: integer('page', 1, 1000), pageSize: integer('pageSize', 50, 100),
    source: text('source'), event: text('event'), category: text('category'), action: text('action'), actor: text('actor'), serverId: text('serverId'),
    change: text('change'), level: text('level'), q: text('q').toLowerCase(), from: date('timeFrom'), to: date('timeTo') }
  if (result.from !== null && result.to !== null && result.from > result.to) throw failure('开始时间不能晚于结束时间')
  if (result.level && !['info', 'warn', 'error', 'alerts'].includes(result.level)) throw failure('无效的审计级别')
  if (result.change && !['changed', 'pending', 'partial', 'failed', 'missing'].includes(result.change)) throw failure('无效的变更筛选')
  return result
}

function normalize(raw, source, id) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = redactAudit(raw)
  // Only explicitly selected, scalar changes bypass the normal array cap.
  if (source === 'panel' && raw.schema === 2 && isProtectionEdit(raw.event) && Array.isArray(raw.changes))
    value.changes = raw.changes.map(change => redactAudit(change, 2))
  if (source === 'vote' && ['vote.cast', 'vote.propose'].includes(value.action)) value.actor = '参与者'
  // Older plugins own their state/changes keys. They are not v2 receipts.
  if (value.schema !== 2) {
    if (value.state !== undefined) value.legacyState = value.state
    if (value.changes !== undefined) value.legacyChanges = Array.isArray(value.changes)
      ? value.changes.map(c => c?.field && c?.label ? cleanChanges([c])[0] ?? '[已隐藏]' : c)
      : value.changes
    delete value.state
    delete value.changes
  } else if (value.changes !== undefined) value.changes = cleanChanges(value.changes, source === 'panel' && isProtectionEdit(value.event) ? Infinity : 100)
  if (value.state && Object.hasOwn(evidenceLabels, value.state)) value.evidenceLabel = evidenceLabels[value.state]
  const text = item => ['string', 'number', 'boolean'].includes(typeof item) ? String(item) : ''
  const time = raw.ts ?? raw.t ?? raw.at ?? raw.timestamp
  const timestamp = new Date(typeof time === 'number' ? time : typeof time === 'string' ? Date.parse(time) : NaN).getTime()
  const event = text(value.event ?? value.action ?? value.type ?? (source === 'account-attributes' ? value.operation : null)) || '未分类'
  const actionId = auditActionId(source, event)
  let target = text(value.target?.username ?? value.target ?? value.player) || text(value.detail?.player)
  if (!target && source === 'personal-permissions') target = text(value.params?.player)
  if (!target && source === 'qq-bind') target = text(value.username)
  if (!target && source === 'legacy') {
    if (event.startsWith('server.')) target = text(value.detail?.name)
    else if (event.startsWith('vote.round.')) target = text(value.detail?.title)
    else target = text(value.detail?.username)
  }
  return { id, source, ts: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
    event, category: auditCategory(actionId), ...describeAudit(actionId, value),
    actor: text(value.actor?.username ?? value.actor ?? value.username) || '未记录',
    serverId: text(value.serverId ?? value.server?.id),
    level: ['info', 'warn', 'error'].includes(value.level) ? value.level : 'info',
    target, details: value }
}

// A bulk save is one event. Keep each JSONL line bounded and write the parts together.
function encodeEntry(entry) {
  if (!isProtectionEdit(entry.event) || !Array.isArray(entry.changes) || entry.changes.length <= 100)
    return JSON.stringify(redactAudit(entry)) + '\n'
  const parts = Math.ceil(entry.changes.length / 100)
  let output = ''
  for (let part = 0; part < parts; part++) {
    const changes = entry.changes.slice(part * 100, (part + 1) * 100)
    output += JSON.stringify(redactAudit({ ...entry, changes, part, parts })) + '\n'
  }
  return output
}

export class OperationAudit {
  constructor(dataDir) {
    this.root = path.resolve(dataDir)
    this.dir = path.join(this.root, 'base', 'audit')
    this.queue = Promise.resolve()
    this.pending = 0
    this.lastWriteError = ''
    this.writeFailures = 0
    this.captureEnabled = false
  }

  append(entry) {
    if (this.pending >= 1000) {
      this.lastWriteError = `审计写入队列已满，本次启动后有 ${++this.writeFailures} 条未确认写入。请检查磁盘和面板日志，勿重复执行业务操作。`
      console.error('[base.audit] ' + this.lastWriteError)
      return Promise.resolve()
    }
    this.pending++
    this.queue = this.queue.then(async () => {
      for (const dir of [path.join(this.root, 'base'), this.dir]) {
        await mkdir(dir, { recursive: true })
        const stat = await lstat(dir)
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('审计目录不能是链接')
      }
      const file = path.join(this.dir, 'audit-' + new Date().toISOString().slice(0, 10) + '.jsonl')
      try {
        const stat = await lstat(file)
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('审计目标不是普通文件')
        if (stat.size >= 8 * 1024 * 1024) {
          const prefix = path.basename(file, '.jsonl')
          const names = await readdir(this.dir)
          const suffixes = names.map(name => name.match(new RegExp('^' + prefix + '\\.(\\d+)\\.jsonl$'))).filter(Boolean).map(match => Number(match[1]))
          await rename(file, path.join(this.dir, prefix + '.' + (Math.max(0, ...suffixes) + 1) + '.jsonl'))
        }
      } catch (error) { if (error.code !== 'ENOENT') throw error }
      await appendFile(file, encodeEntry(entry), { encoding: 'utf8', mode: 0o600 })
    }).catch(() => {
      this.lastWriteError = `审计落盘失败，本次启动后有 ${++this.writeFailures} 条未确认写入。请检查目录权限和磁盘空间，勿重复执行业务操作。`
      console.error('[base.audit] ' + this.lastWriteError)
    }).finally(() => { this.pending-- })
    return this.queue
  }

  async files() {
    const files = [], warnings = []
    const scan = async (dir, source) => {
      try {
        if (path.dirname(dir) !== this.root) {
          const parent = await lstat(path.dirname(dir))
          if (parent.isSymbolicLink()) { warnings.push(source + '：已忽略链接目录'); return }
        }
        const stat = await lstat(dir)
        if (!stat.isDirectory() || stat.isSymbolicLink()) return
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          if (entry.isFile() && logName.test(entry.name)) files.push({ file: path.join(dir, entry.name), source })
        }
      } catch (error) { if (error.code !== 'ENOENT') warnings.push(source + '：日志目录无法读取') }
    }
    try {
      for (const entry of await readdir(this.root, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== 'logs') await scan(path.join(this.root, entry.name), entry.name)
      }
    } catch (error) { if (error.code !== 'ENOENT') warnings.push('数据目录无法读取') }
    await scan(this.dir, 'panel')
    await scan(path.join(this.root, 'logs'), 'legacy')
    await scan(path.join(this.root, 'base', 'audit-archive'), 'legacy')
    const voteFile = path.join(this.root, 'vote', 'votes.json')
    try {
      const parent = await lstat(path.dirname(voteFile)), stat = await lstat(voteFile)
      if (!parent.isSymbolicLink() && stat.isFile() && !stat.isSymbolicLink()) files.push({ file: voteFile, source: 'vote', json: true })
    } catch (error) { if (error.code !== 'ENOENT') warnings.push('vote：审计数据无法读取') }
    return { files, warnings }
  }

  async query(raw, signal, withFrequency = false) {
    const filter = options(raw)
    await this.queue
    const { files, warnings } = await this.files()
    const rows = [], sources = new Set(), events = new Set(), actions = new Set(), servers = new Set()
    const groups = new Map(categoryOrder.map(name => [name, new Set()]))
    const byLevel = { info: 0, warn: 0, error: 0 }, bySource = {}
    let total = 0, invalidLines = 0, recentAlerts = 0
    const limit = filter.page * filter.pageSize
    const compare = (a, b) => (b.ts || '').localeCompare(a.ts || '') || a.id.localeCompare(b.id)
    const frequency = withFrequency ? operationStats() : null
    const linked = new Map(), seen = new Set()
    const consume = (entry, source, id) => {
      if (entry?.schema === 2 && typeof entry.operationId === 'string') {
        if (entry.eventId && seen.has(entry.eventId)) return
        if (entry.eventId) seen.add(entry.eventId)
        if (entry.linked) {
          if (!linked.has(entry.operationId)) linked.set(entry.operationId, [])
          linked.get(entry.operationId).push({ entry, source, id })
          return
        }
      }
      accept(entry, source, id)
    }
    const accept = (entry, source, id) => {
      const row = normalize(entry, source, id)
      if (!row) { invalidLines++; return }
      sources.add(source); events.add(row.event); actions.add(row.title); if (row.serverId) servers.add(row.serverId)
      groups.get(row.category).add(row.title)
      const time = row.ts ? Date.parse(row.ts) : null
      const state = row.details.state
      const changed = ['observed', 'confirmed', 'partial'].includes(state) && row.details.changes?.length
      if (filter.change === 'changed' ? !changed : filter.change === 'pending' ? !['submitted', 'pending'].includes(state)
        : filter.change === 'missing' ? !!state : filter.change && state !== filter.change) return
      if ((filter.source && row.source !== filter.source) || (filter.event && row.event !== filter.event) ||
        (filter.category && row.category !== filter.category) || (filter.action && row.title !== filter.action) ||
        (filter.actor && row.actor !== filter.actor) || (filter.serverId && row.serverId !== filter.serverId) ||
        (filter.level === 'alerts' ? row.level === 'info' : filter.level && row.level !== filter.level) ||
        (filter.from !== null && (time === null || time < filter.from)) ||
        (filter.to !== null && (time === null || time > filter.to)) ||
        (filter.q && !JSON.stringify(row).toLowerCase().includes(filter.q))) return
      frequency?.add(row, time)
      total++; byLevel[row.level]++; bySource[source] = (bySource[source] || 0) + 1
      if (time >= Date.now() - 86400000 && row.level !== 'info') recentAlerts++
      rows.push(row)
      if (rows.length > limit * 2) { rows.sort(compare); rows.length = limit }
    }
    for (const item of files.sort((a, b) => a.file.localeCompare(b.file))) {
      signal?.throwIfAborted()
      try {
        const stat = await lstat(item.file)
        if (!stat.isFile() || stat.isSymbolicLink()) { warnings.push(item.source + '：已忽略非普通日志文件'); continue }
        if (item.json) {
          if (stat.size > 32 * 1024 * 1024) { warnings.push('vote：数据文件超过 32 MiB，未纳入本次查询'); continue }
          const value = JSON.parse(await readFile(item.file, { encoding: 'utf8', signal }))
          if (!Array.isArray(value.audit)) { warnings.push('vote：审计字段格式无效'); continue }
          value.audit.forEach((entry, index) => consume(entry, item.source, 'vote:' + index))
        } else {
          const stream = createReadStream(item.file, { encoding: 'utf8', signal })
          const lines = createInterface({ input: stream, crlfDelay: Infinity })
          let index = 0, batch
          try {
            for await (const line of lines) {
              signal?.throwIfAborted(); index++
              if (!line.trim()) continue
              if (line.length > 1024 * 1024) { invalidLines++; continue }
              let entry
              try { entry = JSON.parse(line) } catch { invalidLines++; continue }
              if (item.source === 'panel' && entry?.schema === 2 && isProtectionEdit(entry.event) && entry.parts > 1) {
                if (!Array.isArray(entry.changes) || entry.changes.length > 100 || !entry.eventId) { invalidLines++; continue }
                if (entry.part === 0) {
                  if (batch) invalidLines++
                  batch = entry
                } else if (batch && batch.eventId === entry.eventId && batch.operationId === entry.operationId &&
                    batch.parts === entry.parts && batch.part + 1 === entry.part) {
                  batch.changes.push(...entry.changes)
                  batch.part++
                } else { invalidLines++; continue }
                if (batch.part + 1 !== batch.parts) continue
                entry = batch
                batch = undefined
                delete entry.part
                delete entry.parts
              }
              consume(entry, item.source, path.relative(this.root, item.file) + ':' + index)
            }
            if (batch) invalidLines++
          } finally { lines.close(); stream.destroy() }
        }
      } catch (error) {
        if (signal?.aborted) throw error
        warnings.push(item.source + '：' + path.basename(item.file) + ' 读取失败，结果不完整')
      }
    }
    // Only explicitly linked records can coalesce. Old logs without an operation ID stay independent.
    for (const records of linked.values()) {
      const sorted = records.sort((a, b) => String(a.entry.ts || a.entry.t).localeCompare(String(b.entry.ts || b.entry.t)))
      const main = sorted[0].entry.event?.startsWith?.('file-manager.post.upload.')
        ? sorted.at(-1) : sorted.find(r => r.source === 'panel' && r.entry.origin === 'panel') || sorted[0]
      const receipt = sorted.filter(r => r.entry.state && !r.entry.companion).at(-1)
      const entry = { ...main.entry }
      if (receipt && receipt !== main) {
        for (const key of ['state','changes','note','omitted','target','level']) if (Object.hasOwn(receipt.entry, key)) entry[key] = receipt.entry[key]
      }
      entry.timeline = sorted.map(({ entry: e, source }) => ({ ts: e.ts || e.t, origin: e.origin || source,
        event: e.event || e.action, outcome: e.outcome, state: e.state }))
      accept(entry, main.source, main.id)
    }
    rows.sort(compare)
    const sortActions = values => [...values].sort((a, b) => a.localeCompare(b, 'zh-CN'))
    const categories = [...groups].filter(([, entries]) => entries.size)
      .map(([name, entries]) => ({ name, actions: sortActions(entries) }))
    return { rows: rows.slice((filter.page - 1) * filter.pageSize, limit), total, page: filter.page, pageSize: filter.pageSize,
      stats: { byLevel, bySource, recentAlerts, ...(frequency ? { frequency: frequency.list() } : {}) }, choices: { sources: [...sources].sort(), events: [...events].sort(),
        actions: sortActions(actions), categories, servers: [...servers].sort() },
      warnings: [...new Set(warnings)], invalidLines, captureEnabled: this.captureEnabled, writeError: this.lastWriteError }
  }
}

export function registerOperationAudit(ctx, app) {
  const store = new OperationAudit(ctx.paths.dataDir || path.dirname(ctx.paths.dataOf('base')))
  const service = createAuditService(store)
  ctx.provide?.('operationAudit', service)
  const observe = (req, res, action) => {
    const identity = ['/api/auth/login', '/api/auth/create-admin'].includes(action.path)
    if ((!identity && action.roles?.includes('public')) || action.path.startsWith('/api/base/audit/') ||
      (action.method === 'GET' && !legacyMutations.test(action.path)) || action.path === '/api/ui/context') return
    let rejected = false, finished = false, management
    let requestEntry
    const audit = service.request(req, action.id, (detail, eventId) => {
      if (requestEntry) store.append({ ...requestEntry, ...detail, linked: true, eventId, origin: 'plugin',
        ts: new Date().toISOString(), level: ['failed','partial','pending'].includes(detail.state) ? 'warn' : 'info' })
    })
    req.operationAudit.global = action.scope === 'global'
    req.operationAudit.canRead = (permission, id) => {
      const access = ctx.auth.access, read = access.action(permission)
      return read?.method === 'GET' && access.authorize(req.user, read, id)
    }
    const fields = auditFields(action.id, req)
    const originalJson = res.json
    res.json = function (value) {
      if (value && typeof value === 'object') rejected ||= value.ok === false || value.success === false || value.response === 'error' || !!value.error || Number(value.status) >= 400
      if (action.id === 'status-panel.post.status.panel.config') Object.assign(fields, auditFields(action.id, req, value))
      if (action.id === 'base.post.base.players.manage') {
        management = {
          operation: String(req.body?.action || '').slice(0, 24),
          ...(value?.archive && /^tsweb_ssc_[0-9a-f_]+$/.test(value.archive) ? { archive: value.archive } : {}),
          ...(Number.isSafeInteger(value?.rowsAffected) ? { rowsAffected: value.rowsAffected } : {}),
          warnings: Array.isArray(value?.warnings) ? value.warnings.length : 0,
        }
      }
      audit.result(value, rejected || res.statusCode >= 400)
      return originalJson.call(this, value)
    }
    const write = aborted => {
      if (finished) return
      finished = true
      const failed = aborted || res.statusCode >= 400 || rejected
      const detail = audit.finish()
      const state = detail?.state || (failed ? (aborted || res.statusCode === 504 ? 'pending' : 'failed') : undefined)
      requestEntry = { schema: 2, operationId: req.operationAudit.operationId, eventId: audit.eventId, origin: 'panel',
        linked: aborted || action.id === 'status-panel.post.status.panel.config' || !!req.operationAudit.linked,
        ts: new Date().toISOString(), event: action.id, actor: req.user?.username || '未认证',
        role: req.user?.usergroup || '', serverId: String(req.params?.[action.serverParam] ?? (req.operationAudit.global ? undefined : req.headers['x-server-id']) ?? req.query?.serverId ?? req.body?.serverId ?? '').slice(0, 200),
        target: String(req.params?.username ?? req.body?.player ?? req.body?.username ?? req.query?.username ?? req.query?.player ?? '').slice(0, 200),
        ...fields, ...management, ...detail, state,
        level: failed || management?.warnings || ['partial', 'failed', 'pending'].includes(state) ? 'warn' : 'info', method: action.method, path: action.path, status: aborted ? null : res.statusCode,
        outcome: aborted ? '连接中断' : failed ? '失败响应' : management?.warnings ? '存在未完成的操作' : '成功响应', remoteAddress: req.socket?.remoteAddress || '' }
      store.append(requestEntry)
    }
    res.once('finish', () => write(false))
    res.once('close', () => { if (!res.writableFinished) write(true) })
  }
  if (typeof ctx.auth.access.observeRequests === 'function') {
    const remove = ctx.auth.access.observeRequests(observe)
    store.captureEnabled = true
    ctx.effect?.(() => () => { remove(); return store.queue })
  }
  const rootOnly = (req, res, next) => req.user?.usergroup === 'superadmin'
    ? next() : res.status(403).json({ error: '操作审计仅限 superadmin，不能通过授权开放' })
  const query = view => async (req, res) => {
    const controller = new AbortController()
    const cancel = () => { if (!res.writableEnded) controller.abort() }
    res.once('close', cancel)
    try {
      const result = await store.query(req.query, controller.signal, view === 'stats')
      if (view === 'stats') res.json({ total: result.total, ...result.stats, warnings: result.warnings, invalidLines: result.invalidLines })
      else if (view === 'events') res.json(result.choices)
      else res.json(result)
    } catch (error) {
      if (!controller.signal.aborted) res.status(error.status || 500).json({ error: error.status ? error.message : '审计查询失败，请检查面板日志和数据目录' })
    } finally { res.off('close', cancel) }
  }
  app.get('/api/base/audit/logs', rootOnly, query('logs'))
  app.get('/api/base/audit/stats', rootOnly, query('stats'))
  app.get('/api/base/audit/events', rootOnly, query('events'))
  return store
}
