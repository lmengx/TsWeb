import { readDamage } from "./projectile-damage.js";
import { createItemPlan } from "./item-plan-data.js";
import { weaponRules } from "./projectile-weapon-rules.js";

const ban = (stage, ...ids) =>
  ids.map((target) => ({
    stage,
    target,
    action: "封禁",
    duration: 0,
    command: "",
  }));
const kick = (stage, ...ids) =>
  ids.map((target) => ({
    stage,
    target,
    action: "踢出",
    duration: 1440,
    command: "",
  }));
const rockets = [136, 137, 138, 142, 143, 144];
// 两服原有的独立策略。环境改造枪按基础 145 加溶液的 shoot 偏移量。
const sprays = [145, 146, 147, 149, 148, 1015, 1016, 1017];
// 独立于装备进度的远端规则，不跟随持有处罚变化。
const progression = [
  ...weaponRules,
  ...kick("血肉墙", 89, 90), // 水晶弹及其碎片
  ...kick("世纪之花", 302), // 敌方狙击弹，不是狙击步枪的高速子弹
  ...ban("月亮领主", 610), // 星尘链锯没有对应的可用物品
];
const pillars = progression.filter((r) => r.stage === "拜月教教徒");
const lunar = progression.filter((r) => r.stage === "月亮领主");
const boss = progression.filter(
  (r) => !["拜月教教徒", "月亮领主"].includes(r.stage),
);
const ids = (rules) => rules.map((r) => r.target);
const danger = (name, extra, cover, description) => ({
  name,
  cover,
  description,
  rules: [...ban("", 108, 164, extra), ...kick("", ...rockets)],
});
const templates = [
  {
    name: "原版开荒 Boss 弹幕",
    cover: "King_Slime",
    description: "史莱姆王至光之女皇，按装备持有规则限制弹幕",
    rules: boss,
  },
  {
    name: "四柱武器弹幕",
    cover: 630,
    description: "拜月教教徒前，日耀、星旋、星云与星尘武器",
    rules: pillars,
  },
  {
    name: "月亮领主与毕业装备",
    cover: "Moon_Lord",
    description: "月亮领主前，天顶剑、终极棱镜与星尘工具等",
    rules: lunar,
  },
  {
    name: "环境改造喷射",
    cover: 146,
    description: "血肉墙前，限制八种环境改造喷射",
    rules: kick("血肉墙", ...sprays),
  },
  danger(
    "开荒服 · 危险弹幕",
    857,
    108,
    "全时期，炸药、地雷、第一分形及二、四型弹药",
  ),
  danger(
    "建筑服 · 危险弹幕",
    1047,
    1047,
    "全时期，炸药、地雷、彩虹巨石及二、四型弹药",
  ),
];
export const projectileProfile = {
  templates,
  builtIn: {
    explosiveRounds: { name: "二型与四型爆炸弹药", icon: 137, ids: rockets },
    biomeSprays: { name: "环境改造喷射", icon: 146, ids: sprays },
    beeWeapons: {
      name: "蜂后武器弹幕",
      icon: 183,
      ids: ids(boss.filter((r) => r.stage === "蜂后")),
    },
    pillars: { name: "四柱武器弹幕", icon: 630, ids: ids(pillars) },
    lunar: { name: "月亮领主与毕业装备", icon: 933, ids: ids(lunar) },
  },
  commands: [
    { desc: "广播提醒", label: '/bc "{playername}请勿使用弹幕 #{projid}"' },
    { desc: "踢出玩家", label: '/kick "{playername}" "违规弹幕 #{projid}"' },
    { desc: "封禁玩家", label: '/banp "{playername}" "违规弹幕 #{projid}"' },
  ],
  featured: [
    108, 164, 1047, 137, 183, 146, 857, 409, 915, 931, 630, 636, 633, 933, 502,
    1100,
  ],
};
export function defaults(server) {
  const build = server.key === "build";
  return {
    settings: { enabled: true, ...readDamage(server) },
    groups: {},
    plans: (build ? templates.slice(-1) : templates.slice(0, -1)).map((p) =>
      createItemPlan(p, p.name, p.cover, true),
    ),
  };
}
