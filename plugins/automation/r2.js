import { AwsClient } from "./aws4fetch.js";
import { check, fail, hash } from "./transport.js";
import { randomUUID } from "node:crypto";

const multipartSize = 16 * 1024 ** 2;
const encode = (value) => Buffer.from([...String(value)].slice(0, 100).join("")).toString("base64url");
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Only report well-known transport codes, never a request, its signed URL or raw stack.
const failures = new Map([
  ["ENOTFOUND", "无法解析 R2 域名"],
  ["EAI_AGAIN", "R2 域名解析暂时失败"],
  ["ECONNREFUSED", "R2 拒绝连接"],
  ["ECONNRESET", "与 R2 的连接被重置"],
  ["ENETUNREACH", "没有可用的 R2 网络路由"],
  ["EHOSTUNREACH", "无法访问 R2 主机"],
  ["ETIMEDOUT", "R2 连接超时"],
  ["TimeoutError", "R2 请求超时"],
  ["UND_ERR_CONNECT_TIMEOUT", "R2 连接超时"],
  ["UND_ERR_SOCKET", "与 R2 的连接中断"],
  ["ERR_TLS_CERT_ALTNAME_INVALID", "R2 证书域名不符"],
  ["CERT_HAS_EXPIRED", "R2 证书已过期，请检查系统时间"],
  ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "无法验证 R2 证书"],
  ["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "R2 证书颁发者不受信任"],
  ["SELF_SIGNED_CERT_IN_CHAIN", "R2 证书链含不受信任的自签名证书"],
  ["ERR_SSL_WRONG_VERSION_NUMBER", "R2 TLS 版本不匹配"],
]);
const retryable = new Set(["EAI_AGAIN", "ECONNRESET", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "ETIMEDOUT"]);

export class Bucket {
  constructor(config, send = fetch) {
    const { account, bucket, accessKeyId, secretAccessKey } = config;
    check(/^[0-9a-f]{32}$/.test(account), "请填写 32 位 Cloudflare 账户 ID", 400);
    check(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket), "R2 存储桶名称无效", 400);
    check(
      /^[a-zA-Z0-9]{32}$/.test(accessKeyId) && /^[\w+/=-]{32,128}$/.test(secretAccessKey),
      "请填写 R2 的访问密钥 ID 与机密访问密钥",
      400,
    );
    this.base = "https://" + account + ".r2.cloudflarestorage.com/" + bucket;
    this.signer = new AwsClient({ service: "s3", region: "auto", accessKeyId, secretAccessKey });
    this.send = send;
  }
  async request(method, path, body, headers, allowMissing = false) {
    let request, response;
    const step = method === "HEAD" ? (path ? "核对文件" : "访问存储桶")
      : method === "DELETE" ? "取消分片" : path.includes("uploadId=") ? "合并分片" : "创建分片";
    try {
      request = await this.signer.sign(this.base + path, {
        method,
        body,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw fail(step + "失败，无法生成 R2 请求签名", 502);
    }
    for (let attempt = 0; ; attempt++) {
      try {
        response = await this.send(request);
        break;
      } catch (e) {
        const code = [e?.cause?.code, e?.cause?.errors?.[0]?.code, e?.code, e?.name].find(v => failures.has(v));
        if (method === "HEAD" && attempt === 0 && retryable.has(code) && !request.signal.aborted) {
          await pause(350);
          continue;
        }
        const detail = code ? failures.get(code) + "（" + code + "）" : "请检查面板与 R2 的网络连接";
        throw fail(step + "失败，" + detail, 502);
      }
    }
    if (response.status === 404 && allowMissing) return null;
    check(response.ok, "R2 请求失败（" + response.status + "），请检查存储桶、密钥及对象读写权限", 502);
    return response;
  }
  async begin(path, headers) {
    const result = await this.request("POST", path + "?uploads=", undefined, headers);
    const id = /<UploadId>([^<]+)<\/UploadId>/.exec(await result.text())?.[1];
    check(id && /^[A-Za-z0-9._~+/=-]+$/.test(id), "R2 未返回有效的分片编号");
    return path + "?uploadId=" + encodeURIComponent(id);
  }
  async test() {
    // Exercise both privileges without creating a visible test object.
    await this.request("HEAD", "");
    const pending = await this.begin("/backups/check/" + randomUUID());
    await this.request("DELETE", pending);
  }
  async upload({ id, name, key, info, part }) {
    const { bytes, sha256, created, kind, files, world } = info;
    const count = Math.ceil(bytes / multipartSize);
    check(
      Number.isSafeInteger(bytes) &&
        bytes > 0 &&
        count <= 10000 &&
        /^[a-f0-9]{64}$/.test(sha256) &&
        Number.isSafeInteger(created) &&
        created > 0 &&
        Number.isSafeInteger(files) &&
        files > 0,
      "快照回执无效或超出分片限制",
    );
    const path = "/backups/v1/" + hash(id).slice(0, 32) + "/" + key + ".zip";
    const metadata = {
      sha256,
      created,
      files,
      world: encode(world || id),
      server: encode(name || id),
      kind: ["reset", "rollback"].includes(kind) ? kind : "backup",
    };
    const matches = (res) =>
      res &&
      res.headers.get("x-amz-meta-sha256") === sha256 &&
      Number(res.headers.get("content-length")) === bytes;
    const existing = await this.request("HEAD", path, undefined, undefined, true);
    if (existing) {
      check(matches(existing), "云端已有同编号的不同文件，已停止覆盖");
      return;
    }
    const headers = { "content-type": "application/zip" };
    for (const [k, v] of Object.entries(metadata)) headers["x-amz-meta-" + k] = String(v);
    const pending = await this.begin(path, headers);
    let complete = false;
    try {
      const parts = [];
      for (let number = 1; number <= count; number++) {
        const url = this.base + pending + "&partNumber=" + number + "&X-Amz-Expires=900";
        const signed = await this.signer.sign(url, { method: "PUT", aws: { signQuery: true } });
        let tag;
        for (let attempt = 0; attempt < 3; attempt++) {
          const result = await part(number, signed.url, count);
          if (!result.failed && result.number === number && /^[0-9a-f]{32}$/i.test(result.etag)) {
            tag = result.etag;
            break;
          }
          if (attempt < 2) await pause(500 * 2 ** attempt);
        }
        check(tag, "分片上传失败，请检查游戏机到 R2 的网络后重试");
        parts.push("<Part><PartNumber>" + number + '</PartNumber><ETag>"' + tag + '"</ETag></Part>');
      }
      const xml = "<CompleteMultipartUpload>" + parts.join("") + "</CompleteMultipartUpload>";
      const res = await this.request("POST", pending, xml, { "content-type": "application/xml" });
      check(/<CompleteMultipartUploadResult[\s>]/.test(await res.text()), "R2 未确认合并分片");
      complete = true;
      check(matches(await this.request("HEAD", path)), "云端文件大小或摘要回执不一致");
    } finally {
      if (!complete) await this.request("DELETE", pending).catch(() => {});
    }
  }
}
