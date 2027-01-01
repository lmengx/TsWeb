import { registerQqTemplates, renderingConfig } from './render-templates/index.js';
import { defaults, validate } from './render-templates/data.js';
const get = (ctx, name) => {
  try {
    return ctx.get(name);
  } catch {
    return null;
  }
};
const fail = (status, message) => Object.assign(new Error(message), { status });
export function registerRendering(app, ctx) {
  if (ctx.inject) registerQqTemplates(ctx);
  const publicConfig = renderer => renderer?.registerTemplate ? renderingConfig(renderer) : renderer?.publicConfig();
  const status = async () => {
    const renderer = get(ctx, "qqRenderer"),
      registry = ctx.plugins.get("qq-render"),
      servers = get(ctx, "servers");
    if (renderer) await renderer.ready;
    const rows = servers?.list ? await servers.list() : [];
    return {
      installed: Boolean(registry),
      version: registry?.version || null,
      loaded: Boolean(renderer),
      supportedKinds: publicConfig(renderer)?.messageKinds || [
        "servers",
        "players",
      ],
      config: publicConfig(renderer) || null,
      servers: rows
        .filter((row) => row.enabled !== false)
        .map((row) => ({
          id: String(row.id),
          name: String(row.name || "未命名服务器"),
        })),
    };
  };
  const route = (handler) => async (req, res) => {
    try {
      res.json(await handler(req));
    } catch (error) {
      res.status(error.status || 500).json({
        error: error.status
          ? error.message
          : "图片渲染暂不可用，请检查后台日志与插件状态。",
      });
    }
  };
  app.get("/api/qq-serve/rendering", route(status));
  app.post(
    "/api/qq-serve/rendering",
    route(async (req) => {
      const input = req.body || {};
      if (input.action === "install") {
        if (!ctx.plugins.get("qq-render")) {
          const market = get(ctx, "market");
          if (typeof market?.install !== "function")
            throw fail(503, "插件市场尚未就绪，请启用插件市场后重试。");
          await market.install("qq-render", { enable: true });
        } else if (!get(ctx, "qqRenderer"))
          await ctx.plugins.enable("qq-render");
      } else if (input.action === "update") {
        if (!ctx.plugins.get("qq-render"))
          throw fail(409, "请先安装图片渲染插件");
        const market = get(ctx, "market");
        if (typeof market?.update !== "function")
          throw fail(503, "插件市场尚未就绪，请启用插件市场后重试。");
        await market.update("qq-render");
        if (!get(ctx, "qqRenderer")) await ctx.plugins.enable("qq-render");
      } else if (input.action === "enable") {
        if (!ctx.plugins.get("qq-render"))
          throw fail(409, "请先安装图片渲染插件");
        if (!get(ctx, "qqRenderer")) await ctx.plugins.enable("qq-render");
      } else if (input.action === "save") {
        const renderer = get(ctx, "qqRenderer");
        if (!renderer) throw fail(409, "请先安装并启用图片渲染插件");
        const next = validate(input.config, { ...defaults(), ...renderer.config });
        const previous = { ...renderer.config }
        await renderer.save(next, input.revision);
        req.operationAudit?.diff?.(previous, renderer.config, (row, add) => {
          add.fields(row, { enabled: '渲染开关', theme: '渲染主题' })
          for (const [id, value] of Object.entries(row.addresses || {}))
            add('server.' + id, id + ' · 显示地址', value, true)
        })
      } else throw fail(400, "未知渲染操作");
      if (["install", "enable", "update"].includes(input.action)) {
        await ctx.plugins.loader?.loaded?.get("qq-render")?.handle?.await();
        const renderer = get(ctx, "qqRenderer");
        if (!renderer)
          throw fail(409, "图片渲染插件等待依赖或未能启动，请检查插件状态");
        await renderer.ready;
      }
      return status();
    }),
  );
  app.post(
    "/api/qq-serve/rendering/preview",
    route(async (req) => {
      const renderer = get(ctx, "qqRenderer");
      if (!renderer) throw fail(409, "请先安装并启用图片渲染插件");
      const { kind, theme, scenario = "normal", live = false } = req.body || {};
      if (
        !["home", "account", "servers", "players"].includes(kind) ||
        !["space", "pixel", "cream"].includes(theme) ||
        !["normal", "empty", "partial", "long"].includes(scenario) ||
        typeof live !== "boolean"
      )
        throw fail(400, "预览参数无效");
      const sampleOnly = kind === "account" || !live;
      const result = await renderer.render(kind, {
        preview: sampleOnly,
        theme,
        scenario,
      });
      return {
        images: result.images.map(
          (buffer) => "data:image/png;base64," + buffer.toString("base64"),
        ),
        sample: sampleOnly,
        pages: result.images.length,
      };
    }),
  );
}
