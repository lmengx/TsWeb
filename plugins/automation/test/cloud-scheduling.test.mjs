import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { effectScope } from "vue";
import { Workflows } from "../workflows.js";
import { Cloud } from "../cloud.js";
import { useJobProgress } from "../ui/use-job-progress.js";

function setup() {
  const w = new Workflows({}, "");
  const cloud = w.cloud = new Cloud(w);
  const row = { id: "B", automatic: true, since: 1, resetOnly: true,
    jobs: [{ key: "previous", status: "queued", percent: 0 }] };
  cloud.entries.set(row.id, row);
  const calls = [];
  w.authorize = w.bind = async () => {};
  w.mayAccessJob = () => true;
  w.persist = async (job, patch) => Object.assign(job, patch, { updated: Date.now() });
  w.io = { call: async (id, method) => {
    calls.push([id, method]);
    if (method === "info") return { facts: { nonce: id } };
    return {};
  } };
  const job = {
    id: "joint", kind: "reset", actor: { username: "operator" },
    due: Date.now(), updated: Date.now(), status: "scheduled", step: "等待执行",
    targets: ["A", "B"].map(id => ({ id, instance: id, protocol: 2, old: {}, new: {}, actions: [] })),
    receipts: {}, reserved: [], history: [], groups: [],
  };
  w.jobs.set(job.id, job);
  const tick = async () => {
    w.tick();
    cloud.tick();
    await Promise.all(w.running.values());
  };
  return { w, cloud, row, calls, job, tick };
}

test("未来预约允许上传，到点后全组等待正在上传的成员，上传结束再进入维护", async () => {
  const { w, cloud, calls, job, tick } = setup();
  const finished = Promise.withResolvers();
  cloud.transfer = async (_, entry) => {
    entry.status = "uploading";
    await finished.promise;
    entry.status = "done";
  };
  job.due = Date.now() + 3600000;
  await tick();
  assert.ok(cloud.running.has("B"));
  job.due = Date.now();
  const updated = job.updated;
  await tick();
  assert.deepEqual(calls, []);
  assert.equal(job.status, "scheduled");
  assert.equal(job.updated, updated);
  assert.match(w.summary(job).step, /等待异地备份/);
  finished.resolve();
  await cloud.running.get("B");
  await tick();
  assert.equal(job.status, "completed");
  assert.deepEqual(calls.filter(([, m]) => m === "reserve"), [["A", "reserve"], ["B", "reserve"]]);
});

test("上传超过维护窗口只使预约过期，不停服也不延后执行", async () => {
  const { cloud, calls, job, tick } = setup();
  cloud.running.set("B", Promise.resolve());
  job.due -= 61000;
  await tick();
  assert.equal(job.status, "expired");
  assert.match(job.step, /异地备份/);
  cloud.running.clear();
  cloud.transfer = async () => {};
  await tick();
  assert.deepEqual(calls, []);
});

test("重载后的上传队列让已到期的任务先完成，含预检与暂停阶段，其他服不受影响", async () => {
  const { w, cloud, row, job, tick } = setup();
  const started = [];
  cloud.transfer = async ({ id }, entry) => { started.push(id); entry.status = "done"; };
  cloud.entries.set("C", { id: "C", jobs: [{ key: "other", status: "queued" }] });
  job.status = "held";
  cloud.tick();
  await Promise.all(cloud.running.values());
  assert.deepEqual(started, ["C"]);
  job.status = "scheduled";
  const authorized = Promise.withResolvers();
  w.authorize = () => authorized.promise;
  const pending = tick();
  assert.equal(job.status, "scheduled");
  assert.equal(row.jobs[0].status, "queued");
  assert.ok(!cloud.running.has("B"));
  authorized.resolve();
  await pending;
  assert.equal(job.status, "completed");
  cloud.tick();
  await Promise.all(cloud.running.values());
  assert.deepEqual(started, ["C", "B"]);
});

test("只给符合自动上传范围的任务展示等待状态，历史超过 50 条也能按任务查回执", () => {
  const { w, cloud, row, job } = setup();
  const progress = () => w.progress({}, "B", job.id).upload;
  Object.assign(job, { status: "completed", completedAt: Date.now() });
  assert.deepEqual(progress(), { status: "queued", percent: 0 });
  assert.equal(w.progress({}, "A", job.id).upload, null);
  for (const patch of [{ kind: "backup" }, { removed: ["B"] }, { completedAt: 0 }, { status: "restored" }]) {
    const saved = { ...job };
    Object.assign(job, patch);
    assert.equal(progress(), null);
    delete job.removed;
    Object.assign(job, saved);
  }
  row.automatic = false;
  assert.equal(progress(), null);
  row.jobs = Array.from({ length: 50 }, (_, i) => ({ key: String(i), status: "done" }));
  row.jobs.push({ key: job.id, status: "failed", percent: 44, error: "private" });
  assert.equal(cloud.view("B").jobs.length, 50);
  assert.deepEqual(progress(), { status: "failed", percent: 44 });
});

test("进度窗口跟踪尚未生成回执的自动上传超过 15 次，拿到最终回执才停止", async t => {
  const { w, job, row } = setup();
  Object.assign(job, { status: "completed", completedAt: Date.now() });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const scope = effectScope();
  t.after(() => { scope.stop(); t.mock.timers.reset(); });
  let calls = 0;
  const progress = scope.run(() => useJobProgress(async () => {
    calls++;
    return w.progress({}, "B", job.id);
  }));
  progress.open(w.summary(job));
  await flush();
  for (let i = 0; i < 20; i++) {
    t.mock.timers.tick(5000);
    await flush();
  }
  assert.ok(calls > 15);
  assert.equal(progress.upload.value.status, "queued");
  row.jobs.push({ key: job.id, status: "done", percent: 100 });
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(progress.upload.value.status, "done");
  const count = calls;
  t.mock.timers.tick(60000);
  assert.equal(calls, count);
});
