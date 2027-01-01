import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
test('game config: clean initialization, atomic save, automatic migration, concurrency and fail-closed conditions', { timeout: 300000 }, async t => {
  const source=fileURLToPath(new URL('../plugin/ShopUIConfig.cs',import.meta.url));
  const code=fs.readFileSync(source,'utf8'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'shopui-config-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.copyFileSync(path.join(path.dirname(source),'ShopLayout.cs'),path.join(dir,'ShopLayout.cs'));
  const symbols=type=>[...new Set([...code.matchAll(new RegExp(`\\b${type}\\.(\\w+)`,'g'))].map(m=>m[1]))];
  const constants=type=>symbols(type).map((name,n)=>`public const int ${name} = ${name==='Count'?32767:20000+n};`).join('');
  const flags=symbols('NPC').map(name=>`public static bool ${name};`).join('');
  fs.writeFileSync(path.join(dir,'Stubs.cs'),`
namespace Rests { public sealed class Stub {} }
namespace Terraria { public sealed class Item { public int maxStack=9999;public void SetDefaults(int id){} }
public static class NPC { ${flags} }
public static class Main { public static bool hardMode;public static Tracker BestiaryTracker=new(); }
public sealed class Tracker { public Kills Kills=new(); } public sealed class Kills {public int GetKillCount(string id)=>0;}
public static class Lang { public static string GetNPCNameValue(int id)=>"npc"; } }
namespace Terraria.ID {public static class ItemID {${constants('ItemID')}} public static class NPCID {${constants('NPCID')}}
public static class ContentSamples {public static Dictionary<int,string> NpcBestiaryCreditIdsByNpcNetIds=new();}}
namespace TShockAPI {public static class TShock {public static string SavePath="";public static Logger Log=new();}public sealed class Logger { public void ConsoleError(string s){} public void ConsoleInfo(string s){} } }
namespace TsWebShopUI { public sealed class ShopException(int status,string message):Exception(message){public int Status{get;}=status;}
public static partial class ShopUICore {
    private static Dictionary<int,int> _currentShop = new();
    public static int[] Slots = new int[40];
    public static bool Closed;
    private static void SyncShopSlot(int who,byte slot,short item,short stack,byte prefix,int value,bool once) => Slots[slot]=item;
    private static void RemoveMerchant(int who,bool closeChat) => Closed=closeChat;
    public static int Render() { ApplyShop(0); return _currentShop.GetValueOrDefault(0); }
    public static bool Offers(int index) => BuildGoods(index).Count>0;
    public static int Reloads;public static void ReloadConfig(ShopUIConfig previous)=>Reloads++; } }
`);
  fs.writeFileSync(path.join(dir,'Program.cs'),`
using TsWebShopUI;using TShockAPI;using Newtonsoft.Json;using Newtonsoft.Json.Linq;
static void Check(bool ok,string message){if(!ok)throw new Exception(message);}
static void Reject(Action f,int status){try{f();throw new Exception("Unexpected success");}catch(ShopException e){Check(e.Status==status,"Wrong status");}}
TShock.SavePath=Path.Combine(args[0],"save");
var file=ShopUIConfigManager.ConfigPath;Directory.CreateDirectory(Path.GetDirectoryName(file)!);
File.WriteAllText(file,"{}");ShopUIConfigManager.EnsureLoaded();
Check(ShopUIConfigManager.LoadError?.Contains("商店未启用")==true && !ShopUIConfigManager.GetConfig().enabled,"First failure must clearly report disabled state");
Check(File.ReadAllText(file)=="{}","Invalid input was rewritten");File.Delete(file);
ShopUIConfigManager.LoadConfig();
Check(ShopUIConfigManager.LoadError==null,"Fresh defaults rejected: "+ShopUIConfigManager.LoadError);
Check(File.Exists(file),"Fresh defaults not persisted");
var fresh=ShopUIConfigManager.GetConfig();ShopUIConfigManager.Validate(fresh,true);
Check(fresh.enabled && fresh.shops.Count==4,"Fresh default shops missing");
Check(fresh.shops.Select(s=>s.key).Distinct().Count()==4,"Default keys not unique");
Check(fresh.shops.All(s=>s.items.Select(i=>i.slot).SequenceEqual(Enumerable.Range(0,s.items.Count))),"Default item slots not explicit");
var freshBytes=File.ReadAllText(file);ShopUIConfigManager.LoadConfig();
Check(ShopUIConfigManager.LoadError==null && File.ReadAllText(file)==freshBytes,"Current defaults do not survive read-only reload");

var layout=ShopUIConfigManager.Current;
layout.shops[0].visibilityCondition=new(){type="prehardmode"};
layout.shops[1].visibilityCondition=new(){type="hardmode"};
layout.shops[2].visibilityCondition=new(){type="beforeBoss",flag="downedBoss1"};
layout.shops[3].visibilityCondition=new(){type="boss",flag="downedBoss1"};
for(int i=0;i<4;i++) {
    layout.shops[i].items=[new(){slot=8,itemId=100+i}];
    layout.statueControls[i].slot=31+2*i;
    layout.statueControls[i].statueItemId=200+i;
}
layout.statueControls.Reverse();
ShopUIConfigManager.Validate(layout,true);
var savedLayout=JsonConvert.SerializeObject(layout);
var slots=ShopUICore.Slots;
Check(ShopUICore.Render()==0 && slots[8]==100 && slots[31]==200 && slots[33]==202 && slots[35]==0 && slots[37]==0,"Early shops not compacted in slot order");
Check(!ShopUICore.Offers(1),"Hidden shop still sells items");
Terraria.Main.hardMode=true;
Check(ShopUICore.Render()==1 && slots[8]==101 && slots[31]==201 && slots[33]==202,"Fallback failed on hardmode");
Terraria.NPC.downedBoss1=true;
Check(ShopUICore.Render()==1 && slots[33]==203 && !ShopUICore.Offers(2),"Boss progression or retained selection failed");
Check(JsonConvert.SerializeObject(layout)==savedLayout,"Visibility changed saved layout");
layout.shops[1].visibilityCondition=new(){type="never"};
Check(ShopUICore.Render()==3 && slots[31]==203 && slots[33]==0,"Old icon was not cleared");
layout.shops[3].visibilityCondition=new(){type="never"};
Check(layout.ResolveShop(0)==-1,"No visible shops expected");
ShopUICore.Render(); Check(ShopUICore.Closed,"Empty shop was left open");
layout.shops[0].visibilityCondition=new(){type="beforeBoss",flag="typo"};
Reject(()=>ShopUIConfigManager.Validate(layout,true),400);
Check(!layout.IsVisible(0),"Unknown Boss opened shop");
ShopUIConfigManager.LoadConfig();
var legacy="""{"enabled":true,"summonItemId":3500,"unlockCondition":{"type":"always"},"shops":[{"name":"旧商店","items":[{"itemId":1,"price":100,"stack":1,"condition":{"type":"always"}}]}],"statueControls":[{"slot":39,"statueItemId":463,"targetShopIndex":0,"name":"入口"}]}""";
File.WriteAllText(file,legacy);ShopUIConfigManager.LoadConfig();
string[] Backups()=>Directory.GetFiles(Path.GetDirectoryName(file)!,"shopui_config.json.before-shopui-*.bak");
Check(ShopUIConfigManager.LoadError==null,"Legacy config rejected: "+ShopUIConfigManager.LoadError);
var initialBackup=Backups().Single();
Check(File.ReadAllText(initialBackup)==legacy,"Legacy original not backed up");
var migrated=ShopUIConfigManager.GetConfig().shops.Single();
Check(migrated.key=="legacy-0" && migrated.items.Single().slot==0 && migrated.visibilityCondition.type=="always","Missing legacy fields");
var mixed=JObject.Parse(legacy);
mixed["shops"]![0]!["key"]="";
mixed["shops"]![0]!["items"]!.Last!["slot"]=-1;
((JArray)mixed["shops"]![0]!["items"]!).Add(new JObject { ["slot"]=0, ["itemId"]=2 });
((JArray)mixed["shops"]!).Add(JObject.Parse("""{"key":"legacy-0","name":"保留","items":[{"slot":39,"itemId":10}],"visibilityCondition":{"type":"never"}}"""));
((JObject)mixed["statueControls"]![0]!).Remove("slot");
((JArray)mixed["statueControls"]!).Add(JObject.Parse("""{"statueItemId":469,"targetShopIndex":1}"""));
File.WriteAllText(file,mixed.ToString());ShopUIConfigManager.LoadConfig();
var partial=ShopUIConfigManager.GetConfig();
Check(ShopUIConfigManager.LoadError==null && partial.shops[0].key=="legacy-0-1" && partial.shops[0].items[0].slot==1,"Mixed legacy collision");
Check(partial.shops[1].key=="legacy-0" && !partial.IsVisible(1) && partial.statueControls.Select(c=>c.slot).SequenceEqual(new[]{37,38}),"Mixed controls or visibility lost");
Check(Backups().Length==2 && File.ReadAllText(initialBackup)==legacy,"Overwrote existing backup");

var previous=JObject.Parse(freshBytes);
foreach(JObject shop in previous["shops"]!) shop.Remove("visibilityCondition");
previous["shops"]![0]!["items"]![0]!["price"]=76543;
previous["customMetadata"]="unchanged";
var previousBytes=System.Text.Encoding.UTF8.GetBytes(previous.ToString());
File.WriteAllBytes(file,previousBytes);ShopUIConfigManager.LoadConfig();
Check(ShopUIConfigManager.LoadError==null,"1.0.8 config rejected: "+ShopUIConfigManager.LoadError);
Check(Backups().Length==3 && Backups().Any(path=>File.ReadAllBytes(path).SequenceEqual(previousBytes)),"No exact 1.0.8 backup");
var upgradedText=File.ReadAllText(file);
var upgraded=JObject.Parse(upgradedText);
foreach(JObject shop in upgraded["shops"]!) {
    Check((string?)shop["visibilityCondition"]?["type"]=="always","Older shops must remain visible");
    shop.Remove("visibilityCondition");
}
Check(JToken.DeepEquals(previous,upgraded),"Changed unrelated fields during upgrade");
var migratedRevision=ShopUIConfigManager.Revision;
ShopUIConfigManager.LoadConfig();
Check(ShopUIConfigManager.LoadError==null && ShopUIConfigManager.Revision==migratedRevision && Backups().Length==3 && File.ReadAllText(file)==upgradedText,"Repeated migration changed config");
var conflict=JObject.Parse(legacy);conflict["shops"]![0]!["items"]![0]!["slot"]=39;
var full=JObject.Parse(legacy);
var crowded=(JArray)full["shops"]![0]!["items"]!;
while(crowded.Count<40) crowded.Add(crowded[0].DeepClone());
foreach(var bad in new[]{full.ToString(),conflict.ToString(),legacy.Replace("always","unknown"),legacy.Replace("100","-1"),legacy+" broken"}) {
    File.WriteAllText(file,bad);ShopUIConfigManager.LoadConfig();
    Check(ShopUIConfigManager.LoadError!=null && File.ReadAllText(file)==bad && Backups().Length==3 && ShopUIConfigManager.Revision==migratedRevision,"Invalid migration changed file or live config");
}
var valid=Newtonsoft.Json.Linq.JObject.Parse(legacy);valid["shops"]![0]!["key"]="current";valid["shops"]![0]!["items"]![0]!["slot"]=0;
File.WriteAllText(file,valid.ToString());ShopUIConfigManager.LoadConfig();Check(ShopUIConfigManager.LoadError==null,"Current config rejected");
var clone=ShopUIConfigManager.GetConfig();clone.enabled=false;Check(ShopUIConfigManager.GetConfig().enabled,"Public snapshot is mutable");
Check(ShopUIConfigManager.Current.IsVisible(0),"Missing visibility condition hid existing shop");
var revision=ShopUIConfigManager.Revision;var next=ShopUIConfigManager.GetConfig();next.shops[0].items[0].price=1234;
next.shops[0].visibilityCondition=new(){type="beforeBoss",flag="downedBoss1"};
ShopUIConfigManager.Commit(next,revision);Check(ShopUICore.Reloads==1,"No main-thread apply");Check(ShopUIConfigManager.GetConfig().shops[0].items[0].price==1234,"Commit missing");
ShopUIConfigManager.LoadConfig();
Check(!ShopUIConfigManager.Current.IsVisible(0),"Visibility lost after save and reload");
Reject(()=>ShopUIConfigManager.Commit(next,revision),409);
var invalid=ShopUIConfigManager.GetConfig();invalid.shops[0].items[0].stack=40000;
Reject(()=>ShopUIConfigManager.Commit(invalid,ShopUIConfigManager.Revision),400);Check(ShopUICore.Reloads==1,"Invalid config applied");
invalid.shops[0].items[0].stack=10000;Reject(()=>ShopUIConfigManager.Commit(invalid,ShopUIConfigManager.Revision),400);
Check(!ShopUIConfigManager.EvalCondition(new(){type="typo"}),"Unknown condition unlocked");
Check(!ShopUIConfigManager.EvalCondition(new(){type="boss",flag="typo"}),"Unknown boss unlocked");
var bytes=File.ReadAllText(file);var before=ShopUIConfigManager.Revision;
using(var handle=new FileStream(file,FileMode.Open,FileAccess.ReadWrite,FileShare.None)){
try{ShopUIConfigManager.Commit(next,before);throw new Exception("Locked disk accepted");}catch(IOException){}
Check(ShopUIConfigManager.Revision==before,"Memory changed after disk failure");}
Check(File.ReadAllText(file)==bytes,"Disk changed after failed save");
File.WriteAllText(file,bytes+" ");Reject(()=>ShopUIConfigManager.Commit(next,before),409);
File.WriteAllText(file,"broken");ShopUIConfigManager.LoadConfig();Check(ShopUIConfigManager.LoadError!=null,"Corrupt disk was silent");Check(ShopUIConfigManager.Revision==before,"Corrupt disk replaced last good config");
Console.WriteLine("shopui game config checks passed");
`);
  fs.writeFileSync(path.join(dir,'Checks.csproj'),`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup><ItemGroup><Compile Include="${source.replaceAll('&','&amp;')}"/><PackageReference Include="Newtonsoft.Json" Version="13.0.3"/></ItemGroup></Project>`);
  const child=spawn('dotnet',['run','--project',path.join(dir,'Checks.csproj'),'-c','Release','--verbosity','quiet','--',dir],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',c=>output+=c);child.stderr.on('data',c=>output+=c);
  const status=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
  assert.equal(status,0,output);assert.match(output,/shopui game config checks passed/);
});
