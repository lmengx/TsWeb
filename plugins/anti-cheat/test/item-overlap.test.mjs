import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

test("实际物品扫描、同格聚合、丢弃存箱、命令及配置写入失败", () => {
  const base = fileURLToPath(new URL("../", import.meta.url)),
    src = base + "plugin/";
  const tmp = path.resolve(base, "../../tmp");
  fs.mkdirSync(tmp, { recursive: true });
  const dest = fs.mkdtempSync(path.join(tmp, "ac-overlap-")) + path.sep;
  fs.mkdirSync(dest, { recursive: true });
  const read = (p) => fs.readFileSync(p, "utf8").replaceAll("\r\n", "\n");
  const file = (f) => read(src + f);
  const ac = file("AntiCheat.cs"),
    item = file("item-restrict.cs"),
    handler = file("ItemConfigHandler.cs");
  function take(source, begin, end) {
    const i = source.indexOf(begin),
      j = source.indexOf(end, i);
    assert.ok(i >= 0 && j > i, begin);
    return source.slice(i, j);
  }
  const fixture = read(base + "test/fixtures/duration-dispatch.cs");
  const write = (f, data) => fs.writeFileSync(dest + f, data);
  write(
    "Audit.csproj",
    '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3"/></ItemGroup></Project>',
  );

  write("Fixed.cs", read(base + "test/fixtures/fixed-only.cs"));
  write("BanDuration.cs", read(src + "BanDuration.cs"));
  write("BroadcastText.cs", read(src + "BroadcastText.cs"));
  write("SeedPolicy.cs", read(src + "SeedPolicy.cs"));
  write("World.cs", read(base + "test/fixtures/seed-world.cs"));
  write(
    "Game.cs",
    `using System.ComponentModel;using Newtonsoft.Json;using Terraria;using TShockAPI;
namespace TShockData {
${take(ac, "public class AntiCheatConfig", "public static class AntiCheat")}
public static class AntiCheat {
 private static readonly object ConfigLock=new();
 public static AntiCheatConfig _config=new();
 public static string ConfigPath=Path.Combine(AppContext.BaseDirectory,"blocked");
 public static string GetItemName(int id)=>"ID"+id;
 ${take(ac, "private static void WriteAtomic", "public static string GetItemName")}
}
public static class ItemConfigHandler {
 ${take(handler, "public static AntiCheatConfig GetItemConfig", "public static object GetItemConfigApi")}
}
${take(item, "public class RestrictedItem", "public static class ItemDetection")}
public static class ItemDetection {
 ${take(item, "public static List<RestrictedItem> RefreshRestrictedItems", "private static void ConfiscateOnlineItems")}
 private static void ConfiscateOnlineItems(TSPlayer p,List<CheatResult> r) {}
 ${take(item, "internal static void ExecuteAggregatedViolations", "public static List<CheatResult> ScanOfflinePlayer")}
}
${take(ac, "public class ViolationEntry", "/// <summary>")}
 public static string lastReason="";
 public static int calls=0,bans=0;
 public static void ExecuteOnlineViolations(TSPlayer p,string method,List<ViolationEntry> entries,string name,int duration,string? operation=null) {lastReason=BuildReason(entries)+" "+BuildViolationTagText(entries);}
 public static void ExecuteOnlineViolation(TSPlayer player, string method, string playerName="", int itemId=0, string itemName="", int projId=0,int stack=0,int allowedStack=0,int banDurationMinutes=0,string? operation=null) {calls++;if(method=="ban")bans++;}
 ${take(ac, "private static string BuildViolationTagText", "/// <summary>")}
 ${take(ac, "private static string BuildReason(List", "public static void ExecuteViolation(")}
}
public record InventoryData(int netID,int stack,int slot);
public static class InventoryReader {
 public static List<InventoryData> Items=[];
 public static List<InventoryData> GetOnlinePlayerInventory(TSPlayer p)=>Items;
}
public static class AntiCheatLog { public static void Record(string player,int account,string category,string method,string description,int item=0,string name=""){} }
public static class RestrictionProgress {public static bool IsRestricted(string stage)=>true;}
${item.slice(item.indexOf("public static class ItemRestrict"))}
${fixture.slice(fixture.lastIndexOf("namespace Terraria\n"))}
`,
  );
  write(
    "Program.cs",
    `using TShockData;using TShockAPI;using Newtonsoft.Json;
var config=JsonConvert.DeserializeObject<AntiCheatConfig>(File.ReadAllText(args[0]))!;
config.Enabled=true;
config.ConfiscateItems=false;
AntiCheat._config=config;
var player=new TSPlayer();
Console.WriteLine("active entries: "+ItemDetection.RefreshRestrictedItems().Count);
ItemRestrict.Initialize();
var legacy = JsonConvert.DeserializeObject<AntiCheatConfig>("{}")!;
if (!legacy.CheckChestItems || !legacy.CheckDroppedItems || legacy.ReviewHeldItems)
 throw new Exception("legacy switch defaults");
foreach (bool enabled in new[]{false,true})
foreach (bool chest in new[]{false,true})
foreach (bool drop in new[]{false,true}) {
 config.Enabled=enabled; config.CheckChestItems=chest; config.CheckDroppedItems=drop;
 config.ReviewHeldItems=false; config.AutoScan=false;
 var restored=JsonConvert.DeserializeObject<AntiCheatConfig>(JsonConvert.SerializeObject(config))!;
 if(restored.CheckChestItems!=chest || restored.CheckDroppedItems!=drop) throw new Exception("switch roundtrip");
 ViolationExecutor.calls=0;
 var d=new GetDataHandlers.ItemDropEventArgs{Type=29,Stacks=1000,Player=player};
 var c=new GetDataHandlers.ChestItemEventArgs{Type=29,Stacks=1000,Player=player};
 GetDataHandlers.ItemDrop.Invoke(d);
 if (d.Handled!=(enabled&&drop) || ViolationExecutor.calls!=(enabled&&drop?1:0)) throw new Exception("independent drop");
 ViolationExecutor.calls=0;
 GetDataHandlers.ChestItemChange.Invoke(c);
 if (c.Handled!=(enabled&&chest) || ViolationExecutor.calls!=(enabled&&chest?1:0)) throw new Exception("independent chest");
 if(ItemDetection.CheckItem(player,29,1000).Any()!=enabled) throw new Exception("inventory check");
}
for(int i=0;i<50;++i)ItemDetection.CheckItem(player,1,1);
long before=GC.GetAllocatedBytesForCurrentThread();
for(int i=0;i<1000;++i)ItemDetection.CheckItem(player,1,1);
Console.WriteLine("allocated per unmatched check, bytes: "+(GC.GetAllocatedBytesForCurrentThread()-before)/1000);
foreach(var (id,count) in new[]{(29,1000),(74,1000),(561,1),(2535,1)}){
 InventoryReader.Items=[new(id,count,0)];
 var rows=ItemDetection.ScanOnlinePlayer(player);
 Console.WriteLine($"ID {id} one slot x{count}: {rows.Count} hits, {ViolationExecutor.lastReason}");
 ViolationExecutor.calls=ViolationExecutor.bans=0;
 GetDataHandlers.ItemDrop.Invoke(new(){Type=id,Player=player,Stacks=count});
 Console.WriteLine("drop dispatch calls: "+ViolationExecutor.calls+", ban calls: "+ViolationExecutor.bans);
 ViolationExecutor.calls=ViolationExecutor.bans=0;
 GetDataHandlers.ChestItemChange.Invoke(new(){Type=id,Player=player,Stacks=count});
 Console.WriteLine("chest dispatch calls: "+ViolationExecutor.calls+", ban calls: "+ViolationExecutor.bans);
}
InventoryReader.Items=[new(29,1000,0),new(29,1000,1)];
ItemDetection.ScanOnlinePlayer(player);
Console.WriteLine("two slots: "+ViolationExecutor.lastReason);
config.Restrictions=[new(){Items=[new(){ID=29,Stack=1,Method="/bc CaseABC {playername}"}]}];
Console.WriteLine("command received: "+ItemDetection.CheckItem(player,29,1).Single().Method);
config.Restrictions=[new(){Items=[JsonConvert.DeserializeObject<RestrictedItem>("{'id':29,'stack':10,'method':'BAN','banDurationMinutes':60}")!]}];
var rule=ItemDetection.CheckItem(player,29,10).Single();
Console.WriteLine("resaved legacy action: "+rule.Method+", minutes: "+rule.BanDurationMinutes);
AntiCheat._config=new(){Enabled=false};
Directory.CreateDirectory(AntiCheat.ConfigPath);
Console.WriteLine($"unwritable path: reported={ItemConfigHandler.SaveItemConfig(config)}, memoryEnabled={AntiCheat.GetConfig().Enabled}, fileExists={File.Exists(AntiCheat.ConfigPath)}");
AntiCheat.ConfigPath=Path.Combine(AppContext.BaseDirectory,"valid.json");
File.WriteAllText(AntiCheat.ConfigPath,"{}");
if(!ItemConfigHandler.SaveItemConfig(config) || !JsonConvert.DeserializeObject<AntiCheatConfig>(File.ReadAllText(AntiCheat.ConfigPath))!.Enabled) throw new Exception("save");
if(Directory.GetFiles(AppContext.BaseDirectory,"*.tmp").Length!=0) throw new Exception("temp file leaked");
`,
  );
  const res = execFileSync(
    "dotnet",
    [
      "run",
      "--project",
      dest + "Audit.csproj",
      "-c",
      "Release",
      "-p:NuGetAudit=false",
      "--",
      path.resolve(base + "resources/物品违禁.json"),
    ],
    { cwd: process.cwd(), windowsHide: true, encoding: "utf8" },
  );
  const lines = res.trim().split(/\r?\n/);
  for (const [id, count] of [
    [29, 1000],
    [74, 1000],
    [561, 1],
    [2535, 1],
  ]) {
    const i = lines.findIndex((line) =>
      line.startsWith("ID " + id + " one slot"),
    );
    assert.ok(
      i >= 0 && lines[i].includes("持有ID" + id + "×" + count + "（单格阈值 "),
      res,
    );
    assert.match(lines[i + 1], /drop dispatch calls: 1, ban calls: 1$/);
    assert.match(lines[i + 2], /chest dispatch calls: 1, ban calls: 1$/);
  }
  assert.ok(res.includes("two slots: 持有ID29×2000（2 格合计），"), res);
  assert.ok(res.includes("[i:29]×2000（2 格合计）"), res);
  assert.ok(res.includes("[i:29]×1000，超过当前阶段合理值"), res);
  assert.ok(res.includes("command received: /bc CaseABC {playername}"), res);
  assert.ok(res.includes("resaved legacy action: ban, minutes: 60"), res);
  assert.ok(
    res.includes(
      "unwritable path: reported=False, memoryEnabled=False, fileExists=False",
    ),
    res,
  );
  const allocation = lines.find((line) =>
    line.startsWith("allocated per unmatched check"),
  );
  console.log(allocation);
  assert.ok(Number(allocation.split(": ")[1]) < 1024);
});
