using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using TsWebGameplay;
using TsWeb.GameInfo;
using TShockAPI;
using Terraria;
int checks=0;
void Check(bool value,string label){if(!value)throw new Exception(label);checks++;}
void Reject(Action action){try{action();throw new Exception("expected failure");}catch(Exception e)when(e is GameplayException or IOException){checks++;}}
var root=args[0];var prerequisites=new GameplayPrerequisites();
var world=new WorldSnapshot(true,"1","Test");var accounts=new Dictionary<int,string>();
var initial=new GameplayConfig();var target=new GameplayConfig("mediumcore","randomTeams");
string ConfigPath()=>Path.Combine(TShock.SavePath,"config.json");
string SscPath()=>Path.Combine(TShock.SavePath,"sscconfig.json");
void Fresh(string name)
{
    TShock.SavePath=Path.Combine(root,name);Directory.CreateDirectory(TShock.SavePath);
    TShock.Config=new();TShock.ServerSideCharacterConfig=new();Main.ServerSideCharacter=false;
    TShock.Players=new TSPlayer?[16];TShock.CharacterDB=new();
    var settings=JObject.FromObject(new TestSettings{SoftcoreOnly=true,HardcoreOnly=true,KickOnMediumcoreDeath=true,BanOnMediumcoreDeath=true,PvPMode="disabled"});
    settings["Unrelated"]="keep me";File.WriteAllText(ConfigPath(),new JObject{["Settings"]=settings,["custom"]="preserve"}.ToString());
    File.WriteAllText(SscPath(),new JObject{["Settings"]=JObject.FromObject(new TestSettings()),["custom"]="ssc metadata"}.ToString());
    TShock.Config.Read(ConfigPath(),out _);TShock.ServerSideCharacterConfig.Read(SscPath(),out _);
}
void Applied()
{
    Check(Main.ServerSideCharacter&&TShock.ServerSideCharacterConfig.Settings.Enabled&&TShock.Config.Settings.RequireLogin,"native memory enabled before gameplay commit");
    Check((bool)JObject.Parse(File.ReadAllText(SscPath()))["Settings"]!["Enabled"]!&&
        (bool)JObject.Parse(File.ReadAllText(ConfigPath()))["Settings"]!["RequireLogin"]!,"native files persisted before gameplay commit");
}
Fresh("success");
var store=new GameplayStateStore(Path.Combine(TShock.SavePath,"state.json"));
int commits=0;
var op=store.Operate("automatic-save-0001",0,"1",world,accounts,target,"admin",commit=>prerequisites.Save(target,Applied,()=>{commits++;commit();}));
Applied();Check(commits==1&&store.State.Config==target,"gameplay committed once");
Check(TShock.Config.Reads==2&&TShock.ServerSideCharacterConfig.Reads==2,"both native files reloaded");
Check(!TShock.Config.Settings.SoftcoreOnly&&!TShock.Config.Settings.HardcoreOnly&&!TShock.Config.Settings.KickOnMediumcoreDeath&&!TShock.Config.Settings.BanOnMediumcoreDeath&&TShock.Config.Settings.PvPMode=="normal","conflicting flags repaired");
var disk=JObject.Parse(File.ReadAllText(ConfigPath()));Check((string?)disk["custom"]=="preserve"&&(string?)disk["Settings"]!["Unrelated"]=="keep me","unrelated config preserved");
Check(new GameplayStateStore(Path.Combine(TShock.SavePath,"state.json")).State.Config.DeathMode=="mediumcore","gameplay survives disk reload");
TShock.Config.Settings.RequireLogin=false;
store.Operate("automatic-save-0001",0,"1",world,accounts,target,"admin",_=>throw new Exception("replay changed prerequisites"));
Check(!TShock.Config.Settings.RequireLogin,"idempotent replay has no side effects");
Reject(()=>store.Operate("automatic-stale-0001",0,"1",world,accounts,target,"admin",_=>throw new Exception("stale callback executed")));
Reject(()=>store.Operate("automatic-world-0001",store.State.Revision,"2",world,accounts,target,"admin",_=>throw new Exception("world callback executed")));
Reject(()=>store.Operate("automatic-save-0001",0,"1",world,accounts,new("hardcore","randomTeams"),"admin",_=>throw new Exception("conflicting id callback executed")));

foreach(var failure in new[]{"validate","commit","reload","second-file"})
{
    Fresh(failure);var before=File.ReadAllBytes(ConfigPath());var sscBefore=File.ReadAllBytes(SscPath());
    using var locked=failure=="second-file"?new FileStream(ConfigPath(),FileMode.Open,FileAccess.Read,FileShare.Read):null;
    if(failure=="reload")TShock.Config.FailNextRead=true;
    Reject(()=>prerequisites.Save(target,()=>{if(failure=="validate")throw new GameplayException(409,"unavailable");},()=>{if(failure=="commit")throw new IOException("state write failed");}));
    Check(File.ReadAllBytes(ConfigPath()).SequenceEqual(before)&&File.ReadAllBytes(SscPath()).SequenceEqual(sscBefore),failure+" restores exact files");
    Check(!Main.ServerSideCharacter&&!TShock.ServerSideCharacterConfig.Settings.Enabled&&!TShock.Config.Settings.RequireLogin,failure+" restores native memory");
}
Fresh("corrupt");File.WriteAllText(ConfigPath(),"{broken");var ssc=File.ReadAllBytes(SscPath());
try{prerequisites.Save(target,()=>{},()=>{});throw new Exception("corrupt accepted");}catch(JsonException){checks++;}
Check(File.ReadAllBytes(SscPath()).SequenceEqual(ssc)&&!Main.ServerSideCharacter,"corrupt second file never writes first file");
Fresh("database");TShock.Players[0]=new TSPlayer();TShock.CharacterDB.FailRead=true;var configBefore=File.ReadAllBytes(ConfigPath());
Reject(()=>prerequisites.Save(target,()=>{},()=>{}));Check(!Main.ServerSideCharacter&&File.ReadAllBytes(ConfigPath()).SequenceEqual(configBefore),"database failure precedes configuration writes");
Fresh("online");var online=new TSPlayer();var original=online.PlayerData;var guest=new TSPlayer{IsLoggedIn=false};var bypass=new TSPlayer{Bypass=true};var dead=new TSPlayer{Dead=true};
TShock.Players[0]=online;TShock.Players[1]=guest;TShock.Players[2]=bypass;TShock.Players[3]=dead;
prerequisites.Save(target,Applied,()=>{});
Check(online.PlayerData!=original&&online.SscSends==1&&online.WorldSends==1&&!online.IsDisabledForSSC,"online account loads server inventory once");
Check(guest.IsDisabledForSSC&&guest.SscSends==0,"guest remains gated until login");
Check(!bypass.IsDisabledForSSC&&bypass.SscSends==0,"SSC bypass respected");
Check(dead.IsDisabledForSSC&&dead.IsDisabledPendingTrashRemoval&&dead.SscSends==0,"dead character never resurrected or saved");
Check(TShock.CharacterDB.Saves==0,"client inventory never seeds SSC");
var files=new[]{File.ReadAllText(ConfigPath()),File.ReadAllText(SscPath())};
prerequisites.Save(initial,()=>{},()=>{});Check(Main.ServerSideCharacter&&TShock.Config.Settings.RequireLogin,"inherit retains server prerequisites");
Check(files.SequenceEqual(new[]{File.ReadAllText(ConfigPath()),File.ReadAllText(SscPath())}),"inherit does not rewrite files");
Fresh("failed-client");var unsynced=new TSPlayer{FailSscSync=true};TShock.Players[0]=unsynced;
prerequisites.Save(target,Applied,()=>{});Check(prerequisites.Pending==1&&unsynced.IsDisabledPendingTrashRemoval,"client sync failure reported and cannot autosave local inventory");
unsynced.IsDisabledForSSC=false;prerequisites.Tick();Check(prerequisites.Pending==0&&!unsynced.IsDisabledPendingTrashRemoval,"successful login clears sync guard");
Fresh("requirements");
Check(GameplayPrerequisites.Requirements(initial).Length==0,"inherit requires no flags");
Check(!GameplayPrerequisites.Requirements(new("mediumcore","inherit")).Any(r=>r.Key=="RequireLogin"),"ordinary death rules do not force login");
Check(GameplayPrerequisites.Requirements(new("hardcore","inherit"){HardcoreAccountDeath=true}).Any(r=>r.Key=="RequireLogin"&&(bool)r.Value),"account hardcore enables login");
Check(!GameplayPrerequisites.Requirements(new("inherit","randomTeams")).Any(r=>r.File=="sscconfig.json"),"random teams do not force SSC");
Console.WriteLine($"{checks} prerequisite checks passed");
