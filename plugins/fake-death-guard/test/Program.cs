using System.Collections;
using System.Reflection;
using System.Runtime.CompilerServices;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TsWeb.FakeDeath;
using MonoMod.RuntimeDetour;
using M = Terraria.Main;
using static TShockAPI.GetDataHandlers;

int checks=0;
void Check(bool value,string message) {
    if (!value) throw new Exception(message);
    Console.WriteLine($"PASS {++checks} {message}");
}
Episode Case(int delay=1338, int timer=896) {
    var e = new Episode(0);
    e.Recall(delay,timer);
    e.Poll(delay,true,false);
    return e;
}
void Block(Episode e,int x) => e.Movement(x,3,true,true,false,1500);
var a=Case();
Check(a.Frames==896 && a.Poll(4338,true,false)==Decision.Wait,"idle does not respawn");
Block(a,1);Block(a,1);
Check(a.Poll(4338,true,false)==Decision.Wait,"duplicate positions");
Block(a,2);
Check(a.Poll(4337,true,false)==Decision.Wait && a.Poll(4338,true,false)==Decision.Check,"grace period");
a.Request(4338);
Check(a.Poll(12337,true,false)==Decision.Wait && a.Poll(12338,true,false)==Decision.Timeout,"one request only");
a.Acknowledge(12339);
Check(a.Poll(12340,false,true)==Decision.Timeout,"late ack");
Check(Case(5001).Source=="延迟回城" && !Case(5,0).Suspect && !Case(5,-1).Suspect,"late positive recall and invalid recall");
var stale=Case();
Block(stale,1);Block(stale,2);
Check(stale.Poll(6501,true,false)==Decision.Wait, "stale movement expires");
var sliding=Case();
sliding.Movement(1,1,true,true,false,1500);
sliding.Movement(1,1,true,true,false,6400);
sliding.Movement(2,1,true,true,false,6600);
Check(sliding.Poll(6601,true,false)==Decision.Check,"movement across sampling boundaries");
var b=Case();
Block(b,1);Block(b,2);
Check(b.Poll(4338,false,true)==Decision.Discard,"natural recovery");
b.Poll(4338,false,false);
Check(b.Poll(9000,true,false)==Decision.Wait && b.Poll(13000,true,false)==Decision.Wait,"timer reset clears old evidence");
b.Request(14000);
b.Acknowledge(16000);
Check(b.Poll(24000,false,true)==Decision.AckOnly,"idle after ack");
var settings=Settings.Parse("""{"mode":"auto","accounts":[21]}""");
Check(settings.Reason(21)==null && settings.Reason(22)!=null && Settings.Parse(settings.Json()).Accounts.Single()==21,"account filter and roundtrip");
foreach (var json in new[]{"{}","null","{\"mode\":\"auto\",\"accounts\":[0]}","{\"mode\":\"auto\",\"accounts\":[1,1]}","{\"mode\":\"unknown\",\"accounts\":[]}"}) {
    bool rejected=false;
    try { Settings.Parse(json); } catch { rejected=true; }
    Check(rejected,"reject "+json);
}
if (args.Length>0) {
    var rows=File.ReadAllLines(Path.Combine(args[0],"timeline.txt"));
    long At(string line)=>(long)TimeSpan.Parse(line.Split(' ')[0]).TotalMilliseconds;
    var death=rows.Single(x=>x.StartsWith("00:55:51.613"));
    var recall=rows.Single(x=>x.StartsWith("00:55:52.951 spawn bed"));
    Check(death.Contains("packet 118") && recall.Contains("timer=896 ctx=2") && At(recall)-At(death)==1338,"actual incident packet order");
    var replay=new Episode(At(death));
    replay.Recall(At(recall),896);
    int sent=0;
    foreach(var row in rows.Where(x=>At(x)>At(recall) && x.Contains(" up=") && At(x)<At(recall)+30000)){
        var xy=row.Split("xy=")[1].Split(' ')[0].Split(',');
        if (!row.Contains("handled=0/0 ")) replay.Movement(float.Parse(xy[0]),float.Parse(xy[1]),true,true,false,At(row));
        if(replay.Poll(At(row),row.Contains("dead=True/False ghost=False timer=0/896"),false)==Decision.Check){
            sent++;
            replay.Request(At(row));
        }
    }
    Check(sent==1,"replay issues exactly one request without a reply");
}

Terraria.Program.SavePath=AppContext.BaseDirectory;
M.netMode=2; M.dedServ=true; M.myPlayer=255; M.gameMenu=false;
M.player=Enumerable.Range(0,256).Select(i=>new Player{whoAmI=i,active=true,name="Fixture"+i}).ToArray();
Netplay.Clients[5]=new RemoteClient{IsActive=true, State=10};
TShock.SavePath=Path.Combine(Path.GetTempPath(),"fdg-"+Guid.NewGuid().ToString("N"));
TShock.Config=new();TShock.ServerSideCharacterConfig=new();
TShock.RestApi=new Rests.SecureRest(System.Net.IPAddress.Loopback,0);
TShock.Log=DispatchProxy.Create<ILog,TestLog>();
TSPlayer NewPlayer() => new(5){Account=new TShockAPI.DB.UserAccount{ID=21},IsLoggedIn=true,FinishedHandshake=true};
var p=TShock.Players[5]=NewPlayer();
p.LastNetPosition=new(100,100);
var plugin=new GuardPlugin(null!);
const BindingFlags members=BindingFlags.NonPublic|BindingFlags.Public|BindingFlags.Static|BindingFlags.Instance;
object Read(object obj,string field)=> (obj as Type??obj.GetType()).GetField(field,members)!.GetValue(obj is Type?null:obj)!;
void Set(object obj,string field,object value)=> (obj as Type??obj.GetType()).GetField(field,members)!.SetValue(obj is Type?null:obj,value);
void Call(string method,object? arg)=>typeof(GuardPlugin).GetMethod(method,members)!.Invoke(plugin,[arg]);
var routeList=(IList)typeof(Rests.Rest).GetField("commands",members)!.GetValue(TShock.RestApi)!;
int before=routeList.Count;
plugin.Initialize();
Check(routeList.Count==before+2,"register two REST routes");
var watching=(IDictionary)Read(plugin,"watching");
var log=(ICollection)Read(plugin,"recent");
void Death() {
    p.Dead=false;
    KillMe.Invoke(null,new KillMeEventArgs{Player=p,PlayerId=5});
    p.Dead=true;
    p.RespawnTimer=0;
    p.TPlayer.respawnTimer=896;
    p.TPlayer.dead=false;
    p.TPlayer.statLife=65;
}
void SpawnPacket(PlayerSpawnContext ctx,int timer) =>
    PlayerSpawn.Invoke(null,new SpawnEventArgs{Player=p,PlayerId=5,RespawnTimer=timer,SpawnContext=ctx});
var bouncer=typeof(TShock).Assembly.GetType("TShockAPI.Bouncer",true)!;
var handler=bouncer.GetMethod("OnPlayerUpdate",members)!.CreateDelegate<EventHandler<PlayerUpdateEventArgs>>(RuntimeHelpers.GetUninitializedObject(bouncer));
PlayerUpdate.Register(handler);
void Move(int x,bool handled=true) {
    var e=new PlayerUpdateEventArgs{Player=p,PlayerId=5,Position=new(x,220)};
    PlayerUpdate.Invoke(null,e);
    Check(e.Handled==handled && p.LastNetPosition.Equals(e.Position)==!handled,"native Bouncer movement decision");
}
void Poll(){
    for(int i=0;i<6;i++)Call("Update",EventArgs.Empty);
}
void Candidate(){
    Death();
    Check(watching.Count==1,"death registered");
    SpawnPacket(PlayerSpawnContext.RecallFromItem,896);
    Poll();
    Move(213);Move(214);
    var state=(Episode)watching[5]!.GetType().GetProperty("State")!.GetValue(watching[5])!;
    Set(state,"divergentSince",Environment.TickCount64-3500);
}
int sends=0;
using var hook=new Hook(typeof(TSPlayer).GetMethod("Spawn",[typeof(PlayerSpawnContext),typeof(int?)])!,
    (Action<TSPlayer,PlayerSpawnContext,int?>)((target,ctx,timer)=>{
        Check(target==p && ctx==PlayerSpawnContext.ReviveFromDeath && timer==0,"target-only zero timer spawn");
        sends++;
    }));
Candidate();Poll();
string Logs() => System.Text.Json.JsonSerializer.Serialize(log);
Check(sends==0 && watching.Count==1 && log.Count==2 && Logs().Contains("896"),"observe diagnostics");
int observed=log.Count;
Poll();Poll();
Check(log.Count==observed,"no log flood");
p.Dead=false;p.RespawnTimer=0;Poll();
var route=(Rests.RestCommand)routeList[before+1]!;
var cb=(Rests.RestCommandD)typeof(Rests.SecureRestCommand).GetField("callback",members)!.GetValue(route)!;
var request=DispatchProxy.Create<HttpServer.IRequest,TestRequest>();
var form=(TestRequest)request;
form.Content="config="+Uri.EscapeDataString(settings.Json())+"&expectedRevision="+Read(plugin,"revision");
var requestArgs=new Rests.RestRequestArgs(null,null,request,null);
string Save() => System.Text.Json.JsonSerializer.Serialize(cb(requestArgs));
Check(Save().Contains("\"200\"") && File.Exists((string)Read(plugin,"configPath")),"form save");
Check(Save().Contains("\"409\""),"reject stale writes");
Check(((Settings)Read(plugin,"settings")).Reason(21)==null,"auto enabled");
Death();SpawnPacket(PlayerSpawnContext.ReviveFromDeath,0);
Check(watching.Count==0,"normal revive");
Candidate();p.TPlayer.ghost=true;Poll();p.TPlayer.ghost=false;
Candidate();p.Difficulty=2;Poll();p.Difficulty=0;
Candidate();p.IsDisabledForSSC=true;Poll();p.IsDisabledForSSC=false;
Candidate();p.RespawnTimer=2;Poll();
Candidate();Set(watching[5]!,"<World>k__BackingField",M.worldID+1);Poll();
Candidate();TShock.Players[5]=NewPlayer();Poll();TShock.Players[5]=p;
Candidate();p.Account.ID=22;Poll();p.Account.ID=21;
Check(sends==0,"ghost, hardcore, disable, timer, world, connection, account");
var notices=string.Join("|",log.Cast<object>().Select(row=>row.ToString()));
foreach(var text in new[]{"硬核","幽灵","禁用","复活等待","仅记录"})
    Check(notices.Contains(text),"diagnostic "+text);
Candidate();Poll();Poll();
Check(sends==1 && p.Dead && p.TPlayer.respawnTimer==896,"one request, no direct state edits");
SpawnPacket(PlayerSpawnContext.ReviveFromDeath,0);
p.Dead=false;p.RespawnTimer=0;
Move(235,false);Poll();
Check(watching.Count==0 && log.Cast<object>().Last().ToString()!.Contains("已确认移动恢复"),"ack and movement");
Candidate();Poll();
Check(sends==1,"connection cooldown");
void Reconnect(){
    p=TShock.Players[5]=NewPlayer();
    p.TPlayer.dead=false;p.TPlayer.statLife=197;p.TPlayer.ghost=false;
    p.LastNetPosition=new(100,100);
    Poll();
}
void Split(int frames=899){
    p.Dead=true;
    p.RespawnTimer=0;
    p.TPlayer.respawnTimer=frames;
}
void VerifyRepair(string source, bool save=false){
    int n=sends;
    Poll();
    Move(310);Move(315);
    if(save){
        form.Content="config="+Uri.EscapeDataString(settings.Json())+"&expectedRevision="+Read(plugin,"revision");
        Check(Save().Contains("\"200\""),"resave mid-episode");
    }
    Poll();
    Check(sends==n,"no early request "+source);
    Thread.Sleep(3200);Poll();Poll();
    Check(sends==n+1 && log.Cast<object>().Last().ToString()!.Contains(source),"repaired "+source);
    Poll();Check(sends==n+1,"one request for "+source);
}
Reconnect();Death();p.TPlayer.dead=true;p.TPlayer.statLife=0;
SpawnPacket(PlayerSpawnContext.RecallFromItem,899);
Move(315);Move(330);Poll();
Check(sends==1 && p.Dead && p.TPlayer.dead,"real death remains blocked");
Reconnect();Split();
VerifyRepair("状态巡检");
var sentState=(Episode)watching[5]!.GetType().GetProperty("State")!.GetValue(watching[5])!;
Set(sentState,"sent",Environment.TickCount64-8100);Poll();
Check(log.Cast<object>().Last().ToString()!.Contains("超时"),"response timeout recorded");
var noRepeat=sends;
Poll();Move(400);Move(401);
var retryState=(Episode)watching[5]!.GetType().GetProperty("State")!.GetValue(watching[5])!;
Set(retryState,"divergentSince",Environment.TickCount64-3100);
Poll();
Check(sends==noRepeat && log.Cast<object>().Last().ToString()!.Contains("本轮已请求"),"no repeat on state rediscovery");
Reconnect();SpawnPacket(PlayerSpawnContext.RecallFromItem,896);Split(896);
VerifyRepair("回城（缺死亡事件）");
Reconnect();Death();Thread.Sleep(5100);
SpawnPacket(PlayerSpawnContext.RecallFromItem,896);
VerifyRepair("延迟回城");
Reconnect();Death();SpawnPacket(PlayerSpawnContext.RecallFromItem,896);
VerifyRepair("死亡与回城",true);
Reconnect();Split(0);
VerifyRepair("状态巡检");
Reconnect();Split();Poll();Move(420);Move(421);
var previous=sends;
Set(plugin,"settings",new Settings("auto",[42]));
var scoped=(Episode)watching[5]!.GetType().GetProperty("State")!.GetValue(watching[5])!;
Set(scoped,"divergentSince",Environment.TickCount64-3100);
Poll();
Check(sends==previous && log.Cast<object>().Last().ToString()!.Contains("试用范围"),"account restriction");
form.Content="config="+Uri.EscapeDataString(new Settings("off",[]).Json())+"&expectedRevision="+Read(plugin,"revision");
Check(Save().Contains("\"200\""),"disable");
Poll();Move(301);
Check(sends==previous && watching.Count==0,"off cancels tracking");
PlayerUpdate.UnRegister(handler);
plugin.Dispose();
Check(routeList.Count==before,"REST cleanup");
Death();Check(watching.Count==0,"hooks removed");

if (args.Length>1) {
    var list=(IList)Read(typeof(ServerApi),"plugins");
    var anti = Assembly.LoadFrom(Path.GetFullPath(Path.Combine(args[1],"anti-cheat/plugin/AntiCheat.dll")));
    var antiPlugin=(TerrariaPlugin)RuntimeHelpers.GetUninitializedObject(anti.GetType("TShockData.TShockData",true)!);
    var antiContainer=new PluginContainer(antiPlugin);
    list.Add(antiContainer);
    Check(Protection.Check(p)==null,"active AntiCheat");
    var rules=(IDictionary)Read(anti.GetType("TShockData.PacketDropManager",true)!,"Rules");
    rules.Add(5,null);
    Check(Protection.Check(p)!=null,"packet freeze");
    list.Remove(antiContainer);
    p.Difficulty=1;
    Check(Protection.Check(p)!=null,"unknown mediumcore save status");
    p.Difficulty=0;
    foreach (var file in new[]{"gameplay-settings/plugin/GameplaySettings.dll","boss-limit/plugin/BossLimit.dll"}.Select(f=>Path.Combine(args[1],f))){
        var asm=Assembly.LoadFrom(Path.GetFullPath(file));
        var boss=Path.GetFileName(file)=="BossLimit.dll";
        var type=asm.GetType(boss?"TsWebBossLimit.BossLimitPlugin":"TsWebGameplay.GameplaySettingsPlugin",true)!;
        var instance=(TerrariaPlugin)RuntimeHelpers.GetUninitializedObject(type);
        var container=new PluginContainer(instance);
        list.Add(container);
        Check(Protection.Check(p)!=null,"unready "+instance.Name);
        if(boss){
            var g=asm.GetType("TsWebBossLimit.BossGhostMode",true)!;
            Set(g,"_plugin",instance);Set(g,"_initialized",true);
            Check(Protection.Check(p)==null,"active BossLimit");
            ((IDictionary)Read(g,"Ghosts")).Add(p.Name,null);
            Check(Protection.Check(p)!=null,"protected BossLimit ghost");
            ((IDictionary)Read(g,"Ghosts")).Clear();
            ((IDictionary)Read(g,"PendingRevivals")).Add(p.Index,null);
            Check(Protection.Check(p)!=null,"BossLimit revival pending");
        }else{
            var deathType=asm.GetType("TsWebGameplay.DeathModeController",true)!;
            var hc=asm.GetType("TsWebGameplay.HardcoreAccountController",true)!;
            var mode=RuntimeHelpers.GetUninitializedObject(deathType);
            var hard=RuntimeHelpers.GetUninitializedObject(hc);
            Set(instance,"death",mode);Set(instance,"hardcore",hard);
            foreach(var (obj,field) in new[]{(mode,"sessions"),(hard,"applied"),(hard,"pending")})
                Set(obj,field,Activator.CreateInstance(obj.GetType().GetField(field,members)!.FieldType)!);
            Check(Protection.Check(p)==null,"active GameplaySettings");
            var sess=Activator.CreateInstance(deathType.GetNestedType("Session",members)!,p,(byte)1)!;
            ((IDictionary)Read(mode,"sessions")).Add(5,sess);
            Set(sess,"Applied",(byte)1);
            Set(sess,"DeathPending",true);
            Set(sess,"NeedsSave",true);
            Check(Protection.Check(p)!=null,"unsaved mediumcore death");
            Set(sess,"NeedsSave",false);
            Check(Protection.Check(p)==null,"saved mediumcore");
        }
        list.Remove(container);
    }
}
Console.WriteLine($"PASS {checks} checks");
public class TestRequest : DispatchProxy {
    public string Content="";
    protected override object? Invoke(MethodInfo? method,object?[]? args) => method!.Name switch {
        "get_Method"=>"POST",
        "get_ContentType"=>Activator.CreateInstance(method.ReturnType,"application/x-www-form-urlencoded"),
        "get_Body"=>new MemoryStream(System.Text.Encoding.UTF8.GetBytes(Content)),
        _=>null
    };
}
public class TestLog : DispatchProxy {
    protected override object? Invoke(MethodInfo? method, object?[]? args)=>null;
}
