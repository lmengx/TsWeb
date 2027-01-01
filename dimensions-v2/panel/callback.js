// A reverse proxy may strip the prefix. The TShock bridge appends the
// /tsweb/dimensions/:id suffix to this base, as it did in 1.x.
export function centerAddress(value = '') {
  if (value === '') return ''
  const invalid = () =>
    Object.assign(Error('中心回连地址须为不含凭据、查询或片段的 HTTP 或 HTTPS 地址'), { status: 400 })
  if (typeof value !== 'string' || value.length > 2048 || /[?#]/.test(value)) throw invalid()
  let url
  try {
    url = new URL(value)
  } catch {
    throw invalid()
  }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password)
    throw invalid()
  return url.href.replace(/\/+$/, '')
}

// Forward only the fixed bridge endpoint. The kernel owns the current key and
// the enabled bindings, including additions and retirements after TSWeb startup.
export function mountCenterTransport(app, port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('无效网关')
  const relay = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const id = req.params.targetId
    const authorization = req.headers.authorization
    if (
      typeof authorization !== 'string' ||
      !/^Bearer [a-f0-9]{64}$/.test(authorization) ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(id)
    )
      return res.status(401).json({ error: '无效的子服身份' })
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))
      return res.status(400).json({ error: '无效子服请求' })
    try {
      const body = JSON.stringify(req.body)
      if (Buffer.byteLength(body) > 1048576) return res.status(413).json({ error: '请求过大' })
      const r = await fetch('http://127.0.0.1:' + port + '/tsweb/dimensions/' + id, {
        method: 'POST',
        redirect: 'error',
        headers: { authorization, 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(20000),
      })
      const result = await r.json()
      if (!res.destroyed) res.status(r.status).json(result)
    } catch {
      if (!res.headersSent && !res.destroyed) res.status(503).json({ error: '独立中心暂不可用' })
    }
  }
  Object.assign(relay, { [Symbol.for('tsweb.access.machine')]: 'dimension-secret' })
  app.post('/tsweb/dimensions/:targetId', relay)
  return () => {
    const stack = app.router?.stack ?? app._router?.stack
    if (stack)
      for (let i = stack.length - 1; i >= 0; i--)
        if (stack[i].route?.stack?.some((layer) => layer.handle === relay)) stack.splice(i, 1)
  }
}
