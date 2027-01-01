import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

test("actual Reload detour detects subscriptions and invokes only the selected plugin", { timeout: 300000 }, async t => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const dir = await fs.mkdtemp(path.join(root, "tmp/reload-subscriptions-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const xml = value => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  await fs.mkdir(path.join(dir, "core"));
  const sources = ["../plugin/ReadCatalog.cs", "../plugin/ReadHooks.cs", "../plugin/ReloadSubscriptions.cs", "./fixtures/api.cs", "./fixtures/reload-api.cs"];
  await fs.writeFile(path.join(dir, "core/Core.csproj"), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>${sources.map(f => `<Compile Include="${xml(fileURLToPath(new URL(f, import.meta.url)))}" />`).join("")}<PackageReference Include="MonoMod.RuntimeDetour" Version="25.2.3" /></ItemGroup></Project>`);
  await fs.writeFile(path.join(dir, "Checks.csproj"), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><OutputType>Exe</OutputType><EnableDefaultCompileItems>false</EnableDefaultCompileItems><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><Compile Include="${xml(fileURLToPath(new URL("./fixtures/reloads.cs", import.meta.url)))}" /><ProjectReference Include="core/Core.csproj" /></ItemGroup></Project>`);
  const run = spawnSync("dotnet", ["run", "--project", path.join(dir, "Checks.csproj"), "-c", "Release", "-v", "quiet", "--", dir], { cwd: root, encoding: "utf8", timeout: 240000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /reload subscription checks passed/);
});
