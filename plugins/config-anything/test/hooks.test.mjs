import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
test(
  "actual MonoMod hooks observe constructor, initialization, shared async and stream reads, then stop",
  { timeout: 300000 },
  () => {
    fs.mkdirSync(path.join(root, "tmp"), { recursive: true });
    const dir = fs.mkdtempSync(path.join(root, "tmp/config-anything-hooks-"));
    fs.mkdirSync(path.join(dir, "game/tshock"), { recursive: true });
    fs.symlinkSync(
      path.join(dir, "game"),
      path.join(dir, "game/tshock/linked"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const xml = (value) =>
      value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
    const sources = [
      "../plugin/ReadCatalog.cs",
      "../plugin/ReadHooks.cs",
      "../plugin/ReloadSubscriptions.cs",
      "./fixtures/api.cs",
      "./fixtures/reload-api.cs",
    ].map((file) => fileURLToPath(new URL(file, import.meta.url)));
    fs.mkdirSync(path.join(dir, "core"));
    fs.writeFileSync(
      path.join(dir, "core/Core.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>${sources.map((file) => `<Compile Include="${xml(file)}" />`).join("")}<PackageReference Include="MonoMod.RuntimeDetour" Version="25.2.3" /></ItemGroup></Project>`,
    );
    fs.mkdirSync(path.join(dir, "lazy"));
    fs.writeFileSync(
      path.join(dir, "lazy/LazyAPI.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><AssemblyName>LazyAPI</AssemblyName><EnableDefaultCompileItems>false</EnableDefaultCompileItems><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><Compile Include="${xml(fileURLToPath(new URL("./fixtures/lazy-config.cs", import.meta.url)))}" /></ItemGroup></Project>`,
    );
    fs.writeFileSync(
      path.join(dir, "Checks.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><EnableDefaultCompileItems>false</EnableDefaultCompileItems><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><Compile Include="${xml(fileURLToPath(new URL("./fixtures/hooks.cs", import.meta.url)))}" /><ProjectReference Include="core/Core.csproj" /><ProjectReference Include="lazy/LazyAPI.csproj" /></ItemGroup></Project>`,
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
        "--",
        dir,
      ],
      { cwd: root, encoding: "utf8", timeout: 240000 },
    );
    assert.equal(result.error, undefined, String(result.error));
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /config anything hook checks passed/);
  },
);
