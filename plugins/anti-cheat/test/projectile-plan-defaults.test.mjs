import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { builtIn, itemPlanTemplates } from "../item-plan-data.js";
import {
  defaults,
  servers,
  projectileProfile,
} from "../ui/previews/projectile-plans/defaults.js";
import { sourceItems } from "../ui/previews/projectile-plans/weaponRules.js";

const read = (file) =>
  JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const shots = read("../../data-projectiles/client/ProjectileData.json").dict;
const items = new Set(
  read("../../data-items/client/ID.json").list.map((i) => i.id),
);
const rows = (server) => defaults(server).plans.flatMap((p) => p.rules);
const rules = new Map(rows(servers[0]).map((r) => [r.target, r]));
test("弹幕默认方案按服务器隔离，编号有效且每种弹幕只处理一次", () => {
  for (const server of servers) {
    const list = rows(server);
    assert.equal(list.length, new Set(list.map((r) => r.target)).size);
    for (const r of list) assert.ok(shots[r.target], String(r.target));
  }
  const map = read("../../data-projectiles/client/ProjectileSources.json");
  for (const [shot, id] of Object.entries(sourceItems)) {
    assert.ok(items.has(id));
    assert.ok(map.byProjectile[shot]?.includes(id), "装备来源 #" + shot);
  }
  for (const server of servers) for (const { target } of rows(server))
    assert.ok(map.byProjectile[target] || map.origins[target], "来源 #" + target);
  assert.equal(rules.size, 242);
  assert.deepEqual(
    rows(servers[1]).map((x) => x.target),
    [108, 164, 1047, 136, 137, 138, 142, 143, 144],
  );
  assert.ok(!rules.has(1047) && rules.has(857));
  for (const id of [136, 137, 138, 142, 143, 144]) {
    assert.equal(rules.get(id).stage, "");
    assert.equal(rules.get(id).action, "踢出");
  }
  assert.deepEqual(
    projectileProfile.builtIn.biomeSprays.ids.slice().sort((a, b) => a - b),
    [145, 146, 147, 148, 149, 1015, 1016, 1017],
  );
});
test("装备弹幕与单件持有规则逐项一致，明确列出的武器优先于装备组", () => {
  const inventory = itemPlanTemplates.find(
    (t) => t.name === "原版开荒 Boss 物品",
  ).rules;
  for (const [shot, item] of Object.entries(sourceItems)) {
    const rule =
      inventory.find((r) => r.target === item) ??
      inventory.find((r) => builtIn[r.target]?.ids.includes(item));
    assert.equal(rule.limit, 1);
    const { stage, action, command, duration } = rule;
    assert.deepEqual(
      rules.get(Number(shot)),
      { target: Number(shot), stage, action, command, duration },
      "#" + shot,
    );
  }
  assert.equal(rules.get(107).stage, "全部三王");
  assert.equal(rules.get(106).stage, "毁灭者");
  assert.equal(rules.get(387).stage, "双子魔眼");
  assert.equal(rules.get(982).stage, "任意三王");
  assert.equal(rules.get(85).stage, "机械骷髅王");
  assert.equal(rules.get(183).action, "踢出");
});
test("多段武器、召唤物、鞭子触发和特殊弹药齐全，排除通用弹药和早期共用攻击", () => {
  for (const [stage, ...ids] of [
    ["全部三王", 107, 973, 983],
    [
      "世纪之花",
      984,
      985,
      150,
      151,
      152,
      191,
      192,
      193,
      194,
      195,
      1032,
      1038,
      338,
      339,
      340,
      341,
      803,
      804,
      805,
      806,
      807,
      808,
      809,
      810,
    ],
    [
      "拜月教教徒",
      611,
      612,
      613,
      614,
      615,
      616,
      625,
      626,
      627,
      628,
      630,
      631,
      636,
      953,
      1034,
      1039,
    ],
    [
      "月亮领主",
      632,
      633,
      641,
      642,
      643,
      644,
      603,
      604,
      714,
      715,
      716,
      717,
      718,
      1035,
      1045,
    ],
  ])
    for (const id of ids) {
      const rule = rules.get(id);
      assert.deepEqual(
        [rule.stage, rule.action, rule.duration],
        [stage, "封禁", 10080],
        "#" + id,
      );
    }
  for (const id of [1, 10, 14, 181, 242, 972])
    assert.ok(!rules.has(id), "#" + id);
  assert.equal(rules.get(302).action, "踢出");
  assert.equal(sourceItems[302], undefined);
});

import {
  readDamage,
  damageConfig,
} from "../ui/previews/projectile-plans/damage.js";
test("伤害设置兼容旧草稿，保留零阈值、限时封禁和命令大小写", () => {
  assert.deepEqual(damageConfig(readDamage({ damageLimit: 10000 })), {
    伤害上限: 10000,
    伤害处理方式: "ban",
    伤害封禁分钟: 0,
  });
  for (const method of ["log", "kick", "ban", "/bc AbC {projid}"]) {
    const config = {
      伤害上限: 0,
      伤害处理方式: method,
      伤害封禁分钟: method === "ban" ? 180 : 0,
    };
    assert.deepEqual(damageConfig(readDamage(config)), config);
  }
});
