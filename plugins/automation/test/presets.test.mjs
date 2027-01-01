import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Workflows } from "../workflows.js";

const operator = { username: "operator" };
const mapOnly = { name: "保留进度", actions: [], notice: 30 };
const standard = {
  name: "开荒",
  actions: ["base.characters", "house.clear", "anti-cheat.logs"],
  notice: 60,
};

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsweb-presets-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const plugins = ["base", "house", "anti-cheat"].map(name => ({ name, enabled: true, version: "1" }));
  const permissions = new Set(["base.get.base.players.clearcharacter", "house.settings", "anti-cheat.get.anticheat.logs"]);
  const ctx = {
    servers: { getRaw: id => ({ id, enabled: true }), list: async () => [] },
    plugins: { list: async () => plugins },
    auth: {
      access: {
        action: id => ({ id, scope: "server" }),
        module: id => ({ id }),
        hasModule: () => true,
        authorizeServer: (user, action, id) => action.id.startsWith("automation.") ||
          (user.username === operator.username && id === "A" && permissions.has(action.id)),
      },
    },
    emit(event, add) {
      assert.equal(event, "automation/actions");
      add({ id: "base.world", kind: "world" });
      add({ id: "base.characters", access: "base.get.base.players.clearcharacter" });
      add({ id: "house.clear", access: "house.settings" });
      add({ id: "anti-cheat.logs", access: "anti-cheat.get.anticheat.logs" });
    },
  };
  const restart = async () => {
    const w = new Workflows(ctx, dir);
    await w.init();
    return w;
  };
  return { w: await restart(), restart, permissions, plugins };
}

test("saving a map-only preset retains an empty cleaning list and creates no preview or job", async t => {
  const { w, restart } = await setup(t);
  const result = await w.savePreset(operator, "A", {
    ...mapOnly, sha: "map", peers: ["B"], autoRestore: true, due: Date.now(), kind: "reset",
  });
  assert.deepEqual(result.presets, [mapOnly]);
  assert.equal(w.previews.size, 0);
  assert.equal(w.jobs.size, 0);
  assert.equal(w.running.size, 0);
  const next = await restart();
  assert.equal(next.jobs.size, 0);
  assert.deepEqual((await next.workspace(operator, "A")).presets, [mapOnly]);
});

test("a trimmed name updates just one preset and repeated actions retain their first position", async t => {
  const { w } = await setup(t);
  await w.savePreset(operator, "A", mapOnly);
  await w.savePreset(operator, "A", { ...mapOnly, name: standard.name });
  const result = await w.savePreset(operator, "A", {
    name: "  " + standard.name + "  ",
    actions: [...standard.actions, "house.clear", "base.characters"],
    notice: standard.notice,
  });
  assert.deepEqual(result.presets, [mapOnly, standard]);
  assert.deepEqual(await w.presets(operator, "A"), result.presets);
});

test("presets persist separately for each account and server, including deletion", async t => {
  const { w, restart } = await setup(t);
  const other = { username: "second" };
  const sameName = { ...standard, name: mapOnly.name };
  await w.savePreset(operator, "A", sameName);
  await w.savePreset(other, "A", mapOnly);
  await w.savePreset(operator, "B", { ...mapOnly, notice: 0 });
  const next = await restart();
  assert.deepEqual(await next.presets(operator, "A"), [sameName]);
  assert.deepEqual(await next.presets(other, "B"), []);
  const removed = await next.savePreset(operator, "A", { name: mapOnly.name, remove: true });
  assert.deepEqual(removed.presets, []);
  assert.deepEqual(await next.presets(operator, "A"), []);
  assert.deepEqual(await next.presets(other, "A"), [mapOnly]);
  assert.deepEqual(await next.presets(operator, "B"), [{ ...mapOnly, notice: 0 }]);
});

test("missing, disabled or unauthorized actions cannot silently replace a saved preset", async t => {
  const { w, plugins, permissions } = await setup(t);
  const save = (user = operator, id = "A", preset = standard) => w.savePreset(user, id, preset);
  await save();
  await assert.rejects(save({ username: "other" }), /动作不可用/);
  await assert.rejects(save(operator, "B"), /动作不可用/);
  await assert.rejects(save(operator, "A", { ...standard, actions: ["unknown.action"] }), /动作不可用/);
  permissions.delete("house.settings");
  await assert.rejects(save(), /动作不可用/);
  permissions.add("house.settings");
  plugins.find(p => p.name === "anti-cheat").enabled = false;
  await assert.rejects(save(), /动作不可用/);
  const workspace = await w.workspace(operator, "A");
  assert.ok(!workspace.actions.some(a => a.id === "anti-cheat.logs"));
  assert.deepEqual(workspace.presets, [standard]);
  await w.savePreset(operator, "A", { name: standard.name, remove: true });
  assert.deepEqual(await w.presets(operator, "A"), []);
});

test("preset names and broadcast delays are validated before an overwrite", async t => {
  const { w } = await setup(t);
  const save = patch => w.savePreset(operator, "A", { ...mapOnly, ...patch });
  await save({});
  for (const name of ["   ", "界".repeat(41)]) {
    await assert.rejects(save({ name }), /方案名/);
  }
  for (const notice of [-1, 1.5, 1801, "60", null]) {
    await assert.rejects(save({ notice }), /倒计时/);
  }
  await assert.rejects(save({ actions: null }), /动作不可用/);
  assert.deepEqual(await w.presets(operator, "A"), [mapOnly]);
  await save({ name: "界".repeat(40), notice: 1800 });
  assert.equal((await w.presets(operator, "A")).length, 2);
});

test("twenty custom presets still allow updating or freeing an existing slot", async t => {
  const { w } = await setup(t);
  const save = n => w.savePreset(operator, "A", { ...mapOnly, name: String(n) });
  await Promise.all(Array.from({ length: 20 }, (_, i) => save(i)));
  await assert.rejects(save(20), /方案超限/);
  const updated = await w.savePreset(operator, "A", { ...standard, name: "0" });
  assert.equal(updated.presets.length, 20);
  assert.deepEqual(updated.presets.find(p => p.name === "0").actions, standard.actions);
  await w.savePreset(operator, "A", { name: "0", remove: true });
  assert.equal((await save(20)).presets.length, 20);
});
