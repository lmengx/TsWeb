import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

test('召唤限制实际处理器：同步、创建、类型替换、玩家归属和完整销毁标识', { timeout: 300000 }, () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const source = readFileSync(new URL('../plugin/BugFixes.cs', import.meta.url), 'utf8')
  const start = source.indexOf('        public static class MinionLimit')
  const end = source.lastIndexOf('\n    }')
  assert.ok(start > 0 && end > start)
  mkdirSync(path.join(root, 'tmp'), { recursive: true })
  const dir = mkdtempSync(path.join(root, 'tmp/minion-limit-checks-'))
  const fixture = fileURLToPath(new URL('./fixtures/minion-limit.cs', import.meta.url)).replaceAll('&', '&amp;')
  writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
    <ItemGroup><Compile Include="${fixture}" /></ItemGroup>
  </Project>`)
  writeFileSync(path.join(dir, 'MinionLimit.cs'), `using Terraria;
using Terraria.ID;
using TerrariaApi.Server;
using TShockAPI;
${source.slice(start, end)}`)
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet'], {
    encoding: 'utf8', timeout: 240000, cwd: root,
  })
  assert.equal(result.error, undefined, String(result.error))
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /minion limit checks passed/)
})
