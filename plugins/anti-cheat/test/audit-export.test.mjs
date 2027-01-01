import test from "node:test";
import assert from "node:assert/strict";
import { Context } from "@deepseek-ai/cordis";
import { businessAuth } from "../../accounts/test/business-auth.mjs";
import { apply } from "../index.js";
import { collectRows, auditFiles, decodeRow } from "../ui/utils/auditPack.js";
import { auditZip } from "../ui/utils/auditZip.js";
import yauzl from "yauzl";

function event(id, kind = "slot", after = 1, before = 0) {
  const stack = (count) => ({ type: 73, prefix: 0, count });
  return decodeRow({
    id,
    player: "敏感玩家",
    account: 100000001,
    session: "SECRETSESSION",
    ms: 1000 + id,
    tick: 1,
    seq: id,
    data: JSON.stringify({
      kind,
      result: kind === "delivery" ? "review" : "verified",
      before: stack(before),
      after: stack(after),
      source: "非允许来源",
      extra: "SECRET",
      slot: 21,
      command: "SECRET",
    }),
  });
}
const first = {
  world: 3,
  server: "SECRET",
  upper: 3,
  start: 1,
  end: 2000,
  total: 3,
  active: true,
  lost: 0,
  rows: [event(3, "delivery")],
};
const page = { ...first, rows: [event(2, "slot", 0, 1), event(1)] };
test("audit export checks cursor consistency and includes zero-net movements without double counting receipts", async () => {
  const batch = await collectRows(
    first,
    async (before) => {
      assert.equal(before, 3);
      return page;
    },
    () => {},
  );
  const files = auditFiles(first, batch);
  assert.doesNotMatch(
    JSON.stringify(files),
    /SECRET|敏感玩家|100000001|非允许来源/,
  );
  const record = JSON.parse(files["cases.jsonl"]);
  assert.deepEqual(record.ids, ["E1", "E2", "E3"]);
  assert.deepEqual(record.flags, ["E3"]);
  assert.equal(record.slotDelta.copper, 0);
  const zip = Buffer.from(await (await auditZip(files)).arrayBuffer());
  const archive = await new Promise((resolve, reject) =>
    yauzl.fromBuffer(zip, { lazyEntries: true }, (err, z) =>
      err ? reject(err) : resolve(z),
    ),
  );
  assert.equal(archive.entryCount, 5);
  archive.close();
});
test("no partial export after server switches, cursor expiry, duplicates or oversized requests", async () => {
  for (const bad of [
    { world: 2 },
    { server: "another" },
    { rows: [] },
    { rows: [event(2), event(2)] },
    { upper: 4 },
  ])
    await assert.rejects(
      collectRows(
        first,
        async () => ({ ...page, ...bad }),
        () => {},
      ),
    );
  await assert.rejects(collectRows({ ...first, total: 25001 }), /25,000/);
});
test("event API only forwards supported parameters to the selected game", async () => {
  const ctx = new Context(),
    routes = new Map(),
    calls = [];
  ctx.auth = businessAuth({
    verifyAuth: () => () => {},
    requireServerManager: () => () => {},
  });
  ctx.webServer = {
    app: {
      get: (url, ...handlers) => routes.set(url, handlers.at(-1)),
      post() {},
    },
  };
  ctx.servers = {
    list: async () => [{ id: "A" }, { id: "B" }],
    getRaw: (id) => ({ id }),
  };
  ctx.tshock = {
    fetchFor: async (...args) => {
      calls.push(args);
      return { ok: true, status: 200, data: { rows: [], total: 0 } };
    },
  };
  await apply(ctx);
  const res = {
    json(body) {
      this.body = body;
    },
  };
  await routes.get("/api/anticheat/events")(
    {
      headers: { "x-server-id": "B" },
      query: { player: "A", size: "100", admin: true, world: "42" },
    },
    res,
  );
  assert.deepEqual(calls, [
    [{ id: "B" }, "/data/anticheat/events", { player: "A", size: "100" }],
  ]);
  assert.equal(res.body.server, "B");
  await routes.get("/api/anticheat/events")({headers:{"x-server-id":"B"},query:{review:"1",world:"0"}},res);
  assert.deepEqual(calls.at(-1),[{id:"B"},"/data/anticheat/events",{review:"1"}]);
});

test("backfilled pre-trigger context sorts by observation time and flags the trigger", () => {
  const trigger = decodeRow({
    ...event(3),
    data: JSON.stringify({
      kind: "slot", result: "verified", trigger: "large_coin", amount: 1000000,
      before: {type: 0, count: 0, prefix: 0}, after: {type: 74, count: 1, prefix: 0},
    }),
  });
  const rows = [event(1), { ...event(2), ms: 999 }, trigger];
  const files = auditFiles(first, { rows, lost: 0, degraded: false });
  const c = JSON.parse(files["cases.jsonl"]);
  assert.deepEqual(c.ids, ["E2", "E1", "E3"]);
  assert.deepEqual(c.flags, ["E3"]);
  assert.equal(trigger.amount, 1000000);
  assert.equal(c.slotDelta.copper, 1020000);
});
