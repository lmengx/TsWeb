using Newtonsoft.Json.Linq;
using Terraria;
using TsWebHistory;
using TShockAPI;
using System.IO.Compression;
using System.Buffers.Binary;
static class Checks {
 static int passed;static void Assert(bool test,string message){if(!test)throw new Exception(message);passed++;}
 static Cell Cell(int x,int y,int type,bool active=true)=>new(x,y,new(StringComparer.Ordinal){["active"]=active?"1":"0",["type"]=type.ToString(),["wall"]="0",["object"]=$"{x},{y},1,1"});
 static Edit Edit(int x,int before,int after,long time=100,string account="1")=>new(0,WorldState.World,time,account,"Alice","player",17,new(){new(Cell(x,8,before,before>=0),Cell(x,8,after,after>=0))});
 static JObject Json(object o)=>JObject.FromObject(o);static string Id(object o)=>Json(o).Value<string>("taskId")!;
 static JObject Poll(HistoryEngine engine,object ticket){var id=Id(ticket);for(var i=0;i<5000;i++){engine.Tick();var r=Json(engine.Poll("owner",id));if(r.Value<string>("state") is not ("queued" or "running" or "prepared"))return r;Thread.Sleep(1);}throw new Exception("task timeout");}
 static JObject Success(HistoryEngine e,object ticket){var r=Poll(e,ticket);Assert(r.Value<string>("state")=="completed",r.ToString());return (JObject)r["result"]!;}
 public static void Main(string[] args){var folder=args[0];Directory.CreateDirectory(folder);SplitChecks.Run(folder,Assert);StorageChecks.Run(folder,Assert);PersistenceChecks.Run(folder,Assert);VisualStates();RetentionChecks(folder);Migration(folder);MigratedRollback(folder);Core(folder);Capture();ChestCapture();Engine(folder);ChestChecks(folder);ChestDaysChecks(folder);SlotSelectionChecks(folder);LargeMapChecks(folder);AreaChecks(folder);LargeSearchChecks(folder);Console.WriteLine($"History checks passed: {passed}");}
 static void RetentionChecks(string folder){
  var path=Path.Combine(folder,"retention.sqlite");
  using(var store=new HistoryStore(path)){
   Assert(store.RetentionDays==7,"retention defaults to seven days");
   foreach(var bad in new[]{0,-1,3651}){bool rejected=false;try{store.RetentionDays=bad;}catch(ArgumentException){rejected=true;}Assert(rejected&&store.RetentionDays==7,"invalid retention rejected without mutation");}
   store.RetentionDays=20;
   var old=store.Save(Edit(1,1,2,99));
   store.Save(Edit(2,1,2,100));store.Save(Edit(3,1,2,101));
   var ancestor=store.Save(Edit(4,1,2,10));var parent=store.Save(Edit(4,2,3,20) with {Originals=new[]{ancestor.Id}});
   store.Save(Edit(4,3,4,110) with {Originals=new[]{parent.Id}});
   var chest=store.Save(Edit(5,1,2,30) with {Domain="chest",Kind="打开"});
   store.Save(Edit(6,1,2,30) with {World="other"});
   store.Save(Edit(7,1,2,1) with {World="review-world"});
   store.Task("review","review-world","owner","needs-review",new{});
   using(var raw=new Microsoft.Data.Sqlite.SqliteConnection("Data Source="+HistoryStore.ChestFile(path))){
    raw.Open();using var markers=raw.CreateCommand();markers.CommandText=$"INSERT INTO chest_reversed VALUES({chest.Id},5,8,'old'); INSERT INTO chest_field_reversed VALUES({chest.Id},5,8,'name','old')";markers.ExecuteNonQuery();
   }
   Assert(store.PurgeExpired(100,1)==1,"purge bounded batch");
   Assert(store.PurgeExpired(100)==2,"purge expires map and chest across worlds");
   Assert(store.ReadEdits(WorldState.World,new[]{old.Id,chest.Id}).Count==0,"expired payloads removed");
   Assert(store.ReadEdits(WorldState.World,new[]{ancestor.Id,parent.Id}).Count==2,"retained recursive undo ancestors survive");
   Assert(store.Query(new Filter(WorldState.World,"",100,102),long.MaxValue).Count==2,"exact cutoff and newer rows retained");
   Assert(store.ChestHeads().Count==1&&store.HasTask("review"),"container baseline and review evidence retained");
   Assert(store.Query(new Filter("review-world","",0,100),long.MaxValue).Count==1,"pending review protects its world event evidence");
   Assert(!store.Reversed(chest.Id,5,8),"expired chest reversal markers removed atomically");
   using var db=new Microsoft.Data.Sqlite.SqliteConnection("Data Source="+HistoryStore.MapFile(path));db.Open();using var sql=db.CreateCommand();sql.CommandText="ATTACH $c AS chest";sql.Parameters.AddWithValue("$c",HistoryStore.ChestFile(path));sql.ExecuteNonQuery();sql.Parameters.Clear();
   foreach(var table in new[]{"cells","chest_items"}){sql.CommandText="SELECT COUNT(*) FROM "+table+" WHERE event NOT IN (SELECT id FROM "+(table=="cells"?"main":"chest")+".events)";Assert(Convert.ToInt32(sql.ExecuteScalar())==0,"no orphaned "+table);}
   Assert(store.PurgeExpired(100)==0,"purge is idempotent");
  }
  using(var store=new HistoryStore(path))Assert(store.RetentionDays==20,"retention persists across reload");
  var auto=Path.Combine(folder,"retention-engine.sqlite");
  using(var store=new HistoryStore(auto)){store.Save(Edit(1,1,2,1));store.Save(Edit(2,1,2,DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));}
  using(var engine=new HistoryEngine(auto)){
   engine.Tick();Assert(Json(engine.Retention()).Value<int>("retentionDays")==7,"engine exposes default");
   engine.SetRetention(10);engine.Tick();
   for(var i=0;i<2000&&Json(engine.Retention()).Value<long>("deletedRecords")==0;i++)Thread.Sleep(1);
   Assert(Json(engine.Retention()).Value<long>("deletedRecords")==1,"scheduled cleanup removes expired records on writer");
   using var store=new HistoryStore(auto);Assert(store.Query(new Filter(WorldState.World,"",0,long.MaxValue),long.MaxValue).Count==1,"scheduled cleanup preserves current records");
  }
 }
 static void LargeMapChecks(string folder){
  var path=Path.Combine(folder,"large-map.sqlite");
  using(var store=new HistoryStore(path)){
   var padding=new string('x',3500);var setupBatch=new List<Edit>();
   for(int i=1;i<=5205;i++){
    var before=Cell(i%30,8,1);before.Fields["sign"]=padding;
    setupBatch.Add(new(0,WorldState.World,1000+i,i%2==0?"1":"2","Alice","player",17,new(){new(before,Cell(i%30,8,7))}));
    if(setupBatch.Count==128){store.SaveBatch(setupBatch);setupBatch.Clear();}
   }
   store.SaveBatch(setupBatch);
   var index=store.MapIndex(new(WorldState.World,"",0,100000),store.Upper(WorldState.World));
   Assert(index.Count==5205&&index[0].Id==5205&&index[^1].Id==1,"large map index reads metadata in newest-first order beyond old payload/count limits");
   Assert(store.ReadEdits("other",new long[]{5205}).Count==0,"paged payload reads are world scoped");
   Assert(store.MapIndex(new Filter(WorldState.World,"",0,100000){Actions=new[]{"放置"}},5205).Count==0,"map action inclusion does not include replacement edits");
   Assert(store.MapIndex(new Filter(WorldState.World,"",0,100000){Accounts=new[]{"1"},Actions=new[]{"放置"},ActionMode="exclude"},5205).Count==2602,"index combines account/action filters without loading full payloads");
  }
  using var engine=new HistoryEngine(path);engine.Tick();
  var query=Success(engine,engine.Query("owner",new("","",0,100000)));
  Assert(query.Value<int>("total")==5205&&query["events"]!["rows"]!.Count()==100&&query["events"]!.Value<int>("next")==100,"large query returns its first bounded page");
  var queryId=query.Value<string>("queryId")!;
  var page=Json(engine.Events("owner",queryId,5000));
  Assert(page["rows"]![0]!.Value<long>("Id")==205&&page.Value<int>("next")==5100,"pages beyond original 5000-record cap keep stable index offsets");
  var tail=Json(engine.Events("owner",queryId,5200));
  Assert(tail["rows"]!.Count()==5&&tail["next"]!.Type==JTokenType.Null,"final page ends exactly at frozen query index");
  var denied=false;try{engine.Events("other",queryId,0);}catch(KeyNotFoundException){denied=true;}Assert(denied,"indexed pages retain query owner isolation");
  var tooMany=false;try{engine.Preview("owner",queryId,new(0,0,30,16));}catch(ArgumentException){tooMany=true;}Assert(tooMany,"large browse query cannot bypass bounded rollback selection");
  var selected=Success(engine,engine.Preview("owner",queryId,new(14,8,1,1),new long[]{5204}));
  Assert(selected["Units"]!.Count()>0,"explicit selection can load a record outside the first page for preview");
  var unauthorized=false;try{engine.Preview("owner",queryId,new(0,0,1,1),new long[]{99999});}catch(ArgumentException){unauthorized=true;}Assert(unauthorized,"preview rejects IDs absent from frozen index");
 }
 static void AreaChecks(string folder){
  var path=Path.Combine(folder,"area.sqlite");
  using(var store=new HistoryStore(path)){
   var changes = new List<Edit>();
   // All timestamps tie, including at a keyset boundary. The gap between the
   // two endpoints must never count as a hit, even with 513+ overlapping boxes.
   for(int i=0;i<120;i++) changes.Add(Edit(35,1,2));
   for(int i=0;i<2100;i++) {
    var e=Edit(1,1,2);e.Changes.Add(new(Cell(72,8,1),Cell(72,8,2)));changes.Add(e);
   }
   changes.Add(Edit(35,1,2,100,"excluded"));
   store.SaveBatch(changes);
  }
  using var engine=new HistoryEngine(path);engine.Tick();
  var runtime=JObject.FromObject(engine.Status());
  Assert(runtime.Value<string>("version")=="2.10.0" && runtime.Value<bool>("mapAreas"),"running DLL advertises area queries and the release version");
  var top=Success(engine,engine.Query("owner",new("","1",0,200)));
  var root=top.Value<string>("queryId")!;
  Assert(top.Value<int>("total")==2220 && top["marks"]!.Sum(m=>m.Value<long>("count"))==4320,"each changed cell counted, including both endpoints");
  Assert(top.Value<int>("markSize")==1 && top["marks"]!.Any(m=>m.Value<int>("x")==35 && m.Value<int>("y")==8),"single-tile mask stays at actual coordinates");
  Assert(top["marks"]!.Count()==3 && top["events"]!["rows"]!.All(r=>r.Value<long>("Id")>120),"full coverage beyond page, not rectangle centers");
  var box=new Box(35,8,1,1);
  var denied=false;try{engine.Area("intruder",root,box);}catch(KeyNotFoundException){denied=true;}Assert(denied,"area is owner scoped");
  engine.Capture(Edit(35,1,2));
  var region=Success(engine,engine.Area("owner",root,box));var id=region.Value<string>("queryId")!;
  Assert(region.Value<int>("total")==120 && region.Value<long>("upper")==top.Value<long>("upper"),"area excludes concurrent writes, excluded players and holes");
  var actor=region["actors"]!.Single();
  Assert(actor.Value<int>("records")==120 && actor.Value<int>("replaced")==120 && actor.Value<int>("removed")==0,"actor stats include every page and do not call replacements destruction");
  var tail=Json(engine.Events("owner",id,100));
  Assert(tail["rows"]!.Count()==20 && tail["rows"]!.Last!.Value<long>("Id")==1,"area keeps all pages in stable order");
  Assert(Success(engine,engine.Area("owner",root,new(32,8,1,1))).Value<int>("total")==0,"sparse bounding rectangles do not match");
  var plan=Success(engine,engine.Preview("owner",id,box));
  Assert(plan["Originals"]!.Children<JProperty>().Sum(p=>p.Value.Count())==120,"preview includes every page");
  Assert(plan["Conflicts"]!.Any(),"post-query changes still block rollback");
  var outside=false;try{engine.Preview("owner",id,new(34,8,2,1));}catch(ArgumentException){outside=true;}Assert(outside,"cannot widen area");
  var large=Success(engine,engine.Area("owner",root,new(1,8,1,1)));
  Assert(large.Value<int>("total")==2100,"large area returns complete count");
  var dense=Success(engine,engine.Preview("owner",large.Value<string>("queryId")!,new(1,8,1,1)));
  Assert(dense["Originals"]!.Children<JProperty>().Single().Value.Count()==2100,"dense preview retains every event across batches");
  Assert(dense["Conflicts"]!.Single().Value<bool>("CanForce")==false,"dense preview cannot force a partial object outside selection");
  // Position with no newer modifications: exercise the actual area plan, write and undo.
  WorldState.Set(Cell(104,8,2));
  for(int i=0;i<513;i++)engine.Capture(i%2==0?Edit(104,1,2):Edit(104,2,1));
  var clean=Success(engine,engine.Query("owner",new("","1",0,200)));
  var cleanBox=new Box(104,8,1,1);
  var one=Success(engine,engine.Area("owner",clean.Value<string>("queryId")!,cleanBox));
  var preview=Success(engine,engine.Preview("owner",one.Value<string>("queryId")!,cleanBox));
  Assert(preview["Originals"]!.Children<JProperty>().Single().Value.Count()==513,"a compact selection above 512 captures all original IDs");
  var request=Guid.NewGuid().ToString("N");
  Success(engine,engine.Execute("owner",preview.Value<string>("Id")!,new(),request));
  Assert(WorldState.Read(104,8).Int("type")==1,"area execution restores previous block");
  var reverse=Success(engine,engine.Undo("owner",request));
  Success(engine,engine.Execute("owner",reverse.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N")));
  Assert(WorldState.Read(104,8).Int("type")==2,"area execution can be undone");
  // 900 distinct cells used to hit a second, unit-based 512 limit.
  for(int i=0;i<900;i++){
   int x=10+i%45,y=20+i/45;
   engine.Capture(new Edit(0,WorldState.World,99,"builder","Builder","player",17,new(){new(Cell(x,y,0,false),Cell(x,y,1))}));
   WorldState.Set(Cell(x,y,1));
  }
  engine.Capture(new Edit(0,WorldState.World,100,"other","Repair","player",17,new(){new(Cell(10,20,1),Cell(10,20,2))}));
  WorldState.Set(Cell(10,20,2));
  var buildRoot=Success(engine,engine.Query("owner",new("","builder",0,200)));
  var building=new Box(10,20,45,20);
  var built=Success(engine,engine.Area("owner",buildRoot.Value<string>("queryId")!,building));
  var builderPlan=Success(engine,engine.Preview("owner",built.Value<string>("queryId")!,building));
  Assert(builderPlan["Units"]!.Count()==900 && builderPlan["Conflicts"]!.Count()==1,"large single-player building opens a complete plan and protects a later edit");
  Assert(builderPlan["Conflicts"]!.Single()["Later"]!.Single().Value<string>("Account")=="other","indexed conflict retains the other player");
  var multi=Edit(24,312,-1,105,"11");
  multi.Changes.Add(new(Cell(25,8,1),Cell(25,8,2)));
  engine.Capture(multi);
  engine.Capture(Edit(24,-1,38,110,"12"));
  WorldState.Set(Cell(24,8,38)); WorldState.Set(Cell(84,8,312));
  var locations=Success(engine,engine.Query("owner",new("","",0,200){Locate=true,Blocks=[new(312,0)]}))["locations"]!;
  Assert(locations.Any(s=>s.Value<int>("X")==24 && s.Value<int>("Right")==25 && s.Value<int>("History")==1),"item search finds a destroyed block without unrelated event cells");
  Assert(locations.Any(s=>s.Value<int>("X")==84 && s.Value<int>("Current")==1),"item search finds an unlogged live block");
  var all=Success(engine,engine.Query("owner",new("","",101,200)));
  var actors=Success(engine,engine.Area("owner",all.Value<string>("queryId")!,new(24,8,1,1)))["actors"]!;
  Assert(actors.Count()==2 && actors.First!.Value<string>("account")=="11" && actors.First!.Value<int>("removed")==1 && actors.First!.Value<int>("replaced")==0 && actors.Last!.Value<int>("built")==1,"rank same-name players by area damage, independent of later repair");
 }
 static void LargeSearchChecks(string folder){
  var path=Path.Combine(folder,"large-search.sqlite");
  Cell State(int stack)=>new(26,18,new(StringComparer.Ordinal){["container"]="large",["exists"]="1",["capacity"]="40",["name"]="物品检索",["slot:0"]=Newtonsoft.Json.JsonConvert.SerializeObject(new ChestItem(1,stack,0,"data"))});
  using(var store=new HistoryStore(path)){
   var batch=new List<Edit>();
   for(var i=0;i<10120;i++){
    batch.Add(new(0,WorldState.World,1000+i,"player-"+i,"Alice","player",32,new(){new(State(1),State(2))}){Domain="chest"});
    if(batch.Count==128){store.SaveBatch(batch);batch.Clear();}
   }
   store.SaveBatch(batch);
   var f=new Filter(WorldState.World,"",0,20000){Domain="chest",Items=new[]{1}};
   var busyDay=ChestDay.Build(store.Query(f,store.Upper(WorldState.World),10120).Select(e=>e with {Account="same"})).Single();
   var pieces=busyDay.Pages().ToArray();
   Assert(pieces.Length==51&&pieces.All(g=>g.Entries.Count<=200)&&pieces.SelectMany(g=>g.Entries).Count()==10120,"a busy day splits into complete explicit segments without dropping records");
   Assert(pieces.Select(g=>g.Id).Distinct().Count()==51&&pieces.All(g=>g.Segments==51),"segment identities and labels are distinct and complete");
   var index=store.ChestIndex(f,store.Upper(WorldState.World));
   Assert(index.Count==10120&&index.All(g=>g.Entries.All(r=>!r.Change.Before.Fields.ContainsKey("slot:0"))),"large chest snapshot stores grouping metadata instead of inventory payloads");
   Assert(store.ChestIndex(f with {Items=new[]{2}},long.MaxValue).Count==0,"unmatched item ID has no matches");
   Assert(store.ChestIndex(f with {ItemMode="exclude"},long.MaxValue).Count==0,"item exclusion applies to the entire large query");
   var later=store.Later(WorldState.World,0,new(26,18,1,1)).ToArray();
   Assert(later.Length==10120&&later[^1].Id==10120,"streamed later audit scans past 10000 without truncation");
   var evidence=Planning.Evidence(later,new long[]{10000});
   Assert(evidence.Any(e=>e.Id==10000)&&evidence.Any(e=>e.Id==10120)&&evidence.Count<10,"bounded conflict evidence retains selected event identities and last changed fields");
   var selected=later[0];var plan=ChestPlans.Build("owner",WorldState.World,10120,new(){selected},new(26,18,1,1),(x,y)=>State(2),b=>Planning.Evidence(later.Skip(1)),_=>null);
   Assert(plan.Conflicts.Count>0&&plan.Conflicts[0].Later.Any(e=>e.Id==10120),"over 10000 later chest writes still report a real conflict instead of rejecting preview");
  }
  var busyPath=Path.Combine(folder,"busy-chest-search.sqlite");
  using(var busyStore=new HistoryStore(busyPath)) for(var offset=0;offset<450;offset+=100)
    busyStore.SaveBatch(Enumerable.Range(offset,Math.Min(100,450-offset)).Select(i=>new Edit(0,WorldState.World,1000+i,"same","Alice","player",32,new(){new(State(1),State(2))}){Domain="chest"}).ToArray());
  using(var busyEngine=new HistoryEngine(busyPath)){
   busyEngine.Tick();var busyQuery=Success(busyEngine,busyEngine.Query("owner",new Filter("","",0,20000){Domain="chest"}));
   var segments=busyQuery["events"]!["rows"]!;
   Assert(segments.Count()==3&&segments.Sum(r=>r.Value<int>("eventCount"))==450&&segments.All(r=>r.Value<int>("segments")==3),"lazy hydrated segments keep every operation and explicit segment count");
   var segment=segments.First(r=>r.Value<int>("eventCount")==200);
   var chosen=Success(busyEngine,busyEngine.Preview("owner",busyQuery.Value<string>("queryId")!,new(26,18,1,1),chestEdits:new[]{new ChestPick(segment.Value<string>("groupId")!,segment["eventIds"]![0]!.Value<long>(),0)}));
   Assert(chosen["Units"]!.Count()==1,"a segmented daily group supports exact audited slot selection");
  }
  using var engine=new HistoryEngine(path);engine.Tick();
  var q=Success(engine,engine.Query("owner",new Filter("","",0,20000){Domain="chest",Items=new[]{1}}));
  Assert(q.Value<int>("editTotal")==10120&&q.Value<int>("total")==10120&&q["events"]!["rows"]!.Count()==100,"query over 10000 item edits returns a bounded first page");
  var id=q.Value<string>("queryId")!;var tail=Json(engine.Events("owner",id,10100));
  Assert(tail["rows"]!.Count()==20&&tail["next"]!.Type==JTokenType.Null,"chest deep paging reaches every result past 10000");
  var row=tail["rows"]!.First()!;
  var preview=Success(engine,engine.Preview("owner",id,new(26,18,1,1),chestEdits:new[]{new ChestPick(row.Value<string>("groupId")!,row["eventIds"]![0]!.Value<long>(),0)}));
  Assert(preview["Conflicts"]!.Count()>0,"an exact deep-page item selection can be previewed despite 10000 later audit writes");
  var denied=false;try{engine.Events("foreign",id,10100);}catch(KeyNotFoundException){denied=true;}Assert(denied,"deep chest pages remain owner scoped");
 }
 static void VisualStates(){
  var cell=Cell(1,2,0);foreach(var k in new[]{"frameX","frameY","slope","half","paint","wallPaint","liquid","liquidType","red","blue","green","yellow","actuator","inactive","invisible","wallInvisible","bright","wallBright"})cell.Fields[k]="0";
  cell.Fields["half"]="1";cell.Fields["red"]="1";cell.Fields["liquid"]="200";cell.Fields["liquidType"]="3";cell.Fields["sign"]="PRIVATE_SIGN";cell.Fields["chest"]="PRIVATE_CONTENTS";
  var method=typeof(HistoryEngine).GetMethod("EventPage",System.Reflection.BindingFlags.NonPublic|System.Reflection.BindingFlags.Static)!;
  var e=new Edit(1,WorldState.World,100,"1","Alice","player",17,new(){new(cell,cell)});
  var page=Json(method.Invoke(null,new object[]{new List<Edit>{e},0})!);var state=(JArray)page["rows"]![0]!["cells"]![0]!["beforeState"]!;
  Assert(state.Count==11&&state[0]!.Value<int>()==0&&state[4]!.Value<int>()==18&&state[10]!.Value<int>()==4,"visual DTO preserves tile zero, halfbrick, wires and shimmer");
  Assert(!page.ToString().Contains("PRIVATE_"),"visual DTO excludes inventory and sign contents");
  cell.Fields.Remove("frameX");page=Json(method.Invoke(null,new object[]{new List<Edit>{e},0})!);
  Assert(page["rows"]![0]!["cells"]![0]!["beforeState"]!.Type==JTokenType.Null,"incomplete legacy states are explicitly unknown");
 }
 static void MigratedRollback(string folder){
  var file=Path.Combine(folder,"upgrade-rollback.sqlite");
  var map=Edit(61,-1,3);WorldState.Set(map.Changes[0].After);
  Terraria.Main.chest[5]=new(){x=74,y=19,index=5};var chest=Terraria.Main.chest[5]!;
  ChestJournal.Initialize(Array.Empty<ChestHead>(),_=>{});
  var before=ChestJournal.Read(74,19);chest.item[1]=new(){type=1,stack=20};chest.item[2]=new(){type=1,stack=11};
  var after=ChestJournal.Read(74,19);
  var box=new Edit(0,WorldState.World,110,"1","Alice","player",32,new(){new(before,after)}){Domain="chest"};
  using(var db=new Microsoft.Data.Sqlite.SqliteConnection("Data Source="+file)){
   db.Open();using var sql=db.CreateCommand();
   sql.CommandText="CREATE TABLE events(id INTEGER PRIMARY KEY AUTOINCREMENT,world TEXT,time INTEGER,account TEXT,player TEXT,source TEXT,packet INTEGER,payload TEXT);CREATE TABLE chest_heads(world TEXT,x INTEGER,y INTEGER,payload TEXT);INSERT INTO chest_heads VALUES($w,74,19,$head);INSERT INTO events VALUES(80,$w,100,'1','Alice','player',17,$map);INSERT INTO events VALUES(90,$w,110,'1','Alice','player',32,$box)";
   sql.Parameters.AddWithValue("$w",map.World);sql.Parameters.AddWithValue("$head",Newtonsoft.Json.JsonConvert.SerializeObject(after));
   sql.Parameters.AddWithValue("$map",Newtonsoft.Json.JsonConvert.SerializeObject(map));sql.Parameters.AddWithValue("$box",Newtonsoft.Json.JsonConvert.SerializeObject(box));sql.ExecuteNonQuery();
  }
  using var engine=new HistoryEngine(file);engine.Tick();
  var query=Success(engine,engine.Query("owner",new("","1",0,200)));
  var plan=Success(engine,engine.Preview("owner",query.Value<string>("queryId")!,new(61,8,1,1)));
  var ticket=engine.Execute("owner",plan.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"));
  Assert(Poll(engine,ticket).Value<int>("done")==1 && WorldState.Read(61,8).Int("active")==0,"legacy map rollback executes");
  var undo=Success(engine,engine.Undo("owner",Id(ticket)));
  Assert(Poll(engine,engine.Execute("owner",undo.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"))).Value<int>("done")==1 && WorldState.Read(61,8).Int("type")==3,"legacy map undo executes");
  var q=Success(engine,engine.Query("owner",new Filter("","1",0,200){Domain="chest"}));
  var row=q["events"]!["rows"]!.Single();var pick=new ChestPick(row.Value<string>("groupId")!,90,1);
  var preview=Success(engine,engine.Preview("owner",q.Value<string>("queryId")!,new(74,19,1,1),chestEdits:new[]{pick}));
  var first=engine.Execute("owner",preview.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"),confirmItems:true);
  Assert(Poll(engine,first).Value<int>("done")==1 && chest.item[1].type==0 && chest.item[2].stack==11,"migrated chest rollback changes only one slot");
  var restore=Success(engine,engine.Undo("owner",Id(first)));
  Assert(Poll(engine,engine.Execute("owner",restore.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"),confirmItems:true)).Value<int>("done")==1 && chest.item[1].stack==20 && chest.item[2].stack==11,"migrated slot undo executes");
  Terraria.Main.chest[5]=null;
  Console.WriteLine("History migrated map and chest rollback/undo passed");
 }
 static void Migration(string folder){
  var path=Path.Combine(folder,"migration.sqlite");
  using(var db=new Microsoft.Data.Sqlite.SqliteConnection("Data Source="+path)){
   db.Open();using var sql=db.CreateCommand();sql.CommandText="CREATE TABLE events(id INTEGER PRIMARY KEY AUTOINCREMENT,world TEXT,time INTEGER,account TEXT,player TEXT,source TEXT,packet INTEGER,payload TEXT);CREATE TABLE cells(event INTEGER,x INTEGER,y INTEGER);CREATE TABLE chest_reversed(original INTEGER PRIMARY KEY,task TEXT NOT NULL);INSERT INTO chest_reversed VALUES(1,'old-task');INSERT INTO cells VALUES(1,3,8);INSERT INTO events VALUES(1,$w,$t,$a,$p,$s,$n,$json)";
   var e=Edit(3,1,2);sql.Parameters.AddWithValue("$w",e.World);sql.Parameters.AddWithValue("$t",e.Time);sql.Parameters.AddWithValue("$a",e.Account);sql.Parameters.AddWithValue("$p",e.Player);sql.Parameters.AddWithValue("$s",e.Source);sql.Parameters.AddWithValue("$n",e.Packet);sql.Parameters.AddWithValue("$json",Newtonsoft.Json.JsonConvert.SerializeObject(e));sql.ExecuteNonQuery();
  }
  using var upgraded=new HistoryStore(path);Assert(upgraded.Reversed(1,3,8)&&upgraded.Query(new(WorldState.World,"1",0,200),1).Single().Id==1,"per-chest marker migration preserves existing reversal and audit rows");
 }
 static void Core(string folder){
  using(var store=new HistoryStore(Path.Combine(folder,"core.sqlite"))){var a=store.Save(Edit(2,1,0));var b=store.Save(Edit(2,0,7));var f=new Filter(WorldState.World,"1",0,101,Tile:0);Assert(store.Query(f,store.Upper(WorldState.World)).Select(e=>e.Id).SequenceEqual(new[]{a.Id,b.Id}),"tile zero / either side stable order");Assert(store.Query(f with {Match="after"},b.Id).Count==1,"after-side filter");Assert(store.Query(f with {Match="before"},b.Id).Single().Id==b.Id,"before-side filter");Assert(store.Query(f,b.Id,100,a.Id).Single().Id==b.Id,"cursor");Assert(store.Query(f with{World="other"},b.Id).Count==0,"world isolation");
   var inverse=Planning.Collapse(new[]{a,b});Assert(inverse.Single().Before.Int("type")==7&&inverse.Single().After.Int("type")==1,"compose reverse deltas");var current=Cell(2,8,7);current.Fields["red"]="1";Assert(Planning.Apply(inverse.Single(),current).Get("red")=="1","preserve unrelated wire");
   var later=store.Save(Edit(2,7,7,110,"2"));var plan=PlanBuilder.Build("owner",WorldState.World,b.Id,new(){b},new(0,0,16,16),(x,y)=>x==2&&y==8?Cell(x,y,7):Cell(x,y,0,false),_=>new(){later},_=>null);Assert(plan.Conflicts.Count==1&&plan.Conflicts[0].CanForce,"same-state later edit remains conflict");
   Assert(store.Query(new Filter(WorldState.World,"",0,200){Accounts=new[]{"1","2"}},later.Id).Count==3,"account tag union");
   Assert(store.Query(new Filter(WorldState.World,"",0,200){Accounts=new[]{"2"},AccountMode="exclude"},later.Id).Count==2,"account tag exclusion");
   Assert(store.Query(new Filter(WorldState.World,"",0,200){Blocks=new[]{new BlockFilter(Tile:0),new BlockFilter(Tile:7)}},later.Id).Count==3,"block union matches either side");
   Assert(store.Query(new Filter(WorldState.World,"",0,200){Blocks=new[]{new BlockFilter(Tile:0)},BlockMode="exclude"},later.Id).Single().Id==later.Id,"block exclusion rejects events touching matching cells");
   Assert(store.Query(new Filter(WorldState.World,"",0,200){Blocks=new[]{new BlockFilter(Tile:0)},Match="after"},later.Id).Single().Id==a.Id,"tag before/after semantics");
   Assert(new Filter(WorldState.World,"",0,200){Actions=new[]{"放置"}}.Matches(Edit(3,-1,0)),"actual placement action filter");
   Assert(!new Filter(WorldState.World,"",0,200){Actions=new[]{"放置"},ActionMode="exclude"}.Matches(Edit(3,-1,0)),"action exclusion");
   store.Task("interrupted",WorldState.World,"owner","prepared",new{n=1});Assert(store.GetTask("interrupted","other")==null,"task owner isolation");Assert(store.GetTask("interrupted","owner","other")==null,"task world isolation");
   var collision=false;try{store.Task("interrupted",WorldState.World,"other","completed",new{});}catch(InvalidOperationException){collision=true;}Assert(collision&&store.HasTask("interrupted"),"cross-owner task ID collision cannot overwrite durable intent");
  }
  using(var store=new HistoryStore(Path.Combine(folder,"core.sqlite")))Assert(Json(store.GetTask("interrupted","owner")!).Value<string>("state")=="needs-review","restart cannot replay writes");
  var furniture=new List<Change>();for(var x=10;x<12;x++)for(var y=10;y<12;y++){var before=Cell(x,y,21);before.Fields["object"]="10,10,2,2";furniture.Add(new(before,Cell(x,y,0,false)));}
  var edit=new Edit(1,WorldState.World,100,"1","Alice","player",17,furniture);var p=PlanBuilder.Build("owner",WorldState.World,1,new(){edit},new(10,10,1,1),(x,y)=>Cell(x,y,0,false),_=>new(),_=>null);Assert(p.Units.Count==1&&!p.Conflicts[0].CanForce&&p.Units[0].Observed.Count==4,"furniture crossing selection is not split");
  var precise=PlanBuilder.Build("owner",WorldState.World,1,new(){edit},new(10,10,2,2),(x,y)=>x==10&&y==10?Cell(x,y,7):Cell(x,y,0,false),_=>new(),_=>null);Assert(precise.Conflicts.Single().Cells.Count==1&&precise.Units.Single().Observed.Count==4,"exact conflicting tile is separate from complete furniture footprint");
  var overlap=PlanBuilder.Build("owner",WorldState.World,2,new(){Edit(3,-1,1) with{Id=1},Edit(4,-1,1) with{Id=2}},new(3,8,3,1),(x,y)=>{var c=Cell(x,y,21);c.Fields["object"]="3,8,3,1";return c;},_=>new(),_=>null);Assert(overlap.Units.Count==1&&overlap.Units[0].Changes.Count==3,"overlapping current furniture merges independent events and removes remainder atomically");
 }
 static byte[] Packet(int x,int y,int type,int action=1){using var s=new MemoryStream();using(var w=new BinaryWriter(s,System.Text.Encoding.UTF8,true)){w.Write((byte)17);w.Write((byte)action);w.Write((short)x);w.Write((short)y);w.Write((short)type);}return s.ToArray();}
 static void Capture(){
  var edits=new List<Edit>();var faults=new List<Exception>();TShock.Players[0]=new TSPlayer();bool watching=false;using var capture=new EditCapture(edits.Add,faults.Add,()=>watching);var message=new MessageBuffer{readBuffer=Packet(4,4,7),Reject=true};message.GetData(0,message.readBuffer.Length,out _);Assert(edits.Count==0,"rejected packet creates no success history");message.Reject=false;message.Fail=true;message.GetData(0,message.readBuffer.Length,out _);Assert(edits.Count==0,"failed placement creates no history");message.Fail=false;message.GetData(0,message.readBuffer.Length,out _);Assert(edits.Count==1&&edits[0].Account=="1","successful actual placement");message.GetData(0,message.readBuffer.Length,out _);Assert(edits.Count==1,"same-state no-op omitted");message.readBuffer=Packet(4,4,8);message.GetData(0,message.readBuffer.Length,out _);Assert(edits.Count==2,"same tick sequential edits retained");WorldState.Set(Cell(8,4,9));WorldGen.Cascade=true;message.readBuffer=Packet(4,4,0,0);message.GetData(0,message.readBuffer.Length,out _);Assert(edits.Last().Changes.Any(c=>c.Before.X==8),"cascading WorldGen edits captured beyond packet rectangle");
  var count=edits.Count;
  WorldState.FailRead=true;
  WorldGen.PlaceTile(13,4,3,false,false,0,0);
  WorldState.FailRead=false;
  Wiring.HitWireSingle(13,4);
  Assert(faults.Count==0&&edits.Count==count&&WorldState.Read(13,4).Get("red")=="1","unwatched world mutations skip snapshots and still execute");
  watching=true;
  Wiring.HitWireSingle(13,4);
  Assert(edits.Count==count+1&&edits.Last().Source=="world","preview enables wire conflict capture");
  watching=false;
  Wiring.HitWireSingle(13,4);
  Assert(edits.Count==count+1&&WorldState.Read(13,4).Get("red")=="1","last preview retired");
  watching=true;
  WorldGen.PlaceTile(14,4,3,false,false,0,0);Assert(edits.Last().Source=="world"&&edits.Last().Account=="","unattributed world edit never assigned to player");
  message.readBuffer=Packet(18,4,2);WorldState.FailRead=true;message.GetData(0,message.readBuffer.Length,out _);WorldState.FailRead=false;Assert(WorldState.Read(18,4).Int("type")==2&&faults.Count>0,"observer failure cannot reject gameplay");
 }
 static byte[] ChestPacket(int type,Action<BinaryWriter> body){using var stream=new MemoryStream();using(var w=new BinaryWriter(stream,System.Text.Encoding.UTF8,true)){w.Write((byte)type);body(w);}return stream.ToArray();}
 static void ChestCapture(){
  var edits=new List<Edit>();var faults=new List<Exception>();ChestJournal.Initialize(Array.Empty<ChestHead>(),_=>{});Terraria.Main.chest[0]=new(){x=22,y=15,index=0};Terraria.Main.chest[1]=new(){x=24,y=15,index=1};Terraria.Main.player[0].active=true;Terraria.Main.player[0].chest=-1;TShock.Players[0]=new();
  using var capture=new EditCapture(edits.Add,faults.Add);var m=new MessageBuffer();void Send(int packet,Action<BinaryWriter> body){m.readBuffer=ChestPacket(packet,body);m.GetData(0,m.readBuffer.Length,out _);}
  m.Reject=true;Send(31,w=>{w.Write((short)22);w.Write((short)15);});Assert(edits.Count==0,"rejected chest open is not logged");m.Reject=false;
  Send(31,w=>{w.Write((short)22);w.Write((short)15);});Assert(edits.Last().Action=="打开","actual open access is logged");
  void Slot(short stack){Send(32,w=>{w.Write((short)0);w.Write((byte)0);w.Write(stack);w.Write((byte)0);w.Write((short)1);});}
  m.Fail=true;var count=edits.Count;Slot(10);Assert(edits.Count==count,"accepted but unsuccessful slot mutation is omitted");m.Fail=false;Slot(10);Assert(edits.Last().Domain=="chest"&&edits.Last().Action=="存入"&&ChestModel.Item(edits.Last().Changes.Single().After.Get("slot:0")).Stack==10,"actual slot content captured");count=edits.Count;Slot(10);Assert(edits.Count==count,"same-state slot update omitted");Slot(3);Assert(edits.Last().Action=="取出","withdrawal actual delta");
  Send(33,w=>{w.Write((short)-1);w.Write((short)0);w.Write((short)0);w.Write((byte)1);w.Write("材料箱");});Assert(edits.Any(e=>e.Action=="改名"&&e.Changes[0].After.Get("name")=="材料箱")&&edits.Last().Action=="关闭","rename on close uses old open chest");
  Send(85,_=>{});Assert(edits.Last().Domain=="chest"&&edits.Last().Packet==85&&edits.Last().Changes.Count==2,"nearby quickstack captures multiple actual target chests");
  Send(155,w=>{w.Write((short)0);w.Write((short)80);});Assert(edits.Last().Action=="扩容/缩容"&&edits.Last().Changes.Single().After.Int("capacity")==80,"native variable chest capacity retained");
  Terraria.Main.chest[0]!.item[0].stack=12;Slot(14);Assert(edits[^2].Source=="world"&&edits[^2].Account==""&&edits[^1].Source=="player","prior unattributed write not blamed on next player");
  Send(31,w=>{w.Write((short)22);w.Write((short)15);});TShock.Players[0]!.Active=false;capture.Tick();Assert(edits.Last().Action=="关闭","disconnect closes tracked access session");Terraria.Main.player[0].active=false;Terraria.Main.player[0].chest=-1;
  var previous=ChestJournal.Read(22,15).Get("container");Send(34,w=>{w.Write((byte)1);w.Write((short)22);w.Write((short)15);});Assert(edits.Last().Action=="拆除箱子","container lifecycle removal recorded");Terraria.Main.chest[0]=new(){x=22,y=15,index=0};var replaced=ChestJournal.Read(22,15);Assert(replaced.Get("container")!=previous&&replaced.Get("container")==ChestJournal.Read(22,15).Get("container"),"same coordinate replacement has stable new generation");Assert(faults.Count==0,string.Join(";",faults));Terraria.Main.chest[0]=null;Terraria.Main.chest[1]=null;TShock.Players[0]=null;
 }
 static void ChestDaysChecks(string folder){
  var zone=TimeZoneInfo.CreateCustomTimeZone("test-eight",TimeSpan.FromHours(8),"test-eight","test-eight");
  var midnight=new DateTimeOffset(2026,10,19,0,0,0,TimeSpan.FromHours(8)).ToUnixTimeMilliseconds();
  Cell State(int x,int stack,string generation="one",int capacity=200)=>new(x,18,new(StringComparer.Ordinal){["container"]=generation,["exists"]="1",["capacity"]=capacity.ToString(),["name"]="材料",["slot:199"]=stack==0?"0":Newtonsoft.Json.JsonConvert.SerializeObject(new ChestItem(1,stack,0,"data"))});
  Edit Event(long id,long time,int before,int after,string actor="1",int x=26,string generation="one")=>new(id,WorldState.World,time,actor,actor,"player",32,new(){new(State(x,before,generation),State(x,after,generation))}){Domain="chest"};
  var edits=new List<Edit>{Event(1,midnight-1,0,1),Event(2,midnight,1,2),Event(3,midnight+1,2,9,"2"),Event(4,midnight+2,9,10),Event(5,midnight+3,0,3,generation:"replacement")};
  var groups=ChestDay.Build(edits,zone);Assert(groups.Count==4,"daily grouping isolates natural days, actors and replacement generations");
  var day=groups.Single(g=>g.Entries.Any(r=>r.Edit.Id==2));var row=Json(day.Row());var slot=row["chest"]![0]!["slots"]![0]!;
  Assert(row.Value<string>("day")=="2026-10-19"&&slot["before"]!.Value<int>("Stack")==1&&slot["after"]!.Value<int>("Stack")==10,"slot summary uses first changed before and last changed after");
  Assert(slot.Value<int>("slot")==199&&slot.Value<bool>("interrupted")&&slot["history"]!.Count()==2,"extended slot index and interleaved-player gap retain exact timeline");
  Assert(ChestDay.Build(edits.AsEnumerable().Reverse(),zone).Select(g=>g.Id).SequenceEqual(groups.Select(g=>g.Id)),"daily group IDs and order remain stable across input order");
  var multi=Event(6,midnight+4,0,4) with{Changes=new(){new(State(26,0),State(26,4)),new(State(80,0),State(80,4))}};
  var scoped=ChestDay.Select(ChestDay.Build(new[]{multi},zone).Where(g=>g.Entries[0].Change.Before.X==26));
  Assert(scoped.Count==1&&scoped[0].Id==6&&scoped[0].Changes.Count==1&&scoped[0].Changes[0].Before.X==26,"group selection projects multi-chest event onto only chosen chest");
  using var engine=new HistoryEngine(Path.Combine(folder,"chest-days.sqlite"));engine.Tick();
  for(int i=1;i<=120;i++)engine.Capture(Event(0,midnight+10000+i,i-1,i));
  for(int i=1;i<=102;i++)engine.Capture(Event(0,midnight+i,0,1,"other"+i));
  var query=Success(engine,engine.Query("owner",new Filter("","",midnight,midnight+86400000){Domain="chest"}));
  Assert(query.Value<int>("total")==103&&query.Value<int>("editTotal")==222,"query counts complete daily groups separately from raw events");
  Assert(query["chestSites"]!.Single(s=>s.Value<int>("x")==26&&s.Value<int>("y")==18).Value<int>("count")==222,"map includes changes from all pages of the chest log");
  Assert(query["chestPlayers"]!.Count()==103,"chest directory includes actors beyond the first page");
  var page=query["events"]!;Assert(page["rows"]!.Count()==100&&page.Value<int>("next")==100,"pagination applies after daily grouping");
  var whole=page["rows"]!.Single(r=>r.Value<int>("eventCount")==120);Assert(whole["eventIds"]!.Count()==120&&whole["chest"]![0]!["slots"]![0]!["history"]!.Count()==120,"group remains complete beyond original 100-event page boundary");
  Assert(Json(engine.Events("owner",query.Value<string>("queryId")!,100))["rows"]!.Count()==3,"second group page contains only remaining distinct groups");
  bool rejected=false;try{engine.Preview("owner",query.Value<string>("queryId")!,new(26,18,1,1),groupIds:new[]{new string('a',64)});}catch(ArgumentException){rejected=true;}Assert(rejected,"foreign group ID cannot become rollback selection");
 }
 static void SlotSelectionChecks(string folder){
  var file=Path.Combine(folder,"slot-selections.sqlite");using var engine=new HistoryEngine(file);engine.Tick();Terraria.Main.chest[8]=new(){x=44,y=18,index=8};var chest=Terraria.Main.chest[8]!;
  var before=ChestJournal.Read(44,18);chest.item[0]=new(){type=1,stack=10};chest.item[1]=new(){type=1,stack=20};var after=ChestJournal.Read(44,18);ChestJournal.Accept(after);
  engine.Capture(new(0,WorldState.World,100,"slots","Slots","player",85,new(){new(before,after)}){Domain="chest"});
  var q=Success(engine,engine.Query("owner",new Filter("","slots",0,200){Domain="chest"}));var query=q.Value<string>("queryId")!;var row=q["events"]!["rows"]!.Single();var group=row.Value<string>("groupId")!;var original=row["eventIds"]![0]!.Value<long>();
  var site=q["chestSites"]!.Single(s=>s.Value<int>("x")==44&&s.Value<int>("y")==18);
  Assert(site.Value<bool>("present")&&site.Value<int>("count")==1&&site["item"]==null,"map provides chest position and count without contents");
  Assert(Success(engine,engine.Area("owner",query,new(45,18,1,1))).Value<int>("total")==0,"another chest location cannot match this group");
  var area=Success(engine,engine.Area("owner",query,new(44,18,1,1)));
  Assert(area["events"]!["rows"]!.Single().Value<string>("groupId")==group,"chest location preserves the scoped group ID");
  object Preview(int slot)=>engine.Preview("owner",area.Value<string>("queryId")!,new(44,18,1,1),chestEdits:new[]{new ChestPick(group,original,slot)});
  var p=Success(engine,Preview(0));Assert(p["Units"]!.Count()==1&&p["Units"]![0]!["Changes"]![0]!["Fields"]!.Single()!.Value<string>()=="slot:0","exact pick projects one field from a multi-slot event");
  var ticket=engine.Execute("owner",p.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"),confirmItems:true);Assert(Poll(engine,ticket).Value<string>("state")=="completed"&&chest.item[0].type==0&&chest.item[1].stack==20,"partial rollback leaves another slot in the same original event untouched");
  Assert(Poll(engine,Preview(0)).Value<string>("state")=="failed","replaying the same original slot is blocked");
  var p1=Success(engine,Preview(1));var t1=engine.Execute("owner",p1.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"),confirmItems:true);Assert(Poll(engine,t1).Value<string>("state")=="completed"&&chest.item[1].type==0,"another slot of the same original event remains independently reversible");
  var undo=Success(engine,engine.Undo("owner",Id(ticket)));var ut=engine.Execute("owner",undo.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"),confirmItems:true);Assert(Poll(engine,ut).Value<string>("state")=="completed"&&chest.item[0].stack==10&&chest.item[1].type==0,"undo toggles only the original field ancestry");
  using(var store=new HistoryStore(file)){Assert(!store.Reversed(original,44,18,"slot:0")&&store.Reversed(original,44,18,"slot:1"),"per-field reversal survives reopening the store and a different slot undo");}
  foreach(var pick in new[]{new ChestPick(new string('f',64),original,0),new ChestPick(group,long.MaxValue,0),new ChestPick(group,original,39)}){bool bad=false;try{engine.Preview("owner",query,new(44,18,1,1),chestEdits:new[]{pick});}catch(ArgumentException){bad=true;}Assert(bad,"foreign group, event and unchanged slot are rejected before preview");}
  before=ChestJournal.Read(44,18);chest.item[0].stack=11;chest.item[1]=new(){type=1,stack=12};after=ChestJournal.Read(44,18);ChestJournal.Accept(after);engine.Capture(new(0,WorldState.World,300,"partition","Slots","player",85,new(){new(before,after)}){Domain="chest"});
  before=after;chest.item[1].stack=19;after=ChestJournal.Read(44,18);ChestJournal.Accept(after);engine.Capture(new(0,WorldState.World,400,"other","Other","player",32,new(){new(before,after)}){Domain="chest"});
  var cq=Success(engine,engine.Query("owner",new Filter("","partition",250,350){Domain="chest"}));var cp=Success(engine,engine.Preview("owner",cq.Value<string>("queryId")!,new(44,18,1,1)));
  Assert(cp["Units"]!.Count()==2&&cp["Conflicts"]!.Count()==1&&cp["Conflicts"]![0]!["Target"]![0]!["Fields"]!["slot:1"]!=null&&cp["Conflicts"]![0]!["Target"]![0]!["Fields"]!["slot:0"]==null,"same chest has independent per-slot conflict and force targets");
  var ct=engine.Execute("owner",cp.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"),confirmItems:true);Assert(Poll(engine,ct).Value<string>("state")=="completed"&&chest.item[0].stack==10&&chest.item[1].stack==19,"default skip preserves a conflicting slot while applying the non-conflicting slot");
  Terraria.Main.chest[8]=null;
 }
 static void ChestChecks(string folder){
  using var engine=new HistoryEngine(Path.Combine(folder,"chest-engine.sqlite"));engine.Tick();Terraria.Main.chest[2]=new(){x=26,y=18,index=2};var ch=Terraria.Main.chest[2]!;
  Edit Delta(int slot,int count,string account="1"){var before=ChestJournal.Read(ch.x,ch.y);ch.item[slot]=new(){type=1,stack=count};var after=ChestJournal.Read(ch.x,ch.y);ChestJournal.Accept(after);var e=new Edit(0,WorldState.World,100,account,account,"player",32,new(){new(before,after)}){Domain="chest"};engine.Capture(e);return e;}
  Delta(0,10);Delta(1,7,"2");
  var q=Success(engine,engine.Query("owner",new Filter("","1",0,200){Domain="chest",Items=new[]{1}}));var query=q.Value<string>("queryId")!;Assert(q.Value<int>("total")==1&&q["events"]!["rows"]!.Single()!["chest"]!=null,"chest domain and indexed item query expose slot details");
  var p=Success(engine,engine.Preview("owner",query,new(26,18,1,1)));Assert(p["Conflicts"]!.Count()==0,"different slot later player has no conflict");
  bool confirmation=false;try{engine.Execute("owner",p.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"));}catch(ArgumentException){confirmation=true;}Assert(confirmation,"native rollback requires explicit item impact confirmation");
  Delta(1,9,"2");var ticket=engine.Execute("owner",p.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"),confirmItems:true);var result=Poll(engine,ticket);Assert(result.Value<string>("state")=="completed"&&ch.item[0].type==0&&ch.item[1].stack==9,"rollback preserves other slot even changed after preview");
  var duplicate=Poll(engine,engine.Preview("owner",query,new(26,18,1,1)));Assert(duplicate.Value<string>("state")=="failed","same original event cannot be replayed with a new request");
  var undo=Success(engine,engine.Undo("owner",Id(ticket)));var undone=Poll(engine,engine.Execute("owner",undo.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"),confirmItems:true));Assert(undone.Value<string>("state")=="completed"&&ch.item[0].stack==10&&ch.item[1].stack==9,"chest rollback undo restores original slot and preserves other player");
  Delta(0,12,"2");var conflict=Success(engine,engine.Preview("owner",query,new(26,18,1,1)));Assert(conflict["Conflicts"]!.Single()!.Value<bool>("CanForce"),"same slot conflict allows explicit version bound force");var c=conflict["Conflicts"]!.Single()!;Delta(0,13,"2");Delta(0,12,"2");var aba=Poll(engine,engine.Execute("owner",conflict.Value<string>("Id")!,new(){[c.Value<string>("Id")!]=c.Value<string>("Version")!},Guid.NewGuid().ToString("N"),confirmItems:true));Assert(aba.Value<string>("state")=="conflict"&&ch.item[0].stack==12,"same slot ABA after preview invalidates force");
  Terraria.Main.player[0].active=true;Terraria.Main.player[0].chest=2;var opened=Success(engine,engine.Preview("owner",query,new(26,18,1,1)));Assert(!opened["Conflicts"]!.Single()!.Value<bool>("CanForce"),"opened chest cannot be forced");Terraria.Main.player[0].active=false;Terraria.Main.player[0].chest=-1;
  var fq=Success(engine,engine.Query("owner",new Filter("","1",0,200){Domain="chest"}));var fp=Success(engine,engine.Preview("owner",fq.Value<string>("queryId")!,new(26,18,1,1)));var fc=fp["Conflicts"]!.Single()!;var forced=Poll(engine,engine.Execute("owner",fp.Value<string>("Id")!,new(){[fc.Value<string>("Id")!]=fc.Value<string>("Version")!},Guid.NewGuid().ToString("N"),confirmItems:true));Assert(forced.Value<string>("state")=="completed"&&ch.item[0].type==0&&ch.item[1].stack==9,"explicit force applies target slot while preserving another player's slot");
  var old=ChestJournal.Read(26,18);Terraria.Main.chest[2]=new(){x=26,y=18,index=2};Assert(ChestJournal.Check(new(){new(old,old)})!=null,"reused coordinate blocks historical content restore");Terraria.Main.chest[2]=null;
  var multiChanges=new List<Change>();foreach(var (i,x) in new[]{(3,30),(4,32)}){Terraria.Main.chest[i]=new(){x=x,y=18,index=i};var before=ChestJournal.Read(x,18);Terraria.Main.chest[i]!.item[0]=new(){type=1,stack=5};var after=ChestJournal.Read(x,18);ChestJournal.Accept(after);multiChanges.Add(new(before,after));}
  engine.Capture(new(0,WorldState.World,200,"3","multi","player",85,multiChanges){Domain="chest"});var mq=Success(engine,engine.Query("owner",new Filter("","3",200,201){Domain="chest"}));var singleGroup=mq["events"]!["rows"]!.Single(r=>r["chest"]![0]!.Value<int>("x")==30).Value<string>("groupId")!;var singlePlan=Success(engine,engine.Preview("owner",mq.Value<string>("queryId")!,new(30,18,3,1),groupIds:new[]{singleGroup}));Assert(singlePlan["Units"]!.Count()==1&&singlePlan["Units"]![0]!["Bounds"]!.Value<int>("X")==30,"native group preview excludes another chest from same quickstack even inside broad bounds");var mp=Success(engine,engine.Preview("owner",mq.Value<string>("queryId")!,new(30,18,3,1)));var mp2=Success(engine,engine.Preview("owner",mq.Value<string>("queryId")!,new(30,18,3,1)));var mt=engine.Execute("owner",mp.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"),confirmItems:true);var mt2=engine.Execute("owner",mp2.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"),confirmItems:true);Assert(Poll(engine,mt2).Value<string>("state")=="failed","concurrent new requests cannot claim same original chest operation");var multiDone=Poll(engine,mt);Assert(multiDone.Value<string>("state")=="completed"&&multiDone.Value<int>("done")==2&&Terraria.Main.chest[3]!.item[0].type==0&&Terraria.Main.chest[4]!.item[0].type==0,"multi-chest single original audit rolls back both units without duplicate marker failure");
  var mu=Success(engine,engine.Undo("owner",Id(mt)));var mut=engine.Execute("owner",mu.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"),confirmItems:true);Assert(Poll(engine,mut).Value<string>("state")=="completed","multi-chest undo completes");var redo=Success(engine,engine.Undo("owner",Id(mut)));var redot=engine.Execute("owner",redo.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N"),confirmItems:true);Assert(Poll(engine,redot).Value<string>("state")=="completed"&&Terraria.Main.chest[3]!.item[0].type==0,"undo of undo reapplies content restore");var refreshed=Success(engine,engine.Query("owner",new Filter("","3",200,201){Domain="chest"}));var repeated=Poll(engine,engine.Preview("owner",refreshed.Value<string>("queryId")!,new(30,18,3,1)));Assert(repeated.Value<string>("state")=="failed","undo ancestry preserves original reversal markers");Terraria.Main.chest[3]=null;Terraria.Main.chest[4]=null;
  using var store=new HistoryStore(Path.Combine(folder,"chest-store.sqlite"));var sample=new Edit(0,WorldState.World,100,"1","a","player",32,new(){new(old,old)}){Domain="chest",Kind="打开"};store.Save(sample);var staleHead=old.CloneCell();staleHead.Fields["name"]="stale baseline";store.AddChestHeads(new[]{new ChestHead(WorldState.World,staleHead)});Assert(store.ChestHeads().Single().State.Get("name")==old.Get("name"),"delayed baseline cannot overwrite a captured event head");Assert(store.Query(new(WorldState.World,"",0,200),100).Count==0,"map query excludes chest access records");Assert(store.Query(new Filter(WorldState.World,"",0,200){Domain="chest"},100).Count==1,"chest query includes access without fake changes");
 }
 static void Engine(string folder){
  using var engine=new HistoryEngine(Path.Combine(folder,"engine.sqlite"));engine.Tick();var first=Edit(30,-1,1);WorldState.Set(first.Changes[0].After);engine.Capture(first);
  var samples=Terraria.Map.MapHelper.Calls;
  var ticket=engine.Query("owner",new("","1",0,200));var query=Success(engine,ticket);var queryId=query.Value<string>("queryId")!;Assert(query["map"]==null && Terraria.Map.MapHelper.Calls==samples,"query does not sample or include map");
  var preview=Success(engine,engine.Preview("owner",queryId,new(30,8,1,1)));Assert(preview["Conflicts"]!.Count()==0,"clean preview");Assert(Terraria.Map.MapHelper.Calls==samples,"preview does not refresh map");
  var planId=preview.Value<string>("Id")!;var request=Guid.NewGuid().ToString("N");var write=engine.Execute("owner",planId,new(),request);var done=Poll(engine,write);Assert(done.Value<string>("state")=="completed"&&WorldState.Read(30,8).Int("active")==0,"rollback executes actual inverse");Assert(Id(engine.Execute("owner",planId,new(),request))==request,"accepted execution is idempotent");
  var undo=Success(engine,engine.Undo("owner",request));var undoDone=Poll(engine,engine.Execute("owner",undo.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N")));Assert(undoDone.Value<string>("state")=="completed"&&WorldState.Read(30,8).Int("active")==1,"undo uses same preview/write chain");
  // Query before another editor changes the same tile, then choose a specific conflict.
  var newer=Edit(30,1,4,220,"2");WorldState.Set(newer.Changes[0].After);engine.Capture(newer);
  var conflict=Success(engine,engine.Preview("owner",queryId,new(30,8,1,1)));var c=conflict["Conflicts"]!.Single();Assert(c.Value<bool>("CanForce"),"precise conflict permits explicit force");
  var stale=Poll(engine,engine.Execute("owner",conflict.Value<string>("Id")!,new(){[c.Value<string>("Id")!]=c.Value<string>("Version")!},Guid.NewGuid().ToString("N")));Assert(stale.Value<string>("state")=="completed"&&WorldState.Read(30,8).Int("active")==0,"selected force executes");
  var next=Edit(40,-1,8,300);WorldState.Set(next.Changes[0].After);engine.Capture(next);var q2=Success(engine,engine.Query("owner",new("","1",250,400)));var p2=Success(engine,engine.Preview("owner",q2.Value<string>("queryId")!,new(40,8,1,1)));
  engine.Capture(Edit(40,8,9,410,"2"));engine.Capture(Edit(40,9,8,411,"2")); // Same final bytes: revision invalidation must still detect it.
  var aba=Poll(engine,engine.Execute("owner",p2.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N")));Assert(aba.Value<string>("state")=="conflict"&&WorldState.Read(40,8).Int("type")==8,"post-preview ABA is blocked");
  var p3=Success(engine,engine.Preview("owner",q2.Value<string>("queryId")!,new(40,8,1,1)));var c3=p3["Conflicts"]!.Single();WorldState.ThrowWrite=40;var fail=Poll(engine,engine.Execute("owner",p3.Value<string>("Id")!,new(){[c3.Value<string>("Id")!]=c3.Value<string>("Version")!},Guid.NewGuid().ToString("N")));Assert(fail.Value<string>("state")=="failed"&&WorldState.Read(40,8).Int("type")==8,"failed group compensates and stops");
  var compound=Edit(51,-1,5,500);compound.Changes.AddRange(Edit(52,-1,5,500).Changes);foreach(var change in compound.Changes)WorldState.Set(change.After);engine.Capture(compound);
  var q4=Success(engine,engine.Query("owner",new("","1",490,510)));var p4=Success(engine,engine.Preview("owner",q4.Value<string>("queryId")!,new(50,8,4,1)));WorldState.ThrowWrite=52;
  var partial=Poll(engine,engine.Execute("owner",p4.Value<string>("Id")!,new(),Guid.NewGuid().ToString("N")));Assert(partial.Value<string>("state")=="failed"&&WorldState.Read(51,8).Int("type")==5&&WorldState.Read(52,8).Int("type")==5,"partial compound write restores every already-written cell");
  foreach(var x in new[]{70,80}){var e=Edit(x,-1,6,600);WorldState.Set(e.Changes[0].After);engine.Capture(e);}var q5=Success(engine,engine.Query("owner",new("","1",590,610)));var p5=Success(engine,engine.Preview("owner",q5.Value<string>("queryId")!,new(65,8,20,1)));
  var specific=Success(engine,engine.Preview("owner",q5.Value<string>("queryId")!,new(65,8,20,1),new[]{q5["events"]!["rows"]!.First()!.Value<long>("Id")}));Assert(specific["Units"]!.Count()==1,"group preview only selects explicit event IDs inside region");
  bool badSelection=false;try{engine.Preview("owner",q5.Value<string>("queryId")!,new(65,8,20,1),new[]{long.MaxValue});}catch(ArgumentException){badSelection=true;}Assert(badSelection,"preview rejects IDs outside the owned query");
  var cancelId=Guid.NewGuid().ToString("N");WorldState.AfterApply=()=>engine.Cancel("owner",cancelId);var cancelled=Poll(engine,engine.Execute("owner",p5.Value<string>("Id")!,new(),cancelId));Assert(cancelled.Value<string>("state")=="cancelled"&&cancelled.Value<int>("done")==1&&cancelled["result"]!.Value<bool>("canUndo"),"cancellation preserves one audited unit and stops later units");
  bool denied=false;try{engine.Poll("another",Id(ticket));}catch(KeyNotFoundException){denied=true;}Assert(denied,"query owner isolation");Assert(Terraria.Map.MapHelper.Calls==samples,"all queries, preview, rollback and undo preserve entry map");
 }
}
