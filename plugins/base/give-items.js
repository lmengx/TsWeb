const invalid = message => Object.assign(new Error(message), { status: 400 })

export function validateGiveBatch(give) {
  if (!give || typeof give !== 'object' || Array.isArray(give)) throw invalid('给予参数无效')
  if (typeof give.player !== 'string' || !give.player.trim() || give.player.length > 100 || /[\x00-\x1f\x7f]/.test(give.player)) throw invalid('玩家名称无效')
  if (!Array.isArray(give.items) || !give.items.length || give.items.length > 100) throw invalid('每批请选择 1–100 种物品')
  const ids = new Set()
  const player = /[\s"\\]/.test(give.player) ? JSON.stringify(give.player) : give.player
  return give.items.map(item => {
    if (!item || !Number.isInteger(item.id) || item.id < 1 || item.id > 2147483647) throw invalid('物品 ID 无效')
    if (ids.has(item.id)) throw invalid('同一批次不能重复选择物品')
    ids.add(item.id)
    if (!Number.isInteger(item.amount) || item.amount < 1 || item.amount > 2147483647) throw invalid('物品数量必须是 1–2147483647 的整数')
    const prefix = item.prefix ?? 0
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 84) throw invalid('物品前缀无效')
    return { id: item.id, amount: item.amount, prefix, cmd: `/give ${item.id} ${player} ${item.amount}${prefix ? ` ${prefix}` : ''}` }
  })
}

// Validate the complete draft before executing anything. Keep one resolved server
// for the whole request and never retry a command whose outcome is unknown.
export async function executeGiveBatch(give, execute) {
  const items = validateGiveBatch(give)
  const results = []
  let stopped = false
  for (const { cmd, ...item } of items) {
    if (stopped) {
      results.push({ ...item, status: 'not-sent', message: '前一项结果无法确认，本项尚未发送' })
      continue
    }
    try {
      const result = await execute(cmd)
      const data = result?.data
      const gameStatus = data?.status === undefined ? undefined : Number(data.status)
      const validReply = data && typeof data === 'object' && !Array.isArray(data)
        && (data.error || (gameStatus === undefined
          ? (typeof data.response === 'string' && data.response.trim()) || Array.isArray(data.response)
          : Number.isInteger(gameStatus) && gameStatus >= 100 && gameStatus <= 599))
      if (!result || (!result.ok && (!result.status || result.status >= 500 || result.status === 408)) || (result.ok && !validReply)) {
        stopped = true
        results.push({ ...item, status: 'unknown', message: '服务器响应异常，发放结果无法确认；请检查背包后再操作' })
      } else if (!result.ok || result.data?.error || (result.data?.status !== undefined && Number(result.data.status) !== 200)) {
        results.push({ ...item, status: 'failed', message: result.data?.error || `游戏服务器拒绝执行（${result.data?.status || result.status}）` })
      } else {
        const text = (Array.isArray(data.response) ? data.response.join('\n') : String(data.response || '')).trim()
        if (!text.includes('\n') && (text === '已给予' || text.startsWith('Gave ' + give.player + ' ' + item.amount + ' ') ||
            (text.startsWith('已将' + item.amount + '个') && text.endsWith('给予' + give.player + '。')))) {
          results.push({ ...item, status: 'success', message: text })
        } else if (/失败|拒绝|不存在|未找到|离线|无法|没有权限|无效|not found|invalid|denied|error|no permission/i.test(text)) {
          results.push({ ...item, status: 'failed', message: text })
        } else {
          stopped = true
          results.push({ ...item, status: 'unknown', message: text || '未收到明确的给予结果，请检查背包' })
        }
      }
    } catch {
      stopped = true
      results.push({ ...item, status: 'unknown', message: '连接中断，发放结果无法确认；请检查背包后再操作' })
    }
  }
  const count = status => results.filter(item => item.status === status).length
  return { total: results.length, succeeded: count('success'), failed: count('failed'), unknown: count('unknown'), notSent: count('not-sent'), results }
}
