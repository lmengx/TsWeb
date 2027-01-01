import test from "node:test";
import assert from "node:assert/strict";
import { Context } from "@deepseek-ai/cordis";
import { businessAuth } from "../../accounts/test/business-auth.mjs";
import { apply } from "../index.js";

test("只读查询使用所选服和对应的检测类型，不透传种子和命令", async () => {
  const ctx = new Context(),
    routes = new Map(),
    calls = [];
  ctx.auth = businessAuth({
    verifyAuth: () => (_req, _res, next) => next(),
    requireServerManager: () => (_req, _res, next) => next(),
  });
  ctx.webServer = {
    app: {
      post() {},
      get: (url, ...handlers) => routes.set(url, handlers.at(-1)),
    },
  };
  ctx.servers = {
    list: async () => [{ id: "game" }],
    getRaw: () => ({ id: "game" }),
  };
  const row = { stage: "猪龙鱼公爵", id: 410, target: 22, reason: "掉落互换" };
  let data = {
    status: "200",
    report: {
      enabled: true,
      traits: ["颠倒世界"],
      seed: "private",
      rows: [{ ...row, command: "private" }, null],
    },
  };
  ctx.tshock = {
    fetchFor: async (server, path, query) => {
      calls.push([server.id, path, query]);
      return { ok: true, status: 200, data };
    },
  };
  await apply(ctx);
  const read = async (kind) => {
    const res = {
      status() {
        return this;
      },
      json(body) {
        this.body = body;
      },
    };
    await routes.get("/api/anticheat/" + kind + "-config")(
      {
        headers: { "x-server-id": "game" },
        query: { seedRules: "1", kind: "ignored" },
      },
      res,
    );
    return res.body;
  };
  assert.deepEqual((await read("proj")).report, {
    enabled: true,
    traits: ["颠倒世界"],
    rows: [row],
  });
  data.report.rows = [];
  data.report.unlocked = [{ ...row, command: "private" }, null, { ...row, id: -1 }];
  assert.deepEqual((await read("item")).report, {
    enabled: true, traits: ["颠倒世界"], rows: [], unlocked: [row],
  });
  data = { status: "200", loading: true };
  assert.equal((await read("item")).loading, true);
  assert.deepEqual(
    calls,
    ["proj", "item", "item"].map((kind) => [
      "game",
      "/data/anticheat/seed-rules",
      { kind },
    ]),
  );
  data = { status: "200" };
  assert.equal((await read("item")).report, null);
});
