import { randomId } from "../../../../../client/core/ids.js";
import {
  actionError,
  actions,
  defaultGroups,
  methodFields,
  period,
  stages,
} from "./rules.js";

export const groupKey = () => "custom-" + randomId();
const signature = (r) => JSON.stringify([r.stage, r.target]);
export function batchCollision(rows, checked, stage, { names } = defaultGroups) {
  if (stage === null) return "";
  const used = new Set();
  for (const row of rows) {
    if (!checked.has(row) && row.stage !== stage) continue;
    if (used.has(row.target))
      return names(row.target) + "在" + period(stage) + "会重复，请调整选择";
    used.add(row.target);
  }
  return "";
}

// An item can match multiple active rules before their respective unlocks.
// Aggregate a whole add operation into one notice. Never scan on page load.
export function overlapNotice(plans, current, added, { names, members, noun } = defaultGroups) {
  const covered = new Map();
  function mark(p, r) {
    for (const id of members(r.target))
      if (!covered.has(id)) covered.set(id, { p, r });
  }
  for (const p of plans)
    if (p.enabled || p === current) for (const r of p.rules) mark(p, r);
  const hits = new Set();
  let example = "";
  for (const r of added) {
    for (const id of members(r.target)) {
      if (!covered.has(id)) continue;
      hits.add(id);
      const prior = covered.get(id);
      if (!example)
        example =
          names(id) +
          "已在「" +
          prior.p.name +
          "」" +
          period(prior.r.stage) +
          "配置";
    }
    mark(current, r);
  }
  return hits.size
    ? example +
        (hits.size > 1
          ? "，共 " + hits.size + " 种" + noun + "可能重复命中"
          : "，可能重复命中")
    : "";
}

const format = (projectile) =>
  projectile ? "tsweb.projectile-plans" : "tsweb.item-plans";
const version = 1;
export function sameGroup(a, b) {
  if (a.name !== b.name || a.ids.length !== b.ids.length) return false;
  const ids = new Set(a.ids);
  return b.ids.every((id) => ids.has(id));
}
export function makePackage(plans, { groupEdits, builtIn, projectile } = defaultGroups) {
  // A changed built-in travels as a custom group so version 1 readers can load it
  // without overwriting the receiving server's built-in group.
  const exported = {};
  const remap = new Map();
  for (const plan of plans)
    for (const { target } of plan.rules) {
      if (!Object.hasOwn(groupEdits.value, target) || remap.has(target))
        continue;
      const key = Object.hasOwn(builtIn, target) ? groupKey() : target;
      remap.set(target, key);
      exported[key] = groupEdits.value[target];
    }
  return {
    format: format(projectile),
    version,
    groups: exported,
    plans: plans.map((plan) => ({
      ...plan,
      rules: plan.rules.map((r) => ({
        ...r,
        target: remap.get(r.target) ?? r.target,
      })),
    })),
  };
}
const check = (value, message) => {
  if (!value) throw new Error(message);
};
const validStage = new Set(["", ...stages.map(([name]) => name)]);
export function distinct(value, used) {
  const base = value.trim();
  let candidate = base;
  for (let n = 2; used.has(candidate); n++) {
    const suffix = " (" + n + ")";
    candidate = base.slice(0, 32 - suffix.length) + suffix;
  }
  used.add(candidate);
  return candidate;
}
function readName(value) {
  check(
    typeof value === "string" && value.trim() && value.length <= 32,
    "名称需要 1 到 32 个字符",
  );
  return value.trim();
}
export function prepareImport(input, current, { groupEdits, groups, builtIn, dict, projectile, noun, policies } = defaultGroups) {
  const validId = (id) => Number.isInteger(id) && id > 0 && !!dict[id];
  check(
    input?.format === format(projectile) && input.version === version,
    "请选择从" + noun + "限制方案导出的 JSON 文件",
  );
  check(Array.isArray(input.plans) && input.plans.length, "没有可导入的方案");
  check(
    input.groups &&
      typeof input.groups === "object" &&
      !Array.isArray(input.groups),
    "缺少" + noun + "组信息",
  );
  const usedNames = new Set(current.map((p) => p.name));
  const groupNames = new Set(Object.values(groups.value).map((g) => g.name));
  const added = {},
    remap = new Map();
  function importGroup(key, group) {
    const name = readName(group.name);
    check(
      Array.isArray(group.ids) &&
        group.ids.length &&
        group.ids.every(validId) &&
        new Set(group.ids).size === group.ids.length,
      "「" + name + "」包含无效或重复的" + noun,
    );
    const known = Object.entries({ ...groups.value, ...added }).find(([, g]) =>
      sameGroup(g, { name, ids: group.ids }),
    );
    if (known) {
      remap.set(key, known[0]);
      return;
    }
    const id = groupKey();
    remap.set(key, id);
    added[id] = {
      name: distinct(name, groupNames),
      ids: [...group.ids],
      icon: group.ids.includes(group.icon) ? group.icon : group.ids[0],
    };
  }
  for (const [key, group] of Object.entries(input.groups)) {
    check(/^custom-[a-f0-9-]{36}$/.test(key) && group, noun + "组标识无效");
    importGroup(key, group);
  }
  const plans = input.plans.map((p) => {
    const name = distinct(readName(p?.name), usedNames);
    check(Array.isArray(p.rules), "「" + name + "」缺少规则列表");
    const seen = new Set();
    const rules = p.rules.map((r, i) => {
      const invalid = "「" + name + "」第 " + (i + 1) + " 条规则";
      check(r && typeof r === "object", invalid + "无效");
      // Older files refer to unmodified built-ins by key alone.
      if (
        typeof r.target === "string" &&
        Object.hasOwn(builtIn, r.target) &&
        groupEdits.value[r.target] &&
        !remap.has(r.target)
      )
        importGroup(r.target, builtIn[r.target]);
      const target = remap.get(r.target) ?? r.target;
      check(
        validId(target) ||
          (typeof target === "string" &&
            (Object.hasOwn(builtIn, target) || remap.has(r.target))),
        invalid + "的" + noun + "或" + noun + "组不存在",
      );
      check(validStage.has(r.stage), invalid + "的时段无效");
      if (!projectile)
        check(
          Number.isInteger(r.limit) && r.limit >= 1 && r.limit <= 2147483647,
          invalid + "的数量无效",
        );
      check(
        (actions.includes(r.action) || policies?.value.some(p => p.key === r.action)) &&
          (r.action !== "触发命令" || typeof r.command === "string") &&
          !actionError(r),
        invalid + "的处理方式、命令或封禁时长无效",
      );
      const row = {
        target,
        ...(projectile ? {} : { limit: r.limit }),
        stage: r.stage,
        ...methodFields(r),
      };
      check(!seen.has(signature(row)), invalid + "在同一时段重复");
      seen.add(signature(row));
      return row;
    });
    const cover =
      validId(p.cover) || stages.some(([, image]) => image === p.cover)
        ? p.cover
        : projectile
          ? 108
          : 3617;
    return { name, cover, enabled: false, rules };
  });
  const used = new Set(plans.flatMap((p) => p.rules.map((r) => r.target)));
  return {
    plans,
    groups: Object.fromEntries(
      Object.entries(added).filter(([key]) => used.has(key)),
    ),
  };
}
