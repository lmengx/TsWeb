import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

test('production identity adapter preserves offline House IDs through rename, backup switches, conflicts and reload', { timeout: 180000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimension-identities-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const files = ['plugins/dimensions/plugin/DimensionIdentities.cs', 'shared/DimensionAccountDirectory.cs', 'plugins/dimensions/test/fixtures/IdentityChecks.cs']
  const project = path.join(dir, 'Checks.csproj')
  await fs.writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><OutputType>Exe</OutputType><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map(file => `<Compile Include="${path.resolve(file)}" />`).join('')}<PackageReference Include="MonoMod.RuntimeDetour" Version="25.2.3"/><PackageReference Include="Newtonsoft.Json" Version="13.0.3"/><PackageReference Include="Microsoft.Data.Sqlite" Version="9.0.0"/></ItemGroup></Project>`)
  const { stdout } = await promisify(execFile)('dotnet', ['run', '--project', project, '-c', 'Release', '--nologo'], { timeout: 150000, maxBuffer: 1048576 })
  assert.match(stdout, /Dimension identity checks passed/)
})
