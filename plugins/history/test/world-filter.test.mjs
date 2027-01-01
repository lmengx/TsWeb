import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
test(
  "native world exclusion runs before index and first-page limits",
  { timeout: 300000 },
  async (t) => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const folder = await mkdtemp(path.join(root, "tmp/history-world-filter-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const files = [
      "plugins/history/plugin/Models.cs",
      "plugins/history/plugin/ChestModel.cs",
      "plugins/history/plugin/ChestDays.cs",
      "plugins/history/plugin/HistoryStore.cs", "plugins/history/plugin/HistorySplit.cs", "plugins/history/plugin/HistoryCodec.cs",
      "plugins/history/test/fixtures/world-filter-checks.cs",
    ];
    const project = path.join(folder, "WorldFilter.csproj");
    await writeFile(
      project,
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map((f) => `<Compile Include="${path.join(root, f)}"/>`).join("")}<PackageReference Include="Microsoft.Data.Sqlite" Version="9.0.0"/><PackageReference Include="Newtonsoft.Json" Version="13.0.3"/></ItemGroup></Project>`,
    );
    const output = spawnSync(
      "dotnet",
      [
        "run",
        "--project",
        project,
        "-c",
        "Release",
        "--",
        path.join(folder, "test.sqlite"),
      ],
      { cwd: root, encoding: "utf8", timeout: 240000 },
    );
    assert.equal(output.status, 0, output.stdout + output.stderr);
    assert.match(output.stdout, /World source checks passed/);
  },
);
