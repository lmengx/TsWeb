const revision = new URL(import.meta.url).search;
const { default: access } = await import(`./access.js${revision}`);
const { ForwardService } = await import(`./service.js${revision}`);
export const name = 'traffic-forward';
export const inject = ['webServer', 'auth', 'servers', 'tshock'];
export function apply(ctx) {
  const service = new ForwardService(ctx), controllers = new Set();
  const app = ctx.auth.access.policyApp(ctx.webServer.app, access, ctx);
  ctx.on('dispose', () => { service.disposed = true; for (const controller of controllers) controller.abort(); });
  for (const action of access.actions) {
    app[action.method.toLowerCase()](action.path, async (req, res) => {
      const controller = new AbortController(); controllers.add(controller);
      const closed = () => { if (!res.writableFinished) controller.abort(); };
      res.on('close', closed);
      try {
        const id = req.headers['x-server-id'] || req.query?.serverId || req.user?.serverId;
        if (action.id === 'traffic-forward.config') await req.operationAudit?.watch?.({
          permission: 'traffic-forward.status', read: async () => (await service.call(id, 'status', {}, controller.signal)).config,
          saved: data => data.config, select: (c, add) => add.fields(c, { enabled: '启用转发', httpEnabled: 'HTTP 转发',
            sshEnabled: 'SSH 转发', terminalEnabled: '终端', httpPort: 'HTTP 端口', sshPort: 'SSH 端口',
            detectTimeoutMs: '检测超时', handshakeTimeoutMs: '握手超时', maxSshSessions: 'SSH 会话上限', idleTimeoutSeconds: '闲置超时' })
        })
        const value = await service.call(id, action.id.split('.').at(-1), req.body, controller.signal);
        if (action.method === 'POST' && action.id !== 'traffic-forward.config')
          req.operationAudit?.record({ state: 'event', note: action.id.endsWith('.probe') ? '仅探测连接'
            : action.id.endsWith('.credential') ? '转发凭据已更新，内容隐藏' : '已请求断开指定会话' })
        if (!res.destroyed) { res.set('Cache-Control', 'no-store'); res.json(value); }
      } catch (err) { if (!res.headersSent && !res.destroyed) res.status(err.status || 502).json({ error: err.message }); }
      finally { controllers.delete(controller); res.off('close', closed); }
    });
  }
}
