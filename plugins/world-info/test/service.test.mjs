import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { apply } from "../index.js";
import { WorldInfoService, validateChange } from "../service.js";
import { businessAuth } from "../../accounts/test/business-auth.mjs";
const snapshot = () => ({
  worldToken: "world:1",
  fields: { name: "世界" },
  meta: {},
  groups: [],
  progress: { Bosses: [], Events: [] },
});
const body = () => ({
  worldToken: "world:1",
  fields: { name: "新世界" },
  expected: { name: "世界" },
});
const good = () => ({ ok: true, status: 200, data: snapshot() });
test("change validation rejects missing baselines, invalid types, nonfinite values and oversized payloads", () => {
  assert.deepEqual(JSON.parse(validateChange(body()).fields), body().fields);
  for (const patch of [
    { worldToken: "" },
    { fields: [] },
    { fields: {} },
    { expected: {} },
    { fields: { name: null } },
    { fields: { name: {} } },
    { fields: { name: NaN } },
    { fields: { name: "a".repeat(4097) } },
  ])
    assert.throws(() => validateChange({ ...body(), ...patch }), {
      status: 400,
    });
});
test("real routes enforce full module and server scopes; preserve partial outcomes and map upstream failures", async (t) => {
  const app = express();
  app.use(express.json());
  const calls = [],
    dispose = [];
  let result = good();
  const users = {
    root: { username: "root", usergroup: "superadmin" },
    limited: {
      username: "limited",
      usergroup: "subadmin",
      permissionVersion: 2, serverPermissions: {one: ["world-info.manage"]},
      serverId: "one",
    },
    denied: { username: "denied", usergroup: "subadmin", serverId: "one" },
  };
  const ctx = {
    webServer: { app },
    auth: businessAuth({
      authenticateToken: async (token) => {
        if (!users[token]) throw Error();
        return users[token];
      },
      canAccessServer: (u, id) =>
        u.usergroup === "superadmin" || u.serverId === id,
    }),
    servers: { getRaw: (id) => (["one", "two"].includes(id) ? { id } : null) },
    tshock: {
      fetchFor: async (...a) => {
        calls.push(["GET", ...a]);
        return result;
      },
      postFor: async (...a) => {
        calls.push(["POST", ...a]);
        return result;
      },
    },
    on: (name, fn) => {
      if (name === "dispose") dispose.push(fn);
    },
  };
  apply(ctx);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => new Promise((r) => server.close(r)));
  const request = (token, write = false, data, id = "one") =>
    fetch(
      `http://127.0.0.1:${server.address().port}/api/world-info/${write ? "apply" : "status"}`,
      {
        method: write ? "POST" : "GET",
        headers: {
          authorization: `Bearer ${token}`,
          "x-server-id": id,
          "content-type": "application/json",
        },
        ...(data ? { body: JSON.stringify(data) } : {}),
      },
    );
  assert.equal((await request("invalid")).status, 401);
  assert.equal((await request("denied")).status, 403);
  for (const write of [false, true])
    assert.equal(
      (await request("limited", write, write ? body() : null, "two")).status,
      403,
    );
  assert.equal(calls.length, 0);
  assert.equal((await request("limited")).status, 200);
  result = {
    ...good(),
    data: {
      results: { name: "ok", mode: "error: changed" },
      applied: 1,
      snapshot: snapshot(),
    },
  };
  const partial = {
    ...body(),
    fields: { name: "新世界", mode: 2 },
    expected: { name: "世界", mode: 1 },
  };
  const response = await request("limited", true, partial);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).results.mode, "error: changed");
  assert.equal(calls.at(-1)[0], "POST");
  assert.equal(calls.at(-1)[1].id, "one");
  assert.equal(calls.at(-1)[2], "/data/world-info/apply");
  assert.deepEqual(JSON.parse(calls.at(-1)[3].expected), partial.expected);
  for (const [status, expected] of [
    [404, 501],
    [401, 502],
    [403, 502],
    [409, 409],
    [503, 503],
    [500, 502],
  ]) {
    result = { ok: false, status, data: { error: "上游错误" } };
    assert.equal((await request("limited")).status, expected);
  }
  result = { ...good(), data: {} };
  assert.equal((await request("limited")).status, 502);
  result = {
    ...good(),
    data: { applied: 1, results: {}, snapshot: snapshot() },
  };
  assert.equal((await request("limited", true, body())).status, 502);
  dispose.forEach((fn) => fn());
  assert.equal((await request("root")).status, 503);
});
test("unload and aborted requests discard late data and missing servers never contact upstream", async () => {
  let resolve;
  const service = new WorldInfoService({
    servers: { getRaw: (id) => (id === "one" ? {} : null) },
    tshock: { fetchFor: () => new Promise((r) => (resolve = r)) },
  });
  await assert.rejects(service.call("", false), { status: 400 });
  await assert.rejects(service.call("missing", false), { status: 404 });
  const pending = service.call("one", false);
  service.disposed = true;
  resolve(good());
  await assert.rejects(pending, { status: 503 });
  service.disposed = false;
  const controller = new AbortController(),
    canceled = service.call("one", false, null, controller.signal);
  controller.abort();
  resolve(good());
  await assert.rejects(canceled, { name: "AbortError" });
});
