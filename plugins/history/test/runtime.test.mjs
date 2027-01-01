import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
test("native POST bodies decode without TShock Form middleware", { timeout: 300000 }, async (t) => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const folder = await mkdtemp(path.join(root, "tmp/history-form-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const files = ["plugins/history/plugin/HistoryForm.cs", "plugins/history/test/fixtures/form-checks.cs"];
  const project = path.join(folder, "FormChecks.csproj");
  await writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map(f => `<Compile Include="${path.join(root, f)}" />`).join("")}</ItemGroup></Project>`);
  const output = spawnSync("dotnet", ["run", "--project", project, "-c", "Release"], { encoding: "utf8", timeout: 240000, cwd: root });
  assert.equal(output.status, 0, output.stdout + output.stderr);
  assert.match(output.stdout, /History POST checks passed/);
});
test(
  "History storage, real runtime detours and asynchronous rollback state machine",
  { timeout: 300000 },
  async (t) => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    await mkdir(path.join(root, "tmp"), { recursive: true });
    const folder = await mkdtemp(path.join(root, "tmp/history-runtime-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const files = [
      "Models.cs",
      "ChestModel.cs",
      "ChestDays.cs",
      "ChestPlans.cs",
      "ChestJournal.cs",
      "PlanBuilder.cs",
      "HistoryStore.cs", "HistorySplit.cs", "HistoryCodec.cs",
      "HistoryEngine.cs",
      "HistoryEngine.Commands.cs",
      "EditCapture.cs",
    ]
      .map((f) => path.join(root, "plugins/history/plugin", f))
      .concat(
        ["game.cs", "checks.cs", "persistence-checks.cs", "storage-checks.cs", "split-checks.cs"].map((f) =>
          path.join(root, "plugins/history/test/fixtures", f),
        ),
      );
    const xml = (v) => v.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
    const project = path.join(folder, "Checks.csproj");
    await writeFile(
      project,
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map((f) => `<Compile Include="${xml(f)}" />`).join("")}<PackageReference Include="Microsoft.Data.Sqlite" Version="9.0.0"/><PackageReference Include="Newtonsoft.Json" Version="13.0.3"/><PackageReference Include="MonoMod.RuntimeDetour" Version="25.2.3"/></ItemGroup></Project>`,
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
        path.join(folder, "data"),
      ],
      { encoding: "utf8", timeout: 240000, cwd: root },
    );
    assert.equal(output.status, 0, output.stdout + output.stderr);
    assert.match(output.stdout, /History checks passed: /);
    console.log(output.stdout.split(/\r?\n/).filter(line => /^History (migrated|split|storage|persistence|checks passed)/.test(line)).join("\n"));
  },
);
test(
  "production WorldState preserves native container/entity indexes and item conservation",
  { timeout: 300000 },
  async (t) => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const folder = await mkdtemp(path.join(root, "tmp/history-state-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const files = ["Models.cs", "ChestModel.cs", "ChestJournal.cs", "WorldState.cs"]
      .map((f) => path.join(root, "plugins/history/plugin", f))
      .concat(
        ["native-state.cs", "state-checks.cs"].map((f) =>
          path.join(root, "plugins/history/test/fixtures", f),
        ),
      );
    const xml = (v) => v.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
    const project = path.join(folder, "StateChecks.csproj");
    await writeFile(
      project,
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map((f) => `<Compile Include="${xml(f)}" />`).join("")}<PackageReference Include="Newtonsoft.Json" Version="13.0.3"/></ItemGroup></Project>`,
    );
    const output = spawnSync(
      "dotnet",
      ["run", "--project", project, "-c", "Release"],
      { encoding: "utf8", timeout: 240000, cwd: root },
    );
    assert.equal(output.status, 0, output.stdout + output.stderr);
    assert.match(output.stdout, /WorldState checks passed: /);
  },
);
