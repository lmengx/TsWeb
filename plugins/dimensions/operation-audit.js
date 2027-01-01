const configFields = { enabled: '启用入口', captchaEnabled: '启用验证', listenPort: '入口端口', fallbackId: '回退目标',
  routingMode: '路由模式', connectTimeoutMs: '连接超时', connectionLimit: '连接上限', connectionRate: '连接频率' }
const identityFields = { enabled: '中心账号', singleSession: '单点登录', unregistered: '未注册处理',
  registrationGroup: '注册用户组', guestGroup: '访客组', loginLocation: '认证位置', unverifiedChat: '验证前聊天', chatRate: '聊天频率', verifiedDestination: '登录去向' }
const targetFields = { name: '名称', serverId: '服务器', port: '端口', enabled: '启用', entry: '允许进入', hidden: '隐藏',
  distributionValue: '分流权重', allowDirect: '允许直连', backupUsers: '本地备份', archiveGroupId: '存档组' }
const accountFields = { name: '账号', group: '用户组', enabled: '启用', disabled: '停用', banned: '封禁' }
const admissionFields = { maxSlots: '人数上限', reservedSlots: '预留名额' }

function dimensionDiff(audit, before, after) {
  const changes = audit.compare(before, after, configFields)
  const add = (a, b, names, path, label) => changes.push(...audit.compare(a || {}, b || {}, names, { complete: true })
    .map(c => ({ ...c, field: path + '.' + c.field, label: label + ' · ' + c.label })))
  add(before.identity, after.identity, identityFields, 'identity', '账号策略')
  add(before.identity?.mainCity, after.identity?.mainCity, { enabled: '启用', virtual: '虚拟世界', targetId: '目标' }, 'mainCity', '主城')
  add(before.captchaWorld, after.captchaWorld, { source: '来源', spawnX: '出生点 X', spawnY: '出生点 Y' }, 'captcha', '验证世界')
  if (before.listenHost !== after.listenHost) changes.push({ field: 'listenHost', label: '监听地址', after: '已调整，地址隐藏' })
  if (before.identity?.loginMethod !== after.identity?.loginMethod) {
    const label = mode => mode === 'password' ? '本地验证' : 'QQ 验证'
    changes.push({ field: 'loginMethod', label: '验证方式', before: label(before.identity.loginMethod), after: label(after.identity.loginMethod) })
  }
  for (const id of new Set([...before.targets, ...after.targets].map(t => t.id))) {
    const a = before.targets.find(t => t.id === id), b = after.targets.find(t => t.id === id)
    add(a, b, targetFields, 'targets.' + id, b?.name || a?.name)
    add(a?.maintenance, b?.maintenance, { enabled: '维护开关', until: '维护结束时间', mode: '维护模式' },
      'targets.' + id + '.maintenance', b?.name || a?.name)
    if (a && b && a.host !== b.host) changes.push({ field: 'targets.' + id + '.host', label: b.name + ' · 地址', after: '已调整，地址隐藏' })
  }
  if (before.targets.map(t => t.id).join() !== after.targets.map(t => t.id).join())
    changes.push({ field: 'targetOrder', label: '子服顺序', before: before.targets.map(t => t.name).join('、'), after: after.targets.map(t => t.name).join('、') })
  return changes
}

export async function startDimensionAudit(service, req) {
  const audit = req.operationAudit, body = req.body || {}
  if (!audit) return
  const event = audit.event
  service.assertScope(req.user)
  let before
  if (event === 'dimensions.config.save') before = structuredClone(service.state.config)
  if (event === 'dimensions.accounts.update' || event === 'dimensions.accounts.bind') before = service.accounts.center.get(body.id)
  if (event === 'dimensions.admission.save') before = await service.admission(body.targetId, req.user)
  if (event === 'dimensions.player-sessions.unban') before = service.sessionBans.list().find(b => b.id === body.id)
  return result => {
    const changes = []
    let note, target = body.targetId || body.name, state = 'event'
    if (event === 'dimensions.config.save' && result?.saved) {
      changes.push(...dimensionDiff(audit, before, result.config))
      state = 'confirmed'; note = '已保存入口配置，代理同步状态单独核对'
    } else if (event === 'dimensions.admission.save') {
      changes.push(...audit.compare(before, result, admissionFields))
      state = before?.revision === body.revision ? 'confirmed' : 'observed'
      note = '保存值与当前生效值可能不同'
    } else if (result?.account) {
      target = result.account.name
      changes.push(...audit.compare(before || {}, result.account, accountFields, { complete: true }))
      state = event.endsWith('.create') ? 'confirmed' : 'observed'
      if (event.endsWith('.bind')) {
        note = '已更新归属，身份标识已隐藏'
        if (before?.owners?.length !== result.account.owners?.length)
          changes.push({ field: 'ownerCount', label: '绑定身份数量', before: before?.owners?.length, after: result.account.owners?.length })
      }
      if (body.password) note = '已设置密码，内容不记录'
    } else if (event.endsWith('.accounts.import')) {
      note = '处理 ' + result.processed + ' 项，拒绝 ' + result.rejected + ' 项'
      const skipped = Number(result.uuidSkipped) || 0
      if (skipped) note += '，跳过 ' + skipped + ' 项'
      for (const row of result.results || []) {
        if (row.accountId) changes.push({ field: 'import.' + row.accountId, label: '账号 · ' + row.name,
          after: ({ mapping: '关联已有账号', replace: '导入并覆盖', skip: '保留已有数据' })[row.result] || '导入' })
      }
      state = result.rejected || skipped ? (changes.length ? 'partial' : 'failed') : 'event'
    } else if (event.endsWith('.accounts.preview')) note = '导入预览，未写入'
    else if (event.endsWith('.archives.import')) note = '已导入存档，版本 ' + result.revision
    else if (event.endsWith('.player-sessions.unban') || result?.banId) {
      const remove = event.endsWith('.unban')
      target = remove ? body.id : result.banId
      changes.push({ field: 'entryBan', label: '入口封禁', before: remove ? (before?.kind === 'ip' ? '地址封禁' : before?.kind === 'uuid' ? '设备封禁' : '已有记录') : undefined,
        after: remove ? undefined : body.identifierKind === 'ip' ? '地址封禁' : '设备封禁', kind: remove ? 'remove' : 'add' })
      state = result.state === 'saved-pending-apply' || result.pending ? 'pending' : 'confirmed'
      note = state === 'pending' ? '入口已保存，代理未确认' : '只影响维度入口'
      const reason = remove ? before?.reason : body.message
      if (reason) changes.push({ field: 'entryReason', label: '封禁原因', before: remove ? reason : undefined,
        after: remove ? undefined : reason, kind: remove ? 'remove' : 'add' })
    } else if (event.includes('.process.')) note = '进程状态 · ' + service.supervisor.status.phase
    else if (result?.jobId) note = '任务 ' + result.jobId
    audit.record({ changes, state, target, note })
  }
}
