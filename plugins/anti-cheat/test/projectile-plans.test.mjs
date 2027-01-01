import { Context } from "@deepseek-ai/cordis";
import { businessAuth } from "../../accounts/test/business-auth.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { AntiCheatPresets } from "../presets.js";
import { apply, getDefaultConfigEnabled } from "../index.js";
import { defaults } from "../projectile-plan-data.js";
import { compileProjectilePlans } from "../item-plans.js";
import { projectilePlanRequest } from "../projectile-plans.js";

async function setup(t, config = getDefaultConfigEnabled("proj")) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "proj-plans-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new AntiCheatPresets(dir);
  const game = { config, writes: 0 };
  const read = async () => ({ config: structuredClone(game.config) });
  const publish = async (c) => {
    game.writes++;
    game.config = structuredClone(c);
  };
  const run = (body) =>
    projectilePlanRequest(store, "one", read, publish, body);
  return { store, game, run };
}
test("弹幕开荒和建筑模板可从游戏服还原，首次读取和仅保存分组不会重发规则", async (t) => {
  for (const key of ["progress", "build"]) {
    const input = defaults({ key });
    const { config } = compileProjectilePlans(input);
    if (key === "progress")
      assert.deepEqual(config, getDefaultConfigEnabled("proj"));
    const { game, run } = await setup(t, config);
    const r = await run();
    assert.deepEqual(r.workspace.plans, input.plans);
    const saved = await run(r);
    assert.equal(game.writes, 0);
    assert.deepEqual(await run(), saved);
  }
});
test("旧预设迁移保留未知弹幕、重复命令、原进度和处罚，停用旧预设", async (t) => {
  const config = {
    启用: true,
    伤害上限: 12000,
    限制列表: [
      {
        进度: "血肉墙",
        限制弹幕: [
          { id: 108, method: "BAN", banDurationMinutes: 25 },
          { id: 108, method: "/bc One" },
          { id: 108, method: "/bc Two" },
          { id: 1, method: "log" },
        ],
      },
    ],
  };
  const { store, game, run } = await setup(t, config);
  await store.create(
    "one",
    "proj",
    { name: "备选", source: "default" },
    getDefaultConfigEnabled,
  );
  const r = await run();
  assert.equal(r.workspace.plans[0].rules[0].duration,25);
  assert.equal(r.workspace.plans.at(-1).enabled, false);
  assert.equal(r.workspace.settings.damage.duration, 0);
  await run(r);
  assert.equal(game.writes, 0);
  await assert.rejects(
    store.create(
      "one",
      "proj",
      { name: "旧界面", source: "default" },
      getDefaultConfigEnabled,
    ),
    { status: 409 },
  );
});
test("停用弹幕方案、手动顺序、组和异常伤害设置可回读，拒绝过期写入", async (t) => {
  const { store, game, run } = await setup(t);
  const r = await run();
  const { settings, plans, groups } = r.workspace;
  plans[0].enabled = false;
  plans[1].rules.reverse();
  groups.biomeSprays = { name: "喷射", ids: [145, 146], icon: 146 };
  plans[3].rules = [{ stage: "血肉墙", target: "biomeSprays", action: "记录" }];
  settings.damageLimit = 0;
  settings.damage = { action: "触发命令", command: "/bc {playername} Check" };
  const saved = await run(r);
  assert.equal(game.config.伤害上限, 0);
  assert.equal(game.config.伤害处理方式, settings.damage.command);
  assert.deepEqual(
    game.config.限制列表.find((g) => g.进度 === "血肉墙").限制弹幕,
    [
      { id: 145, method: "log" },
      { id: 146, method: "log" },
    ],
  );
  assert.ok(!game.config.限制列表.some((g) => g.进度 === "史莱姆王"));
  assert.deepEqual(await run(), saved);
  assert.equal((await store.read("one", "item")).itemPlans, undefined);
  await assert.rejects(run(r), { status: 409 });
  game.config.伤害上限 = 5000;
  await assert.rejects(run(saved), { status: 409 });
  const fresh = await run();
  assert.equal(fresh.workspace.settings.damageLimit, 5000);
  assert.deepEqual(fresh.workspace.plans, saved.workspace.plans);
  game.config.限制列表 = [];
  assert.ok((await run()).workspace.plans.every((p) => !p.enabled));
});
test("拒绝不合法的伤害与弹幕规则，面板写入失败会恢复游戏服", async (t) => {
  const { store, game, run } = await setup(t);
  const r = await run();
  const original = structuredClone(game.config);
  for (const change of [
    (w) => (w.settings.damageLimit = -1),
    (w) => (w.settings.damage = { action: "触发命令", command: "/x\n/y" }),
    (w) => (w.settings.damage = { action: "封禁", duration: 1.1 }),
    (w) => (w.plans[0].rules[0].target = 6195),
  ]) {
    const next = structuredClone(r);
    change(next.workspace);
    await assert.rejects(run(next), { status: 400 });
  }
  assert.equal(game.writes, 0);
  store.write = async () => {
    throw Error("disk");
  };
  r.workspace.settings.damage.duration = 90;
  await assert.rejects(run(r), /disk/);
  assert.equal(game.writes, 2);
  assert.deepEqual(game.config, original);
});
test("正式弹幕路由按当前服务器读写多方案，并保留游戏服扩展字段", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "proj-routes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ctx = new Context(),
    routes = new Map();
  ctx.paths = { dataOf: () => dir };
  const allow = () => (_req, _res, next) => next();
  ctx.auth = businessAuth({ verifyAuth: allow, requireServerManager: allow });
  ctx.webServer = {
    app: Object.fromEntries(
      ["get", "post"].map((method) => [
        method,
        (url, ...handlers) => routes.set(method + " " + url, handlers.at(-1)),
      ]),
    ),
  };
  ctx.servers = {
    list: async () => [{ id: "game" }],
    getRaw: (id) => ({ id }),
  };
  let live = { ...getDefaultConfigEnabled("proj"), extension: true };
  ctx.tshock = {
    fetchFor: async (server, url) => {
      assert.equal(server.id, "game");
      assert.match(url, /getprojconfig$/);
      return { ok: true, data: { config: live } };
    },
    postFor: async (server, url) => {
      assert.equal(server.id, "game");
      assert.match(url, /saveprojconfig\?/);
      live = JSON.parse(
        new URL(url, "http://localhost").searchParams.get("config"),
      );
      return { ok: true, data: { status: 200 } };
    },
  };
  await apply(ctx);
  async function request(body) {
    const res = {
      code: 200,
      status(n) {
        this.code = n;
        return this;
      },
      json(data) {
        this.body = data;
      },
    };
    await routes.get((body ? "post" : "get") + " /api/anticheat/proj-config")(
      { headers: { "x-server-id": "game" }, query: { plans: "1" }, body },
      res,
    );
    return res;
  }
  const first = await request();
  assert.equal(first.code, 200);
  first.body.workspace.plans[1].enabled = false;
  first.body.workspace.settings.damage = { action: "踢出" };
  const saved = await request(first.body);
  assert.equal(saved.code, 200);
  assert.equal(live.extension, true);
  assert.equal(live.伤害处理方式, "kick");
  assert.equal(live.限制列表.flatMap((g) => g.限制弹幕).length, 217);
  assert.deepEqual((await request()).body, saved.body);
  assert.equal((await request(first.body)).code, 409);
});

test("旧游戏端不支持伤害处罚时，修改方案与处罚的组合请求在首笔写入前失败", async t=>{
 const {启用,伤害上限,限制列表}=getDefaultConfigEnabled("proj");
 const {game,run}=await setup(t,{启用,伤害上限,限制列表});
 for(const damage of [{action:"记录"},{action:"踢出"},{action:"封禁",duration:60},{action:"触发命令",command:"/bc A"}]){
   const r=await run();
   r.workspace.plans[1].enabled=false;
   r.workspace.settings.damage=damage;
   await assert.rejects(run(r),{status:409,message:/未写入/});
 }
 assert.equal(game.writes,0);
 assert.deepEqual(game.config,{启用,伤害上限,限制列表});
 const r=await run();
 await run(r);
 assert.equal(game.writes,0);
});
