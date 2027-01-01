import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../', import.meta.url));
test('automatic native settings: transaction, reload, rollback, replay and online SSC', { timeout: 300000 }, () => {
  const dir = fs.mkdtempSync(path.join(root, 'tmp/gameplay-prerequisites-'));
  const files = ['../plugin/GameplayPrerequisites.cs', '../plugin/GameplayStateStore.cs', '../plugin/MediumcoreRetention.cs',
    '../../../shared/WorldIdentity.cs', './fixtures/Stubs.cs', './fixtures/prerequisite-config.cs', './fixtures/prerequisite-checks.cs']
    .map(f => fileURLToPath(new URL(f, import.meta.url)));
  fs.writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup>${files.map(f => `<Compile Include="${f}"/>`).join('')}<PackageReference Include="Newtonsoft.Json" Version="13.0.3"/></ItemGroup></Project>`);
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet', '--', dir], { cwd: root, encoding: 'utf8', timeout: 240000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /prerequisite checks passed/);
});
