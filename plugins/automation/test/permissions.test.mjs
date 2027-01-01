import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AccessControl } from "../../accounts/access-control.js";
import contract from "../access.js";
import { Workflows } from "../workflows.js";
import { Cloud } from "../cloud.js";
import { apply } from "../index.js";

const denied = { status: 403 };
const admin = (...permissions) => ({
  username: "admin", usergroup: "admin", globalPermissions: permissions,
});
const sub = serverPermissions => ({ username: "member", usergroup: "subadmin", serverPermissions });
const superadmin = { username: "root", usergroup: "superadmin" };
const ids = ["A", "B", "C"];
const accessFor = () => new AccessControl({
  canAccessServer: (_, id) => ids.includes(id),
  serverExists: id => ids.includes(id),
});
async function setup(t, user = superadmin) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "automation-access-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const access = accessFor();
  const app = access.policyApp({ get() {}, post() {} }, contract);
  for (const a of contract.actions) app[a.method.toLowerCase()](a.path, () => {});
  const calls = [];
  const ctx = {
    get: () => undefined,
    auth: { access, authenticateActor: async () => user },
    servers: {
      getRaw: id => ids.includes(id) && { id, enabled: true },
      list: async () => ids.map(id => ({ id })),
    },
    plugins: { list: async () => [{ name: "base", enabled: true, version: "1" }] },
    tshock: { fetchFor: async s => ({ ok: true, data: { nonce: s.id } }) },
    emit(name, add) {
      add({ id: "base.world", kind: "world" });
      add({ id: "base.characters", access: "base.get.base.players.clearcharacter" });
    },
  };
  const w = new Workflows(ctx, dir);
  await w.init();
  w.io = {
    transfer: async (...args) => calls.push(["transfer", ...args]),
    async call(id, method) {
      calls.push([method, id]);
      if (method === "info") return { facts: { nonce: id, worldName: "old" } };
      if (method === "preview") return {
        instance: id, bytes: 15, old: { worldName: "old" }, new: { worldName: "new" },
        storage: { folder: "private-folder", keep: 2, free: 1000 },
      };
      return {};
    },
  };
  w.cloud = new Cloud(w, path.join(dir, "keys"), () => ({ test: async () => {} }));
  return { access, w, calls, ctx };
}

test("admin grants are explicit, independent and global; legacy grants exclude local and R2 management", async t => {
  const { w, access } = await setup(t);
  const none = { reset: false, backup: false, cloud: false, storage: false };
  assert.deepEqual(w.permissions(admin(), "A"), none);
  for (const [suffix, field] of [["r2", "cloud"], ["reset", "reset"], ["backup", "backup"]]) {
    const value = "automation." + suffix;
    const grants = access.validateGrants({ globalPermissions: [value] }, "admin");
    const operator = admin(...grants.globalPermissions);
    assert.equal(access.context(operator, "B").features["automation:" + suffix], true);
    for (const id of ids) assert.deepEqual(w.permissions(operator, id), { ...none, [field]: true });
    assert.throws(() => access.validateGrants(grants, "subadmin"), /绑定/);
  }
  assert.deepEqual(w.permissions(admin("automation.manage"), "B"), { ...none, reset: true, backup: true });
  assert.deepEqual(w.permissions(superadmin, "A"), { reset: true, backup: true, cloud: true, storage: true });
  assert.throws(() => access.validateGrants({ globalPermissions: ["automation.local"] }, "admin"));
  await assert.rejects(w.workspace(admin(), "A"), denied);
});

test("a subadmin granted different functions on A and B cannot combine the two servers", async t => {
  const user = sub({ A: ["automation.reset"], B: ["automation.backup"] });
  const { w, access, calls } = await setup(t, user);
  assert.equal(access.context(user, "C").features["automation:reset"], true);
  assert.equal(w.allowed(user, "B", "automation.upload"), false);
  assert.equal(w.allowed(user, "A", "automation.upload"), true);
  await assert.rejects(w.preview(user, "B", { kind: "reset" }), denied);
  await assert.rejects(w.preview(user, "A", { kind: "backup" }), denied);
  await assert.rejects(w.preview(user, "B", { kind: "backup", peers: ["A"] }), denied);
  await assert.rejects(w.preview(user, "A", { kind: "reset", peers: ["B"] }), denied);
  await assert.rejects(w.preview(user, "A", { kind: "reset", actions: ["base.characters"] }), denied);
  await assert.rejects(w.preview(user, "A", { kind: "rollback" }), denied);
  await assert.rejects(w.storage(user, "A", { action: "list" }), denied);
  await assert.rejects(w.savePreset(user, "B", { name: "test", actions: [], notice: 10 }), denied);
  await assert.rejects(w.workspace(user, "C"), denied);
  assert.deepEqual(calls, []);
  const first = await w.preview(user, "A", { kind: "reset", sha: "sample" });
  assert.equal(first.targets[0].storage.folder, undefined);
  const backup = await w.preview(user, "B", { kind: "backup", actions: ["base.characters"], sha: "other" });
  assert.deepEqual(w.previews.get(backup.token).targets[0].actions, []);
  assert.equal(w.previews.get(backup.token).sha, "");
  assert.equal(calls.filter(c => c[0] === "transfer").length, 1);
  const view = await w.workspace(user, "B");
  assert.deepEqual(view.servers.map(s => s.id), ["A", "B"]);
  assert.ok(view.permissions.backup && !view.permissions.reset && !view.canConnect);
  assert.deepEqual(view.actions, []);
  assert.deepEqual(view.presets, []);
});

test("cloud configuration can be delegated without task, library or historical upload access", async t => {
  const { w, calls } = await setup(t);
  const user = sub({ A: ["automation.r2"], B: ["automation.reset"] });
  const cloud = w.cloud;
  const cfg = { account: "id", bucket: "private-bucket", accessKeyId: "demo-access", secretAccessKey: "demo-secret" };
  await cloud.command(user, "A", { action: "save", ...cfg, resetOnly: true, automatic: true });
  const result = await cloud.request(user, "A", { action: "status" });
  assert.equal(result.bucket, cfg.bucket);
  assert.equal(result.tail, "cess");
  assert.ok(!JSON.stringify(result).includes(cfg.secretAccessKey));
  await assert.rejects(cloud.request(user, "A", { action: "upload", key: "snapshot" }), denied);
  await assert.rejects(w.storage(user, "A", { action: "list" }), denied);
  await assert.rejects(cloud.request(user, "B", { action: "status" }), denied);
  await assert.rejects(cloud.request(user, "B", { action: "challenge" }), denied);
  await assert.rejects(w.preview(user, "A", { kind: "backup" }), denied);
  await assert.rejects(w.preview(user, "A", { kind: "reset" }), denied);
  const view = await w.workspace(sub({ A: ["automation.r2"] }), "A");
  assert.equal(view.permissions.cloud, true);
  assert.deepEqual(view.jobs, []);
  assert.deepEqual(calls, []);
  await cloud.request(user, "A", { action: "clear" });
  assert.equal(cloud.view("A").configured, false);
});

test("task type and every target are rechecked on submission, retry, polling, control and scheduled execution", async t => {
  const user = sub({ A: ["automation.reset"], B: ["automation.reset"] });
  const { w, calls } = await setup(t, user);
  const plan = await w.preview(user, "A", { kind: "reset", peers: ["B"], sha: "demo" });
  const token = plan.token;
  user.serverPermissions.B = ["automation.backup"];
  await assert.rejects(w.submit(user, "A", { token, kind: "backup" }), denied);
  user.serverPermissions.B = ["automation.reset"];
  const job = await w.submit(user, "A", { token });
  w.cloud.view = () => ({ bucket: "private-bucket", configured: true, automatic: true,
    jobs: [{ key: token, status: "uploading", percent: 13, error: "private" }, { key:"unrelated" }] });
  calls.length = 0;
  assert.deepEqual(w.progress(user, "A", token).upload, { status: "uploading", percent: 13 });
  assert.equal(w.progress(user, "B", token).job.id, job.id);
  assert.throws(() => w.progress(superadmin, "C", token), denied);
  assert.throws(() => w.progress(user, "A", "unknown"), denied);
  assert.deepEqual(calls, []);
  const view = await w.workspace(user, "A");
  assert.equal(view.jobs.length, 1);
  assert.equal(view.servers[0].cloud.jobs.length, 1);
  assert.ok(!JSON.stringify(view).includes("private"));
  user.serverPermissions.B = ["automation.backup"];
  assert.throws(() => w.progress(user, "A", token), denied);
  await assert.rejects(w.submit(user, "A", { token }), denied);
  for (const op of ["cancel", "resume", "restore"])
    await assert.rejects(w.control(user, "A", { id: token }, op), denied);
  assert.deepEqual((await w.workspace(user, "A")).jobs, []);
  calls.length = 0;
  w.tick();
  await Promise.all(w.running.values());
  assert.equal(w.jobs.get(token).status, "failed");
  assert.ok(!calls.some(c => c[0] === "reserve"));
});

test("the mounted workspace progress query is scoped, private and does not query the game server", async t => {
  const { w, ctx } = await setup(t);
  const plan = await w.preview(superadmin, "A", { kind: "backup" });
  await w.submit(superadmin, "A", { token: plan.token, due: Date.now() + 60000 });
  const finalizers = [];
  const handlers = new Map();
  const register = (url, gate, handle) => handlers.set(url, { gate, handle });
  const auth = accessFor();
  auth.auth.authenticateToken = async () => sub({ A: ["automation.backup"], B: ["automation.r2"] });
  t.after(async () => {
    for (const dispose of finalizers.reverse()) await dispose();
  });
  await apply({
    ...ctx,
    auth: { ...ctx.auth, access: auth },
    servers: { ...ctx.servers, list: async () => assert.fail("progress must not scan the workspace") },
    paths: { dataOf: () => w.dir },
    webServer: { app: { get: register, post: register } },
    effect: fn => finalizers.push(fn()),
  });
  const { gate, handle } = handlers.get("/api/automation/workspace");
  const read = async (id, job) => {
    const req = { headers: { "x-server-id": id }, query: { job } };
    const res = {
      code: 200,
      setHeader(k, v) { this[k] = v; },
      status(code) { this.code = code; return this; },
      json(body) { this.body = body; },
    };
    let allowed = false;
    await gate(req, res, () => { allowed = true; });
    if (allowed) await handle(req, res);
    return res;
  };
  const result = await read("A", plan.token);
  assert.equal(result.code, 200);
  assert.equal(result["Cache-Control"], "private, no-store");
  assert.equal(result.body.job.id, plan.token);
  assert.equal(result.body.upload, null);
  assert.equal((await read("A", "")).code, 403);
  assert.equal((await read("B", plan.token)).code, 403);
  assert.equal((await read("C", plan.token)).code, 403);
});
