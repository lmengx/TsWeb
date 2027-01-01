import { isTier } from "./penalties.js";
// 本地保存使用和游戏服相同的字段，兼容旧预览仅有 damageLimit 的草稿。
const methods = { ban: "封禁", kick: "踢出", log: "记录" };
export function readDamage(config) {
  const raw = config.伤害处理方式?.trim() || "ban";
  const method = Object.hasOwn(methods, raw.toLowerCase())
    ? raw.toLowerCase()
    : raw;
  const action = isTier(method)
    ? method
    : Object.hasOwn(methods, method)
      ? methods[method]
      : "触发命令";
  return {
    damageLimit: config.伤害上限 ?? config.damageLimit ?? 20000,
    damage: {
      action,
      duration: config.伤害封禁分钟 ?? 0,
      command: action === "触发命令" ? method : "",
    },
  };
}
export function damageConfig({ damageLimit, damage }) {
  return {
    伤害上限: damageLimit,
    伤害处理方式: isTier(damage.action)
      ? damage.action
      : (Object.keys(methods).find((key) => methods[key] === damage.action) ??
        damage.command.trim()),
    伤害封禁分钟: damage.action === "封禁" ? damage.duration : 0,
  };
}
