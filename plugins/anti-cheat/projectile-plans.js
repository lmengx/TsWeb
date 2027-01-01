import { isTier } from "./penalties.js";
import { createHash } from "node:crypto";
import { compileProjectilePlans, planRequest } from "./item-plans.js";
import { projectileProfile, defaults } from "./projectile-plan-data.js";
import { damageConfig, readDamage } from "./projectile-damage.js";
import { presetConfig } from "./presets.js";

export function checkDamageSupport(data, config) {
  for (let i = 0; i < 5 && data?.config; i++) data = data.config;
  const { damage } = readDamage(config);
  if (damage.action === "封禁" && damage.duration === 0) return;
  if (
    typeof data?.伤害处理方式 !== "string" ||
    !Number.isInteger(data.伤害封禁分钟)
  )
    throw Object.assign(
      new Error(
        "游戏服尚不支持自定义伤害处罚，本次未写入。请先更新并加载反作弊游戏端 2.6.0 或更高版本。",
      ),
      { status: 409 },
    );
}

function liveConfig(data) {
  for (let i = 0; i < 5 && data?.config; i++) data = data.config;
  const config = presetConfig("proj", data);
  // 旧游戏服接受大写的内置处理名。命令及参数保留原有大小写。
  for (const group of config.限制列表)
    for (const rule of group.限制弹幕)
      if (actions.has(rule.method.toLowerCase()))
        rule.method = rule.method.toLowerCase();
  return {
    ...data,
    ...config,
    ...damageConfig(readDamage(data)),
  };
}
function settingsOf(c) {
  return { enabled: c.启用, ...readDamage(c) };
}
// Order between independent targets can change when grouping by plan.
// Preserve the order and multiplicity of actions for the same stage and ID.
function signature(c) {
  const rows = new Map();
  for (const g of c.限制列表)
    for (const r of g.限制弹幕) {
      const key = JSON.stringify([g.进度, r.id]);
      if (!rows.has(key)) rows.set(key, []);
      rows
        .get(key)
        .push([r.method, r.method === "ban" ? (r.banDurationMinutes ?? 0) : 0]);
    }
  return JSON.stringify(
    [...rows].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}
function sameConfig(a, b) {
  return (
    signature(a) === signature(b) &&
    JSON.stringify(settingsOf(a)) === JSON.stringify(settingsOf(b))
  );
}
function revision(id, library, live) {
  return createHash("sha256")
    .update(JSON.stringify([id, library, settingsOf(live), signature(live)]))
    .digest("hex");
}

const actions = new Map([
  ["ban", "封禁"],
  ["kick", "踢出"],
  ["log", "记录"],
]);
function flatten(config) {
  return config.限制列表.flatMap((g) =>
    g.限制弹幕.map((r) => ({
      target: r.id,
      stage: g.进度 === "始终生效" ? "" : g.进度,
      action: isTier(r.method)
        ? r.method
        : (actions.get(r.method) ?? "触发命令"),
      duration: r.method === "ban" ? (r.banDurationMinutes ?? 0) : 1440,
      command: isTier(r.method) || actions.has(r.method) ? "" : r.method,
    })),
  );
}

// Classify only the rules actually installed. Never fill gaps or replace live punishments.
function classify(config, presetName) {
  const rows = flatten(config);
  const build =
    rows.some((r) => r.target === 1047 && !r.stage) &&
    !rows.some((r) => r.target === 857 && !r.stage);
  const templates = presetName
    ? []
    : projectileProfile.templates.filter(
        (t) =>
          !t.rules.some((r) => !r.stage && r.target === (build ? 857 : 1047)),
      );
  const plans = templates.map(({ name, cover }) => ({
    name,
    cover,
    enabled: true,
    rules: [],
  }));
  const index = new Map();
  templates.forEach((t, i) =>
    t.rules.forEach((r, rank) => index.set(r.target, { i, rank })),
  );
  const extras = [];
  const counts = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.stage, row.target]);
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    const template = index.get(row.target);
    if (template && n === 0) {
      plans[template.i].rules.push(row);
      continue;
    }
    const slot = template ? n - 1 : n;
    extras[slot] ??= {
      name: presetName || "游戏服补充规则",
      cover: 108,
      enabled: !presetName,
      rules: [],
    };
    extras[slot].rules.push(row);
  }
  for (const plan of plans)
    plan.rules.sort(
      (a, b) => index.get(a.target).rank - index.get(b.target).rank,
    );
  if (!rows.length) {
    if (!presetName)
      return defaults({ key: "progress" }).plans.map((p) => ({
        ...p,
        enabled: false,
      }));
    return [{ name: presetName, cover: 108, enabled: false, rules: [] }];
  }
  return [...plans.filter((p) => p.rules.length), ...extras];
}
export const currentWorkspace = (library, response) =>
  fromLive(library, liveConfig(response));
function fromLive(library, live) {
  const previous = library.projectilePlans;
  const settings = settingsOf(live);
  const current = signature(live);
  if (
    previous &&
    signature(compileProjectilePlans(previous).config) === current
  )
    return { ...previous, settings };
  const plans =
    previous && !live.限制列表.some((g) => g.限制弹幕.length)
      ? []
      : classify(live);
  if (previous) {
    plans.push(...previous.plans.map((p) => ({ ...p, enabled: false })));
  } else {
    for (const preset of library.presets) {
      if (
        preset.id === library.selectedId &&
        signature(preset.config) === current
      )
        continue;
      plans.push(...classify(preset.config, preset.name));
    }
  }
  const used = new Set();
  for (const p of plans) {
    const base = p.name.trim().slice(0, 32);
    p.name = base;
    for (let i = 2; used.has(p.name.toLowerCase()); i++) {
      const suffix = " (" + i + ")";
      p.name = base.slice(0, 32 - suffix.length) + suffix;
    }
    used.add(p.name.toLowerCase());
  }
  return { settings, plans, groups: previous?.groups ?? {} };
}
export function projectilePlanRequest(...args) {
  return planRequest(
    {
      kind: "proj",
      compile: compileProjectilePlans,
      beforeWrite: checkDamageSupport,
      liveConfig,
      revision,
      sameConfig,
      fromLive,
    },
    ...args,
  );
}
