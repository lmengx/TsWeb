import access from './access.js'
export const name = 'fake-death-guard'
export const inject = ['webServer','auth','servers','tshock']

export function apply(ctx) {
  const app = ctx.auth.access.policyApp(ctx.webServer.app, access, ctx)
  const route = write => async (req, res) => {
    const id = req.headers['x-server-id']
    const server = typeof id === 'string' && id && ctx.servers.getRaw(id)
    const fail = (status,error) => res.status(status).json({error})
    if (!server) return fail(400,'请选择有效的游戏服')
    const path = '/data/fake-death-guard/config'
    let params
    if (write) {
      const {mode,accounts,expectedRevision} = req.body || {}
      if (!['off','observe','auto'].includes(mode) || !Array.isArray(accounts) ||
          accounts.length > 100 || new Set(accounts).size !== accounts.length ||
          !accounts.every(v=>Number.isInteger(v) && v>0 && v<=2147483647) ||
          typeof expectedRevision !== 'string' || !/^[a-f0-9]{32}$/.test(expectedRevision))
        return fail(400,'请检查模式、账号 ID 和配置版本')
      params = {config: JSON.stringify({mode,accounts}),expectedRevision}
    }
    try {
      if (write) await req.operationAudit?.watch?.({
        permission: 'fake-death-guard.read',
        read: async () => {
          const result = await ctx.tshock.fetchFor(server, path, {}, { timeoutMs: 3000 })
          if (result.ok && Array.isArray(result.data?.accounts)) return result.data
        },
        select: (data, add) => {
          add('mode', '防护模式', data.mode)
          for (const id of data.accounts) add('account.' + id, '账号 #' + id, true)
        }
      })
      const r = write ? await ctx.tshock.postFor(server,path+'/set',params)
                      : await ctx.tshock.fetchFor(server,path,{})
      const data = r.data, status = Number(data?.status || r.status)
      if (status === 404) return fail(502,'请先将假死防护同步到所选游戏服')
      if ([401,403].includes(status)) return fail(502,'游戏服令牌需要 tsweb.fake-death-guard.manage 权限')
      if (!r.ok || status !== 200 || !Array.isArray(data?.accounts) || !Array.isArray(data?.events) ||
          !['auto','off','observe'].includes(data?.mode) || !/^[a-f0-9]{32}$/.test(data?.revision))
        return fail([400,409].includes(status)?status:502,data?.error || '游戏服未返回有效设置')
      res.json(data)
    } catch { return fail(502,'无法确认游戏服状态，请重新读取') }
  }
  app.get('/api/fake-death-guard/config', route(false))
  app.post('/api/fake-death-guard/config', route(true))
}
