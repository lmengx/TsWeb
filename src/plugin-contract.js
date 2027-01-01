/** Package metadata is checked before an installed version is stopped. */
export function pluginCompatibility(pkg) {
  if (pkg.tsweb?.accessApi !== 1) return '缺少 tsweb.accessApi=1 权限契约声明，请获取适配当前宿主的插件包'
  if (pkg.tsweb?.client && pkg.tsweb.clientApi !== 2) return '前端插件必须声明 tsweb.clientApi=2（Vue 插件协议）'
  if (pkg.tsweb?.receiverProtocol != null && pkg.tsweb.receiverProtocol !== 2) return '不支持的游戏接收端协议，当前支持 receiverProtocol=2'
  return null
}

export function compareVersions(a, b) {
  const parse = value => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.exec(String(value || ''))
  const left = parse(a), right = parse(b)
  if (!left || !right) return null
  for (let i = 1; i <= 3; i++) {
    const difference = Number(left[i]) - Number(right[i])
    if (difference) return Math.sign(difference)
  }
  if (left[4] === right[4]) return 0
  if (!left[4]) return 1
  if (!right[4]) return -1
  const l = left[4].split('.'), r = right[4].split('.')
  for (let i = 0; i < Math.max(l.length, r.length); i++) {
    if (l[i] === r[i]) continue
    if (l[i] === undefined) return -1
    if (r[i] === undefined) return 1
    const ln = /^\d+$/.test(l[i]), rn = /^\d+$/.test(r[i])
    if (ln && rn) return Math.sign(Number(l[i]) - Number(r[i]))
    if (ln !== rn) return ln ? -1 : 1
    return l[i] < r[i] ? -1 : 1
  }
  return 0
}
