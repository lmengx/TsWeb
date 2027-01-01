import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
test(
  "actual connection collector and persisted history enforce identity, retention and lifecycle boundaries",
  { timeout: 120000 },
  async () => {
    const root = process.cwd(),
      dir = await mkdtemp(path.join(root, "tmp/entry-history-checks-"));
    const files = [
      "plugins/base/plugin/EntryHistoryStore.cs",
      "plugins/base/plugin/PlayerEntries.cs",
      "plugins/base/test/fixtures/entry-history.cs",
    ];
    await writeFile(
      path.join(dir, "Checks.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map((file) => `<Compile Include="${path.join(root, file)}" />`).join("")}</ItemGroup></Project>`,
    );
    const result = spawnSync(
      "dotnet",
      ["run", "--project", path.join(dir, "Checks.csproj"), "-c", "Release"],
      { encoding: "utf8", timeout: 100000 },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /Entry history checks passed/);
  },
);
