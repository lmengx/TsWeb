import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { Context } from "@deepseek-ai/cordis";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { apply } from "../index.js";
import { businessAuth } from "../../accounts/test/business-auth.mjs";
import { buildingFile } from "../../world-preview/test/fixtures/building.mjs";
import { WorldMapService } from "../../world-preview/world-map.js";
test("House routes enforce modules/server scopes and permit offline saved previews without History", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "house-routes-")),
    app = express(),
    ctx = new Context(),
    calls = [];
  app.use(express.json());
  const users = {
    admin: { username: "admin", usergroup: "superadmin", serverId: "one" },
    archive: {
      username: "archiver",
      usergroup: "subadmin",
      serverId: "one",
      serverPermissions: { one: ["house.buildings"] },
    },
    houses: {
      username: "keeper",
      usergroup: "subadmin",
      serverId: "one",
      serverPermissions: { one: ["house.houses"] },
    },
    none: { username: "none", usergroup: "subadmin", serverId: "one" },
    other: {
      username: "other",
      usergroup: "subadmin",
      serverId: "two",
      serverPermissions: { two: ["house.buildings"] },
    },
  };
  const remote = async (_server, url, params) => {
    calls.push({ url, params });
    return {
      ok: true,
      data: {
        status: "200",
        world: "42",
        enabled: true,
        items: [],
        success: true,
      },
    };
  };
  ctx.provide("webServer", { app });
  ctx.provide(
    "auth",
    businessAuth({
      authenticateToken: async (token) => {
        if (!users[token]) throw Error();
        return users[token];
      },
      canAccessServer: (u, id) => u.serverId === id,
    }),
  );
  ctx.provide("servers", { getRaw: (id) => ({ id }) });
  ctx.provide("tshock", { fetchFor: remote, postFor: remote });
  ctx.provide("paths", { dataOf: () => dir });
  ctx.provide("worldMap", {
    buildingPreview: new WorldMapService(ctx).buildingPreview,
    call: async (_req, _id, options) => ({
      fromBase: true,
      stream: options?.stream,
    }),
  });
  const handle = ctx.plugin({
    name: "house-test",
    inject: ["webServer", "auth", "servers", "tshock", "paths", "worldMap"],
    apply,
  });
  await handle.await();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(async () => {
    await handle.dispose();
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true });
  });
  const request = (token, url, body, id = "one") =>
    fetch(`http://127.0.0.1:${server.address().port}/api/house/${url}`, {
      method: body ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${token}`,
        "x-server-id": id,
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  assert.equal((await request("none", "files?source=backend")).status, 403);
  assert.equal(
    (await request("admin", "files?source=backend", null, "two")).status,
    403,
  );
  assert.equal((await request("houses", "files?source=backend")).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await request("archive", "config")).status, 200);
  assert.equal((await request("archive", "houses")).status, 200);
  assert.equal(
    (await request("archive", "config", { world: "42", enabled: false }))
      .status,
    403,
  );
  assert.equal((await request("archive", "map")).status, 403);
  const map = await (await request("houses", "map")).json();
  assert.equal(map.fromBase, true);
  assert.equal(map.stream, true);
  assert.equal(
    (
      await request("archive", "settings", {
        name: "A",
        world: "42",
        settings: { chest: true },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request(
        "houses",
        "settings",
        { name: "A", world: "42", settings: { chest: true } },
        "two",
      )
    ).status,
    403,
  );
  for (const settings of [{ Commands: true }, { chest: 1 }, [], {}])
    assert.equal(
      (
        await request("houses", "settings", {
          name: "A",
          world: "42",
          settings,
        })
      ).status,
      400,
    );
  calls.length = 0;
  assert.equal(
    (
      await request("houses", "settings", {
        name: "A",
        world: "42",
        settings: { chest: true, notifyEnter: false },
      })
    ).status,
    200,
  );
  assert.equal(calls[0].url, "/data/house/settings/save");
  assert.equal(calls[0].params.settings, '{"chest":true,"notifyEnter":false}');
  const member = {
    name: "A",
    world: "42",
    role: "user",
    action: "add",
    accountName: "member",
  };
  assert.equal((await request("archive", "members", member)).status, 403);
  assert.equal((await request("houses", "members", member, "two")).status, 403);
  for (const patch of [
    { role: "Author" },
    { action: "transfer" },
    { accountName: "" },
    { world: "" },
    { role: "author", action: "remove" },
    { action: "remove", accountId: "2,3" },
    { action: "remove", accountId: "2147483648" },
  ]) {
    assert.equal(
      (await request("houses", "members", { ...member, ...patch })).status,
      400,
    );
  }
  calls.length = 0;
  assert.equal((await request("houses", "members", member)).status, 200);
  assert.equal(calls[0].url, "/data/house/members/save");
  assert.equal(calls[0].params.accountName, "member");
  calls.length = 0;
  assert.equal(
    (
      await request("houses", "members", {
        ...member,
        action: "remove",
        accountId: "12",
        accountName: "ignored",
      })
    ).status,
    200,
  );
  assert.equal(calls[0].params.accountId, "12");
  assert.equal(calls[0].params.accountName, undefined);
  assert.equal(
    (
      await request("houses", "members", {
        ...member,
        role: "author",
        action: "transfer",
      })
    ).status,
    200,
  );
  calls.length = 0;
  assert.equal(
    (
      await request("houses", "commands", {
        name: "A",
        world: "42",
        commands: [],
      })
    ).status,
    200,
  );
  assert.equal(calls[0].params.commands, "[]");
  assert.equal(
    (await request("houses", "commands", { name: "A", commands: [] })).status,
    400,
  );
  assert.equal(
    (
      await request("houses", "commands", {
        name: "A",
        world: "42",
        commands: [{ command: "x" }],
      })
    ).status,
    400,
  );
  await mkdir(path.join(dir, "buildings", "servers", "one"), {
    recursive: true,
  });
  await writeFile(
    path.join(dir, "buildings", "servers", "one", "saved.trb"),
    buildingFile().bytes,
  );
  calls.length = 0;
  const response = await request(
    "archive",
    "preview?source=backend&file=saved.trb",
  );
  assert.equal(response.status, 200);
  const data = await response.json();
  assert(data.map.base64);
  assert.equal(calls.length, 0);
  assert.equal(
    (await request("archive", `preview/chunk?id=${data.previewId}&cx=0&cy=0`))
      .status,
    200,
  );
  assert.equal(
    (await request("admin", `preview/chunk?id=${data.previewId}&cx=0&cy=0`))
      .status,
    404,
  );
  const dl = await (
    await request("archive", "download?source=backend&file=saved.trb")
  ).json();
  assert.deepEqual(Buffer.from(dl.data, "base64"), buildingFile().bytes);
  assert.equal(
    (await request("other", "files?source=backend", null, "one")).status,
    403,
  );
  assert.equal(
    (await (await request("other", "files?source=backend", null, "two")).json())
      .total,
    0,
  );
  for (const route of ["download", "preview"])
    assert.equal(
      (
        await request(
          "other",
          `${route}?source=backend&file=saved.trb`,
          null,
          "two",
        )
      ).status,
      404,
    );
  const mutation = {
    world: "42",
    source: "backend",
    file: "saved.trb",
    confirmed: true,
    anchor: "coords",
    coords: "10,10",
    align: "center",
  };
  calls.length = 0;
  for (const route of ["delete", "import"])
    assert.equal((await request("other", route, mutation, "two")).status, 404);
  assert.equal(calls.length, 0);
  // A same-named archive and preview on B survive deletion on A.
  await mkdir(path.join(dir, "buildings", "servers", "two"), {
    recursive: true,
  });
  await writeFile(
    path.join(dir, "buildings", "servers", "two", "saved.trb"),
    buildingFile(4, 3).bytes,
  );
  const otherPreview = await (
    await request("other", "preview?source=backend&file=saved.trb", null, "two")
  ).json();
  assert.equal((await request("archive", "delete", mutation)).status, 200);
  assert.equal(
    (await request("archive", `preview/chunk?id=${data.previewId}&cx=0&cy=0`))
      .status,
    404,
  );
  assert.equal(
    (
      await request(
        "other",
        `preview/chunk?id=${otherPreview.previewId}&cx=0&cy=0`,
        null,
        "two",
      )
    ).status,
    200,
  );
  const otherDownload = await (
    await request(
      "other",
      "download?source=backend&file=saved.trb",
      null,
      "two",
    )
  ).json();
  assert.deepEqual(
    Buffer.from(otherDownload.data, "base64"),
    buildingFile(4, 3).bytes,
  );
  assert.equal(
    (
      await request("archive", "import", {
        world: "42",
        source: "backend",
        file: "saved.trb",
        confirmed: false,
        anchor: "coords",
        align: "center",
      })
    ).status,
    400,
  );
});
