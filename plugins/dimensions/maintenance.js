// Maintenance is an admission decision owned by the proxy, never a client kick.
export const virtualWorldDefaults = () => ({ source: 'builtin', assetId: '', spawnX: null, spawnY: null })
export const maintenanceDefaults = () => ({ enabled: false, mode: 'reject', message: '服务器正在维护，请稍后再试。', until: null, world: virtualWorldDefaults() })
export const maintenanceActive = (target, now = Date.now()) => target?.maintenance?.enabled === true && (target.maintenance.until == null || target.maintenance.until > now)

export function validateMaintenance(value) {
  const invalid = message => { throw Object.assign(new Error(message), { status: 400 }) }
  if (value === undefined) return maintenanceDefaults()
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('维护配置格式无效')
  const defaults = maintenanceDefaults()
  if (typeof value.enabled !== 'boolean') invalid('请选择是否启用子服维护')
  if (!['reject', 'world'].includes(value.mode ?? defaults.mode)) invalid('维护处理方式须为提示拒绝或虚拟世界')
  const message = value.message ?? defaults.message
  if (typeof message !== 'string' || !message.trim() || message.trim().length > 500) invalid('维护提示须为 1 至 500 个字符')
  const until = value.until ?? null
  if (until !== null && (!Number.isSafeInteger(until) || until < 0 || until > 8640000000000000)) invalid('维护结束时间无效')
  const world = value.world ?? virtualWorldDefaults()
  if (!world || typeof world !== 'object' || Array.isArray(world) || !['builtin', 'trb', 'tsb'].includes(world.source)) invalid('维护世界来源须为内置世界或 TSB/TRB 建筑')
  if (typeof world.assetId !== 'string' || (world.assetId && !/^[a-f0-9]{64}$/.test(world.assetId)) || (world.source !== 'builtin' && !world.assetId)) invalid('请先上传并选择维护世界的 TSB/TRB 建筑')
  const spawnX = world.spawnX ?? null, spawnY = world.spawnY ?? null
  if ((spawnX === null) !== (spawnY === null) || (spawnX !== null && (!Number.isInteger(spawnX) || !Number.isInteger(spawnY) || spawnX < 0 || spawnX > 1023 || spawnY < 0 || spawnY > 1023))) invalid('维护世界出生点 X、Y 须同时填写 0 至 1023 的整数，或同时留空')
  return { enabled: value.enabled, mode: value.mode ?? defaults.mode, message: message.trim(), until, world: { source: world.source, assetId: world.assetId, spawnX, spawnY } }
}
