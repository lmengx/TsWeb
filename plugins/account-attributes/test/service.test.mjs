import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createQuery, fetchSnapshot } from "../query.js";
import { createSnapshotCache } from "../snapshots.js";
import {
  preview,
  execute,
  validateItems,
  validateDays,
  inactiveDays,
} from "../cleanup.js";
import { csv } from "../csv.js";
import { apply } from "../index.js";
import { businessAuth } from "../../accounts/test/business-auth.mjs";

const account = (id, extra = {}) => ({
  id,
  username: "name" + id,
  group: "default",
  lastAccess: "2026-09-01",
  registered: "2026-01-01",
  totalMinutes: 10,
  activeDays14: 0,
  attributes: ["alt"],
  primaryAttribute: "alt",
  relGroupIndex: 1,
  relGroupSize: 2,
  ...extra,
});
const page = (accounts) => ({
  status: "200",
  accounts,
  total: accounts.length,
  today: "2026-10-20",
  meta: { version: "2", rules: { alt: "关联账号且累计不超过30分钟" } },
});
function query(rows, bindings = {}) {
  return createQuery({
    targets: [{ id: "one", name: "一服" }],
    fetchPage: async () => page(rows),
    getQqMap: async () => bindings,
  });
}
test("legacy filtering, overlapping attributes, estimates, independent groups and full export", async () => {
  const rows = [
    account(1),
    account(2, {
      totalMinutes: 900,
      attributes: ["churn", "dormant"],
      primaryAttribute: "churn",
    }),
    account(3, {
      username: '=SUM(1,2)\r\n"a"',
      totalMinutes: 80,
      attributes: [],
      primaryAttribute: "normal",
      relGroupSize: 1,
    }),
  ];
  const q = query(rows, { name1: "123" });
  const data = await q.aggregateAttributes({ pageSize: 1 });
  assert.equal(data.accounts.length, 1);
  assert.equal(data.total, 3);
  assert.equal(data.summary.actualPlayers, 2);
  assert.equal(data.summary.qqBound, 1);
  assert.equal(data.summary.avgMinutesExclAlt, 490);
  assert.equal(data.summary.byAttribute.dormant, 1);
  assert.equal((await q.aggregateAttributes({ attr: "__none__" })).total, 0);
  assert.equal(
    (await q.aggregateAttributes({ attr: "normal" })).accounts[0].id,
    3,
  );
  assert.equal(
    (await q.aggregateAttributes({ attr: "dormant,guest" })).total,
    1,
  );
  assert.equal(
    (await q.aggregateAttributes({ keyword: "NAME", minMinutes: "30" })).total,
    1,
  );
  assert.equal((await q.aggregateAttributes({ activeDays14Min: 1 })).total, 0);
  assert.equal((await q.getAllFiltered({ pageSize: 1 })).accounts.length, 3);
  const exported = csv((await q.getAllFiltered({})).accounts);
  assert.ok(exported.startsWith("\uFEFF"));
  assert.match(exported, /"'=SUM\(1,2\)\r\n""a"""/);
  const two = createQuery({
    targets: [{ id: "one" }, { id: "two" }],
    fetchPage: async () => page(rows.slice(0, 2)),
    getQqMap: async () => ({}),
  });
  assert.equal((await two.aggregateAttributes()).summary.actualPlayers, 2);
});
test("pagination detects truncation and failures never masquerade as valid zero-minute accounts", async () => {
  let calls = 0;
  const q = createQuery({
    targets: [{ id: "one" }, { id: "two" }],
    getQqMap: async () => ({}),
    fetchPage: async (s) => {
      if (s.id === "two") throw Error("缺少 player_daily_stat");
      calls++;
      return { ...page(calls === 1 ? [account(1)] : []), total: 2 };
    },
  });
  const data = await q.aggregateAttributes();
  assert.equal(data.total, 0);
  assert.equal(data.servers[0].status, "error");
  assert.match(data.servers[0].error, /分页不完整/);
  assert.match(data.servers[1].error, /player_daily_stat/);
});

test("snapshot pages reuse the first token and reject a changed snapshot", async () => {
  const calls = [];
  const snapshot = await fetchSnapshot(
    { id: "one" },
    async (server, params) => {
      calls.push(params);
      return {
        ...page(params.page === 1 ? [account(1), account(2)] : [account(3)]),
        total: 3,
        snapshot: "stable",
      };
    },
  );
  assert.equal(snapshot.accounts.length, 3);
  assert.equal(calls[0].fresh, "1");
  assert.equal(calls[1].snapshot, "stable");
  assert.equal(calls[1].fresh, undefined);
  await assert.rejects(
    fetchSnapshot({ id: "one" }, async (server, params) => ({
      ...page([account(params.page)]),
      total: 2,
      snapshot: "changed-" + params.page,
    })),
    /快照不完整/,
  );
});

test("raw snapshots coalesce requests, reuse filters, expire and bypass cache for safety reads", async () => {
  let time = 1000,
    loads = 0,
    release;
  const server = { id: "one", host: "local", port: 7878, token: "one" };
  const cache = createSnapshotCache({ now: () => time });
  const first = cache.get(server, async () => {
    loads++;
    await new Promise((r) => {
      release = r;
    });
    return { accounts: [account(1)], total: 1, today: "2026-10-22" };
  });
  const second = cache.get(server, () => {
    throw Error("duplicate scan");
  });
  await Promise.resolve();
  release();
  assert.equal(await first, await second);
  const q = createQuery({
    targets: [server],
    getQqMap: async () => ({}),
    loadSnapshot: (s) =>
      cache.get(s, () => {
        throw Error("filter reloaded game");
      }),
  });
  await q.aggregateAttributes({ pageSize: 1 });
  await q.aggregateAttributes({ attr: "alt", keyword: "NAME", sortDir: "asc" });
  assert.equal(loads, 1);
  const load = async () => {
    loads++;
    return { accounts: [] };
  };
  time += 15001;
  await cache.get(server, load);
  assert.equal(loads, 2);
  await cache.get(server, load, { fresh: true });
  await cache.get(server, load, { fresh: true });
  assert.equal(loads, 4);
  await cache.get(server, load);
  await cache.get({ ...server, token: "changed" }, load);
  assert.equal(loads, 6);
  cache.invalidate(server.id);
  await cache.get(server, load);
  assert.equal(loads, 7);
  cache.clear();
  await assert.rejects(
    cache.get(server, async () => {
      throw Error("offline");
    }),
    /offline/,
  );
  await cache.get(server, load);
  assert.equal(loads, 8);
});

test("invalidated in-flight reads never repopulate the cache", async () => {
  const cache = createSnapshotCache();
  const server = { id: "one" };
  let release;
  const stale = cache.get(
    server,
    () =>
      new Promise((r) => {
        release = r;
      }),
  );
  await Promise.resolve();
  cache.invalidate(server.id);
  const current = await cache.get(server, async () => "after deletion");
  release("before deletion");
  await stale;
  assert.equal(
    await cache.get(server, () => {
      throw Error("unexpected reload");
    }),
    current,
  );
});

test("QQ matching ignores inherited properties and preserves explicit bindings for reserved names", async () => {
  const rows = ["constructor", "__proto__", "toString"].map((username, i) =>
    account(i + 1, { username }),
  );
  const empty = query(rows);
  const data = await empty.aggregateAttributes();
  assert.equal(data.summary.qqBound, 0);
  assert.ok(data.accounts.every((a) => a.qq === ""));
  assert.equal((await preview(empty, 30)).candidates.length, 3);

  const bindings = Object.fromEntries([["__proto__", "123456"]]);
  const bound = await preview(query(rows, bindings), 30);
  assert.equal(bound.excluded.qqBound, 1);
  assert.equal(bound.candidates.length, 2);
  assert.ok(bound.candidates.every((a) => a.username !== "__proto__"));
});

test("failed attempt or outcome audit stops the remaining account deletions even if logging recovers", async () => {
  for (const failure of ["purge.attempt", "purge.outcome"]) {
    const rows = [account(1), account(2)];
    let failed = false;
    const removed = [];
    const result = await execute({
      items: rows.map((a) => ({ serverId: "one", username: a.username })),
      days: 30,
      query: query(rows),
      authorize: async () => {},
      audit: async (event) => {
        if (!failed && event === failure) {
          failed = true;
          throw Error("audit disk error");
        }
      },
      remove: async (row) => {
        removed.push(row.id);
        rows.splice(
          rows.findIndex((a) => a.id === row.id),
          1,
        );
        return { deleted: true, username: row.username, id: row.id };
      },
    });
    assert.equal(removed.length, failure === "purge.attempt" ? 0 : 1);
    assert.equal(result.auditError, "audit disk error");
    assert.equal(result.requested, result.deletedCount + result.skippedCount);
    assert.match(result.skipped.at(-1).reason, /审计写入失败/);
  }
});
test("purge protects administrators, bound accounts, invalid dates and recent logins; honors game calendar", async () => {
  const rows = [
    account(1),
    account(2, { group: "SuperAdmin" }),
    account(3),
    account(4, { lastAccess: "2026-02-30" }),
    account(5, { lastAccess: "2026-10-19" }),
  ];
  const data = await preview(query(rows, { name3: "123" }), 30);
  assert.deepEqual(
    data.candidates.map((a) => a.id),
    [1],
  );
  assert.deepEqual(data.excluded, {
    adminGroup: 1,
    qqBound: 1,
    unknownLastAccess: 1,
    recentlyActive: 1,
  });
  assert.equal(inactiveDays("2026-10-19", "2026-10-20"), 1);
  assert.equal(inactiveDays("2026-02-30", "2026-10-20"), null);
  for (const n of [0, -1, 1.5, "no", 36501])
    assert.throws(() => validateDays(n), { status: 400 });
  assert.throws(
    () => validateItems([{ serverId: "two", username: "x" }], new Set(["one"])),
    { status: 403 },
  );
  const unavailable = createQuery({
    targets: [],
    fetchPage: async () => {},
    getQqMap: async () => {
      throw Error("未安装");
    },
  });
  await assert.rejects(preview(unavailable, 30), /无法核对 QQ/);
});
test("execution rechecks, authorizes all scopes before writes and verifies against the entire account list", async () => {
  const rows = [account(1, { username: "　 spaced　" }), account(2)];
  const items = validateItems(
    rows.map((a) => ({ serverId: "one", username: a.username })),
    new Set(["one"]),
  );
  const events = [],
    q = query(rows);
  const result = await execute({
    items,
    days: 30,
    query: q,
    authorize: async (id) => events.push(["auth", id]),
    audit: async (...a) => events.push(a),
    remove: async (row) => {
      events.push(["delete", row.username]);
      if (row.id === 1)
        rows.splice(
          rows.findIndex((a) => a.id === 1),
          1,
        );
      else {
        rows[0].attributes = [];
        rows[0].primaryAttribute = "normal";
      }
      return { deleted: true, id: row.id, username: row.username };
    },
  });
  assert.deepEqual(
    events.find((e) => e[0] === "delete"),
    ["delete", "　 spaced　"],
  );
  assert.equal(result.deletedCount, 1);
  assert.equal(result.stillPresent.length, 1);
  assert.equal(result.skippedCount, 1);
  let writes = 0;
  await assert.rejects(
    execute({
      items: [
        { serverId: "one", username: "x" },
        { serverId: "two", username: "x" },
      ],
      days: 30,
      query: query([]),
      authorize: async (id) => {
        if (id === "two") throw Error("revoked");
      },
      audit: async () => {},
      remove: async () => writes++,
    }),
    /revoked/,
  );
  assert.equal(writes, 0);
});
test("real routes enforce module grants and reject mixed scopes before reading or deleting", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "account-attributes-"));
  const app = express();
  app.use(express.json());
  const calls = [],
    disposers = [];
  let missing = false;
  const users = {
    root: { username: "root", usergroup: "superadmin" },
    scoped: {
      username: "scoped",
      usergroup: "subadmin",
      serverPermissions: { one: ["account-attributes.manage"] },
    },
    read: {
      username: "read",
      usergroup: "subadmin",
      serverPermissions: { one: ["account-attributes.list"] },
    },
    denied: {
      username: "denied",
      usergroup: "subadmin",
      serverPermissions: { one: [] },
    },
  };
  const auth = businessAuth({
    authenticateToken: async (token) => {
      if (!users[token]) throw Error("invalid");
      return users[token];
    },
    canAccessServer: (u, id) =>
      u.usergroup === "superadmin" || (u.serverPermissions?.[id] || []).length > 0,
  });
  auth.filterServers = (u, ss) =>
    ss.filter((s) => auth.canAccessServer(u, s.id));
  const rows = [account(1), account(2)];
  const servers = [
    { id: "one", name: "一服", enabled: true },
    { id: "two", name: "二服", enabled: true },
  ];
  const ctx = {
    webServer: { app },
    auth,
    paths: { dataOf: () => dir },
    get: () => ({ ready: Promise.resolve(), ledger: {}, qqMap: () => ({}) }),
    servers: {
      list: async () => servers,
      getRaw: (id) => servers.find((s) => s.id === id),
    },
    tshock: {
      fetchFor: async (s, url) => {
        calls.push(["GET", s.id]);
        return missing
          ? { ok: true, data: { status: "500", error: "统计表不可用" } }
          : { ok: true, status: 200, data: page(rows) };
      },
      postFor: async (s, url, p) => {
        calls.push(["POST", s.id, p]);
        rows.splice(
          rows.findIndex((a) => a.id === p.id),
          1,
        );
        return {
          ok: true,
          status: 200,
          data: { deleted: true, id: p.id, username: p.username },
        };
      },
    },
    on: (event, fn) => disposers.push(fn),
  };
  apply(ctx);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(async () => {
    disposers.forEach((fn) => fn());
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true });
  });
  const request = (token, suffix, body, query = "") =>
    fetch(
      `http://127.0.0.1:${server.address().port}/api/account-attributes/${suffix}${query}`,
      {
        method: body ? "POST" : "GET",
        headers: {
          authorization: "Bearer " + token,
          "x-server-id": "one",
          "content-type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    );
  assert.equal((await request("invalid", "attributes")).status, 401);
  assert.equal((await request("denied", "attributes")).status, 403);
  assert.equal(
    (await request("scoped", "attributes", null, "?serverId=two")).status,
    403,
  );
  const body = {
    days: 30,
    confirmed: true,
    items: [
      { serverId: "one", username: "name1" },
      { serverId: "two", username: "name2" },
    ],
  };
  assert.equal((await request("scoped", "purge/execute", body)).status, 403);
  assert.equal(calls.length, 0);
  const list = await (await request("scoped", "attributes")).json();
  assert.equal(list.servers.length, 1);
  assert.ok(calls.every((c) => c[1] === "one"));
  const beforeFilters = calls.length;
  await request("scoped", "attributes", null, "?attr=alt&pageSize=1&page=2");
  await request("scoped", "attributes", null, "?keyword=name&sortDir=asc");
  assert.equal(
    calls.length,
    beforeFilters,
    "filtering and pagination reuse the downloaded game snapshot",
  );
  await request("scoped", "attributes", null, "?refresh=1");
  assert.equal(
    calls.length,
    beforeFilters + 1,
    "explicit refresh bypasses cache",
  );
  assert.equal(
    (
      await request("read", "purge/execute", {
        ...body,
        items: body.items.slice(0, 1),
      })
    ).status,
    403,
  );
  const done = await (
    await request("scoped", "purge/execute", {
      ...body,
      items: body.items.slice(0, 1),
    })
  ).json();
  assert.equal(done.deletedCount, 1);
  assert.equal(calls.filter((c) => c[0] === "POST").length, 1);
  const log = await readFile(path.join(dir, "audit.jsonl"), "utf8");
  assert.match(log, /purge.attempt/);
  assert.match(log, /purge.outcome/);
  rows.push(account(3, { username: "constructor" }));
  const reserved = await (
    await request("scoped", "purge/execute", {
      days: 30,
      confirmed: true,
      items: [{ serverId: "one", username: "constructor" }],
    })
  ).json();
  assert.equal(reserved.deletedCount, 1);
  assert.equal(
    calls.filter((c) => c[0] === "POST").at(-1)[2].username,
    "constructor",
  );
  missing = true;
  assert.equal((await request("root", "export")).status, 502);
  const bad = await (await request("scoped", "attributes")).json();
  assert.equal(bad.servers[0].status, "error");
  assert.equal(bad.total, 0);
  disposers.forEach((fn) => fn());
  assert.equal((await request("scoped", "attributes")).status, 503);
});
