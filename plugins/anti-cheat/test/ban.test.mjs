import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

test('internal ban: identities, persistence results, failure reporting and all punishment entry points', { timeout: 300000 }, () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const source = readFileSync(new URL('../plugin/AntiCheat.cs', import.meta.url), 'utf8')
  const start = source.indexOf('    public class ViolationEntry')
  assert.ok(start > 0)
  mkdirSync(path.join(root, 'tmp'), { recursive: true })
  const dir = mkdtempSync(path.join(root, 'tmp/anti-cheat-ban-checks-'))
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const files = ['../plugin/AntiCheatBan.cs', '../plugin/BroadcastText.cs', '../plugin/BanDuration.cs', './fixtures/ban.cs'].map(p => fileURLToPath(new URL(p, import.meta.url)))
  writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
    <ItemGroup>${files.map(p => `<Compile Include="${xml(p)}" />`).join('')}<PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup>
  </Project>`)
  writeFileSync(path.join(dir, 'ActualExecutor.cs'), `using System; using System.Collections.Generic; using System.Linq; using Microsoft.Xna.Framework; using TShockAPI; namespace TShockData {\n${source.slice(start)}`)
  const itemRules = readFileSync(new URL('../plugin/item-restrict.cs', import.meta.url), 'utf8')
  const projRules = readFileSync(new URL('../plugin/proj-restrict.cs', import.meta.url), 'utf8')
  writeFileSync(path.join(dir, 'ActualRuleModels.cs'), `using Newtonsoft.Json; namespace TShockData {
    ${itemRules.slice(itemRules.indexOf('    public class RestrictedItem'), itemRules.indexOf('    public static class ItemDetection'))}
    ${projRules.slice(projRules.indexOf('    public class ProjRestrictionConfig'), projRules.indexOf('    public static class ProjDetection'))}
  }`)
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet'], {
    cwd: root, encoding: 'utf8', timeout: 240000,
  })
  assert.equal(result.error, undefined, String(result.error))
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /internal ban checks passed/)
  // The implementation is internal: no new chat command, raw command fallback or Base dependency.
  const service = readFileSync(new URL('../plugin/AntiCheatBan.cs', import.meta.url), 'utf8')
  assert.doesNotMatch(service, /ChatCommands|HandleCommand|TsWebBase|\/data\/base/)
  const banMethod = source.slice(source.indexOf('private static AntiCheatBan.Result ExecuteBan'), source.indexOf('private static void ExecuteCommand'))
  assert.doesNotMatch(banMethod, /HandleCommand|"banp/)
  assert.doesNotMatch(readFileSync(new URL('../plugin/Main.cs', import.meta.url), 'utf8'), /AddCommand\([^\n]*"banp"/)
})
