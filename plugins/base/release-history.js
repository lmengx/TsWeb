import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'

// TShock 保留票据，但会把原到期时间替换为解封时间。只存回执，不复制 IP、UUID 或原因。
// 同时匹配服、票号、开始和实际结束时间，避免票号重用、续封或回档后误标解封人。
export function releaseHistory(baseDir, ticksToMs, isPermanentTicks) {
  const dir = path.join(baseDir, 'unbans')
  const file = id => path.join(dir, createHash('sha256').update(String(id)).digest('hex') + '.jsonl')
  const key = (ticket, start, end) => [Number(ticket), Number(start), Number(end)].join(':')
  return {
    async record(serverId, { ticket, release }, actor) {
      const { startTicks, originalEndTicks, releasedTicks } = release || {}
      if (!serverId || !actor || ![startTicks, originalEndTicks, releasedTicks].every(Number.isFinite))
        throw new Error('缺少游戏服解封回执或操作账号')
      const row = { ticket, startTicks, originalEndTicks, releasedTicks, actor }
      await mkdir(dir, { recursive: true })
      await appendFile(file(serverId), JSON.stringify(row) + '\n', { mode: 0o600 })
    },
    async lookup(serverId) {
      const index = new Map()
      let text
      try {
        text = await readFile(file(serverId), 'utf8')
      } catch (error) {
        if (error.code !== 'ENOENT') console.error('[Base] 读取解封回执失败', error.message)
        return () => undefined
      }
      for (const line of text.split('\n')) {
        if (!line) continue
        try {
          const row = JSON.parse(line)
          index.set(key(row.ticket, row.startTicks, row.releasedTicks), row)
        } catch { /* 单条损坏不影响其他封禁记录 */ }
      }
      return ban => {
        const row = index.get(key(ban.ticket_number ?? ban.TicketNumber,
          ban.start_date_ticks ?? ban.StartDateTicks, ban.end_date_ticks ?? ban.EndDateTicks))
        if (!row) return
        return {
          expired: true,
          releasedBy: row.actor,
          releasedAt: ticksToMs(row.releasedTicks),
          originalEndMs: isPermanentTicks(row.originalEndTicks) ? null : ticksToMs(row.originalEndTicks),
        }
      }
    },
  }
}
