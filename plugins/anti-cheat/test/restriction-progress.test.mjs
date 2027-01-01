import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
test('物品和弹幕限制只看世界进度，拒绝用时间计划覆盖击杀或进度标志', { timeout: 300000 }, () => {
  fs.mkdirSync(path.join(root, 'tmp'), { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'tmp/restriction-progress-'))
  const source = path.join(root, 'plugins/anti-cheat/plugin/RestrictionProgress.cs').replaceAll('&', '&amp;')
  for (const file of [source, path.join(path.dirname(source), 'Main.cs')])
    assert.doesNotMatch(fs.readFileSync(file,'utf8'), /RestrictionProgress\.Load|TimeSchedule|TimeLockEnabled|boss_config\.json|["']BossLimit["']/)
  const world = path.join(root, 'shared/WorldProgress.cs').replaceAll('&', '&amp;')
  const stubs = path.join(root, 'plugins/anti-cheat/test/fixtures/progress-world.cs').replaceAll('&', '&amp;')
  fs.writeFileSync(path.join(dir, 'Checks.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
    <ItemGroup><Compile Include="${source}" /><Compile Include="${world}" /><Compile Include="${stubs}" /><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>`)
  fs.writeFileSync(path.join(dir, 'Program.cs'), `using TShockData;
using Newtonsoft.Json;
using Terraria;
using Terraria.ID;
class Program {
  static void Check(bool ok, string text) { if (!ok) throw new Exception(text); }
  static void Main(string[] args) {
    TShockAPI.TShock.SavePath = args[0];
    Check(RestrictionProgress.IsRestricted("始终生效"), "always enabled");
    Check(!RestrictionProgress.IsRestricted(null) && !RestrictionProgress.IsRestricted(""), "empty progress safe");
    bool Locked(string name) => RestrictionProgress.IsRestricted(name);
    var kills = Terraria.Main.BestiaryTracker.Kills;
    Check(Locked("血肉墙") && Locked("任意三王") && Locked("任意邪恶Boss"), "fresh world");
    kills.Add(NPCID.WallofFlesh);
    Check(!Locked("血肉墙"), "kill without hardmode");
    kills.Clear();
    Terraria.Main.hardMode = true;
    Check(!Locked("血肉墙"), "hardmode without a recorded kill (too easy)");
    kills.Unavailable = true;
    Check(!Locked("血肉墙") && Locked("史莱姆王"), "unavailable bestiary preserves flags and unknown kills");
    kills.Unavailable = false;
    NPC.downedBoss1 = true;
    Check(!Locked("克苏鲁之眼") && Locked("任意邪恶Boss"), "ordinary flag, not an evil boss");
    NPC.downedBoss2 = true;
    Check(!Locked("任意邪恶Boss"), "shared evil flag");
    kills.Add(NPCID.BrainofCthulhu);
    Check(!Locked("克苏鲁之脑") && Locked("世界吞噬者"), "shared flag cannot identify the other boss");
    NPC.downedBoss2 = false;
    Check(!Locked("任意邪恶Boss"), "brain kills without flag");
    kills.Clear(); kills.Add(NPCID.EaterofWorldsHead);
    Check(!Locked("任意邪恶Boss") && Locked("克苏鲁之脑"), "eater kills without flag");
    kills.Clear();
    foreach (int id in new[] { NPCID.TheDestroyer, NPCID.Retinazer, NPCID.SkeletronPrime }) {
      kills.Add(id);
      Check(!Locked("任意三王"), "one mechanical kill " + id);
      kills.Clear();
    }
    NPC.downedMechBossAny = true;
    Check(!Locked("任意三王") && Locked("毁灭者"), "aggregate flag never unlocks an individual mech");
    Check(Locked("全部三王"), "shared any flag cannot complete all three");
    NPC.downedMechBossAny = false;
    for (int mask=0; mask<8; mask++) {
      NPC.downedMechBoss1=(mask&1)!=0;
      NPC.downedMechBoss2=(mask&2)!=0;
      NPC.downedMechBoss3=(mask&4)!=0;
      Check(Locked("全部三王")== (mask!=7) && Locked("任意三王")== (mask==0), "mechanical flags "+mask);
    }
    NPC.downedMechBoss1=NPC.downedMechBoss2=NPC.downedMechBoss3=false;
    kills.Add(NPCID.TheDestroyer); kills.Add(NPCID.SkeletronPrime);
    Check(Locked("全部三王"), "two kills are insufficient");
    NPC.downedMechBoss2=true;
    Check(!Locked("全部三王"), "independent evidence can be mixed");
    NPC.downedMechBoss2=false;
    kills.Add(NPCID.Retinazer);
    Check(!Locked("全部三王"), "three recorded kills");
    kills.Clear();
    Check(Locked("全部三王"), "reset progress");
    NPC.downedMechBoss2 = true;
    Check(!Locked("任意三王") && !Locked("双子魔眼") && Locked("机械骷髅王"), "individual mech flag");
    NPC.downedMechBoss2 = false;
    Check(Locked("任意三王") && Locked("任意邪恶Boss"), "world state is re-read");
    Check(RestrictionProgress.IsRestricted("史莱姆王") && !RestrictionProgress.IsRestricted("血肉墙"), "world fallback");
    var directory = Path.Combine(args[0], "TSWeb"); Directory.CreateDirectory(directory);
    var file = Path.Combine(directory, "BossLimit", "config.json"); Directory.CreateDirectory(Path.GetDirectoryName(file)!);
    void Write(DateTime start, bool enabled = true) => File.WriteAllText(file, JsonConvert.SerializeObject(new {
      TimeLockEnabled = enabled, ServerStartTime = start.ToString("yyyy-MM-dd HH:mm:ss"),
      TimeSchedule = new[] { new { Name = "血肉墙", Day = 1, Time = "00:00" } }
    }));
    Write(DateTime.Now.AddDays(2));
    var original = File.ReadAllBytes(file);
    Terraria.Main.hardMode = true;
    Check(!Locked("血肉墙"), "future schedule cannot override too easy hardmode");
    Terraria.Main.hardMode = false;
    Check(Locked("血肉墙"), "fresh world with future schedule");
    kills.Add(NPCID.WallofFlesh);
    Check(!Locked("血肉墙"), "future schedule cannot override a recorded kill");
    Check(File.ReadAllBytes(file).SequenceEqual(original), "no changes to BossLimit");
    kills.Clear();
    Write(DateTime.Now.AddDays(-3));
    Check(Locked("血肉墙"), "expired schedule cannot unlock without world progress");
    File.WriteAllText(file, "{");
    Check(Locked("血肉墙") && TShockAPI.TShock.Log.Errors == 0, "never read invalid schedule");
    Console.WriteLine("restriction progress checks passed");
  }
}
namespace TShockAPI {
  public static class TShock { public static string SavePath = ""; public static LogStub Log = new(); }
  public class LogStub { public int Errors; public void ConsoleError(string text) => Errors++; }
}

`)
  const result = spawnSync('dotnet', ['run', '--project', path.join(dir, 'Checks.csproj'), '-c', 'Release', '--verbosity', 'quiet', '--', dir], { cwd: root, encoding: 'utf8', timeout: 240000 })
  assert.equal(result.error, undefined, String(result.error))
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /restriction progress checks passed/)
})
