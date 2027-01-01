const revision = new URL(import.meta.url).search;
const { default: contract } = await import("./access.js" + revision);
const { Workflows } = await import("./workflows.js" + revision);
const { Cloud } = await import("./cloud.js" + revision);
import { check, hash } from "./transport.js";
import net from "node:net";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
export const name = "automation";
export const inject = [
  "auth",
  "paths",
  "webServer",
  "plugins",
  "servers",
  "tshock",
];
export async function apply(ctx) {
  const workflows = new Workflows(ctx, ctx.paths.dataOf(name));
  const cloud = workflows.cloud = new Cloud(workflows);
  await fs.mkdir(workflows.dir, { recursive: true, mode: 0o700 });
  const key =
    "tsweb-automation-" + hash(await fs.realpath(workflows.dir)).slice(0, 32);
  const address =
    process.platform === "win32"
      ? "\\\\.\\pipe\\" + key
      : process.platform === "linux"
        ? "\0" + key
        : path.join(os.tmpdir(), key + ".sock");
  const lock = net.createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    lock.once("error", reject);
    lock.listen(address, resolve);
  });
  let timer;
  const deployments = new Set();
  ctx.effect(() => async () => {
    workflows.closed = true;
    workflows.io.closed = true;
    clearInterval(timer);
    await Promise.allSettled(deployments);
    await workflows.queue;
    await Promise.allSettled([...workflows.running.values()]);
    await Promise.allSettled([...cloud.running.values()]);
    await new Promise((resolve) => lock.close(resolve));
  });
  await workflows.init();
  await cloud.init();
  const app = ctx.auth.access.policyApp(ctx.webServer.app, contract, ctx);
  const route = (operationName, operation) => async (req, res) => {
    try {
      const id = req.headers["x-server-id"];
      if (operationName === "cloud" || operationName === "workspace")
        res.setHeader("Cache-Control", "private, no-store");
      check(!workflows.closed, "自动化插件正在重载");
      check(
        typeof id === "string" && workflows.allowed(req.user, id, "automation." + operationName),
        "请选择已授权的服务器",
        403,
      );
      const audit = req.operationAudit
      if (operationName === 'preset') await audit?.watch?.({
        read: () => workflows.presets(req.user, id), saved: result => result.presets,
        describe: () => ({ target: req.body?.name }),
        select: (rows, add) => {
          for (const row of rows) {
            add('notice.' + row.name, row.name + ' · 倒计时秒数', row.notice)
            add('steps.' + row.name, row.name + ' · 动作顺序', row.actions.join('、'))
          }
        }
      })
      if (audit && ['submit', 'restore', 'resume'].includes(operationName)) audit.linked = true
      const result = await operation(req.user, id, req.body || {}, req);
      if (!['workspace', 'preset'].includes(operationName) && audit && !(operationName === 'cloud' && ['status', 'challenge'].includes(req.body?.action))) {
        const task = result?.task || result?.job || result
        const target = operationName === "cloud" ? (req.body?.action === "upload" ? req.body.key : req.body?.action) : task?.id || result?.taskId || req.body?.taskId || req.body?.backupId
        const queued = ['submit', 'restore', 'resume'].includes(operationName) && !['completed','cancelled','restored','failed'].includes(task?.status)
        const note = operationName === 'preview' ? '仅预览，未执行' :
          [queued ? '任务已受理，请核对执行结果' : '已收到操作回执', task?.status,
            task?.backupId && '备份 ' + task.backupId, task?.targets?.length && task.targets.length + ' 台服务器'].filter(Boolean).join(' · ')
        audit.record({ state: queued ? 'pending' : 'event', serverId: id, target, note })
      }
      if (!res.destroyed) res.json(result);
    } catch (e) {
      if (!res.headersSent && !res.destroyed)
        res.status(e.status || 502).json({ error: e.message });
    }
  };
  app.get(
    "/api/automation/workspace",
    route("workspace", (u, id, body, req) => req.query?.job === undefined
      ? workflows.workspace(u, id)
      : workflows.progress(u, id, req.query.job)),
  );
  app.post(
    "/api/automation/cloud",
    route("cloud", async (user, id, body) => {
      const task = cloud.request(user, id, body);
      deployments.add(task);
      try { return await task; } finally { deployments.delete(task); }
    }),
  );
  app.post(
    "/api/automation/storage",
    route("storage", async (user, id, body) => {
      const task = workflows.storage(user, id, body);
      deployments.add(task);
      try {
        return await task;
      } finally {
        deployments.delete(task);
      }
    }),
  );
  app.post(
    "/api/automation/upload",
    route("upload", (u, id, body, req) => workflows.io.upload(id, req)),
  );
  app.post(
    "/api/automation/preview",
    route("preview", (u, id, body) => workflows.preview(u, id, body)),
  );
  app.post(
    "/api/automation/submit",
    route("submit", (u, id, body, req) => workflows.submit(u, id, body, req.operationAudit?.operationId)),
  );
  app.post(
    "/api/automation/cancel",
    route("cancel", (u, id, body) => workflows.control(u, id, body, "cancel")),
  );
  app.post(
    "/api/automation/restore",
    route("restore", (u, id, body, req) => workflows.control(u, id, body, "restore", req.operationAudit?.operationId)),
  );
  app.post(
    "/api/automation/resume",
    route("resume", (u, id, body, req) => workflows.control(u, id, body, "resume", req.operationAudit?.operationId)),
  );
  app.post(
    "/api/automation/preset",
    route("preset", (u, id, body) => workflows.savePreset(u, id, body)),
  );
  timer = setInterval(() => { workflows.tick(); cloud.tick(); }, 1000);
  timer.unref();
}
