import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

test('registration owns login configuration, rejects old schemas and serializes independent updates atomically', { timeout: 300000 }, async t => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const anti = await readFile(new URL('../../anti-cheat/plugin/BugFixes.cs', import.meta.url), 'utf8')
  assert.doesNotMatch(anti, /public.*(?:LoginFix|KickPasswordMessage)|SetPasswordMessageApi/)
  const normalized = anti.replaceAll('\r\n', '\n')
  const antiConfig = normalized.slice(normalized.indexOf('    public class BugFixesConfig'), normalized.indexOf('    /// <summary>\n    /// 修复 TShock'))
  const writer = normalized.slice(normalized.indexOf('        private static void WriteOwnedConfig()'), normalized.indexOf('        /// <summary>按当前配置挂载'))
  assert.ok(antiConfig.length > 200 && writer.length > 100)
  const routes = await readFile(new URL('../../anti-cheat/plugin/Main.cs', import.meta.url), 'utf8')
  assert.doesNotMatch(routes, /password-message/)
  await mkdir(path.join(root, 'tmp'), { recursive: true })
  const dir = await mkdtemp(path.join(root, 'tmp/registration-config-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = path.join(root, 'plugins/registration/plugin/RegistrationConfig.cs').replaceAll('&', '&amp;')
  await writeFile(path.join(dir, 'Check.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><Compile Include="${source}" /><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>`)
  await writeFile(path.join(dir, 'Program.cs'), `
using Newtonsoft.Json.Linq;
using TsWebRegistration;
using Newtonsoft.Json;
using TShockAPI;
void Check(bool value, string message) { if (!value) throw new Exception(message); }
var folder = Path.Combine(args[0], "TSWeb"); Directory.CreateDirectory(folder);
var config = Path.Combine(folder, "Registration.json"); var bugfix = Path.Combine(folder, "BugFixes.json");
var legacy = Path.Combine(folder, "config.json");
var fresh = new RegistrationConfigStore(() => args[0]); fresh.Load();
Check(fresh.Current.KickPasswordMessage == RegistrationConfig.DefaultMessage && fresh.Current.LoginFix, "fresh default");
File.WriteAllText(config, new JObject { ["schema"] = 1, ["mode"] = "block", ["custom"] = 42 }.ToString());
var old = new JObject { ["启用"] = false, ["登录修复"] = true, ["密码错误提示"] = "保留提示\\n联系管理员", ["宝箱修复"] = false }.ToString();
File.WriteAllText(bugfix, old);
var original = File.ReadAllText(config);
File.WriteAllText(legacy, "{broken old file");
var store = new RegistrationConfigStore(() => args[0]);
try { store.Load(); throw new Exception("old schema accepted"); } catch (InvalidDataException) { }
Check(File.ReadAllText(config) == original && File.ReadAllText(bugfix) == old, "old files changed");
File.Delete(config); store.Load();
Check(store.Current.Mode == "default" && store.Current.LoginFix && store.Current.KickPasswordMessage == RegistrationConfig.DefaultMessage, "old sources must be ignored");
Check(File.ReadAllText(bugfix) == old, "foreign old config changed");
for (int i = 0; i < 25; i++) {
  store.Update(mode: "default", text: "before");
  Parallel.Invoke(() => store.Update(mode: "auto"), () => store.Update(text: "新的提示\\n第二行", loginFix: true));
  var disk = JObject.Parse(File.ReadAllText(config));
  Check(disk.Value<string>("mode") == "auto" && disk.Value<string>("kickPasswordMessage") == "新的提示\\n第二行" && disk.Value<bool>("loginFix"), "concurrent independent saves lost fields");
}
File.WriteAllText(bugfix, "{"); File.WriteAllText(legacy, "{");
var reopened = new RegistrationConfigStore(() => args[0]); reopened.Load();
Check(reopened.Current == store.Current, "schema 2 no longer depends on old files");
var previous = store.Current; var diskBefore = File.ReadAllText(config);
foreach (var text in new[] { "", " ", new string('x', 2001) }) {
  try { store.Update(text: text); throw new Exception("invalid accepted"); } catch (InvalidDataException) { }
  Check(store.Current == previous && File.ReadAllText(config) == diskBefore, "invalid input changed config");
}
File.Delete(config); Directory.CreateDirectory(config);
try { store.Update(text: "failed"); throw new Exception("write unexpectedly succeeded"); } catch (IOException) { } catch (UnauthorizedAccessException) { }
Check(store.Current == previous, "failed save changed memory");
Directory.Delete(config);
File.WriteAllText(config, "{}");
try { reopened.Load(); throw new Exception("missing mode accepted"); } catch (InvalidDataException) { }
Check(File.ReadAllText(config) == "{}", "broken config must never be overwritten with open registration");
Console.WriteLine("registration configuration checks passed");
${antiConfig}
public static class AntiMigration {
 public static BugFixesConfig Config = new() { Enabled = false, ChestFix = false };
 private static string ConfigPath => Path.Combine(TShockAPI.TShock.SavePath, "TSWeb", "BugFixes.json");
 public static void Persist() => WriteOwnedConfig();
${writer}
}
namespace TShockAPI { public static class TShock { public static string SavePath = ""; } }
`)
  const child = spawn('dotnet', ['run', '--project', path.join(dir, 'Check.csproj'), '-c', 'Release', '--verbosity', 'quiet', '--', dir], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''; child.stdout.on('data', chunk => { output += chunk }); child.stderr.on('data', chunk => { output += chunk })
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
  assert.equal(code, 0, output)
  assert.match(output, /registration configuration checks passed/)
})
