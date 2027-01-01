import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const xml = text => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

test('actual particle policy and deserializer enforce independent switches, sources, rolling limits and silent drops on mobile and unidentified clients', { timeout: 300000 }, () => {
  fs.mkdirSync(path.join(root, 'tmp'), { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'tmp/particle-guard-'))
  const sources = ['particle-guard.cs', 'ParticleRequestPolicy.cs', 'ParticleSourcePolicy.cs', 'ParticleLoadoutPolicy.cs', 'ParticleFrequencyPolicy.cs', 'ParticleBoulderSourcePolicy.cs', 'RainbowBoulderTestCommand.cs'].map(name =>
    `<Compile Include="${xml(path.join(root, 'plugins/anti-cheat/plugin', name))}" />`).join('')
  fs.writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
    <ItemGroup>${sources}</ItemGroup></Project>`)
  fs.copyFileSync(path.join(root, 'plugins/anti-cheat/test/fixtures/particle-guard.cs'), path.join(dir, 'Program.cs'))
  // Exercise the actual config lifecycle together with the actual particle hooks and policies.
  const configSource = fs.readFileSync(path.join(root, 'plugins/anti-cheat/plugin/BugFixes.cs'), 'utf8').replaceAll('\r\n', '\n')
  const config = configSource.slice(configSource.indexOf('    public class BugFixesConfig'), configSource.indexOf('    /// <summary>\n    /// 修复 TShock'))
    .replace(/^\s*\[JsonProperty\([^\n]+\)\]\n/gm, '\n')
  const lifecycle = configSource.slice(configSource.indexOf('        private static void ApplySubmodules('), configSource.indexOf('        // ═══════════════ REST API'))
  fs.writeFileSync(path.join(dir, 'ConfigLifecycle.cs'), `
using TerrariaApi.Server;
using TShockAPI;
namespace TShockData;
${config}
static class BugFixes {
 public static BugFixesConfig Config = new();
 static TerrariaPlugin _plugin = new();
 static readonly HashSet<string> _activeModules = new(StringComparer.OrdinalIgnoreCase);
 static void SaveConfig() {}
 ${lifecycle}
}
static class ChestFix { public static void Initialize(TerrariaPlugin p) {} public static void Dispose(TerrariaPlugin p) {} }
static class MinionLimit { public static void Initialize(TerrariaPlugin p) {} public static void Dispose(TerrariaPlugin p) {} }
static class BossSummonGuard { public static void Initialize(TerrariaPlugin p) {} public static void Dispose(TerrariaPlugin p) {} }
static class MapRevealGuard { public static void Initialize(TerrariaPlugin p) {} public static void Dispose(TerrariaPlugin p) {} }
static class AutoBuildGuard { public static void Initialize(TerrariaPlugin p) {} public static void Dispose(TerrariaPlugin p) {} }
`)
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet'], {
    cwd: root, encoding: 'utf8', timeout: 240000,
  })
  assert.equal(result.error, undefined, String(result.error))
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /particle guard checks passed/)
})
