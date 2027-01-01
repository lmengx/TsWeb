// Bind the game receipt to the authenticated request. Never copy IP/UUID identifiers, raw commands or player files.
const groupFields = { parent: '父用户组', chatColor: '聊天颜色', prefix: '前缀', suffix: '后缀' }
const kindLabel = kind => ({ acc: '账号', uuid: '设备', ip: '地址' })[kind] || '标识'
function banReceipt(data, failed, audit) {
  const changes = []
  for (const t of data.auditTickets) {
    if (!Number.isSafeInteger(t.ticket)) continue
    const prefix = '票号 #' + t.ticket + ' · ' + kindLabel(t.kind)
    const field = 'ban.' + t.ticket
    changes.push({ field: field + '.until', label: prefix + '期限', before: t.created ? '未封禁' : t.previousUntil, after: t.until })
    if (t.previousReason !== data.reason) changes.push({ field: field + '.reason', label: prefix + '原因',
      before: t.previousReason, after: data.reason, kind: t.created ? 'add' : 'set' })
  }
  if (changes.length) audit.record({ state: failed ? 'partial' : 'confirmed', changes, target: data.player,
    note: '已写入 ' + data.auditTickets.length + ' 张封禁票' + (Number.isInteger(data.kicked) ? '，踢出 ' + data.kicked + ' 人' : '') })
}

export async function preparePlayerAudit(ctx, req, { id }, audit) {
  const input = req.body || {}, query = req.query || {}
  const serverId = req.headers['x-server-id']
  const group = id.startsWith('base.post.base.groups.')
  const patch = id === 'base.patch.base.players.username'
  const player = req.params?.username || query.player || input.player
  const target = group ? input.groupName : player || input.name || input.filename
  const fields = group ? groupFields : id === 'base.ssc.save' ? { enabled: '启用服务端角色' } : null
  let before, after
  const read = async (permission, path, params) => {
    const access = ctx.auth.access
    if (!serverId || !access.authorize(req.user, access.action(permission), serverId)) return
    const server = ctx.servers.getRaw(serverId)
    if (!server) return
    try {
      const r = await ctx.tshock.fetchFor(server, '/data/base/' + path, params, { timeoutMs: 3000 })
      if (r.ok && !r.data?.error && !(Number(r.data?.status) >= 400)) return r.data.document || r.data
    } catch { /* unknown old value */ }
  }
  if (group && input.groupName && !id.endsWith('.create')) before = await read('base.get.base.groups.read', 'groups/get', { groupName: input.groupName })
  if (id === 'base.ssc.save' && typeof input.enabled === 'boolean' && /^[a-f0-9]{64}$/.test(input.version || ''))
    before = await read('base.ssc.read', 'ssc')
  if (patch || id === 'base.get.base.players.group') before = await read('base.get.base.players.by.name.detail', 'players/detail', { player })
  if (group && input.groupName && !id.endsWith('.delete')) {
    audit.readBack = async () => { after = await read('base.get.base.groups.read', 'groups/get', { groupName: input.groupName }) }
  }
  audit.onResult((data, failed) => {
    if (Array.isArray(data?.auditTickets)) return banReceipt(data, failed, audit)
    if (failed || !data) return
    const changes = []
    let state = 'event', note
    if (id.endsWith('.players.command') && input.give && Number.isSafeInteger(data.total)) {
      const { succeeded, failed: refused, unknown, notSent } = data
      state = unknown ? 'pending' : refused || notSent ? (succeeded ? 'partial' : 'failed') : 'event'
      note = '成功 ' + succeeded + ' 项，失败 ' + refused + ' 项，未确认 ' + unknown + ' 项，未发送 ' + notSent + ' 项'
    } else if (id.endsWith('.unban')) {
      const old = data.auditPrevious
      if (old && Number.isInteger(data.ticket)) {
        changes.push({ field: 'ban.' + data.ticket, label: kindLabel(old.kind) + '封禁 #' + data.ticket,
          before: old.until, after: data.fullDelete ? '彻底删除' : data.release ? '已解封，保留记录' : '标记过期' })
        return audit.record({ changes, state: 'confirmed', target: old.player, note: old.reason ? '原原因 · ' + old.reason : undefined })
      }
      note = '旧接收端未返回原票据'
    } else if (id.includes('.players.') && id.endsWith('.ban')) {
      note = '旧接收端未返回逐票回执'
    } else if (group && id.includes('.permission.')) {
      const has = row => typeof row?.commands === 'string' ? row.commands.split(',').map(s => s.trim()).includes(input.permission) : undefined
      const granted = has(before), now = has(after) ?? id.endsWith('.add')
      if (granted !== now) changes.push({ field: 'permission', label: '权限 · ' + input.permission, before: granted, after: now })
      state = before && after ? 'observed' : 'submitted'
    } else if (group && id.endsWith('.delete')) {
      changes.push({ field: 'group', label: '用户组', before: input.groupName, kind: 'remove' })
      state = 'confirmed'
    } else if (fields) {
      const saved = group ? after : typeof data.enabled === 'boolean' ? data : undefined
      changes.push(...audit.compare(before, saved || input, fields, { complete: id.endsWith('.create') }))
      if (id.endsWith('.create')) changes.unshift({ field: 'group', label: '用户组', after: input.groupName, kind: 'add' })
      state = saved && (before || id.endsWith('.create')) ? 'observed' : 'submitted'
    } else if (patch && Array.isArray(input.ops)) {
      const keys = new Map()
      const stats = { maxHealth: '生命上限', maxMana: '魔力上限', health: '生命值', mana: '魔力值', questsCompleted: '任务数', extraSlot: '额外栏位' }
      const slot = { netID: '物品 ID', stack: '数量', prefix: '前缀', favorited: '收藏' }
      for (const op of input.ops) {
        const path = op?.path
        if (typeof path !== 'string') continue
        const match = /^\/inventory\/(\d{1,4})(?:\/(netID|stack|prefix|favorited))?$/.exec(path)
        if (match) {
          for (const key of match[2] ? [match[2]] : Object.keys(slot))
            keys.set('/inventory/' + match[1] + '/' + key, '槽位 ' + match[1] + ' · ' + slot[key])
        } else if (/^\/stats\/[a-zA-Z]+$/.test(path)) keys.set(path, stats[path.slice(7)] || path.slice(7))
      }
      for (const [field, label] of keys) {
        const get = doc => field.slice(1).split('/').reduce((v, k) => v && Object.hasOwn(v, k) ? v[k] : undefined, doc)
        const old = get(before), value = get(data.document)
        if (value !== undefined && old !== value) changes.push({ field, label, before: old, after: value })
      }
      state = before && data.document ? 'observed' : 'event'
      if (Number.isInteger(data.applied)) note = '已应用 ' + data.applied + ' 项'
    } else if (id.endsWith('.players.group')) {
      changes.push(...audit.compare(before?.account, data.group ? data : query, { group: '用户组' }))
      state = before?.account && data.group ? 'observed' : 'submitted'
    } else if (id.endsWith('.rename') || (id.endsWith('.manage') && input.action === 'rename' && data.ok !== 0)) {
      changes.push({ field: 'name', label: '玩家名称', before: player, after: query.newName || input.newName })
      state = 'confirmed'
    } else if (id.endsWith('.password') || input.action === 'password') note = '已重置密码'
    else if (id.endsWith('.uuid') || input.action === 'uuid') note = '设备标识已调整，原值和新值不记录'
    else if (id.endsWith('.manage') && ['create', 'delete'].includes(input.action)) {
      const add = input.action === 'create'
      changes.push({ field: 'account', label: '游戏账号', before: add ? undefined : player, after: add ? player : undefined, kind: add ? 'add' : 'remove' })
      state = 'confirmed'
    } else if (Number.isSafeInteger(data.rowsAffected)) note = '影响 ' + data.rowsAffected + ' 条记录'
    else if (id.endsWith('.world.start')) note = '已请求启动世界，请核对运行状态'
    else if (id.includes('.plr.') || id.includes('.presets.')) note = id.endsWith('.delete') ? '已删除' : '已保存，文件内容不记录'
    else if (input.action === 'teleport' && data.teleported) note = '传送至 ' + input.target
    else if (data.sent) note = '消息已发送，正文不记录'
    if (id.endsWith('.manage') && Array.isArray(data.completed) && Number.isInteger(data.total)) {
      note = '完成 ' + data.completed.length + ' / ' + data.total + ' 台服务器'
      if (!data.completed.length && data.total) state = 'failed'
    }
    if (!['failed','pending'].includes(state) && (data.warnings?.length || data.failed > 0)) state = 'partial'
    if (data.state === 'saved-pending-apply') state = 'pending'
    audit.record({ changes, target, state, note })
  })
}
