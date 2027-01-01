// Reject at admission; never normalize an account's identity.
const forbidden = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u
const reserved = /^(all|help|me|server)$/i

export function nameRejection(name) {
  if (typeof name !== 'string' || name.length < 1 || name.length > 20) return '玩家名必须为 1–20 个 UTF-16 字符'
  if (forbidden.test(name)) return '玩家名包含控制符、换行或不可见格式字符'
  if (name !== name.trim() || !name.trim()) return '玩家名不能有首尾空白或全部为空白'
  if (name === '*') return '玩家名不能使用 *'
  if (reserved.test(name)) return '玩家名不能使用保留名称 all、help、me、server'
  return null
}

export function displayName(name) {
  return String(name ?? '').slice(0, 80).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, c => {
    const hex = c.codePointAt(0).toString(16).toUpperCase()
    return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, '0')}`
  })
}

export function assertPlayerName(name, fail) {
  const reason = nameRejection(name)
  if (reason) throw fail(400, '用户名被拒绝：' + reason)
}
