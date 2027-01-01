export const palette = [
  ["#8174f7", "紫罗兰"],
  ["#448afa", "蓝色"],
  ["#06a8c2", "湖蓝"],
  ["#13af8c", "青绿"],
  ["#70ad31", "草绿"],
  ["#eca223", "琥珀"],
  ["#f27942", "橙色"],
  ["#ed536a", "绯红"],
  ["#df59ae", "玫红"],
  ["#977ca8", "灰紫"],
];
export const marks = [
  ["box", "物品"],
  ["shieldBolt", "严惩"],
  ["message", "提醒"],
  ["command", "命令"],
  ["layers", "分级"],
  ["shield", "保护"],
  ["scan", "检测"],
  ["groupBox", "物品组"],
  ["activity", "活动"],
  ["users", "玩家"],
  ["clock", "时间"],
  ["globe", "世界"],
  ["server", "服务器"],
  ["key", "权限"],
  ["trophy", "奖励"],
  ["info", "注意"],
  ["sun", "白天"],
  ["moon", "夜晚"],
  ["file", "记录"],
  ["grid", "分类"],
];
export const defaultColor = (id) =>
  ({
    item: "#8174f7",
    severe: "#ed536a",
    friendly: "#13af8c",
    broadcast: "#eca223",
  })[id] ?? palette[1][0];
export const validColor = (value) =>
  typeof value === "string" && /^#[\da-f]{6}$/i.test(value);
function invalidMark(o) {
  return (
    (o.color !== undefined && !validColor(o.color)) ||
    (o.icon !== undefined && !marks.some(([key]) => key === o.icon))
  );
}
export const levelColor = (action) =>
  ["#8592a7", "#13af8c", "#eca223", "#f27942", "#ed536a", "#8174f7"][
    types.indexOf(action)
  ] || palette[0][0];
export const markStyle = (p, l) => ({
  "--ac-mark": l?.color || p.color || defaultColor(p.id),
});
export const types = ["记录", "警告", "踢出", "封禁", "永久封禁", "触发命令"];
export const periods = [
  "永久累计",
  "最近 24 小时",
  "最近 7 天",
  "最近 30 天",
  "滚动天数",
  "连续无违规后清零",
];
export const minutes = [10, 30, 60, 360, 720, 1440, 4320, 10080, 43200];
export function duration(n) {
  if (n % 1440 === 0) return n / 1440 + " 天";
  if (n % 60 === 0) return n / 60 + " 小时";
  return n + " 分钟";
}
export function level(
  start = 1,
  action = "警告",
  time = 60,
  loot = "跟随全局",
  announce = true,
) {
  return { start, action, time, loot, announce, whisper: true, command: "" };
}
export function policy(id, name, icon, levels, builtin = false) {
  return {
    id,
    name,
    icon,
    color: defaultColor(id),
    builtin,
    levels,
    scope: "当前世界",
    period: periods[0],
    days: 7,
    merge: 10,
    group: "",
    showCount: true,
    showNext: true,
    template: "",
  };
}
export const builtins = () => [
  policy(
    "item",
    "物品或弹幕违规",
    "box",
    [
      level(1, "警告", 60, "没收"),
      level(3, "封禁", 60, "没收"),
      level(4, "封禁", 1440, "没收"),
      level(5, "永久封禁", 60, "没收"),
    ],
    true,
  ),
  policy(
    "severe",
    "严重违规",
    "shieldBolt",
    [
      level(1, "封禁"),
      level(2, "封禁", 1440),
      level(3, "封禁", 10080),
      level(4, "永久封禁"),
    ],
    true,
  ),
  policy(
    "friendly",
    "友好提醒",
    "message",
    [
      level(1, "警告", 60, "跟随全局", false),
      level(4),
      level(6, "踢出"),
      level(10, "封禁"),
    ],
    true,
  ),
];
export function initial() {
  return [
    ...builtins(),
    policy("broadcast", "广播盒违规", "command", [
      level(1, "警告", 60, "不没收", false),
      level(3, "踢出", 60, "不没收"),
    ]),
  ];
}
export function stepFor(p, n) {
  for (let i = p.levels.length - 1; i >= 0; i--) {
    if (p.levels[i].start <= n) return p.levels[i];
  }
  return p.levels[0];
}
export function range(p, i) {
  const a = p.levels[i].start,
    b = p.levels[i + 1]?.start;
  return !b
    ? "第 " + a + " 次起"
    : b === a + 1
      ? "第 " + a + " 次"
      : "第 " + a + "–" + (b - 1) + " 次";
}
export function effect(l, items = false, confiscate = false) {
  const text = l.action === "封禁" ? "封禁 " + duration(l.time) : l.action;
  return items && (l.loot === "没收" || (l.loot === "跟随全局" && confiscate))
    ? "没收并" + text
    : text;
}
export function summary(p, items = true) {
  return p.levels
    .map((l, i) => range(p, i) + " · " + effect(l, items))
    .join("\n");
}
export const tokens = [
  "playername",
  "itemname",
  "projname",
  "count",
  "action",
  "nextAction",
  "policy",
  "reason",
  "stack",
  "threshold",
];
export function message(
  p,
  count,
  source = p.id === "severe" ? "proj" : "item",
  confiscate = false,
  announcement = false,
) {
  const l = stepFor(p, count),
    next = stepFor(p, count + 1);
  const item = source !== "proj" && source !== "damage";
  const transfer = source === "drop" || source === "chest";
  const [id, name, stack, threshold] =
    source === "restricted"
      ? [4956, "天顶剑", 1, 1]
      : p.id === "broadcast"
      ? [3617, "广播盒", 1, 1]
      : p.id === "severe"
        ? [75, "坠落之星", 653, 500]
        : p.id === "friendly"
          ? [5522, "鬼魂巨石", 60, 50]
          : [29, "生命水晶", 1000, 998];
  const msg = {
    playername: "小明",
    itemname: item ? name : "",
    stack: item ? stack : "",
    threshold: item ? threshold : "",
    projname: item ? "" : "星云烈焰",
    count,
    action: effect(l, item && !transfer, confiscate),
    nextAction: effect(next),
    policy: p.name,
    reason: ({
      drop: "阻止丢出违禁物品",
      chest: "阻止存入箱子违禁物品",
      damage: "弹幕伤害超限",
      proj: "发射受限弹幕",
    })[source] ?? "持有违禁物品",
  };
  if (p.template)
    return p.template.replace(/{(\w+)}/g, (s, k) =>
      Object.hasOwn(msg, k) ? msg[k] : s,
    );
  const tally = p.showCount ? "，累计违规 " + count + " 次" : "";
  const followUp = p.showNext && l.action !== "永久封禁"
    ? "下次违规将" + msg.nextAction + "。" : "";
  if (announcement) {
    const verb = source === "drop" ? "尝试丢出" : source === "chest" ? "尝试将" : "持有";
    const detail = item
      ? verb + (threshold > 1 ? "" : "违禁品") + `[i:${id}]×${stack}` +
        (source === "chest" ? "存入箱子" : "") + (threshold > 1 ? "，超过当前阶段合理值" : "")
      : source === "damage" ? `发射「${msg.projname}」，弹幕伤害异常` : `发射受限弹幕「${msg.projname}」`;
    return `玩家“${msg.playername}”${detail}${tally}，已${msg.action}。${followUp}`;
  }
  const who =
    msg.playername +
    (item ? " " : "") +
    msg.reason +
    "「" +
    (msg.itemname || msg.projname) +
    "」" +
    (item ? "×" + stack + "（单格阈值 " + threshold + "）" : "");
  return who + tally + "。本次" + msg.action + "。" + followUp;
}
export function templateError(template) {
  const unknown = template
    .match(/{[^{}]*}/g)
    ?.find((k) => !tokens.includes(k.slice(1, -1)));
  if (unknown) return "不支持的占位符 " + unknown;
  return "";
}

export function policyNameError(name, all, id) {
  const value = name.trim();
  if (!value || value.length > 20) return "策略名称需要 1 至 20 个字";
  if (all.some((o) => o.id !== id && o.name.trim() === value))
    return "策略名称重复";
  return "";
}

export function validate(p, all) {
  if (
    !p ||
    typeof p.id !== "string" ||
    !/^[a-z0-9_-]{1,64}$/.test(p.id) ||
    typeof p.name !== "string" ||
    typeof p.template !== "string" ||
    p.template.length > 1024 ||
    typeof p.group !== "string" ||
    p.group.length > 64 ||
    !periods.includes(p.period) ||
    !["当前世界", "当前服务器"].includes(p.scope) ||
    !Array.isArray(p.levels) ||
    p.levels.length > 100 ||
    ![p.builtin, p.showCount, p.showNext].every((v) => typeof v === "boolean")
  )
    return "策略格式无效";
  if (invalidMark(p)) return "请选择有效的策略颜色和图标";
  const nameError = policyNameError(p.name, all, p.id);
  if (nameError) return nameError;
  if (!p.levels.length || p.levels[0].start !== 1)
    return "首个等级须从第 1 次开始";
  for (const [i, l] of p.levels.entries()) {
    if (
      !l ||
      !types.includes(l.action) ||
      !["没收", "不没收", "跟随全局"].includes(l.loot) ||
      typeof l.announce !== "boolean" ||
      typeof l.whisper !== "boolean" ||
      typeof l.command !== "string" ||
      l.command.length > 1024 ||
      /[\x00-\x1f]/.test(l.command)
    )
      return "等级配置无效";
    if (invalidMark(l)) return "第 " + (i + 1) + " 级的颜色或图标无效";
    if (
      !Number.isInteger(l.start) ||
      l.start < 1 ||
      l.start > 99999 ||
      (i && l.start <= p.levels[i - 1].start)
    )
      return "第 " + (i + 1) + " 级的起始次数须大于前一级，最多 99999 次";
    if (i < p.levels.length - 1 && l.action === "永久封禁")
      return "永久封禁应放在最后一级";
    if (
      l.action === "封禁" &&
      (!Number.isInteger(l.time) || l.time < 1 || l.time > 5256000)
    )
      return "封禁时长须为 1 到 5256000 分钟";
    if (l.action === "触发命令" && !/^\/[^\n\r]+$/.test(l.command.trim()))
      return "请填写以 / 开头的单行命令";
  }
  if (
    periods.indexOf(p.period) >= 4 &&
    (!Number.isInteger(p.days) || p.days < 1 || p.days > 3650)
  )
    return "累计天数须为 1 到 3650 天";
  if (!Number.isInteger(p.merge) || p.merge < 0 || p.merge > 3600)
    return "合并时间须为 0 到 3600 秒";
  const invalidTemplate = templateError(p.template);
  if (invalidTemplate) return invalidTemplate;
  if (
    p.group &&
    all.some(
      (o) =>
        o.id !== p.id &&
        o.group === p.group &&
        (o.scope !== p.scope ||
          o.period !== p.period ||
          (periods.indexOf(p.period) >= 4 && o.days !== p.days)),
    )
  )
    return "同一累计组需使用相同的范围和周期";
  return "";
}

// Only map defaults, never a saved workspace.
export function defaultPolicy(r, kind) {
  if (r.action === "踢出") return "item";
  if (r.action === "封禁" && (r.duration === 10080 || r.duration === 0))
    return "severe";
  if (kind === "item" && r.target === 3617 && r.action === "触发命令")
    return "broadcast";
  if (
    kind === "item" &&
    [3615, 5522, 5383, 5520].includes(r.target) &&
    ["记录", "触发命令"].includes(r.action)
  )
    return "friendly";
  return null;
}

export function isTier(action) {
  return typeof action === "string" && /^tier:[a-z0-9_-]{1,64}$/.test(action);
}
export function applyTierDefaults(plan, kind, available) {
  for (const rule of plan.rules) {
    const id = defaultPolicy(rule, kind);
    if (id && available.has(id))
      Object.assign(rule, {
        action: "tier:" + id,
        duration: 1440,
        command: "",
      });
  }
  return plan;
}
export function references(kind, workspace) {
  const refs = [];
  function add(r, name, enabled) {
    if (isTier(r?.action))
      refs.push({ id: r.action.slice(5), kind, name, enabled });
  }
  for (const plan of workspace.plans)
    for (const rule of plan.rules) add(rule, plan.name, plan.enabled);
  add(workspace.settings.damage, "异常伤害", workspace.settings.enabled);
  return refs;
}
