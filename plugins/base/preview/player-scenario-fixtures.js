import { createPlayerFixtures } from './player-fixtures.js'

const op = (id, label, enabled, reason, effect) => ({ id, label, enabled, reason, effect })
export function createScenarioFixtures() {
  const base = createPlayerFixtures(), removed = new Set(), allowances = new Set(), bans = []
  let scenario = 'registration'
  function decorate(player, ordinal = 0) {
    const dimension = scenario.startsWith('dimension-'), before = scenario !== 'dimension-city'
    const source = dimension ? 'dimensions' : 'game'
    const stage = dimension && before ? 1 : player.state
    const chat = stage >= 10 && !(scenario === 'registration' && player.hasAccount)
    const sessionId = dimension ? `dimension-session-${player.index}` : player.index.toString(16).padStart(32, '0')
    const owner = dimension ? 'dimensions' : scenario === 'registration' ? 'registration' : 'native'
    const hasAccount = player.hasAccount
    const authentication = { owner, ssc: scenario === 'ssc', requireLogin: scenario === 'ssc', mode: 'default',
      location: dimension ? before ? 'before' : 'mainCity' : 'game', method: scenario === 'dimension-qq' ? 'qq' : 'password',
      stage: 'verify', hasAccount, available: true, adminAllowed: allowances.has(sessionId) }
    return { ...player, index: dimension ? undefined : player.index, source, sessionId, state: scenario === 'registration' && hasAccount ? 1 : stage,
      scope: dimension ? '维度入口（关联世界）' : '当前游戏服连接', authentication,
      requiresPassword: (dimension && before || scenario === 'registration') && hasAccount,
      sscRestricted: scenario === 'ssc' && ordinal !== 2,
      stateText: dimension ? before ? '等待进服验证' : '受限主城' : scenario === 'registration' && hasAccount ? '等待密码输入' : player.stateText,
      operations: [
        op('login', '立即登录', !!hasAccount && !allowances.has(sessionId), allowances.has(sessionId) ? '当前连接已放行，等待任意输入一次密码' : '账号尚未注册，不能直接登录', dimension && before || scenario === 'registration' && hasAccount
          ? '一次性放行：当前连接接下来任意输入一次密码即可继续，不修改密码或受信设备' : '立即登录当前连接并应用账号权限、服务端角色'),
        op('challenge', '重新发起验证', !!hasAccount && (dimension || scenario === 'registration'), '当前没有已启用的验证流程', '重新发起原验证流程，不代表登录成功'),
        op('message', '发送提示', chat, '当前仍在进服密码框，游戏聊天提示不可见', '只向当前连接发送提示'),
        op('kick', '踢出当前连接', true, '', dimension ? '结束整个维度入口连接' : '只结束当前游戏服连接'),
        op('ban', '封禁当前连接标识', true, '', dimension ? '封禁入口 IP 或 UUID，不封禁同名账号，不同步子服' : '封禁本服当前连接 IP 或 UUID，不封禁同名账号'),
      ] }
  }
  function rows(serverId) {
    const raw = base.unverified(serverId)
    if (scenario === 'dimension-before' || scenario === 'dimension-qq') return raw.filter(row => row.hasAccount).map(decorate).filter(row => !removed.has(row.sessionId))
    return raw.map(decorate).filter(row => !removed.has(row.sessionId))
  }
  return {
    get mode() { return base.mode }, get scenario() { return scenario },
    setMode(mode) { base.setMode(mode); removed.clear(); allowances.clear() },
    setScenario(value) { scenario = value; this.setMode('mixed') },
    login: () => base.login(), list: (...args) => base.list(...args), document: (...args) => base.document(...args),
    unverified(serverId) { return scenario.startsWith('dimension-') ? [] : rows(serverId) },
    ingress(serverId) {
      let players = scenario.startsWith('dimension-') ? rows(serverId) : []
      if (scenario === 'dimension-qq') players = players.map(row => ({ ...row, sessionId: `request:${row.sessionId}`, stateText: '待 QQ 确认后重连', scope: '维度入口请求（已断开）',
        authentication: { ...row.authentication, stage: 'disconnected' }, operations: row.operations.map(operation => ({ ...operation, enabled: false, reason: '当前没有活动连接，请先让玩家重新连接' })) }))
      return { players, bans: [...bans] }
    },
    action(body, login = false, source = 'game') {
      const action = login ? 'login' : body.action
      const player = rows('preview-a').find(row => row.sessionId === body.sessionId && row.source === source)
      if (!player) throw new Error('测试连接已结束或已替换，请刷新')
      if (!player.operations.find(operation => operation.id === action)?.enabled) throw new Error('此状态不支持该操作')
      if (['login','kick','ban'].includes(action) && body.confirmed !== true) throw new Error('请确认当前连接身份及操作范围')
      if (action === 'login') {
        if (player.requiresPassword) { allowances.add(player.sessionId); return { state: 'awaiting-client-password', response: '已为本次连接设置一次性放行。请在页面底部输入任意测试密码并提交；还没有完成登录。' } }
        removed.add(player.sessionId); if (player.accountName === '月下矿工') base.login()
        return { state: 'authenticated', response: source === 'dimensions' ? '中心已验证，按既有规则交接存档并进入世界（测试数据）' : '当前连接已登录并载入 SSC 角色（测试数据）' }
      }
      if (action === 'kick' || action === 'ban') {
        if (action === 'ban') {
          if (!['ip','uuid'].includes(body.identifierKind)) throw new Error('请选择当前连接 IP 或 UUID')
          if (source === 'dimensions') bans.push({ id: `preview-ban-${bans.length + 1}`, kind: body.identifierKind, value: player[body.identifierKind], reason: body.message, operator: '本地预览' })
        }
        removed.add(player.sessionId)
        return { state: action === 'ban' ? 'banned' : 'disconnected', response: `${source === 'dimensions' ? '维度入口' : '当前游戏服'}${action === 'ban' ? '所选连接标识已封禁；未封禁同名账号' : '连接已断开'}（测试数据）` }
      }
      return { state: 'sent', response: action === 'challenge' ? '已重新发起原验证，等待玩家输入（测试数据）' : '提示已发送，尚未完成登录（测试数据）' }
    },
    submitPassword() {
      const player = rows('preview-a').find(row => allowances.has(row.sessionId))
      if (!player) return '没有已放行的测试连接：任意密码不会绕过原验证。'
      allowances.delete(player.sessionId); removed.add(player.sessionId); if (player.accountName === '月下矿工') base.login()
      return '任意测试密码已通过：当前连接登录成功；重新连接后仍需正常验证。'
    },
    unban(id) { const index = bans.findIndex(row => row.id === id); if (index < 0) throw new Error('入口封禁记录不存在'); bans.splice(index,1); return { response: '已解除维度入口封禁（测试数据）' } },
  }
}
