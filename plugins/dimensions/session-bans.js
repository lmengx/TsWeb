import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import { accountUuid } from './uuid.js'

// The proxy owns its admission bans. A child-server ban must not be presented as a proxy ban.
export class SessionBans {
  constructor(dir) { this.file = path.join(dir, 'session-bans.json'); this.rows = []; this.queue = Promise.resolve(); this.needsSync = false; this.revision = 0 }
  async init() {
    try {
      const data = JSON.parse(await fs.readFile(this.file, 'utf8'))
      if (data.schema !== 1 || !Array.isArray(data.rows) || data.rows.length > 1000 || data.rows.some(row => !row.id || !['ip', 'uuid'].includes(row.kind) || typeof row.value !== 'string' || !row.value || typeof row.reason !== 'string')) throw new Error('入口封禁文件结构无效')
      this.rows = data.rows
      this.needsSync = this.rows.length > 0
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  list() { return structuredClone(this.rows) }
  change(update) {
    const task = this.queue.catch(() => {}).then(async () => {
      const rows = update(this.list())
      await this.persist(rows)
      this.rows = rows; this.needsSync = true; this.revision++
    })
    this.queue = task; return task
  }
  async persist(rows) {
      await fs.mkdir(path.dirname(this.file), { recursive: true })
      const temporary = this.file + '.' + randomUUID() + '.tmp'
      try { await fs.writeFile(temporary, JSON.stringify({ schema: 1, rows }), { flag: 'wx', mode: 0o600 }); await fs.rename(temporary, this.file) }
      finally { await fs.rm(temporary, { force: true }) }
  }
  async add(kind, value, reason, operator) {
    if (!['ip', 'uuid'].includes(kind) || typeof value !== 'string' || !value || value.length > 128 || kind === 'ip' && !isIP(value)) throw new Error('当前连接标识无效')
    if (kind === 'uuid') value = accountUuid(value)
    const row = { id: randomUUID(), kind, value, reason, operator, createdAt: Date.now() }
    await this.change(rows => { const kept = rows.filter(old => old.kind !== kind || old.value !== value); if (kept.length >= 1000) throw new Error('入口封禁已达上限，请先清理旧记录'); return [...kept, row] })
    return row
  }
  remove(id) { return this.change(rows => { if (!rows.some(row => row.id === id)) throw new Error('封禁记录不存在或已解除'); return rows.filter(row => row.id !== id) }) }
}
