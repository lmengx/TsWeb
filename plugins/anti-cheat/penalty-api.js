import { isTier, validate, defaultPolicy, references } from "./penalties.js";
import { currentWorkspace as items } from "./item-plans.js?v=2.7.6";
import { currentWorkspace as projectiles } from "./projectile-plans.js";

const path = "/data/anticheat/penalties";
function problem(message, status = 400, unsupported = false) {
  throw Object.assign(new Error(message), { status, unsupported });
}

export async function penaltyCall(ctx, server, op = "list", payload) {
  const result = payload
    ? await ctx.tshock.postFor(
        server,
        path +
          "?" +
          new URLSearchParams({ op, payload: JSON.stringify(payload) }),
        {},
        {},
      )
    : await ctx.tshock.fetchFor(server, path, { op });
  const d = result?.data;
  if (!d && Number(result?.status) !== 404)
    problem("未读取到游戏端分级处罚配置", 502);
  if (
    Number(result.status) === 404 ||
    Number(d.status) === 404 ||
    /endpoint doesn't exist/i.test(String(d.error || d.response))
  )
    problem(
      "请更新并加载游戏端 AntiCheat.dll 2.7.0 或更高版本后使用分级处罚",
      409,
      true,
    );
  if (
    result.ok === false ||
    Number(result.status) >= 400 ||
    Number(d.status) >= 400 ||
    d.error
  )
    problem(d.error || "游戏端分级处罚请求失败", 409);
  if (op === "report") {
    if (!Number.isInteger(d.count) || d.count < 0)
      problem("游戏端未确认上报", 502);
    return { count: d.count, merged: d.merged === true };
  }
  if (
    d.api !== 1 ||
    !Array.isArray(d.config?.policies) ||
    !Number.isInteger(d.config.revision)
  )
    problem(
      "游戏端尚不支持分级处罚，请更新并加载 AntiCheat.dll 2.7.0",
      409,
      d.api === undefined,
    );
  return { ...d.config, world: d.world };
}

export async function reportViolation(ctx, serverId, input) {
  if (
    !serverId ||
    !Number.isSafeInteger(input?.accountId) ||
    input.accountId < 1 ||
    !isTier("tier:" + input.policyId) ||
    !input.policyId ||
    ![input.reason, input.source].every(
      (s) => typeof s === "string" && s.trim() && !/[\u0000-\u001f]/.test(s),
    ) ||
    input.reason.length > 180 ||
    input.source.length > 40
  )
    problem("必须指定服务器、在线账号 ID、策略 ID、来源和原因");
  const server = ctx.servers.getRaw(serverId);
  if (
    !server ||
    server.enabled === false ||
    String(server.id) !== String(serverId)
  )
    problem("服务器不存在或未启用");
  return penaltyCall(ctx, server, "report", {
    id: input.policyId,
    account: input.accountId,
    source: input.source,
    reason: input.reason,
  });
}

export async function ensureTiers(ctx, server, config, workspace) {
  const methods = (config?.限制列表 ?? []).flatMap((g) =>
    (g.限制物品 ?? g.限制弹幕 ?? []).map((r) => r.method),
  );
  if (config) methods.push(config.伤害处理方式);
  if (workspace?.plans)
    methods.push(...references("", workspace).map((r) => "tier:" + r.id));
  const keys = new Set(methods.filter((x) => /^tier:/i.test(x)));
  if (!keys.size) return;
  const { policies } = await penaltyCall(ctx, server);
  for (const key of keys)
    if (!policies.some((p) => "tier:" + p.id === key))
      problem("分级策略不存在，请重新选择处理方式", 409);
}

// Initialization and explicit resets only. Never reclassify an existing workspace on read.
export function mapDefaults(config, kind, policies) {
  const allowed = new Set(policies.map((p) => p.id));
  function map(method, duration, target) {
    const action =
      { kick: "踢出", ban: "封禁", log: "记录" }[method] ?? "触发命令";
    const key = defaultPolicy(
      { action, duration: duration ?? 0, target },
      kind,
    );
    return allowed.has(key) ? "tier:" + key : method;
  }
  for (const g of config.限制列表)
    for (const r of g.限制物品 ?? g.限制弹幕 ?? []) {
      r.method = map(r.method, r.banDurationMinutes, r.id);
      if (isTier(r.method)) delete r.banDurationMinutes;
    }
  if (kind === "proj")
    config.伤害处理方式 = map(
      config.伤害处理方式 || "ban",
      config.伤害封禁分钟,
    );
  return config;
}

export async function managePenalties(ctx, server, store, read, view, input, auditPolicies) {
  if (!input && view === "choices") return penaltyCall(ctx, server);
  if (!input && view === "counts") return penaltyCall(ctx, server, "counts");
  if (input && !Number.isInteger(input.revision)) problem("缺少策略版本");
  if (input?.adjust) {
    const { account, player, id, count, before, world } = input.adjust;
    if (
      ![account, count, before].every(Number.isSafeInteger) ||
      account <= 0 ||
      count < 0 ||
      count > 99999 ||
      typeof player !== "string" ||
      typeof world !== "string" ||
      typeof id !== "string"
    )
      problem("无效的调整");
    return penaltyCall(ctx, server, "adjust", {
      revision: input.revision,
      account,
      player,
      id,
      count,
      before,
      world,
    });
  }
  return store.serial(async () => {
    const current = await penaltyCall(ctx, server);
    const refs = [];
    let confiscate = false;
    for (const [kind, make] of [
      ["item", items],
      ["proj", projectiles],
    ]) {
      const library = await store.read(server.id, kind);
      const workspace = make(library, await read(kind));
      if (kind === "item") confiscate = workspace.settings.confiscate;
      refs.push(...references(kind, workspace));
    }
    if (!input) return { ...current, refs, confiscate };
    const { revision, policies } = input;
    if (
      !Array.isArray(policies) ||
      !policies.length ||
      policies.length > 128 ||
      new Set(policies.map((p) => p?.id)).size !== policies.length
    )
      problem("策略列表无效");
    for (const p of policies) {
      const error = validate(p, policies);
      if (error) problem(error);
    }
    if (refs.some((r) => !policies.some((p) => p.id === r.id)))
      problem("仍有方案引用此策略，不能删除", 409);
    const saved = await penaltyCall(ctx, server, "save", {
      revision,
      policies,
    });
    try {
      auditPolicies?.(current.policies, saved.policies);
    } catch {
      console.warn("[anti-cheat] 分级处罚已保存，无法比较策略");
    }
    return { ...saved, refs, confiscate };
  });
}
