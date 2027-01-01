import NetworkText from '@popstarfreas/packetfactory/networktext'

export type FailureRole = 'default' | 'fallback' | 'switch' | 'current'
export type FailureStage = 'connecting' | 'password' | 'handshake' | 'playing'
export interface ConnectionFailure {
  targetId: string
  targetName: string
  attemptId: string
  role: FailureRole
  stage: FailureStage
  code: string
  retryable: boolean
  reason: NetworkText
}

// Keep localization keys and nested substitutions on the wire. Rendering them
// into strings here would use the proxy's language instead of the client's.
export function copyNetworkText(value: any): NetworkText {
  const budget = { characters: 2048, nodes: 64 }
  const copy = (row: any, depth: number): NetworkText => {
    if (!row || typeof row.text !== 'string' || (depth === 0 && !row.text.trim()) || ![0, 1, 2].includes(row.mode)) throw new Error('invalid')
    const substitutions = row.substitutionList ?? []
    if (!Array.isArray(substitutions)) throw new Error('invalid')
    if (depth > 8 || budget.nodes-- <= 0 || row.text.length > budget.characters || substitutions.length > 32) throw new Error('too_long')
    budget.characters -= row.text.length
    return new NetworkText(row.mode, row.text, row.mode === 0 ? undefined : substitutions.map((child: any) => copy(child, depth + 1)))
  }
  try { return copy(value, 0) }
  catch (error) { return new NetworkText(0, (error as Error).message === 'too_long' ? '子服拒绝原因过长，请联系管理员查看子服日志。' : '子服未提供有效的拒绝原因') }
}

export function joinNetworkText(parts: Array<string | NetworkText>): NetworkText {
  return new NetworkText(1, parts.map((_, index) => `{${index}}`).join(''), parts.map(part => typeof part === 'string' ? new NetworkText(0, part) : part))
}

// Only explicit vanilla localization keys are classified. Third-party literal
// text is retained as-is and is never guessed to be a ban/password/full error.
export function backendRejection(value: any) {
  const reason = copyNetworkText(value)
  if (reason.mode === 2 && ['Net.WrongPassword', 'Net.PasswordIncorrect'].includes(reason.text)) return { code: 'password_incorrect', retryable: false, reason }
  if (reason.mode === 2 && reason.text === 'Net.ServerFull') return { code: 'server_full', retryable: true, reason }
  return { code: 'backend_rejected', retryable: false, reason }
}

export function transportFailure(code: string, stage: FailureStage) {
  const rows: Record<string, [string, string]> = {
    server_connection_refused: ['connect_refused', '连接被拒绝（目标服务器可能未启动）'],
    server_socket_timeout: ['connect_timeout', stage === 'playing' ? '连接超时中断' : '连接超时'],
    server_connection_reset: ['connection_reset', '连接被重置'],
    server_invalid_packet_length: ['protocol_error', '子服返回了无效的协议数据'],
    server_socket_error: ['network_error', '发生网络连接错误'],
  }
  const [failureCode, text] = rows[code] ?? ['connection_lost', stage === 'playing' ? '连接已中断' : '连接在完成进入前被关闭']
  return { code: failureCode, retryable: true, reason: new NetworkText(0, text) }
}

export function failureLine(failure: ConnectionFailure): NetworkText {
  const prefix = failure.role === 'fallback' ? '备用世界' : failure.role === 'switch' ? '目标世界' : '世界'
  return joinNetworkText([`${prefix}「${failure.targetName}」：`, failure.reason])
}

export function failureMessage(failures: ConnectionFailure[], exhausted: boolean): NetworkText {
  const rows = failures.length > 8 ? [failures[0], ...failures.slice(-7)] : failures
  const parts: Array<string | NetworkText> = [rows[0]?.stage === 'playing' ? '游戏连接已中断。\n' : '无法进入服务器。\n']
  rows.forEach((row, index) => { if (index) parts.push('\n'); parts.push(failureLine(row)) })
  const destinations = rows[0]?.role === 'current' || rows[0]?.role === 'switch' ? '备用世界' : '默认或备用世界'
  parts.push(exhausted ? `\n当前没有可接入的${destinations}，请稍后重新连接。` : rows.at(-1)?.code === 'password_incorrect' ? '\n请重新连接并输入正确的世界密码。' : '\n请检查提示后重新连接；如需帮助，请联系管理员。')
  return joinNetworkText(parts)
}
