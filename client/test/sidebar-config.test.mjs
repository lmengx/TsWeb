import { businessAuth } from '../../plugins/accounts/test/business-auth.mjs'
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtemp, readFile, rm, writeFile, readdir } from "node:fs/promises";
import path from "node:path";
import { apply as applyAccounts } from "../../plugins/accounts/index.js";
import { emptyLayout } from "../../plugins/web/navigation-model.js";
import {
  normalizeIcon,
  sanitizeSvg,
  publicAddress,
  downloadIcon,
} from "../../plugins/web/sidebar-icons.js";
import {
  registerSidebarConfig,
  validateSidebarConfig,
} from "../../plugins/web/sidebar-config.js";

test("global sidebar config authenticates, persists, rejects malformed writes and conflicting administrators", async (t) => {
  const dir = await mkdtemp(path.resolve("tmp/sidebar-config-"));
  const app = express();
  app.use(express.json());
  const ctx = {
    webServer: { app },
    paths: { dataOf: (name) => path.join(dir, name) },
    terminal: { register() {} },
  };
  // AuthService is a Cordis service, so use a real context for role and token checks.
  const { Context } = await import("@deepseek-ai/cordis");
  const context = new Context();
  Object.assign(context, ctx);
  await applyAccounts(context);
  await registerSidebarConfig(app, context.auth, path.join(dir, "web"));
  const tokens = {};
  for (const role of ["superadmin", "admin", "subadmin"]) {
    await context.auth.createAccount(role, "pass", role, { serverId: "a" });
    tokens[role] = await context.auth.issueToken(
      await context.auth.getAccount(role),
    );
  }
  app.get("/api/business", context.auth.verifyAuth(), (_req, res) =>
    res.json({ ok: true }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await context.dispose?.();
    await rm(dir, { recursive: true, force: true });
  });
  const request = async (
    user,
    method = "GET",
    body,
    url = "/api/web/sidebar",
  ) => {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}${url}`,
      {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(tokens[user] ? { Authorization: `Bearer ${tokens[user]}` } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    );
    return { status: response.status, data: await response.json() };
  };
  assert.equal((await request("anonymous")).status, 401);
  const draft = {
    ...emptyLayout(),
    nodes: { "custom:group": { type: "group", title: "常用", parent: null } },
    overrides: { "example:logs": { visible: false, parent: "custom:group" } },
  };
  for (const role of ["admin", "subadmin"]) {
    assert.equal((await request(role, "PUT", draft)).status, 403);
    assert.equal(
      (
        await request(
          role,
          "POST",
          { url: "https://example.com/a.png" },
          "/api/web/sidebar/icons/import",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await request(
          role,
          "POST",
          { data: "abcd" },
          "/api/web/sidebar/icons/upload",
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await request(
          role,
          "DELETE",
          null,
          "/api/web/sidebar/icons/" + "a".repeat(64),
        )
      ).status,
      403,
    );
  }
  assert.equal(
    (
      await request("superadmin", "PUT", {
        ...draft,
        overrides: { "example:logs": { visible: "no" } },
      })
    ).status,
    400,
  );
  const writes = await Promise.all([
    request("superadmin", "PUT", draft),
    request("superadmin", "PUT", draft),
  ]);
  assert.deepEqual(writes.map((r) => r.status).sort(), [200, 409]);
  for (const user of ["superadmin", "admin", "subadmin"]) {
    assert.deepEqual((await request(user)).data, { ...draft, revision: 1 });
    assert.equal(
      (await request(user, "GET", null, "/api/business")).status,
      200,
    );
  }
  assert.deepEqual(
    JSON.parse(await readFile(path.join(dir, "web/sidebar.json"), "utf8")),
    { ...draft, revision: 1 },
  );
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="red"/></svg>';
  const uploaded = await request(
    "superadmin",
    "POST",
    { data: Buffer.from(svg).toString("base64") },
    "/api/web/sidebar/icons/upload",
  );
  assert.equal(uploaded.status, 200);
  assert.match(uploaded.data.id, /^asset:[a-f0-9]{64}$/);
  assert.equal(
    (await request("admin", "GET", null, "/api/web/sidebar/icons")).data.icons
      .length,
    1,
  );
  const imageResponse = await fetch(
    `http://127.0.0.1:${server.address().port}${uploaded.data.url}`,
    { headers: { Authorization: `Bearer ${tokens.admin}` } },
  );
  assert.equal(imageResponse.headers.get("Content-Type"), "image/png");
  assert.equal(
    Buffer.from(await imageResponse.arrayBuffer())
      .subarray(1, 4)
      .toString(),
    "PNG",
  );
  const updated = {
    ...draft,
    revision: 1,
    overrides: { "example:logs": { visible: true, icon: uploaded.data.id } },
  };
  assert.equal((await request("superadmin", "PUT", updated)).status, 200);
  assert.equal(
    (await request("superadmin", "DELETE", null, uploaded.data.url)).status,
    409,
  );
  assert.deepEqual((await request("subadmin")).data, {
    ...updated,
    revision: 2,
  });
  assert.deepEqual(
    JSON.parse(await readFile(path.join(dir, "web/sidebar.json"), "utf8")),
    { ...updated, revision: 2 },
  );
  const restarted = express();
  await registerSidebarConfig(restarted, context.auth, path.join(dir, "web"));
  const second = restarted.listen(0, "127.0.0.1");
  await new Promise((resolve) => second.once("listening", resolve));
  try {
    const response = await fetch(
      `http://127.0.0.1:${second.address().port}/api/web/sidebar`,
      { headers: { Authorization: `Bearer ${tokens.subadmin}` } },
    );
    assert.deepEqual(await response.json(), { ...updated, revision: 2 });
  } finally {
    await new Promise((resolve) => second.close(resolve));
  }
});

test("layout rejects fixed pages, nesting, duplicate order and hostile fields; preserves unavailable references", () => {
  const config = emptyLayout();
  config.nodes["custom:group"] = { type: "group", title: "G", parent: null };
  config.nodes["custom:link"] = {
    type: "link",
    page: "missing:page",
    parent: "custom:group",
  };
  config.childrenOrder["custom:group"] = ["custom:link"];
  assert.deepEqual(validateSidebarConfig(config), config);
  for (const changed of [
    { ...config, overrides: { "host:sidebar": { visible: false } } },
    {
      ...config,
      nodes: { "custom:link": { type: "link", page: "market:market" } },
    },
    {
      ...config,
      nodes: {
        "custom:g": { type: "group", title: "G", parent: "custom:group" },
      },
    },
    {
      ...config,
      childrenOrder: {
        $root: ["custom:link"],
        "custom:group": ["custom:link"],
      },
    },
    { ...config, overrides: { "x:page": { owner: "host" } } },
    {
      ...config,
      overrides: { "x:page": { icon: "https://example.com/x.svg" } },
    },
  ])
    assert.throws(() => validateSidebarConfig(changed));
});

test("schema 1 is rejected without rewriting or backups", async (t) => {
  const dir = await mkdtemp(path.resolve("tmp/sidebar-old-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const raw = JSON.stringify({ revision: 9, items: { "missing:page": { visible: false } } });
  await writeFile(path.join(dir, "sidebar.json"), raw);
  await assert.rejects(registerSidebarConfig(express(), {}, dir));
  assert.equal(await readFile(path.join(dir, "sidebar.json"), "utf8"), raw);
  assert.deepEqual(await readdir(dir), ["sidebar.json"]);
});

test("invalid persisted layouts fail initialization without rewriting the original file", async (t) => {
  const dir = await mkdtemp(path.resolve("tmp/sidebar-invalid-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const old of [
    { schema: 3, revision: 7, items: {} },
    { revision: 1, items: [] },
    { revision: -1, items: {} },
    { revision: 1, items: { "test:page": { visible: "false" } } },
    { revision: 1, items: { "test:page": { unexpected: true } } },
    { schema: 2, revision: 0 },
    null,
  ]) {
    const content = JSON.stringify(old);
    await writeFile(path.join(dir, "sidebar.json"), content);
    await assert.rejects(registerSidebarConfig(express(), {}, dir));
    assert.equal(
      await readFile(path.join(dir, "sidebar.json"), "utf8"),
      content,
    );
    assert.deepEqual(await readdir(dir), ["sidebar.json"]);
  }
});

test("external icons normalize to PNG and reject active SVG, bogus images, huge files and private downloads", async () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M0 0h20v20z" fill="red"/></svg>';
  const normalized = await normalizeIcon(Buffer.from(svg));
  assert.equal(normalized.data.subarray(1, 4).toString(), "PNG");
  assert.equal(normalized.hash.length, 64);
  for (const unsafe of [
    "<svg><script>alert(1)</script></svg>",
    '<svg onload="x"/>',
    '<svg><image href="http://127.0.0.1/"/></svg>',
    '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg/>',
    '<svg><rect fill="url(http://example.com/a)"/></svg>',
    '<?xml-stylesheet href="http://example.com/x"?><svg/>',
  ])
    assert.throws(() => sanitizeSvg(unsafe));
  await assert.rejects(normalizeIcon(Buffer.from("not an image")));
  await assert.rejects(normalizeIcon(Buffer.alloc(1024 * 1024 + 1)));
  await assert.rejects(
    normalizeIcon(Buffer.from('<svg width="3000" height="1"/>')),
  );
  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "192.168.1.1",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
  ])
    assert.equal(publicAddress(ip), false);
  assert.equal(publicAddress("8.8.8.8"), true);
  await assert.rejects(downloadIcon("http://127.0.0.1/a"));
  await assert.rejects(downloadIcon("file:///C:/test"));
  await assert.rejects(
    downloadIcon("https://example.com/a", async () => [
      { address: "127.0.0.1", family: 4 },
    ]),
  );
});
