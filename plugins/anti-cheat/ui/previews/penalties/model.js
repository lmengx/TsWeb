export * from "../../components/penalties/model.js";
import { initial, effect, stepFor } from "../../../penalties.js";
import { history } from "../../components/penalties/model.js";
export function records(now = Date.now()) {
  // 来源和计数策略分开，按发生顺序累加，确保跨来源历史记录的实际等级正确。
  const samples = [
    ["小明", "item", ["物品·泰拉闪耀靴", "物品·生命水晶 ×1000", "弹幕·水流"]],
    [
      "星河",
      "item",
      ["弹幕·星云烈焰", "物品·神圣头盔", "弹幕·泡泡", "弹幕·水流"],
    ],
    ["柚子茶", "item", ["物品·神圣头盔"]],
    ["北屿", "severe", ["弹幕·伤害超限", "物品·天顶剑", "弹幕·伤害超限"]],
    ["夜航", "friendly", Array(5).fill("物品·巨石 ×100")],
    ["方块鱼", "broadcast", ["物品·广播盒", "物品·广播盒"]],
    ["小满", "item", ["弹幕·水流", "物品·泰拉闪耀靴"]],
    ["柚子茶", "severe", ["弹幕·伤害超限"]],
    ["星河", "friendly", ["物品·巨石 ×100"]],
  ];
  const policies = initial();
  return samples.map(([player, id, examples], i) => {
    const p = policies.find((o) => o.id === id);
    return {
      player,
      id,
      events: examples
        .map((text, j) => {
          const [source, reason] = text.split("·");
          return {
            source,
            reason,
            time:
              now -
              60000 * (3 + i * 13 + (examples.length - 1 - j) * (i + 1) * 380),
            amount: 1,
            action: effect(stepFor(p, j + 1), source === "物品"),
          };
        })
        .reverse(),
    };
  });
}

export function applyAdjustment(
  rows,
  policies,
  players,
  adjust,
  now = Date.now(),
) {
  const { player, id, count, before } = adjust;
  const p = policies.find((o) => o.id === id);
  if (!p || !players.includes(player)) throw Error("玩家或处罚策略不存在");
  if (!Number.isSafeInteger(count) || count < 0 || count > 99999)
    throw Error("请输入 0 到 99999 的整数");
  const actual = history(rows, policies, player, p, now).count;
  if (actual !== before) throw Error("累计次数已变化，请刷新核对后重试");
  if (count === actual) throw Error("调整后的次数没有变化");
  let row = rows.find((r) => r.id === id && r.player === player);
  if (!row) {
    row = { player, id, events: [] };
    rows.push(row);
  }
  row.events.unshift({
    time: now,
    source: "管理调整",
    setTo: count,
    previous: actual,
    action: actual + " → " + count + " 次",
  });
}
