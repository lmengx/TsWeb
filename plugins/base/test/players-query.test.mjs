import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

test('actual PlayerList SQL keeps online IDs first and applies all filters before paging', { timeout: 240000 }, async t => {
  const root = process.cwd(), dir = await mkdtemp(path.join(root, 'tmp/players-query-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const project = path.join(dir, 'Checks.csproj')
  const files = ['plugins/base/plugin/PlayerList.cs', 'plugins/base/test/fixtures/players-query.cs',
    'plugins/base/plugin/DuplicateIpQuery.cs', 'plugins/base/plugin/AccountDevices.cs',
    'shared/DimensionAccountDirectory.cs', 'shared/DimensionDevices.cs']
  await writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map(file => `<Compile Include="${path.join(root, file)}" />`).join('')}<PackageReference Include="Microsoft.Data.Sqlite" Version="9.0.0" /><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>`)
  const result = spawnSync('dotnet', ['run', '--project', project, '-c', 'Release'], { encoding: 'utf8', timeout: 210000 })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /PlayerList SQL checks passed/)
})
