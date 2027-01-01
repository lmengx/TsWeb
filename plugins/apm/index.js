import path from "node:path";
const revision = new URL(import.meta.url).search;
const { default: contract } = await import(`./access.js${revision}`);
const { GithubCatalog } = await import(`./catalog.js${revision}`);
const { ApmService, assemblyOf } = await import(`./service.js${revision}`);
const { Documentation } = await import(`./documentation.js${revision}`);
export const name = "apm";
export const inject = [
  "webServer",
  "auth",
  "paths",
  "servers",
  "configAnything",
];
export async function apply(ctx) {
  if (
    typeof ctx.configAnything.installPlugin !== "function" ||
    !ctx.configAnything.capabilities?.sharedDependencies ||
    !ctx.configAnything.capabilities?.logicalPackages ||
    !ctx.configAnything.capabilities?.configurationApply ||
    typeof ctx.configAnything.unloadPlugin !== "function"
  )
    throw new Error(
      "APM 需要 config-anything 1.5.0 或以上版本，请先更新配置基础插件",
    );
  const catalog = new GithubCatalog(
    path.join(ctx.paths.dataOf("apm"), "cache"),
  );
  const docs = new Documentation(path.join(ctx.paths.dataOf("apm"), "docs"));
  const service = new ApmService(ctx, catalog),
    controllers = new Set();
  ctx.effect(() => () => {
    service.dispose();
    docs.dispose();
    for (const controller of controllers) controller.abort();
  });
  await catalog.init();
  if (typeof ctx.configAnything.registerLifecyclePolicy === "function") {
    const remove = ctx.configAnything.registerLifecyclePolicy(
      "apm",
      async (assemblyName) => {
        return (
          catalog.current?.plugins.find(
            (row) => row.assemblyName === assemblyName,
          ) || null
        );
      },
    );
    ctx.effect(() => remove);
  }
  const app = ctx.auth.access.policyApp(ctx.webServer.app, contract, ctx);
  const wrap = (handler) => async (req, res) => {
    const controller = new AbortController();
    controllers.add(controller);
    const close = () => {
      if (!res.writableFinished) controller.abort();
    };
    res.on("close", close);
    try {
      const id = req.headers["x-server-id"];
      service.server(id);
      const result = await handler(req, id, controller.signal);
      if (req.operationAudit) {
        const input = req.body || {}, binding = result?.binding
        const target = binding?.title || binding?.id || input.assemblyName || input.name || req.params.id
        const note = [result?.saved && '文件已保存，内容隐藏', result?.removed && '已解除关联',
          binding?.revision && '关联版本 ' + binding.revision, result?.version && '版本 ' + result.version,
          result?.backupId && '备份 ' + result.backupId, result?.restartRequired && '需要重启',
          result?.removedPages?.length && '移除 ' + result.removedPages.length + ' 个配置页', result?.rolledBack && '已回滚'].filter(Boolean).join(' · ')
        req.operationAudit.record({ state: result?.cleanupErrors?.length ? 'partial' : result?.restartRequired ? 'pending' : 'event', serverId: id, target, note })
      }
      if (!res.destroyed) res.json(result);
    } catch (err) {
      if (!res.destroyed)
        res.status(err.status || 502).json({ error: err.message });
    } finally {
      controllers.delete(controller);
      res.off("close", close);
    }
  };
  app.get(
    "/api/apm/docs/:name",
    wrap(async (req) =>
      docs.get(req.params.name, (await catalog.get({ cached: true })).plugins),
    ),
  );
  app.get(
    "/api/apm/pages/:id/docs",
    wrap(async (req, id, signal) => {
      const page = service
        .pages(id, req.user)
        .find((row) => row.id === req.params.id);
      if (!page)
        throw Object.assign(new Error("配置页不存在或无权访问"), {
          status: 404,
        });
      const snapshot = await ctx.configAnything.listPlugins(id, { signal });
      const instance = snapshot.plugins.find((row) => row.id === page.pluginId);
      if (!instance)
        throw Object.assign(new Error("未找到此配置关联的插件实例"), {
          status: 404,
        });
      return docs.get(
        assemblyOf(instance),
        (await catalog.get({ cached: true })).plugins,
      );
    }),
  );
  app.get(
    "/api/apm/catalog",
    wrap((req, id, signal) => service.list(id, { signal })),
  );
  app.post(
    "/api/apm/refresh",
    wrap((req, id, signal) => service.list(id, { force: true, signal })),
  );
  app.post(
    "/api/apm/install",
    wrap((req, id, signal) => service.install(id, req.body, { signal })),
  );
  app.post(
    "/api/apm/uninstall",
    wrap((req, id, signal) => service.uninstall(id, req.body, { signal })),
  );
  app.get(
    "/api/apm/pages",
    wrap((req, id) => ({ pages: service.pages(id, req.user) })),
  );
  app.post(
    "/api/apm/pages",
    wrap((req, id, signal) => service.bind(id, req.body, { signal })),
  );
  app.delete(
    "/api/apm/pages/:id",
    wrap((req, id) => service.remove(id, req.params.id)),
  );
}
