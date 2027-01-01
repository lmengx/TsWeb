import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import { Context } from "@deepseek-ai/cordis";
import { apply } from "../index.js";
import { ConfigAnythingService } from "../service.js";
import { businessAuth } from "../../accounts/test/business-auth.mjs";
import { sortReads, highlightParts } from "../matching.js";

async function fixture(t, directory) {
  const dir =
    directory || (await fs.mkdtemp(path.join(os.tmpdir(), "config-anything-")));
  if (!directory) t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const app = express();
  app.use(express.json());
  const cleanup = [],
    calls = [],
    contents = new Map();
  const users = {
    root: { username: "root", usergroup: "superadmin" },
    limited: {
      username: "limited",
      usergroup: "subadmin",
      globalPermissions: [],
      serverPermissions: {},
    },
  };
  const auth = businessAuth({
    authenticateToken: async (token) => {
      if (!users[token]) throw Error("unknown token");
      return users[token];
    },
    canAccessServer: (user, id) =>
      user.usergroup === "superadmin" || (user.serverPermissions?.[id] || []).length > 0,
  });
  async function remote(server, url, params) {
    calls.push({ server: server.id, url, params });
    let result;
    if (url.endsWith("/plugins"))
      result = {
        plugins: ["probe", "other"].map((id) => ({
          id,
          name: id,
          fileName: `${id}.dll`,
          reads: [
            { path: "config.json", order: 1 },
            { path: "cache.txt", order: 2 },
            { path: `${id}.json`, order: 4 },
            { path: "说明.bin", order: 3 },
          ],
        })),
      };
    else if (url.endsWith("/resolve")) {
      if (
        params.path === "config.json" ||
        params.path.includes("..") ||
        !["probe", "other"].includes(params.pluginId)
      )
        return { ok: true, data: { status: "400", error: "invalid target" } };
      result = {
        path: params.path,
        filePath: `tshock/${params.path}`,
        pluginName: params.pluginId,
      };
    } else if (url.endsWith("/load")) result = { loaded: true };
    else if (url.endsWith("/runtime")) result = { pluginId: params.pluginId, assemblyName: "Probe", reloadHandlerCount: 1,
      reloadSubscribed: true, recommendedAction: "reload", hotReloadAvailable: true };
    else if (url.endsWith("/reload") || url.endsWith("/hot-reload")) result = { applied: true };
    else {
      const key = server.id + params.path,
        value = contents.get(key) || { content: '{"count":1}', version: "v1" };
      if (url.endsWith("/read")) result = value;
      else if (url.endsWith("/write")) {
        if (params.version !== value.version)
          return { ok: true, data: { status: "409", error: "file conflict" } };
        result = { content: params.content, version: value.version + "+" };
        contents.set(key, result);
      } else throw Error(`unexpected URL: ${url}`);
    }
    return { ok: true, data: { status: "200", result } };
  }
  const ctx = {
    auth,
    webServer: { app },
    paths: { dataOf: (name) => path.join(dir, name) },
    servers: {
      getRaw: (id) =>
        ["a", "b"].includes(id) ? { id, name: `Server ${id}` } : null,
    },
    tshock: { fetchFor: remote, postFor: remote },
    on: (event, fn) => cleanup.push(fn),
    effect(fn) {
      const result = fn();
      if (typeof result === "function") cleanup.push(result);
    },
  };
  const service = await apply(ctx);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    for (const fn of cleanup.reverse()) await fn();
    await new Promise((resolve) => server.close(resolve));
  };
  t.after(dispose);
  async function request(
    url,
    { token = "root", serverId = "a", method = "GET", json } = {},
  ) {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/config-anything${url}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "x-server-id": serverId,
          "Content-Type": "application/json",
        },
        body: json === undefined ? undefined : JSON.stringify(json),
      },
    );
    return {
      status: response.status,
      data: response.headers.get("content-type")?.includes("json")
        ? await response.json()
        : await response.text(),
    };
  }
  const bind = async (
    pluginId = "probe",
    serverId = "a",
    configPath = `${pluginId}.json`,
  ) => {
    const response = await request("/bindings", {
      method: "POST",
      serverId,
      json: { pluginId, path: configPath },
    });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    return response.data;
  };
  return { dir, service, auth, ctx, users, calls, request, bind, dispose };
}

test("LazyAPI metadata supplies labelled candidates without replacing observed reads", async (t) => {
  const f = await fixture(t);
  f.ctx.tshock.fetchFor = async () => ({ ok: true, data: { status: "200", result: { plugins: [{
    id: "probe", fileName: "probe.dll", reads: [{ path: "probe.json", order: 3, source: "read" }],
    configurationHints: [{ path: "probe.json", source: "lazyapi" }, { path: "probe.zh-CN.json", source: "lazyapi", order: Number.MAX_SAFE_INTEGER }],
  }] } } });
  const row = (await f.service.listPlugins("a")).plugins[0];
  assert.equal(row.suggestedPath, "probe.json");
  assert.deepEqual(row.reads.map(read => [read.path, read.source]), [["probe.json", "read"], ["probe.zh-CN.json", "lazyapi"]]);
});

test("bound lifecycle routes enforce independent permissions, fixed targets and file/binding versions", async (t) => {
  const f = await fixture(t), one = await f.bind(), other = await f.bind("other");
  f.users.limited.serverPermissions = { a: [one.permission] };
  const apply = (id, suffix, json = { revision: one.revision, version: "v1" }, extra = {}) =>
    f.request(`/configs/${id}/${suffix}`, { token: "limited", method: "POST", json, ...extra });
  assert.equal((await f.request(`/configs/${one.id}/runtime`, { token: "limited" })).data.recommendedAction, "reload");
  assert.equal((await apply(one.id, "reload")).status, 200);
  assert.equal((await apply(one.id, "hot-reload")).status, 200);
  const native = f.calls.filter(call => /\/(reload|hot-reload)$/.test(call.url));
  assert.deepEqual(native.map(call => call.params), [{ pluginId: "probe" }, { pluginId: "probe" }]);
  assert.equal((await apply(other.id, "reload")).status, 403);
  assert.equal((await apply(one.id, "reload", undefined, { serverId: "b" })).status, 403);
  assert.equal((await apply(one.id, "reload", { revision: one.revision, version: "v1", pluginId: "other" })).status, 400);
  assert.equal((await apply(one.id, "reload", { revision: 0, version: "v1" })).status, 409);
  assert.equal((await apply(one.id, "reload", { revision: one.revision, version: "old" })).status, 409);
  const unregister = f.service.registerLifecyclePolicy("fixture", async () => ({ hotReload: false }));
  assert.equal((await apply(one.id, "hot-reload")).status, 409);
  assert.equal((await apply(one.id, "reload")).status, 200);
  unregister();
  assert.equal((await apply(one.id, "hot-reload")).status, 200);
});

test("ranking restricts automatic extensions, excludes root config, orders by first read and highlights safely", () => {
  const paths = [
    "data.txt",
    "lang/zh-CN.json",
    "中文.txt",
    "extra-config.json",
    "PrefixProbe.txt",
    "Probe.json",
    "config.json",
    "Probe.bin",
  ];
  const rows = sortReads(
    paths.map((path, i) => ({ path, order: i })),
    "Probe.dll",
  );
  assert.deepEqual(
    rows.map((row) => row.path),
    [
      "Probe.json",
      "PrefixProbe.txt",
      "extra-config.json",
      "中文.txt",
      "lang/zh-CN.json",
      "data.txt",
      "Probe.bin",
    ],
  );
  assert.deepEqual(
    sortReads(
      [
        { path: "b.txt", order: 9 },
        { path: "a.txt", order: 1 },
      ],
      "",
    ).map((row) => row.path),
    ["a.txt", "b.txt"],
  );
  const text = "<Probe.config.json>";
  const parts = highlightParts(text, "Probe.dll");
  assert.equal(parts.map((p) => p.text).join(""), text);
  assert.deepEqual(
    parts.filter((p) => p.match).map((p) => p.text),
    ["Probe", "config", "json"],
  );
});

test("real HTTP policies isolate each binding and server without general file permissions", async (t) => {
  const f = await fixture(t),
    one = await f.bind(),
    two = await f.bind("other"),
    otherServer = await f.bind("probe", "b");
  f.users.limited.serverPermissions = { a: [one.permission] };
  assert.equal((await f.request("/plugins", { token: "limited" })).status, 403);
  assert.equal(
    (
      await f.request("/bindings", {
        method: "POST",
        token: "limited",
        json: { pluginId: "other", path: "other.json" },
      })
    ).status,
    403,
  );
  const catalog = await f.request("/bindings", { token: "limited" });
  assert.deepEqual(
    catalog.data.bindings.map((row) => row.id),
    [one.id],
  );
  assert.equal(
    (await f.request(`/configs/${one.id}`, { token: "limited" })).status,
    200,
  );
  assert.equal(
    (await f.request(`/configs/${two.id}`, { token: "limited" })).status,
    403,
  );
  assert.equal(
    (
      await f.request(`/configs/${otherServer.id}`, {
        token: "limited",
        serverId: "b",
      })
    ).status,
    403,
  );
  assert.equal(
    (await f.request(`/configs/${one.id}`, { token: "limited", serverId: "b" }))
      .status,
    403,
  );
  assert.equal(
    f.auth.access.context(f.users.limited, "a").features[one.feature],
    true,
  );
  assert.ok(
    !Object.values(f.users.limited.serverPermissions).flat().some((p) => p.startsWith("file-manager")),
  );
  assert.equal((await f.request("/plugins", { token: "invalid" })).status, 401);
});

test("editor protects path, validates JSON, checks file and binding versions and preserves old target on rebind", async (t) => {
  const f = await fixture(t),
    row = await f.bind();
  const put = (json) =>
    f.request(`/configs/${row.id}`, { method: "PUT", json });
  const payload = { content: '{"count":2}', version: "v1", revision: 1 };
  assert.equal((await put({ ...payload, path: "another.json" })).status, 400);
  assert.equal((await put({ ...payload, content: "{bad" })).status, 400);
  assert.equal((await put({ ...payload, revision: 0 })).status, 409);
  assert.equal((await put({ ...payload, version: "old" })).status, 409);
  assert.equal((await put(payload)).data.version, "v1+");
  assert.equal(
    (await f.request(`/configs/${row.id}`)).data.content,
    '{"count":2}',
  );
  const rebound = await f.bind("probe", "a", "manual.txt");
  assert.equal(rebound.id, row.id);
  assert.equal(rebound.revision, 2);
  assert.equal((await put({ ...payload, version: "v1+" })).status, 409);
  assert.equal(
    (
      await f.request("/bindings", {
        method: "POST",
        json: { pluginId: "probe", path: "config.json" },
      })
    ).status,
    400,
  );
});

test("persistent registrations recover contracts and removal retracts routes and permissions", async (t) => {
  const first = await fixture(t),
    row = await first.bind();
  await first.dispose();
  const f = await fixture(t, first.dir);
  assert.equal((await f.request(`/configs/${row.id}`)).status, 200);
  assert.ok(f.auth.access.module(row.permission));
  assert.equal(
    (await f.request(`/bindings/${row.id}`, { method: "DELETE" })).status,
    200,
  );
  assert.equal((await f.request(`/configs/${row.id}`)).status, 404);
  assert.equal(f.auth.access.module(row.permission), undefined);
  assert.deepEqual(
    JSON.parse(await fs.readFile(f.service.file, "utf8")).bindings,
    [],
  );
});

test("failed persistence restores previous contract and target; corrupted state fails without overwrite", async (t) => {
  const f = await fixture(t),
    row = await f.bind();
  const persist = f.service.persist;
  f.service.persist = async () => {
    throw Error("disk unavailable");
  };
  assert.equal(
    (
      await f.request("/bindings", {
        method: "POST",
        json: { pluginId: "probe", path: "new.txt" },
      })
    ).status,
    502,
  );
  assert.equal(
    (await f.request(`/configs/${row.id}`)).data.binding.path,
    row.path,
  );
  assert.ok(f.auth.access.module(row.permission));
  f.service.persist = persist;
  await f.dispose();
  await fs.writeFile(f.service.file, "broken");
  const service = new ConfigAnythingService(f.ctx, {});
  await assert.rejects(service.init(), SyntaxError);
  assert.equal(await fs.readFile(service.file, "utf8"), "broken");
});

test("plugin inventory includes ordered reads and local DLL loader delegates to native endpoint", async (t) => {
  const f = await fixture(t);
  const result = await f.request("/plugins");
  assert.equal(result.data.plugins[0].suggestedPath, "probe.json");
  assert.ok(
    result.data.plugins[0].reads.some((row) => row.path === "说明.bin"),
  );
  assert.equal(
    (
      await f.request("/load", {
        method: "POST",
        json: { path: "Probe.dll", dependencies: ["Helper.dll"] },
      })
    ).status,
    200,
  );
  assert.equal(f.calls.at(-1).url, "/data/config-anything/load");
  assert.equal(f.calls.at(-1).params.dependencies, '["Helper.dll"]');
});

test("a real Cordis context exposes configAnything to dependent plugins and cleans up", async (t) => {
  const f = await fixture(t);
  await f.dispose();
  const ctx = new Context();
  const providers = ["auth", "webServer", "paths", "servers", "tshock"].map(
    (key) => ctx.provide(key, f.ctx[key]),
  );
  const handle = ctx.plugin({
    name: "config-anything",
    inject: ["auth", "webServer", "paths", "servers", "tshock"],
    apply,
  });
  t.after(async () => {
    await handle.dispose();
    for (const dispose of providers.reverse()) await dispose();
  });
  await handle.await();
  assert.equal(typeof ctx.configAnything.registerConfiguration, "function");
  const row = await ctx.configAnything.registerConfiguration({
    serverId: "a",
    pluginId: "probe",
    path: "probe.json",
  });
  assert.equal(
    ctx.configAnything.getConfiguration(row.id, "a").path,
    "probe.json",
  );
  await handle.dispose();
  assert.equal(f.auth.access.module(row.permission), undefined);
});
