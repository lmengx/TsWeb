import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, privateDecrypt, randomUUID } from "node:crypto";
import { encryptLoginPassword } from "../../../client/core/login-crypto.js";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Cloud } from "../cloud.js";
import { Bucket } from "../r2.js";

const admin = { usergroup: "superadmin" };
const input = {
  account: "a".repeat(32),
  bucket: "tlry-backups",
  accessKeyId: "b".repeat(32),
  secretAccessKey: "c".repeat(64),
  action: "save",
  automatic: true,
};
const server = "demo-a";
test("R2 retries safe reads only and filters credentials out of transport errors", async () => {
  const err = Object.assign(new TypeError("https://sensitive.invalid/?X-Amz-Signature=x"), {cause: {code:"ECONNRESET"}});
  const methods = [];
  const bucket = new Bucket(input, async req => {
    methods.push(req.method);
    if (methods.length === 2) return new Response(null);
    throw err;
  });
  await assert.rejects(bucket.test(), e => e.message.includes("创建分片失败") &&
    e.message.includes("ECONNRESET") && !e.message.includes("sensitive"));
  assert.deepEqual(methods, ["HEAD","HEAD","POST"]);
  const bad = new Bucket(input, async () => { throw new Error(input.secretAccessKey); });
  await assert.rejects(bad.test(), e => !e.message.includes(input.secretAccessKey));
  bad.signer.sign = async () => { throw err; };
  await assert.rejects(bad.test(), /请求签名/);
});
async function fixture(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "tsweb-cloud-test-"));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const dir = await fs.mkdtemp(path.join(tmp, "data-"));
  const calls = [];
  const w = {
    allowed: (user, id) => id === server && user.usergroup === "superadmin",
    ctx: { servers: { getRaw: () => ({ name: "sample" }) } },
    dir,
    storageBusy: new Set(),
    jobs: new Map(),
    bind: async () => {},
    io: {
      async call(id, method, payload) {
        calls.push(payload);
        if (method === "info") return { cloudApi: 1 };
        if (payload.action === "start") return { bytes: 42, sha256: "a".repeat(64) };
        if (payload.action === "part") return { number: payload.number };
      },
    },
  };
  let uploads = 0;
  const factory = (cfg) => {
    assert.equal(cfg.secretAccessKey, input.secretAccessKey);
    return {
      test: async () => {},
      upload: async ({ part }) => {
        uploads++;
        await part(1, "https://example.invalid/part", 1);
      },
    };
  };
  const start = () => new Cloud(w, path.join(tmp, "keys"), factory);
  const cloud = start();
  return { cloud, w, calls, start, uploads: () => uploads };
}

test("R2 secret stays encrypted, bound to a single server and omitted from responses", async (t) => {
  const { cloud } = await fixture(t);
  await assert.rejects(cloud.command({ usergroup: "admin" }, server, input), { status: 403 });
  await assert.rejects(cloud.command(admin, "other", input), { status: 403 });
  const response = await cloud.command(admin, server, input);
  const file = await fs.readFile(cloud.file(server), "utf8");
  for (const data of [JSON.stringify(response), file]) {
    assert(!data.includes(input.secretAccessKey));
    assert(!data.includes(input.accessKeyId));
  }
  await assert.rejects(cloud.open({ ...JSON.parse(file), id: "other" }), /解密/);
  await assert.rejects(
    cloud.command(admin, server, { action: "test", account: input.account, bucket: "other" }),
    /重新填写/,
  );
  await cloud.command(admin, server, { action: "clear" });
  assert.equal(cloud.view(server).configured, false);
  await assert.rejects(fs.access(cloud.file(server)));
  assert.throws(() => new Bucket({ ...input, account: "a.example.org" }));
  assert.throws(() => new Bucket({ ...input, bucket: "other/path" }));
});

test("panel accepts encrypted R2 key pairs only once for the issuing server and actor", async (t) => {
  const { cloud, w } = await fixture(t);
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  w.ctx.auth = {
    generateServerKeyPair: () => ({
      keyId: randomUUID(), publicKey: keys.publicKey.export({ type: "spki", format: "pem" }),
    }),
    decryptPassword: (_, ciphertext) => privateDecrypt(
      { key: keys.privateKey, oaepHash: "sha256" }, Buffer.from(ciphertext, "base64"),
    ).toString(),
  };
  await assert.rejects(cloud.request(admin, server, input), /加密/);
  for (const provider of [globalThis.crypto, {getRandomValues: a => globalThis.crypto.getRandomValues(a)}]) {
    const { keyId, publicKey } = await cloud.request(admin, server, { action: "challenge" });
    const { accessKeyId, secretAccessKey, ...settings } = input;
    const encryptedKeys = await encryptLoginPassword(publicKey, JSON.stringify([accessKeyId, secretAccessKey]), provider);
    const body = { ...settings, keyId, encryptedKeys };
    await assert.rejects(cloud.request({ ...admin, username: "other" }, server, body), /失效/);
    assert.equal((await cloud.request(admin, server, body)).configured, true);
    await assert.rejects(cloud.request(admin, server, body), /失效/);
  }
});

test("reset-only mode skips backups, restores, failed runs and earlier snapshots after restart", async (t) => {
  const { cloud, w, start } = await fixture(t);
  await cloud.command(admin, server, { ...input, resetOnly: true });
  const after = start();
  await after.init();
  assert.equal(after.view(server).resetOnly, true);
  const add = (kind, status = "completed", completedAt = Date.now()) => {
    const id = randomUUID();
    w.jobs.set(id, { id, kind, targets: [{ id: server }], status, completedAt });
    return id;
  };
  add("backup");
  add("rollback");
  add("reset", "failed");
  add("reset", "completed", Date.now() - 3600000);
  after.tick();
  assert.equal(after.running.size, 0);
  const id = add("reset");
  after.tick();
  await after.running.get(server);
  assert.deepEqual(after.view(server).jobs.map(j => j.key), [id]);
});

test("auto-upload after completion, restart recovery, no replay or credential forwarding", async (t) => {
  const { cloud, w, calls, start, uploads } = await fixture(t);
  await cloud.command(admin, server, input);
  const job = { id: randomUUID(), targets: [{ id: server }], status: "opening" };
  w.jobs.set(job.id, job);
  cloud.tick();
  assert.equal(cloud.running.size, 0);
  job.status = "completed";
  job.completedAt = Date.now();
  cloud.tick();
  await cloud.running.get(server);
  assert.equal(cloud.view(server).jobs[0].status, "queued");
  const after = start();
  await after.init();
  after.tick();
  await after.running.get(server);
  assert.equal(after.view(server).jobs[0].status, "done");
  assert.equal(uploads(), 1);
  assert(!JSON.stringify(calls).includes(input.secretAccessKey));
  after.tick();
  assert.equal(after.running.size, 0);
  assert.equal(calls.at(-1).action, "close");
  w.io.call = async () => {
    throw Object.assign(Error("https://secret.example"), { status: 500 });
  };
  await after.command(admin, server, { action: "upload", key: randomUUID() });
  after.tick();
  await after.running.get(server);
  const status = after.view(server).jobs[0];
  assert.equal(status.status, "failed");
  assert(!status.error.includes("secret"));
  assert.equal(job.status, "completed");
});
