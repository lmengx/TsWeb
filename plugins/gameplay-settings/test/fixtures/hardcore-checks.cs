using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System.Reflection;
using TsWebGameplay;
using TsWeb.GameInfo;
using TShockAPI;
using Terraria;
using Terraria.DataStructures;
int checks=0;
void Check(bool value,string label){if(!value)throw new Exception(label);checks++;}
WorldSnapshot World()=>WorldIdentity.ReadReadySnapshot();
TSPlayer NewPlayer(int slot,int id,string name="same-name") {var p=new TSPlayer{Index=slot,Account=new(){ID=id},Name=name,TPlayer=new(){whoAmI=slot}};TShock.Players[slot]=p;return p;}
void Call(object o,string method,params object?[] values)=>o.GetType().GetMethod(method,BindingFlags.Instance|BindingFlags.NonPublic)!.Invoke(o,values);
void Kill(DeathModeController death,TSPlayer p,bool complete=true)
{
 var method=typeof(DeathModeController).GetMethod("OnKillMe",BindingFlags.Instance|BindingFlags.NonPublic)!;
 Action<Player,PlayerDeathReason,double,int,bool> original=(player,reason,damage,direction,pvp)=>{if(complete)player.dead=true;};
 var orig=Delegate.CreateDelegate(method.GetParameters()[0].ParameterType,original.Target,original.Method);
 method.Invoke(death,[orig,p.TPlayer,new PlayerDeathReason(),100d,1,false]);
}
var empty=new Dictionary<int,string>();Main.worldID=10;Main.gameMenu=false;
var file=Path.Combine(args[0],"state.json");var store=new GameplayStateStore(file);
var config=new GameplayConfig("hardcore","inherit",false){HardcoreAccountDeath=true};
store.Operate("hardcore-initial-config",0,"10",World(),empty,config,"tester");
var first=NewPlayer(0,11);
using(var control=new HardcoreAccountController(store))
using(var death=new DeathModeController(new(),control.RecordDeath))
{
 control.Configure(true);death.Configure("hardcore");
 Kill(death,first,false);Check(store.State.HardcoreDeaths.Count==0,"vetoed native death not recorded");
 Kill(death,first);Check(store.IsHardcoreDead(World(),11) && first.TPlayer.ghost && first.Dead,"completed native death records account and applies ghost");
 var revision=store.State.Revision;control.RecordDeath(first);Check(store.State.Revision==revision,"duplicate death idempotent");
 first.ConnectionAlive=false;TShock.Players[0]=null;control.Tick();
 var joined=NewPlayer(1,11,"renamed");joined.State=3;joined.FinishedHandshake=false;
 var initialSpawn=new GetDataHandlers.SpawnEventArgs{Player=joined};Call(control,"OnSpawn",null,initialSpawn);control.Tick();
 Check(!initialSpawn.Handled && !joined.TPlayer.ghost,"initial handshake spawn passes before ghost application");
 joined.State=10;joined.FinishedHandshake=true;control.Tick();
 Check(joined.TPlayer.ghost && joined.TPlayer.dead && joined.TPlayer.statLife==0 && joined.Difficulty==2,"reconnect with another name/character remains ghost");
 var duplicate=NewPlayer(2,11);control.Tick();Check(duplicate.TPlayer.ghost,"same account concurrent sessions also ghost");
 var other=NewPlayer(3,12);control.Tick();Check(!other.TPlayer.ghost,"same name with different account not eliminated");
 var guest=NewPlayer(4,11);guest.IsLoggedIn=false;control.Tick();Check(!guest.TPlayer.ghost,"unidentified connections await login");
 var hp=new GetDataHandlers.PlayerHPEventArgs{Player=joined};Call(control,"OnHp",null,hp);Check(hp.Handled,"health packet cannot revive");
 var spawn=new GetDataHandlers.SpawnEventArgs{Player=joined};Call(control,"OnSpawn",null,spawn);Check(spawn.Handled,"later spawn cannot revive");
 var update=new GetDataHandlers.PlayerUpdateEventArgs{Player=joined};Call(control,"OnUpdate",null,update);Check(update.Handled,"false ghost flag rejected");
 update=new(){Player=joined,MiscData1=new(){IsGhosted=true}};Call(control,"OnUpdate",null,update);Check(!update.Handled,"legitimate ghost movement allowed");
 var deathPacket=new GetDataHandlers.KillMeEventArgs{Player=joined};Call(control,"OnDeath",null,deathPacket);Check(deathPacket.Handled && store.State.Revision==revision,"repeat death packet does not reset native SSC again");
 var slot=new GetDataHandlers.PlayerSlotEventArgs{Player=joined};Call(control,"OnSlot",null,slot);Check(slot.Handled,"ghost cannot overwrite seeded SSC inventory");
 var damage=new GetDataHandlers.PlayerDamageEventArgs{Player=other,ID=1};Call(control,"OnDamage",null,damage);Check(damage.Handled,"ghost victim damage blocked");
 damage=new(){Player=other,ID=3,PlayerDeathReason=new(){_sourcePlayerIndex=1}};Call(control,"OnDamage",null,damage);Check(damage.Handled,"ghost attacker damage blocked");
 damage=new(){Player=other,ID=3};Call(control,"OnDamage",null,damage);Check(!damage.Handled,"unrelated player damage passes");
 joined.TPlayer.ghost=false;joined.TPlayer.dead=false;joined.Dead=false;joined.TPlayer.statLife=100;control.Tick();Check(joined.TPlayer.ghost,"external revive corrected");
 control.Configure(false);joined.TPlayer.ghost=false;joined.TPlayer.dead=false;joined.Dead=false;control.Tick();
 Check(!joined.TPlayer.ghost && store.IsHardcoreDead(World(),11),"option off stops enforcement but keeps world record");
 control.Configure(true);Check(joined.TPlayer.ghost,"reenabling restores existing account restriction");
 store.Observe(World(),empty);Check(store.IsHardcoreDead(World(),11),"same world restart/reset-team switch never clears account death");
 Main.gameMenu=true;store.Observe(World(),empty);Check(store.State.HardcoreDeaths.Count==1,"unready world cannot clear records");Main.gameMenu=false;
 Main.worldID=20;store.Observe(World(),empty,false);
 Check(store.State.HardcoreDeaths.Count==0 && store.State.HardcoreWorldId=="20","world id change clears independently of teams/pvp/auto-reset");
 for(int i=0;i<61;i++)control.Tick();
 Check(!joined.TPlayer.ghost && !joined.Dead && joined.TPlayer.Spawns==1,"online owned ghost restored once after committed world change");
 Check(Directory.GetFiles(Path.Combine(args[0],"backups"),"hardcore-*.json").Length==1,"previous world account deaths archived");
}
// Disk restart and plugin hot reload must reapply without live session memory.
store.RecordHardcoreDeath(World(),13);var stable=store.State.Revision;store=new(file);var afterRestart=NewPlayer(0,13);
using(var control=new HardcoreAccountController(store)){control.Configure(true);Check(afterRestart.TPlayer.ghost,"server restart retains elimination");}
Check(afterRestart.TPlayer.ghost && store.State.Revision==stable,"unload never revives or clears stored death");
afterRestart.TPlayer.ghost=false;afterRestart.TPlayer.dead=false;afterRestart.Dead=false;
using(var control=new HardcoreAccountController(new(file))){control.Configure(true);Check(afterRestart.TPlayer.ghost,"hot reload restores same account restriction");}
using(var control=new HardcoreAccountController(store))
{
 control.Configure(false);var alreadyDead=NewPlayer(5,14);alreadyDead.Difficulty=2;alreadyDead.TPlayer.dead=true;alreadyDead.TPlayer.ghost=true;
 control.Configure(true);Check(store.IsHardcoreDead(World(),14),"explicitly enabling includes existing native hardcore deaths");
}
// Old schema has no hardcore fields: migrate with false switch and empty account history.
var legacy=JObject.Parse(File.ReadAllText(file));legacy.Remove("hardcoreWorldId");legacy.Remove("hardcoreDeaths");((JObject)legacy["config"]!).Remove("hardcoreAccountDeath");
foreach(var op in legacy["operations"]!)foreach(var key in new[]{"beforeConfig","afterConfig"})((JObject)op[key]!).Remove("hardcoreAccountDeath");
var currentBytes=File.ReadAllText(file);File.WriteAllText(file,legacy.ToString());
try { _=new GameplayStateStore(file);throw new Exception("old snapshot accepted"); } catch(Newtonsoft.Json.JsonException) {}
Check(File.ReadAllText(file)==legacy.ToString(),"old snapshot rewritten");File.WriteAllText(file,currentBytes);
// Failed disk writes retain in-memory protection across disconnect and retry safely.
var blocker=Path.Combine(args[0],"blocked");File.WriteAllText(blocker,"block directory");var failing=new GameplayStateStore(Path.Combine(blocker,"state.json"));
TShock.Players=new TSPlayer?[16];var victim=NewPlayer(0,77);
using(var control=new HardcoreAccountController(failing))
{
 control.Configure(true);control.RecordDeath(victim);Check(control.Pending==1 && control.Error!=null && victim.TPlayer.ghost,"failed write keeps ghost and retry pending");
 victim.ConnectionAlive=false;var reconnect=NewPlayer(1,77);control.Tick();Check(reconnect.TPlayer.ghost,"reconnect cannot escape failed write queue");
 File.Delete(blocker);Directory.CreateDirectory(blocker);for(int i=0;i<62;i++)control.Tick();
 Check(control.Pending==0 && control.Error==null && failing.IsHardcoreDead(World(),77),"disk recovery commits original pending death");
}
Check(new GameplayStateStore(Path.Combine(blocker,"state.json")).IsHardcoreDead(World(),77),"retried death durable after restart");
Console.WriteLine($"{checks} hardcore account checks passed (framework stubs; no real client)");
