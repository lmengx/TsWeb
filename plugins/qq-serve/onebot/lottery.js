import { randomInt } from 'node:crypto'

// Query servers at draw time, never from cached online cards.
export async function drawOnlineLottery({ servers, tshock }, { active = () => true, pick = randomInt } = {}) {
  const listed = (await servers.list()).filter(server => server.enabled !== false)
  if (!listed.length) throw new Error('暂无启用的游戏服，无法在线抽奖。')
  const pool = [], queried = [], unavailable = []
  for (const server of listed) {
    if (!active()) return null
    try {
      const raw = servers.getRaw(server.id)
      if (!raw || raw.enabled === false) continue
      const response = await tshock.fetchFor(raw, '/v2/server/status', { players: 'true' }, { timeoutMs: 5000 })
      const data = response?.data
      if (!response?.ok || !data || data.error || Number(response.status) >= 400 || Number(data.status) >= 400 || !Array.isArray(data.players)) throw new Error('unavailable')
      const players = data.players.filter(player => player && player.active !== false && (typeof player.state !== 'number' || player.state === 10))
        .map(player => ({ username: String(player.username || player.nickname || player.name || '').trim(), nickname: String(player.nickname || player.username || player.name || '').trim(), serverId: String(server.id), serverName: String(server.name || '未命名服务器') }))
        .filter(player => player.username)
      pool.push(...players)
      queried.push({ id: String(server.id), name: server.name, count: players.length })
    } catch { unavailable.push(String(server.name || '未命名服务器')) }
  }
  if (!active()) return null
  if (!queried.length) throw new Error('游戏服暂时无法查询，本次未开奖，请稍后重试。')
  if (!pool.length) throw new Error('已响应的游戏服中没有可参与的在线玩家，本次未开奖。' + (unavailable.length ? ' 未响应：' + unavailable.join('、') + '。' : ''))
  return { winner: pool[pick(pool.length)], count: pool.length, queried, unavailable, drawnAt: new Date().toISOString() }
}
