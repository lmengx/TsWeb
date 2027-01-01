import access from "./access.js?v=2.10.0-area";
import { HistoryService } from "./service.js?v=2.10.0-area";
export const name = "history";
export const inject = ["webServer", "auth", "servers", "tshock", "worldMap"];
export function apply(ctx) {
  const service = new HistoryService(ctx);
  const app = ctx.auth.access.policyApp(ctx.webServer.app, access, ctx);
  const wrap =
    (suffix, write = false) =>
    async (req, res) => {
      try {
        if (suffix === 'retention/set') await req.operationAudit?.watch?.({
          permission: 'history.retention', read: () => service.call(req, 'retention', false),
          select: (data, add) => {
            const row = data.retention || data
            const fields = { retentionDays: '保留天数', maxDatabaseSizeMB: '容量上限 MB' }
            add.fields(row, fields)
            add.fields(row.chest, fields, 'chest.', '箱子 · ')
          }
        })
        const data = await service.call(req, suffix, write)
        if (write && suffix !== 'retention/set' && req.operationAudit) {
          const query = ['query', 'area', 'preview'].includes(suffix)
          const task = data?.task || data
          const target = task?.taskId || task?.id || req.body?.taskId || req.body?.operationId
          const note = query ? '查询或预览，未执行回档' : [target && '历史任务 ' + target,
            task?.state, task?.operationId && '操作 ' + task.operationId,
            Number.isSafeInteger(task?.affected) && '影响 ' + task.affected + ' 项'].filter(Boolean).join(' · ')
          req.operationAudit.record({ target, note, state: !query && ['undo', 'execute', 'retry'].includes(suffix) ? 'pending' : 'event' })
        }
        res.json(data);
      } catch (err) {
        res.status(err.status || 502).json({ error: err.message });
      }
    };
  app.get("/api/history/retention", wrap("retention"));
  app.post("/api/history/retention/set", wrap("retention/set", true));
  app.post("/api/history/retention/prune", wrap("retention/prune", true));
  app.post("/api/history/retry", wrap("retry", true));
  app.get("/api/history/status", wrap("status"));
  app.get("/api/history/players", wrap("players"));
  app.get("/api/history/catalog", wrap("catalog"));
  app.get("/api/history/map", wrap("map"));
  app.get("/api/history/map-task", wrap("map-task"));
  app.get("/api/history/map-chunk", wrap("map-chunk"));
  app.get("/api/history/map-tile", wrap("map-tile"));
  app.get("/api/history/task", wrap("task"));
  app.get("/api/history/events", wrap("events"));
  app.post("/api/history/query", wrap("query", true));
  app.post("/api/history/area", wrap("area", true));
  app.post("/api/history/preview", wrap("preview", true));
  app.post("/api/history/execute", wrap("execute", true));
  app.post("/api/history/cancel", wrap("cancel", true));
  app.post("/api/history/undo", wrap("undo", true));
  ctx.effect(() => () => {
    service.disposed = true;
  });
}
