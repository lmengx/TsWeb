import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

test('Base console capture bounds memory, advances cursors and disposes safely', { timeout: 300000 }, async t => {
  const root = process.cwd(), dir = await mkdtemp(path.join(root, 'tmp/base-console-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const files = ['plugins/base/plugin/ConsoleLogs.cs', 'plugins/base/plugin/ChatLogs.cs', 'plugins/base/test/fixtures/console-logs.cs']
  const project = path.join(dir, 'Checks.csproj')
  await writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup>${files.map(f => `<Compile Include="${path.join(root, f)}" />`).join('')}</ItemGroup></Project>`)
  const result = spawnSync('dotnet', ['run', '--project', project, '-c', 'Release'], { encoding: 'utf8', timeout: 240000 })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /ConsoleLogs checks passed/)
})
