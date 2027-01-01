import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { check, fail, hash, save } from "./transport.js";
const { Bucket } = await import("./r2.js" + new URL(import.meta.url).search);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const active = (job) => ["queued", "packing", "uploading"].includes(job.status);
const hidden = (value) => value.slice(-4);
const automaticCandidate = (row, job) =>
  row.automatic && job.status === "completed" &&
  (!row.resetOnly || job.kind === "reset") && job.completedAt >= row.since &&
  job.targets.some(t => t.id === row.id) && !job.removed?.includes(row.id);

export class Cloud {
  constructor(
    workflows,
    keyDir = path.join(os.homedir(), ".tsweb", "keys"),
    bucketOf = (cfg) => new Bucket(cfg),
  ) {
    this.w = workflows;
    this.keyDir = keyDir;
    this.bucketOf = bucketOf;
    this.entries = new Map();
    this.running = new Map();
    this.lock = new Set();
    this.challenges = new Map();
  }
  file(id) {
    return path.join(this.w.dir, "cloud-" + hash(id) + ".json");
  }
  async init() {
    for (const file of await fs.readdir(this.w.dir)) {
      if (!/^cloud-[0-9a-f]{64}\.json$/.test(file)) continue;
      try {
        const row = JSON.parse(await fs.readFile(path.join(this.w.dir, file), "utf8"));
        check(path.basename(this.file(row.id)) === file && Array.isArray(row.jobs), "异地备份记录损坏");
        for (const job of row.jobs)
          if (active(job)) {
            check(uuid.test(job.run) && uuid.test(job.key), "异地备份任务损坏");
            Object.assign(job, { status: "queued", percent: 0 });
            delete job.error;
          }
        this.entries.set(row.id, row);
      } catch {
        console.warn("[automation] 异地备份配置读取失败，已暂停该配置，不影响本地备份", file);
      }
    }
  }
  async key(create) {
    const file = path.join(
      this.keyDir,
      "automation-" + hash(await fs.realpath(this.w.dir)).slice(0, 32) + ".key",
    );
    if (create) {
      await fs.mkdir(this.keyDir, { recursive: true, mode: 0o700 });
      try {
        await fs.writeFile(file, randomBytes(32), { flag: "wx", mode: 0o600 });
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
    }
    return fs.readFile(file);
  }
  async seal(id, config) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", await this.key(true), iv);
    cipher.setAAD(Buffer.from(id));
    const body = Buffer.concat([cipher.update(JSON.stringify(config)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
  }
  async open(row) {
    try {
      const box = Buffer.from(row.box, "base64");
      const cipher = createDecipheriv("aes-256-gcm", await this.key(false), box.subarray(0, 12));
      cipher.setAAD(Buffer.from(row.id));
      cipher.setAuthTag(box.subarray(12, 28));
      return JSON.parse(Buffer.concat([cipher.update(box.subarray(28)), cipher.final()]));
    } catch {
      throw fail("无法解密 R2 配置，请重新填写密钥");
    }
  }
  view(id, task) {
    const row = this.entries.get(id);
    if (!row) return { configured: false, jobs: [] };
    const { account, bucket, tail, automatic, jobs } = row;
    // A specific task may be outside the history page, or waiting behind
    // another transfer before its own queue entry is written.
    if (task) {
      const receipt = jobs.find(j => j.key === task.id);
      const progress = receipt ? { status: receipt.status, percent: receipt.percent }
        : automaticCandidate(row, task) ? { status: "queued", percent: 0 } : null;
      return { jobs: progress ? [{ key: task.id, ...progress }] : [] };
    }
    return {
      configured: true,
      account,
      bucket,
      tail,
      automatic,
      resetOnly: row.resetOnly === true,
      jobs: jobs.slice(0, 50).map(({ run, ...job }) => job),
    };
  }
  async request(user, id, input) {
    check(this.w.allowed(user, id, "automation.cloud"), "无权配置本服异地备份", 403);
    const { action, keyId, encryptedKeys } = input;
    const actor = JSON.stringify([id, user.username]);
    if (action === "challenge") {
      const key = this.w.ctx.auth.generateServerKeyPair();
      this.challenges.set(actor, key.keyId);
      return key;
    }
    check(!input.accessKeyId && !input.secretAccessKey, "请刷新页面后加密提交密钥", 400);
    if (keyId || encryptedKeys) {
      check(["test", "save"].includes(action) && typeof keyId === "string" &&
        this.challenges.get(actor) === keyId && typeof encryptedKeys === "string" &&
        encryptedKeys.length <= 512, "密钥验证已失效，请重试", 400);
      this.challenges.delete(actor);
      try {
        const [accessKeyId, secretAccessKey] = JSON.parse(this.w.ctx.auth.decryptPassword(keyId, encryptedKeys));
        if (!accessKeyId || !secretAccessKey) throw Error();
        input = { ...input, accessKeyId, secretAccessKey };
      } catch {
        throw fail("密钥验证已失效，请重试", 400);
      }
    }
    return this.command(user, id, input);
  }
  async command(user, id, input) {
    check(this.w.allowed(user, id, "automation.cloud"), "无权配置本服异地备份", 403);
    const { action } = input;
    if (action === "upload")
      check(user.usergroup === "superadmin" && this.w.allowed(user, id, "automation.storage"),
        "仅超级管理员可上传历史备份", 403);
    if (action === "status") return this.view(id);
    check(!this.lock.has(id) && !this.running.has(id), "正在处理异地备份，请稍后再试");
    this.lock.add(id);
    try {
      const row = this.entries.get(id);
      if (action === "clear") {
        check(!row?.jobs.some(active), "请等待上传队列结束");
        await fs.rm(this.file(id), { force: true });
        this.entries.delete(id);
      } else if (action === "upload") {
        check(row && typeof input.key === "string" && uuid.test(input.key), "请先设置 R2 并选择备份");
        await this.enqueue(row, input.key);
      } else {
        check(["test", "save"].includes(action), "无效的异地备份操作", 400);
        check(!row?.jobs.some(active), "请等待上传队列结束");
        const { account, bucket, accessKeyId, secretAccessKey } = input;
        let config;
        if (row && !accessKeyId && !secretAccessKey) {
          check(row.account === account && row.bucket === bucket, "更换存储位置时请重新填写密钥");
          config = await this.open(row);
        } else {
          check(
            [account, bucket, accessKeyId, secretAccessKey].every(
              (v) => typeof v === "string" && v.trim(),
            ),
            "请填写完整的 R2 配置",
            400,
          );
          config = { account, bucket, accessKeyId, secretAccessKey };
        }
        await this.bucketOf(config).test();
        if (action === "save") {
          const same = row?.account === account && row?.bucket === bucket;
          const next = {
            id,
            account,
            bucket,
            tail: hidden(config.accessKeyId),
            box: await this.seal(id, config),
            automatic: input.automatic === true,
            resetOnly: input.resetOnly === true,
            since: same && row.automatic && !!row.resetOnly === !!input.resetOnly ? row.since : Date.now(),
            jobs: same ? row.jobs : [],
          };
          await save(this.file(id), next);
          this.entries.set(id, next);
        }
      }
      return this.view(id);
    } finally {
      this.lock.delete(id);
    }
  }
  async enqueue(row, key) {
    const old = row.jobs.find((j) => j.key === key);
    if (old && active(old)) return;
    const job = { key, run: randomUUID(), status: "queued", percent: 0, updated: Date.now() };
    const jobs = [job, ...row.jobs.filter((j) => j.key !== key)];
    await save(this.file(row.id), { ...row, jobs });
    row.jobs = jobs;
  }
  tick() {
    if (this.w.closed) return;
    for (const [id, row] of this.entries) {
      if (this.lock.has(id) || this.running.has(id) || this.w.storageBusy.has(id)) continue;
      const task = row.jobs.find((j) => j.status === "queued");
      const next = !task && row.automatic && [...this.w.jobs.values()].find(
        j => automaticCandidate(row, j) && !row.jobs.some(k => k.key === j.id),
      );
      if (!task && !next) continue;
      if (
        [...this.w.jobs.values()].some(
          (j) =>
            // Due jobs own their targets even while awaiting authorization
            // or preflight. A paused maintenance can still hold a game gate.
            (["running", "opening", "recovering", "reopening", "held"].includes(j.status) ||
              (j.status === "scheduled" && j.due <= Date.now())) &&
            j.targets.some((t) => t.id === id),
        )
      )
        continue;
      const run = task ? this.transfer(row, task) : this.enqueue(row, next.id);
      this.running.set(
        id,
        run
          .catch(() => console.warn("[automation] 异地备份记录写入失败"))
          .finally(() => this.running.delete(id)),
      );
    }
  }
  async transfer(row, job) {
    const { id } = row,
      { run } = job;
    const call = (action, extra) => this.w.io.call(id, "cloud", { action, run, ...extra });
    const poll = async (action, extra) => {
      const end = Date.now() + 3600000;
      check(!this.w.closed, "面板正在重载");
      let result = await call(action, extra);
      while (result.pending) {
        check(!this.w.closed && Date.now() < end, "等待游戏机超时");
        await delay(action === "start" ? 1000 : 400);
        result = await call("status");
      }
      return result;
    };
    try {
      job.status = "packing";
      const bucket = this.bucketOf(await this.open(row));
      const server = await this.w.io.call(id, "info");
      check(server.cloudApi === 1, "请更新游戏服 Automation.dll 至 2.1.0 或更高版本");
      await this.w.bind(id, server.facts?.nonce);
      // On panel restart only reclaim our own in-flight game session.
      await call("close");
      const info = await poll("start", { key: job.key });
      job.status = "uploading";
      job.bytes = info.bytes;
      await bucket.upload({
        id,
        name: this.w.ctx.servers.getRaw(id)?.name,
        key: job.key,
        info,
        part: async (number, url, count) => {
          job.percent = Math.floor(((number - 1) * 100) / count);
          return poll("part", { number, url });
        },
      });
      Object.assign(job, { status: "done", percent: 100, sha256: info.sha256 });
    } catch (e) {
      job.status = this.w.closed ? "queued" : "failed";
      job.error =
        e.status && !/https?:|X-Amz-|Authorization/i.test(e.message)
          ? e.message
          : "传输中断，请检查连接与磁盘后重试";
    } finally {
      if (!this.w.closed) await call("close").catch(() => {});
      job.updated = Date.now();
      await save(this.file(id), row);
    }
  }
}
