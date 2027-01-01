import { isTier, applyTierDefaults } from "./penalties.js";
import { createHash } from "node:crypto";
import { projectileProfile } from "./projectile-plan-data.js";
import { damageConfig, readDamage } from "./projectile-damage.js";
import {
  builtIn as itemGroups,
  stages,
  createDefaultPlans,
} from "./item-plan-data.js?v=2.7.8";
import { presetConfig } from "./presets.js?v=2.7.8";

const fail = (message, status = 400) =>
  Object.assign(new Error(message), { status });
const check = (ok, message) => {
  if (!ok) throw fail(message);
};
const integer = (x, min, max) => Number.isInteger(x) && x >= min && x <= max;

const order = ["", ...stages.map(([stage]) => stage)];
const customKey = /^custom-[a-f0-9-]{36}$/;
const methods = new Map([
  ["踢出", "kick"],
  ["封禁", "ban"],
  ["记录", "log"],
]);
function uniqueName(value, used) {
  check(
    typeof value === "string" && value.trim() && value.length <= 32,
    "名称需要 1 到 32 个字符",
  );
  const name = value.trim(),
    lower = name.toLowerCase();
  check(!used.has(lower), "名称重复：" + name);
  used.add(lower);
  return name;
}
export const compileItemPlans = (input) => compile(input, false);
export const compileProjectilePlans = (input) => compile(input, true);

function compile(input, projectile) {
  const { settings: s, plans, groups } = input || {};
  const noun = projectile ? "弹幕" : "物品";
  const builtIn = projectile ? projectileProfile.builtIn : itemGroups;
  const validItem = (id) => integer(id, 1, projectile ? 1135 : 6195);
  check(typeof s?.enabled === "boolean", "检测开关无效");
  if (projectile) {
    check(integer(s.damageLimit, 0, 2147483647), "伤害上限无效");
    const d = s.damage;
    check(
      methods.has(d?.action) ||
        isTier(d?.action) ||
        (d?.action === "触发命令" &&
          typeof d.command === "string" &&
          /^\/[^\r\n\0]+$/.test(d.command.trim())),
      "伤害处理方式无效",
    );
    if (d.action === "封禁")
      check(integer(d.duration, 0, 5256000), "伤害封禁时长无效");
  } else {
    check(
      ["held", "auto", "confiscate"].every((k) => typeof s[k] === "boolean") &&
        ["chest", "drop"].every((k) => s[k] === undefined || typeof s[k] === "boolean") &&
        integer(s.interval, 1, 3600),
      "检测开关或扫描间隔无效",
    );
  }
  check(
    Array.isArray(plans) && plans.length > 0,
    "至少保留一个" + noun + "方案",
  );
  check(
    groups && typeof groups === "object" && !Array.isArray(groups),
    "缺少" + noun + "组",
  );
  const edits = {},
    used = new Set();
  for (const [key, g] of Object.entries(groups)) {
    check(
      (Object.hasOwn(builtIn, key) || customKey.test(key)) && g,
      noun + "组标识无效",
    );
    check(
      Array.isArray(g.ids) &&
        g.ids.length &&
        g.ids.every(validItem) &&
        new Set(g.ids).size === g.ids.length,
      noun + "组成员为空、重复或无效",
    );
    edits[key] = {
      name: uniqueName(g.name, used),
      ids: g.ids,
      icon: g.ids.includes(g.icon) ? g.icon : g.ids[0],
    };
  }
  for (const [key, g] of Object.entries(builtIn))
    if (!edits[key]) uniqueName(g.name, used);
  const all = { ...builtIn, ...edits },
    names = new Set();
  const rows = new Map(order.map((stage) => [stage, []]));
  let count = 0;
  const checked = plans.map((p) => {
    check(
      typeof p?.enabled === "boolean" && Array.isArray(p.rules),
      "方案格式无效",
    );
    const name = uniqueName(p.name, names);
    check(
      validItem(p.cover) || stages.some(([, id]) => id === p.cover),
      name + " 的图标无效",
    );
    const seen = new Set();
    const rules = p.rules.map((r) => {
      const error = "「" + name + "」中存在无效规则";
      check(
        rows.has(r?.stage) && (projectile || integer(r.limit, 1, 2147483647)),
        error,
      );
      const key = r.target;
      const group =
        typeof key === "string" && Object.hasOwn(all, key) ? all[key] : null;
      check(
        group || validItem(key),
        error + "，请检查" + noun + "或" + noun + "组",
      );
      const signature = JSON.stringify([r.stage, key]);
      check(!seen.has(signature), name + " 存在同一时期的重复规则");
      seen.add(signature);
      const command =
        r.action === "触发命令" && typeof r.command === "string"
          ? r.command.trim()
          : "";
      const method = isTier(r.action)
        ? r.action
        : methods.get(r.action) || command;
      check(
        method &&
          method !== "/" &&
          !/^tier:/i.test(command) &&
          !/[\r\n\0]/.test(method) &&
          (!command ||
            !["kick", "ban", "log", "command"].includes(command.toLowerCase())),
        error + "，请检查处理方式",
      );
      const duration = method === "ban" ? r.duration : 1440;
      check(integer(duration, 0, 5256000), error + "，请检查封禁时长");
      if (p.enabled) {
        const ids = group ? group.ids : [key];
        count += ids.length;
        check(count <= 10000, "展开后规则过多，请减少已启用的规则");
        for (const id of ids)
          rows.get(r.stage).push({
            id,
            ...(projectile ? {} : { stack: r.limit }),
            method,
            ...(method === "ban" && duration
              ? { banDurationMinutes: duration }
              : {}),
          });
      }
      return {
        target: key,
        stage: r.stage,
        ...(projectile ? {} : { limit: r.limit }),
        action: r.action,
        duration,
        command,
      };
    });
    return { name, cover: p.cover, enabled: p.enabled, rules };
  });
  const config = {
    启用: s.enabled,
    ...(projectile
      ? damageConfig(s)
      : {
          自动扫描: s.auto,
          实时审查手持物品: s.held,
          检测存箱: s.chest ?? true,
          检测丢弃: s.drop ?? true,
          扫描间隔: s.interval,
          没收违禁物品: s.confiscate,
        }),
    限制列表: [...rows]
      .filter(([, items]) => items.length)
      .map(([stage, items]) => ({
        进度: stage || "始终生效",
        [projectile ? "限制弹幕" : "限制物品"]: items,
      })),
  };
  return {
    workspace: {
      settings: projectile
        ? { enabled: s.enabled, ...readDamage(config) }
        : settingsOf(config),
      plans: checked,
      groups: edits,
    },
    config,
  };
}

function settingsOf(c) {
  return {
    enabled: c.启用,
    auto: c.自动扫描,
    held: c.实时审查手持物品,
    chest: c.检测存箱 ?? true,
    drop: c.检测丢弃 ?? true,
    interval: c.扫描间隔,
    confiscate: c.没收违禁物品,
  };
}
function unwrapConfig(data) {
  for (let i = 0; i < 5 && data?.config; i++) data = data.config;
  return data;
}
function liveConfig(data) {
  return presetConfig("item", unwrapConfig(data));
}
// 旧客户端提交的配置没有这两个字段，不能让其他设置的修改重置现有开关。
export function withItemChecks(response, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw fail("物品配置格式无效");
  const live = unwrapConfig(response);
  const config = { ...input };
  for (const key of ["检测存箱", "检测丢弃"]) {
    if (config[key] === undefined && typeof live?.[key] === "boolean") config[key] = live[key];
    if (config[key] === undefined) continue;
    if (typeof config[key] !== "boolean") throw fail("物品检测开关须为布尔值");
    if (!config[key] && typeof live?.[key] !== "boolean")
      throw fail("游戏服尚不支持独立关闭存箱或丢弃检测，请先更新反作弊游戏端。本次未写入。", 409);
  }
  return config;
}
export function ruleSignature(c) {
  return c.限制列表
    .flatMap((g) =>
      g.限制物品.map((r) =>
        JSON.stringify([
          g.进度,
          r.id,
          r.stack,
          r.method,
          r.method === "ban" ? (r.banDurationMinutes ?? 0) : 0,
        ]),
      ),
    )
    .sort()
    .join("\n");
}
function sameRules(a, b) {
  return ruleSignature(a) === ruleSignature(b);
}
function sameConfig(a, b) {
  return (
    sameRules(a, b) &&
    JSON.stringify(settingsOf(a)) === JSON.stringify(settingsOf(b))
  );
}
function legacyPlans(c, name, enabled) {
  const normalized = presetConfig("item", c);
  const rules = normalized.限制列表.flatMap((g) =>
    g.限制物品.map((r) => ({
      stage: g.进度 === "始终生效" ? "" : g.进度,
      target: r.id,
      limit: r.stack,
      action: isTier(r.method)
        ? r.method
        : ([...methods].find(([, id]) => id === r.method)?.[0] ?? "触发命令"),
      command:
        isTier(r.method) || [...methods.values()].includes(r.method)
          ? ""
          : r.method,
      duration: r.method === "ban" ? (r.banDurationMinutes ?? 0) : 1440,
    })),
  );
  // 展开后的同一目标可来自多个方案或组，按出现次序分开，保留全部处罚。
  const plans = [{ name, enabled, cover: 3617, rules: [] }];
  const counts = new Map();
  for (const rule of rules) {
    const key = JSON.stringify([rule.stage, rule.target]);
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    plans[n] ??= { name, enabled, cover: 3617, rules: [] };
    plans[n].rules.push(rule);
  }
  return plans;
}
export const currentWorkspace = (library, response) =>
  fromLive(library, liveConfig(response));

// 旧方案只记录内置组键。若游戏服仍按旧成员运行，用显式成员保留原有方案、顺序和处罚。
// 只有展开结果与游戏服完全相同才采用，避免把外部改动误认成升级。
function previousOreGroups(workspace) {
  const groups = { ...workspace.groups };
  const targets = new Set(workspace.plans.filter(p => p.enabled).flatMap(p => p.rules.map(r => r.target)));
  for (const [key, additions] of [
    ["chlorophyteProducts", [947, 1006]],
    ["hardmodeOreGear", [364, 381, 1104, 1184, 365, 382, 1105, 1191, 366, 391, 1106, 1198]],
  ]) {
    if (!targets.has(key) || groups[key]) continue;
    const group = itemGroups[key];
    groups[key] = { ...group, ids: group.ids.filter(id => !additions.includes(id)) };
  }
  return { ...workspace, groups };
}

function fromLive(library, live) {
  const settings = settingsOf(live);
  // 2.6.0 曾把大写内置动作保存为命令。按当时实际下发的语义识别，
  // 不把命令编辑器的占位时长当成管理员设置的封禁时间。
  const previous = library.itemPlans && structuredClone(library.itemPlans);
  if (previous)
    for (const plan of previous.plans)
      for (const rule of plan.rules) {
        if (rule.action !== "触发命令") continue;
        const builtin = [...methods].find(
          ([, name]) => name === rule.command?.toLowerCase(),
        );
        if (builtin)
          Object.assign(rule, { action: builtin[0], command: "", duration: 0 });
      }
  if (previous) {
    const legacy = previousOreGroups(previous);
    const changed = Object.keys(legacy.groups).length !== Object.keys(previous.groups).length;
    if (changed && sameRules(compileItemPlans(legacy).config, live))
      return { ...legacy, settings };
    if (sameRules(compileItemPlans(previous).config, live))
      return { ...previous, settings };
  }
  const selected = library.presets.find(
    (p) => p.id === library.selectedId && sameRules(p.config, live),
  );
  const defaults = createDefaultPlans();
  const initial = compileItemPlans({
    settings,
    plans: defaults,
    groups: {},
  }).config;
  const tiered = createDefaultPlans().map((p) =>
    applyTierDefaults(
      p,
      "item",
      new Set(["item", "severe", "friendly", "broadcast"]),
    ),
  );
  const tierMatch = sameRules(
    live,
    compileItemPlans({ settings, plans: tiered, groups: {} }).config,
  );
  const plans = previous
    ? [
        ...legacyPlans(live, "游戏服当前配置", true),
        ...previous.plans.map((p) => ({ ...p, enabled: false })),
      ]
    : [
        ...(tierMatch
          ? tiered
          : sameRules(live, initial)
            ? defaults
            : legacyPlans(live, selected?.name || "游戏服当前配置", true)),
        ...library.presets
          .filter((p) => p !== selected)
          .flatMap((p) => legacyPlans(p.config, p.name, false)),
      ];
  const names = new Set();
  for (const p of plans) {
    const base = p.name.trim().slice(0, 32);
    p.name = base;
    for (let i = 2; names.has(p.name.toLowerCase()); i++) {
      const suffix = " (" + i + ")";
      p.name = base.slice(0, 32 - suffix.length) + suffix;
    }
    names.add(p.name.toLowerCase());
  }
  return { settings, plans, groups: previous?.groups ?? {} };
}

function revision(id, library, live) {
  return createHash("sha256")
    .update(
      JSON.stringify([id, library, settingsOf(live), ruleSignature(live)]),
    )
    .digest("hex");
}
// Share the original preset lock and atomic per-server file. Check the game again
// before replacing metadata, including disabled plans and group membership.
export function itemPlanRequest(
  store,
  id,
  read,
  publish,
  request = null,
  auditPlans,
) {
  return planRequest(
    {
      kind: "item",
      compile(input, live) {
        return compileItemPlans({
          ...input,
          settings: { chest: live.检测存箱, drop: live.检测丢弃, ...input?.settings },
        });
      },
      beforeWrite: withItemChecks,
      liveConfig,
      revision,
      sameConfig,
      fromLive,
    },
    store,
    id,
    read,
    publish,
    request,
    auditPlans,
  );
}
export function planRequest(
  { kind, compile, liveConfig, revision, sameConfig, fromLive, beforeWrite },
  store,
  id,
  read,
  publish,
  request = null,
  auditPlans,
) {
  return store.serial(async () => {
    const library = await store.read(id, kind);
    const response = await read();
    const live = liveConfig(response);
    const token = revision(id, library, live);
    if (request === null)
      return { revision: token, workspace: fromLive(library, live) };
    if (request.revision !== token)
      throw fail("游戏服或其他窗口已更改配置，请先导出草稿再刷新", 409);
    const { workspace, config } = compile(request.workspace, live);
    const next = {
      version: 1,
      selectedId: "",
      presets: [],
      [kind === "proj" ? "projectilePlans" : "itemPlans"]: workspace,
    };
    const changed = !sameConfig(config, live);
    if (changed) beforeWrite?.(response, config);
    try {
      if (changed) {
        await publish(kind === "proj" ? { ...live, ...config } : config);
        if (!sameConfig(config, liveConfig(await read())))
          throw fail("游戏服回读与下发的规则不一致", 502);
      }
      await store.write(id, kind, next);
    } catch (error) {
      if (changed) {
        try {
          const now = liveConfig(await read());
          if (sameConfig(now, config)) await publish(live);
          if (!sameConfig(liveConfig(await read()), live)) throw new Error();
        } catch {
          throw fail("保存异常且无法确认游戏服当前配置，请刷新核对", 502);
        }
      }
      throw error;
    }
    if (auditPlans) {
      try {
        auditPlans(fromLive(library, live), workspace);
      } catch {
        console.warn("[anti-cheat] 方案已保存，无法比较编辑器元数据");
      }
    }
    return { revision: revision(id, next, config), workspace };
  });
}
