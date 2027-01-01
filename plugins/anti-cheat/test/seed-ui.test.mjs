import test from "node:test";
import assert from "node:assert/strict";
import { fixture, views, flushPromises } from "./vue-fixture.mjs";
import { builtIn, createDefaultPlans, defaultItemSettings } from "../item-plan-data.js";
import { seedGroups } from "../ui/utils/seedGroups.js";

const workspace = () => ({
  revision: "1",
  workspace: {
    plans: createDefaultPlans(),
    settings: { ...defaultItemSettings },
    groups: {},
  },
});
const report = {
  enabled: true,
  traits: ["颠倒世界", "宝箱传送枪"],
  rows: [
    { stage: "猪龙鱼公爵", id: 1, target: 2, reason: "掉落互换" },
    { stage: "月亮领主", id: 3384, target: 0, reason: "可从宝箱提前获得" },
  ],
};
test("物品页只读展示生效差异，收起不会改动配置，保存成功后更新", async (t) => {
  let writes = 0;
  const calls = [];
  const { wrapper } = fixture(
    t,
    views.ItemPlans,
    async (_, options) => {
      if (options.method === "POST") writes++;
      return workspace();
    },
    {},
    {
      seedApi: async (url, options) => {
        calls.push([url, options.headers["x-server-id"], options.method]);
        return writes ? { report: { ...report, rows: [] } } : { report };
      },
    },
  );
  await flushPromises();
  assert.deepEqual(calls, [
    ["/api/anticheat/item-config?seedRules=1", "game", undefined],
  ]);
  const list = wrapper.get(".bar .seed-list");
  const summary = list.get(".seed-summary");
  assert.equal(wrapper.find(".editor .seed-list").exists(), false);
  assert.equal(summary.attributes("aria-expanded"), "false");
  assert.equal(list.find(".seed-body").exists(), false);
  assert.match(summary.text(), /彩蛋适配.*2/);
  await summary.trigger("click");
  assert.match(list.text(), /转换 1.*暂停 1/);
  assert.match(
    list.get(".seed-convert").text(),
    /原检测.*铜短剑.*实际检测.*铜阔剑/,
  );
  assert.match(list.text(), /猪龙鱼公爵前.*铜短剑.*铜阔剑.*掉落互换/);
  assert.match(list.text(), /#3384/);
  await list.get(".seed-body").trigger("keydown", { key: "Escape" });
  assert.equal(list.find(".seed-changes").exists(), false);
  await summary.trigger("click");
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  await flushPromises();
  assert.equal(list.find(".seed-body").exists(), false);
  assert.equal(writes, 0);
  await wrapper.get(".plan .toggle").trigger("click");
  assert.equal(calls.length, 1);
  await wrapper.get("footer .primary").trigger("click");
  await flushPromises();
  assert.equal(writes, 1);
  assert.match(summary.attributes("aria-label"), /无调整/);
});
test("切服后忽略旧响应，普通世界及不支持查询的旧服仍可编辑", async (t) => {
  let resolve;
  const { host, wrapper } = fixture(
    t,
    views.ItemPlans,
    async () => workspace(),
    {},
    {
      seedApi: async (_, options) => {
        const server = options.headers["x-server-id"];
        if (server === "game") return new Promise((r) => (resolve = r));
        if (server === "ordinary")
          return { report: { enabled: true, traits: [], rows: [] } };
        throw Error("旧服");
      },
    },
  );
  await flushPromises();
  host.state.serverId = "ordinary";
  await flushPromises();
  resolve({ report });
  await flushPromises();
  assert.equal(wrapper.find(".seed-list").exists(), false);
  host.state.serverId = "legacy";
  await flushPromises();
  assert.equal(wrapper.find(".seed-list").exists(), false);
  assert.ok(wrapper.find(".plan").exists());
});
test("弹幕页使用弹幕图标库，聚焦后更新服务器检测状态", async (t) => {
  const calls = [];
  const { wrapper } = fixture(
    t,
    views.ProjectilePlansView,
    async () => ({
      revision: "1",
      workspace: {
        settings: {
          enabled: true,
          damageLimit: 12000,
          damage: { action: "记录" },
        },
        groups: {},
        plans: [{ name: "测试", cover: 1, enabled: true, rules: [] }],
      },
    }),
    {},
    {
      seedApi: async (url) => {
        calls.push(url);
        return { report: { ...report, enabled: calls.length === 1 } };
      },
    },
  );
  await flushPromises();
  assert.equal(calls[0], "/api/anticheat/proj-config?seedRules=1");
  await wrapper.get(".bar .seed-summary").trigger("click");
  assert.match(wrapper.get(".seed-list").text(), /木箭.*火箭/);
  window.dispatchEvent(new Event("focus"));
  await flushPromises();
  assert.match(wrapper.get(".seed-list").text(), /检测已关闭/);
  assert.equal(wrapper.find(".seed-row").exists(), false);
});

test("同一时期按暂停原因合并，互换目标仍独立显示", async (t) => {
  const rows = [
    ...[1, 2, 3].map((id) => ({
      stage: "蜂后",
      id,
      target: 0,
      reason: "蜂蜡拆解链",
    })),
    { stage: "蜂后", id: 4, target: 0, reason: "巫医出售" },
    ...report.rows.slice(0, 1),
  ];
  const { wrapper } = fixture(
    t,
    views.ItemPlans,
    async () => workspace(),
    {},
    {
      seedApi: async () => ({ report: { ...report, rows } }),
    },
  );
  await flushPromises();
  await wrapper.get(".seed-summary").trigger("click");
  const list = wrapper.get(".seed-changes");
  assert.equal(list.findAll(".seed-row").length, 5);
  assert.equal(list.findAll(".seed-group").length, 2);
  assert.equal(list.findAll(".seed-bundle .seed-row").length, 3);
  assert.equal(list.text().split("蜂蜡拆解链").length, 2);
  assert.match(list.text(), /转换 1.*暂停 4.*巫医出售/);
});

test("错误世界按组折叠 26 项，展开查看成员，新三矿及叶绿解锁后单列", async (t) => {
  const reason = "叶绿矿投入微光可逐级转为新三矿";
  const suspended = (stage, ids) => ids.map(id => ({ stage, id, target: 0, reason }));
  const unlocked = [];
  const rows = suspended("全部三王", [...builtIn.chlorophyteProducts.ids, 1316, 1317, 1318]);
  const { wrapper } = fixture(t, views.ItemPlans, async () => workspace(), {}, {
    seedApi: async () => ({ report: { enabled: true, traits: ["错误世界"], rows: [...rows], unlocked: [...unlocked] } }),
  });
  await flushPromises();
  await wrapper.get(".seed-summary").trigger("click");
  const list = wrapper.get(".seed-changes");
  assert.match(list.text(), /暂停 26 项.*任意叶绿制品.*23 项.*海龟套装/);
  assert.doesNotMatch(list.text(), /任意新三矿物品|#5296/);
  assert.equal(list.findAll(".seed-row").length, 2);
  const toggle = list.findAll(".seed-family-toggle")[0];
  await toggle.trigger("click");
  assert.equal(list.findAll(".seed-members .seed-object").length, 23);
  assert.match(list.text(), /#5296/);
  await toggle.trigger("click");
  rows.push(...suspended("血肉墙", [...builtIn.hardmodeOreGear.ids, 525, 1220, 524, 1221]));
  window.dispatchEvent(new Event("focus"));
  await flushPromises();
  assert.match(list.text(), /任意新三矿物品.*84 项.*新三矿制作站.*4 项/);
  assert.equal(list.findAll(".seed-members").length, 0);
  unlocked.push(...rows.splice(0));
  window.dispatchEvent(new Event("focus"));
  await flushPromises();
  assert.equal(wrapper.get(".seed-number").text(), "0");
  assert.doesNotMatch(list.text(), /暂停|转换/);
  assert.match(list.text(), /任意叶绿制品.*进度已解锁.*任意新三矿物品.*进度已解锁/);
  assert.equal(list.find(".seed-family-toggle").exists(), false);
  await list.get(".seed-resolved-toggle").trigger("click");
  assert.match(list.text(), /任意叶绿制品.*23 项/);
  await list.get(".seed-family-toggle").trigger("click");
  assert.match(list.text(), /#947.*#1006/);
});

test("适配仅按已启用的组和实际命中成员汇总，重叠不重复，弹幕不套用物品组", () => {
  const rows = [947, 1006, 5296].map(id => ({ id }));
  const saved = {
    groups: {
      own: { name: "自定矿物", ids: [947, 1006, 1225] },
      other: { name: "另一组", ids: [947, 5296] },
    },
    plans: [
      { enabled: false, rules: [{ target: "other", stage: "血肉墙", limit: 1 }] },
      { enabled: true, rules: [
        { target: "other", stage: "血肉墙", limit: 100 },
        { target: "own", stage: "血肉墙", limit: 1 },
        { target: "other", stage: "血肉墙", limit: 1 },
      ] },
    ],
  };
  const grouped = seedGroups(saved, builtIn, false)("血肉墙", rows);
  assert.deepEqual(grouped.map(g => [g.name, g.total, g.members.map(m => m.id)]),
    [["自定矿物", 3, [947, 1006]], ["另一组", 2, [5296]]]);
  const shots = seedGroups(null, {}, true);
  assert.deepEqual(shots("血肉墙", rows), rows);
  assert.deepEqual(shots("血肉墙", [57, 908, 207, 1128].map(id => ({ id }))).map(g => g.name),
    ["新三矿物品弹幕", "叶绿制品弹幕"]);
});

test("正式弹幕页按服务器保存多方案和异常伤害设置，武器搜索可定位", async (t) => {
  let saved;
  const { wrapper, host } = fixture(
    t,
    views.ProjectilePlansView,
    async (url, options) => {
      assert.equal(url, "/api/anticheat/proj-config?plans=1");
      if (options.method === "POST") {
        saved = options.json;
        return { revision: "2", workspace: saved.workspace };
      }
      return {
        revision: "1",
        workspace: {
          settings: {
            enabled: true,
            damageLimit: 10000,
            damage: { action: "封禁", duration: 0, command: "" },
          },
          groups: {},
          plans: [1, 2].map((id) => ({
            cover: id,
            name: "弹幕 " + id,
            enabled: true,
            rules: [
              {
                target: id,
                stage: "",
                action: "记录",
                duration: 1440,
                command: "",
              },
            ],
          })),
        },
      };
    },
  );
  await flushPromises();
  for (const dialog of wrapper.findAll("dialog")) {
    dialog.element.showModal = function () {
      this.open = true;
    };
    dialog.element.close = function () {
      this.open = false;
    };
  }
  assert.equal(wrapper.findAll(".plan").length, 2);
  assert.ok(!wrapper.find(".server-tabs").exists());
  await wrapper.get(".lookup").trigger("click");
  await flushPromises();
  await wrapper.get("dialog[open] input[type=search]").setValue("铜短剑");
  assert.match(wrapper.get("dialog[open] .results").text(), /木箭/);
  await wrapper.get("dialog[open] .results button").trigger("click");
  await flushPromises();
  assert.match(wrapper.get(".rule-row.focused").text(), /木箭/);
  await wrapper.get(".plan .toggle").trigger("click");
  await wrapper.get(".damage-card").trigger("click");
  await wrapper.get(".damage-dialog input[type=number]").setValue("5000");
  await wrapper.get(".damage-dialog select").setValue("ban-60");
  await wrapper.get(".damage-dialog form").trigger("submit");
  await wrapper.get("footer .primary").trigger("click");
  await flushPromises();
  assert.equal(saved.revision, "1");
  assert.deepEqual(
    saved.workspace.plans.map((p) => p.enabled),
    [false, true],
  );
  assert.equal(saved.workspace.settings.damageLimit, 5000);
  assert.equal(saved.workspace.settings.damage.duration, 60);
  assert.match(wrapper.get(".save-status").text(), /已同步/);
  host.state.serverId = "two";
  await flushPromises();
  assert.match(wrapper.get(".damage-card").text(), /10000/);
});
