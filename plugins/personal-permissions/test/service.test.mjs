import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import express from "express";
import { Context } from "@deepseek-ai/cordis";
import { apply as accounts } from "../../accounts/index.js";
import { apply } from "../index.js";
import {
  expiry,
  permissionName,
  exactPairs,
  grantParams,
  PersonalPermissionService,
} from "../service.js";

test("strict permissions, positive expiry, exact revoke pairs and actor validation", () => {
  assert.equal(permissionName(" tshock.tp.self "), "tshock.tp.self");
  for (const value of [
    "",
    "*",
    "tshock.*",
    "a*b",
    "!tshock.tp.self",
    "tshock.su",
    "TSHOCK.ADMIN.GROUP",
    "a,b",
    "a b",
  ])
    assert.throws(() => permissionName(value), { status: 400 });
  assert.deepEqual(expiry({}), {});
  assert.deepEqual(expiry({ expiresIn: 60 }), { expiresIn: "60" });
  for (const expiresIn of [0, -1, 0.5, "bad", null, true, 315360001])
    assert.throws(() => expiry({ expiresIn }), { status: 400 });
  for (const expireAt of ["bad", "2000-01-01T00:00:00Z", "2099-01-01 00:00:00"])
    assert.throws(() => expiry({ expireAt }), { status: 400 });
  assert.throws(
    () => expiry({ expiresIn: 60, expireAt: "2099-01-01T00:00:00Z" }),
    { status: 400 },
  );
  assert.deepEqual(
    exactPairs([
      { player: "甲", permission: "a" },
      { player: "乙", permission: "b" },
      { player: "甲", permission: "a" },
    ]),
    [
      { player: "甲", permission: "a" },
      { player: "乙", permission: "b" },
    ],
  );
  assert.deepEqual(exactPairs([{ userId: 12, permission: "a" }]), [
    { userId: 12, permission: "a" },
  ]);
  assert.throws(() => exactPairs([{ userId: -1, permission: "a" }]), {
    status: 400,
  });
  assert.throws(() => grantParams({ note: "x".repeat(256) }, "admin"), {
    status: 400,
  });
  assert.deepEqual(grantParams({ grantedBy: "forged" }, "trusted"), {
    grantedBy: "trusted",
    note: "",
  });
});

test("upstream failures, missing DLL, authorization, abort and disposal", async () => {
  const ctx = {
    servers: { getRaw: (id) => (id === "a" ? { id } : null) },
    tshock: {},
  };
  const service = new PersonalPermissionService(ctx, "unused");
  for (const [response, status] of [
    [{ ok: false, status: 404 }, 501],
    [{ ok: true, data: { status: "403" } }, 502],
    [{ ok: true, data: { status: "400", error: "参数无效" } }, 400],
    [{ ok: true, data: { status: "500", error: "写盘失败" } }, 502],
  ]) {
    ctx.tshock.fetchFor = async () => response;
    await assert.rejects(service.call("a", "list"), { status });
  }
  await assert.rejects(service.call("", "list"), { status: 400 });
  await assert.rejects(service.call("missing", "list"), { status: 404 });
  ctx.tshock.fetchFor = async () => {
    throw new Error("timeout");
  };
  await assert.rejects(service.call("a", "list"), /timeout/);
  const c = new AbortController();
  c.abort();
  await assert.rejects(service.call("a", "list", {}, c.signal), {
    name: "AbortError",
  });
  service.disposed = true;
  await assert.rejects(service.call("a", "list"), { status: 503 });
});

test("HTTP module scope, trusted actor, exact revoke, invalid requests and audit isolation", async (t) => {
  const dir = await fs.mkdtemp(path.resolve("tmp/personal-permissions-auth-"));
  const ctx = new Context(),
    app = express().use(express.json());
  ctx.webServer = { app };
  ctx.paths = { dataOf: (name) => path.join(dir, name) };
  ctx.terminal = { register() {} };
  ctx.logger = { info() {}, warn() {}, error() {} };
  await accounts(ctx);
  ctx.servers = {
    list: async () => [{ id: "a" }, { id: "b" }],
    getRaw: (id) => (["a", "b"].includes(id) ? { id } : null),
  };
  ctx.auth.serverExists = (id) => !!ctx.servers.getRaw(id);
  const calls = [];
  ctx.tshock = {
    async fetchFor(server, endpoint, params) {
      calls.push({ id: server.id, endpoint, params });
      return {
        ok: true,
        status: 200,
        data: {
          status: "200",
          response: "完成",
          success: 1,
          items: [],
          users: [],
        },
      };
    },
  };
  apply(ctx);
  const http = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => http.once("listening", resolve));
  t.after(async () => {
    http.closeAllConnections();
    await new Promise((resolve) => http.close(resolve));
    await ctx.fiber.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });
  for (const [name, role] of [
    ["limited", "subadmin"],
    ["custom", "subadmin"],
    ["owner", "superadmin"],
  ])
    await ctx.auth.createAccount(name, "test-password", role, {
      serverId: "b",
    });
  const tokens = Object.fromEntries(
    await Promise.all(
      ["limited", "custom", "owner"].map(async (name) => [
        name,
        await ctx.auth.issueToken(await ctx.auth.getAccount(name)),
      ]),
    ),
  );
  async function request(user, suffix = "list", body, server = "b") {
    const response = await fetch(
      `http://127.0.0.1:${http.address().port}/api/personal-permissions/${suffix}`,
      {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "Content-Type": "application/json",
          "x-server-id": server,
          ...(user ? { Authorization: "Bearer " + tokens[user] } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    return { status: response.status, data: await response.json() };
  }
  assert.equal((await request(null)).status, 401);
  assert.equal((await request("limited")).status, 403);
  assert.equal((await request("custom")).status, 403);
  assert.equal(calls.length, 0);
  await ctx.auth.updateRole("custom", "subadmin", "b", {
    serverPermissions: { b: ["personal-permissions.manage"] },
  });
  assert.equal((await request("custom")).status, 200);
  assert.equal((await request("custom", "list", undefined, "a")).status, 403);
  assert.equal(
    (
      await request("custom", "grant", {
        player: "甲",
        permission: "tshock.tp.self",
        expiresIn: 60,
        grantedBy: "forged",
      })
    ).status,
    200,
  );
  assert.equal(calls.at(-1).params.grantedBy, "custom");
  assert.equal(calls.at(-1).endpoint, "/data/personal-permissions/grant");
  const before = calls.length;
  assert.equal(
    (await request("custom", "grant", { player: "甲", permission: "*" }))
      .status,
    400,
  );
  assert.equal(
    (
      await request("custom", "grant", {
        player: "甲",
        permission: "tshock.tp.self",
        expiresIn: 0,
      })
    ).status,
    400,
  );
  assert.equal(calls.length, before);
  assert.equal(
    (
      await request("custom", "grant-batch", {
        players: ["甲", "乙"],
        permissions: ["a", "b"],
      })
    ).status,
    200,
  );
  assert.deepEqual(JSON.parse(calls.at(-1).params.players), ["甲", "乙"]);
  assert.equal(
    (
      await request("custom", "revoke-batch", {
        items: [
          { userId: 1, permission: "a" },
          { userId: 2, permission: "b" },
        ],
      })
    ).status,
    200,
  );
  assert.deepEqual(JSON.parse(calls.at(-1).params.items), [
    { userId: 1, permission: "a" },
    { userId: 2, permission: "b" },
  ]);
  const audit = await request("custom", "audit");
  assert.equal(audit.data.items.length, 3);
  assert.ok(
    audit.data.items.every((e) => e.serverId === "b" && e.actor === "custom"),
  );
  assert.equal(
    (await request("owner", "audit", undefined, "a")).data.items.length,
    0,
  );
  await ctx.auth.updateRole("custom", "subadmin", "b", { serverPermissions: {} });
  assert.equal((await request("custom")).status, 403);
  await ctx.fiber.dispose();
  assert.notEqual((await request("owner")).status, 200);
});

test("acknowledged mutations are audited after disconnect and disposal", async (t) => {
  const dir = await fs.mkdtemp(
    path.resolve("tmp/personal-permissions-disconnect-"),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const mode of ["disconnect", "dispose", "both"]) {
    const controller = new AbortController();
    let calls = 0;
    const service = new PersonalPermissionService(
      {
        servers: { getRaw: (id) => ({ id }) },
        tshock: {
          fetchFor: async () => {
            calls++;
            if (mode !== "dispose") controller.abort();
            if (mode !== "disconnect") service.disposed = true;
            return {
              ok: true,
              status: 200,
              data: { status: "200", response: "完成" },
            };
          },
        },
      },
      path.join(dir, mode),
    );
    const result = await service.mutate(
      "a",
      "grant",
      { permission: "test.a" },
      "admin",
      controller.signal,
    );
    assert.equal(result.response, "完成");
    const audit = (await service.audit("a")).items;
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, "grant");
    assert.equal(audit[0].actor, "admin");
    assert.equal(calls, 1);
  }
});

test("cancelled-before-send and rejected mutations never create success audit", async (t) => {
  const dir = await fs.mkdtemp(
    path.resolve("tmp/personal-permissions-rejected-"),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const controller = new AbortController();
  let calls = 0;
  const service = new PersonalPermissionService(
    {
      servers: { getRaw: (id) => ({ id }) },
      tshock: {
        fetchFor: async () => {
          calls++;
          controller.abort();
          return {
            ok: true,
            status: 200,
            data: { status: "400", error: "rejected" },
          };
        },
      },
    },
    dir,
  );
  const cancelled = AbortSignal.abort();
  await assert.rejects(service.mutate("a", "grant", {}, "admin", cancelled), {
    name: "AbortError",
  });
  assert.equal(calls, 0);
  await assert.rejects(
    service.mutate("a", "grant", {}, "admin", controller.signal),
    { status: 400 },
  );
  assert.equal(calls, 1);
  assert.equal((await service.audit("a")).items.length, 0);
});

test("audit write failure reports completed mutation instead of inviting retry", async (t) => {
  const dir = await fs.mkdtemp(path.resolve("tmp/personal-permissions-audit-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const blocker = path.join(dir, "file");
  await fs.writeFile(blocker, "occupied");
  const ctx = {
    servers: { getRaw: (id) => ({ id }) },
    tshock: {
      fetchFor: async () => ({
        ok: true,
        data: { status: "200", response: "完成" },
      }),
    },
  };
  const service = new PersonalPermissionService(ctx, blocker);
  assert.match(
    (await service.mutate("a", "grant", {}, "admin")).warning,
    /已完成/,
  );
});
