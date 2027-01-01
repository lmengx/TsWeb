import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
test(
  "production field setters preserve all legacy behavior, validation, partial success and progress separation",
  { timeout: 300000 },
  async (t) => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    fs.mkdirSync(path.join(root, "tmp"), { recursive: true });
    const dir = fs.mkdtempSync(path.join(root, "tmp/world-info-game-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const files = [
      new URL("../plugin/WorldFields.cs", import.meta.url),
      new URL("../plugin/WorldWriteParameters.cs", import.meta.url),
      new URL("../../../shared/WorldProgress.cs", import.meta.url),
      new URL("./fixtures/Stubs.cs", import.meta.url),
      new URL("./fixtures/Program.cs", import.meta.url),
    ];
    fs.writeFileSync(
      path.join(dir, "Checks.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup>${files.map((f) => `<Compile Include="${fileURLToPath(f).replaceAll("&", "&amp;")}" />`).join("")}<PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>`,
    );
    const child = spawn(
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
        path.join(root, "tmp/world-info-snapshot.json"),
      ],
      { cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    child.stdout.on("data", (c) => (output += c));
    child.stderr.on("data", (c) => (output += c));
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    assert.equal(code, 0, output);
    assert.match(output, /world-info game checks passed/);
    console.log(output.trim());
  },
);
