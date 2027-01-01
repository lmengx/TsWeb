import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Transport } from "../transport.js";

async function fixture(t, respond) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "automation-v2-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const ctx = {
    servers: { getRaw: (id) => ({ id }) },
    tshock: {
      async postFor(raw, route, body, opts) {
        assert.equal(route, "/data/automation/v2");
        assert.equal(opts.encoding, "json");
        assert.equal(raw.id, body.serverId);
        const data = await respond(body);
        return {
          ok: true,
          data: {
            protocol: 2,
            serverId: raw.id,
            method: body.method,
            operation: body.id || "",
            ...data,
          },
        };
      },
    },
  };
  return new Transport(dir, ctx);
}
const payload = (value) => ({ payload: JSON.stringify(value) });

test("only an established backup path survives a new game instance", async (t) => {
  const seen = [];
  const io = await fixture(t, (request) => {
    seen.push(request.folderHint);
    return payload({
      folder: "D:\\backups",
      world: "D:\\season-one\\world.wld",
      pid: 123,
    });
  });
  await io.call("A", "storage", { action: "list" });
  await io.call("A", "storage", { action: "save" });
  await io.call("A", "preview", {});
  await io.call("B", "preview", {});
  assert.deepEqual(seen, [undefined, undefined, "D:\\backups", undefined]);
  assert.deepEqual(JSON.parse(await fs.readFile(io.folderRecord("A"))), {
    folder: "D:\\backups",
  });
});

test("a lost shutdown acknowledgement only triggers status polling", async (t) => {
  const methods = [];
  const io = await fixture(t, ({ method }) => {
    methods.push(method);
    if (method === "backup") throw Error("server closed socket");
    return payload({ phase: "open", backup: { files: 20, manifest: "test" } });
  });
  assert.equal((await io.call("A", "backup", { id: "job" })).files, 20);
  assert.deepEqual(methods, ["backup", "status"]);
});
test("preflight waits for delayed hot-loading of selected providers", async (t) => {
  let n = 0;
  const io = await fixture(t, () =>
    payload(n++ ? { instance: "new" } : { waitingFor: "House" }),
  );
  assert.equal((await io.call("A", "preview")).instance, "new");
  assert.equal(n, 2);
});
test("reject another server, another job and an unverified snapshot", async (t) => {
  for (const response of [
    { serverId: "B" },
    { operation: "other" },
    { method: "apply" },
  ]) {
    const io = await fixture(t, () => ({
      ...response,
      ...payload({ phase: "open" }),
    }));
    await assert.rejects(io.call("A", "backup", { id: "one" }), /不匹配/);
  }
  const io = await fixture(t, () =>
    payload({ phase: "open", backup: { files: 123 } }),
  );
  await assert.rejects(io.call("A", "backup", { id: "one" }), /备份回执/);
});
test("world uploads stay below TShock REST limit and check completion", async (t) => {
  const chunks = [];
  const io = await fixture(t, (r) => {
    assert.ok(Buffer.byteLength(JSON.stringify(r)) < 60 * 1024);
    chunks.push(r.offset);
    return payload({
      complete: r.offset + Buffer.from(r.data, "base64").length === r.size,
    });
  });
  const sha = "a".repeat(64);
  await fs.writeFile(io.artifact("A", sha), Buffer.alloc(100000));
  await io.transfer("A", "B", sha);
  assert.deepEqual(chunks, [0, 40960, 81920]);
});
