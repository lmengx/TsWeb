import test from "node:test";
import assert from "node:assert/strict";
import {
  builtIn,
  createDefaultPlans,
  createItemPlan,
  itemPlanTemplates,
} from "../ui/utils/itemPlanDefaults.js";

test("开荒初始方案保留各时期的独立规则，建筑服模板仅供选用", () => {
  const plans = createDefaultPlans();
  assert.deepEqual(
    plans.map((p) => p.rules.length),
    [278, 107, 6, 22, 11],
  );
  assert.ok(plans.every((p) => p.enabled));
  const rules = plans.flatMap((p) => p.rules);
  assert.equal(new Set(rules.map((r) => r.stage)).size, 22);
  assert.equal(
    new Set(rules.map((r) => [r.stage, r.target].join("/"))).size,
    rules.length,
  );
  assert.deepEqual(
    rules
      .filter((r) => r.action === "触发命令")
      .map((r) => [r.target, r.limit, r.command]),
    [
      [3617, 1, '/bc "{playername}请勿使用{itemname}"'],
      ...[5522, 5383, 5520, 5521].map((id) => [
        id,
        id === 5521 ? 100 : 50,
        '/bc "{playername}请勿批量使用{itemname}"',
      ]),
    ],
  );
});

test("毕业服对天顶剑、任意贝壳电话和泰拉闪耀靴分别按单格 100 件封禁一天", () => {
  const optional = itemPlanTemplates.find((t) => !t.initial);
  assert.deepEqual(
    optional.rules,
    [4956, "shellphones", 5000].map((target) => ({
      target,
      stage: "",
      limit: 100,
      action: "封禁",
      duration: 1440,
      command: "",
    })),
  );
});

test("从内置模板、当前方案或空白创建，副本停用且独立", () => {
  const template = itemPlanTemplates[0];
  const original = createDefaultPlans()[0];
  original.rules[0].limit = 77;
  const copy = createItemPlan(original, "副本", 2336);
  const fresh = createItemPlan(template, "默认", template.cover);
  assert.equal(copy.enabled, false);
  assert.equal(copy.rules[0].limit, 77);
  assert.equal(fresh.rules[0].limit, 1);
  copy.rules[0].limit = 99;
  fresh.rules.length = 0;
  assert.equal(original.rules[0].limit, 77);
  assert.equal(template.rules.length, 278);
  assert.deepEqual(createItemPlan(null, "空白", 3617), {
    name: "空白",
    cover: 3617,
    enabled: false,
    rules: [],
  });
});

test("时段内相同处理方式连续，开荒默认封禁均为七天", () => {
  for (const plan of createDefaultPlans()) {
    const seen = new Set();
    let last = "";
    for (const r of plan.rules) {
      if (r.action === "封禁") assert.equal(r.duration, 10080);
      const key = [r.stage, r.action, r.command].join("/");
      if (key !== last) {
        assert.ok(!seen.has(key), plan.name + " " + key + " 被拆开");
        seen.add(key);
        last = key;
      }
    }
  }
});

test("宝藏袋、神圣套装、铂金币与晶塔的默认处理方式一致，保留阶段阈值", () => {
  const [boss, excess, , , pylons] = createDefaultPlans();
  const bags = boss.rules.filter((r) => builtIn.bags.ids.includes(r.target));
  assert.deepEqual(
    bags.map((r) => r.target).sort(),
    [...builtIn.bags.ids].sort(),
  );
  for (const [target, stage] of [
    [3319, "克苏鲁之眼"],
    [3325, "毁灭者"],
    [3326, "双子魔眼"],
    [3331, "拜月教教徒"],
    [5111, "巨鹿"],
  ]) {
    assert.equal(bags.find((r) => r.target === target).stage, stage);
  }
  const coins = excess.rules.filter((r) => r.target === 74);
  assert.deepEqual(
    coins.map((r) => r.limit),
    [9998, 100, 1000],
  );
  assert.ok(pylons.rules.every((r) => r.limit === 9998));
  const armor = boss.rules.filter((r) => r.stage === "任意三王");
  assert.deepEqual(
    armor.map((r) => r.target),
    [1225, "hallowedGear"],
  );
  const wall = boss.rules.filter((r) => r.stage === "血肉墙");
  assert.ok(wall.every((r) => !builtIn.hallowedGear.ids.includes(r.target)));
  assert.deepEqual(
    wall
      .filter((r) => typeof r.target === "string")
      .map((r) => [r.target, r.action]),
    [
      ["hardmodeWings", "踢出"],
      ["hardmodeOreGear", "踢出"],
    ],
  );
  for (const r of [...bags, ...armor, ...coins, ...pylons.rules]) {
    assert.equal(r.action, "封禁");
    assert.equal(r.duration, 10080);
  }
  assert.deepEqual(
    boss.rules.filter((r) => r.target === 1864).map((r) => r.action),
    ["踢出", "踢出"],
  );
  assert.ok(
    excess.rules
      .filter((r) =>
        [11, 12, 699, 700, 13, 14, 701, 702, 173, 2336].includes(r.target),
      )
      .every((r) => r.action === "踢出"),
  );
});

test("套装按系列连续排列，手动调整后的副本顺序原样保留", () => {
  const boss = createDefaultPlans()[0];
  const ids = boss.rules.map((r) => r.target);
  for (const series of [
    [256, 257, 258],
    [2361, 2362, 2363],
    [4982, 4983, 4984],
    [2199, 2200, 2201, 2202],
    [1503, 2189, 1504, 1505, 1506, 1507],
    [2763, 2764, 2765, 2786, 2784, 3522, 3468],
    [2757, 2758, 2759, 2776, 2774, 3523, 3469],
    [2760, 2761, 2762, 2781, 2779, 3524, 3470],
    [3381, 3382, 3383, 3466, 3464, 3525, 3471],
  ]) {
    const start = ids.indexOf(series[0]);
    assert.deepEqual(ids.slice(start, start + series.length), series);
  }
  [boss.rules[0], boss.rules[1]] = [boss.rules[1], boss.rules[0]];
  const copy = createItemPlan(boss, "自定义顺序", boss.cover);
  assert.deepEqual(copy.rules, boss.rules);
  assert.deepEqual(
    createDefaultPlans()[0].rules.map((r) => r.target),
    ids,
  );
});

test("成套物品缺项和非专属掉落回归检查", () => {
  const [boss, excess, , accessories, pylons] = createDefaultPlans();
  for (const [plan, stage, ids] of [
    [boss, "史莱姆皇后", [4982, 4983, 4984, 4987]],
    [boss, "血肉墙", [525, 1220, 524, 1221]],
    [boss, "月亮领主", [3460, 3467, 3570, 3930, 5480]],
    [excess, "骷髅王", [311, 2358]],
    [excess, "血肉墙", [4877]],
    [accessories, "哥布林入侵", [5331]],
    [pylons, "", [5652, 5653]],
  ]) {
    const found = plan.rules
      .filter((r) => r.stage === stage)
      .map((r) => r.target);
    for (const id of ids) assert.ok(found.includes(id), stage + " #" + id);
  }
  for (const id of [1309, 157, 3291, 3861, 3862])
    assert.ok(!boss.rules.some((r) => r.target === id));
});

test("生命水晶三种形态在超量方案中相邻且同档，广播盒和回声腔单独处理", () => {
  const plans = createDefaultPlans(),
    [boss, excess, trouble] = plans;
  const ids = [29, 5286, 5384];
  for (const [stage, limit, action] of [
    ["史莱姆王", 100, "封禁"],
    ["骷髅王", 999, "踢出"],
    ["血肉墙", 998, "踢出"],
    ["世纪之花", 2000, "踢出"],
  ]) {
    const i = excess.rules.findIndex(
      (r) => r.stage === stage && r.target === 29,
    );
    assert.ok(i >= 0);
    assert.deepEqual(
      excess.rules
        .slice(i, i + 3)
        .map((r) => [r.target, r.stage, r.limit, r.action]),
      ids.map((id) => [id, stage, limit, action]),
    );
  }
  assert.ok(!plans.some((p) => p.rules.some((r) => r.target === 859)));
  assert.ok(!trouble.rules.some((r) => [5345, 5384].includes(r.target)));
  assert.ok(
    boss.rules.some(
      (r) =>
        r.target === 5345 &&
        r.stage === "骷髅王" &&
        r.limit === 1 &&
        r.action === "踢出",
    ),
  );
});
test("全部三王前统一限制三王合成物和叶绿制品，机械骷髅王前仅保留其专属项", () => {
  const boss = createDefaultPlans()[0];
  assert.deepEqual(
    boss.rules.filter((r) => r.stage === "机械骷髅王").map((r) => r.target),
    [3327, 547, 3356, 3315, 506],
  );
  const all = boss.rules.filter((r) => r.stage === "全部三王");
  assert.deepEqual(
    all.map((r) => r.target),
    [
      990,
      579,
      675,
      674,
      935,
      5289,
      "chlorophyteProducts",
      1316,
      1317,
      1318,
    ],
  );
  assert.ok(
    all
      .filter((r) => [990, 579, 675].includes(r.target))
      .every((r) => r.action === "封禁" && r.duration === 10080),
  );
  assert.equal(
    all.find((r) => r.target === "chlorophyteProducts").action,
    "踢出",
  );
});
