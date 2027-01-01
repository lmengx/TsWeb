import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { effectScope } from "vue";
import { useJobProgress } from "../ui/use-job-progress.js";

function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const calls = [];
  const request = url => new Promise((resolve, reject) => calls.push({ url, resolve, reject }));
  const scope = effectScope();
  const progress = scope.run(() => useJobProgress(request));
  t.after(() => {
    scope.stop();
    t.mock.timers.reset();
  });
  return { ...progress, calls, scope };
}

test("打开时立即呈现提交回执，并按任务 ID 获取执行与 R2 进度", async t => {
  const { job, upload, open, calls } = setup(t);
  const submitted = { id: "job/a+b", status: "scheduled" };
  const initial = { status: "queued", percent: 0 };
  assert.equal(job.value, null);
  open(submitted, initial);
  assert.deepEqual(job.value, submitted);
  assert.deepEqual(upload.value, initial);
  assert.deepEqual(calls.map(c => c.url), ["workspace?job=job%2Fa%2Bb"]);
  const reply = {
    job: { id: submitted.id, status: "completed", step: "已完成" },
    upload: { status: "uploading", percent: 46 },
  };
  calls[0].resolve(reply);
  await flush();
  assert.deepEqual(job.value, reply.job);
  assert.deepEqual(upload.value, reply.upload);
  t.mock.timers.tick(30_000);
  assert.ok(calls.length > 1, "本地任务结束后仍需跟踪正在上传的备份");
  calls.at(-1).resolve({ job: reply.job, upload: { status: "done", percent: 100 } });
  await flush();
  assert.equal(upload.value.status, "done");
  const finished = calls.length;
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, finished);
});

test("切换任务后忽略上一单的迟到响应，关闭后不再轮询", async t => {
  const { job, upload, syncError, open, close, calls } = setup(t);
  open({ id: "A" });
  open({ id: "B", status: "running" });
  assert.equal(calls[1].url, "workspace?job=B");
  calls[0].resolve({ job: { id: "A", status: "failed" }, upload: { status: "failed" } });
  await flush();
  assert.deepEqual(job.value, { id: "B", status: "running" });
  assert.ok(!upload.value);
  assert.ok(!syncError.value);
  close();
  calls[1].resolve({ job: { id: "B", status: "running" }, upload: null });
  await flush();
  t.mock.timers.tick(60_000);
  assert.equal(job.value, null);
  assert.equal(calls.length, 2);
});

test("重新打开同一任务时，旧请求失败不会污染当前进度", async t => {
  const { job, syncError, open, close, calls } = setup(t);
  open({ id: "A" });
  close();
  open({ id: "A", status: "running" });
  calls[0].reject(new Error("旧请求已过期"));
  await flush();
  assert.ok(!syncError.value);
  assert.equal(job.value.status, "running");
});

test("短暂断线保留最后一份回执，重试成功后恢复实时显示", async t => {
  const { job, upload, syncError, open, calls } = setup(t);
  open({ id: "A" });
  const latest = { id: "A", status: "running", step: "维护前广播" };
  calls[0].resolve({ job: latest, upload: null });
  await flush();
  t.mock.timers.tick(30_000);
  assert.ok(calls.length > 1);
  calls.at(-1).reject(new Error("网络暂不可用"));
  await flush();
  assert.ok(syncError.value);
  assert.deepEqual(job.value, latest);
  const before = calls.length;
  t.mock.timers.tick(30_000);
  assert.ok(calls.length > before);
  calls.at(-1).resolve({ job: { id: "A", status: "completed" }, upload: { status: "queued" } });
  await flush();
  assert.ok(!syncError.value);
  assert.equal(job.value.status, "completed");
  assert.equal(upload.value.status, "queued");
});

test("查看权限撤销后清除上一份任务详情和 R2 回执，停止轮询", async t => {
  const { job, upload, syncError, open, calls } = setup(t);
  open({ id: "A" });
  calls[0].resolve({
    job: { id: "A", status: "completed", targets: [{ id: "A", world: "旧地图" }] },
    upload: { status: "uploading", percent: 60 },
  });
  await flush();
  assert.equal(job.value.targets[0].world, "旧地图");
  assert.equal(upload.value.percent, 60);
  t.mock.timers.tick(5_000);
  calls.at(-1).reject(Object.assign(new Error("访问被拒绝"), { status: 403 }));
  await flush();
  assert.deepEqual(job.value, { id: "A" });
  assert.equal(upload.value, null);
  assert.match(syncError.value, /权限/);
  const denied = calls.length;
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, denied);
});

test("卸载后尚未完成的请求无法重新启动轮询", async t => {
  const { scope, open, calls } = setup(t);
  open({ id: "A" });
  scope.stop();
  calls[0].resolve({ job: { id: "A", status: "running" }, upload: null });
  await flush();
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, 1);
});
