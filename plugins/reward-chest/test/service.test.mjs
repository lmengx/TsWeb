import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { apply as accounts } from "../../accounts/index.js";
import { apply, validate, unavailable } from "../index.js";

test("receiver readiness is per server and write requests are never replayed", () => {
  const sync = {
    a: { phase: "staged" },
    b: { excluded: true },
    c: { phase: "retry", error: "CaiRewardChest private details" },
  };
  const ctx = { get: () => ({ get: () => ({ sync }) }) };
  assert.equal(unavailable(ctx, "a", false).pending, true);
  assert.equal(unavailable(ctx, "a", true).pending, false);
  assert.match(unavailable(ctx, "a", false).error, /启动世界/);
  assert.equal(unavailable(ctx, "b", false).pending, false);
  assert.match(unavailable(ctx, "b", false).error, /勾选/);
  assert.match(unavailable(ctx, "c", false).error, /CaiRewardChest/);
  assert.doesNotMatch(unavailable(ctx, "c", false).error, /private/);
});

const item = { id: 3, stack: 12, prefix: 0, slot: 39 };
const payload = {
  action: "add",
  world: 44,
  x: 5,
  y: 23,
  version: "A".repeat(64),
  items: [item],
};

test("refuses malformed or overlong rewards and only forwards action fields", () => {
  for (const patch of [
    { action: "cmd" },
    { version: "" },
    { x: -1 },
    { items: [] },
    { items: [null] },
    { items: [{ ...item, stack: 0 }] },
    { items: [{ ...item, prefix: -1 }] },
    { items: [item, item] },
    ...[undefined, null, 1.2, -1, 200].map((slot) => ({
      items: [{ ...item, slot }],
    })),
    { items: Array.from({ length: 41 }, (_, slot) => ({ ...item, slot })) },
  ])
    assert.throws(() => validate({ ...payload, ...patch }), { status: 400 });
  assert.deepEqual(validate({ ...payload, serverId: "bad" }), payload);
  assert.deepEqual(validate({ ...payload, action: "clear" }), {
    world: 44,
    action: "clear",
    version: payload.version,
  });
});

test("server grant gates read and write, and stale changes propagate as conflicts", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "reward-chest-auth-"));
  const ctx = new Context(),
    app = express().use(express.json());
  ctx.webServer = { app };
  ctx.paths = { dataOf: (name) => path.join(dir, name) };
  ctx.terminal = { register() {} };
  ctx.logger = { info() {}, warn() {}, error() {} };
  await accounts(ctx);
  const servers = [{ id: "a" }, { id: "b" }];
  ctx.servers = {
    getRaw: (id) => servers.find((s) => s.id === id),
    list: async () => servers,
  };
  ctx.auth.serverExists = (id) => !!ctx.servers.getRaw(id);
  const calls = [];
  ctx.tshock = {
    async fetchFor(s, endpoint) {
      calls.push([s.id, endpoint]);
      return { ok: true, data: { slotApi: 1, rows: [] } };
    },
    async postFor(s, endpoint, data, options) {
      calls.push([s.id, endpoint, data, options.encoding]);
      return { ok: false, data: { status: "409", error: "冲突" } };
    },
  };
  apply(ctx);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await ctx.fiber.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await ctx.auth.createAccount("operator", "test-password", "subadmin", {
    permissionVersion: 2,
    serverPermissions: { a: ["reward-chest.manage"] },
  });
  const token = await ctx.auth.issueToken(
    await ctx.auth.getAccount("operator"),
  );
  async function request(id, body) {
    const response = await fetch(
      "http://127.0.0.1:" + server.address().port + "/api/reward-chest",
      {
        method: body ? "POST" : "GET",
        body: JSON.stringify(body),
        headers: {
          Authorization: "Bearer " + token,
          "x-server-id": id,
          "Content-Type": "application/json",
        },
      },
    );
    return response.status;
  }
  assert.equal(await request("b"), 403);
  assert.equal(await request("b", payload), 403);
  assert.equal(await request("a", { ...payload, items: [] }), 400);
  assert.equal(await request("a"), 200);
  assert.equal(await request("a", payload), 409);
  assert.deepEqual(calls, [
    ["a", "/data/reward-chest/list"],
    ["a", "/data/reward-chest/change", payload, "json"],
  ]);
  ctx.tshock.fetchFor = async () => ({ ok: true, data: { rows: [] } });
  assert.equal(await request("a"), 503);
  const missing = async () => ({
    ok: false,
    status: 200,
    data: { status: "404" },
  });
  ctx.tshock.fetchFor = ctx.tshock.postFor = missing;
  ctx.provide("plugins", { get: () => ({ sync: { a: { phase: "staged" } } }) });
  const readFailure = async (method) => {
    const res = await fetch(
      "http://127.0.0.1:" + server.address().port + "/api/reward-chest",
      {
        method,
        headers: {
          Authorization: "Bearer " + token,
          "x-server-id": "a",
          "Content-Type": "application/json",
        },
        body: method === "GET" ? undefined : JSON.stringify(payload),
      },
    );
    assert.equal(res.status, 503);
    return res.json();
  };
  const staged = await readFailure("GET");
  assert.match(staged.error, /启动世界/);
  assert.equal(staged.pending, true);
  assert.equal((await readFailure("POST")).pending, false);
});
