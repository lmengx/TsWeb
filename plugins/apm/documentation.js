import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { error, REPOSITORY } from "./catalog.js";

const external = new Set(["FishShop", "PlayerManager", "WorldModify"]);
const limit = 256 * 1024;

export function sourceFor(name) {
  if (
    typeof name !== "string" ||
    !/^[\p{L}\p{N}_][\p{L}\p{N}._+-]{0,199}$/u.test(name)
  )
    throw error(404, "此插件暂无可识别的文档路径");
  const folder = encodeURIComponent(name);
  const repo = external.has(name)
    ? "UnrealMultiple/TShock" + folder
    : REPOSITORY;
  const file = external.has(name)
    ? "README.md"
    : "src/" + folder + "/README.md";
  return {
    raw: "https://raw.githubusercontent.com/" + repo + "/master/" + file,
    url: "https://github.com/" + repo + "/blob/master/" + file,
  };
}

export class Documentation {
  constructor(directory, fetcher = fetch) {
    this.directory = directory;
    this.fetcher = fetcher;
    this.pending = new Map();
    this.controller = new AbortController();
  }
  dispose() {
    this.controller.abort();
  }
  get(name, plugins) {
    if (!plugins.some((row) => row.assemblyName === name))
      throw error(404, "插件不在 APM 清单中");
    const source = sourceFor(name);
    if (!this.pending.has(name)) {
      this.pending.set(
        name,
        this.read(name, source).finally(() => this.pending.delete(name)),
      );
    }
    return this.pending.get(name);
  }
  async read(name, { raw, url }) {
    const key = createHash("sha256").update(raw).digest("hex");
    const file = path.join(this.directory, key + ".md");
    const base = { assemblyName: name, url };
    let cached;
    try {
      const info = await fs.stat(file);
      if (info.size > 0 && info.size <= limit) {
        cached = {
          ...base,
          markdown: await fs.readFile(file, "utf8"),
          fetchedAt: info.mtimeMs,
        };
        if (Date.now() - info.mtimeMs < 86400000) return cached;
      }
    } catch {
      /* Cache misses do not prevent online reading. */
    }
    const signal = AbortSignal.any([
      this.controller.signal,
      AbortSignal.timeout(12000),
    ]);
    let doc;
    try {
      const response = await this.fetcher(raw, { redirect: "error", signal });
      if (!response.ok) {
        await response.body?.cancel();
        throw error(502, "文档下载失败（HTTP " + response.status + "）");
      }
      if (Number(response.headers.get("content-length")) > limit) {
        await response.body?.cancel();
        throw error(413, "文档超出大小限制");
      }
      if (/^text\/html\b/i.test(response.headers.get("content-type") || "")) {
        await response.body?.cancel();
        throw error(502, "上游返回了网页，未取得 Markdown 文档");
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > limit) throw error(413, "文档超出大小限制");
        chunks.push(chunk);
      }
      const markdown = Buffer.concat(chunks)
        .toString("utf8")
        .replace(/^\uFEFF/, "");
      if (
        !markdown.trim() ||
        markdown.includes("\0") ||
        /^\s*<(?:!doctype\s+html|html\b)/i.test(markdown)
      )
        throw error(502, "文档内容无效");
      doc = { ...base, markdown, fetchedAt: Date.now() };
    } catch (e) {
      this.controller.signal.throwIfAborted();
      if (cached) return { ...cached, stale: true };
      return {
        ...base,
        unavailable: e.status ? e.message : "暂时无法连接 GitHub",
      };
    }
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      await fs.mkdir(this.directory, { recursive: true });
      await fs.writeFile(temp, doc.markdown);
      await fs.rename(temp, file);
    } catch {
      await fs.rm(temp, { force: true }).catch(() => {});
      doc.uncached = true;
    }
    return doc;
  }
}
