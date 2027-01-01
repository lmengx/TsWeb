import { readFileSync } from 'node:fs'
const revision = new URL(import.meta.url).search
const { default: access } = await import('./access.js' + revision)
const { validate } = await import('./validation.js' + revision)
const fields = JSON.parse(readFileSync(new URL('./fields.json', import.meta.url), 'utf8'))
export const name = 'challenger'
export const inject = ['webServer', 'auth', 'servers', 'tshock']
const digest = /^[a-f0-9]{64}$/
export function apply(ctx) {
  const app = ctx.auth.access.policyApp(ctx.webServer.app, access, ctx)
  let disposed = false
  ctx.on('dispose', () => { disposed = true })
  const handle = write => async (req, res) => {
    const id = req.headers['x-server-id']
    const fail = (code, error) => res.status(code).json({ error })
    if (disposed) return fail(503, '插件已停用')
    if (!id || typeof id !== 'string') return fail(400, '请先选择服务器')
    const server = ctx.servers.getRaw(id)
    if (!server) return fail(404, '目标服务器不存在')
    try {
      const path = '/data/challenger/config'
      const options = { timeoutMs: 12000 }
      const { config, expectedRevision } = req.body ?? {}
      if (write) {
        if (typeof expectedRevision !== 'string' || !digest.test(expectedRevision)) return fail(400, '请先读取配置')
        const problem = validate(fields, config)
        if (problem) return fail(400, problem)
      }
      if (write) await req.operationAudit?.watch?.({
        permission: 'challenger.read',
        read: async () => (await ctx.tshock.fetchFor(server, path, {}, { timeoutMs: 3000 })).data?.config,
        saved: data => data.config,
        select: (config, add) => {
          for (const f of fields) add(f.id, f.label, f.kind === 'list' ? config[f.id].join('、') : config[f.id])
        }
      })
      const result = write
        ? await ctx.tshock.postFor(server, path + '/set', { config: JSON.stringify(config), expectedRevision }, options)
        : await ctx.tshock.fetchFor(server, path, {}, options)
      const data = result.data
      const status = Number(data?.status || result.status)
      if (status === 404) return fail(503, '游戏服未加载挑战者面板插件，请检查旧版 DLL 是否仍在运行')
      if ([401,403].includes(status)) return fail(502, '游戏服令牌缺少 tsweb.challenger.manage 权限')
      if (!result.ok || status !== 200 || data?.error)
        return fail([400,409,503,504].includes(status) ? status : 502, data?.error || '游戏服响应异常，请重新读取')
      if (data.plugin !== 'TsWebChallenger' || !digest.test(data.revision) || validate(fields, data.config))
        return fail(502, '游戏服配置与面板版本不一致')
      res.json({ config: data.config, revision: data.revision, version: data.version,
        itemBalanceConnected: typeof data.itemBalanceConnected === 'boolean' ? data.itemBalanceConnected : null })
    } catch { fail(502, '游戏服连接异常，请重新读取以确认配置') }
  }
  app.get('/api/challenger/config', handle(false))
  app.post('/api/challenger/config', handle(true))
}
