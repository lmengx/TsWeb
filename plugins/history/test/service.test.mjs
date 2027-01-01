import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { WorldMapService } from "../../world-preview/world-map.js";
import { apply } from "../index.js";
import { businessAuth } from "../../accounts/test/business-auth.mjs";
import { filter, bounds, HistoryService } from "../service.js";
import { tileAt, selection, zoom } from "../ui/geometry.js";
test("world exclusion is an explicit map query filter", () => {
  const base = { from: 0, to: 100, accounts: [] };
  assert.equal(filter({ ...base, ignoreWorld: true }).ignoreWorld, true);
  assert.equal(filter({ ...base, ignoreWorld: false }).ignoreWorld, false);
  assert.equal(filter({ ...base, domain: "chest", ignoreWorld: true }).ignoreWorld, false);
  assert.throws(() => filter({ ...base, ignoreWorld: "true" }));
});
test("query selectors accept tile zero and bound every range", () => {
  assert.equal(filter({ account: "1", from: 0, to: 100, tile: 0 }).tile, 0);
  for (const input of [
    {},
    { account: "1", from: 1, to: 1 },
    { account: "1", from: 0, to: 100, tile: -1 },
    { account: "1", from: 0, to: 400 * 86400000 },
    { account: "1", from: 0, to: 100, match: "oops" },
  ])
    assert.throws(() => filter(input));
  assert.deepEqual(bounds({ x: 0, y: 0, width: 1, height: 1, extra: true }), {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  });
  assert.throws(() => bounds({ x: -1, y: 0, width: 1, height: 1 }));
  assert.throws(() => bounds({ x: 0, y: 0, width: 10000, height: 10000 }));
});
test("tag query validates player unions, exclusions, block styles and actions", () => {
  const base = {
    accounts: ["1", "2", "1"],
    from: 0,
    to: 100,
    accountMode: "exclude",
    blocks: [{ tile: 0, style: 0 }, { wall: 4 }],
    blockMode: "include",
    actions: ["涂色"],
  };
  const value = filter(base);
  assert.deepEqual(value.accounts, ["1", "2"]);
  assert.equal(value.account, "");
  assert.equal(value.accountMode, "exclude");
  assert.deepEqual(value.blocks, [{ tile: 0, style: 0 }, { wall: 4 }]);
  assert.deepEqual(filter({ ...base, accounts: [] }).accounts, []);
  for (const bad of [
    { accounts: [null] },
    { accounts: new Array(101).fill("1") },
    { blocks: [{}] },
    { blocks: [{ tile: -1 }] },
    { actions: ["fake"] },
    { blockMode: "fake" },
  ])
    assert.throws(() => filter({ ...base, ...bad }));
});
test("chest filters accept item tags and chest actions without crossing map domains", () => {
  const base = {
    domain: "chest",
    accounts: [],
    from: 0,
    to: 100,
    items: [1, 2, 1],
    itemMode: "exclude",
    actions: ["打开", "取出", "改名"],
  };
  assert.deepEqual(filter(base).items, [1, 2]);
  assert.equal(filter(base).itemMode, "exclude");
  for (const patch of [
    { domain: "all" },
    { domain: "map" },
    { items: [0] },
    { items: [1.5] },
    { itemMode: "invalid" },
    { actions: ["整理"] },
  ])
    assert.throws(() => filter({ ...base, ...patch }));
});
test("tile selection accounts for letterboxing, reverse dragging and edge clamping", () => {
  const world = { width: 100, height: 50 },
    view = { x: 0, y: 0, ...world },
    rect = { left: 10, top: 20, width: 400, height: 400 };
  assert.deepEqual(tileAt(210, 220, rect, view, world), { x: 50, y: 25 });
  assert.deepEqual(tileAt(900, 900, rect, view, world), { x: 99, y: 49 });
  assert.deepEqual(selection({ x: 9, y: 8 }, { x: 3, y: 2 }), {
    x: 3,
    y: 2,
    width: 7,
    height: 7,
  });
  assert.deepEqual(selection({ x: 0, y: 0 }, { x: 0, y: 0 }), {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  });
  assert.equal(zoom(view, 0.5, { x: 50, y: 25 }, world).x, 25);
});
test("real module/server gates and trusted owner identity protect every proxy operation", async (t) => {
  const users = {
    read: {
      username: "reader",
      usergroup: "subadmin",
      serverId: "one",
      permissionVersion: 2,
      globalPermissions: [],
      serverPermissions: { one: ["history.read"] },
    },
    write: {
      username: "operator",
      usergroup: "subadmin",
      serverId: "one",
      permissionVersion: 2,
      globalPermissions: [],
      serverPermissions: { one: ["history.read", "history.rollback"] },
    },
    manage: { username: "manager", usergroup: "subadmin", serverId: "one", permissionVersion: 2, globalPermissions: [], serverPermissions: { one: ["history.manage"] } },
    none: { username: "none", usergroup: "subadmin", serverId: "one", permissionVersion: 2, globalPermissions: [], serverPermissions: { one: [] } },
  };
  const calls = [],
    disposers = [];
  let response = {
    ok: true,
    status: 200,
    data: { status: "200", taskId: "a".repeat(32) },
  };
  const auth = businessAuth({
    authenticateToken: async (token) => {
      if (!users[token]) throw Error();
      return users[token];
    },
    canAccessServer: (user, id) => user.serverId === id,
  });
  const app = express();
  app.use(express.json());
  const ctx = {
    auth,
    webServer: { app },
    effect: (fn) => disposers.push(fn()),
    servers: {
      getRaw: (id) =>
        ["one", "two"].includes(id) ? { id, token: "fixture-secret" } : null,
    },
    tshock: {
      fetchFor: async (...args) => {
        calls.push(["GET", ...args]);
        return response;
      },
      postFor: async (...args) => {
        calls.push(["POST", ...args]);
        return response;
      },
    },
  };
  ctx.worldMap = new WorldMapService(ctx);
  apply(ctx);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (user, route, body, target = "one") =>
    fetch(`http://127.0.0.1:${server.address().port}/api/history/${route}`, {
      method: body ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${user}`,
        "x-server-id": target,
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  assert.equal((await request("none", "status")).status, 403);
  assert.equal((await request("missing", "status")).status, 401);
  assert.equal((await request("read", "status", null, "two")).status, 403);
  for (const route of ["preview", "execute", "undo", "cancel"])
    assert.equal((await request("read", route, {})).status, 403);
  assert.equal((await request("none", "map")).status, 403);
  assert.equal((await request("read", "map", null, "two")).status, 403);
  assert.equal(calls.length, 0);
  for (const user of ["none", "read", "write"])
    assert.equal((await request(user, "retry", {})).status, 403);
  assert.equal((await request("manage", "retry", {}, "two")).status, 403);
  assert.equal((await request("manage", "retry", { owner: "forged", clearGap: true })).status, 200);
  assert.equal(calls.at(-1)[0], "POST");
  assert.equal(calls.at(-1)[2], "/data/history/retry");
  assert.deepEqual(JSON.parse(calls.at(-1)[3].payload), {});
  assert.notEqual(calls.at(-1)[3].owner, "forged");
  assert.equal((await request("read", "retention/set", { retentionDays: 5 })).status, 403);
  assert.equal((await request("write", "retention/set", { retentionDays: 5 })).status, 403);
  assert.equal((await request("manage", "retention/set", { retentionDays: 5 }, "two")).status, 403);
  for (const value of [0, -1, 3651, 1.5, "10", null])
    assert.equal((await request("manage", "retention/set", { retentionDays: value })).status, 400);
  assert.equal((await request("manage", "retention/set", { retentionDays: 30 })).status, 200);
  assert.equal(calls.at(-1)[2], "/data/history/retention/set");
  assert.deepEqual(JSON.parse(calls.at(-1)[3].payload), { retentionDays: 30 });
  for (const value of [0, -1, 1048577, 1.5, "1024", null])
    assert.equal((await request("manage", "retention/set", { retentionDays: 30, maxDatabaseSizeMB: value })).status, 400);
  assert.equal((await request("read", "retention/set", { retentionDays: 30, maxDatabaseSizeMB: 1 })).status, 403);
  assert.equal((await request("manage", "retention/set", { retentionDays: 30, maxDatabaseSizeMB: 2048 })).status, 200);
  assert.deepEqual(JSON.parse(calls.at(-1)[3].payload), { retentionDays: 30, maxDatabaseSizeMB: 2048 });
  const split = { retentionDays: 7, maxDatabaseSizeMB: 384, chest: { retentionDays: 30, maxDatabaseSizeMB: 128 } };
  for (const chest of [null, {}, { ...split.chest, retentionDays: 0 }, { ...split.chest, maxDatabaseSizeMB: 1.5 }])
    assert.equal((await request("manage", "retention/set", { ...split, chest })).status, 400);
  assert.equal((await request("manage", "retention/set", split)).status, 200);
  assert.equal(calls.at(-1)[2], "/data/history/retention/split");
  assert.deepEqual(JSON.parse(calls.at(-1)[3].payload), split);
  const prune = { domain: "chest", confirm: true, days: 30 };
  for (const user of ["read", "write", "none"]) assert.equal((await request(user, "retention/prune", prune)).status, 403);
  for (const invalid of [{}, { ...prune, confirm: false }, { ...prune, domain: "all" }])
    assert.equal((await request("manage", "retention/prune", invalid)).status, 400);
  assert.equal((await request("manage", "retention/prune", { ...prune, reset: true })).status, 200);
  assert.deepEqual(JSON.parse(calls.at(-1)[3].payload), prune);
  assert.equal((await request("read", "retention")).status, 200);

  assert.equal(
    (
      await request("read", "query", {
        account: "1",
        from: 0,
        to: 100,
        tile: 0,
        owner: "forged",
        world: "forged",
      })
    ).status,
    200,
  );
  assert.equal(calls.at(-1)[0], "POST");
  const payload = calls.at(-1)[3];
  assert.equal(payload.owner.length, 64);
  assert.notEqual(payload.owner, "forged");
  assert.equal(JSON.parse(payload.payload).world, "");
  const readerOwner = payload.owner;
  assert.equal((await request("read", "map")).status, 200);
  assert.equal(calls.at(-1)[0], "GET");
  assert.equal(calls.at(-1)[2], "/data/world-preview/map");
  assert.equal(calls.at(-1)[3].detail, 'stream');
  assert.notEqual(calls.at(-1)[3].owner, readerOwner);
  const mapOwner = calls.at(-1)[3].owner;
  assert.equal((await request("read", "map?refresh=1")).status, 200);
  assert.equal(calls.at(-1)[3].refresh, '1');
  assert.equal((await request("none", "map-chunk?mapId=" + "a".repeat(32) + "&cx=0&cy=0")).status, 403);
  assert.equal((await request("read", "map-chunk?mapId=" + "a".repeat(32) + "&cx=-1&cy=0")).status, 400);
  assert.equal((await request("read", "map-chunk?mapId=" + "a".repeat(32) + "&cx=0&cy=0")).status, 200);
  assert.equal(calls.at(-1)[2], "/data/world-preview/map/chunk");
  assert.equal(calls.at(-1)[3].owner, mapOwner);
  assert.equal(calls.at(-1)[3].cx, "0");
  assert.equal((await request("none", "map-tile?mapId=" + "a".repeat(32) + "&cx=0&cy=0&lod=8")).status, 403);
  assert.equal((await request("read", "map-tile?mapId=" + "a".repeat(32) + "&cx=0&cy=0&lod=3")).status, 400);
  assert.equal((await request("read", "map-tile?mapId=" + "a".repeat(32) + "&cx=0&cy=0&lod=8")).status, 200);
  assert.equal(calls.at(-1)[2], "/data/world-preview/map/tile");
  assert.equal(calls.at(-1)[3].owner, mapOwner);
  assert.equal(calls.at(-1)[3].lod, "8");
  assert.equal(
    (await request("read", "map-task?taskId=" + "a".repeat(32))).status,
    200,
  );
  assert.equal(calls.at(-1)[2], "/data/world-preview/map/task");
  assert.equal(calls.at(-1)[3].owner, mapOwner);
  assert.equal(
    (
      await request("write", "preview", {
        queryId: "a".repeat(32),
        bounds: { x: 0, y: 0, width: 5, height: 5 },
      })
    ).status,
    200,
  );
  assert.notEqual(calls.at(-1)[3].owner, readerOwner);
  const selectedGroups = {
    queryId: "a".repeat(32),
    bounds: { x: 0, y: 0, width: 5, height: 5 },
    groupIds: ["a".repeat(64), "a".repeat(64)],
  };
  assert.equal((await request("write", "preview", selectedGroups)).status, 200);
  assert.deepEqual(JSON.parse(calls.at(-1)[3].payload).groupIds, [
    "a".repeat(64),
  ]);
  for (const patch of [
    { groupIds: [] },
    { groupIds: [5] },
    { groupIds: ["x".repeat(64)] },
    { eventIds: [1] },
  ]) {
    const count = calls.length;
    assert.equal(
      (await request("write", "preview", { ...selectedGroups, ...patch }))
        .status,
      400,
    );
    assert.equal(calls.length, count);
  }
  const exact = {
    queryId: "a".repeat(32),
    bounds: { x: 0, y: 0, width: 5, height: 5 },
    chestEdits: [{ groupId: "a".repeat(64), eventId: 1, slot: 0 }],
  };
  const beforeExact = calls.length;
  assert.equal((await request("write", "preview", exact)).status, 409);
  assert.equal(
    calls.length,
    beforeExact + 1,
    "old native version must never receive exact picks as a broad preview",
  );
  const savedResponse = response;
  response = {
    ok: true,
    status: 200,
    data: { status: "200", chestSlotSelection: true },
  };
  assert.equal((await request("write", "preview", exact)).status, 200);
  assert.deepEqual(
    JSON.parse(calls.at(-1)[3].payload).chestEdits,
    exact.chestEdits,
  );
  for (const patch of [
    { chestEdits: [] },
    { chestEdits: [{ ...exact.chestEdits[0], slot: -1 }] },
    { chestEdits: [{ ...exact.chestEdits[0], slot: 255 }] },
    { chestEdits: [{ ...exact.chestEdits[0], eventId: 0 }] },
    { chestEdits: [{ ...exact.chestEdits[0], groupId: "foreign" }] },
    { groupIds: ["a".repeat(64)] },
  ]) {
    const before = calls.length;
    assert.equal(
      (await request("write", "preview", { ...exact, ...patch })).status,
      400,
    );
    assert.equal(calls.length, before);
  }
  response = savedResponse;
  const n = calls.length;
  assert.equal(
    (
      await request("write", "execute", {
        planId: "a".repeat(32),
        requestId: "b".repeat(32),
        force: true,
      })
    ).status,
    400,
  );
  assert.equal(calls.length, n);
  assert.equal(
    (
      await request("write", "execute", {
        planId: "a".repeat(32),
        requestId: "b".repeat(32),
        force: { ["c".repeat(32)]: "D".repeat(64) },
      })
    ).status,
    200,
  );
  response = {
    ok: true,
    status: 200,
    data: { status: "409", error: "预览已过期" },
  };
  const failed = await request("write", "preview", {
    queryId: "a".repeat(32),
    bounds: { x: 0, y: 0, width: 5, height: 5 },
  });
  assert.equal(failed.status, 409);
  assert.equal((await failed.json()).error, "预览已过期");
  response = { ok: false, status: 404, data: {} };
  assert.equal((await request("read", "status")).status, 501);
  disposers.forEach((fn) => fn());
  assert.equal((await request("read", "status")).status, 503);
});
test("indexed pagination passes deep offsets and rejects invalid or excessive positions", async () => {
  const calls = [];
  const service = new HistoryService({
    servers: { getRaw: () => ({}) },
    tshock: { fetchFor: async (server, url, params) => {
      calls.push({ url, offset: params.offset });
      return { ok: true, status: 200, data: { rows: [], next: null } };
    } },
  });
  const req = { headers: { "x-server-id": "one" }, user: { username: "reader" }, query: { queryId: "a".repeat(32) } };
  for (const offset of [5000, 5100, 10001, 250000, 250001, 1000000]) await service.call({ ...req, query: { ...req.query, offset } }, "events");
  assert.deepEqual(calls.map(c => c.offset), [5000, 5100, 10001, 250000, 250001, 1000000]);
  for (const offset of [-1, 1.5, 2147483548, "invalid"]) await assert.rejects(service.call({ ...req, query: { ...req.query, offset } }, "events"), /分页位置无效/);
  assert.equal(calls.length, 6);
});

test("audit-gap status remains readable while actual request errors still fail", async () => {
  const marker = "1793800763925: History 写入队列已满或已停止";
  let response = { ok: true, status: 200, data: { status: "200", healthy: false, error: marker, queued: 0, version: "2.6.2" } };
  const service = new HistoryService({
    servers: { getRaw: () => ({}) },
    tshock: { fetchFor: async () => response },
  });
  const req = { headers: { "x-server-id": "one" }, user: { username: "reader" } };
  const result = await service.call(req, "status");
  assert.equal(result.healthy, false);
  assert.equal(result.error, marker);
  assert.equal(result.queued, 0);
  assert.equal(result.version, "2.6.2");
  assert.equal(result.chestSlotProxy, true);
  await assert.rejects(service.call(req, "players"), new RegExp(marker));
  response = { ok: true, status: 200, data: { status: "409", healthy: false, error: "插件已经停止" } };
  await assert.rejects(service.call(req, "status"), /插件已经停止/);
  response = { ok: false, status: 500, data: { healthy: false, error: "服务失败" } };
  await assert.rejects(service.call(req, "status"), /服务失败/);
  response = { ok: true, status: 200, data: { status: "200", error: "无效状态结果" } };
  await assert.rejects(service.call(req, "status"), /无效状态结果/);
});

test("an unloaded service discards an in-flight remote response", async () => {
  let resolve;
  const service = new HistoryService({
    servers: { getRaw: () => ({}) },
    tshock: {
      fetchFor: () =>
        new Promise((r) => {
          resolve = r;
        }),
    },
  });
  const result = service.call(
    { headers: { "x-server-id": "one" }, user: { username: "operator" } },
    "status",
  );
  service.disposed = true;
  resolve({ ok: true, status: 200, data: {} });
  await assert.rejects(result, /正在卸载/);
});

test("region browse permits large worlds, scopes by owner and never forwards client event IDs", async () => {
  let remote;
  const service = new HistoryService({servers:{getRaw:()=>({})}, tshock:{postFor:async (_,url,params)=>{
    remote={url,params};
    return {ok:true,status:200,data:{taskId:"b".repeat(32)}};
  }}});
  const rect={x:0,y:0,width:8400,height:2400};
  const req={headers:{"x-server-id":"one"},user:{username:"reader"},body:{queryId:"a".repeat(32),bounds:rect,eventIds:[1],owner:"x"}};
  await service.call(req,"area",true);
  assert.equal(remote.url,"/data/history/area");
  assert.equal(remote.params.owner.length,64);
  assert.deepEqual(JSON.parse(remote.params.payload),{queryId:req.body.queryId,bounds:rect});
  await assert.rejects(service.call(req,"preview",true));
  req.body.bounds.x=-1;
  await assert.rejects(service.call(req,"area",true));
});
