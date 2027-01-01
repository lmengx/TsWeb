import { validateConfig } from '../plugins/dimensions/config.js'
// Fast routing edits retain the extended policy but never replace a binding.
function applyAdvanced(config, { settings, worlds = {} }) {
  const next = validateConfig(settings)
  const bound = config.targets
  config.targets = next.targets.map((row) => {
    const t = bound.find((t) => t.id === row.id && t.serverId === row.serverId)
    if (!t) bad('新绑定尚未完成配对')
    if ((t.archiveGroupId ?? '') !== row.archiveGroupId) t.sscMode = row.archiveGroupId ? 'shared' : 'local'
    Object.assign(t, row, { maintenancePreparedWorld: worlds.maintenance?.[t.id] })
    return t
  })
  Object.assign(config, {
    enabled: next.enabled,
    listenHost: next.listenHost,
    listenPort: next.listenPort,
    centerBaseUrl: next.centerBaseUrl,
    identity: next.identity,
    captchaEnabled: next.captchaEnabled,
    captchaWorld: next.captchaWorld,
    captchaPreparedWorld: worlds.captcha,
    mainCityPreparedWorld: worlds.city,
  })
}
const bad = (message) => {
  throw Object.assign(Error(message), { status: 400 })
}
const int = (value, min, max, label) =>
  Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : bad(label + '须在 ' + min + ' 到 ' + max + ' 之间')
export function readPolicy(config) {
  return {
    connectionLimit: config.connectionLimit,
    connectionRate: config.connectionRate,
    connectTimeoutMs: config.connectTimeoutMs,
    routingMode: config.routingMode === 'weight' ? 'weight' : 'fill',
    fallbackId: config.fallbackId ?? '',
    chatRate: config.identity.chatRate ?? 2,
    targets: config.targets.map((t) => ({
      id: t.id,
      name: t.name,
      entry: !!t.entry,
      hidden: !!t.hidden,
      distributionValue: t.distributionValue ?? 10,
    })),
  }
}
export function applyPolicy(base, input) {
  if (!input) return base
  const config = structuredClone(base)
  if (input.advanced) applyAdvanced(config, input.advanced)
  if (!['fill', 'weight'].includes(input.routingMode)) bad('分配模式无效')
  config.routingMode = input.routingMode
  config.connectionLimit = int(input.connectionLimit, 1, 100, '每个 IP 的连接上限')
  config.connectionRate = int(input.connectionRate, 1, 1000, '连接频率')
  config.connectTimeoutMs = int(input.connectTimeoutMs, 3000, 60000, '切服超时（毫秒）')
  config.identity.chatRate = int(input.chatRate, 0, 120, '聊天限速')
  if (!Array.isArray(input.targets) || input.targets.length !== config.targets.length) bad('子服列表已变化')
  const names = new Set()
  for (const t of config.targets) {
    const row = input.targets.find((r) => r?.id === t.id)
    if (
      !row ||
      typeof row.entry !== 'boolean' ||
      typeof row.hidden !== 'boolean' ||
      typeof row.name !== 'string'
    )
      bad('子服数据不完整')
    const name = row.name.trim()
    if (!name || name.length > 60 || /[\x00-\x1f\[\]]/.test(name) || names.has(name))
      bad('世界名称须唯一且为 1–60 个普通字符')
    names.add(name)
    Object.assign(t, {
      entry: row.entry,
      hidden: row.hidden,
      name,
      distributionValue: int(row.distributionValue, 1, 100000, '分配值'),
    })
  }
  // Fill follows the operator's order, including after a worker reload.
  config.targets = input.targets.map((row) => config.targets.find((t) => t.id === row.id))
  const usable = (t) => t.enabled
  if (config.enabled !== false && !config.targets.some((t) => usable(t) && t.entry))
    bad('请至少保留一个可用的默认入口')
  if (config.enabled !== false && !config.targets.some((t) => usable(t) && t.id === input.fallbackId))
    bad('回退世界不可用')
  config.fallbackId = input.fallbackId
  return config
}
