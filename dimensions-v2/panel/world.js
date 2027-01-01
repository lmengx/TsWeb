// Service traffic is confined to explicitly registered private networks.
export function privateIp(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value))
    return false
  const octets = value.split('.').map(Number)
  const [a, b] = octets
  return (
    octets.every((x) => x <= 255) &&
    (a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))
  )
}
// Older plans only had a group string. Never infer a shared group for local SSC.
export function storageMode({ sscMode, group = '' }) {
  const mode = sscMode ?? (group ? 'shared' : 'client')
  if (
    !['client', 'local', 'shared'].includes(mode) ||
    typeof group !== 'string' ||
    (mode === 'shared' ? !/^[a-z][a-z0-9_-]{0,31}$/.test(group) : group !== '')
  )
    throw Error('共享 SSC 必须指定有效的存档组，独立 SSC 和客户端角色请留空')
  return mode
}
