const problem = (status, message) => Object.assign(new Error(message), { status, publicMessage: message })
export function dimensionAccounts(ctx) {
  try { const service = ctx.get?.('dimensionAccounts'); return service?.enabled ? service : null } catch { return null }
}
const ownerOf = (provider, subject, appId) => ({ provider, subject: String(subject), ...(appId ? { appId: String(appId) } : {}) })
export const unboundPasswordHint = '你尚未绑定角色，请先在已启用的群内发送“注册 角色名”或“绑定 角色名”，完成后再私信“改密码 新密码”。'
export const migrationHint = name => `已找到历史绑定角色“${name}”，但尚未关联到维度中心。请联系管理员导入并核对 QQ 绑定关系，无需重新注册。`

async function accountConflict(service, owner, name) {
  const target = await service.center.find(name)
  if (!target) return null
  if ((await service.owned(owner)).some(a => a.id === target.id)) return `你已绑定角色${target.name}`
  const qq = target.owners?.find(o => o.provider === 'onebot' && /^\d+$/.test(o.subject))?.subject
  return qq ? `玩家名“${target.name}”已经绑定qq${qq}` : target.owners?.length ? `玩家名“${target.name}”已经绑定其他 QQ 平台身份，请联系管理员核查。` : null
}

export async function dimensionProfile(bind, service, owner) {
  const accounts = await service.owned(owner)
  const legacy = owner.provider === 'onebot' ? bind.ledger?.getByQq(owner.subject) : bind.ledger?.getByIdentity(owner)
  if (!accounts.length) return { bound: false, central: true, qqLogin: service.policy?.loginMethod !== 'password', migrationRequired: !!legacy, ...(legacy ? { username: legacy.username } : {}) }
  const account = accounts[0]
  const profile = { bound: true, central: true, username: account.name, group: account.group,
    boundAt: legacy?.username === account.name ? legacy.boundAt : undefined,
    accounts: accounts.map(a => ({ username: a.name, group: a.group, hasPassword: a.hasPassword })),
    qqLogin: service.policy?.loginMethod !== 'password',
    pendingLogins: (await service.pending(owner)).length, game: null }
  try {
    const info = await bind.playerInfo(account.name)
    profile.game = { server: info.server, found: info.game?.found === true, group: account.group,
      deaths: info.game?.deaths, fishingQuests: info.game?.fishing_quests, onlineMinutes: info.onlineMinutes }
  } catch { /* Center ownership remains visible while the game server is offline. */ }
  return profile
}

export async function dimensionCommand(service, owner, command, args, { privateMessage = false, legacyBindingName = '', onFeedback } = {}) {
  if (['注册', 'register'].includes(command)) {
    const name = args.join(' ').trim(); if (!name) throw problem(400, '请输入要注册的角色名，例如：注册 星夜')
    const conflict = await accountConflict(service, owner, name)
    if (conflict) throw problem(409, conflict)
    let account
    try { account = await service.register(owner, name) }
    catch (error) {
      if (error.status === 409) throw problem(409, await accountConflict(service, owner, name) || `玩家名“${name}”已存在，请发送“绑定 ${name}”。`)
      throw error
    }
    onFeedback?.({ title: '注册成功', name: account.name, tip: '无默认密码，请私聊发送「改密码 新密码」。' })
    return `注册成功\n角色：${account.name}\n账号没有默认密码。请私信发送“改密码 新密码”。` + (service.policy?.loginMethod !== 'password' ? '需要验证登录时，可在 QQ 端确认。' : '')
  }
  if (['绑定', 'bind'].includes(command)) {
    const name = args.join(' ').trim(); if (!name) throw problem(400, '请输入要绑定的角色名，例如：绑定 星夜')
    const conflict = await accountConflict(service, owner, name)
    if (conflict) throw problem(409, conflict)
    let account
    try { account = await service.bind(owner, name) }
    catch (error) {
      if (error.status === 409) throw problem(409, await accountConflict(service, owner, name) || `玩家名“${name}”的绑定状态已改变，请重新查询后再试。`)
      throw error
    }
    onFeedback?.({ title: '绑定成功', name: account.name, tip: '私聊设置密码  ·  改密码 新密码' })
    return `已绑定角色${account.name}\n请私信发送“改密码 新密码”。` + (service.policy?.loginMethod !== 'password' ? '需要验证登录时，发送“允许登录”查看本人的请求。' : '')
  }
  if (['改密码', '修改密码', 'password'].includes(command)) {
    if (!privateMessage) throw problem(403, '请私信发送“改密码 新密码”，不要在群里发送密码。')
    const owned = await service.owned(owner)
    if (!owned.length && legacyBindingName) throw problem(409, migrationHint(legacyBindingName))
    const account = args.length === 2 ? owned.find(a => a.name === args[0]) : owned.length === 1 ? owned[0] : null
    if (!account) throw problem(400, owned.length ? args.length === 2 ? `你未绑定角色“${args[0]}”，请发送“我的信息”查看自己的账号。` : '有多个绑定账号，请发送“改密码 玩家名 新密码”。' : unboundPasswordHint)
    if (args.length !== 1 && args.length !== 2) throw problem(400, '用法：改密码 新密码，或 改密码 玩家名 新密码')
    await service.password(owner, account.id, args.at(-1))
    onFeedback?.({ title: '中心密码已更新', name: account.name })
    return `中心密码已更新：${account.name}`
  }
  if (['允许登录', '确认登录', 'login-requests'].includes(command)) {
    if (service.policy?.loginMethod === 'password') return '当前使用密码登录，请在游戏中输入密码。'
    const requests = await service.pending(owner)
    if (!requests.length) {
      onFeedback?.({ title: '暂无待确认的登录请求', tip: '如需登录，请在游戏中发起请求。', notice: true })
      return '当前没有待确认的登录请求。请求 5 分钟有效，请在游戏中重新发起。'
    }
    const request = args.length ? requests.find(r => r.id === args[0]) : requests.length === 1 ? requests[0] : null
    if (!request) return '存在多个请求，请选择具体的一次登录：\n' + requests.map(r => `${r.name} / ${r.ip}\n允许登录 ${r.id}`).join('\n')
    await service.confirm(request.id, owner); return `已允许 ${request.name} 的这次登录。主城中会自动完成验证，进服前验证的玩家请重新进入。`
  }
  return null
}

export function registerDimensionOfficial(manager, getService, identitySettings) {
  const core = () => { const service = getService('dimensionAccounts'); return service?.enabled ? service : null }
  const owner = context => ownerOf('qq-official', context.message.senderId, manager.config.appId)
  const disposers = [], wrappers = []
  const allowed = (context, name) => {
    if (context.signal?.aborted || context.isActive?.() === false || manager.groupAllowed?.(context.message) === false) return '当前场景不能使用账号服务。'
    const conf = identitySettings?.value?.commands?.[name]
    if (!conf) return null
    if (conf.enabled !== true) return '该指令已被管理员关闭。'
    const scene = context.message.kind === 'group' ? 'group' : 'private'
    return conf.scene !== 'both' && conf.scene !== scene ? '该指令不允许在当前场景使用。' : null
  }
  const approvals = async context => {
    const service = core(); if (!service) return '维度中心账号尚未启用。'
    if (service.policy?.loginMethod === 'password') return '当前使用密码登录，请在游戏中输入密码。'
    const identity = owner(context), requests = await service.pending(identity)
    if (context.args.length || requests.length === 1) return dimensionCommand(service, identity, '允许登录', context.args)
    return context.ui.card({ title: '待确认的登录请求', lines: requests.length ? requests.map(r => `${context.ui.escapeMarkdown(r.name)} / ${context.ui.escapeMarkdown(r.ip)}`) : ['当前没有待确认请求。'],
      buttons: requests.slice(0, 5).map(r => [context.ui.button.callback(`允许 ${r.name} 登录`, 'dimension-approve', [r.id], { once: true })]) })
  }
  disposers.push(manager.registerCommand({ name: 'login-requests', aliases: ['允许登录', '确认登录'], description: '确认自己中心账号的一次登录请求', run: approvals }))
  disposers.push(manager.registerAction({ name: 'dimension-approve', run: async context => {
    const service = core(); if (!service || context.args.length !== 1) return '登录请求已失效。'
    if (service.policy?.loginMethod === 'password') return '当前使用密码登录，请在游戏中输入密码。'
    try { await service.confirm(context.args[0], owner(context)); return '已允许本次登录。主城内会自动完成验证；进服前验证请重新进入。' } catch (e) { return e.publicMessage || e.message }
  } }))
  for (const name of ['register', 'bind', 'password']) {
    const record = manager.commands.get(name); if (!record) continue
    const original = record.run
    const wrapped = async context => {
      const service = core(); if (!service) return original(context)
      const denied = allowed(context, name); if (denied) return denied
      let result
      try { result = await dimensionCommand(service, owner(context), name, context.args, { privateMessage: context.message.kind === 'c2c',
        legacyBindingName: name === 'password' ? getService('qqBind')?.ledger?.getByIdentity(owner(context))?.username : '' }) }
      catch (e) { result = e.publicMessage || e.message }
      return context.ui?.card ? context.ui.card({ title: '账号服务', lines: [context.ui.escapeMarkdown(result)],
        buttons: [[context.ui.button.callback('返回账号服务', 'account'), context.ui.button.callback('主菜单', 'menu')]] }) : result
    }
    record.run = wrapped; wrappers.push(() => { if (record.run === wrapped) record.run = original })
  }
  for (const name of ['transfer', 'cancelbind', 'claimpassword']) {
    const record = manager.commands.get(name); if (!record) continue
    const original = record.run
    const wrapped = context => core() ? '当前账号由维度中心托管。请用“我的账号”“绑定 玩家名”或私聊“改密码 新密码”；跨平台关联请在中心账号面板核查。' : original(context)
    record.run = wrapped; wrappers.push(() => { if (record.run === wrapped) record.run = original })
  }
  return () => { for (const dispose of [...wrappers, ...disposers]) dispose() }
}

export async function notifyDimensionLogin(ctx, request) {
  let serve
  try { serve = ctx.get?.('qqServe') } catch { return { accepted: 0 } }
  if (!serve) return { accepted: 0 }
  let accepted = 0
  for (const identity of request.owners) {
    if (identity.provider === 'onebot') {
      const bridge = serve.adapters.get('onebot')
      if (!bridge?.config?.enabled || !['onebot', 'hybrid'].includes(bridge.mode)) continue
      for (const selected of request.groups.filter(g => g.startsWith('onebot:'))) {
        const group = selected.slice(7)
        if (!serve.groups.allowsNumeric(group)) continue
        try {
          await bridge.client().sendGroupMessage(group, [{ type: 'at', data: { qq: identity.subject } }, { type: 'text', data: { text: `\n${request.name} 请求登录（来源 ${request.ip}）。\n请在 5 分钟内发送：允许登录 ${request.id}\n仅同意你本人发起的这一次登录。` } }]); accepted++
        } catch { /* An uncertain platform send is never retried. The query command remains available. */ }
      }
    } else if (['official', 'qq-official'].includes(identity.provider)) {
      const manager = serve.adapters.get('official'), session = manager?.current
      if (!session || !manager.active(session) || manager.config.appId !== identity.appId) continue
      for (const selected of request.groups.filter(g => g.startsWith(`official:${identity.appId}:`))) {
        const group = selected.slice(`official:${identity.appId}:`.length)
        if (!serve.groups.allowsOfficial(group, identity.appId)) continue
        const message = { kind: 'group', groupOpenid: group, senderId: identity.subject, replyTarget: { scope: 'group', targetId: group } }
        const text = `<@${identity.subject}> ${request.name} 请求登录（来源 ${request.ip}）。5 分钟有效，请确认这次请求。`
        try {
          await manager.sendReply(session, message, { text, markdown: text,
            buttons: [[{ type: 'callback', label: '允许本次登录', action: 'dimension-approve', args: [request.id], once: true }]] }, 'dimension-login'); accepted++
        } catch { /* Proactive messages may be rejected; owner can ask for pending requests. */ }
      }
    }
  }
  return { accepted }
}
