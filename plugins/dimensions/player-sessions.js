const fail = (status, message) => Object.assign(new Error(message), { status })

// 入口会话和封禁由所有目标世界共用，选中的服务器不能缩小授权检查范围。
function assertSessionScope(service, user) {
  service.active()
  const access = service.ctx.auth.access
  if (!access?.hasModule(user, access.module('dimensions.manage'))) throw fail(403, '需要维度管理权限')
  service.assertScope(user)
}

function scope(service, serverId, user) {
  assertSessionScope(service, user)
  if (typeof serverId !== 'string' || !service.ctx.auth.canAccessServer(user, serverId)) throw fail(403, '无权访问所选服务器')
  return service.state.config.targets.some(target => target.enabled && target.serverId === serverId)
}
const operation = (id, label, enabled, reason, effect) => ({ id, label, enabled, reason: enabled ? '' : reason, effect })
export async function playerSessions(service, serverId, user) {
  if (!scope(service, serverId, user)) return { players: [], bans: [] }
  const policy = service.accounts.policy
  const sessions = service.supervisor.status.phase === 'running' ? await service.supervisor.rpc('sessions', null) : []
  const players = sessions.filter(session => policy.enabled ? session.authenticationState !== 'authenticated' || session.verifying : session.verifying).map(session => {
    const attempt = service.accounts.attempts.get(session.id)
    const account = attempt?.accountId ? service.accounts.center.get(attempt.accountId) : null
    const before = session.authenticationLocation === 'before'
    const verified = session.authenticationState === 'authenticated'
    return { source: 'dimensions', sessionId: session.id, nickname: session.originalName || session.name, displayName: session.name,
      uuid: session.uuid, ip: session.ip, accountName: account?.name || null, hasAccount: account ? true : attempt ? false : null,
      stateText: before ? '等待进服验证' : session.mainCity ? '受限主城' : '入口准入检查', scope: '维度入口（关联世界）', verifying: session.verifying,
      authentication: { owner: policy.enabled ? 'dimensions' : 'proxy', stage: session.authenticationState, location: session.authenticationLocation || (session.mainCity ? 'mainCity' : 'before'),
        method: policy.loginMethod, hasAccount: account ? true : attempt ? false : null, available: true, adminAllowed: (attempt?.adminAllowUntil || 0) > service.accounts.center.now() },
      operations: [
        operation('login', '立即登录', !!account && !verified && !(attempt?.adminAllowUntil > service.accounts.center.now()), attempt?.adminAllowUntil > service.accounts.center.now() ? '当前连接已一次性放行，等待玩家任意输入一次密码' : account ? '账号验证已通过，仍在进行准入检查，不能重复登录' : '中心账号不存在或身份尚未确定，不能直接登录', before && policy.loginMethod === 'password'
          ? '一次性放行当前连接：接下来任意输入一次密码即可继续，两分钟内有效，不新增受信设备' : '立即通过中心验证并按原策略交接存档、分配世界；同账号已有连接将保存后交接'),
        operation('challenge', '重新发起验证', !verified && !!attempt, '当前没有可重发的验证流程', before && policy.loginMethod === 'password' ? '重新显示密码框，保留原验证要求' : '重新发送当前登录方式的指引，不代表已登录'),
        operation('message', '发送提示', !!session.chatAvailable, '进服前或未完成世界加载，游戏聊天提示不可见', '向当前入口连接发送游戏内提示，不代表已完成验证'),
        operation('kick', '踢出当前连接', true, '', '断开整个维度入口连接，不只退出某个子服'),
        operation('ban', '封禁当前连接标识', !!session.ip || !!session.uuid, '没有可用连接标识', '永久阻止所选 IP 或 UUID 从维度入口连接；不封禁同名账号，不同步子服封禁'),
      ] }
  })
  // Pre-entry QQ verification disconnects by design; a request is not an active player.
  if (policy.enabled && policy.loginLocation === 'before' && policy.loginMethod === 'qq') {
    for (const request of service.accounts.center.requests.values()) {
      if (request.used || request.expiresAt <= service.accounts.center.now() || sessions.some(session => session.uuid === request.uuid && session.ip === request.ip)) continue
      const account = service.accounts.center.get(request.accountId)
      players.push({ source: 'dimensions', sessionId: `request:${request.id}`, nickname: account.name, ip: request.ip, uuid: request.uuid,
        accountName: account.name, hasAccount: true, scope: '维度入口请求（连接已断开）', stateText: request.approved ? '已确认，等待重新连接' : '待 QQ 确认后重连',
        authentication: { owner: 'dimensions', stage: request.approved ? 'approved-disconnected' : 'disconnected', method: 'qq', location: 'before', hasAccount: true },
        operations: ['login', 'message', 'kick', 'ban'].map(id => operation(id, { login: '立即登录', message: '发送提示', kick: '踢出当前连接', ban: '封禁当前连接标识' }[id], false, '当前没有活动连接，请先让玩家重新连接', '')) })
    }
  }
  return { players, bans: service.sessionBans.list() }
}

export async function sessionAction(service, body, user, forceLogin = false) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, '会话参数无效')
  const action = forceLogin ? 'login' : body?.action
  if (!['login', 'message', 'challenge', 'kick', 'ban'].includes(action) || !forceLogin && action === 'login') throw fail(400, '不支持此会话操作')
  assertSessionScope(service, user)
  if (['login', 'kick', 'ban'].includes(action) && body.confirmed !== true) throw fail(400, '请确认当前连接身份及维度入口范围')
  const sessions = await service.supervisor.rpc('sessions', null)
  const live = sessions.find(row => row.id === body.sessionId)
  if (!live) throw fail(409, '入口连接已结束或已被替换，请刷新')
  if (['message', 'kick', 'ban'].includes(action) && (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 300 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body.message))) throw fail(400, '请输入 1–300 字的提示或原因')
  let result
  if (action === 'login') {
    const before = live.authenticationLocation === 'before' && service.accounts.policy.loginMethod === 'password'
    const attempt = service.accounts.attempts.get(live.id)
    if (!attempt || attempt.authenticated || !attempt.accountId || service.accounts.cancelled.has(live.id)) throw fail(409, '当前连接没有可直接登录的中心账号')
    if (before) {
      attempt.adminAllowUntil = service.accounts.center.now() + 120000
      try { await service.supervisor.rpc('player-session', { action: 'challenge', sessionId: live.id }) }
      catch (error) { delete attempt.adminAllowUntil; throw error }
      result = { state: 'awaiting-client-password', response: '已为当前连接设置一次性放行，玩家在密码框任意输入一次即可继续；两分钟有效，不改密码、不新增受信设备' }
    } else {
      attempt.trustDevice = false
      const authorized = await service.accounts.complete(live.id)
      try { await service.supervisor.rpc('player-session', { action: 'login', sessionId: live.id, result: authorized }) }
      catch { throw fail(502, '中心已完成验证，但代理尚未确认进入世界，请刷新状态；不要重复操作') }
      result = { state: 'authenticated', response: '中心账号已验证，正在按既有策略交接存档并进入目标世界；未修改密码或受信设备' }
    }
  } else if (action === 'ban') {
    const identifier = body.identifierKind === 'ip' ? live.ip : body.identifierKind === 'uuid' ? live.uuid : null
    if (!identifier) throw fail(400, '只能封禁当前入口连接的 IP 或 UUID，不能封禁角色名')
    const row = await service.sessionBans.add(body.identifierKind, identifier, body.message, user.username)
    try { await service.supervisor.rpc('session-bans', service.sessionBans.list()); await service.supervisor.rpc('player-session', { action: 'kick', sessionId: live.id, message: '维度入口已封禁此连接：' + body.message }) }
    catch { return { state: 'saved-pending-apply', banId: row.id, response: '入口封禁已保存，代理尚未确认执行；将继续同步，请刷新检查，当前连接不保证已断开' } }
    result = { state: 'banned', banId: row.id, response: '已封禁当前连接标识并断开维度入口；未封禁同名账号，未修改各子服封禁' }
  } else {
    if (action === 'challenge') {
      const attempt = service.accounts.attempts.get(live.id)
      if (!attempt || attempt.authenticated) throw fail(409, '当前没有待验证流程')
      delete attempt.adminAllowUntil
      delete attempt.trustDevice
      if (service.accounts.policy.loginMethod === 'qq' && attempt.accountId)
        service.accounts.center.request(attempt.accountId, attempt.uuid, attempt.ip)
    }
    if (action === 'message' && !live.chatAvailable) throw fail(409, '当前入口阶段无法显示聊天消息')
    result = await service.supervisor.rpc('player-session', { action, sessionId: live.id, message: body.message })
  }
  service.audit('player-session.' + action, { actor: user.username, sessionId: live.id })
  return result
}

export async function unbanSession(service, body, user) {
  assertSessionScope(service, user)
  if (body?.confirmed !== true || typeof body.id !== 'string') throw fail(400, '请确认要解除的入口封禁')
  await service.sessionBans.remove(body.id)
  try { if (service.supervisor.status.phase === 'running') await service.supervisor.rpc('session-bans', service.sessionBans.list()) }
  catch { return { pending: true, response: '入口解除记录已保存，代理尚未确认同步，请刷新检查' } }
  service.audit('player-session.unban', { actor: user.username, banId: body.id })
  return { response: '已解除维度入口封禁，各子服的独立封禁保持原状态' }
}
