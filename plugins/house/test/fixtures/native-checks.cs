using System.Reflection;
using System.IO.Compression;
using System.Security.Cryptography;
using TsWebHouse;
int count=0;
void Check(bool value,string label){if(!value)throw new Exception(label);count++;}
var validate=typeof(HouseImporter).GetMethod("ValidateDocument",BindingFlags.Static|BindingFlags.NonPublic)!;
(byte[]? raw,string error) Validate(TsbDocument doc){object?[] args=[doc,""];var bytes=(byte[]?)validate.Invoke(null,args);return(bytes,(string)args[1]!);}
TsbDocument Doc(byte[] raw,int w=3,int h=2,bool gzip=false){byte[] packed=raw;if(gzip){using var ms=new MemoryStream();using(var gz=new GZipStream(ms,CompressionLevel.Optimal,true))gz.Write(raw);packed=ms.ToArray();}return new(){Format="tsweb-building",FormatVersion=1,Size=new(){Width=w,Height=h},Tile=new(){Encoding="raw14",Compression=gzip?"gzip":"none",ExpectedCount=w*h,Data=Convert.ToBase64String(packed),Checksum=Convert.ToHexString(SHA256.HashData(raw)).ToLowerInvariant()}};}
var raw=new byte[84];raw[5]=0x20;raw[6]=0x80;raw[9]=0xe0;
Check(Validate(Doc(raw)).raw?.SequenceEqual(raw)==true,"coating flags roundtrip, not rejected as reserved bits");
Check(Validate(Doc(raw,gzip:true)).raw?.SequenceEqual(raw)==true,"bounded gzip valid document");
var hash=Doc(raw);hash.Tile.Checksum="bad";Check(Validate(hash).raw==null,"checksum rejects damaged data");
var bomb=Doc(new byte[100000],1,1,true);Check(Validate(bomb).raw==null,"gzip expansion rejected before full allocation");
var bad=Doc(raw);bad.Size.Width=4097;Check(Validate(bad).raw==null,"dimension limit");
var shape=(byte[])raw.Clone();shape[6]=0x70;Check(Validate(Doc(shape)).raw==null,"invalid slope");
var tile=(byte[])raw.Clone();tile[0]=255;tile[1]=255;Check(Validate(Doc(tile)).raw==null,"unsupported active tile ID");
var missing=Doc(raw);missing.Tile=null!;Check(Validate(missing).raw==null,"null tile is a validation failure");
var entity=Doc(raw);entity.Entities=[new(){Type="chest",X=4,Y=0}];Check(Validate(entity).raw==null,"entity bounds");
entity.Entities=[new(){Type="chest",X=0,Y=0,Items=[new(){Slot=0,Id=1,Stack=1},new(){Slot=0,Id=1,Stack=1}]}];Check(Validate(entity).raw==null,"duplicate chest slot");
var col=typeof(HouseImporter).GetMethod("ColPos",BindingFlags.Static|BindingFlags.NonPublic)!;var row=typeof(HouseImporter).GetMethod("RowPos",BindingFlags.Static|BindingFlags.NonPublic)!;
Check((int)col.Invoke(null,[8,"bottomRight"])! == 7 && (int)row.Invoke(null,[5,"bottomRight"])! == 4,"bottom right alignment uses inclusive last cell");
Check((int)col.Invoke(null,[8,"center"])! == 3 && (int)row.Invoke(null,[5,"topLeft"])! == 0,"even center and top left alignment");
var assembly=typeof(HouseImporter).Assembly;
var conflict=typeof(HousePlugin).GetMethod("HasHouseModule",BindingFlags.Static|BindingFlags.NonPublic)!;
Type LegacyType(bool house){var a=System.Reflection.Emit.AssemblyBuilder.DefineDynamicAssembly(new AssemblyName("Legacy"+Guid.NewGuid().ToString("N")),System.Reflection.Emit.AssemblyBuilderAccess.Run);var m=a.DefineDynamicModule("test");if(house)m.DefineType("HouseRegion.HouseCore",TypeAttributes.Public).CreateType();return m.DefineType("TShockData.TShockData",TypeAttributes.Public).CreateType()!;}
Check(!(bool)conflict.Invoke(null,[LegacyType(false),"AntiCheat"])!,"independent AntiCheat with legacy entry type does not block House");
Check((bool)conflict.Invoke(null,[LegacyType(true),"TSWeb"])!,"legacy monolith with HouseCore blocks duplicate protection");
Check((bool)conflict.Invoke(null,[typeof(HousePlugin),"HouseRegion"])!,"standalone old HouseRegion blocks duplicate protection");
var filename=assembly.GetType("TsWebHouse.BuildingFiles")!.GetMethod("Name",BindingFlags.Static|BindingFlags.NonPublic)!;
Check((string)filename.Invoke(null,["valid.trb"])! == "valid.trb","TRB supported");
bool rejected=false;try{filename.Invoke(null,["../bad.tsb"]);}catch(TargetInvocationException e){rejected=e.InnerException is ArgumentException;}Check(rejected,"path traversal rejected");
var form=assembly.GetType("TsWebHouse.HouseForm")!.GetMethod("Decode",BindingFlags.Static|BindingFlags.NonPublic)!;
Dictionary<string,string> Form(string text){using var body=new MemoryStream(System.Text.Encoding.UTF8.GetBytes(text));return (Dictionary<string,string>)form.Invoke(null,[body])!;}
Check(Form("file=%E6%88%BF%E5%B1%8B.trb&data=ab%2Bcd&world=42")["file"]=="房屋.trb","native POST form decodes UTF8 without middleware");
Check(Form("commands=%5B%5D&name=a+b")["commands"]=="[]" && Form("name=a+b")["name"]=="a b","empty commands and form spaces");
bool RejectForm(string text){try{Form(text);return false;}catch(TargetInvocationException e){return e.InnerException is ArgumentException;}}
Check(RejectForm("x=1&x=2"),"duplicate form fields rejected");
Check(RejectForm("data="+new string('a',24576)),"oversize form rejected");
// Use real HouseRequest and BuildingFiles in a task-local directory, without starting a game server.
var files=assembly.GetType("TsWebHouse.BuildingFiles")!;
var root=(string)files.GetField("Root",BindingFlags.Static|BindingFlags.NonPublic)!.GetValue(null)!;
Check(Path.GetFullPath(root).StartsWith(Path.GetFullPath(Environment.CurrentDirectory)+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase),"upload tests stay within the isolated fixture directory");
var upload=files.GetMethod("Upload",BindingFlags.Static|BindingFlags.NonPublic)!;
var saveBytes=System.Text.Encoding.UTF8.GetBytes(Newtonsoft.Json.JsonConvert.SerializeObject(Doc(raw),new Newtonsoft.Json.JsonSerializerSettings{ContractResolver=new Newtonsoft.Json.Serialization.CamelCasePropertyNamesContractResolver()}));
var fileName="fixture-"+Guid.NewGuid().ToString("N")+".trb";
var uploadId=Guid.NewGuid().ToString();
string Url64(byte[] b)=>Convert.ToBase64String(b).TrimEnd('=').Replace('+','-').Replace('/','_');
HouseRequest Request(Dictionary<string,string> fields){var request=(HouseRequest)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(HouseRequest));typeof(HouseRequest).GetField("form",BindingFlags.Instance|BindingFlags.NonPublic)!.SetValue(request,fields);return request;}
object Upload(int index,byte[] data,bool final,string? id=null,string? hash=null){return upload.Invoke(null,[Request(new(){["file"]=fileName,["uploadId"]=id??uploadId,["index"]=index.ToString(),["total"]=saveBytes.Length.ToString(),["sha256"]=hash??Convert.ToHexString(SHA256.HashData(saveBytes)).ToLowerInvariant(),["data"]=Url64(data),["final"]=final?"1":"0"})])!;}
var middle=saveBytes.Length/2;
var begin=Upload(0,saveBytes[..middle],false);
Check(!File.Exists(Path.Combine(root,fileName)),"partial upload cannot become a formal building file");
var duplicate=Upload(0,saveBytes[..middle],false);
Check(Newtonsoft.Json.JsonConvert.SerializeObject(duplicate).Contains("409"),"duplicate chunk rejected without appending");
var commit=Upload(1,saveBytes[middle..],true);
Check(File.ReadAllBytes(Path.Combine(root,fileName)).SequenceEqual(saveBytes),"ordered chunks commit exact bytes after SHA validation");
var collide=Upload(0,saveBytes,true,Guid.NewGuid().ToString());
Check(Newtonsoft.Json.JsonConvert.SerializeObject(collide).Contains("409")&&File.ReadAllBytes(Path.Combine(root,fileName)).SequenceEqual(saveBytes),"existing local archive is never overwritten by upload");
bool corrupt=false;try{Upload(0,saveBytes,true,Guid.NewGuid().ToString(),new string('a',64));}catch(TargetInvocationException e){corrupt=e.InnerException is ArgumentException;}
Check(corrupt&&!Directory.GetFiles(Path.Combine(root,".uploads")).Any(),"checksum failure cleans the staged partial file");
var configure=typeof(HouseCommandRunner).GetMethod("CanConfigure",BindingFlags.Static|BindingFlags.NonPublic)!;
var approve=typeof(HouseCommandRunner).GetMethod("IsExecutionApproved",BindingFlags.Static|BindingFlags.NonPublic)!;
foreach(var admin in new[]{false,true})
foreach(var self in new[]{false,true})
foreach(var bypass in new[]{false,true})
    Check((bool)configure.Invoke(null,[admin,self,bypass])! == (admin || (self && !bypass)),$"command configuration admin={admin} self={self} bypass={bypass}");
foreach(var self in new[]{false,true})
foreach(var bypass in new[]{false,true})
foreach(var approved in new[]{false,true})
    Check((bool)approve.Invoke(null,[new HouseCommandConfig{AsSelf=self,BypassPermission=bypass,AdminApproved=approved}])! == (approved || (self && !bypass)),$"command execution self={self} bypass={bypass} approved={approved}");
var legacy=Newtonsoft.Json.JsonConvert.DeserializeObject<HouseCommandConfig>("{\"asSelf\":false,\"bypass\":true}")!;
Check(!(bool)approve.Invoke(null,[legacy])!,"legacy privileged commands require fresh administrator approval");
// Exercise actual OTAPI chest storage; no live world is started or changed.
Terraria.Program.SavePath=Environment.CurrentDirectory;
var chest=new Terraria.Chest(0,10,10);
for(var slot=0;slot<chest.item.Length;slot++)chest.item[slot]=new Terraria.Item();
chest.item[7]=new Terraria.Item{type=1,stack=12};
Terraria.Chest.Assign(chest);
Check(!Terraria.Chest.DestroyChest(10,10),"vanilla chest destruction refuses occupied chests");
var removeChest=typeof(HouseImporter).GetMethod("RemoveChestForPaste",BindingFlags.Static|BindingFlags.NonPublic)!;
removeChest.Invoke(null,[10,10]);
Check(Terraria.Chest.FindChest(10,10)<0 && Terraria.Main.chest[0]==null,"paste removes occupied chest from both stores");
Terraria.Chest.Assign(chest);
var restoreChest=typeof(HouseImporter).GetMethod("RestoreChest",BindingFlags.Static|BindingFlags.NonPublic)!;
restoreChest.Invoke(null,[10,10,new TsbEntity{Type="chest",Name="restored",Items=[new(){Slot=0,Id=1,Stack=3}]}]);
Check(chest.item[0].type==1 && chest.item[0].stack==3 && chest.name=="restored","sparse chest archive restores saved slots and name");
Check(chest.item[7].type==0 && chest.item[7].stack==0,"sparse chest archive clears old unsaved items");
restoreChest.Invoke(null,[10,10,new TsbEntity{Type="chest",Items=null}]);
Check(chest.item.All(i=>i!=null && i.type==0),"empty chest archive clears every slot");
Terraria.Chest.RemoveChest(0);
var settingsType=assembly.GetType("TsWebHouse.HouseSettings")!;
var parseSettings=settingsType.GetMethod("Parse",BindingFlags.Static|BindingFlags.NonPublic)!;
var saveSettings=settingsType.GetMethod("Save",BindingFlags.Static|BindingFlags.NonPublic)!;
var parsed=(Dictionary<string,bool>)parseSettings.Invoke(null,["{\"chest\":true,\"notifyEnter\":false}"])!;
Check(parsed.Count==2 && parsed["chest"] && !parsed["notifyEnter"],"settings accept explicit boolean patch");
foreach(var invalid in new[]{"{\"Commands\":true}","{\"chest\":1}","{\"chest\":true,\"chest\":false}"}) {
    bool rejectedSettings=false;try{parseSettings.Invoke(null,[invalid]);}catch(TargetInvocationException){rejectedSettings=true;}
    Check(rejectedSettings,"invalid settings rejected: "+invalid);
}
Database.EnsureTable();
var fixtureWorld=Terraria.Main.worldID.ToString();
using(var conn=Database.GetConnection()) { using var cmd=conn.CreateCommand();cmd.CommandText="INSERT INTO HousingDistrict(Name,TopX,TopY,Width,Height,Author,WorldID,AllowEntry) VALUES('settings-fixture',0,0,3,2,'1',@world,1)";cmd.Parameters.AddWithValue("@world",fixtureWorld);cmd.ExecuteNonQuery(); }
HouseCore.Houses=HouseManager.LoadAllHouses(fixtureWorld);
var settingsHouse=HouseCore.Houses.Single(h=>h.Name=="settings-fixture");
object Save(string name,string world,string json)=>saveSettings.Invoke(null,[Request(new(){["name"]=name,["world"]=world,["settings"]=json})])!;
var savedSettings=Save(settingsHouse.Name,fixtureWorld,"{\"chest\":true,\"notifyEnter\":true}");
Check(Newtonsoft.Json.JsonConvert.SerializeObject(savedSettings).Contains("success") && settingsHouse.AllowChest==1 && settingsHouse.NotifyEnter==1,"settings update active protection object after database commit");
var reloaded=HouseManager.LoadAllHouses(fixtureWorld).Single();
Check(reloaded.AllowChest==1 && reloaded.NotifyEnter==1,"settings persist both changed fields");
Check(reloaded.AllowEntry==1,"sparse settings preserve fields absent from patch");
Check(Newtonsoft.Json.JsonConvert.SerializeObject(Save(settingsHouse.Name,fixtureWorld+"9","{\"chest\":false}")).Contains("409"),"stale world settings rejected");
Check(HouseManager.LoadAllHouses(fixtureWorld).Single().AllowChest==1,"stale world settings never reach storage");
Check(Newtonsoft.Json.JsonConvert.SerializeObject(Save("missing",fixtureWorld,"{\"chest\":false}")).Contains("404"),"missing house settings rejected");
var membersType=assembly.GetType("TsWebHouse.HouseMembers")!;
var applyMember=membersType.GetMethod("Apply",BindingFlags.Static|BindingFlags.NonPublic)!;
var saveMember=membersType.GetMethod("Save",BindingFlags.Static|BindingFlags.NonPublic)!;
object Member(string role,string action,string id)=>applyMember.Invoke(null,[settingsHouse,role,action,id])!;
bool Success(object result)=>Newtonsoft.Json.JsonConvert.SerializeObject(result).Contains("success");
Check(Success(Member("owner","add","2")) && settingsHouse.Owners.SequenceEqual(new[]{"2"}),"members add co-owner to active object");
Check(HouseManager.LoadAllHouses(fixtureWorld).Single().Owners.SequenceEqual(new[]{"2"}),"co-owner persists in native database");
Check(Success(Member("owner","add","2")) && settingsHouse.Owners.Count==1,"duplicate add is idempotent");
Check(Success(Member("user","add","3")) && settingsHouse.Users.SequenceEqual(new[]{"3"}),"shared user add uses independent role");
Check(settingsHouse.Owners.SequenceEqual(new[]{"2"}) && settingsHouse.AllowChest==1,"member changes preserve co-owners and settings");
Check(Success(Member("owner","remove","2")) && settingsHouse.Owners.Count==0,"co-owner can be removed");
Check(settingsHouse.Users.SequenceEqual(new[]{"3"}),"removing owner preserves shared users");
Check(Success(Member("author","transfer","4")) && settingsHouse.Author=="4","primary ownership transfer updates live object");
Check(HouseManager.LoadAllHouses(fixtureWorld).Single().Author=="4","primary owner transfer persists");
Check(Newtonsoft.Json.JsonConvert.SerializeObject(Member("user","add","4")).Contains("409"),"primary owner cannot be redundantly shared");
Check(Success(Member("user","remove","3")) && settingsHouse.Users.Count==0,"shared user removal persists");
foreach(var invalid in new[]{new[]{"Author","add","2"},new[]{"author","remove","4"},new[]{"user","add","0"},new[]{"user","remove","2,3"}}) {
    bool rejectedMember=false;try{Member(invalid[0],invalid[1],invalid[2]);}catch(TargetInvocationException){rejectedMember=true;}
    Check(rejectedMember,"invalid member operation rejected");
}
using(var conn=Database.GetConnection()) { using var cmd=conn.CreateCommand();cmd.CommandText="UPDATE HousingDistrict SET Users='88' WHERE Name='settings-fixture'";cmd.ExecuteNonQuery(); }
Check(Newtonsoft.Json.JsonConvert.SerializeObject(Member("user","add","5")).Contains("409"),"stale in-memory membership rejects overwrite");
Check(HouseManager.LoadAllHouses(fixtureWorld).Single().Users.SequenceEqual(new[]{"88"}) && settingsHouse.Users.Count==0,"conflicted member mutation preserves disk and runtime");
var staleMember=saveMember.Invoke(null,[Request(new(){["name"]=settingsHouse.Name,["world"]=fixtureWorld+"9",["role"]="user",["action"]="remove",["accountId"]="88"})])!;
Check(Newtonsoft.Json.JsonConvert.SerializeObject(staleMember).Contains("409"),"stale world member operation rejected before storage");
foreach (var role in new[]{"owner","user"}) {
    var largeMembers=Enumerable.Range(1000,202).Select(x=>x.ToString()).ToList();
    if(role=="owner") settingsHouse.Owners=largeMembers; else settingsHouse.Users=largeMembers;
    using(var conn=Database.GetConnection()) { using var cmd=conn.CreateCommand();cmd.CommandText="UPDATE HousingDistrict SET "+(role=="owner"?"Owners":"Users")+"=@members WHERE Name='settings-fixture'";cmd.Parameters.AddWithValue("@members",string.Join(",",largeMembers));cmd.ExecuteNonQuery(); }
    Check(Newtonsoft.Json.JsonConvert.SerializeObject(Member(role,"add","2000")).Contains("400"),"oversized legacy "+role+" list still rejects new grants");
    Check(Success(Member(role,"add","1000")),"existing grant remains idempotent on oversized "+role+" list");
    Check(Success(Member(role,"remove","1000")),"oversized legacy "+role+" list permits revocation");
    var remaining=role=="owner"?settingsHouse.Owners:settingsHouse.Users;
    Check(remaining.Count==201&&!remaining.Contains("1000"),"revoked legacy "+role+" loses active authorization");
    var persisted=HouseManager.LoadAllHouses(fixtureWorld).Single();
    var persistedMembers=role=="owner"?persisted.Owners:persisted.Users;
    Check(persistedMembers.SequenceEqual(remaining),"oversized legacy "+role+" revocation persists");
    Check(Success(Member(role,"remove","1001")) && (role=="owner"?settingsHouse.Owners:settingsHouse.Users).Count==200,"legacy "+role+" list can shrink to the limit");
    Check(Newtonsoft.Json.JsonConvert.SerializeObject(Member(role,"add","2000")).Contains("400"),"at-limit "+role+" list rejects new grants");
    Check(Success(Member(role,"remove","1002")) && Success(Member(role,"add","2000")),"below-limit "+role+" list permits new grants");
}
Console.WriteLine($"{count} house native checks passed");
