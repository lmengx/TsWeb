// QQ documents an empty success body for PUT /interactions/{id}. The SDK's
// generic JSON client rejects that successful response, so handle ACK explicitly.
export async function acknowledgeInteraction(bot, id, code, request = fetch) {
  if (typeof id !== 'string' || !id || id.length > 256 || ![0, 1, 2, 3, 4, 5].includes(code)) throw new Error('按钮确认参数无效')
  const token = await bot.api.getToken()
  const response = await request(`https://api.bot.qq.com/interactions/${encodeURIComponent(id)}`, {
    method: 'PUT', headers: { Authorization: `QQBot ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }), signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const bizCode = Number(body.code ?? body.err_code) || undefined
    throw Object.assign(new Error(`QQ 按钮确认失败（HTTP ${response.status}${bizCode ? `，平台码 ${bizCode}` : ''}）`), { httpStatus: response.status, bizCode })
  }
  return { httpStatus: response.status }
}
