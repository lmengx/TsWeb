using TShockAPI;
using TShockAPI.DB;
using TsWebBase;
using Rests;
using HttpServer;
using Microsoft.Data.Sqlite;
using System.Reflection;
Terraria.Program.SavePath=AppContext.BaseDirectory;
Terraria.Main.netMode=2;
using var db=new SqliteConnection("Data Source=LocalClearCharacterChecks;Mode=Memory;Cache=Shared");
db.Open();
TShock.DB=db;
TShock.Log=DispatchProxy.Create<ILog,Silent>();
TShock.Players=Array.Empty<TSPlayer>();
TShock.Bans=new BanManager(db);
TShock.UserAccounts=new UserAccountManager(db);
TShock.CharacterDB=new CharacterManager(db);
void Add(int id,string name){
 db.Query("INSERT INTO Users(ID,Username,Password,UUID,Usergroup,Registered,LastAccessed,KnownIPs) VALUES (@0,@1,@2,@3,@4,@5,@6,@7)",id,name,"","","default","2026-01-01","2026-01-01","[]");
 db.Query("INSERT INTO tsCharacter(Account, Health, MaxHealth, Mana, MaxMana, Inventory) VALUES (@0,100,100,20,20,'')",id);
}
RestObject Run(string action,string player="",int id=0,string expected="",bool bans=false) {
 var q=new ParameterCollection();
 q.Add("action",action); q.Add("player",player); q.Add("accountId",id.ToString());
 q.Add("expected",expected); q.Add("deleteBans",bans?"true":"false");
 q.Add("password64",Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes("Example#12345")));
 q.Add("newName","NewAlice"); q.Add("uuid","0123456789abcdef0123456789abcdef");
 var r=(RestObject)PlayerManagement.Run(new RestRequestArgs(null,q,null,null));
 Console.WriteLine($"{action} {player} #{id}: {r.Status} {r.Error}");
 return r;
}
void Assert(bool condition,string test) {
 if(!condition)throw new Exception(test);
 Console.WriteLine($"PASS {test}");
}
int Count(int id)=>db.QueryScalar<int>("SELECT COUNT(*) FROM tsCharacter WHERE Account=@0",id);
int InArchive(RestObject r,int id)=>db.QueryScalar<int>($"SELECT COUNT(*) FROM {r["archive"]} WHERE Account=@0 AND Health=100",id);
Add(42,"Alice");
Assert(Run("clear","42",42).Status=="404" && Count(42)==1,"id never becomes a name");
Add(87,"42");
Assert(Run("clear","42",42).Status=="409" && Count(87)==1,"numeric account mismatch");
Assert(Run("clear","Alice").Status=="409" && Count(42)==1,"reject missing ID");
Assert(Run("clear","alice",42).Status=="404","exact name");
using(TsWeb.Identity.DimensionAccountDirectory.Publish(field => field is "managed" or "shared" ? "1" : "")){
 foreach(var op in new[]{"clear","clearAll","delete","create","rename","uuid","preview"})
  Assert(Run(op,"Alice",42).Status=="409","shared "+op);
 Assert(((RestObject)PlayerDocumentRoutes.Patch(null!)).Status=="409","shared patch");
}
var first=Run("clear","Alice",42);
Assert(first.Status=="200" && Count(42)==0 && Count(87)==1 && InArchive(first,42)==1,"single and backup");
Assert(Run("clear","Alice",42).Status=="404","already empty");
Add(88,"NoWrite");
db.Query("CREATE TRIGGER mock_failure BEFORE DELETE ON tsCharacter WHEN old.Account=88 BEGIN SELECT RAISE(ABORT,'simulated failure'); END;");
Assert(Run("clear","NoWrite",88).Status=="500" && Count(88)==1,"database refusal");
Assert(Run("clearAll",expected:"1").Status=="409","stale count");
Assert(Run("clearAll",expected:"2").Status=="500" && Count(87)==1 && Count(88)==1,"atomic clear all rollback");
db.Query("DROP TRIGGER mock_failure");
var method=typeof(TShock).GetMethod("OnAccountDelete",BindingFlags.NonPublic|BindingFlags.Instance)!;
var stub=System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(TShock));
TShockAPI.Hooks.AccountHooks.AccountDelete += method.CreateDelegate<TShockAPI.Hooks.AccountHooks.AccountDeleteD>(stub);
Add(89,"KeepSSC");
var now=DateTime.UtcNow;
foreach(string identifier in new[]{"acc:KeepSSC","uuid:KeepSSC","ip:127.0.0.1"})
 TShock.Bans.InsertBan(identifier,"test","tester",now,now.AddHours(1));
var deleted=Run("delete","KeepSSC",89,bans:true);
Assert(deleted.Status=="200" && Count(89)==0 && InArchive(deleted,89)==1,"native account hook plus archive");
Assert(TShock.Bans.Bans.Values.Count(b=>b.Identifier.StartsWith("ip:")||b.Identifier.StartsWith("uuid:"))==2 && !TShock.Bans.Bans.Values.Any(b=>b.Identifier=="acc:KeepSSC"),"only own active bans");
Add(90,"FailAfterSSC");
db.Query("CREATE TRIGGER mock_user_failure BEFORE DELETE ON Users WHEN old.ID=90 BEGIN SELECT RAISE(ABORT,'simulated failure'); END;");
Assert(Run("delete","FailAfterSSC",90).Status=="500" && Count(90)==1 && TShock.UserAccounts.GetUserAccountByID(90)!=null,"failed deletion keeps SSC");
Assert(Run("message","Alice").Status=="409" && Run("teleport","Alice").Status=="409","offline actions rejected");
Assert(Run("uuid","Alice",42).Status=="200" && Run("rename","Alice",42).Status=="200","account changes");
Assert(Run("preview")["count"].ToString()=="3","preview");
var all=Run("clearAll",expected:"3");
Assert(all.Status=="200" && Count(90)+Count(87)+Count(88)==0 && InArchive(all,87)+InArchive(all,88)+InArchive(all,90)==3,"clear all verified");
db.Query($"INSERT INTO tsCharacter SELECT * FROM {all["archive"]}");
Assert(Count(87)+Count(88)+Count(90)==3,"restore archive");
TShock.Config=new();
TShock.ServerSideCharacterConfig=new();
TShock.Config.Settings.BCryptWorkFactor=4;
TShock.Groups=new GroupManager(db);
Assert(Run("create","NewUser").Status=="200" && TShock.UserAccounts.GetUserAccountByName("NewUser").Password.StartsWith("$2"),"create with bcrypt");
Assert(Run("create","newuser").Status=="409","case-insensitive duplicate");
// Exercise the same in-memory BanManager and persisted PlayerBans used by TShock.
RestObject Release(int ticket, string? fullDelete = null) {
 var q=new ParameterCollection();
 q.Add("ticket",ticket.ToString());
 if(fullDelete!=null)q.Add("fullDelete",fullDelete);
 return (RestObject)AdminActions.Unban(new RestRequestArgs(null,q,null,null));
}
string PanelMs(DateTime time) => Math.Floor(time.Ticks * 0.0001d - 62135596800000d + 0.5d).ToString("0");
RestObject Adjust(string tickets, string end, string? seconds, string? mode=null) {
 var q=new ParameterCollection();
 q.Add("tickets",tickets); q.Add("startMs",PanelMs(now)); q.Add("endMs",end);
 mode ??= seconds==null ? "until" : "extend";
 q.Add("mode",mode);
 q.Add(mode=="extend"?"durationSeconds":"untilMs",seconds??"permanent");
 return (RestObject)AdminActions.ChangeDuration(new RestRequestArgs(null,q,null,null));
}
var accountBan=TShock.Bans.InsertBan("acc:Adjust","original","Staff",now,DateTime.MaxValue).Ban!;
var ipBan=TShock.Bans.InsertBan("ip:192.0.2.91","original","Staff",now,DateTime.MaxValue).Ban!;
var pair=$"{accountBan.TicketNumber},{ipBan.TicketNumber}";
Assert(Adjust(pair,"permanent","0").Status=="400","invalid duration never becomes permanent");
var targetMs=DateTimeOffset.UtcNow.AddHours(2).ToUnixTimeMilliseconds();
Assert(Adjust(pair,"permanent","7200").Status=="409","permanent cannot extend");
Assert(Adjust(pair,"permanent",targetMs.ToString(),"until").Status=="200","adjust two existing tickets");
var sharedEnd=ipBan.ExpirationDateTime;
Assert(PanelMs(sharedEnd)==targetMs.ToString(),"exact selected date");
db.Query($"CREATE TRIGGER fail_duration BEFORE UPDATE ON PlayerBans WHEN old.TicketNumber={ipBan.TicketNumber} BEGIN SELECT RAISE(ABORT,'failed'); END;");
Assert(Adjust(pair,PanelMs(sharedEnd),"60").Status=="500" &&
 accountBan.ExpirationDateTime==sharedEnd && TShock.Bans.RetrieveAllBans().Single(b=>b.TicketNumber==accountBan.TicketNumber).ExpirationDateTime==sharedEnd,
 "database rejection rolls back the group");
db.Query("DROP TRIGGER fail_duration");
Assert(sharedEnd==accountBan.ExpirationDateTime && Math.Abs((sharedEnd-DateTime.UtcNow).TotalSeconds-7200)<5,"same new expiry in memory");
Assert(TShock.Bans.RetrieveAllBans().Count(b=>b.ExpirationDateTime==sharedEnd && b.Reason=="original" &&
 b.BanDateTime==now && b.BanningUser=="Staff" && (b.TicketNumber==ipBan.TicketNumber || b.TicketNumber==accountBan.TicketNumber))==2,
 "persisted tickets preserve original metadata");
Assert(Adjust(pair,PanelMs(sharedEnd),"7200").Status=="200","extend two active tickets");
Assert(ipBan.ExpirationDateTime==sharedEnd.AddHours(2) && accountBan.ExpirationDateTime==ipBan.ExpirationDateTime,"extension adds to existing expiry");
sharedEnd=ipBan.ExpirationDateTime;
Assert(Adjust(pair,PanelMs(sharedEnd),(targetMs-1000).ToString(),"until").Status=="200","set earlier future deadline");
sharedEnd=ipBan.ExpirationDateTime;
Assert(Adjust(pair,"permanent","60").Status=="409","reject stale duration");
Assert(Adjust(ipBan.TicketNumber.ToString(),PanelMs(sharedEnd),null).Status=="200" &&
 ipBan.ExpirationDateTime==DateTime.MaxValue && accountBan.ExpirationDateTime==sharedEnd,"only selected IP made permanent");
Assert(Adjust(pair,PanelMs(sharedEnd),"60").Status=="409" && accountBan.ExpirationDateTime==sharedEnd &&
 TShock.Bans.RetrieveAllBans().Single(b=>b.TicketNumber==accountBan.TicketNumber).ExpirationDateTime==sharedEnd,
 "stale second ticket rolls back first");
Assert(Release(ipBan.TicketNumber).Status=="200" && Adjust(ipBan.TicketNumber.ToString(),PanelMs(ipBan.ExpirationDateTime),"60").Status=="409",
 "released ticket cannot be extended");
var releasedEnd=ipBan.ExpirationDateTime;
var originalId=ipBan.TicketNumber.ToString();
Assert(Adjust(originalId,PanelMs(releasedEnd),targetMs.ToString(),"until").Status=="409","no implicit reban");
Assert(Adjust(originalId,PanelMs(releasedEnd),targetMs.ToString(),"reban").Status=="200","new ban for released IP");
Assert(ipBan.ExpirationDateTime==releasedEnd && TShock.Bans.RetrieveAllBans().Count(b=>b.Identifier==ipBan.Identifier)==2,"original release history preserved");
Assert(Adjust(originalId,PanelMs(releasedEnd),targetMs.ToString(),"reban").Status=="409","cannot replace active ban from old ticket");
var oldA=TShock.Bans.InsertBan("acc:OldBatch","reason","Staff",now,DateTime.MaxValue).Ban!;
var oldB=TShock.Bans.InsertBan("ip:192.0.2.137","reason","Staff",now,DateTime.MaxValue).Ban!;
Release(oldA.TicketNumber);
Release(oldB.TicketNumber);
var oldPair=$"{oldA.TicketNumber},{oldB.TicketNumber}";
var oldEnds=$"{PanelMs(oldA.ExpirationDateTime)},{PanelMs(oldB.ExpirationDateTime)}";
db.Query("CREATE TRIGGER fail_reban BEFORE INSERT ON PlayerBans WHEN new.Identifier='ip:192.0.2.137' BEGIN SELECT RAISE(ABORT,'failed'); END;");
Assert(Adjust(oldPair,oldEnds,targetMs.ToString(),"reban").Status=="500" &&
 TShock.Bans.RetrieveAllBans().Count(b=>b.Identifier==oldA.Identifier)==1 &&
 TShock.Bans.Bans.Values.Count(b=>b.Identifier==oldA.Identifier)==1,"failed reban removes only newly issued tickets");
db.Query("DROP TRIGGER fail_reban");
Assert(Adjust(oldPair,oldEnds,targetMs.ToString(),"reban").Status=="200" &&
 TShock.Bans.RetrieveAllBans().Count(b=>(b.Identifier==oldA.Identifier || b.Identifier==oldB.Identifier) &&
 PanelMs(b.ExpirationDateTime)==targetMs.ToString())==2,"reban a released group with distinct end times");
foreach (var legacy in new string?[] { "true", null, "false" }) {
 var identifier="acc:Release"+legacy;
 var deadline=legacy==null?DateTime.MaxValue:DateTime.UtcNow.AddDays(7);
 var ban=TShock.Bans.InsertBan(identifier,"keep reason","AntiCheat",now,deadline).Ban!;
 var ticket=ban.TicketNumber;
 var response=Release(ticket,legacy);
 Assert(response.Status=="200" && (bool)response["fullDelete"]==false && response["release"]!=null,"non-destructive release");
 var saved=TShock.Bans.RetrieveAllBans().Single(b=>b.TicketNumber==ticket);
 Assert(saved.Reason=="keep reason" && saved.BanningUser=="AntiCheat" && saved.BanDateTime==now
    && saved.ExpirationDateTime==ban.ExpirationDateTime && saved.ExpirationDateTime<=DateTime.UtcNow,
    "release keeps original ticket in database and expires in memory");
 Assert(!TShock.Bans.RetrieveBansByIdentifier(identifier).Any(),"released ticket is inactive");
 Assert(Release(ticket).Status=="409" && ban.ExpirationDateTime==saved.ExpirationDateTime,"second release rejected");
 Assert(TShock.Bans.InsertBan(identifier,"new","Staff",DateTime.UtcNow,deadline).Ban!.TicketNumber!=ticket,"reban keeps history");
}
Assert(Release(int.MaxValue).Status=="404","missing ticket");
RestObject BanAccount(string name, bool timed=false, string? revision=null) {
 var query = new ParameterCollection();
 query.Add("player",name);
 query.Add("uuid","client-must-not-choose");
 if(revision != null) query.Add("scopeRevision",revision);
 if(timed)query.Add("durationSeconds","1800");
 var request=new RestRequestArgs(null,query,null,null);
 return (RestObject)(timed?AdminActions.TimedBan(request):AdminActions.Ban(request));
}
Add(5001,"NativePlayer");
db.Query("UPDATE Users SET UUID=@0 WHERE ID=5001","native-device");
var nativeBan=BanAccount("NativePlayer");
Assert(nativeBan.Status=="200" && (int)nativeBan["bannedUUIDs"]==1 &&
 TShock.Bans.RetrieveBansByIdentifier("uuid:native-device").Any(),"native player full ban");
Add(5002,"CenterPlayer");
db.Query("UPDATE Users SET UUID=@0, KnownIPs=@1 WHERE ID=5002","stale-device","[\"8.8.8.85\"]");
using(TsWeb.Identity.DimensionAccountDirectory.Publish(field=>field=="managed"?"1":field=="users"?"Users":"")){
 Assert(BanAccount("CenterPlayer").Status=="503" &&
  !TShock.Bans.RetrieveBansByIdentifier("acc:CenterPlayer").Any(),"offline directory prevents partial ban");
 using var devices=TsWeb.Identity.DimensionDevices.Publish(_=>new(){[5002]=("CenterPlayer",["first-device","second-device","second-device"])});
 var detail=PlayerDocument.BuildDocument(TShock.UserAccounts.GetUserAccountByID(5002))!;
 Assert(detail["account"]!["uuids"]!.Count()==2 && (string?)detail["account"]!["uuid"]=="second-device","managed detail, all devices");
 var timed=BanAccount("CenterPlayer",true);
 Assert(timed.Status=="200" && (int)timed["bannedUUIDs"]==2 && (int)timed["bannedIPs"]==1,"managed timed ban counts");
 string[] wanted=["acc:CenterPlayer","uuid:first-device","uuid:second-device","ip:8.8.8.85"];
 Assert(wanted.All(id=>TShock.Bans.RetrieveBansByIdentifier(id).Single().ExpirationDateTime<DateTime.MaxValue),"managed timed tickets");
 var permanent=BanAccount("CenterPlayer");
 Assert(permanent.Status=="200" && wanted.All(id=>TShock.Bans.RetrieveBansByIdentifier(id).Single().ExpirationDateTime==DateTime.MaxValue),"managed permanent ban replaces each active ticket");
 Assert(!TShock.Bans.RetrieveAllBans().Any(b=>b.Identifier is "uuid:stale-device" or "uuid:client-must-not-choose"),"no stale or client supplied UUID");
}
Add(5003,"NoDevice");
var noDevice=BanAccount("NoDevice");
Assert(noDevice.Status=="200" && (int)noDevice["bannedUUIDs"]==0 && noDevice["response"].ToString()!.Contains("UUID 0"),"zero device count is explicit");
Add(5004,"DimensionDisabled");
db.Query("UPDATE Users SET UUID=@0 WHERE ID=5004","local-only");
using(TsWeb.Identity.DimensionAccountDirectory.Publish(field=>field=="managed"?"0":""))
using(TsWeb.Identity.DimensionDevices.Publish(_=>throw new InvalidOperationException("unexpected center call"))){
 var local=TShock.UserAccounts.GetUserAccountByID(5004);
 var detail=PlayerDocument.BuildDocument(local)!;
 Assert((string?)detail["account"]!["uuid"]=="local-only" && (bool)detail["account"]!["devicesAvailable"]!,
  "disabled dimensions display local UUID");
 var timed=BanAccount("DimensionDisabled",true);
 Assert(timed.Status=="200" && (int)timed["bannedUUIDs"]==1 &&
  TShock.Bans.RetrieveBansByIdentifier("uuid:local-only").Single().ExpirationDateTime<DateTime.MaxValue,
  "disabled dimensions use local UUID for timed ban");
}
Add(5005,"Unmapped");
db.Query("UPDATE Users SET UUID=@0, KnownIPs=@1 WHERE ID=5005","stale-backup","[\"8.8.8.86\"]");
using(TsWeb.Identity.DimensionAccountDirectory.Publish(field=>field=="managed"?"1":field=="users"?"Users":"")){
 using(var mismatch=TsWeb.Identity.DimensionDevices.Publish(_=>new(){[5005]=("Other",["other-device"])})){
  var before=TShock.Bans.RetrieveAllBans().Count();
  Assert(BanAccount("Unmapped",true).Status=="503" && TShock.Bans.RetrieveAllBans().Count()==before,
   "mismatched mapping refuses timed ban before writing any tickets");
 }
 using var empty=TsWeb.Identity.DimensionDevices.Publish(_=>new(){[5005]=("Unmapped",[])});
 var verified=BanAccount("Unmapped");
 Assert(verified.Status=="200" && (int)verified["bannedUUIDs"]==0 &&
  TShock.Bans.RetrieveBansByIdentifier("acc:Unmapped").Any() && TShock.Bans.RetrieveBansByIdentifier("ip:8.8.8.86").Any() &&
  !TShock.Bans.RetrieveBansByIdentifier("uuid:stale-backup").Any(), "confirmed empty center list never revives stale UUID");
}
RestObject FromPanel(string operation,string rows) {
 var form=new ParameterCollection();
 form.Add("operation",operation);
 form.Add("player","PanelLegacy");
 form.Add("username","PanelLegacy");
 form.Add("uuid","ignored");
 form.Add("projection",rows);
 if(operation=="timed-ban")form.Add("durationSeconds","600");
 var run=typeof(AdminActions).Assembly.GetType("TsWebBase.CenterOperation")!.GetMethod("Run",BindingFlags.NonPublic|BindingFlags.Static)!;
 return (RestObject)run.Invoke(null,[new RestRequestArgs(null,form,null,null)])!;
}
Add(5006,"PanelLegacy");
Add(5007,"Linked");
var projection="""[{"localId":5006,"name":"PanelLegacy","uuids":["one","two"]},{"localId":5007,"name":"Linked","uuids":["two"]}]""";
Assert(FromPanel("ban",projection).Status=="409","relay cannot override native mode");
using(TsWeb.Identity.DimensionAccountDirectory.Publish(field=>field=="managed"?"1":field=="users"?"Users":"")){
 Assert(FromPanel("ban","[]").Status=="503" && !TShock.Bans.RetrieveBansByIdentifier("acc:PanelLegacy").Any(),"missing projection blocks ban");
 Assert(FromPanel("ban","[{}]").Status=="409","malformed relay rejected");
 Assert((int)FromPanel("duplicateips",projection)["count"]==1,"relay links second UUID");
 Assert(FromPanel("allduplicateips",projection).Status=="200","relay bulk query");
 var relayPreview=FromPanel("ban-scope",projection);
 Assert(relayPreview.Status=="200" && ((BanScope.Related[])relayPreview["accounts"]).Single().name=="Linked","relay preview links second device");
 var relay=FromPanel("timed-ban",projection);
 Assert(relay.Status=="200" && (int)relay["bannedUUIDs"]==2 && TShock.Bans.RetrieveBansByIdentifier("uuid:two").Single().ExpirationDateTime<DateTime.MaxValue,"relay timed ban");
 Assert(FromPanel("ban",projection).Status=="200" && TShock.Bans.RetrieveBansByIdentifier("uuid:one").Single().ExpirationDateTime==DateTime.MaxValue && !TShock.Bans.RetrieveBansByIdentifier("uuid:ignored").Any(),"relay permanent ban");
 using var active=TsWeb.Identity.DimensionDevices.Publish(_=>new());
 Assert(FromPanel("ban",projection).Status=="409","relay cannot override active provider");
}

string[] nonPublic = ["10.0.1.2","127.0.0.2","0.0.0.0","172.16.0.1","172.31.255.255",
 "192.168.2.12","100.64.0.0","100.127.255.255","169.254.2.8","192.0.0.1","192.0.2.7",
 "198.18.2.1","198.19.2.1","198.51.100.7","203.0.113.7","224.0.0.1","255.255.255.255",
 "::","::1","::ffff:192.168.2.12","::ffff:7f00:1","::ffff:100.80.7.1","fc00::1","fd12:3456::1",
 "fe80::2%5","fe80::2","fec0::1","ff02::3","64:ff9b::a00:1","2002:a00::1","2001:db8::1","3fff::1",
 "localhost","127.1","8888","8.8.8.8:2","broken"];
Assert(nonPublic.All(v=>BanScope.PublicIp(v)==null),"exclude private, carrier, local, special, mapped and invalid addresses");
Assert(BanScope.PublicIp("::ffff:8.8.8.8")=="8.8.8.8" && BanScope.PublicIp("2606:4700:4700:0::1111")=="2606:4700:4700::1111"
 && BanScope.PublicIp("172.32.0.1")!=null && BanScope.PublicIp("100.128.0.1")!=null,"normalize public IPs without over-filtering");
void MakeAccount(int id, string name, string uuid, params string[] ips) {
 Add(id,name);
 db.Query("UPDATE Users SET UUID=@0, KnownIPs=@1 WHERE ID=@2",uuid,Newtonsoft.Json.JsonConvert.SerializeObject(ips),id);
}
MakeAccount(5100,"Owner","Device-X",[..nonPublic,"8.8.8.8","::ffff:8.8.8.8","2606:4700:4700:0::1111"]);
MakeAccount(5101,"ViaIP","Device-Y","::ffff:8.8.8.8","9.9.9.9");
MakeAccount(5102,"ViaUUID","device-x","192.168.2.12");
MakeAccount(5103,"Indirect","Device-Y","9.9.9.9");
MakeAccount(5104,"LanOnly","Device-Z","192.168.2.12","fd12:3456::1","::ffff:100.80.7.1");
MakeAccount(5105,"LiveMatch","");
var scope = BanScope.Read(TShock.UserAccounts.GetUserAccountByID(5100),null)!;
var attempted = new List<string>();
BanScope.Connection Client(int? id, string name, string ip="", string uuid="") =>
 new(id,name,ip,uuid,msg=>{attempted.Add(name); if(name=="Guest")throw new Exception("disconnected"); return name!="ViaUUID";});
BanScope.Connection[] clients = [Client(5100,"Owner","192.168.2.12"),Client(5101,"ViaIP"),Client(5102,"ViaUUID"),
 Client(5103,"Indirect","9.9.9.9","Device-Y"),Client(5104,"LanOnly","::ffff:192.168.2.12"),
 Client(null,"Owner","10.0.1.2"),Client(null,"Guest","8.8.8.8","Device-X"),
 Client(5105,"LiveMatch","2606:4700:4700::1111"),Client(null,"Guest2","","DEVICE-X")];
var sample=scope.Preview(clients);
Assert(((BanScope.Related[])sample["accounts"]).Select(a=>a.name).SequenceEqual(["ViaIP","ViaUUID","LiveMatch"])
 && (int)sample["online"]==6 && (int)sample["excluded"]==nonPublic.Length, "direct online, history and guest matches only");
var outcome=scope.Kick(clients,"test");
Assert(attempted.SequenceEqual(["Owner","ViaIP","ViaUUID","Guest","LiveMatch","Guest2"])
 && outcome.FailedNames.SequenceEqual(["ViaUUID","Guest"]) && outcome.Names.Count==4 && (int)sample["guests"]==2,
 "kick all matches once, tolerate failure and skip LAN, nickname and indirect matches");
Assert(scope.Match([Client(5105,"LiveMatch"),Client(5105,"LiveMatch","8.8.8.8")]).Hits.Count==2,
 "first slot is also kicked when a later connection of that account matches");
RestObject PreviewOwner(){
 var q=new ParameterCollection();q.Add("player","Owner");
 return (RestObject)AdminActions.PreviewBan(new RestRequestArgs(null,q,null,null));
}
var firstScope=PreviewOwner();
Assert(firstScope.Status=="200" && (int)firstScope["existing"]==0 && ((string[])firstScope["ips"]).Length==2,"read-only preview deduplicates IPs");
MakeAccount(5106,"NewLink","device-x");
Assert(BanAccount("Owner",revision:(string)firstScope["revision"]).Status=="409" &&
 !TShock.Bans.RetrieveBansByIdentifier("acc:Owner").Any(),"changed association refuses stale preview before writing");
var secondScope=PreviewOwner();
var complete=BanAccount("Owner",true,(string)secondScope["revision"]);
Assert(complete.Status=="200" && (int)complete["bannedIPs"]==2 && (int)PreviewOwner()["existing"]==4 &&
 !TShock.Bans.RetrieveBansByIdentifier("acc:ViaIP").Any() && !TShock.Bans.RetrieveBansByIdentifier("ip:9.9.9.9").Any()
 && !TShock.Bans.RetrieveBansByIdentifier("uuid:Device-Y").Any()
 && !nonPublic.Any(ip=>TShock.Bans.RetrieveBansByIdentifier("ip:"+ip).Any()), "only target, devices and public IPs written");
Assert(BanAccount("Owner",revision:(string)secondScope["revision"]).Status=="409","stale ticket set cannot overwrite timed ban");
var otherRoute = new SecureRestCommand("/data/base/players/ban-scope",_=>new RestObject(),"data.rest.invsee");
var routes = new List<RestCommand> { otherRoute };
for(int i=0;i<2;i++)
 routes.Add(new SecureRestCommand("/data/base/players/center-operation",_=>new RestObject("400") {["error"]="未知操作"},"tsweb.base.centerdevices"));
Assert(BasePlugin.Unregister(routes,[BasePlugin.CenterOperationPath])==2 && routes.Single()==otherRoute,
 "hot upgrade removes all stale 2.13.2 center handlers and preserves unrelated routes");
Assert(BasePlugin.Unregister(routes,[BasePlugin.CenterOperationPath])==0,"clean startup is idempotent");
public class Silent: DispatchProxy{protected override object? Invoke(MethodInfo? m,object?[]? a)=>m?.ReturnType==typeof(bool)?true:null;}
