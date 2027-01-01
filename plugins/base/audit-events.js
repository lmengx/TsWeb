import { projectionTools } from './audit-projection.js'
import { randomUUID } from 'node:crypto'

const sensitive = /passw|passwd|密[码钥]|口令|令牌|secret|token|credential|authorization|cookie|private.?key|api.?key|server.?key|payload|rawcmd|command|sessionId|uuid|ipAddress|^ip$/i
const states = new Set(['confirmed', 'observed', 'submitted', 'pending', 'partial', 'failed', 'event'])
const text = (v, n = 180) => typeof v === 'string' ? v.trim().slice(0, n) : ''
const safe = value => {
  if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return value
  if (typeof value !== 'string') return undefined
  if (sensitive.test(value) || /Bearer\s|:\/\/\S+:\S+@/i.test(value)) return '[已隐藏]'
  return value.length > 240 ? value.slice(0, 239) + '…' : value
}

// Producers explicitly select scalar fields. Never serialize the full inputs to a diff.
export function compareFields(before, after, names, { complete = false } = {}) {
  const changes = []
  for (const [field, label] of Object.entries(names)) {
    const had = before != null && Object.hasOwn(before, field) && before[field] !== undefined
    const has = after != null && Object.hasOwn(after, field) && after[field] !== undefined
    if (!has && (!complete || !had)) continue
    if (has && had && Object.is(before[field], after[field])) continue
    changes.push({ field, label, before: had ? before[field] : undefined, after: has ? after[field] : undefined,
      kind: !has ? 'remove' : !had && before != null && complete ? 'add' : 'set' })
  }
  return changes
}

export function cleanChanges(entries, limit = 100) {
  const changes = []
  if (!Array.isArray(entries)) return changes
  for (const entry of entries) {
    const field = text(entry?.field, 140), label = text(entry?.label, 100)
    if (!field || !label || sensitive.test(field) || sensitive.test(label)) continue
    const before = safe(entry.before), after = safe(entry.after)
    if (before === undefined && after === undefined) continue
    const kind = ['remove', 'add'].includes(entry.kind) ? entry.kind : 'set'
    changes.push({ field, label, kind, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) })
    if (changes.length === limit) break
  }
  return changes
}

export const isProtectionEdit = event => typeof event === 'string' && event.startsWith('anti-cheat.post.anticheat.')

function evidence(input, event) {
  const changes = cleanChanges(input.changes, isProtectionEdit(event) ? Infinity : 100)
  const state = states.has(input.state) ? input.state : 'event'
  const result = { state, changes }
  if (input.changes?.length > changes.length) result.omitted = input.changes.length - changes.length
  if (input.note) result.note = safe(text(input.note))
  if (input.target) result.target = safe(text(input.target))
  if (input.serverId) result.serverId = text(input.serverId)
  return result
}

export function createAuditService(store) {
  const id = () => randomUUID()
  return {
    compare: compareFields,
    // Non-HTTP callers, including terminal actions and asynchronous completion events.
    record({ event, actor, origin, operationId, eventId, ...input }) {
      if (!/^[a-z][\w.-]{1,159}$/i.test(event || '')) return
      const detail = evidence(input, event)
      return store.append({ ts: new Date().toISOString(), schema: 2, operationId: operationId || id(), eventId: eventId || id(),
        linked: !!operationId, event, actor: text(actor) || '系统', origin: text(origin) || 'plugin',
        level: ['failed', 'partial', 'pending'].includes(detail.state) ? 'warn' : 'info', ...detail })
    },
    request(req, event, onLate) {
      const operationId = id()
      let detail, resultHandler, closed = false
      const record = input => {
        try {
          detail = evidence(input, event)
          if (closed) onLate(detail, id())
        } catch { console.warn('[base.audit] 插件变更记录格式无效') }
      }
      req.operationAudit = {
        operationId, event, record, compare: compareFields,
        onResult(fn) { resultHandler = fn },
      }
      Object.assign(req.operationAudit, projectionTools(req.operationAudit, req))
      return {
        operationId, eventId: id(),
        result(data, failed) {
          try { resultHandler?.(data, failed) }
          catch { console.warn('[base.audit] 插件回执解析失败') }
        },
        finish() { closed = true; return detail },
      }
    },
  }
}

export const evidenceLabels = {
  confirmed: '已确认', observed: '已读回', submitted: '仅提交', pending: '待确认',
  partial: '部分成功', failed: '失败', event: '操作记录',
}

export function operationStats() {
  const now = Date.now()
  const windows = [7, 30].map(days => ({ days, since: now - days * 86400000, groups: new Map() }))
  return {
    add(row, stamp) {
      if (!stamp || stamp > now) return
      for (const w of windows) {
        if (stamp < w.since) continue
        const plugin = row.source === 'panel' ? row.event.split('.')[0] : row.source
        const { origin = 'legacy', state } = row.details
        const key = JSON.stringify([plugin, row.title, row.serverId, origin])
        if (!w.groups.has(key)) w.groups.set(key, { plugin, action: row.title, serverId: row.serverId, origin,
          total: 0, failed: 0, partial: 0, pending: 0, missing: 0, dates: new Set() })
        const g = w.groups.get(key)
        g.total++; g.dates.add(row.ts.slice(0, 10))
        if (state === 'failed' || (!state && row.details.outcome === '失败响应')) g.failed++
        if (state === 'partial') g.partial++
        if (state === 'pending' || state === 'submitted') g.pending++
        if (!state) g.missing++
      }
    },
    list() {
      return windows.map(w => ({ days: w.days, entries: [...w.groups.values()]
        .map(({ dates, ...fields }) => ({ ...fields, activeDays: dates.size })).sort((a, b) => b.total - a.total) }))
    },
  }
}
