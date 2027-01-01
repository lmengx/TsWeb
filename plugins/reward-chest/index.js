import access from "./access.js";
export const name = "reward-chest";
export const inject = ["webServer", "auth", "servers", "tshock"];

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

// A successful transfer may only mean "staged until the first game tick".
// Look up this server alone. Do not return receiver stack traces to panel users.
export function unavailable(ctx, serverId, write) {
  const registry = ctx.get?.("plugins");
  const state = registry?.get?.(name)?.sync?.[serverId];
  const actual = registry?.sync?.reports?.get(serverId)?.plugins?.get(name);
  const details = [state?.error, actual?.activationError]
    .filter(Boolean)
    .join(" ");
  const location = "请在「已安装插件 → 奖励箱」查看当前服务器的同步详情。";
  const respond = (error, waiting = false) => ({
    error,
    pending: !write && waiting,
  });
  if (state?.excluded || state?.phase === "unloaded")
    return respond(
      "当前服务器未启用奖励箱。请在「已安装插件 → 奖励箱」勾选这台服务器。",
    );
  if (/CaiRewardChest/i.test(details))
    return respond(
      "游戏服正在运行旧插件 CaiRewardChest。为防止重复发奖，奖励箱未加载。请先备份旧领取记录，安排迁移，勿直接全图初始化。",
    );
  if (state?.phase === "blocked")
    return respond("面板无法读取奖励箱安装文件。" + location);
  if (state?.phase === "retry" || actual?.activation === "failed")
    return respond("游戏服同步或加载奖励箱失败。" + location);
  if (state?.phase === "staged" || actual?.activation === "waiting-for-world")
    return respond("奖励箱已下发，正在等待游戏服启动世界并加载插件。", true);
  if (state?.phase === "waiting")
    return respond(
      "等待游戏服接收端连接，请检查服务器管理中的部署连接。",
      true,
    );
  if (state?.phase === "synced")
    return respond(
      "奖励箱已同步，但游戏服接口尚不可用。请核对所选服的 TShock REST 地址和加载日志。",
      true,
    );
  return respond("奖励箱接口暂未就绪。" + location, true);
}

export function validate(body) {
  const { action, version, world, x, y, items } = body ?? {};
  if (
    !["init", "clear", "add", "edit", "remove"].includes(action) ||
    typeof version !== "string" ||
    !/^[0-9A-F]{64}$/.test(version) ||
    !Number.isInteger(world)
  )
    fail(400, "无效操作，请刷新奖励箱列表");
  if (["init", "clear"].includes(action)) return { action, world, version };
  if (![x, y].every((n) => Number.isInteger(n) && n > 0 && n < 32768))
    fail(400, "箱子坐标无效");
  const change = { action, world, version, x, y };
  if (action !== "remove") {
    if (!Array.isArray(items) || !items.length || items.length > 40)
      fail(400, "请设置 1～40 组奖励");
    const used = new Set();
    change.items = items.map((item) => {
      const { id, stack, prefix, slot } = item ?? {};
      if (!Number.isInteger(slot) || slot < 0 || slot >= 200 || used.has(slot))
        fail(400, "物品格位缺失、重复或超出范围，请刷新后重试");
      used.add(slot);
      if (
        ![id, stack, prefix].every(Number.isInteger) ||
        id < 1 ||
        id > 32767 ||
        stack < 1 ||
        stack > 32767 ||
        prefix < 0 ||
        prefix > 255
      )
        fail(400, "物品编号、数量或前缀无效");
      return { id, stack, prefix, slot };
    });
  }
  return change;
}

export function apply(ctx) {
  const app = ctx.auth.access.policyApp(ctx.webServer.app, access, ctx);
  const route = (write) => async (req, res) => {
    try {
      const server = ctx.servers.getRaw(req.headers["x-server-id"]);
      if (!server) fail(404, "请先选择有效服务器");
      const options = { timeoutMs: 12000, encoding: "json" };
      const readRows = async () => {
        if (!req.operationAudit?.canRead?.("reward-chest.list", server.id)) return
        try {
          const r = await ctx.tshock.fetchFor(server, "/data/reward-chest/list", {}, { timeoutMs: 3000 })
          if (r.ok && Array.isArray(r.data?.rows)) return r.data.rows
        } catch { /* unavailable */ }
      }
      const previous = write && await readRows()
      const result = write
        ? await ctx.tshock.postFor(
            server,
            "/data/reward-chest/change",
            validate(req.body),
            options,
          )
        : await ctx.tshock.fetchFor(
            server,
            "/data/reward-chest/list",
            {},
            options,
          );
      const data = result.data;
      const status = Number(data?.status || result.status);
      if (status === 404)
        return res.status(503).json(unavailable(ctx, server.id, write));
      if ([401, 403].includes(status))
        fail(502, "游戏服令牌需要 tsweb.reward-chest.manage 权限");
      if (!result.ok || status >= 400 || !data || data.error)
        fail(
          [400, 409, 503].includes(status) ? status : 502,
          data?.error || "奖励箱服务异常",
        );
      if (!write && data.slotApi !== 1)
        return res.status(503).json({
          error:
            "游戏服的奖励箱插件尚未支持格位，请检查 RewardChest.dll 的同步状态。",
          pending: true,
        });
      if (write && req.operationAudit) {
        const { x, y } = req.body
        const current = previous && await readRows()
        if (current) req.operationAudit.diff?.(previous, current, (rows, add) => {
          for (const row of rows) {
            if (Number.isInteger(x) && (row.x !== x || row.y !== y)) continue
            const id = row.x + ',' + row.y
            add('chest.' + id, '奖励箱 ' + id + ' · 注册', row.registered)
            add.list(row.items, 'slot.' + id, id + ' · 槽位', 'slot', { id: '物品 ID', stack: '数量', prefix: '前缀' })
          }
        }, { state: 'observed', target: Number.isInteger(x) ? x + ',' + y : undefined })
        else req.operationAudit.record({ state: 'event', note: '未取得完整奖励箱清单' })
      }
      res.json(data);
    } catch (err) {
      res.status(err.status || 502).json({ error: err.message });
    }
  };
  app.get("/api/reward-chest", route(false));
  app.post("/api/reward-chest", route(true));
}
