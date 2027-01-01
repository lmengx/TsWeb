import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { builtIn } from '../item-plan-data.js'
import { sourceItems } from '../projectile-weapon-rules.js'

test('实时手持审查：并发规则快照、实际事件、处罚、没收、去重和热卸载', { timeout: 300000 }, () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const read = name => readFileSync(new URL('../plugin/' + name, import.meta.url), 'utf8')
  const item = read('item-restrict.cs')
  const config = read('AntiCheat.cs')
  const between = (source, from, to) => {
    const start = source.indexOf(from), end = source.indexOf(to, start)
    assert.ok(start >= 0 && end > start, from)
    return source.slice(start, end)
  }
  mkdirSync(path.join(root, 'tmp'), { recursive: true })
  const dir = mkdtempSync(path.join(root, 'tmp/held-item-checks-'))
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  writeFileSync(path.join(dir,'Fixed.cs'),readFileSync(new URL('./fixtures/fixed-only.cs',import.meta.url)))
  writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
    <ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3" />
      <Compile Include="${xml(fileURLToPath(new URL('../plugin/HeldItemReview.cs', import.meta.url)))}" />
      <Compile Include="${xml(fileURLToPath(new URL('../plugin/SeedReport.cs', import.meta.url)))}" />
      <Compile Include="${xml(fileURLToPath(new URL('../plugin/SeedPolicy.cs', import.meta.url)))}" />
      <Compile Include="${xml(fileURLToPath(new URL('./fixtures/seed-world.cs', import.meta.url)))}" />
      <Compile Include="${xml(fileURLToPath(new URL('../plugin/BanDuration.cs', import.meta.url)))}" />
      <Compile Include="${xml(fileURLToPath(new URL('./fixtures/held-item.cs', import.meta.url)))}" />
    </ItemGroup></Project>`)
  writeFileSync(path.join(dir, 'ActualRules.cs'), `using Newtonsoft.Json; using TShockAPI; namespace TShockData {
    ${between(config, '    public class AntiCheatConfig', '    public static class AntiCheat')}
    ${between(item, '    public class RestrictedItem', '    public static class ItemDetection')}
    ${between(read('proj-restrict.cs'), '    public class ProjRestrictionConfig', '    public static class ProjDetection')}
    public static class ItemDetection {
      ${between(item, '        public static List<RestrictedItem> RefreshRestrictedItems()', '        public static void ShowRestrictedList')}
      ${between(item, '        private static readonly System.Runtime.CompilerServices.ConditionalWeakTable', '        public static List<CheatResult> ScanOnlinePlayer')}
      ${between(item, '        internal static void ExecuteAggregatedViolations(', '        public static List<CheatResult> ScanOfflinePlayer')}
    }}
  `)
  const gear = [...builtIn.hardmodeOreGear.ids, ...builtIn.chlorophyteProducts.ids]
  const shots = Object.keys(sourceItems).filter(id => gear.includes(sourceItems[id])).map(Number)
  assert.ok(gear.length && shots.length)
  writeFileSync(path.join(dir, 'OreGroups.cs'), `static class OreGroups {
    public static readonly int[] Items = [${gear.join(',')}];
    public static readonly int[] Shots = [${shots.join(',')}];
  }`)
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet'], {
    cwd: root, encoding: 'utf8', timeout: 240000,
  })
  assert.equal(result.error, undefined, String(result.error))
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /held item checks passed/)
  const main = read('Main.cs')
  assert.match(main, /HeldItemReview\.Initialize\(this\)/)
  assert.match(main, /HeldItemReview\.Dispose\(this\)/)
})
