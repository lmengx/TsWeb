import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

test('ban duration: overlapping projectile, item-drop, chest and offline rules dispatch the strongest ban once', { timeout: 300000 }, () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const read = name => readFileSync(new URL('../plugin/' + name, import.meta.url), 'utf8')
  const item = read('item-restrict.cs'), proj = read('proj-restrict.cs')
  const between = (source, from, to) => {
    const start = source.indexOf(from), end = source.indexOf(to, start)
    assert.ok(start >= 0 && end > start, from)
    return source.slice(start, end)
  }
  mkdirSync(path.join(root, 'tmp'), { recursive: true })
  const dir = mkdtempSync(path.join(root, 'tmp/ban-duration-dispatch-'))
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  writeFileSync(path.join(dir,'Fixed.cs'),readFileSync(new URL('./fixtures/fixed-only.cs',import.meta.url)))
  writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
    <ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3" />
      <Compile Include="${xml(fileURLToPath(new URL('../plugin/SeedPolicy.cs', import.meta.url)))}" />
      <Compile Include="${xml(fileURLToPath(new URL('./fixtures/seed-world.cs', import.meta.url)))}" />
      <Compile Include="${xml(fileURLToPath(new URL('../plugin/BanDuration.cs', import.meta.url)))}" />
      <Compile Include="${xml(fileURLToPath(new URL('./fixtures/duration-dispatch.cs', import.meta.url)))}" />
    </ItemGroup></Project>`)
  writeFileSync(path.join(dir, 'ActualDispatch.cs'), `using Newtonsoft.Json; using Terraria; using TShockAPI; namespace TShockData {
    ${between(item, '    public class RestrictedItem', '    public static class ItemDetection')}
    public static partial class ItemDetection {
      public static void ExecuteAggregatedViolations(TSPlayer p,List<CheatResult> r,string? operation=null)=>throw new InvalidOperationException();
      ${between(item, '        public static List<CheatResult> ScanOfflinePlayer', '        private static void ConfiscateOfflineItems')}
    }
    ${item.slice(item.indexOf('    public static class ItemRestrict'))}
  `)
  writeFileSync(path.join(dir, 'ActualProjectiles.cs'), proj)
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet'], {
    cwd: root, encoding: 'utf8', timeout: 240000,
  })
  assert.equal(result.error, undefined, String(result.error))
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /duration dispatch checks passed/)
})
