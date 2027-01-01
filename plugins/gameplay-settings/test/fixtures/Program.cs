using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Reflection;
using TsWebGameplay;
using TsWeb.GameInfo;
using TShockAPI;
using TerrariaApi.Server;
using Terraria.DataStructures;
using Terraria;
int checks=0;
void Check(bool b,string label) { if(!b) throw new Exception(label); checks++; }
void Reject(Action action,int status) { try {action();throw new Exception("expected rejection");} catch(GameplayException e) {Check(e.Status==status,"correct status");} }
var file=Path.Combine(args[0],"state.json"); var store=new GameplayStateStore(file);
WorldSnapshot World(string id)=>new(true,id,"Test");
var accounts=Enumerable.Range(1,103).ToDictionary(id=>id,id=>"player"+id);
var empty=new Dictionary<int,string>();
store.Observe(new(false,null,""),accounts);Check(store.State.Revision==0,"not ready never persists");
Check(WorldIdentity.Compare(null,World("0"))==WorldComparison.FirstSeen,"zero world is valid");
Check(WorldIdentity.Compare("0",World("0"))==WorldComparison.Unchanged,"restart unchanged");
Check(WorldIdentity.Compare("0",World("1"))==WorldComparison.Changed,"replacement changed");
var config=new GameplayConfig("mediumcore","randomTeams");
store.Operate("initial-operation",0,"0",World("0"),accounts,config,"admin");
var counts=Enumerable.Range(1,5).Select(t=>store.State.Assignments.Values.Count(a=>a.Team==t)).ToArray();
Check(counts.Max()-counts.Min()<=1 && counts.Sum()==103,"balanced total allocation");
var oldTeam=store.State.Assignments[1].Team;
store.Observe(World("0"),new Dictionary<int,string>{{1,"renamed"}});Check(store.State.Assignments[1].Team==oldTeam,"renames stable");
var before=store.State.Revision;store=new(file);Check(store.State.Assignments.Count==103,"restart persistence");
store.Observe(World("1"),empty,false);Check(store.State.Generation==0 && store.State.TeamWorldId=="0","environment conflict defers reset");
store.Observe(World("1"),accounts);Check(store.State.Generation==1 && store.State.TeamWorldId=="1","world auto reset");
Check(Directory.GetFiles(Path.Combine(args[0],"backups"),"teams-*.json").Length==1,"previous round archived");
store.Operate("disable-auto-reset",store.State.Revision,"1",World("1"),accounts,config with {ResetRandomTeamsOnWorldChange=false},"admin");
store.Observe(World("2"),accounts);Check(store.State.Generation==1 && store.State.TeamWorldId=="1","disabled reset retains world anchor");
store.Operate("enable-auto-reset",store.State.Revision,"2",World("2"),accounts,config,"admin");Check(store.State.Generation==2,"reenable catches pending change");
var rev=store.State.Revision;
var op=store.Operate("manual-reset-op-1",rev,"2",World("2"),accounts,null,"admin");
store=new(file);store.Operate("manual-reset-op-1",rev,"2",World("9"),accounts,null,"admin");
Check(store.State.Generation==3 && store.State.Revision==rev+1,"same operation idempotent across restart and world change");
Reject(()=>store.Operate("manual-reset-op-1",rev,"2",World("2"),accounts,config,"admin"),409);
Reject(()=>store.Operate("stale-revision-op",rev,"2",World("2"),accounts,null,"admin"),409);
Reject(()=>store.Operate("stale-world-id-op",store.State.Revision,"1",World("2"),accounts,null,"admin"),409);
var serialized=JsonConvert.SerializeObject(config);Check(serialized.Contains("deathMode")&&!serialized.Contains("DeathMode"),"REST camelCase config");
var locked=Path.Combine(args[0],"locked");File.WriteAllText(locked,"file prevents directory creation");var failing=new GameplayStateStore(Path.Combine(locked,"state.json"));
try {failing.Operate("write-failure-op",0,"0",World("0"),accounts,config,"admin");throw new Exception("expected io");} catch(IOException) {}
Check(failing.State.Revision==0 && failing.State.Assignments.Count==0,"failed write leaves memory unchanged");
var saved=File.ReadAllText(file);File.WriteAllText(file,"broken");try { _=new GameplayStateStore(file);throw new Exception("expected corruption rejection"); } catch(JsonException) {}
Check(File.ReadAllText(file)=="broken","corrupt state never overwritten");File.WriteAllText(file,saved);
File.WriteAllText(file,"{}");try{_=new GameplayStateStore(file);throw new Exception("expected incomplete file rejection");}catch(JsonException){}
Check(File.ReadAllText(file)=="{}","incomplete state never replaced with defaults");File.WriteAllText(file,saved);

// Simulate a v1.0 disk snapshot, including its historic before/after configs.
var legacy=JObject.Parse(saved);((JObject)legacy["config"]!).Remove("mediumcoreDrops");
foreach(var history in legacy["operations"]!) foreach(string key in new[]{"beforeConfig","afterConfig"}) ((JObject)history[key]!).Remove("mediumcoreDrops");
var oldRequest=JObject.FromObject(new {kind="save",revision=0L,worldId="0",config},JsonSerializer.Create(GameplayStateStore.Json));
((JObject)oldRequest["config"]!).Remove("mediumcoreDrops");
var first=legacy["operations"]!.First!;first["fingerprint"]=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(oldRequest.ToString(Formatting.None))));
File.WriteAllText(file,legacy.ToString());
try { _=new GameplayStateStore(file);throw new Exception("old snapshot accepted"); } catch(JsonException) {}
Check(File.ReadAllText(file)==legacy.ToString(),"old snapshot rewritten");
File.WriteAllText(file,saved);store=new(file);
var custom=config with {MediumcoreDrops=new(){Enabled=true,Inventory=new(10,3),Equipment=new(10,7)}};
store.Operate("advanced-save-op-1",store.State.Revision,"2",World("2"),accounts,custom,"admin");store=new(file);
Check(store.State.Config.DeathMode==custom.DeathMode && store.State.Config.PvpMode==custom.PvpMode &&
 store.State.Config.HardcoreAccountDeath==custom.HardcoreAccountDeath && store.State.Config.MediumcoreDrops==custom.MediumcoreDrops &&
 store.State.Config.EnabledTeams.SequenceEqual(custom.EnabledTeams),"custom rules persist");
foreach(var pair in new[]{new KeepRange(-1,0),new(51,0),new(1,2),new(1,-1)}) Reject(()=>new MediumcoreDropRules{Inventory=pair}.Validate(),400);
new MediumcoreDropRules{Inventory=new(0,0),Equipment=new(0,0)}.Validate();

// v1.1 history converts counts but stays off until explicitly enabled.
var v11=JObject.Parse(File.ReadAllText(file));
var oldRules=JObject.Parse("{\"inventory\":{\"range\":10,\"drop\":3},\"armor\":{\"range\":3,\"drop\":1},\"accessories\":{\"range\":7,\"drop\":2}}");
v11["config"]!["mediumcoreDrops"]=oldRules;
var latest=v11["operations"]!.Last!;latest["afterConfig"]!["mediumcoreDrops"]=oldRules.DeepClone();
var oldV11Request=JObject.FromObject(new{kind="save",revision=store.State.Revision-1,worldId="2",config=store.State.Config},JsonSerializer.Create(GameplayStateStore.Json));
oldV11Request["config"]!["mediumcoreDrops"]=oldRules.DeepClone();
latest["fingerprint"]=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(oldV11Request.ToString(Formatting.None))));
var currentBytes=File.ReadAllText(file);File.WriteAllText(file,v11.ToString());
try { _=new GameplayStateStore(file);throw new Exception("old rules accepted"); } catch(JsonException) {}
Check(File.ReadAllText(file)==v11.ToString(),"old rules rewritten");
File.WriteAllText(file,currentBytes);store=new(file);

// Emulate native drops across current equipment, vanity, dyes and inactive loadouts.
void RetentionCase(MediumcoreDropRules rules, int inventoryKept, int equipmentKept, bool holes=false)
{
 var p=new Terraria.Player();int id=1;
 var excluded=Enumerable.Range(0,50).Select(_=>new Terraria.Item{type=id++,stack=42}).ToArray();
 var arrays=new[]{p.inventory,p.armor,excluded};
 foreach(var items in new[]{p.inventory,p.armor}) for(int i=0;i<items.Length;i++) items[i]=new(){type=id++,stack=42};
 if(holes) {p.inventory[1]=new();p.inventory[4]=new();}
 var carried=arrays.SelectMany(items=>items).Where(i=>!i.IsAir).ToArray();var dropped=new List<Terraria.Item>();int calls=0;
 MediumcoreRetention.Drop(p,rules,()=>{
  calls++;
  foreach(var items in arrays) for(int i=0;i<items.Length;i++) {if(!items[i].IsAir)dropped.Add(items[i]);items[i]=new();}
  for(int i=0;i<3;i++)p.inventory[i]=new(){type=1000+i,stack=1};
 });
 var kept=arrays.SelectMany(items=>items).Where(i=>carried.Contains(i)).ToArray();
 Check(calls==1,"native DropItems invoked once");
 Check(kept.Intersect(p.inventory).Count()==inventoryKept && kept.Intersect(p.armor.Take(10)).Count()==equipmentKept,"exact retained counts across inventory and combined equipment");
 Check(!kept.Intersect(p.armor.Skip(10)).Any() && !kept.Intersect(excluded).Any(),"vanity/dyes and inactive loadouts never retained");
 Check(dropped.Distinct().Count()==dropped.Count && !kept.Intersect(dropped).Any() && carried.All(i=>kept.Contains(i)^dropped.Contains(i)),"every item either retained or dropped exactly once");
 Check(kept.All(i=>i.stack==42),"full stacks unchanged");
}
RetentionCase(new(),0,0);
RetentionCase(new(){Enabled=false,Inventory=new(50,50),Equipment=new(10,10)},0,0);
RetentionCase(new(){Enabled=true},1,0);
RetentionCase(new(){Enabled=true,Inventory=new(10,10)},10,0);
RetentionCase(new(){Enabled=true,Inventory=new(0,0)},0,0);
RetentionCase(new(){Enabled=true,Inventory=new(50,0),Equipment=new(10,0)},0,0);
RetentionCase(new(){Enabled=true,Inventory=new(50,50),Equipment=new(10,10)},50,10);
RetentionCase(new(){Enabled=true,Inventory=new(5,5)},3,0,true);
for(int i=0;i<100;i++) RetentionCase(new(){Enabled=true,Inventory=new(10,3),Equipment=new(10,7)},3,7);
var failurePlayer=new Terraria.Player();var protectedItem=new Terraria.Item{type=99,stack=13};failurePlayer.inventory[0]=protectedItem;
try{MediumcoreRetention.Drop(failurePlayer,new(){Enabled=true},()=>throw new IOException("native failure"));}catch(IOException){}
Check(ReferenceEquals(failurePlayer.inventory[0],protectedItem),"exception restores protected objects");

for(int flags=0;flags<256;flags++) foreach(byte target in new byte[]{1,2}) {
 var packet=new byte[37];packet[34]=(byte)flags;
 Check(PlayerInfoPacket.TryNormalize(packet,0,packet.Length,out var original,target),"valid packet");
 Check(packet[34]==((flags&~11)|target),"only difficulty bits changed");
 Check(original==((flags&8)!=0?3:(flags&2)!=0?2:(flags&1)!=0?1:0),"original difficulty captured");
}
Check(!PlayerInfoPacket.TryNormalize(new byte[8],0,8,out _),"short packet rejected");
Check(!DeathInventorySlots.Enumerate(99,899,900,1050).Any(x=>x>=99&&x<899),"private banks excluded");
TSPlayer NewPlayer(int index,int id=1,byte difficulty=0) {var p=new TSPlayer{Index=index,Account=new(){ID=id},Difficulty=difficulty,TPlayer=new(){whoAmI=index,difficulty=difficulty}};TShock.Players[index]=p;return p;}
object? Call(object instance,string name,params object?[] values)=>instance.GetType().GetMethod(name,BindingFlags.Instance|BindingFlags.NonPublic)!.Invoke(instance,values);
var a=NewPlayer(0);var b=NewPlayer(1,2);var c=NewPlayer(2,3);a.Team=4;
var teams=new Dictionary<int,int>{{1,1},{2,1},{3,2}};
using(var pvp=new PvpModeController(new(),id=>teams.TryGetValue(id,out int t)?t:null,_=>false)) {
 pvp.Configure("forced");Check(a.Hostile&&a.Team==0&&b.Hostile,"forced pvp removes teams");
 var change=new GetDataHandlers.PlayerTeamEventArgs{Player=a};Call(pvp,"OnTeam",null,change);Check(change.Handled&&a.Team==0,"team changes blocked");
 pvp.Configure("randomTeams");Check(a.Team==1&&b.Team==1&&c.Team==2,"persisted teams applied");
 var hurt=new GetDataHandlers.PlayerDamageEventArgs{Player=b,ID=1,PVP=true,PlayerDeathReason=new(){_sourcePlayerIndex=0}};
 Call(pvp,"OnDamage",null,hurt);Check(hurt.Handled,"victim-sent same-team damage rejected");
 hurt=new(){Player=c,ID=2,PVP=true,PlayerDeathReason=new(){_sourcePlayerIndex=0}};Call(pvp,"OnDamage",null,hurt);Check(!hurt.Handled,"enemy damage allowed");
 var guest=NewPlayer(3,4);guest.IsLoggedIn=false;pvp.Tick();Check(!guest.Hostile&&guest.Team==0&&guest.Disabled>0,"unassigned login gated");
 pvp.Configure("inherit");Check(a.Team==4&&!a.Hostile,"original team and hostile restored");
}
TShock.Players=new TSPlayer?[16];a=NewPlayer(0);
using(var death=new DeathModeController(new())) {
 death.Configure("mediumcore",new(){Enabled=true});Check(a.Difficulty==1&&a.TPlayer.difficulty==1,"difficulty both synchronized");
 var kill=typeof(DeathModeController).GetMethod("OnKillMe",BindingFlags.Instance|BindingFlags.NonPublic)!;
 var dropHook=typeof(DeathModeController).GetMethod("OnDropItems",BindingFlags.Instance|BindingFlags.NonPublic)!;
 Action<Terraria.Player,bool> nativeDrop=(p,gems)=>{foreach(var item in p.inventory.Concat(p.armor)){item.type=0;item.stack=0;}};
 var nativeDropDelegate=Delegate.CreateDelegate(dropHook.GetParameters()[0].ParameterType,nativeDrop.Target,nativeDrop.Method);
 Action<Terraria.Player,PlayerDeathReason,double,int,bool> original=(p,r,d,dir,pvp)=>{dropHook.Invoke(death,new object[]{nativeDropDelegate,p,false});p.dead=true;};
 var orig=Delegate.CreateDelegate(kill.GetParameters()[0].ParameterType,original.Target,original.Method);
 a.TPlayer.inventory[0].type=99;a.TPlayer.inventory[0].stack=42;TShock.CharacterDB.Succeed=false;kill.Invoke(death,new object[]{orig,a.TPlayer,new PlayerDeathReason(),100d,1,false});
 Check(a.TPlayer.inventory[0].stack==42,"mediumcore kill wires retention into native drop hook");
 Check(a.PlayerData.Copies==1&&death.Pending>0,"mediumcore death saved with retry");
 var slot=new GetDataHandlers.PlayerSlotEventArgs{Player=a};Call(death,"OnSlot",null,slot);Check(slot.Handled,"late old inventory blocked");
 a.TPlayer.dead=false;death.Configure("hardcore");Check(a.Difficulty==1,"pending mediumcore save cannot change meaning");
 var spawn=new GetDataEventArgs{MsgID=PacketTypes.PlayerSpawn,Msg=new(){whoAmI=0}};Call(death,"OnGetData",spawn);Check(spawn.Handled,"spawn waits for persistence");
 TShock.CharacterDB.Succeed=true;for(int i=0;i<62;i++) death.Tick();Check(a.Difficulty==2,"switch applied after save");
 int saves=TShock.CharacterDB.Saves;kill.Invoke(death,new object[]{orig,a.TPlayer,new PlayerDeathReason(),100d,1,false});
 Check(TShock.CharacterDB.Saves==saves,"hardcore never saves pre-reset SSC snapshot");
 Check(a.TPlayer.inventory[0].IsAir,"hardcore never inherits mediumcore retention");
 a.TPlayer.ghost=true;death.Configure("inherit");Check(a.Difficulty==2&&a.TPlayer.ghost,"changing mode never revives hardcore ghost");
}
Check(a.TPlayer.ghost&&a.Difficulty==2,"unload preserves hardcore ghost");
TShock.Players=new TSPlayer?[16];a=NewPlayer(0,1,0);using(var death=new DeathModeController(new())) {death.Configure("hardcore");death.Configure("inherit");Check(a.Difficulty==0,"alive original difficulty restored");}
TShock.Players = new TSPlayer?[16]; a = NewPlayer(0);
using (var death = new DeathModeController(new()))
{
 death.Configure("mediumcore");
 var method = typeof(DeathModeController).GetMethod("OnKillMe", BindingFlags.NonPublic | BindingFlags.Instance)!;
 Action<Terraria.Player,PlayerDeathReason,double,int,bool> original = (p,r,d,dir,pvp) => p.dead = true;
 var orig = Delegate.CreateDelegate(method.GetParameters()[0].ParameterType, original.Target, original.Method);
 TShock.CharacterDB.Succeed = false;
 method.Invoke(death, new object[] { orig, a.TPlayer, new PlayerDeathReason(), 100d, 1, false });
 a.Dead = true; a.RespawnTimer = 30;
 TShockAPI.Hooks.PrePlayerCommandEventArgs Respawn()
 {
  var e = new TShockAPI.Hooks.PrePlayerCommandEventArgs { Command = Commands.Native(), Arguments = new() { Player = a } };
  TShockAPI.Hooks.PlayerHooks.Command(e); return e;
 }
 int saves = TShock.CharacterDB.Saves;
 Check(Respawn().Handled && a.SpawnRequests == 0 && a.RespawnTimer == 30 && TShock.CharacterDB.Saves > saves,
  "production controller retries failed death persistence before respawn and preserves countdown");
 death.Configure("inherit");
 TShock.CharacterDB.Succeed = true;
 Check(Respawn().Handled && a.SpawnRequests == 1 && a.RespawnTimer == 0 && death.Pending > 0,
  "pending mediumcore death remains eligible after mode changes and successful save permits respawn");
 a.Dead = false; a.TPlayer.dead = false; death.Tick();
 Check(death.Pending == 0, "normal spawn completion clears pending death after manual respawn");
 death.Configure("hardcore"); a.Dead = true; a.RespawnTimer = 30;
 Check(!Respawn().Handled && a.SpawnRequests == 1 && a.RespawnTimer == 30, "production controller leaves hardcore deaths untouched");
}
checks += RespawnChecks.Run();
checks += SpectateChecks.Run();
checks += TeamAssignmentChecks.Run();
checks += TeamSwitchChecks.Run();
checks += CooldownMinuteChecks.Run();
Console.WriteLine($"{checks} gameplay checks passed (framework stubs; no real client)");
