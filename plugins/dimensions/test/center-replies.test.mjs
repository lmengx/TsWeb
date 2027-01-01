import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

test('native center transport distinguishes proxy outages from rejected credentials and malformed success', { timeout: 120000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dimension-replies-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const project = path.join(dir, 'Checks.csproj')
  const files = ['plugins/dimensions/plugin/DimensionCenterReplies.cs', 'plugins/dimensions/test/fixtures/CenterReplyChecks.cs']
  await fs.writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><OutputType>Exe</OutputType><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3" />${files.map(file => `<Compile Include="${path.resolve(file)}" />`).join('')}</ItemGroup></Project>`)
  const { stdout } = await promisify(execFile)('dotnet', ['run', '--project', project, '-c', 'Release', '--nologo'], { timeout: 100000, maxBuffer: 1048576 })
  assert.match(stdout, /Dimension center reply checks passed: 13/)
})
