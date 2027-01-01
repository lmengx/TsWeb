// Chinese password commands may omit the space before their arguments. Keep
// English commands delimited so ordinary words such as "passwordless" stay text.
export const isPasswordCommand = name => ['改密码', '修改密码', 'password'].includes(name)

export function parsePasswordCommand(content) {
  const text = String(content ?? '').trim().replace(/^\//, '')
  const match = /^(修改密码|改密码)([\s\S]*)$/.exec(text) || /^(password)(?:\s+([\s\S]*))?$/i.exec(text)
  if (!match) return null
  return { name: match[1].toLowerCase(), args: (match[2] || '').trim().split(/\s+/).filter(Boolean) }
}
