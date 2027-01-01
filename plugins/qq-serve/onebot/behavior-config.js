export const behaviorDefaults = () => ({
  lotteryEnabled: false,
  lotteryAdminsOnly: true,
  welcomeEnabled: false,
  welcomeText: '欢迎加入服务器群！\n发送 help 获取帮助。',
  recallPasswordEnabled: false,
})

export function normalizeBehavior(input, base = behaviorDefaults()) {
  if (input === undefined) return { ...behaviorDefaults(), ...base }
  const invalid = message => Object.assign(new Error(message), { status: 400 })
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('OneBot 群内功能配置格式无效')
  const next = { ...behaviorDefaults(), ...base }
  for (const key of ['lotteryEnabled', 'lotteryAdminsOnly', 'welcomeEnabled', 'recallPasswordEnabled']) {
    if (input[key] === undefined) continue
    if (typeof input[key] !== 'boolean') throw invalid('OneBot 功能开关必须为布尔值')
    next[key] = input[key]
  }
  if (input.welcomeText !== undefined) {
    if (typeof input.welcomeText !== 'string' || input.welcomeText.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.welcomeText)) throw invalid('欢迎语最多 500 字，不能包含控制字符')
    next.welcomeText = input.welcomeText.trim()
  }
  if (next.welcomeEnabled && !next.welcomeText) throw invalid('开启入群欢迎时，请填写欢迎语')
  return next
}
