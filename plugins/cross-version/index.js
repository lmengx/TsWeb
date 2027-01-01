const revision = new URL(import.meta.url).search;
const { default: access } = await import(`./access.js${revision}`);
const { CrossVersionService } = await import(`./service.js${revision}`);
export const name = 'cross-version';
export const inject = ['webServer', 'auth', 'servers', 'tshock'];
export function apply(ctx) {
  try {
    const service = new CrossVersionService(ctx), controllers = new Set();
    ctx.on('dispose', () => { service.disposed = true; for (const c of controllers) c.abort(); });
    const app = ctx.auth.access.policyApp(ctx.webServer.app, access, ctx);
    const route = handler => async (req, res) => {
      const c = new AbortController(); controllers.add(c);
      const closed = () => { if (!res.writableFinished) c.abort(); }; res.on('close', closed);
      try {
        const result = await handler(req, c.signal)
        if (req.params.id && req.operationAudit) {
          const item = result?.packages?.find(p => p.id === req.params.id)
          req.operationAudit.record({ target: req.params.id, state: result?.restartRequired ? 'pending' : 'event',
            note: [item?.version && '兼容包版本 ' + item.version, result?.restartRequired && '重启后生效',
              result?.rolledBack && '已回滚'].filter(Boolean).join(' · ') })
        }
        if (!res.destroyed) res.json(result)
      }
      catch (err) { if (!res.headersSent && !res.destroyed) res.status(err.status || 502).json({ error: err.message }); }
      finally { controllers.delete(c); res.off('close', closed); }
    };
    app.get('/api/cross-version/status', route((req, signal) => service.call(req.headers['x-server-id'], 'status', {}, signal)));
    app.post('/api/cross-version/config', route(async (req, signal) => {
      await req.operationAudit?.watch?.({
        permission: 'cross-version.read',
        read: async () => (await service.call(req.headers['x-server-id'], 'status', {}, signal)).config,
        saved: data => data.config || data.snapshot?.config,
        select: (c, add) => {
          add.fields(c, { allowAnyVersion: '允许跨版本', minimumProtocol: '最低协议版本' })
        }
      })
      return service.save(req.headers['x-server-id'], req.body, signal)
    }));
    app.post('/api/cross-version/packages/:id/download', route((req, signal) => service.download(req.headers['x-server-id'], req.params.id, req.body, signal)));
    app.post('/api/cross-version/packages/:id/enable', route((req, signal) => service.managePackage(req.headers['x-server-id'], req.params.id, 'enable', req.body, signal)));
    app.post('/api/cross-version/packages/:id/disable', route((req, signal) => service.managePackage(req.headers['x-server-id'], req.params.id, 'disable', req.body, signal)));
    app.post('/api/cross-version/packages/:id/delete', route((req, signal) => service.managePackage(req.headers['x-server-id'], req.params.id, 'delete', req.body, signal)));
  } catch (err) { console.error('[cross-version] 初始化失败：' + err.message); throw err; }
}
