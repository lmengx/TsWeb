import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { ConfigAnythingService } from "../service.js";

function fixture(handler = () => {}) {
  const calls = [],
    chunks = [];
  let begin, committed;
  const uploadId = "a".repeat(32);
  const service = new ConfigAnythingService(
    {
      paths: { dataOf: () => "unused" },
      servers: { getRaw: (id) => ({ id }) },
      tshock: {
        postFor: async (server, url, fields, options) => {
          calls.push({ server, url, fields, options });
          assert.ok(
            Buffer.byteLength(new URLSearchParams(fields).toString()) <
              24 * 1024,
          );
          const custom = await handler({ server, url, fields, options });
          let result = custom;
          if (!result && url.endsWith("/begin")) {
            begin = fields;
            result = { uploadId, chunkBytes: 12288 };
          }
          if (!result && url.endsWith("/chunk")) {
            assert.match(fields.data, /^[A-Za-z0-9_-]+$/);
            assert.equal(fields.uploadId, uploadId);
            assert.equal(Number(fields.offset), Buffer.concat(chunks).length);
            const chunk = Buffer.from(fields.data, "base64");
            assert.ok(chunk.length <= 12288);
            chunks.push(chunk);
            result = { received: Buffer.concat(chunks).length };
          }
          if (!result && url.endsWith("/commit")) {
            const bytes = Buffer.concat(chunks);
            assert.equal(bytes.length, Number(begin.length));
            assert.equal(
              createHash("sha256").update(bytes).digest("hex"),
              begin.sha256,
            );
            committed = JSON.parse(bytes.toString());
            result = { loaded: true };
          }
          return {
            ok: true,
            data: { status: "200", result: result || { aborted: true } },
          };
        },
      },
    },
    {},
  );
  return { service, calls, committed: () => committed };
}
const input = () => ({
  mainFile: "Probe.dll",
  files: [{ fileName: "Probe.dll", bytes: randomBytes(250000) }],
  sharedDependencies: [{ assemblyName: "LazyAPI", minimumVersion: "1.0.3.1" }],
  replace: true,
  reloadable: false,
});

test("large packages use bounded ordered forms and preserve all bytes, hash and install flags", async () => {
  const f = fixture(),
    fields = input();
  assert.equal(
    (await f.service.installPlugin("server-a", fields)).loaded,
    true,
  );
  const committed = f.committed();
  assert.equal(committed.mainFile, fields.mainFile);
  assert.equal(committed.replace, "true");
  assert.equal(committed.reloadable, "false");
  assert.deepEqual(
    JSON.parse(committed.sharedDependencies),
    fields.sharedDependencies,
  );
  const [blob] = JSON.parse(committed.files);
  assert.deepEqual(Buffer.from(blob.base64, "base64"), fields.files[0].bytes);
  assert.ok(f.calls.every((c) => c.server.id === "server-a"));
  assert.equal(f.calls.filter((c) => c.url.endsWith("/commit")).length, 1);
  assert.equal(
    f.calls.some((c) => c.url.endsWith("/abort")),
    false,
  );
});

test("failed chunks are cleaned up without committing or retrying loader activation", async () => {
  const f = fixture(({ url }) => {
    if (url.endsWith("/chunk")) throw new Error("other side closed");
  });
  await assert.rejects(
    f.service.installPlugin("a", input()),
    /上传 DLL 分块 1.*other side closed/,
  );
  assert.equal(f.calls.at(-1).url, "/data/config-anything/install/abort");
  assert.equal(
    f.calls.some((c) => c.url.endsWith("/commit")),
    false,
  );
});

test("cancellation aborts staging with a fresh signal", async () => {
  const controller = new AbortController();
  const f = fixture(({ url }) => {
    if (url.endsWith("/chunk")) controller.abort();
  });
  await assert.rejects(
    f.service.installPlugin("a", input(), { signal: controller.signal }),
    /abort/i,
  );
  assert.equal(f.calls.at(-1).url, "/data/config-anything/install/abort");
  assert.equal(f.calls.at(-1).options.signal.aborted, false);
  assert.equal(
    f.calls.some((c) => c.url.endsWith("/commit")),
    false,
  );
});

test("incorrect acknowledgements fail before commit and old receivers request an upgrade", async () => {
  const f = fixture(({ url }) =>
    url.endsWith("/chunk") ? { received: -1 } : undefined,
  );
  await assert.rejects(
    f.service.installPlugin("a", input()),
    /接收分块长度不一致/,
  );
  assert.equal(f.calls.at(-1).url, "/data/config-anything/install/abort");
  const old = fixture(() => {
    throw Object.assign(new Error("not found"), { status: 404 });
  });
  await assert.rejects(
    old.service.installPlugin("a", input()),
    /更新游戏服 ConfigAnything.dll 至 1.3.1/,
  );
});

test("commit failures preserve the loader error and clean staging without retrying commit", async () => {
  const f = fixture(({ url }) => {
    if (url.endsWith("/commit"))
      throw Object.assign(new Error("依赖冲突"), { status: 409 });
  });
  await assert.rejects(
    f.service.installPlugin("a", input()),
    (e) => e.status === 409 && /校验并加载插件失败.*依赖冲突/.test(e.message),
  );
  assert.equal(f.calls.filter((c) => c.url.endsWith("/commit")).length, 1);
  assert.equal(f.calls.at(-1).url, "/data/config-anything/install/abort");
});

test(
  "native staging validates ordering, integrity, bounds, expiry and single consumption",
  { timeout: 300000 },
  async () => {
    const dir = await fs.mkdtemp(path.resolve("tmp/config-anything-uploads-"));
    const source = path
      .resolve("plugins/config-anything/plugin/PackageUploads.cs")
      .replaceAll("&", "&amp;");
    await fs.writeFile(
      path.join(dir, "Checks.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><Compile Include="${source}" /></ItemGroup></Project>`,
    );
    await fs.writeFile(
      path.join(dir, "Program.cs"),
      `
using System.Text;
using System.Security.Cryptography;
using TsWeb.ConfigAnything;
var now = DateTime.UtcNow;
using var store = new PackageUploads(() => now);
string Hash(byte[] b) => Convert.ToHexString(SHA256.HashData(b));
void Reject(Action action) { try { action(); } catch { return; } throw new Exception("Invalid upload accepted"); }
var bytes = Encoding.UTF8.GetBytes(new string('x', 200000) + "�配置");
var id = store.Begin(bytes.Length, Hash(bytes));
Reject(() => store.Append(id, 1, "YQ=="));
Reject(() => store.Append(id, 0, "invalid!!"));
Reject(() => store.Append(id, 0, Convert.ToBase64String(new byte[PackageUploads.ChunkBytes + 1])));
for (var offset = 0; offset < bytes.Length; offset += PackageUploads.ChunkBytes) {
 var n = Math.Min(PackageUploads.ChunkBytes, bytes.Length - offset);
 if (store.Append(id, offset, Convert.ToBase64String(bytes, offset, n).Replace('+', '-').Replace('/', '_').TrimEnd('=')) != offset + n) throw new Exception("Bad acknowledgement");
}
if (store.Take(id) != Encoding.UTF8.GetString(bytes)) throw new Exception("Bytes changed");
Reject(() => store.Take(id));
Reject(() => store.Begin(0, Hash(bytes)));
Reject(() => store.Begin(PackageUploads.MaxBytes + 1, Hash(bytes)));
Reject(() => store.Begin(1, "bad hash"));
var corrupt = store.Begin(1, Hash(bytes)); store.Append(corrupt, 0, "YQ=="); Reject(() => store.Take(corrupt)); Reject(() => store.Take(corrupt));
var incomplete = store.Begin(2, Hash(bytes)); store.Append(incomplete, 0, "YQ=="); Reject(() => store.Take(incomplete));
var a = store.Begin(1, Hash(bytes)); var b = store.Begin(1, Hash(bytes)); Reject(() => store.Begin(1, Hash(bytes)));
store.Abort(a); store.Abort(a); var c = store.Begin(1, Hash(bytes));
now = now.AddMinutes(6); Reject(() => store.Append(b, 0, "YQ==")); Reject(() => store.Take(c));
var d = store.Begin(1, Hash(bytes)); store.Dispose(); Reject(() => store.Append(d, 0, "YQ==")); Reject(() => store.Begin(1, Hash(bytes)));
Console.WriteLine("upload staging checks passed");
`,
    );
    const result = spawnSync(
      "dotnet",
      [
        "run",
        "--project",
        path.join(dir, "Checks.csproj"),
        "-c",
        "Release",
        "--verbosity",
        "quiet",
      ],
      { encoding: "utf8", timeout: 240000 },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /upload staging checks passed/);
  },
);
