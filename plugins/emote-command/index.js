const revision = new URL(import.meta.url).search;
const { default: access } = await import(`./access.js${revision}`);
const { EmoteService } = await import(`./service.js${revision}`);
export const name = 'emote-command';
export const inject = ['webServer', 'auth', 'servers', 'tshock'];
export function apply(ctx) {
  try {
    const service = new EmoteService(ctx), controllers = new Set();
    const app = ctx.auth.access.policyApp(ctx.webServer.app, access, ctx);
    ctx.on('dispose', () => { service.disposed = true; for (const c of controllers) c.abort(); });
    const wrap = write => async (req, res) => {
      const controller = new AbortController(); controllers.add(controller);
      const closed = () => { if (!res.writableFinished) controller.abort(); };
      res.on('close', closed);
      try {
        const id = req.headers['x-server-id'] || req.query?.serverId || req.user?.serverId || req.user?.extraServerIds?.[0];
        if (write) await req.operationAudit?.watch?.({
          permission: 'emote-command.config.read',
          read: async () => (await service.call(id, false, undefined, controller.signal)).config,
          saved: data => data.config,
          select: (c, add) => {
            add('cooldownMs', '触发间隔（毫秒）', c.cooldownMs)
            const seen = new Map()
            add('order', '表情顺序', c.emotes.map(e => e.emojiId).join('、'))
            for (const rule of c.emotes) {
              const id = rule.emojiId, count = (seen.get(id) || 0) + 1
              seen.set(id, count)
              const prefix = 'emote.' + id + '.' + count + '.', title = '表情 #' + id + ' 第 ' + count + ' 条 · '
              add.fields(rule, { enabled: '启用', ignorePermission: '忽略权限' }, prefix, title)
              add(prefix + 'count', title + '指令数', rule.commands.length)
              add(prefix + 'mapping', title + '指令映射', JSON.stringify(rule.commands), true)
              add(prefix + 'remark', title + '备注', rule.remark, true)
            }
          }
        })
        const result = await service.call(id, write, req.body, controller.signal);
        if (!res.destroyed) res.json(result);
      } catch (err) {
        if (!res.headersSent && !res.destroyed) res.status(err.status || 502).json({ error: err.message });
      } finally { controllers.delete(controller); res.off('close', closed); }
    };
    app.get('/api/emote-command/config', wrap(false));
    app.post('/api/emote-command/config', wrap(true));
  } catch (err) { console.error('[emote-command] 初始化失败：' + err.message); throw err; }
}
