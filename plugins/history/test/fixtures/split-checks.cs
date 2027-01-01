using Microsoft.Data.Sqlite;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using TsWebHistory;

static class SplitChecks
{
    static Edit Map(long time, int x = 8, string data = "")
    {
        var a = new Cell(x, 8, new(StringComparer.Ordinal) { ["active"]="1", ["type"]="21", ["sign"]=data, ["zero"]="0" });
        var b = a.CloneCell(); b.Fields.Remove("zero"); b.Fields["type"]="1"; b.Fields["new"]="0";
        return new(0,WorldState.World,time,"5","甲","player",17,new(){new(a,b)});
    }
    static Edit Chest(long time, string data = "")
    {
        var a = new Cell(8, 8, new(StringComparer.Ordinal) { ["exists"]="1", ["container"]="first", ["capacity"]="40", ["shape"]="1:21:0:0", ["slot:4"]="0" });
        var b = a.CloneCell(); b.Fields["slot:4"]=JsonConvert.SerializeObject(new ChestItem(7,11,3,data));
        return Map(time) with { Domain="chest", Changes=new(){new(a,b)}, Operation="pair" };
    }
    static SqliteConnection Open(string path)
    {
        var db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource=path, Pooling=false }.ToString());
        db.Open(); return db;
    }
    static long Count(string path,string query)
    {
        using var db=Open(path); using var cmd=db.CreateCommand();cmd.CommandText=query;
        return Convert.ToInt64(cmd.ExecuteScalar());
    }
    static void Legacy(string path, Action<bool,string> check)
    {
        // Keep a real WAL writer alive so importing just the base file would lose rows.
        using var db=Open(path); using var cmd=db.CreateCommand();
        cmd.CommandText="""
          PRAGMA journal_mode=WAL;
          CREATE TABLE events(id INTEGER PRIMARY KEY AUTOINCREMENT,world TEXT,time INTEGER,account TEXT,player TEXT,source TEXT,packet INTEGER,payload TEXT);
          CREATE TABLE chest_heads(world TEXT,x INTEGER,y INTEGER,payload TEXT,PRIMARY KEY(world,x,y));
          CREATE TABLE chest_field_reversed(original INTEGER,x INTEGER,y INTEGER,field TEXT,task TEXT);
          CREATE TABLE tasks(id TEXT PRIMARY KEY,world TEXT,owner TEXT,state TEXT,payload TEXT,updated INTEGER);
          CREATE TABLE settings(key TEXT PRIMARY KEY,value INTEGER);
          INSERT INTO settings VALUES('retentionDays',19),('maxDatabaseSizeMB',80);
          INSERT INTO tasks VALUES('task','other','owner','prepared','{"done":3}',1);
          INSERT INTO chest_field_reversed VALUES(12,8,8,'slot:4','rollback');
          """;
        cmd.ExecuteNonQuery();
        var map=Map(1,8,"中文 + 非 ASCII 🗺");var box=Chest(2,"full metadata");
        foreach(var (id,edit) in new[]{(8,map),(12,box),(20,map with{Originals=new long[]{8},OriginalFields=new(){{8,new[]{"type"}}}})})
        {
            cmd.Parameters.Clear();cmd.CommandText="INSERT INTO events VALUES($id,$w,$t,'5','甲','player',17,$p)";
            cmd.Parameters.AddWithValue("$id",id);cmd.Parameters.AddWithValue("$w",edit.World);cmd.Parameters.AddWithValue("$t",edit.Time);cmd.Parameters.AddWithValue("$p",JsonConvert.SerializeObject(edit));cmd.ExecuteNonQuery();
        }
        cmd.Parameters.Clear();
        cmd.CommandText="INSERT INTO chest_heads VALUES($w,8,8,$p); UPDATE sqlite_sequence SET seq=90 WHERE name='events'";
        cmd.Parameters.AddWithValue("$w",box.World);cmd.Parameters.AddWithValue("$p",JsonConvert.SerializeObject(box.Changes.Single().After));cmd.ExecuteNonQuery();
        var online = path + ".online";
        using (var copy = Open(online)) db.BackupDatabase(copy);
        using (var buffer = new HistoryStore(HistoryStore.BufferPath(online)))
            buffer.SaveBatch(new[]{Map(31), Chest(32,"pending")});
        using (var live = new HistoryEngine(online, backgroundUpgrade: true))
        {
            live.Capture(Map(33));
            check(SpinWait.SpinUntil(() => !live.Migrating, 10000), "live migration switches writers: "+JsonConvert.SerializeObject(live.Status()));
        }
        using (var ready = new HistoryStore(online))
        {
            var events = ready.ReadEdits(map.World,new long[]{91,92,93}).OrderBy(e=>e.Id).ToArray();
            check(events.Select(e=>e.Time).SequenceEqual(new long[]{31,32,33}) && ready.ChestHeads().Single().State.Hash==Chest(32,"pending").Changes[0].After.Hash,"capture during import, pending order and baseline preserved");
            check(ready.Query(new Filter(box.World,"",30,100){Domain="chest",Items=new[]{7}},100).Single().Id==92,"staged chest search index remapped");
        }
        // Crash after the main import committed, before the capture buffer was drained.
        using (var buffer = new HistoryStore(HistoryStore.BufferPath(online))) buffer.Save(Map(34));
        using (var restart = new HistoryEngine(online, true)) {}
        using (var restart = new HistoryEngine(online, true)) {}
        check(Count(HistoryStore.MapFile(online),"SELECT COUNT(*) FROM events WHERE time=34")==1 && Count(HistoryStore.MapFile(HistoryStore.BufferPath(online)),"SELECT COUNT(*) FROM events")==0,"pending replay exactly once after crash");
        using (var migrated=new HistoryStore(path))
        {
            var result=migrated.ReadEdits(map.World,new long[]{8,12,20}).ToDictionary(e=>e.Id);
            check(result.Count==3 && result[8].Changes[0].Before.Hash==map.Changes[0].Before.Hash && result[8].Changes[0].After.Hash==map.Changes[0].After.Hash,"WAL, non-ASCII, missing fields and explicit zeros preserved");
            check(result[20].Originals.Single()==8 && result[20].OriginalFields[8].Single()=="type","undo ancestry and per-field references preserved");
            check(migrated.Unreversed(result[12]).Changes.Count==0 && migrated.ChestHeads().Single().State.Hash==box.Changes[0].After.Hash,"slot markers and baseline preserved");
            check(migrated.Query(new Filter(box.World,"",0,100){Domain="chest",Items=new[]{7}},100).Single().Id==12,"rebuild chest search index");
            check(migrated.MaxDatabaseSizeMB+migrated.ChestLimit==80 && migrated.RetentionDays==19 && migrated.ChestDays==19,"preserve legacy limits");
            check(JObject.FromObject(migrated.GetTask("task","owner")!).Value<string>("state")=="needs-review","pending job fenced");
            check(migrated.Save(Chest(5)).Id==91,"never reuse IDs pruned before migration");
        }
        using var again=new HistoryStore(path);
        check(again.Upper(map.World)==91 && Count(path,"SELECT COUNT(*) FROM events")==3 && Count(path,"SELECT COUNT(*) FROM tasks WHERE state='prepared'")==1,"reopen never reimports or changes old DB");
        check(Count(HistoryStore.MapFile(path),"SELECT COUNT(*) FROM events WHERE domain='chest'")==0 && Count(HistoryStore.ChestFile(path),"SELECT COUNT(*) FROM events WHERE domain='map'")==0,"physical separation");
    }
    public static void Run(string folder, Action<bool,string> check)
    {
        Legacy(Path.Combine(folder,"旧档 test.sqlite"),check);
        var path=Path.Combine(folder,"split.sqlite");
        using var store=new HistoryStore(path);
        check(store.RetentionDays==7 && store.MaxDatabaseSizeMB==384 && store.ChestDays==30 && store.ChestLimit==128,"split defaults");
        var batch=store.SaveBatch(new[]{Chest(5),Map(10),Chest(20),Map(30,30)});
        check(batch.Select(e=>e.Id).SequenceEqual(new long[]{1,2,3,4}) && store.Later(WorldState.World,0,new(0,0,80,80)).Count()==4,"both journals share order");
        check(store.PurgeExpired(15,box:false)==1 && store.ReadEdits(WorldState.World,new long[]{1,3}).Count==2,"map-only expiration preserves both chest rows");
        var prior=store.ReadEdits(WorldState.World,new long[]{1}).Single();
        var plan=ChestPlans.Build("owner",prior.World,4,new(){prior},new(0,0,100,100),(_,_)=>prior.Changes[0].After,_=>new(),_=>null);
        check(plan.Conflicts.Count==1 && !plan.Conflicts[0].CanForce && !store.ReadEdits(prior.World,new long[]{3}).Single().StructuralConflicts.Any(),"expired map ABA evidence blocks the right chest generation only");
        check(store.PurgeExpired(16,box:true)==1 && store.ReadEdits(prior.World,new long[]{3,4}).Count==2,"chest-only expiry");
        Count(HistoryStore.ChestFile(path),"CREATE TRIGGER fail BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'box failure'); END;");
        try { store.SaveBatch(new[]{Map(40),Chest(50)}); throw new Exception("missing failure"); } catch(SqliteException) {}
        check(store.Upper(prior.World)==4,"failure in second DB rolls back both");
        Count(HistoryStore.ChestFile(path),"DROP TRIGGER fail");
        store.SetStorageSettings(5,1,25,1);
        var noise=new byte[20000];var rng=new Random(91);
        for(int i=0;i<80;i++) {rng.NextBytes(noise);store.Save(Map(100+i,30,Convert.ToBase64String(noise)));}
        check(store.CapacityDeleted>0 && store.ChestDeleted==0 && store.ReadEdits(prior.World,new long[]{3}).Count==1,"map pressure cannot evict chest");
        var last=store.Upper(prior.World);var evicted=store.CapacityDeleted;
        for(int i=0;i<80;i++) {rng.NextBytes(noise);store.Save(Chest(200+i,Convert.ToBase64String(noise)));}
        check(store.ChestDeleted>0 && store.CapacityDeleted==evicted && store.ReadEdits(prior.World,new[]{last}).Count==1 && store.Size(true).DatabaseBytes<=1048576,"chest pressure cannot evict map");
        using var restarted=new HistoryStore(path);
        check(restarted.ChestDays==25 && restarted.RetentionDays==5 && restarted.ChestLimit==1 && restarted.MaxDatabaseSizeMB==1,"both settings survive restart");
        var adjacent=Path.Combine(folder,"adjacent.sqlite");
        using (var a=new HistoryStore(adjacent))
        {
            using (var db=Open(HistoryStore.MapFile(adjacent)))
            using (var cmd=db.CreateCommand())
            {
                cmd.CommandText="ATTACH DATABASE $file AS chest; CREATE TEMP TABLE expired(id INTEGER PRIMARY KEY)";
                cmd.Parameters.AddWithValue("$file",HistoryStore.ChestFile(adjacent));
                cmd.ExecuteNonQuery();
                cmd.Parameters.Clear();
                cmd.CommandText="EXPLAIN QUERY PLAN "+HistoryStore.MarkChestConflicts;
                using var rows=cmd.ExecuteReader();
                var steps=new List<string>();
                while(rows.Read()) steps.Add(rows.GetString(3));
                var xy=steps.FindIndex(line=>line.Contains("SEARCH q ")&&line.Contains("chest_coords_xy"));
                var world=steps.FindIndex(line=>line.Contains("SEARCH h USING INTEGER PRIMARY KEY"));
                check(xy>=0 && world>xy,"purge checks nearby chest coordinates before event world: "+string.Join("; ",steps));
            }
            var first=a.Save(Chest(1));
            var other=a.Save(Chest(1) with {World="other-world"});
            var dresser=Chest(1);
            dresser.Changes[0].Before.Fields["shape"]=dresser.Changes[0].After.Fields["shape"]="1:88:0:0";
            var wide=a.Save(dresser);
            a.Save(Map(2,10));
            a.PurgeExpired(3,box:false);
            check(!a.ReadEdits(first.World,new[]{first.Id}).Single().StructuralConflicts.Any(),"neighbor outside a regular chest is not a conflict");
            check(a.ReadEdits(wide.World,new[]{wide.Id}).Single().StructuralConflicts.Any(),"third column of dresser preserves structural evidence");
            a.Save(Map(3,9));
            a.PurgeExpired(4,box:false);
            check(a.ReadEdits(first.World,new[]{first.Id}).Single().StructuralConflicts.Any(),"non-anchor chest tile preserves evidence");
            check(!a.ReadEdits(other.World,new[]{other.Id}).Single().StructuralConflicts.Any(),"same coordinates in another world stay unblocked");
            check(a.Size(true).RecentPayloadBytes>0 && a.Size().RecentPayloadBytes>0,"recent bytes count independently");
            var encoded=HistoryCodec.Encode(first);encoded[8]^=1;long budget=100000;
            try{HistoryCodec.Decode(encoded,1,first.World,1,"5","甲","player",17,"chest","[]",ref budget);throw new Exception("undetected corrupt edit");}catch(InvalidDataException){}
        }
        store.Task("chesttask",prior.World,"owner","completed",new { result="ok" },box:true);
        check(Count(HistoryStore.MapFile(path),"SELECT COUNT(*) FROM tasks")==0 && Count(HistoryStore.ChestFile(path),"SELECT COUNT(*) FROM tasks")==1 &&
            store.HasTask("chesttask") && store.GetTask("chesttask","owner")!=null && store.GetTask("chesttask","other")==null,"chest tasks consume their own budget and preserve owner checks");
        var bad=Path.Combine(folder,"corrupt.sqlite");
        Count(bad,"CREATE TABLE events(id INTEGER PRIMARY KEY,world TEXT,time INTEGER,account TEXT,player TEXT,source TEXT,packet INTEGER,payload TEXT);INSERT INTO events VALUES(1,'w',1,'a','p','player',17,'{');");
        try{using var failed=new HistoryStore(bad);throw new Exception("expected invalid JSON");}catch(JsonException){}
        check(Count(bad,"SELECT COUNT(*) FROM events")==1 && Count(HistoryStore.MapFile(bad),"SELECT COUNT(*) FROM sqlite_master WHERE name='events'")==0,"failed migration leaves no active half-pair");
        Count(bad,"DELETE FROM events");
        using var retry=new HistoryStore(bad);
        check(retry.Save(Map(1)).Id==1,"migration retry recovers from interrupted initialization");
        var orphan=Path.Combine(folder,"orphan.sqlite");
        using(var initial=new HistoryStore(orphan)) initial.Save(Chest(1));
        File.Move(HistoryStore.ChestFile(orphan),HistoryStore.ChestFile(orphan)+".offline");
        try{using var missing=new HistoryStore(orphan);throw new Exception("missing chest not detected");}catch(InvalidDataException){}
        check(!File.Exists(HistoryStore.ChestFile(orphan)),"missing journal cannot silently become an empty database");
        Console.WriteLine("History split storage and WAL migration checks passed");
    }
}
