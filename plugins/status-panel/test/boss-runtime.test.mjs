import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

test('Boss 进度与图标使用同一份世界击杀记录，未击败时隐藏图标', async t => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  await mkdir(path.join(root, 'tmp'), { recursive: true })
  const dir = await mkdtemp(path.join(root, 'tmp/status-panel-boss-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const api = process.env.TsWebApiDir || path.resolve(root, '../../TsWeb/plugin/api')
  const project = path.join(dir, 'BossChecks.csproj')
  await writeFile(project, `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup>
      <TargetFramework>net9.0</TargetFramework><OutputType>Exe</OutputType>
      <ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable>
    </PropertyGroup>
    <ItemGroup>
      <Compile Include="../../plugins/status-panel/plugin/StatusPanelBoss.cs" />
      <Compile Include="../../plugins/status-panel/plugin/StatusPanelPlaceholders.cs" />
      <Compile Include="../../plugins/status-panel/plugin/StatusPanelGradient.cs" />
      <Compile Include="../../plugins/status-panel/plugin/PanelLog.cs" />
      <Compile Include="../../plugins/status-panel/test/fixtures/boss.cs" />
      <Reference Include="${api.replaceAll('&', '&amp;')}/*.dll" />
    </ItemGroup>
  </Project>`)
  const result = spawnSync('dotnet', ['run', '--project', project, '-c', 'Release'], {
    encoding: 'utf8', timeout: 120000,
  })
  assert.equal(result.status, 0, result.stdout + '\n' + result.stderr)
})
