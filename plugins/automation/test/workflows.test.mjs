import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import contract from "../access.js";
import { Workflows } from "../workflows.js";
import {
  archiveOperation,
  archiveGroups,
  protectArchives,
} from "../../dimensions/automation-archives.js";

const actor = { username: "operator", sessionVersion: "session" };
async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsweb-automation-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const permissions = new Set(["A", "B"]),
    calls = [];
  const ctx = {
    get: () => undefined,
    auth: {
      authenticateActor: async () => actor,
      access: {
        action: (id) => contract.actions.find(a => a.id === id) || { id, scope: "server" },
        module: id => contract.modules.find(m => m.id === id),
        hasModule: (_, m, id) => permissions.has(id),
        authorizeServer: (u, a, id) => permissions.has(id) &&
          (a.id !== "automation.cloud" || u.usergroup === "superadmin"),
      },
    },
    servers: { getRaw: (id) => ({ id, enabled: true }) },
    plugins: {
      list: async () => [{ name: "base", enabled: true, version: "1" }],
    },
    emit: (name, cb) => cb({ id: "base.world", kind: "world", version: 1 }),
    tshock: {
      fetchFor: async (s) => ({ ok: true, data: { nonce: s.id + "nonce" } }),
    },
  };
  const transport = {
    transfer: async () => {},
    call: async (id, method, body) => {
      calls.push([id, method]);
      if (method === "info") return { facts: { nonce: id + "nonce" } };
      if (method === "preview")
        return {
          old: { worldName: "Old" },
          new: { worldName: "New" },
          counts: {},
          bytes: 20,
          instance: id + "nonce",
        };
      return {};
    },
  };
  const make = async () => {
    const w = new Workflows(ctx, dir);
    await w.init();
    w.io = transport;
    return w;
  };
  const w = await make();
  const create = async (input = {}, options = {}) => {
    const p = await w.preview(actor, "A", {
      kind: "reset",
      peers: ["B"],
      notice: 0,
      sha: "abc",
      ...options,
    });
    const j = await w.submit(actor, "A", { token: p.token, ...input });
    assert.equal((await w.submit(actor, "A", { token: p.token })).id, j.id);
    return w.jobs.get(j.id);
  };
  const tick = async (w) => {
    w.tick();
    await Promise.all(w.running.values());
  };
  return { w, make, calls, permissions, transport, create, tick };
}
test("workspace separates the active world's R2 policy from per-task upload receipts", async t => {
  const { w, permissions } = await setup(t);
  w.ctx.servers.list = async () => [{ id: "A" }, { id: "B" }, { id: "C" }];
  w.io.call = async (id) => {
    if (id === "B") throw Error("维护中");
    return { facts: { worldName: "原图", nonce: "123" } };
  };
  w.cloud = { view(id) {
    assert.ok(permissions.has(id));
    return { configured: true, automatic: true, resetOnly: true, bucket: "private", account: "private-account",
      tail: "xxxx", jobs: [{key: "job-1", status: "uploading", percent: 25, error: "details"}] };
  } };
  const admin = await w.workspace({ ...actor, usergroup: "superadmin" }, "A");
  assert.equal(admin.servers.length, 2);
  assert.equal(admin.servers[0].worldName, "原图");
  assert.deepEqual(admin.servers[0].cloud, {
    configured: true, automatic: true, resetOnly: true, bucket: "private",
    jobs: [{ key: "job-1", status: "uploading", percent: 25 }],
  });
  assert.equal(admin.servers[1].online, false);
  assert.equal(admin.servers[1].cloud.resetOnly, true);
  assert.equal(admin.servers[1].cloud.jobs, undefined);
  const restricted = await w.workspace({ ...actor, usergroup: "admin" }, "A");
  assert.ok(restricted.servers.every(s => s.cloud?.resetOnly && !s.cloud.bucket));
  assert.deepEqual(restricted.servers[0].cloud.jobs, []);
});
test("all backups precede wipes, all verifications precede admission", async (t) => {
  const { w, calls, create, tick } = await setup(t),
    job = await create();
  await tick(w);
  assert.equal(job.status, "completed");
  assert.deepEqual(calls.map((x) => x[1]).slice(-10), [
    "reserve",
    "reserve",
    "backup",
    "backup",
    "apply",
    "apply",
    "verify",
    "verify",
    "open",
    "open",
  ]);
});
test("revocation after the first reservation prevents a second lock and shutdown", async t => {
  const { w, create, tick, calls, transport, permissions } = await setup(t);
  const job = await create();
  const call = transport.call;
  transport.call = async (id, method, body) => {
    const reply = await call(id, method, body);
    if (method === "reserve" && id === "A") permissions.delete("B");
    return reply;
  };
  await tick(w);
  assert.equal(job.status, "held");
  assert.deepEqual(job.reserved, ["A"]);
  assert.equal(job.reserving, null);
  assert.deepEqual(calls.filter(([, m]) => ["reserve", "backup"].includes(m)), [["A", "reserve"]]);
});

test("a lost grant on any member blocks the shared archive transaction", async t => {
  const { w, create, tick, transport, permissions } = await setup(t);
  const archives = [];
  const dim = {
    automationGroup: () => "g",
    automationGroups: () => ["g"],
    automationArchive: async step => archives.push(step),
  };
  w.ctx.get = key => key === "dimensionAccounts" ? dim : undefined;
  const call = transport.call;
  transport.call = async (id, method, body) => {
    const reply = await call(id, method, body);
    if (method === "info") reply.facts.shared = true;
    if (method === "preview") reply.old.shared = true;
    if (method === "backup" && id === "B") permissions.delete("A");
    return reply;
  };
  const job = await create();
  await tick(w);
  assert.equal(job.status, "held");
  assert.deepEqual(archives, []);
});

test("an autonomous machine that already reopened is reconciled even if the actor expired", async t => {
  const { w, create, tick, transport, calls, make } = await setup(t);
  const call = transport.call;
  transport.call = async (id, method, body) => {
    const reply = await call(id, method, body);
    if (method === "preview") reply.protocol = 2;
    if (method === "backup") {
      w.ctx.auth.authenticateActor = async () => { throw Error("expired"); };
      return { files: 1, manifest: "receipt" };
    }
    return reply;
  };
  const job = await create({}, { peers: [] });
  await tick(w);
  assert.equal(job.status, "completed");
  assert.ok(job.completedAt);
  // Reload the last durable state before verify/open acknowledgements.
  await w.persist(job, {
    status: "running", decision: null, completedAt: null,
    receipts: { "backup/A": job.receipts["backup/A"] },
  });
  const restart = await make();
  await tick(restart);
  assert.equal(restart.jobs.get(job.id).status, "completed");
  assert.deepEqual(calls.filter(([, m]) => ["backup", "apply", "verify", "open"].includes(m))
    .map(([, m]) => m), ["backup", "verify", "open", "verify", "open"]);
});

test("resume reauthenticates the new operator before replacing a held task's audit and actor", async t => {
  const { w, create } = await setup(t);
  w.ctx.emit = (_, add) => {
    add({ id: "base.world", kind: "world" });
    add({ id: "base.characters", access: "base.get.base.players.clearcharacter" });
  };
  const job = await create({}, { actions: ["base.characters"] });
  await w.persist(job, { status: "held", error: "paused", controlAuditId: "old" });
  const before = structuredClone(job);
  const incoming = { username: "other", sessionVersion: "new" };
  w.ctx.auth.authenticateActor = async candidate => {
    assert.equal(candidate.username, incoming.username);
    assert.equal(candidate.sessionVersion, incoming.sessionVersion);
    return { ...incoming, canClear: false };
  };
  w.ctx.auth.access.authorizeServer = (user, action) =>
    action.id !== "base.get.base.players.clearcharacter" || user.canClear;
  await assert.rejects(w.control(incoming, "A", { id: job.id }, "resume", "new"), { status: 403 });
  assert.deepEqual(job, before);
  assert.equal(w.controlling.size, 0);
});

test("an expired identity cannot initiate recovery but restored worlds still reopen after reload", async t => {
  const { w, create, make, tick, calls } = await setup(t);
  const job = await create();
  await w.persist(job, { status: "held", reserved: ["A", "B"], error: "paused" });
  w.ctx.auth.authenticateActor = async () => { throw Error("expired"); };
  const before = structuredClone(job);
  await assert.rejects(w.control(actor, "A", { id: job.id }, "restore"), /expired/);
  assert.deepEqual(job, before);
  await w.persist(job, {
    status: "recovering", rollback: true,
    receipts: { "restore/A": { phase: "restored-closed" }, "restore/B": { phase: "restored-closed" } },
  });
  calls.length = 0;
  const restart = await make();
  await tick(restart);
  assert.equal(restart.jobs.get(job.id).status, "restored");
  assert.deepEqual(calls, [["A", "reopen"], ["B", "reopen"]]);
});

test("a lost final acknowledgement never authorizes rollback and resumes without repeating a wipe", async (t) => {
  const { w, make, transport, create, tick, calls } = await setup(t),
    job = await create();
  const call = transport.call;
  let lost = true;
  transport.call = async (id, m, b) => {
    const r = await call(id, m, b);
    if (id === "B" && m === "open" && lost) {
      lost = false;
      throw Error("connection closed");
    }
    return r;
  };
  await tick(w);
  assert.equal(job.status, "held");
  assert.equal(job.decision, "open");
  const next = await make();
  await assert.rejects(next.control(actor, "A", { id: job.id }, "restore"));
  await next.control(actor, "A", { id: job.id }, "resume");
  await tick(next);
  assert.equal(next.jobs.get(job.id).status, "completed");
  assert.equal(calls.filter((c) => c[1] === "apply").length, 2);
});
test("failed verification holds both worlds and coordinated recovery verifies both before reopening", async (t) => {
  const { w, create, tick, calls, transport } = await setup(t),
    job = await create(),
    call = transport.call;
  transport.call = async (id, m, b) => {
    if (id === "B" && m === "verify") throw Error("map not ready");
    return call(id, m, b);
  };
  await tick(w);
  assert.equal(job.status, "held");
  assert.ok(!calls.some((c) => c[1] === "open"));
  await w.control(actor, "A", { id: job.id }, "restore");
  await tick(w);
  assert.equal(job.status, "restored");
  assert.deepEqual(
    calls.slice(-4).map((c) => c[1]),
    ["restore", "restore", "reopen", "reopen"],
  );
});
test("scheduled work survives reload, checks grants again and expires missed bookings", async (t) => {
  const { w, create, tick, make, permissions, calls } = await setup(t),
    job = await create({ due: Date.now() + 60000 });
  await tick(w);
  assert.equal(job.status, "scheduled");
  const next = await make(),
    restored = next.jobs.get(job.id);
  permissions.delete("B");
  await next.persist(restored, { due: Date.now() });
  await tick(next);
  assert.equal(restored.status, "failed");
  assert.ok(!calls.some((c) => c[1] === "reserve"));
  await next.persist(restored, {
    status: "scheduled",
    due: Date.now() - 120000,
  });
  await tick(next);
  assert.equal(restored.status, "expired");
});
test("a delayed restart before maintenance must release reservations instead of wiping late", async t => {
  const { w, make, create, tick, calls, transport } = await setup(t);
  const job = await create();
  const call = transport.call;
  transport.call = async (id, method, body) => {
    const reply = await call(id, method, body);
    return method === "ownership" ? { active: job.id } : reply;
  };
  await w.persist(job, { status:"running", due:Date.now()-120000, reserved:["A"], reserving:"B" });
  const restart = await make();
  await tick(restart);
  assert.equal(restart.jobs.get(job.id).status, "expired");
  assert.deepEqual(calls.filter(([, method]) => method === "abort").map(([id]) => id), ["A","B"]);
  assert(!calls.some(([,method]) => ["backup","apply","open"].includes(method)));
});
test("late recovery reconciles a dispatched shutdown but never starts a reserved server", async t => {
  const { w, make, create, tick, calls, transport } = await setup(t);
  const job = await create();
  const call = transport.call;
  let phase = "reserved";
  transport.call = async (id, method, body) => {
    const reply = await call(id, method, body);
    return method === "status" ? {phase} : reply;
  };
  await w.persist(job,{ status:"running", due:Date.now()-120000, maintenanceStarted:true, reserved:["A","B"] });
  const restart = await make();
  await tick(restart);
  assert.equal(restart.jobs.get(job.id).status,"expired");
  assert(!calls.some(([,method])=>method==="backup"));
  await w.init();
  const inFlight = await create();
  phase = "backed";
  await w.persist(inFlight,{status:"running", due:Date.now()-120000, maintenanceStarted:true, reserved:["A","B"]});
  const next = await make();
  await tick(next);
  assert.equal(next.jobs.get(inFlight.id).status,"completed");
});
test("shared archive restoration touches only the selected group, locks survive serialization", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsweb-archive-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const run = (fn) => fn(),
    config = {
      identity: { enabled: true },
      targets: [
        { id: "a", enabled: true, serverId: "A", archiveGroupId: "g" },
        { id: "b", enabled: true, serverId: "B", archiveGroupId: "g" },
      ],
    };
  assert.throws(() => archiveGroups(config, ["A"]));
  const original = [
    { groupId: "g", data: { hp: 40 } },
    { groupId: "other", data: { hp: 80 } },
  ];
  const center = {
    file: path.join(dir, "accounts.json"),
    sessions: new Map(),
    serial: run,
    state: { archiveRows: original },
    async commit(next, owner) {
      protectArchives(this.state, next, owner);
      this.state = JSON.parse(JSON.stringify(next));
    },
  };
  const c = { center, service: { serial: run, state: { config } } },
    plan = {
      id: "10000000-0000-4000-8000-000000000001",
      ids: ["A", "B"],
      groups: ["g"],
    };
  await archiveOperation(c, "backup", plan);
  await assert.rejects(center.commit({ ...center.state, archiveRows: [] }));
  await archiveOperation(c, "apply", plan);
  assert.equal(center.state.archiveRows.length, 1);
  await archiveOperation(c, "restore", plan);
  await archiveOperation(c, "release", plan);
  assert.deepEqual(
    center.state.archiveRows.find((r) => r.groupId === "g"),
    original[0],
  );
  assert.equal(center.state.archiveRows.length, 2);
});
test("explicit verification failure can trigger a preauthorized restore", async (t) => {
  const { w, create, transport, tick } = await setup(t),
    job = await create({}, { autoRestore: true });
  const call = transport.call;
  transport.call = async (id, m, b) => {
    if (m === "verify")
      throw Object.assign(Error("world mismatch"), {
        verificationFailed: true,
      });
    return call(id, m, b);
  };
  await tick(w);
  assert.equal(job.status, "recovering");
  await tick(w);
  assert.equal(job.status, "restored");
});

test("recovery pauses before the next server if the operator loses access", async (t) => {
  const { w, create, transport, tick, permissions, calls } = await setup(t);
  const job = await create({}, { autoRestore: true });
  const call = transport.call;
  transport.call = async (id, method, body) => {
    if (method === "verify") throw Object.assign(Error("world mismatch"), { verificationFailed: true });
    const result = await call(id, method, body);
    if (id === "A" && method === "restore") permissions.delete("B");
    return result;
  };
  await tick(w);
  await tick(w);
  assert.equal(job.status, "held");
  assert.deepEqual(calls.filter(([, method]) => method === "restore"), [["A", "restore"]]);
  assert.ok(!calls.some(([, method]) => method === "reopen"));
});

test("backup locations require an authorized superadmin, a matching instance and a current plugin", async t => {
  const { w, transport, calls } = await setup(t);
  const admin = { ...actor, usergroup:"superadmin" };
  await assert.rejects(w.storage(actor,"A",{action:"inspect"}),/超级管理员/);
  await assert.rejects(w.storage(admin,"other",{action:"inspect"}),/超级管理员/);
  await assert.rejects(w.storage(admin,"A",{action:"restore"}),/无效/);
  assert.equal(calls.length,0);
  await assert.rejects(w.storage(admin,"A",{action:"inspect"}),/更新游戏服/);
  transport.call = async () => ({backupApi:1, facts:{nonce:"wrong"}});
  await assert.rejects(w.storage(admin,"A",{action:"inspect"}),/不匹配/);
});

test("storage changes invalidate existing plans, scheduled work prevents migration", async t => {
  const { w, transport, create } = await setup(t);
  const admin = { ...actor, usergroup:"superadmin" };
  const call=transport.call;
  transport.call = async (id,m,b) => m==="info" ? {backupApi:1, ...await call(id,m,b)} : call(id,m,b);
  const plan=await w.preview(actor,"A",{kind:"backup",peers:["B"]});
  await w.storage(admin,"B",{action:"save"});
  await assert.rejects(w.submit(actor,"A",{token:plan.token}),/预检已过期/);
  await create();
  await assert.rejects(w.storage(admin,"B",{action:"save", migrate:true}),/取消预约/);
});

test("retention runs only after the whole group opens and never reverts the decision", async t => {
  const { w, transport, create, tick, calls } = await setup(t);
  const job=await create();
  job.targets[0].storage={keep:1};
  const call=transport.call;
  transport.call = async (id,m,b) => {
    if (m==="prune") {
      assert.equal(calls.filter(row=>row[1]==="open").length,2);
      throw Error("retention skipped");
    }
    return call(id,m,b);
  };
  await tick(w);
  assert.equal(job.status,"completed");
  assert.ok(job.history.some(h=>h.step.includes("retention skipped")));
});


test("partial retention marks only the removed server and keeps the cleanup warning", async t => {
  const { w, create, tick, transport } = await setup(t);
  const previous = await create();
  await tick(w);
  const next = await create();
  next.targets[0].storage = { keep: 1 };
  const call = transport.call;
  transport.call = async (id, method, body) =>
    method === "prune"
      ? { removed: [previous.id], warning: "剩余副本待核对" }
      : call(id, method, body);
  await tick(w);
  assert.equal(next.status, "completed");
  assert.deepEqual(w.summary(previous).targets.map(target => !!target.removed), [true, false]);
  assert.ok(next.history.some(entry => entry.step.includes("剩余副本待核对")));
});

test("only a confirmed single-server copy may be deleted; invalidate rollback previews", async (t) => {
  const { w, transport, create, tick } = await setup(t);
  const joint = await create();
  await tick(w);
  const single = await create({}, { peers: [] });
  await tick(w);
  const plan = await w.preview({ ...actor, usergroup: "superadmin" }, "A", {
    kind: "rollback",
    prior: single.id,
  });
  const admin = { ...actor, usergroup: "superadmin" };
  const remove = (key, confirm = key) =>
    w.storage(admin, "A", { action: "delete", key, confirm });
  let deletes = 0;
  transport.call = async (id, m, b) => {
    if (m === "info")
      return { backupApi: 1, version: "1.3.0", facts: { nonce: "Anonce" } };
    if (b.action === "list")
      return { items: [{ key: joint.id }, { key: single.id }] };
    deletes++;
    return { removed: true };
  };
  const list = await w.storage(admin, "A", { action: "list" });
  assert.equal(list.items[0].members, 2);
  assert.equal(list.items[1].restorable, true);
  await assert.rejects(remove(joint.id), /联合备份/);
  await assert.rejects(remove(single.id, "bad"), /确认无效/);
  assert.equal(deletes, 0);
  await remove(single.id);
  assert.deepEqual(single.removed, ["A"]);
  assert.equal(w.previews.has(plan.token), false);
});

test("reconcile lost manual deletion receipts only for absent single-server backups", async (t) => {
  const {w, transport, create, tick, make} = await setup(t);
  const joint = await create();
  await tick(w);
  const single = await create({}, {peers: []});
  await tick(w);
  const visible = await create({}, {peers: []});
  await tick(w);
  const admin = {...actor, usergroup: "superadmin"};
  transport.call = async (id, method) => method === "info"
    ? {backupApi: 1, version: "1.3.0", facts:{nonce:"Anonce"}}
    : {items: [{key: visible.id}], deleted: [single.id, joint.id, visible.id]};
  const list = await w.storage(admin, "A", {action:"list"});
  assert.ok(!("deleted" in list));
  const restarted=await make();
  assert.deepEqual(restarted.jobs.get(single.id).removed, ["A"]);
  assert.ok(!restarted.jobs.get(joint.id).removed?.length);
  assert.ok(!restarted.jobs.get(visible.id).removed?.length);
});

test("scheduled jobs recheck the world and follow a new game session without replaying paths", async t => {
  const { w, transport, tick, create } = await setup(t);
  const call=transport.call;
  let changed=false, running=false, replaced=false;
  transport.call=async (id,m,b)=>{
    const reply=await call(id,m,b);
    if(m==="info" && running) reply.facts.nonce=id+"new";
    if(m==="preview"){
      reply.protocol=2;
      reply.storage={revision:"v1"};
      if(running) reply.instance=id+"new";
      if(changed) reply.old.worldName="another";
    }
    if(m==="reserve")replaced=b.instance===id+"new";
    return reply;
  };
  const first=await create();
  running=true;
  w.ctx.tshock.fetchFor=async s=>({ok:true,data:{nonce:s.id+"new"}});
  await tick(w);
  assert.equal(first.status,"completed");
  assert.equal(replaced,true);
  running=false;
  w.ctx.tshock.fetchFor=async s=>({ok:true,data:{nonce:s.id+"nonce"}});
  const second=await create();
  changed=running=true;
  await tick(w);
  assert.equal(second.status,"failed");
  assert.match(second.error,/世界/);
  assert.deepEqual(second.reserved,[]);
});

test("a reloaded automation reports a terminal transition once without replaying a step", async t => {
  const { w, create, make } = await setup(t)
  const job = await create({ due: Date.now() + 60000 })
  await w.persist(w.jobs.get(job.id), { auditId: "audit-test" })
  const next = await make(), restored = next.jobs.get(job.id), events = []
  next.ctx.get = key => key === "operationAudit" ? { record: e => events.push(e) } : null
  await next.persist(restored, { status: "cancelled" })
  await next.persist(restored, { status: "cancelled" })
  assert.equal(events.length, 1)
  assert.equal(events[0].operationId, "audit-test")
  assert.equal(events[0].state, "confirmed")
  assert.equal(events[0].target, job.id)
  assert.equal(events[0].changes[0].after, "已取消")
})
