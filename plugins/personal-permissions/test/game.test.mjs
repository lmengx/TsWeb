import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../../../", import.meta.url));
test(
  "production C# manager and entry: SQLite, hooks, expiry, exact revoke and lifecycle",
  { timeout: 300000 },
  () => {
    const dir = fs.mkdtempSync(
      path.join(root, "tmp/personal-permissions-game-"),
    );
    const files = [
      "../plugin/PersonalPermissionManager.cs",
      "../plugin/SqlCompat.cs",
      "../plugin/PersonalPermissionsPlugin.cs",
      "./fixtures/Stubs.cs",
      "./fixtures/Program.cs",
    ].map((file) => fileURLToPath(new URL(file, import.meta.url)));
    const xml = (value) => value.replaceAll("&", "&amp;");
    fs.writeFileSync(
      path.join(dir, "Checks.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>${files.map((file) => `<Compile Include="${xml(file)}" />`).join("")}<PackageReference Include="Newtonsoft.Json" Version="13.0.3"/><PackageReference Include="Microsoft.Data.Sqlite" Version="9.0.0"/></ItemGroup></Project>`,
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
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /personal permission game checks passed/);
  },
);
