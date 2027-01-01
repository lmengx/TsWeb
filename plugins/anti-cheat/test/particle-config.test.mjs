import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { businessAuth } from '../../accounts/test/business-auth.mjs'
import { apply } from '../index.js'

test('particle switches are forwarded independently, including false', async () => {
  const ctx = new Context(), routes = new Map(), writes = []
  ctx.auth = businessAuth({ verifyAuth: () => (_req, _res, next) => next(), requireServerManager: () => (_req, _res, next) => next() })
  ctx.webServer = { app: { get() {}, post: (url, ...handlers) => routes.set(url, handlers.at(-1)) } }
  ctx.servers = { list: async () => [{ id: 'test' }], getRaw: () => ({ id: 'test', token: 'test' }) }
  ctx.tshock = { postFor: async (...args) => { writes.push(args); return { ok: true, status: 200, data: { status: '200' } } } }
  await apply(ctx)
  for (const body of [{ particleBlacklistKick: false }, { particleWhitelistReview: false }, { particleBlacklistKick: true, particleWhitelistReview: false }]) {
    const res = { status() { return this }, json(value) { this.body = value } }
    await routes.get('/api/anticheat/bugfix/set')({ headers: { 'x-server-id': 'test' }, body }, res)
    assert.equal(res.body.status, '200')
    const params = new URL(writes.at(-1)[1], 'http://localhost').searchParams
    for (const [key, value] of Object.entries(body)) assert.equal(params.get(key), String(value))
    assert.equal(params.has('lightning'), false)
  }
})

test('actual config migrates legacy settings, preserves partial updates and applies both levels independently', { timeout: 300000 }, () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const source = fs.readFileSync(path.join(root, 'plugins/anti-cheat/plugin/BugFixes.cs'), 'utf8').replaceAll('\r\n', '\n')
  const config = source.slice(source.indexOf('    public class BugFixesConfig'), source.indexOf('    /// <summary>\n    /// 修复 TShock'))
  const methods = source.slice(source.indexOf('        public static void LoadConfig()'), source.indexOf('        public static object GetConfigApi'))
  const endpoints = source.slice(source.indexOf('        public static object GetConfigApi'), source.indexOf('        // 子模块2: ChestFix'))
  fs.mkdirSync(path.join(root, 'tmp'), { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'tmp/particle-config-'))
  fs.writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>`)
  fs.writeFileSync(path.join(dir, 'Program.cs'), `
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System.Collections.Specialized;
class Program {
 static void Check(bool value, string message) { if (!value) throw new Exception(message); }
 static void Main() {
  Directory.CreateDirectory(Path.GetDirectoryName(BugFixes.ConfigPath)!);
  foreach (bool legacy in new[] { false, true }) {
   File.WriteAllText(BugFixes.ConfigPath, new JObject { ["启用"] = true, ["粒子防线"] = legacy }.ToString());
   BugFixes.LoadConfig();
   Check(BugFixes.Config.ParticleBlacklistKick && BugFixes.Config.ParticleWhitelistReview, "legacy migration");
   var disk = JObject.Parse(File.ReadAllText(BugFixes.ConfigPath));
   Check(disk.Value<bool>("粒子防线") == legacy && !disk.ContainsKey("白名单粒子细致审查"), "persist migrated switches");
  }
  File.WriteAllText(BugFixes.ConfigPath, new JObject { ["粒子防线"] = false, ["黑名单粒子踢出"] = true }.ToString());
  BugFixes.LoadConfig();
  Check(BugFixes.Config.ParticleBlacklistKick && BugFixes.Config.ParticleWhitelistReview, "old field must not control current defaults");
  foreach (bool blacklist in new[] { false, true }) foreach (bool review in new[] { false, true }) {
   BugFixes.ApplyConfig(new() { Enabled = true, ParticleBlacklistKick = blacklist, ParticleWhitelistReview = review });
   Check(ParticleGuard.BlacklistKickEnabled == blacklist && ParticleGuard.WhitelistReviewEnabled == review, "independent runtime flags");
   Check(ParticleGuard.Mounted == (blacklist || review), "single hook mounted iff needed");
   var result = JObject.FromObject(BugFixes.GetConfigApi(new()));
   Check(result.Value<bool>("particleBlacklistKick") == blacklist && result.Value<bool>("particleWhitelistReview") == review, "read independent switches");
   var request = new RestRequestArgs(); request.Parameters["particleWhitelistReview"] = (!review).ToString();
   BugFixes.SetConfigApi(request);
   Check(BugFixes.Config.ParticleBlacklistKick == blacklist && BugFixes.Config.ParticleWhitelistReview == !review, "partial update preserves sibling");
  }
  var oldRequest = new RestRequestArgs(); oldRequest.Parameters["lightning"] = "false"; oldRequest.Parameters["particleWhitelistReview"] = "true";
  BugFixes.SetConfigApi(oldRequest);
  Check(!BugFixes.Config.ParticleBlacklistKick && BugFixes.Config.ParticleWhitelistReview, "legacy REST with explicit override");
  Check(BugFixes.Config.BossSummonConditions && BossSummonGuard.Mounted, "old config enables Boss protection under master");
  var bossRequest = new RestRequestArgs(); bossRequest.Parameters["bossSummonConditions"] = "false";
  BugFixes.SetConfigApi(bossRequest);
  Check(!BugFixes.Config.BossSummonConditions && !BossSummonGuard.Mounted, "Boss switch independently disables hooks");
  Check(!JObject.FromObject(BugFixes.GetConfigApi(new())).Value<bool>("bossSummonConditions"), "Boss switch readback");
  Check(!JObject.Parse(File.ReadAllText(BugFixes.ConfigPath)).Value<bool>("Boss召唤条件检测"), "Boss switch persisted");
  Check(BugFixes.Config.MapRevealDetection && MapRevealGuard.Mounted, "old config enables map protection under master");
  Check(BugFixes.Config.AutoBuildDetection && AutoBuildGuard.Mounted, "legacy config defaults auto-build on");
  int buildMounts = AutoBuildGuard.Mounts;
  int mapMounts = MapRevealGuard.Mounts;
  var sibling = new RestRequestArgs(); sibling.Parameters["chestFix"] = "false"; BugFixes.SetConfigApi(sibling);
  Check(!BugFixes.Config.BossSummonConditions, "sibling update preserves Boss switch");
  Check(MapRevealGuard.Mounts == mapMounts, "sibling save preserves scan state and hook");
  Check(AutoBuildGuard.Mounts == buildMounts, "sibling save preserves build evidence");
  var build = new RestRequestArgs(); build.Parameters["autoBuildDetection"] = "false"; BugFixes.SetConfigApi(build);
  Check(!BugFixes.Config.AutoBuildDetection && !AutoBuildGuard.Mounted, "auto-build switch disables hooks");
  Check(!JObject.FromObject(BugFixes.GetConfigApi(new())).Value<bool>("autoBuildDetection"), "auto-build readback");
  Check(!JObject.Parse(File.ReadAllText(BugFixes.ConfigPath)).Value<bool>("地图画蓝图检测"), "auto-build persisted");
  var partial = new RestRequestArgs(); partial.Parameters["chestFix"] = "true"; BugFixes.SetConfigApi(partial);
  Check(!BugFixes.Config.AutoBuildDetection, "partial save preserves false auto-build flag");
  build.Parameters["autoBuildDetection"] = "true"; BugFixes.SetConfigApi(build);
  Check(AutoBuildGuard.Mounted, "auto-build re-enabled");
  var map = new RestRequestArgs(); map.Parameters["mapRevealDetection"] = "false"; BugFixes.SetConfigApi(map);
  Check(!MapRevealGuard.Mounted && !BugFixes.Config.MapRevealDetection, "map switch disables guard");
  Check(!JObject.FromObject(BugFixes.GetConfigApi(new())).Value<bool>("mapRevealDetection"), "map readback");
  Check(!JObject.Parse(File.ReadAllText(BugFixes.ConfigPath)).Value<bool>("点亮全图检测"), "map persisted");
  map.Parameters["mapRevealDetection"] = "true"; BugFixes.SetConfigApi(map);
  Check(MapRevealGuard.Mounted, "map switch re-enables guard");
  BugFixes.ApplyConfig(new() { Enabled = false });
  Check(!MapRevealGuard.Mounted, "master off disables map guard");
  Check(!AutoBuildGuard.Mounted, "master off disables build guard");
  Check(!BossSummonGuard.Mounted, "master off disables Boss protection");
  Check(!ParticleGuard.BlacklistKickEnabled && !ParticleGuard.WhitelistReviewEnabled && !ParticleGuard.Mounted, "master off disables both");
  Console.WriteLine("particle config checks passed");
 }
}
${config}
static class BugFixes {
 public static BugFixesConfig Config = new();
 public static string ConfigPath = Path.Combine(TShock.SavePath, "TSWeb", "BugFixes.json");
 static object _plugin = new();
 static readonly HashSet<string> _activeModules = new(StringComparer.OrdinalIgnoreCase);
 ${methods}
 ${endpoints}
}
static class ParticleGuard {
 public static bool BlacklistKickEnabled, WhitelistReviewEnabled, Mounted;
 public static void Initialize(object plugin) { if (Mounted) throw new Exception("duplicate mount"); Mounted = true; }
 public static void Dispose() => Mounted = false;
}
static class LoginFix { public static void Initialize(object p) {} public static void Dispose(object p) {} }
static class ChestFix { public static void Initialize(object p) {} public static void Dispose(object p) {} }
static class MinionLimit { public static void Initialize(object p) {} public static void Dispose(object p) {} }
static class AutoBuildGuard { public static bool Mounted; public static int Mounts; public static void Initialize(object p) { if (Mounted) throw new Exception("duplicate build mount"); Mounted = true; Mounts++; } public static void Dispose(object p) { Mounted = false; } }
static class MapRevealGuard { public static bool Mounted; public static int Mounts; public static void Initialize(object p) { if (Mounted) throw new Exception("duplicate map mount"); Mounted = true; Mounts++; } public static void Dispose(object p) { Mounted = false; } }
static class BossSummonGuard { public static bool Mounted; public static void Initialize(object p) { Mounted = true; } public static void Dispose(object p) { Mounted = false; } }
class RestRequestArgs { public NameValueCollection Parameters = new(); }
class RestObject : Dictionary<string,object> { public RestObject(string status) { this["status"] = status; } }
static class TShock { public static string SavePath = @"${dir.replaceAll('"', '""')}"; public static Logger Log = new(); }
class Logger { public void ConsoleError(string s) { throw new Exception(s); } public void ConsoleWarn(string s) {} public void ConsoleInfo(string s) {} }
`)
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet'], { cwd: root, encoding: 'utf8', timeout: 240000 })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /particle config checks passed/)
})
