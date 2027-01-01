import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ConfigAnythingService } from "../service.js";

test("trusted package API computes hashes and sends bytes only through native install", async () => {
  const calls = [];
  const ctx = {
    paths: { dataOf: () => "unused" },
    servers: { getRaw: (id) => ({ id }) },
    tshock: {
      postFor: async (server, url, params) => {
        calls.push({ server, url, params });
        return { ok: true, data: { status: "200", result: { loaded: true } } };
      },
    },
  };
  const service = new ConfigAnythingService(ctx, {});
  const files = [{ fileName: "Probe.dll", bytes: Buffer.from("hello") }];
  assert.equal(
    (await service.installPlugin("a", { mainFile: "Probe.dll", files })).loaded,
    true,
  );
  assert.equal(calls[0].url, "/data/config-anything/install");
  const [blob] = JSON.parse(calls[0].params.files);
  assert.equal(
    blob.sha256,
    "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
  );
  assert.equal(Buffer.from(blob.base64, "base64").toString(), "hello");
  for (const invalid of [
    [{ fileName: "../Probe.dll", bytes: Buffer.from("x") }],
    [...files, ...files],
    [{ fileName: "Probe.dll", bytes: "bad" }],
  ])
    await assert.rejects(
      service.installPlugin("a", { mainFile: "Probe.dll", files: invalid }),
      /无效/,
    );
  await assert.rejects(
    service.installPlugin("a", { mainFile: "Missing.dll", files }),
    /缺少主/,
  );
  assert.equal(calls.length, 1);
  await service.installPlugin("a", {
    mainFile: "Probe.dll",
    files,
    sharedDependencies: [{ assemblyName: "LazyAPI", minimumVersion: "1.2.0" }],
  });
  assert.deepEqual(JSON.parse(calls[1].params.sharedDependencies), [
    { assemblyName: "LazyAPI", minimumVersion: "1.2.0" },
  ]);
  for (const sharedDependencies of [
    null,
    {},
    [{ assemblyName: "../bad" }],
    [{ assemblyName: "LazyAPI", minimumVersion: "bad" }],
  ])
    await assert.rejects(
      service.installPlugin("a", {
        mainFile: "Probe.dll",
        files,
        sharedDependencies,
      }),
      /无效/,
    );
  assert.equal(calls.length, 2);
});

test("trusted unload API validates fields and delegates to native receiver", async () => {
  const calls = [];
  const service = new ConfigAnythingService(
    {
      paths: { dataOf: () => "unused" },
      servers: { getRaw: (id) => ({ id }) },
      tshock: {
        postFor: async (server, url, params) => {
          calls.push({ server, url, params });
          return {
            ok: true,
            data: { status: "200", result: { unloaded: true } },
          };
        },
      },
    },
    {},
  );
  assert.equal(
    (
      await service.unloadPlugin("a", {
        assemblyName: "Probe",
        reloadableAssemblies: ["Probe"],
      })
    ).unloaded,
    true,
  );
  assert.equal(calls[0].url, "/data/config-anything/unload");
  assert.deepEqual(JSON.parse(calls[0].params.reloadableAssemblies), ["Probe"]);
  for (const fields of [
    {},
    { assemblyName: "" },
    { assemblyName: "Probe", reloadableAssemblies: [null] },
  ])
    await assert.rejects(service.unloadPlugin("a", fields), /无效/);
  assert.equal(calls.length, 1);
});

test(
  "native package validation inspects PE metadata, entry point and hashes without executing assemblies",
  { timeout: 300000 },
  async () => {
    await fs.mkdir("tmp", { recursive: true });
    const dir = await fs.mkdtemp(path.resolve("tmp/config-anything-package-"));
    const source = path
      .resolve("plugins/config-anything/plugin/PluginPackage.cs")
      .replaceAll("&", "&amp;");
    await fs.writeFile(
      path.join(dir, "Checks.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><Compile Include="${source}" /><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>`,
    );
    await fs.writeFile(
      path.join(dir, "Program.cs"),
      `
using System.Security.Cryptography;
using System.Reflection;
using Newtonsoft.Json.Linq;
using TsWeb.ConfigAnything;
var bytes = File.ReadAllBytes(Assembly.GetExecutingAssembly().Location);
string Hash(byte[] value) => Convert.ToHexString(SHA256.HashData(value)).ToLowerInvariant();
JObject Blob(string name, byte[] value) => new() { ["fileName"] = name, ["base64"] = Convert.ToBase64String(value), ["sha256"] = Hash(value) };
void Reject(string main, JArray files) { try { PluginPackage.Parse(main, files.ToString()); } catch { return; } throw new Exception("Invalid package accepted"); }
var valid = new JArray(Blob("Checks.dll", bytes));
var result = PluginPackage.Parse("Checks.dll", valid.ToString());
if (result.AssemblyName != "Checks" || result.Key != PluginPackage.ExternalKey("Checks") || result.Hash.Length != 64) throw new Exception("Bad package metadata");
Reject("Checks.dll", new JArray(Blob("../Checks.dll", bytes)));
Reject("Checks.dll", new JArray(Blob("Checks.dll", bytes), Blob("checks.dll", bytes)));
Reject("Missing.dll", valid);
Reject("Other.dll", new JArray(Blob("Other.dll", bytes)));
var corrupt = Blob("Checks.dll", bytes); corrupt["sha256"] = new string('0', 64); Reject("Checks.dll", new JArray(corrupt));
Reject("Checks.dll", new JArray(Blob("Checks.dll", new byte[] { 1, 2, 3 })));
var library = File.ReadAllBytes(typeof(JArray).Assembly.Location);
Reject("Newtonsoft.Json.dll", new JArray(Blob("Newtonsoft.Json.dll", library)));
Console.WriteLine("package metadata checks passed");
[ApiVersion] public class PluginEntry { }
public sealed class ApiVersionAttribute : Attribute { }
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
    assert.match(result.stdout, /package metadata checks passed/);
  },
);
