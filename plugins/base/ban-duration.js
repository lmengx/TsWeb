// 面板与浏览器共用。永久封禁走独立分支，非法时长不能降级为永久。
export const MAX_BAN_SECONDS = 36500 * 86400

export function validateBanSeconds(raw) {
  if (typeof raw !== 'number' && !(typeof raw === 'string' && /^[0-9]+$/.test(raw)))
    throw new Error('封禁时长必须是正整数秒')
  const seconds = Number(raw)
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > MAX_BAN_SECONDS)
    throw new Error('封禁时长必须是正整数秒，最长 36500 天')
  return seconds
}
