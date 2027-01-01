import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
test(
  "compiled House.dll validates real raw14 formats, coatings, limits and alignment",
  { timeout: 300000 },
  () => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    fs.mkdirSync(path.join(root, "tmp"), { recursive: true });
    const dir = fs.mkdtempSync(path.join(root, "tmp/house-native-"));
    const project = fileURLToPath(
        new URL("../plugin/House.csproj", import.meta.url),
      ),
      program = fileURLToPath(
        new URL("./fixtures/native-checks.cs", import.meta.url),
      ),
      api = (process.env.TsWebApiDir || process.env.TSWEB_API_DIR || path.resolve(root, '../../TsWeb/plugin/api'));
    const refs = [
      "TShockAPI",
      "TerrariaServer",
      "OTAPI",
      "HttpServer",
      "ModFramework",
    ]
      .map(
        (n) =>
          `<Reference Include="${n}"><HintPath>${api}/${n}.dll</HintPath></Reference>`,
      )
      .join("");
    fs.writeFileSync(
      path.join(dir, "Checks.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><Compile Include="${program}"/><ProjectReference Include="${project}"/>${refs}</ItemGroup></Project>`,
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
      { cwd: dir, encoding: "utf8", timeout: 240000 },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /93 house native checks passed/);
  },
);
