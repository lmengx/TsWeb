import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";

export const fail = (message, status = 409) =>
  Object.assign(new Error(message), { status });
export const check = (condition, message, status) => {
  if (!condition) throw fail(message, status);
};
export const hash = (value) => createHash("sha256").update(value).digest("hex");
export async function save(pathname, value) {
  const temp = pathname + "." + randomUUID() + ".tmp";
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(value));
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fs.rename(temp, pathname);
  } finally {
    await fs.rm(temp, { force: true });
  }
}
export class Transport {
  constructor(dir, ctx) {
    this.dir = dir;
    this.ctx = ctx;
    this.closed = false;
  }
  artifact(serverId, sha) {
    check(/^[a-f0-9]{64}$/.test(sha), "世界摘要无效", 400);
    return path.join(this.dir, hash(serverId) + "-" + sha + ".wld");
  }
  async upload(serverId, req) {
    const temp = path.join(this.dir, randomUUID() + ".upload");
    const sum = createHash("sha256");
    let bytes = 0;
    const handle = await fs.open(temp, "wx", 0o600);
    try {
      await pipeline(
        req,
        new Transform({
          transform(chunk, encoding, done) {
            bytes += chunk.length;
            if (bytes > 256 * 1024 ** 2)
              return done(fail("世界文件超过 256 MiB", 413));
            sum.update(chunk);
            done(null, chunk);
          },
        }),
        handle.createWriteStream(),
      );
      check(bytes >= 32, "世界文件过小");
      const sha = sum.digest("hex");
      await fs.rename(temp, this.artifact(serverId, sha));
      return { sha, bytes };
    } finally {
      await handle.close();
      await fs.rm(temp, { force: true });
    }
  }
  folderRecord(serverId) {
    return path.join(this.dir, "folder-" + hash(serverId) + ".json");
  }
  async folderHint(serverId) {
    try {
      const { folder } = JSON.parse(
        await fs.readFile(this.folderRecord(serverId), "utf8"),
      );
      check(
        typeof folder === "string" && folder.length > 0,
        "备份目录记录无效",
      );
      return folder;
    } catch (e) {
      if (e.code === "ENOENT") return undefined;
      throw e;
    }
  }
  async request(serverId, method, body, timeoutMs) {
    const raw = this.ctx.servers.getRaw(serverId);
    check(raw && raw.enabled !== false, "目标服已停用");
    const folderHint = ["storage", "reserve", "preview", "cloud"].includes(method)
      ? await this.folderHint(serverId)
      : undefined;
    let response;
    try {
      response = await this.ctx.tshock.postFor(
        raw,
        "/data/automation/v2",
        { ...body, method, serverId, folderHint },
        { encoding: "json", timeoutMs },
      );
    } catch {
      throw Object.assign(fail("游戏服务暂不可用"), { transient: true });
    }
    const { data, ok } = response;
    if (!ok || data?.protocol !== 2) {
      const status = Number(data?.status || response.status);
      if ([401, 403].includes(status)) throw fail("请检查游戏端 REST 管理权限");
      throw Object.assign(fail("等待游戏服加载开档插件"), { transient: true });
    }
    if (data.problem) throw fail(data.problem);
    check(
      data.serverId === serverId &&
        data.method === method &&
        data.operation === (body.id || ""),
      "游戏服回执与请求不匹配",
    );
    const result = JSON.parse(data.payload);
    // The only path kept by the control plane is the verified backup location.
    // A different Windows profile can rediscover the catalogue on that volume.
    const folder =
      method === "preview"
        ? result.storage?.folder
        : method === "storage" &&
            (body.action === "save" ||
              (body.action === "list" && result.initialized))
          ? result.folder
          : undefined;
    if (folder && folder !== folderHint)
      await save(this.folderRecord(serverId), { folder });
    return result;
  }
  async call(serverId, method, body = {}) {
    if (method === "preview") {
      // A freshly started receiver loads business plugins after Automation.
      // Retry only its explicit "waiting" receipt, never an ambiguous failure.
      for (let attempts = 0; ; attempts++) {
        const result = await this.request(serverId, method, body, 900000);
        if (!result.waitingFor) return result;
        check(
          !this.closed && attempts < 30,
          "游戏插件尚未加载 · " + result.waitingFor,
        );
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    const offline = ["backup", "apply", "restore"].includes(method);
    if (!offline)
      return this.request(
        serverId,
        method,
        body,
        method === "info"
          ? 4500
          : method === "storage" || method === "reserve"
            ? 900000
            : 30000,
      );
    // While TShock is down there is no HTTP endpoint. Poll its durable
    // receipt after restart instead of treating a lost HTTP response as failure.
    const end = Date.now() + 900000;
    let dispatch = true;
    while (!this.closed && Date.now() < end) {
      let row;
      try {
        row = await this.request(
          serverId,
          dispatch ? method : "status",
          body,
          90000,
        );
        dispatch = false;
      } catch (e) {
        if (!e.transient) throw e;
        dispatch = false;
      }
      if (row) {
        const phase = row.phase;
        if (
          method === "restore" &&
          ["restored-closed", "restored"].includes(phase)
        )
          return row;
        if (
          phase === "fault" ||
          ["restored-closed", "restored"].includes(phase)
        ) {
          throw Object.assign(fail(row.error || "游戏服核验失败"), {
            verificationFailed: true,
            localRestore: phase === "restored",
          });
        }
        if (
          method === "backup" &&
          ["backed", "verified", "open"].includes(phase)
        ) {
          check(row.backup?.files > 0 && row.backup.manifest, "缺少备份回执");
          return row.backup;
        }
        if (method === "apply" && ["verified", "open"].includes(phase))
          return row;
        dispatch =
          phase === "reserved" ||
          phase === "backed" ||
          (method === "restore" && phase === "verified");
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw fail("等待游戏服重启超时，请检查控制台后继续任务");
  }
  async transfer(sourceId, serverId, sha) {
    const file = this.artifact(sourceId, sha);
    const { size } = await fs.stat(file);
    let offset = 0;
    for await (const chunk of createReadStream(file, {
      highWaterMark: 40 * 1024,
    })) {
      const result = await this.call(serverId, "upload", {
        sha,
        offset,
        size,
        data: chunk.toString("base64"),
      });
      if (result.complete) return;
      offset += chunk.length;
    }
    throw fail("执行器未确认完整上传");
  }
}
