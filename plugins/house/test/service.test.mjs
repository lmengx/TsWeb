import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { HouseService, fileName } from "../service.js";
import { WorldMapService } from "../../world-preview/world-map.js";
import { buildingFile } from "../../world-preview/test/fixtures/building.mjs";
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "house-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  let response;
  const remote = async (server, url, params, options) => {
    calls.push({ server, url, params, options });
    if (response) return response(server, url, params, options);
    throw Error("offline");
  };
  const service = new HouseService({
    worldMap: new WorldMapService({}),
    paths: { dataOf: () => dir },
    servers: { getRaw: (id) => ({ id }) },
    tshock: { fetchFor: remote, postFor: remote },
  });
  return {
    service,
    calls,
    setResponse: (r) => (response = r),
    req: {
      headers: { "x-server-id": "one" },
      user: { username: "alice" },
      query: { source: "backend", file: "saved.trb" },
      body: { world: "42", source: "backend" },
    },
  };
}
test("local and backend files render identical saved chunks; backend preview works offline", async (t) => {
  const { service, req, calls, setResponse } = await fixture(t),
    file = buildingFile(129, 3).bytes;
  await service.saveBackend(req, "saved.trb", file);
  const backend = await service.preview(req);
  assert.equal(calls.length, 0);
  assert.equal(backend.width, 129);
  assert(backend.map.base64);
  assert.equal(backend.snapshot.live, false);
  const backendChunk = service.previewChunk({
    ...req,
    query: { id: backend.previewId, cx: "1", cy: "0" },
  }).base64;
  setResponse((_server, _url, p) => ({
    ok: true,
    data: {
      status: "200",
      total: file.length,
      offset: Number(p.offset),
      sha256: createHash("sha256").update(file).digest("hex"),
      data: file
        .subarray(Number(p.offset), Number(p.offset) + 128 * 1024)
        .toString("base64"),
    },
  }));
  const local = await service.preview({
    ...req,
    query: { source: "local", file: "saved.trb" },
  });
  assert.equal(
    service.previewChunk({
      ...req,
      query: { id: local.previewId, cx: "1", cy: "0" },
    }).base64,
    backendChunk,
  );
  assert(calls.every((c) => c.url === "/data/house/buildings/read"));
  assert(!JSON.stringify(backend).includes("secret"));
});
test("建筑预览使用当前注入的世界服务，切换版本后旧预览失效", async (t) => {
  const { service, req } = await fixture(t);
  await service.saveBackend(req, "saved.trb", buildingFile().bytes);
  const old = await service.preview(req);
  const previous = service.ctx.worldMap;
  const api = previous.buildingPreview;
  previous.disposed = true;
  await assert.rejects(service.preview(req), { status: 503 });
  service.ctx.worldMap = {};
  await assert.rejects(service.preview(req), /更新.*world-preview/);
  service.ctx.worldMap = {
    buildingPreview: {
      ...api,
      buildingOverview: async () => "new-overview",
      buildingChunk: () => "new-chunk",
    },
  };
  const chunk = (id) => service.previewChunk({ ...req, query: { id, cx: "0", cy: "0" } });
  assert.throws(() => chunk(old.previewId), { status: 404 });
  const current = await service.preview(req);
  assert.equal(current.map.base64, "new-overview");
  assert.equal(chunk(current.previewId).base64, "new-chunk");
  service.ctx.worldMap.buildingPreview.buildingOverview = async () => {
    service.ctx.worldMap = new WorldMapService({});
    return "superseded";
  };
  await assert.rejects(service.preview(req), { status: 503 });
});

test("preview IDs bind to both actor and server, expire and respect plugin unload", async (t) => {
  const { service, req } = await fixture(t);
  await service.saveBackend(req, "saved.trb", buildingFile().bytes);
  const p = await service.preview(req),
    q = { id: p.previewId, cx: "0", cy: "0" };
  assert.throws(
    () => service.previewChunk({ ...req, user: { username: "bob" }, query: q }),
    /过期/,
  );
  assert.throws(
    () =>
      service.previewChunk({
        ...req,
        headers: { "x-server-id": "two" },
        query: q,
      }),
    /过期/,
  );
  service.previews.get(p.previewId).expires = 0;
  assert.throws(() => service.previewChunk({ ...req, query: q }), /过期/);
  service.disposed = true;
  await assert.rejects(service.preview(req), /停用/);
});
test("backend writes never overwrite a name; failed local deletion reports partial transfer", async (t) => {
  const { service, req, setResponse } = await fixture(t),
    file = buildingFile().bytes;
  assert.equal(await service.saveBackend(req, "saved.trb", file), "saved.trb");
  const next = await service.saveBackend(req, "saved.trb", file);
  assert.notEqual(next, "saved.trb");
  assert.deepEqual(await readFile(service.localPath(req, "saved.trb")), file);
  setResponse((_s, url, p) =>
    url.endsWith("/delete")
      ? { ok: true, data: { status: "409", error: "world changed" } }
      : {
          ok: true,
          data: {
            status: "200",
            total: file.length,
            offset: Number(p.offset),
            sha256: createHash("sha256").update(file).digest("hex"),
            data: file.toString("base64"),
          },
        },
  );
  const r = await service.transfer(req, "saved.trb");
  assert.equal(r.localDeleted, false);
  assert.match(r.warning, /本地未删除/);
  assert.deepEqual(await readFile(service.localPath(req, r.file)), file);
});
test("backend import stages a unique remote file and cleans it without touching same-named local files", async (t) => {
  const { service, req, calls, setResponse } = await fixture(t);
  await service.saveBackend(req, "saved.trb", buildingFile().bytes);
  setResponse((_s, url, p) => ({
    ok: true,
    data: {
      status: "200",
      success: true,
      file: p.file,
      ...(url.endsWith("/upload")
        ? {
            committed: p.final === "1",
            received:
              Number(p.index) * 12 * 1024 +
              Buffer.from(p.data, "base64url").length,
          }
        : {}),
    },
  }));
  const r = await service.importSaved(
    req,
    { file: "saved.trb", world: "42", confirmed: "1" },
    new AbortController().signal,
  );
  assert(r.success);
  const uploaded = calls.filter((c) => c.url.endsWith("/upload"));
  assert(uploaded.length);
  const remote = uploaded[0].params.file;
  assert.match(remote, /^house-import-.*\.tsb$/);
  assert.notEqual(remote, "saved.trb");
  assert.equal(uploaded[0].params.world, "42");
  assert.equal(
    calls.find((c) => c.url.endsWith("/import")).params.file,
    remote,
  );
  assert.equal(calls.at(-1).params.file, remote);
  assert(calls.at(-1).url.endsWith("/delete"));
  calls.length = 0;
  setResponse((_s, url) =>
    url.endsWith("/import")
      ? { ok: true, data: { status: "400", error: "outside world" } }
      : {
          ok: true,
          data: {
            status: "200",
            success: true,
            ...(url.endsWith("/upload") ? { committed: true } : {}),
          },
        },
  );
  await assert.rejects(
    service.importSaved(
      req,
      { file: "saved.trb", world: "42" },
      new AbortController().signal,
    ),
    /outside world/,
  );
  assert(calls.at(-1).url.endsWith("/delete"));
});
test("local read rejects changed hashes and canceled operations never upload", async (t) => {
  const { service, req, calls, setResponse } = await fixture(t),
    bytes = buildingFile().bytes;
  setResponse(() => ({
    ok: true,
    data: {
      status: "200",
      total: bytes.length,
      offset: 0,
      sha256: "a".repeat(64),
      data: bytes.toString("base64"),
    },
  }));
  await assert.rejects(service.readLocal(req, "saved.trb"), /校验失败/);
  await service.saveBackend(req, "saved.trb", bytes);
  calls.length = 0;
  const c = new AbortController();
  c.abort();
  await assert.rejects(
    service.importSaved(req, { file: "saved.trb" }, c.signal),
    (e) => e.name === "AbortError",
  );
  assert.equal(calls.length, 0);
});
test("invalid file names and corrupted backend files retain visible errors", async (t) => {
  for (const name of ["../x.tsb", "x:ads.tsb", "x.exe", "a\\b.trb", "x.tsb\n"])
    assert.throws(() => fileName(name));
  const { service, req } = await fixture(t);
  await mkdir(service.backendDir(req), { recursive: true });
  await writeFile(service.localPath(req, "bad.tsb"), "bad json");
  const r = await service.list(req, "backend");
  assert.equal(r.total, 1);
  assert.match(r.items[0].error, /JSON/);
});

test("backend archives are server scoped and unassigned legacy files remain private", async (t) => {
  const { service, req, calls } = await fixture(t);
  const other = { ...req, headers: { "x-server-id": "two" } };
  const a = buildingFile(2, 3).bytes, b = buildingFile(4, 5).bytes;
  await mkdir(service.dir, { recursive: true });
  await writeFile(path.join(service.dir, "legacy.trb"), a);
  await service.saveBackend(req, "saved.trb", a);
  assert.equal((await service.list(other, "backend")).total, 0);
  await assert.rejects(service.readBackend(other, "saved.trb"), { status: 404 });
  await assert.rejects(service.importSaved(other, { file: "saved.trb" }), { status: 404 });
  assert.equal(calls.length, 0);
  for (const r of [req, other])
    await assert.rejects(service.readBackend(r, "legacy.trb"), { status: 404 });
  assert.equal(await service.saveBackend(other, "saved.trb", b), "saved.trb");
  assert.deepEqual(await service.readBackend(req, "saved.trb"), a);
  assert.deepEqual(await service.readBackend(other, "saved.trb"), b);
  assert.equal((await service.list(req, "backend")).total, 1);
  assert.equal((await service.list(other, "backend")).total, 1);
  assert.deepEqual(await readFile(path.join(service.dir, "legacy.trb")), a);
});
