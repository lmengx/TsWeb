const fail = (status, message) => { throw Object.assign(new Error(message), { status }) }
const required = value => typeof value === 'string' && value.trim() ? value : fail(400, '操作参数不完整')
const accountId = value => Number.isSafeInteger(value) && value > 0 ? value : fail(400, '请刷新账号信息')
const allowed = (ctx, user, id, serverId) => {
  const access = ctx.auth.access
  return access.authorize(user, access.action(id), serverId)
}

async function game(ctx, server, fields) {
  const reply = await ctx.tshock.postFor(server, '/data/base/players/manage', fields, { timeoutMs: 30000 })
  const data = reply?.data
  const status = Number(data?.status || reply?.status)
  if (!reply?.ok || !data || data.error || status !== 200)
    fail(status >= 400 && status <= 599 ? status : 502, data?.error || '无法确认游戏服响应，请检查 Base.dll 版本和执行结果')
  return data
}

async function binding(ctx, user, body, method) {
  if (!allowed(ctx, user, 'qq-bind.post.qq.bind.lookup') || !allowed(ctx, user, 'qq-bind.post.qq.bind.' + method))
    fail(403, '没有对应的 QQ 绑定权限')
  const service = typeof ctx.get === 'function' ? ctx.get('qqBind') : ctx.qqBind
  await service?.ready
  if (!service?.ledger || typeof service[method === 'unbind' ? 'deleteAccount' : 'renameAccount'] !== 'function')
    fail(409, '请启用兼容的 QQ 绑定插件')
  const check = () => {
    const row = service.ledger.getByUsername(body.player)
    if (!row || row.username !== body.player || !row.qq || String(row.qq) !== String(body.qq))
      fail(409, 'QQ 绑定已变化，请刷新确认')
    if (method === 'rebind' && service.ledger.getByUsername(body.newName)) fail(409, '新名字已有 QQ 绑定')
  }
  check()
  return { service, check }
}

async function linkedAccount(ctx, user, body) {
  if (!allowed(ctx, user, 'accounts.delete.auth.accounts.username')) fail(403, '没有删除面板账号的权限')
  const matches = Object.values(await ctx.auth.loadAccounts()).filter(a => a.linkedTo && a.qq && String(a.qq) === String(body.qq))
  if (matches.length !== 1) fail(409, '无法唯一确认此 QQ 关联的面板账号')
  const account = matches[0]
  if (account.username.toLowerCase() === user.username.toLowerCase()) fail(403, '不能删除当前登录账户')
  await ctx.auth.protectLastSuperadmin(account)
  return account.username
}

async function remove(ctx, user, server, body, target) {
  const qq = body.unbindQq || body.deleteBackendAccount ? await binding(ctx, user, body, 'unbind') : null
  const panel = body.deleteBackendAccount ? await linkedAccount(ctx, user, body) : null
  const result = await game(ctx, server, { ...target, action: 'delete', deleteBans: body.deleteBans === true })
  if (result.deleted !== true || result.player !== target.player) fail(502, '无法确认账号删除结果，已停止关联清理，请检查游戏服')
  const warnings = [...(result.warnings || [])]
  const completed = []
  if (panel) {
    try {
      qq.check()
      if (await linkedAccount(ctx, user, body) !== panel) fail(409, '面板账号已变化')
      await ctx.auth.deleteAccount(panel)
      completed.push('已删除面板账号 ' + panel)
    } catch (error) { warnings.push('面板账号未确认删除，' + error.message) }
  }
  if (body.unbindQq && (!panel || completed.length)) {
    try {
      qq.check()
      const outcome = await qq.service.deleteAccount(target.player)
      if (outcome?.skipped || outcome?.snapshot?.ok === false) fail(409, '请检查台账及快照下发状态')
      completed.push('已解除 QQ 绑定')
    } catch (error) { warnings.push('QQ 解绑未确认，' + error.message) }
  } else if (body.unbindQq) warnings.push('为保留面板登录，已跳过解绑')
  return { ...result, completed, warnings, ok: 1, total: 1 }
}

async function broadcast(ctx, user, server, body, target) {
  const { operation, action, player, newName } = body
  const kind = action === 'targets' ? operation : action
  if (!['rename', 'uuid'].includes(kind)) fail(400, '未知的联动操作')
  const qq = kind === 'rename' ? await binding(ctx, user, body, 'rebind') : null
  let sync
  if (kind === 'uuid') {
    try { sync = typeof ctx.get === 'function' ? ctx.get('qqBind') : ctx.qqBind }
    catch { fail(409, '无法确认 QQ 同步范围，请稍后重试') }
  }
  if (sync) await sync.ready
  const canUse = id => allowed(ctx, user, 'base.post.base.players.manage', id)
    && ctx.servers.getRaw(id)?.enabled !== false
    && (!sync || sync.config?.servers?.[id]?.syncCredentials === true)
  if (action === 'targets') {
    const targets = [], skipped = []
    for (const row of await ctx.servers.list()) {
      if (!canUse(row.id)) continue
      const label = row.name || row.id
      try {
        const data = await game(ctx, ctx.servers.getRaw(row.id), { action: 'identify', player })
        if (data.player !== player || data.online !== false) fail(409, '玩家在线或身份不匹配')
        targets.push({ serverId: row.id, name: label, accountId: accountId(data.accountId) })
      } catch (error) { skipped.push(label + '（' + error.message + '）') }
    }
    if (!targets.some(t => t.serverId === server.id && t.accountId === target.accountId))
      fail(409, '当前服账号不可联动，请确认已退出游戏、账号未变且未托管，UUID 广播还需启用凭据同步。' + skipped.join('、'))
    return { targets, skipped }
  }
  const { targets } = body
  if (!Array.isArray(targets) || !targets.length || targets.length > 100 ||
    new Set(targets.map(t => t.serverId)).size !== targets.length ||
    !targets.some(t => t.serverId === server.id && t.accountId === target.accountId))
    fail(400, '请重新确认联动范围')
  const jobs = []
  for (const t of targets) {
    if (!canUse(t.serverId)) fail(403, '无权管理所选服务器')
    const dest = ctx.servers.getRaw(t.serverId)
    if (!dest) fail(409, '服务器列表已变化')
    const data = await game(ctx, dest, { action: 'identify', player })
    if (data.player !== player || data.online !== false || data.accountId !== accountId(t.accountId)) fail(409, '账号已变化或玩家在线')
    jobs.push({ dest, id: t.accountId })
  }
  const warnings = [], completed = []
  for (const { dest, id } of jobs) {
    try {
      const data = await game(ctx, dest, { ...target, accountId: id })
      if (kind === 'rename' ? data.to !== newName : data.uuid !== target.uuid) fail(502, '无法确认结果')
      completed.push(dest.id)
    } catch (error) { warnings.push(dest.id + '，' + error.message) }
  }
  let ledger = false
  if (qq && !warnings.length) {
    try {
      qq.check()
      const result = await qq.service.renameAccount(player, newName)
      if (!result || result.skipped || result.snapshot?.ok === false) fail(409, '请检查台账和快照下发状态')
      ledger = true
    } catch (error) { warnings.push('台账同步未确认，' + error.message) }
  } else if (qq) warnings.push('部分服未成功，未改 QQ 台账')
  return { ok: completed.length, total: jobs.length, completed, warnings, ledger, from: player, to: newName }
}

export async function managePlayer(ctx, req) {
  const { user, body = {} } = req
  const { action, serverId } = body
  if (!serverId || serverId !== req.headers['x-server-id']) fail(409, '服务器已切换，请刷新后再操作')
  const server = ctx.servers.getRaw(serverId)
  if (!server) fail(404, '服务器不存在')
  if (action === 'preview') return game(ctx, server, { action })
  if (action === 'clearAll') {
    if (body.confirmed !== true || !Number.isSafeInteger(body.expected) || body.expected <= 0) fail(400, '请预览并确认清空范围')
    const admin = await ctx.auth.verifyAccount(required(body.username), required(body.password))
    if (!admin || admin.username !== user.username) fail(403, '请使用当前登录的面板账号和密码验证')
    const result = await game(ctx, server, { action, expected: body.expected })
    if (result.rowsAffected !== body.expected || !result.archive) fail(502, '未确认清空结果，请检查归档')
    return result
  }
  const player = required(body.player)
  if (action === 'create') {
    const result = await game(ctx, server, { action, player, group: body.group || '', password64: Buffer.from(required(body.password)).toString('base64') })
    if (result.player !== player || !result.accountId) fail(502, '未确认创建结果')
    return result
  }
  if (action === 'message' || action === 'teleport') {
    const result = await game(ctx, server, { action, player, ...(action === 'message' ? { message: required(body.message) } : { target: required(body.target) }) })
    if (result[action === 'message' ? 'sent' : 'teleported'] !== true) fail(502, '游戏服未确认操作')
    return result
  }
  const target = { action, player, accountId: accountId(body.accountId) }
  if (action === 'clear') {
    const result = await game(ctx, server, target)
    if (!result.archive || !(result.rowsAffected > 0) || result.player !== player) fail(502, '未确认角色清空结果')
    return result
  }
  if (action === 'delete') return remove(ctx, user, server, body, target)
  if (action === 'targets') return broadcast(ctx, user, server, body, target)
  if (action === 'rename') target.newName = required(body.newName)
  else if (action === 'uuid' && typeof body.uuid === 'string') target.uuid = body.uuid
  else fail(400, '未知的玩家管理操作')
  if (body.targets) return broadcast(ctx, user, server, body, target)
  const data = await game(ctx, server, target)
  if (action === 'rename' ? data.to !== target.newName : data.uuid !== target.uuid) fail(502, '未确认修改结果')
  return { ...data, ok: 1, total: 1 }
}
