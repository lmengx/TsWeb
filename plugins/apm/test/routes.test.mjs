import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import express from "express";
import { Context, Service } from "@deepseek-ai/cordis";
import { apply, inject } from "../index.js";
import { apply as foundation } from "../../config-anything/index.js";
import { businessAuth } from "../../accounts/test/business-auth.mjs";
import { upstreamFetch } from "./fixtures.mjs";
import { externalKey } from "../service.js";

test("real HTTP contracts isolate catalog, installation, binding and authorized pages by user/server", async (t) => {
  await fs.mkdir("tmp", { recursive: true });
  const dir = await fs.mkdtemp(path.resolve("tmp/apm-auth-test-"));
  t.after(() => fs.rm(dir, { force: true, recursive: true }));
  const app = express();
  app.use(express.json());
  const cleanups = [],
    calls = [];
  const users = {
    root: { username: "root", usergroup: "superadmin" },
    limited: {
      username: "limited",
      usergroup: "subadmin",
      globalPermissions: [],
      serverPermissions: { a: [] },
    },
  };
  const auth = businessAuth({
    authenticateToken: async (token) => users[token],
    canAccessServer: (user, id) =>
      user.usergroup === "superadmin" ||
      Object.hasOwn(user.serverPermissions, id),
  });
  const ctx = {
    webServer: { app },
    auth,
    paths: { dataOf: (name) => path.join(dir, name) },
    servers: {
      getRaw: (id) => (["a", "b"].includes(id) ? { id, name: id } : null),
    },
    effect: (fn) => {
      const cleanup = fn();
      if (cleanup) cleanups.push(cleanup);
    },
    tshock: { fetchFor: remote, postFor: remote },
  };
  let active = true;
  async function remote(server, url, params) {
    calls.push({ server: server.id, url, params });
    const result = url.endsWith("/plugins")
      ? {
          plugins: active
            ? [
                {
                  id: "probe",
                  name: "Probe",
                  assemblyName: "Probe",
                  reads: [],
                  fileName: "Probe.dll",
                  version: "1.0",
                  loadContext: `tsweb:${externalKey("Probe")}:x`,
                },
              ]
            : [],
        }
      : url.endsWith("/resolve")
        ? {
            path: params.path,
            filePath: `tshock/${params.path}`,
            pluginName: "Probe",
          }
        : url.endsWith("/unload")
          ? ((active = false), { unloaded: true })
          : { content: "{}", version: "v1" };
    return { ok: true, data: { status: "200", result } };
  }
  ctx.configAnything = await foundation(ctx);
  const network = globalThis.fetch;
  globalThis.fetch = async (url) =>
    String(url).includes("raw.githubusercontent.com")
      ? new Response("# Probe documentation")
      : upstreamFetch(url);
  try {
    await apply(ctx);
  } finally {
    globalThis.fetch = network;
  }
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) cleanup();
    await new Promise((r) => server.close(r));
  });
  async function request(
    url,
    { token = "root", id = "a", method = "GET", body } = {},
  ) {
    const result = await network(
      `http://127.0.0.1:${server.address().port}${url}`,
      {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "x-server-id": id,
          "content-type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    );
    return {
      status: result.status,
      body: result.headers.get("content-type")?.includes("json")
        ? await result.json()
        : await result.text(),
    };
  }
  assert.equal(
    (await request("/api/apm/catalog", { token: "limited" })).status,
    403,
  );
  assert.equal(
    (
      await request("/api/apm/install", {
        token: "limited",
        method: "POST",
        body: {},
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request("/api/apm/pages", {
        token: "limited",
        method: "POST",
        body: {},
      })
    ).status,
    403,
  );
  assert.equal((await request("/api/apm/catalog")).body.plugins.length, 2);
  assert.equal(
    (
      await request("/api/apm/uninstall", {
        token: "limited",
        method: "POST",
        body: { assemblyName: "Probe" },
      })
    ).status,
    403,
  );
  assert.equal(
    calls.some((c) => c.url.endsWith("/unload")),
    false,
  );
  const binding = await request("/api/apm/pages", {
    method: "POST",
    body: {
      assemblyName: "Probe",
      pluginId: "probe",
      path: "Probe.json",
      title: "Probe 配置",
      serverId: "b",
      slot: "evil",
      sidebar: true,
    },
  });
  assert.equal(binding.status, 200, JSON.stringify(binding));
  assert.equal(binding.body.serverId, "a");
  assert.equal(binding.body.slot, "apm");
  assert.equal(binding.body.sidebar, false);
  assert.deepEqual(
    (await request("/api/apm/pages", { token: "limited" })).body.pages,
    [],
  );
  const pageDocs = `/api/apm/pages/${binding.body.id}/docs`;
  assert.equal((await request(pageDocs, { token: "limited" })).status, 404);
  users.limited.serverPermissions.a.push(binding.body.permission);
  assert.equal(
    (await request("/api/apm/docs/Probe", { token: "limited" })).status,
    403,
  );
  assert.equal((await request("/api/apm/docs/Unknown")).status, 404);
  assert.equal(
    (await request(pageDocs, { token: "limited", id: "b" })).status,
    403,
  );
  assert.equal(
    (await request(pageDocs, { token: "limited" })).body.markdown,
    "# Probe documentation",
  );
  assert.equal(
    (await request("/api/apm/docs/Probe")).body.assemblyName,
    "Probe",
  );
  assert.equal(
    (await request("/api/apm/pages", { token: "limited" })).body.pages.length,
    1,
  );
  assert.equal(
    (
      await request(`/api/config-anything/configs/${binding.body.id}`, {
        token: "limited",
      })
    ).status,
    200,
  );
  assert.equal(
    (await request("/api/config-anything/plugins", { token: "limited" }))
      .status,
    403,
  );
  assert.equal(
    (await request("/api/apm/pages", { token: "limited", id: "b" })).status,
    403,
  );
  assert.deepEqual(
    (await request("/api/apm/pages", { id: "b" })).body.pages,
    [],
  );
  assert.equal(
    (
      await request(`/api/apm/pages/${binding.body.id}`, {
        token: "limited",
        method: "DELETE",
      })
    ).status,
    403,
  );
  assert.equal(
    (await request(`/api/apm/pages/${binding.body.id}`, { method: "DELETE" }))
      .status,
    200,
  );
  assert.equal(
    (
      await request(`/api/config-anything/configs/${binding.body.id}`, {
        token: "limited",
      })
    ).status,
    404,
  );
  const removed = await request("/api/apm/uninstall", {
    method: "POST",
    body: { assemblyName: "Probe", serverId: "b" },
  });
  assert.equal(removed.status, 200, JSON.stringify(removed));
  assert.equal(removed.body.unloaded, true);
  assert.equal(calls.find((c) => c.url.endsWith("/unload")).server, "a");
  assert.equal(
    (await request("/api/apm/catalog")).body.plugins[0].instances.length,
    0,
  );
});

test("APM rejects an older foundation without unload support", async () => {
  await assert.rejects(
    apply({ configAnything: { installPlugin() {} } }),
    /1\.5\.0/,
  );
});

test("APM waits for configAnything and its lifecycle follows the Cordis dependency", async () => {
  assert.ok(inject.includes("configAnything"));
  const ctx = new Context(),
    events = [];
  class Foundation extends Service {
    constructor(ctx) {
      super(ctx, "configAnything");
    }
  }
  const dependent = ctx.plugin({
    inject: ["configAnything"],
    apply(ctx) {
      events.push("start");
      ctx.effect(() => () => events.push("stop"));
    },
  });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(events, []);
  const provider = ctx.plugin(Foundation);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(events, ["start"]);
  provider.dispose();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(events, ["start", "stop"]);
  dependent.dispose();
});
