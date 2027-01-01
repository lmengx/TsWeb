const fail = (status, message) => Object.assign(new Error(message), { status })

// QQ 台账在面板侧；按绑定名分块交给游戏数据库筛选，避免全量下载账号后做页内过滤。
export async function listQqBoundPlayers(ctx, user, server, query) {
  const access = ctx.auth.access
  if (!access.authorize(user, access.action('qq-bind.post.qq.bind.lookup')))
    throw fail(403, '没有查询 QQ 绑定的权限，或 QQ 绑定功能未启用')
  let service
  try { service = typeof ctx.get === 'function' ? ctx.get('qqBind') : ctx.qqBind } catch { /* optional service */ }
  if (!service) throw fail(503, 'QQ 绑定插件不可用')
  await service.ready
  if (!service.ledger) throw fail(503, 'QQ 绑定台账尚未就绪')

  const index = service.ledger.qqIndex()
  const names = [...new Set([...service.ledger.usernames(), ...index.keys()])]
    .filter(name => /^\d{5,15}$/.test(String(index.get(name.trim().toLowerCase()) || '')))
  const users = new Map()
  let onlineCount = 0, management
  const batches = [[]]
  for (const name of names) {
    const batch = batches.at(-1)
    if (batch.length && (batch.length >= 100 || encodeURIComponent(JSON.stringify([...batch, name])).length > 5000))
      batches.push([name])
    else batch.push(name)
  }
  // 空台账仍查询一次，保持真实在线计数并验证 DLL 支持此筛选。
  for (const batch of batches) {
    const accountNames = JSON.stringify(batch)
    let page = 1, total = 0
    do {
      const result = await ctx.tshock.fetchFor(server, '/data/base/players/list', {
        keyword: query.keyword, username: query.username,
        hasCharacter: query.hasCharacter, onlineOnly: query.onlineOnly,
        accountNames, page, pageSize: 100,
      })
      const data = result.data
      if (!result.ok || (data?.status && String(data.status) !== '200') || data?.error)
        throw fail(result.status >= 400 ? result.status : 502, data?.error || '查询已绑定玩家失败')
      if (data?.accountNamesFiltered !== true)
        throw fail(409, '游戏服 Base.dll 尚不支持 QQ 筛选，请先同步更新 Base 插件')
      if (!Array.isArray(data.users) || !Number.isSafeInteger(data.total) || data.total < 0)
        throw fail(502, '游戏服返回的玩家列表无效')
      management = data.management
      total = data.total
      onlineCount = Number(data.onlineCount) || 0
      for (const row of data.users) users.set(row.ID, row)
      if (!data.users.length && (page - 1) * 100 < total)
        throw fail(502, '游戏服玩家分页不完整，请刷新重试')
      page++
    } while ((page - 1) * 100 < total)
  }
  const rows = [...users.values()].sort((a, b) => Number(b.IsOnline === true) - Number(a.IsOnline === true) || a.ID - b.ID)
  const page = Math.max(1, Math.floor(Number(query.page) || 1))
  const pageSize = Math.min(100, Math.max(1, Math.floor(Number(query.pageSize) || 100)))
  return { management, users: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length,
    page, pageSize, onlineCount, onlineFirst: true, qqOnly: true }
}
