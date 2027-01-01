const bad = message => { throw Object.assign(new Error(message), { status: 400 }) }
const choice = (value, values, label) => values.includes(value) ? value : bad(label + '无效')
const bool = (value, fallback, label) => value === undefined ? fallback : typeof value === 'boolean' ? value : bad(label + '须为开关')
const text = (value, fallback, max, label) => value === undefined ? fallback : typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : bad(label + '无效')
const number = (value, fallback, min, max, label) => value === undefined ? fallback : Number.isSafeInteger(value) && value >= min && value <= max ? value : bad(label + '无效')
const world = value => {
  const row = value ?? { source: 'builtin', assetId: '', spawnX: null, spawnY: null }
  choice(row.source, ['builtin', 'trb', 'tsb'], '主城建筑来源')
  if (typeof row.assetId !== 'string' || (row.source !== 'builtin' && !/^[a-f0-9]{64}$/.test(row.assetId))) bad('请先上传主城建筑')
  const x = row.spawnX ?? null, y = row.spawnY ?? null
  if ((x === null) !== (y === null)) bad('主城出生点 X、Y 须同时填写')
  if (x !== null) { number(x, null, 0, 1023, '出生点 X'); number(y, null, 0, 1023, '出生点 Y') }
  return { source: row.source, assetId: row.assetId, spawnX: x, spawnY: y }
}
export const identityDefaults = () => ({
  enabled: false, uuidLimit: 1, singleSession: true,
  unregistered: 'auto', registrationGroup: 'default', guestGroup: 'guest',
  whitelistMessage: '本服仅限白名单进入，请先联系管理添加qq群获取账户',
  loginLocation: 'before', loginMethod: 'password', passwordFailure: '密码错误，请重新连接后重试',
  loginPrompt: '请使用 /login 密码 验证中心账号。密码不会作为聊天发送。',
  unverifiedChat: true, unverifiedChannels: [], chatRate: 2, verifiedDestination: 'last',
  mainCity: { enabled: false, virtual: true, targetId: '', world: world() },
  archiveGroups: [], channels: [], notificationGroups: [],
})
export function validateIdentity(input = {}, targets = []) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) bad('中心账号配置无效')
  const d = identityDefaults(), out = { ...d }
  for (const k of ['enabled', 'singleSession', 'unverifiedChat']) out[k] = bool(input[k], d[k], k)
  out.uuidLimit = number(input.uuidLimit, 1, 1, 100, 'UUID 记录上限')
  out.chatRate = number(input.chatRate, 2, 0, 120, '未验证聊天每分钟条数')
  out.unregistered = choice(input.unregistered ?? d.unregistered, ['auto', 'qq', 'kick'], '未注册玩家策略')
  out.loginLocation = choice(input.loginLocation ?? d.loginLocation, ['before', 'mainCity'], '验证位置')
  out.loginMethod = choice(input.loginMethod ?? d.loginMethod, ['password', 'qq'], '验证方式')
  out.verifiedDestination = choice(input.verifiedDestination ?? d.verifiedDestination, ['mainCity', 'last'], '验证后去向')
  for (const k of ['registrationGroup', 'guestGroup']) out[k] = text(input[k], d[k], 100, k)
  for (const k of ['whitelistMessage', 'passwordFailure', 'loginPrompt']) out[k] = text(input[k], d[k], 500, k)
  const city = input.mainCity ?? d.mainCity
  out.mainCity = { enabled: bool(city.enabled, false, '使用主城'), virtual: bool(city.virtual, true, '虚拟主城'), targetId: typeof city.targetId === 'string' ? city.targetId : '', world: world(city.world) }
  if (out.mainCity.enabled && !out.mainCity.virtual && !targets.some(t => t.id === out.mainCity.targetId && t.enabled)) bad('真实主城须选择已启用的服务器')
  if (out.enabled && !out.mainCity.enabled && (out.loginLocation === 'mainCity' || out.unregistered === 'qq' || out.verifiedDestination === 'mainCity')) bad('当前注册、验证或路由策略需要启用主城')
  const ids = new Set()
  if (!Array.isArray(input.archiveGroups ?? []) || (input.archiveGroups ?? []).length > 64) bad('共享存档组最多 64 个')
  out.archiveGroups = (input.archiveGroups ?? []).map(g => {
    if (!g || !/^[a-zA-Z0-9_-]{1,64}$/.test(g.id) || ids.has(g.id)) bad('共享存档组标识无效或重复')
    ids.add(g.id); return { id: g.id, name: text(g.name, undefined, 60, '存档组名称') }
  })
  for (const t of targets) if (t.archiveGroupId && !ids.has(t.archiveGroupId)) bad('子服选择的共享存档组不存在')
  const channels = new Set(), targetIds = new Set(targets.map(t => t.id))
  if (!Array.isArray(input.channels ?? []) || (input.channels ?? []).length > 64) bad('聊天频道最多 64 个')
  out.channels = (input.channels ?? []).map(c => {
    if (!c || !/^[a-zA-Z0-9_-]{1,64}$/.test(c.id) || channels.has(c.id) || !Array.isArray(c.members) || c.members.length > 33) bad('聊天频道无效或重复')
    channels.add(c.id); const members = new Set()
    return { id: c.id, name: text(c.name, undefined, 60, '频道名称'), members: c.members.map(m => {
      if (!m || (m.targetId !== '$mainCity' && !targetIds.has(m.targetId)) || members.has(m.targetId)) bad('频道服务器不存在或重复')
      members.add(m.targetId)
      const affix = key => { const v = m[key] ?? ''; if (typeof v !== 'string' || v.length > 100 || /[\x00-\x1f]/.test(v)) bad('频道前后缀无效'); return v }
      return { targetId: m.targetId, prefix: affix('prefix'), suffix: affix('suffix') }
    }) }
  })
  if (!Array.isArray(input.unverifiedChannels ?? []) || (input.unverifiedChannels ?? []).some(id => !channels.has(id))) bad('未验证聊天须选择已有频道')
  out.unverifiedChannels = [...new Set(input.unverifiedChannels ?? [])]
  if (!Array.isArray(input.notificationGroups ?? []) || (input.notificationGroups ?? []).some(g => typeof g !== 'string' || !g || g.length > 200)) bad('QQ 通知群配置无效')
  out.notificationGroups = [...new Set(input.notificationGroups ?? [])]
  return out
}
