// Read-side labels also apply to existing logs. Keep the original event ID for diagnostics.
const titles = new Map()
// Match plugin namespaces, including legacy audit IDs. Specific routes precede general prefixes.
const categories = [
  ['玩家管理', /^(?:base\.(?:get|post|patch)\.base\.(?:players|plr|presets)|base\.ssc|dimensions\.(?:player-sessions|kick)|risk-control\.kick|user|player|unverified|useradmin|account-attributes|account\.(?:attributes|purge))(?:\.|$)/],
  ['账号与权限', /^(?:accounts?|auth|setup\.create_admin|base\.post\.base\.groups|personal-permissions|permission|promotion|config\.promotion)(?:\.|$)/],
  ['反作弊与风控', /^(?:anti-cheat|config\.anticheat|risk-control|fake-death-guard|curfew)(?:\.|$)/],
  ['玩法与界面', /^(?:status-panel|status|config\.(?:statuspanel|boss)|boss-limit|challenger|gameplay-settings|emote-command|reward-chest|shopui|registration)(?:\.|$)/],
  ['世界与建筑', /^(?:history|house|world-info|worldModify|base\.post\.base\.world)(?:\.|$)/],
  ['服务器与多服', /^(?:servers?|dimensions|command|init|setup|traffic-forward|cross-version|crossTransfer|performance)(?:\.|$)/],
  ['插件与文件', /^(?:market|apm|file-manager|file|config\.tsweb)(?:\.|$)|^config-anything[.-]/],
  ['任务与备份', /^(?:automation|task-scheduler|backup|config\.backup|legacy-import|legacyImport)(?:\.|$)/],
  ['QQ 与投票', /^(?:qq-serve|qq-bind|qqbind|qq-official|onebot-bridge|qq_account|qq_playtime|qq_nickname|config\.bot|vote|lottery)(?:\.|$)/],
  ['面板与系统', /^(?:web|system|config)(?:\.|$)/],
]
export const categoryOrder = [...categories.map(([name]) => name), '其他']
export function auditCategory(event) {
  if (event === changeDurationEvent) return '玩家管理'
  return categories.find(([, pattern]) => pattern.test(event))?.[0] || '其他'
}

function group(prefix, entries) {
  for (const [key, title] of Object.entries(entries)) titles.set(prefix + key, title)
}

group('base.get.base.players.', {
  kick: '踢出玩家', ban: '封禁玩家', unban: '解封玩家', clearcharacter: '清空玩家角色',
  password: '修改玩家密码', group: '调整玩家用户组', rename: '重命名玩家', uuid: '修改玩家 UUID',
  delete: '删除玩家账号', 'import.from.server': '从服务器导入角色',
})
group('base.post.base.', {
  'bans.duration': '调整封禁时长',
  'players.timed.ban': '封禁玩家', 'players.manage': '管理玩家账号', 'players.command': '执行玩家管理命令',
  'players.session.action': '管理玩家会话', 'players.session.login': '让玩家立即登录', 'players.import': '导入玩家角色',
  'world.start': '启动世界', 'plr.save': '保存角色文件', 'plr.delete': '删除角色文件',
  'presets.save': '保存角色预设', 'presets.delete': '删除角色预设',
  'groups.create': '创建用户组', 'groups.update': '更新用户组', 'groups.delete': '删除用户组',
  'groups.permission.add': '添加用户组权限', 'groups.permission.remove': '移除用户组权限',
})
group('accounts.', {
  'post.auth.login': '登录面板', 'post.auth.create.admin': '创建首个管理员', 'post.auth.change.password': '修改面板密码',
  'post.auth.accounts': '创建面板账户', 'delete.auth.accounts.username': '删除面板账户',
  'put.auth.accounts.username': '更新面板账户', 'post.auth.accounts.username.reset.password': '重置面板账户密码',
  'qq-password': '修改 QQ 绑定密码', 'identity.check': '验证账户身份',
  'groups.create': '创建账户组', 'groups.update': '更新账户组', 'groups.members': '调整账户组成员', 'groups.delete': '删除账户组',
  'presets.save': '保存权限预设', 'presets.update': '更新权限预设', 'presets.delete': '删除权限预设',
})
group('servers.', {
  'post.servers.order': '调整服务器排序', 'post.servers': '添加服务器', 'post.servers.test': '测试服务器连接',
  'put.servers.id': '更新服务器配置', 'delete.servers.id': '删除服务器', 'post.servers.id.test': '测试服务器连接',
  'post.servers.id.connect': '连接服务器', 'post.servers.id.disconnect': '断开服务器连接',
  'post.servers.id.command': '执行控制台命令', 'post.servers.id.broadcast': '发送服务器广播',
})
group('market.post.market.', {
  settings: '更新插件市场设置', enable: '调整插件启停状态', deploy: '下发插件', undeploy: '撤下插件',
  hostui: '更新宿主前端', favorite: '更新插件收藏', refresh: '刷新插件市场', install: '安装插件',
  update: '更新插件', uninstall: '卸载插件', tasks: '提交插件市场任务', 'tasks.control': '管理插件市场任务',
})
group('dimensions.', {
  'player-sessions.action': '管理维度入口会话', 'player-sessions.login': '让玩家立即登录', 'player-sessions.unban': '解封玩家',
  'main-city-world.upload': '上传主城世界', 'main-city-world.delete': '删除主城世界',
  'accounts.create': '创建维度账号', 'accounts.update': '更新维度账号', 'accounts.bind': '绑定维度账号',
  'accounts.preview': '预览维度账号导入', 'accounts.import': '导入维度账号', 'archives.import': '导入维度存档',
  'config.save': '更新维度配置', 'captcha-world.upload': '上传验证世界', 'captcha-world.delete': '删除验证世界',
  'maintenance-world.upload': '上传维护世界', 'maintenance-world.delete': '删除维护世界',
  'process.start': '启动维度代理', 'process.stop': '停止维度代理', 'process.restart': '重启维度代理',
  reconcile: '同步维度配置', switch: '切换玩家世界', kick: '踢出玩家', 'worlds.prepare': '准备维度世界',
  'worlds.check': '检查维度世界', 'worlds.cancel': '取消维度世界任务', 'admission.save': '更新维度准入设置',
})
group('history.', {
  query: '查询地图历史', area: '查询区域历史', preview: '预览地图回档', execute: '执行地图回档', cancel: '取消地图回档',
  undo: '撤销地图回档', 'retention.set': '更新历史保留规则', 'retention.prune': '清理地图历史', retry: '重试地图历史任务',
})
group('house.', {
  'config-save': '更新房屋配置', commands: '执行房屋命令', settings: '更新房屋设置', members: '调整房屋成员',
  export: '导出建筑', transfer: '转移建筑', import: '导入建筑', delete: '删除建筑',
})
group('file-manager.post.', {
  write: '保存文件', delete: '删除文件', 'upload.start': '开始上传文件', 'upload.chunk': '上传文件分块',
  'upload.finish': '完成文件上传', 'upload.cancel': '取消文件上传', transfer: '传输文件', 'saved.delete': '删除已保存文件',
  create: '新建文件或目录', move: '移动文件', copy: '复制文件', restore: '恢复文件',
})
group('automation.', {
  storage: '管理备份存储', upload: '上传开档地图', preview: '预览开档与备份任务', submit: '提交开档与备份任务',
  cancel: '取消开档与备份任务', restore: '恢复备份', resume: '恢复中断任务', preset: '保存开档方案',
})
group('qq-serve.', {
  'groups.enabled': '调整 QQ 群服务开关', 'groups.refresh': '刷新 QQ 群列表', 'groups.mappings.delete': '删除 QQ 群映射',
  'post.rendering': '更新 QQ 渲染设置', 'post.render-preview': '预览 QQ 渲染', 'post.test': '测试 QQ 服务', 'post.config': '更新 QQ 服务配置',
})
group('qq-bind.post.qq.bind.', {
  record: '编辑 QQ 绑定记录', lookup: '查询 QQ 绑定', 'nickname.refresh': '刷新 QQ 昵称', bind: '绑定 QQ',
  rebind: '换绑 QQ', transfer: '转移 QQ 绑定', unbind: '解除 QQ 绑定', batch: '批量处理 QQ 绑定',
  'playtime.refresh': '刷新游玩时长', config: '更新 QQ 绑定配置', 'token.rotate': '轮换 QQ 绑定令牌',
})
group('qqbind.', {
  bind: '绑定 QQ', register: '注册游戏账号', change_password: '修改玩家密码', rebind: '换绑 QQ', transfer: '转移 QQ 绑定',
  unbind: '解除 QQ 绑定', rename: '重命名玩家', delete: '删除 QQ 绑定记录', batch_unbind: '批量解除 QQ 绑定',
  import: '导入 QQ 绑定', 'nickname.refresh': '刷新 QQ 昵称', 'record.edit': '编辑 QQ 绑定记录',
  'config.set': '更新 QQ 绑定配置', 'token.rotate': '轮换 QQ 绑定令牌', official: '绑定 QQ 官方机器人账号',
})
group('task-scheduler.post.task.scheduler.', {
  'tasks.save': '保存自动任务', 'tasks.delete': '删除自动任务', 'tasks.run': '执行自动任务', push: '下发自动任务', adopt: '接管自动任务',
})
group('vote.admin.', { saveRendering: '更新投票渲染设置', previewRendering: '预览投票渲染' })
for (const prefix of ['vote.admin.', 'vote.round.']) group(prefix, {
  create: '创建投票', update: '更新投票', addOption: '添加投票选项', removeOption: '删除投票选项',
  close: '结束投票', archive: '归档投票', unarchive: '取消投票归档', delete: '删除投票',
})
for (const prefix of ['vote.player.', 'vote.']) group(prefix, {
  cast: '参与投票', propose: '提交投票提案', login: '登录投票页面', logout: '退出投票页面', import: '导入投票记录',
})
group('personal-permissions.', {
  grant: '授予个人权限', 'grant-batch': '批量授予个人权限', revoke: '撤销个人权限', 'revoke-batch': '批量撤销个人权限', cleanup: '清理个人权限',
})
group('account-attributes.', {
  'attributes.view': '查看账号属性', 'attributes.export': '导出账号属性',
  'purge.preview': '预览小号清理', 'purge.begin': '开始清理小号', 'purge.complete': '完成小号清理',
})
// Older plugin files stored local action names. Keep the original ID for exact event queries.
export function auditActionId(source, event) {
  if (source === 'personal-permissions' || source === 'account-attributes') {
    const qualified = source + '.' + event
    if (titles.has(qualified)) return qualified
  }
  return event
}
group('cross-version.', {
  save: '更新跨版本联机配置', download: '下载兼容包', enable: '启用兼容包', disable: '停用兼容包', delete: '删除兼容包',
})
group('', {
  'user.ban': '封禁玩家', 'user.unban': '解封玩家', 'unverified.ban': '封禁玩家',
  'config.anticheat.save': '更新反作弊配置', 'config.statuspanel.set': '更新状态面板',
  'status-panel.post.status.panel.config': '更新状态面板', 'status-panel.config.set': '更新状态面板',
  'status-panel.config.import': '导入状态面板配置', 'status-panel.push.manual': '下发状态面板配置',
  'anti-cheat.post.anticheat.check.anomaly': '检查物品异常', 'anti-cheat.post.tshock.itemscan': '扫描违禁物品',
  'anti-cheat.post.tshock.itemscan.by.id': '按 ID 检查违禁物品', 'anti-cheat.post.anticheat.presets.create': '创建反作弊预设',
  'base.patch.base.players.username': '修改玩家数据', 'base.ssc.save': '更新 SSC 设置',
  'account-attributes.execute': '清理关联小号', 'boss-limit.save': '更新 Boss 限制', 'boss-limit.release': '解除 Boss 限制',
  'challenger.save': '更新挑战者设置', 'curfew.config.save': '更新宵禁配置', 'emote-command.config.save': '更新表情指令',
  'fake-death-guard.write': '更新假死防护配置', 'reward-chest.change': '调整奖励箱',
  'apm.refresh': '刷新 APM 目录', 'apm.install': '安装 APM 插件', 'apm.uninstall': '卸载 APM 插件',
  'apm.bind': '关联 APM 配置页', 'apm.remove': '移除 APM 配置页',
  'config-anything.load': '加载插件配置', 'config-anything.register': '关联插件配置', 'config-anything.remove': '移除插件配置关联',
  'gameplay-settings.save': '更新玩法设置', 'gameplay-settings.reset': '重置玩法', 'gameplay-settings.assign': '调整玩家队伍',
  'init.post.setup.local.restart': '重启本机游戏服', 'init.post.setup.auto.read': '读取接入配置',
  'init.post.setup.auto.remote': '接入远程游戏服', 'init.post.setup.auto.verify': '验证游戏服接入',
  'legacy-import.post.legacy.import.run': '导入旧版数据', 'legacyImport.run': '导入旧版数据',
  'performance.api.capture': '采集性能数据', 'performance.api.marker': '添加性能标记', 'performance.api.profile': '调整性能分析',
  'promotion.post.promotion.config': '更新自动晋升配置', 'promotion.config.set': '更新自动晋升配置', 'promotion.post.promotion.push': '下发自动晋升配置',
  'qq-official.test': '测试 QQ 官方机器人', 'qq-official.config.save': '更新 QQ 官方机器人配置',
  'qq-official.identity.save': '更新 QQ 身份设置', 'qq-official.start': '启动 QQ 官方机器人', 'qq-official.stop': '停止 QQ 官方机器人',
  'onebot-bridge.post.config': '更新 OneBot 配置', 'onebot-bridge.post.test': '测试 OneBot 连接',
  'registration.config.save': '更新注册配置', 'registration.password-message.save': '更新密码提示',
  'risk-control.config.save': '更新风控配置', 'risk-control.kick': '踢出玩家', 'risk-control.refresh': '刷新风控数据',
  'shopui.config.save': '更新商店配置', 'task-scheduler.config.write': '更新自动任务配置',
  'task-scheduler.task.run': '执行自动任务', 'task-scheduler.config.push': '下发自动任务',
  'traffic-forward.probe': '测试流量转发', 'traffic-forward.config': '更新流量转发配置',
  'traffic-forward.credential': '更新转发凭据', 'traffic-forward.disconnect': '断开转发连接',
  'web.put.web.sidebar': '更新侧边栏布局', 'web.post.web.sidebar.icons.import': '导入侧边栏图标',
  'web.post.web.sidebar.icons.upload': '上传侧边栏图标', 'web.delete.web.sidebar.icons.hash': '删除侧边栏图标',
  'world-info.apply': '更新世界设置', 'world-info.spawn': '生成 NPC',
})

const anti = 'anti-cheat.post.anticheat.'
const antiSections = {
  'item.config': '物品规则', 'proj.config': '弹幕规则', 'item.abuse.set': '物品与多箱保护',
  'bugfix.set': '漏洞防护', enable: '检测开关', 'apply.defaults': '应用默认配置',
  'reset.defaults': '重置默认配置', 'presets.apply': '应用预设', penalties: '分级处罚与玩家次数',
}
for (const key of Object.keys(antiSections)) titles.set(anti + key, '更新反作弊配置')

const statusFields = { enabled: '启用状态', spacerWidth: '间距宽度', logLevel: '日志级别', panels: '面板内容', panelSpacers: '面板间距' }
const kinds = { item: '物品', proj: '弹幕', damage: '伤害' }
// These are submitted values. Only the status panel returns a confirmed changed-field list.
const protection = {
  'bugfix.set': {
    enabled: '防护总开关', autoBuildDetection: '自动建造检测', mapRevealDetection: '点亮全图检测',
    bossSummonConditions: 'Boss 召唤条件检测', chestFix: '宝箱修复', minionLimit: '召唤物限制',
    particleBlacklistKick: '黑名单粒子踢出', particleWhitelistReview: '白名单粒子审查',
  },
  'item.abuse.set': {
    multiChest: '多箱保护', itemFlood: '防物品洪水', dropRateLimit: '物品丢出限流',
    fishingReelLimit: '抛竿与渔获限制', rangeViolationThreshold: '越界阈值', rangeDistanceTiles: '距离限制（格）',
    dropsPerSecond: '物品每秒上限', luckyCoinDropsPerSecond: '钱币每秒上限', fishingReelIntervalMs: '渔获间隔（毫秒）',
  },
  'proj.config': { damageLimit: '伤害上限' },
}
const management = {
  clear: '清空玩家角色', clearAll: '清空全服角色', preview: '预览清空角色', create: '创建玩家账号',
  delete: '删除玩家账号', message: '发送玩家消息', teleport: '传送玩家', targets: '预览跨服修改目标',
  rename: '重命名玩家', uuid: '修改玩家 UUID',
}
const sessions = { message: '发送玩家消息', challenge: '要求玩家重新验证', kick: '踢出玩家', ban: '封禁玩家' }
const rewards = { init: '初始化奖励箱', clear: '清空奖励箱', add: '添加奖励箱', edit: '编辑奖励箱', remove: '移除奖励箱' }
const storage = {
  inspect: '检查备份存储', browse: '浏览备份目录', capacity: '检查备份容量', save: '设置备份存储',
  worker: '管理备份执行器', list: '查询备份列表', verify: '校验备份', protect: '调整备份保护', delete: '删除备份',
}
const sessionEvents = new Set(['dimensions.player-sessions.action', 'base.post.base.players.session.action'])
const statusEvent = 'status-panel.post.status.panel.config'
const banEvent = 'base.get.base.players.ban'
const timedBanEvent = 'base.post.base.players.timed.ban'
const changeDurationEvent = 'base.post.base.bans.duration'
const unbanEvent = 'base.get.base.players.unban'
const playerCommand = 'base.post.base.players.command'
const short = (value, size = 200) => typeof value === 'string' ? value.trim().slice(0, size) : ''
const label = (table, key) => typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : ''
const integerField = value => (typeof value === 'string' || typeof value === 'number') && /^[0-9]{1,10}$/.test(value) ? Number(value) : undefined

// Extract only named fields, never persist a config snapshot, command, session ID or arbitrary request body.
export function auditFields(event, req, response) {
  const body = req.body || {}, query = req.query || {}
  const fields = {}
  if (event === statusEvent && Array.isArray(response?.changed)) {
    fields.changed = response.changed.filter(key => label(statusFields, key))
    if (fields.changed.includes('enabled') && typeof response.config?.enabled === 'boolean') fields.enabled = response.config.enabled
  }
  if (event === banEvent || event === timedBanEvent || event === 'base.get.base.players.kick') {
    const input = event === timedBanEvent ? body : query
    if (short(input.reason)) fields.reason = short(input.reason)
    if (event !== 'base.get.base.players.kick') {
      fields.permanent = event === banEvent && input.durationSeconds === undefined
      if (!fields.permanent && integerField(input.durationSeconds) > 0) fields.durationSeconds = Number(input.durationSeconds)
    }
  }
  if (event === changeDurationEvent) {
    if (['extend', 'until', 'reban'].includes(body.mode)) fields.mode = body.mode
    if (Number.isSafeInteger(body.untilMs) && body.untilMs > 0 && body.untilMs <= 253402300799999) fields.untilMs = body.untilMs
    if (typeof body.permanent === 'boolean') fields.permanent = body.permanent
    if (body.permanent === false && integerField(body.durationSeconds) > 0) fields.durationSeconds = Number(body.durationSeconds)
  }
  if (event === unbanEvent) fields.ticket = integerField(query.ticket)
  if (event === 'dimensions.player-sessions.unban' && typeof body.id === 'string' && /^[a-f0-9-]{36}$/i.test(body.id)) fields.banId = body.id
  if (sessionEvents.has(event) && label(sessions, body.action)) {
    fields.operation = body.action
    if (body.action === 'ban' && ['ip', 'uuid'].includes(body.identifierKind)) fields.identifierKind = body.identifierKind
    if (Number.isInteger(body.index)) fields.playerIndex = body.index
  }
  if (event === 'reward-chest.change' && label(rewards, body.action)) fields.operation = body.action
  if (event === 'automation.storage' && label(storage, body.action)) fields.operation = body.action
  if (event === playerCommand && body.give !== undefined) {
    fields.operation = 'give'
    fields.target = short(body.give?.player)
    if (Array.isArray(body.give?.items)) fields.items = body.give.items.slice(0, 100)
      .filter(item => Number.isInteger(item?.id) && Number.isInteger(item?.amount))
      .map(({ id, amount }) => ({ id, amount }))
  }
  if (event.startsWith('market.post.market.') && short(body.name)) fields.target = short(body.name)
  if (event === 'market.post.market.enable') fields.enabled = body.enabled !== false
  if (event.startsWith(anti)) {
    const section = event.slice(anti.length)
    if (Object.hasOwn(protection, section)) {
      const submitted = {}
      for (const key of Object.keys(protection[section])) {
        const v = key === 'damageLimit' ? body['伤害上限'] ?? body.damageLimit : body[key]
        if (typeof v === 'boolean' || Number.isSafeInteger(v)) submitted[key] = v
      }
      if (Object.keys(submitted).length) fields.submitted = submitted
    }
    if (label(kinds, body.kind)) fields.kind = body.kind
    if (event === anti + 'enable' || event === anti + 'apply.defaults') {
      for (const kind of ['item', 'proj']) {
        const enabled = body[kind + 'Enabled'] ?? (body[kind] === true ? true : undefined)
        if (typeof enabled === 'boolean') fields[kind + 'Enabled'] = enabled
      }
    }
    if (event === anti + 'item.config' && query.plans === '1') fields.itemPlans = true
  }
  return fields
}

function duration(seconds) {
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return '限时封禁'
  for (const [scale, unit] of [[86400, '天'], [3600, '小时'], [60, '分钟'], [1, '秒']]) {
    if (seconds % scale === 0) return '限时 ' + seconds / scale + ' ' + unit
  }
}

export function describeAudit(event, value) {
  let title = titles.get(event)
  const notes = []
  if (event === 'status-panel.push.manual' && Number.isSafeInteger(value.okCount) && Number.isSafeInteger(value.total)) {
    notes.push('下发成功 ' + value.okCount + ' / ' + value.total)
  }
  if (event === 'status-panel.config.import') {
    if (typeof value.enabled === 'boolean') notes.push(value.enabled ? '面板已开启' : '面板已关闭')
    if (Array.isArray(value.panels)) notes.push(value.panels.length + ' 个面板')
  }
  if (event.startsWith('account-attributes.attributes.') && Number.isSafeInteger(value.total)) {
    notes.push('共 ' + value.total + ' 条')
  }
  if (event === 'personal-permissions.grant' || event === 'personal-permissions.revoke') notes.push(short(value.params?.permission))
  if (event.startsWith('personal-permissions.') && Number.isSafeInteger(value.result?.success) && Number.isSafeInteger(value.result?.failed)) {
    notes.push('成功 ' + value.result.success + ' 项', '失败 ' + value.result.failed + ' 项')
  }
  if (event === 'server.test' && typeof value.detail?.success === 'boolean') notes.push(value.detail.success ? '连接成功' : '连接失败')
  if (event === 'server.update' || event === 'vote.round.update') {
    const names = { name: '名称', host: '地址', port: '端口', note: '备注', enabled: '启用状态', crossChat: '跨服聊天',
      crossChatPrefix: '跨服前缀', crossChatColor: '跨服颜色', syncQQAccounts: 'QQ 账号同步', syncUUID: 'UUID 同步',
      title: '标题', description: '说明', endAt: '结束时间' }
    const keys = value.detail?.changedKeys
    if (keys && typeof keys === 'object') notes.push(Object.values(keys).map(key => label(names, key)).filter(Boolean).join('、'))
  }
  if (event === 'base.post.base.players.manage') title = label(management, value.operation) || title
  if (event === 'reward-chest.change') title = label(rewards, value.operation) || title
  if (event === 'automation.storage') title = label(storage, value.operation) || title
  if (sessionEvents.has(event)) {
    title = label(sessions, value.operation) || title
    notes.push(event.startsWith('dimensions.') ? '维度入口' : '游戏服会话')
    if (['ip', 'uuid'].includes(value.identifierKind)) notes.push(value.identifierKind.toUpperCase())
    if (Number.isInteger(value.playerIndex)) notes.push('玩家槽位 ' + value.playerIndex)
  }
  if (event === playerCommand && value.operation === 'give') {
    title = '给予玩家物品'
    if (Array.isArray(value.items)) {
      const items = value.items.filter(item => Number.isInteger(item?.id) && Number.isInteger(item?.amount))
      notes.push(items.slice(0, 3).map(item => '#' + item.id + ' × ' + item.amount).join('、'))
      if (items.length > 3) notes.push('共 ' + items.length + ' 种')
    }
  }
  if (event === 'legacy-import.post.legacy.import.run' && (value.dryRun === true || value.note?.startsWith?.('仅预览')))
    title = '预览旧版数据导入'
  if (event === 'init.post.setup.auto.remote') title = '生成远程接入配置'
  if (event === 'market.post.market.enable' && typeof value.enabled === 'boolean') title = value.enabled ? '启用插件' : '停用插件'
  if (event.startsWith('config-anything-')) {
    const action = event.split('.').at(-1)
    title = label({ write: '更新外部插件配置', reload: '重载外部插件配置', 'hot-reload': '热重载外部插件' }, action)
  }
  const parameters = []
  if (event.startsWith(anti)) {
    const section = event.slice(anti.length)
    notes.push(value.itemPlans === true ? '物品规则方案' : label(antiSections, section))
    notes.push(label(kinds, value.kind))
    if (value.submitted && Object.hasOwn(protection, section)) {
      for (const [key, name] of Object.entries(protection[section])) {
        const field = value.submitted[key]
        if (typeof field === 'boolean') parameters.push(name + (field ? '开启' : '关闭'))
        else if (Number.isSafeInteger(field)) parameters.push(name + ' ' + field)
      }
      if (parameters.length) notes.push(parameters.length > 2 ? '提交 ' + parameters.length + ' 项设置' : parameters.join('、'))
    }
    for (const kind of ['item', 'proj']) {
      const enabled = value[kind + 'Enabled']
      if (typeof enabled === 'boolean') notes.push(kinds[kind] + (section === 'enable' ? (enabled ? '开启' : '关闭') : ''))
    }
  }
  if (title === '更新状态面板' && Array.isArray(value.changed)) {
    const fields = value.changed.map(key => key === 'enabled' && typeof value.enabled === 'boolean'
      ? (value.enabled ? '开启面板' : '关闭面板') : label(statusFields, key)).filter(Boolean)
    notes.push(value.changed.length ? fields.join('、') : '配置无变化')
  }
  if (event === changeDurationEvent) {
    if (value.mode === 'reban') title = '重新封禁'
    if (value.permanent === true) notes.push('永久封禁')
    else if (value.mode === 'extend') notes.push(duration(value.durationSeconds).replace(/^限时/, '延长'))
    else if (Number.isSafeInteger(value.untilMs)) notes.push('到期时间 ' + new Date(value.untilMs).toLocaleString('zh-CN'))
  }
  if (event === timedBanEvent || event === banEvent) {
    if (event === timedBanEvent || value.permanent === false) notes.push(duration(value.durationSeconds))
    else if (value.permanent === true) notes.push('永久封禁')
  }
  if (title === '封禁玩家' || title === '踢出玩家') notes.push(short(value.reason ?? value.detail?.reason))
  if (title === '解封玩家') {
    const ticket = integerField(value.ticket ?? value.detail?.ticket)
    if (ticket !== undefined) notes.push('封禁票号 #' + ticket)
    if (event === 'dimensions.player-sessions.unban') notes.push('维度入口', short(value.banId))
  }
  return { title: title || short(value.title) || event, summary: notes.filter(Boolean).join(' · '),
    ...(parameters.length > 2 ? { parameters } : {}) }
}
