const revision = new URL(import.meta.url).search;
const { default: access } = await import(`./access.js${revision}`);
const { CurfewService } = await import(`./service.js${revision}`);
export const name = 'curfew';
export const inject = ['webServer', 'auth', 'servers', 'tshock'];
export function apply(ctx) {
  try {
    const service = new CurfewService(ctx), controllers = new Set();
    const app = ctx.auth.access.policyApp(ctx.webServer.app, access, ctx);
    ctx.on('dispose', () => { service.disposed = true; for (const c of controllers) c.abort(); });
    const wrap = write => async (req, res) => {
      const controller = new AbortController(); controllers.add(controller);
      const closed = () => { if (!res.writableFinished) controller.abort(); };
      res.on('close', closed);
      try {
        const id = req.headers['x-server-id'] || req.query?.serverId || req.user?.serverId || req.user?.extraServerIds?.[0];
        if (write) await req.operationAudit?.watch?.({
          permission: 'curfew.config.read',
          read: async () => (await service.call(id, false, undefined, controller.signal)).config,
          saved: data => data.config,
          select: (c, add) => {
            add('exempt', '豁免组', c.exemptGroups.join('、'))
            add('notice', '默认提示', c.defaultMessage, true)
            add.list(c.entries, 'rules', '宵禁规则', 'id', { name: '名称', enabled: '启用', repeatDaily: '每天重复', startTime: '开始时间', endTime: '结束时间', startDate: '起始日期', endDate: '结束日期' }, true)
            for (const e of c.entries) {
              add('message.' + e.id, e.name + ' · 提示', e.message, true)
              add('groups.' + e.id, e.name + ' · 豁免组', e.exemptGroups.join('、'))
            }
          }
        })
        const result = await service.call(id, write, req.body, controller.signal);
        if (!res.destroyed) res.json(result);
      } catch (err) {
        if (!res.headersSent && !res.destroyed) res.status(err.status || 502).json({ error: err.message });
      } finally { controllers.delete(controller); res.off('close', closed); }
    };
    app.get('/api/curfew/config', wrap(false));
    app.post('/api/curfew/config', wrap(true));
  } catch (err) { console.error('[curfew] 初始化失败：' + err.message); throw err; }
}
