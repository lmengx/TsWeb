import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Context } from "@deepseek-ai/cordis";
import { businessAuth } from "../../accounts/test/business-auth.mjs";
import { initial, references } from "../penalties.js";
import { managePenalties, mapDefaults, ensureTiers } from "../penalty-api.js";
import { apply, getDefaultConfigEnabled } from "../index.js";
import {
  compileItemPlans,
  compileProjectilePlans,
  currentWorkspace as items,
} from "../item-plans.js";
import { currentWorkspace as projectiles } from "../projectile-plans.js";
const server = { id: "one" };
const response = () => ({
  ok: true,
  data: {
    status: 200,
    api: 1,
    world: "A",
    config: { revision: 1, policies: initial() },
  },
});
const store = { read: () => ({ presets: [] }), serial: (fn) => fn() };
test("内置默认与 DLL 一致，游戏端可回读分级和旧配置，开荒默认分类一致", () => {
  assert.deepEqual(
    JSON.parse(
      readFileSync(new URL("../plugin/penalties.json", import.meta.url)),
    ),
    initial(),
  );
  for (const [kind, make, compile] of [
    ["item", items, compileItemPlans],
    ["proj", projectiles, compileProjectilePlans],
  ]) {
    const old = getDefaultConfigEnabled(kind);
    const legacy = make({ presets: [] }, old);
    assert.equal(references(kind, legacy).length, 0);
    const fresh = mapDefaults(structuredClone(old), kind, initial());
    const ws = make({ presets: [] }, fresh);
    assert.ok(references(kind, ws).length > 200);
    const actual = compile(ws);
    assert.deepEqual(references(kind, actual.workspace), references(kind, ws));
    const again = make(
      { presets: [], [kind === "item" ? "itemPlans" : "projectilePlans"]: ws },
      actual.config,
    );
    assert.deepEqual(references(kind, again), references(kind, ws));
    if (kind === "proj")
      assert.equal(actual.config.伤害处理方式, "tier:severe");
    else
      assert.ok(
        actual.workspace.plans.some((p) =>
          p.rules.some((r) => r.action === "tier:broadcast"),
        ),
      );
  }
});
test("检查旧 DLL、引用、未启用方案与保存并发", async () => {
  const ctx = {
    tshock: {
      fetchFor: async () => response(),
      postFor: async () => {
        throw Error("不应写入");
      },
    },
  };
  const read = async (k) =>
    mapDefaults(getDefaultConfigEnabled(k), k, initial());
  const info = await managePenalties(ctx, server, store, read);
  // 矿与锭并入物品组，原 10 条单件引用不再重复计数。
  assert.equal(info.refs.length, 664);
  assert.equal(info.confiscate, (await read("item")).没收违禁物品);
  await assert.rejects(
    managePenalties(ctx, server, store, read, null, {
      revision: 1,
      policies: initial().slice(0, 3),
    }),
    /引用/,
  );
  const unknown = {
    plans: [{ rules: [{ action: "tier:unknown" }], enabled: false }],
    settings: {},
  };
  await assert.rejects(ensureTiers(ctx, server, null, unknown), /不存在/);
  ctx.tshock.fetchFor = async () => ({ ok: false, status: 404 });
  await assert.rejects(ensureTiers(ctx, server, await read("item")), /2.7.0/);
  await ensureTiers(ctx, server, getDefaultConfigEnabled("item"));
});
test("其他 Cordis 插件可调用服务上报，不允许跨服回退或传入执行动作", async () => {
  const ctx = new Context();
  const routes = [];
  ctx.auth = businessAuth({
    verifyAuth: () => () => {},
    requireServerManager: () => () => {},
  });
  ctx.webServer = {
    app: {
      get: (path) => routes.push(path),
      post: (path) => routes.push(path),
    },
  };
  ctx.servers = { getRaw: (id) => (id === server.id ? server : null) };
  let writes = 0;
  ctx.tshock = {
    postFor: async (s, path) => {
      assert.equal(s.id, server.id);
      const u = new URL(path, "http://localhost");
      assert.equal(u.pathname, "/data/anticheat/penalties");
      assert.equal(u.searchParams.get("op"), "report");
      assert.deepEqual(JSON.parse(u.searchParams.get("payload")), {
        account: 7,
        id: "item",
        source: "独立插件",
        reason: "超出限制 & + #",
      });
      writes++;
      return { ok: true, data: { status: 200, count: 3 } };
    },
  };
  await apply(ctx);
  assert.equal(
    routes.filter((p) => p === "/api/anticheat/penalties").length,
    2,
  );
  const input = {
    accountId: 7,
    policyId: "item",
    source: "独立插件",
    reason: "超出限制 & + #",
    action: "ban",
  };
  const caller = ctx.plugin({
    name: "penalty-consumer",
    inject: ["antiCheat"],
    async apply(c) {
      assert.deepEqual(await c.antiCheat.reportViolation("one", input), {
        count: 3,
        merged: false,
      });
      await assert.rejects(
        c.antiCheat.reportViolation("missing", input),
        /服务器/,
      );
      await assert.rejects(
        c.antiCheat.reportViolation("one", { ...input, accountId: 0 }),
        /账号/,
      );
    },
  });
  await caller.await();
  assert.equal(writes, 1);
  await caller.dispose();
});
