import test from "node:test";
import assert from "node:assert/strict";
import {
  initial,
  templateError,
  policyNameError,
  tokens,
  message,
  effect,
  stepFor,
  range,
  validate,
  history,
  records,
  defaultPolicy,
  playerCounts,
  applyAdjustment,
} from "../ui/previews/penalties/model.js";
test("物品处罚分级与第 2、4、5 次提醒一致", () => {
  const [p] = initial();
  assert.deepEqual(
    [1, 2, 3, 4, 5, 9].map((n) => effect(stepFor(p, n))),
    ["警告", "警告", "封禁 1 小时", "封禁 1 天", "永久封禁", "永久封禁"],
  );
  assert.match(message(p, 2), /下次违规将封禁 1 小时/);
  assert.match(message(p, 4), /下次违规将永久封禁/);
  assert.doesNotMatch(message(p, 5), /下次违规/);
  p.levels[1].start = 2;
  assert.equal(range(p, 1), "第 2–3 次");
  assert.match(message(p, 1), /封禁 1 小时/);
  p.template = "{playername} 第{count}次，{nextAction}";
  assert.equal(message(p, 3), "小明 第3次，封禁 1 天");
});
test("公屏按来源展示简洁消息，私聊保留数量与单格阈值", () => {
  const [p, severe, friendly, broadcast] = initial();
  const pub = (policy, n, source) => message(policy, n, source, true, true);
  assert.equal(pub(p, 2, "item"), "玩家“小明”持有[i:29]×1000，超过当前阶段合理值，累计违规 2 次，已没收并警告。下次违规将封禁 1 小时。");
  assert.match(message(p, 2, "item", true), /生命水晶」×1000（单格阈值 998）/);
  assert.match(pub(severe, 1, "restricted"), /持有违禁品\[i:4956\]×1，累计违规 1 次，已没收并封禁 1 小时。下次违规将封禁 1 天。$/);
  assert.match(pub(p, 3, "drop"), /尝试丢出.*累计违规 3 次，已封禁 1 小时/);
  assert.match(pub(p, 4, "chest"), /尝试将.*存入箱子.*已封禁 1 天/);
  assert.match(pub(p, 5, "proj"), /发射受限弹幕「星云烈焰」，累计违规 5 次，已永久封禁。$/);
  assert.match(pub(severe, 1, "damage"), /发射「星云烈焰」，弹幕伤害异常，累计违规 1 次，已封禁/);
  assert.match(pub(friendly, 6, "item"), /已没收并踢出/);
  assert.match(pub(broadcast, 3, "item"), /持有违禁品\[i:3617\]×1，累计违规 3 次，已踢出/);
  p.showCount = p.showNext = false;
  assert.doesNotMatch(pub(p, 1, "item"), /累计|下次|阈值/);
  p.template = "{playername} {reason} {itemname} {stack}/{threshold} {action}";
  assert.equal(pub(p, 1, "chest"), "小明 阻止存入箱子违禁物品 生命水晶 1000/998 警告");
});
test("重复阈值、无效时间和不兼容累计组不能保存", () => {
  const all = initial(),
    [a, b] = all;
  for (const p of all) assert.equal(validate(p, all), "");
  a.levels[1].start = 4;
  assert.match(validate(a, all), /起始次数/);
  a.levels[1].start = 3;
  a.levels[1].time = 0;
  assert.match(validate(a, all), /封禁时长/);
  a.levels[1].time = 30;
  a.group = b.group = "abc";
  b.scope = "当前服务器";
  assert.match(validate(a, all), /范围和周期/);
});
test("累计按策略隔离，支持共享、滑动窗口、管理员减次与清零", () => {
  const all = initial(),
    [a, b] = all,
    day = 86400000;
  const rows = [
    {
      player: "A",
      id: a.id,
      events: [
        { time: 0, amount: 1 },
        { time: day * 2, amount: 1 },
      ],
    },
    { player: "A", id: b.id, events: [{ time: day * 2, amount: 1 }] },
    { player: "B", id: a.id, events: [{ time: day * 2, amount: 1 }] },
  ];
  const total = () => history(rows, all, "A", a, day * 2 + 1000).count;
  assert.equal(total(), 2);
  a.group = b.group = "abc";
  assert.equal(total(), 3);
  a.period = b.period = "最近 24 小时";
  assert.equal(total(), 2);
  rows[0].events.unshift({ time: day * 2 + 100, amount: -1 });
  assert.equal(total(), 1);
  rows[1].events.unshift({ time: day * 2 + 200, reset: true });
  assert.equal(total(), 0);
});

test("合并物品和弹幕，当前后果区分来源，播报只预告下一次", () => {
  const all = initial(),
    p = all[0],
    now = Date.now();
  assert.equal(p.name, "物品或弹幕违规");
  assert.ok(!all.some((o) => o.id === "proj"));
  assert.equal(history(records(now), all, "小明", p, now).count, 3);
  assert.match(message(p, 1), /本次没收并警告。下次违规将警告。$/);
  assert.doesNotMatch(message(p, 1), /第 3 次|封禁/);
  assert.doesNotMatch(message(p, 2, "proj"), /没收/);
  assert.match(message(p, 2, "proj"), /下次违规将封禁 1 小时/);
  assert.doesNotMatch(message(all[2], 1), /第 4 次/);
});
test("初始规则根据原处理动作映射，保留指定友好提醒和广播盒", () => {
  for (const kind of ["item", "proj"]) {
    assert.equal(defaultPolicy({ action: "踢出" }, kind), "item");
    for (const duration of [0, 10080])
      assert.equal(defaultPolicy({ action: "封禁", duration }, kind), "severe");
    assert.equal(defaultPolicy({ action: "封禁", duration: 1440 }, kind), null);
  }
  assert.equal(
    defaultPolicy({ action: "触发命令", target: 3617 }, "item"),
    "broadcast",
  );
  assert.equal(
    defaultPolicy({ action: "触发命令", target: 5520 }, "item"),
    "friendly",
  );
});
test("玩家次数可从零新增、修改和清空，修改保留历史，拒绝过期请求", () => {
  const list = initial(),
    rows = records(999999999),
    players = ["小明", "流萤"];
  const update = (player, before, count) =>
    applyAdjustment(
      rows,
      list,
      players,
      { player, id: "item", before, count },
      1000000000,
    );
  const value = (player) => history(rows, list, player, list[0], 1000000000);
  update("流萤", 0, 4);
  assert.equal(value("流萤").count, 4);
  update("小明", 3, 2);
  assert.equal(value("小明").entries.length, 4);
  assert.equal(value("小明").count, 2);
  assert.throws(() => update("小明", 3, 1), /变化/);
  for (const n of [-1, 0.1, 100000, "3"])
    assert.throws(() => update("小明", 2, n), /整数/);
  assert.equal(value("小明").entries[0].previous, 3);
  assert.equal(value("小明").entries[0].reason, undefined);
  update("小明", 2, 0);
  assert.equal(value("小明").count, 0);
  update("小明", 0, 5);
  assert.equal(value("小明").count, 5);
  assert.equal(value("流萤").count, 4);
});

test("玩家表按总数降序，可按单项升降序；筛选保留全量合计", () => {
  const now = Date.now();
  const data = {
    policies: initial(),
    players: ["小明", "星河", "北屿", "柚子茶", "流萤"],
    rows: records(now),
  };
  const list = (opts) => playerCounts(data, opts, now);
  assert.deepEqual(
    list().map((r) => [r.player, r.total]),
    [
      ["星河", 5],
      ["小明", 3],
      ["北屿", 3],
      ["柚子茶", 2],
    ],
  );
  assert.equal(list({ descending: false })[0].player, "柚子茶");
  assert.equal(list({ sort: "severe" })[0].player, "北屿");
  assert.equal(
    list({ sort: "severe", descending: false }).at(-1).player,
    "北屿",
  );
  assert.deepEqual(
    list({ filter: "severe" }).map((r) => r.player),
    ["北屿", "柚子茶"],
  );
  assert.equal(list({ query: " 茶 ", filter: "severe" })[0].total, 2);
  applyAdjustment(
    data.rows,
    data.policies,
    data.players,
    { player: "小明", id: "item", before: 3, count: 0 },
    now,
  );
  assert.equal(list({ query: "小明" }).length, 0);
});
test("累计组只计算一次，过期且无其他违规时隐藏玩家", () => {
  const now = Date.now(),
    policies = initial();
  const data = { policies, players: ["柚子茶"], rows: records(now) };
  policies[0].group = policies[1].group = "共享";
  const [r] = playerCounts(data, {}, now);
  assert.equal(r.total, 2);
  assert.deepEqual(
    r.cells.slice(0, 2).map((c) => c.count),
    [2, 2],
  );
  policies[0].period = policies[1].period = "最近 24 小时";
  assert.deepEqual(playerCounts(data, {}, now + 86400000), []);
});

test("策略与等级标识可独立保存，不影响处罚和播报来源", () => {
  const all = initial();
  for (const p of all) {
    const original = message(p, 1);
    p.color = "#008899";
    p.icon = p.id === "severe" ? "box" : "shieldBolt";
    p.levels[0].icon = "sun";
    p.levels[0].color = "#abcdef";
    const saved = JSON.parse(JSON.stringify(p));
    assert.equal(validate(saved, all), "");
    assert.equal(message(saved, 1), original);
    assert.match(validate({ ...p, icon: "unknown" }, all), /图标/);
    assert.match(validate({ ...p, color: "url(test)" }, all), /颜色/);
    p.levels[0].color = "#ff";
    assert.match(validate(p, all), /第 1 级/);
    delete p.levels[0].color;
  }
});

test("消息模板编辑和保存使用相同的变量校验，按实际来源预览", () => {
  const all = initial(),
    p = all[0];
  p.template = tokens.map((k) => "{" + k + "}").join(" ");
  assert.equal(templateError(p.template), "");
  assert.equal(validate(p, all), "");
  assert.doesNotMatch(message(p, 2, "proj"), /[{}]|没收|生命水晶/);
  assert.match(message(p, 2, "proj"), /星云烈焰 2 警告 封禁 1 小时/);
  assert.match(message(p, 2, "item"), /生命水晶\s+2 没收并警告 封禁 1 小时/);
  p.template = "{playername} {futureAction}";
  assert.match(templateError(p.template), /futureAction/);
  assert.equal(templateError(p.template), validate(p, all));
  assert.equal(templateError(""), "");
});

test("编辑策略时排除自身，重名与空白校验和保存一致", () => {
  const all = initial(),
    [p, other] = all;
  assert.equal(policyNameError(" " + p.name + " ", all, p.id), "");
  assert.equal(policyNameError("新名称", all, p.id), "");
  for (const name of ["  ", " " + other.name + " ", "名".repeat(21)]) {
    const error = policyNameError(name, all, p.id);
    assert.ok(error);
    assert.equal(error, validate({ ...p, name }, all));
  }
  assert.ok(policyNameError(p.name, all));
});

test("分级播报区分单格数量、触发阈值和累计次数，跟随全局没收", () => {
  const p = initial().find((x) => x.id === "severe");
  assert.equal(
    message(p, 1, "item", true),
    "小明 持有违禁物品「坠落之星」×653（单格阈值 500），累计违规 1 次。本次没收并封禁 1 小时。下次违规将封禁 1 天。",
  );
  assert.doesNotMatch(message(p, 1, "item", false), /没收/);
  assert.doesNotMatch(message(p, 1, "proj", true), /阈值|×|没收/);
  p.template = "{stack}/{threshold}/{count}";
  assert.equal(message(p, 2, "item"), "653/500/2");
  assert.equal(message(p, 2, "proj"), "//2");
});
