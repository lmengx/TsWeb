using Microsoft.Data.Sqlite;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using System.Reflection;
using TsWebHistory;

static class StorageChecks
{
    private static Action<bool, string> assert = null!;
    // Exercise the physical cap with incompressible data after the codec upgrade.
    private static string Noise(int seed, int length)
    {
        var bytes = new byte[length]; new Random(seed).NextBytes(bytes);
        return Convert.ToBase64String(bytes);
    }
    private static Edit Edit(int n, int padding = 12000)
    {
        var before = new Cell(n % 100, 9, new(StringComparer.Ordinal) { ["active"] = "1", ["type"] = "1", ["sign"] = Noise(n, padding) });
        var after = before.CloneCell(); after.Fields["type"] = "2";
        return new(0, WorldState.World, 100 + n, "1", "Alice", "player", 17, new() { new(before, after) });
    }
    private static long Scalar(string path, string command)
    {
        using var db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = HistoryStore.MapFile(path), Pooling = false }.ToString());
        db.Open(); using var sql = db.CreateCommand(); sql.CommandText = command; return Convert.ToInt64(sql.ExecuteScalar());
    }
    private static void Wait(Func<bool> check, string message)
    {
        if (!SpinWait.SpinUntil(check, TimeSpan.FromSeconds(20))) throw new Exception(message);
    }
    public static void Run(string folder, Action<bool, string> check)
    {
        assert = check;
        RetryCapacity(folder); CommitRollback(folder); AutomaticRollback(folder); OversizedBatch(folder); RollingLimit(folder); ProtectedLimit(folder); LegacyShrink(folder); WorldCapture(folder); CompactChest(folder); GapCleanup(folder); BusyCleanup(folder); AncestorBatches(folder);
        Console.WriteLine("History storage capacity regressions passed");
    }
    private static void RetryCapacity(string folder)
    {
        var path = Path.Combine(folder, "retry-capacity.sqlite");
        using (var initial = new HistoryStore(path))
        {
            initial.SaveBatch(Enumerable.Range(0, 120).Select(n => Edit(n)).ToArray());
            initial.SetStorageSettings(10, 1);
        }
        using var engine = new HistoryEngine(path); engine.Tick();
        var ticket = JObject.FromObject(engine.Retry("owner"));
        JObject? result = null;
        Wait(() => { result = JObject.FromObject(engine.Poll("owner", ticket.Value<string>("taskId")!)); return result.Value<string>("state") is "completed" or "failed"; }, "capacity probe did not finish");
        assert(result!.Value<string>("state") == "completed", "retry task does not protect all history from its own capacity maintenance: " + result);
        var size = JObject.FromObject(engine.Retention())["storage"]!;
        assert(size.Value<long>("DatabaseBytes") <= 1048576 && Scalar(path, "SELECT COUNT(*) FROM events") > 0, "manual probe shrinks oversized database while preserving newest history");
        assert(!File.Exists(path + ".audit-gap"), "successful diagnostic cannot create an audit gap");
    }
    private static void CommitRollback(string folder)
    {
        var path = Path.Combine(folder, "commit-rollback.sqlite");
        using var store = new HistoryStore(path);
        SqliteException? Run(bool guarded)
        {
            try
            {
                using var db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = HistoryStore.MapFile(path), Pooling = false }.ToString()); db.Open();
                using var safe = guarded ? new HistoryStore.StoreTransaction(db) : null;
                using var raw = guarded ? null : db.BeginTransaction();
                var tx = safe?.Transaction ?? raw!;
                using var sql = db.CreateCommand(); sql.Transaction = tx;
                sql.CommandText = "UPDATE settings SET value=value+1 WHERE key='retentionDays'"; sql.ExecuteNonQuery();
                SQLitePCL.raw.sqlite3_commit_hook(db.Handle, _ => 1, null);
                tx.Commit();
            }
            catch (SqliteException e) { return e; }
            return null;
        }
        var original = Run(false);
        assert(original?.SqliteErrorCode == 1 && original.Message.Contains("cannot rollback"), "unguarded provider reproduces redundant rollback masking original commit failure");
        var guarded = Run(true);
        assert(guarded?.SqliteErrorCode == 19, "commit-time automatic rollback retains original constraint failure");
        assert(store.RetentionDays == 7, "rejected commit and cleanup preserve atomic settings");
    }
    private static void AutomaticRollback(string folder)
    {
        var path = Path.Combine(folder, "storage-auto-rollback.sqlite");
        using var store = new HistoryStore(path);
        Scalar(path, "CREATE TRIGGER forced_rollback BEFORE INSERT ON events BEGIN SELECT RAISE(ROLLBACK, 'original audit failure'); END;");
        SqliteException? failure = null;
        try { store.Save(Edit(1, 0)); } catch (SqliteException e) { failure = e; }
        assert(failure?.SqliteErrorCode == 19 && failure.Message.Contains("original audit failure"), "SQLite automatic rollback preserves original SQL failure rather than disposal ROLLBACK error");
        assert(Scalar(path, "SELECT COUNT(*) FROM events") == 0, "automatically rolled back event leaves no partial audit");
        Scalar(path, "DROP TRIGGER forced_rollback");
        assert(store.Save(Edit(2, 0)).Id > 0, "next write works after SQLite automatic rollback");
    }
    private static void RollingLimit(string folder)
    {
        var path = Path.Combine(folder, "storage-rolling.sqlite");
        using (var store = new HistoryStore(path))
        {
            assert(store.MaxDatabaseSizeMB == 384, "main database defaults to 384 MiB");
            foreach (var bad in new[] { 0, -1, 1048577 })
            {
                bool rejected = false; try { store.SetStorageSettings(25, bad); } catch (ArgumentException) { rejected = true; }
                assert(rejected && store.RetentionDays == 7 && store.MaxDatabaseSizeMB == 384, "invalid storage settings cannot partially change retention");
            }
            store.SetStorageSettings(25, 1);
            for (var i = 0; i < 240; i += 4)
            {
                store.SaveBatch(Enumerable.Range(i, 4).Select(n => Edit(n)).ToArray());
                assert(store.Size().DatabaseBytes <= 1048576 && new FileInfo(HistoryStore.MapFile(path)).Length <= 1048576, "real main file and logical pages remain within cap under sustained writes");
            }
            var edits = store.Query(new(WorldState.World, "", 0, long.MaxValue), long.MaxValue);
            assert(edits.Count > 0 && edits.Count < 240 && edits[^1].Time == 339 && edits[0].Time > 100, "capacity rolls out oldest records and preserves newest");
            assert(store.CapacityDeleted > 0, "capacity deletion is observable");
            assert(Scalar(path, "SELECT COUNT(*) FROM cells WHERE event NOT IN (SELECT id FROM events)") == 0, "capacity deletion leaves no cell orphans");
            using var db = new SqliteConnection("Data Source=" + HistoryStore.MapFile(path)); db.Open(); using var sql = db.CreateCommand(); sql.CommandText = "PRAGMA integrity_check";
            assert((string)sql.ExecuteScalar()! == "ok", "rolling capped database remains valid SQLite");
        }
        using var reopened = new HistoryStore(path);
        assert(reopened.MaxDatabaseSizeMB == 1 && reopened.RetentionDays == 25, "capacity and age persist after restart");
        reopened.SetStorageSettings(30);
        assert(reopened.MaxDatabaseSizeMB == 1, "legacy days-only request preserves configured size");
    }
    private static void OversizedBatch(string folder)
    {
        var path = Path.Combine(folder, "storage-impossible-batch.sqlite");
        using var store = new HistoryStore(path); store.SetStorageSettings(10, 1);
        var existing = store.Save(Edit(1, 20000));
        foreach (var batch in new[] { new[] { Edit(2, 1200000) }, Enumerable.Range(2, 8).Select(i => Edit(i, 145000)).ToArray() })
        {
            bool rejected = false;
            try { store.SaveBatch(batch); } catch (InvalidOperationException e) { rejected = e.Message.Contains("单批审计数据超过"); }
            assert(rejected && Scalar(path, "SELECT COUNT(*) FROM events") == 1 && store.ReadEdits(WorldState.World, new[] { existing.Id }).Count == 1, "impossible single event and combined batch are rejected without deleting existing history");
        }
        assert(store.CapacityDeleted == 0, "impossible input cannot trigger capacity eviction");
    }
    private static void ProtectedLimit(string folder)
    {
        var path = Path.Combine(folder, "storage-protected.sqlite");
        using var store = new HistoryStore(path); store.SetStorageSettings(10, 1);
        store.Task("review", WorldState.World, "owner", "needs-review", new { reason = "interrupted write" });
        bool full = false; long before = 0;
        for (var i = 0; i < 80 && !full; i++)
        {
            before = Scalar(path, "SELECT COUNT(*) FROM events");
            try { store.SaveBatch(new[] { Edit(i * 2), Edit(i * 2 + 1) }); }
            catch (InvalidOperationException e) { full = e.Message.Contains("容量已满"); }
        }
        assert(full && Scalar(path, "SELECT COUNT(*) FROM events") == before, "protected full database fails explicitly and rolls back the entire capture batch");
        assert(store.Size().DatabaseBytes <= 1048576 && store.HasTask("review"), "capacity never discards review evidence or exceeds limit");
        store.SetStorageSettings(10, 2); store.Save(Edit(100));
        assert(store.Size().DatabaseBytes <= 2097152, "raising limit permits writes to resume");
    }
    private static void LegacyShrink(string folder)
    {
        var path = Path.Combine(folder, "storage-legacy.sqlite");
        using (var db = new SqliteConnection("Data Source=" + path))
        {
            db.Open(); using var sql = db.CreateCommand(); sql.CommandText = "PRAGMA auto_vacuum=NONE; CREATE TABLE events(id INTEGER PRIMARY KEY AUTOINCREMENT,world TEXT,time INTEGER,account TEXT,player TEXT,source TEXT,packet INTEGER,payload TEXT);"; sql.ExecuteNonQuery();
        }
        using var store = new HistoryStore(path);
        store.SaveBatch(Enumerable.Range(0, 120).Select(n => Edit(n)).ToArray());
        assert(store.Size().DatabaseBytes > 1048576 && Scalar(path, "PRAGMA auto_vacuum") == 2, "upgraded database is oversized and supports incremental vacuum");
        store.SetStorageSettings(10, 1);
        store.MaintainCapacity();
        var remaining = store.Query(new(WorldState.World, "", 0, long.MaxValue), long.MaxValue);
        assert(remaining.Count > 0 && remaining.Count < 120 && remaining[^1].Time == 219, "oversized migration preserves newest eligible history");
        assert(store.Size().DatabaseBytes <= 1048576 && new FileInfo(HistoryStore.MapFile(path)).Length <= 1048576 && Scalar(path, "PRAGMA auto_vacuum") == 2, "legacy database physically shrinks and enables incremental vacuum");
    }
    private static void WorldCapture(string folder)
    {
        var path = Path.Combine(folder, "storage-world.sqlite");
        using var engine = new HistoryEngine(path); engine.Tick();
        var edit = Edit(1, 0);
        for (var i = 0; i < 1000; i++) engine.Capture(edit with { Source = "world", Account = "" });
        engine.Capture(edit with { Source = "world", Domain = "chest", Kind = "打开" });
        engine.Capture(edit); engine.Capture(edit with { Source = "rollback:test" });
        Wait(() => JObject.FromObject(engine.Status()).Value<long>("writtenEvents") == 2, "world exclusion captures did not drain");
        assert(Scalar(path, "SELECT COUNT(*) FROM events WHERE source='world'") == 0 && Scalar(path, "SELECT COUNT(*) FROM events") == 2, "natural map and chest edits never enter audit storage; player/rollback edits remain");
        // Watch a real plan, then an unattributed ABA mutation at the same
        // coordinate. Persistence exclusion must not remove conflict detection.
        var unit = new Unit("watch-unit", edit.Changes, edit.Bounds, null, edit.Changes.Select(c => c.Before).ToList(), "version");
        var plan = new Plan("watch-plan", edit.World, "owner", long.MaxValue, 2, new() { unit }, new());
        typeof(HistoryEngine).GetMethod("Watch", BindingFlags.Instance | BindingFlags.NonPublic)!.Invoke(engine, new object[] { plan });
        engine.Capture(edit with { Source = "world" });
        var flags = (System.Collections.Concurrent.ConcurrentDictionary<string, bool>)typeof(HistoryEngine).GetField("invalidated", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(engine)!;
        assert(flags[unit.Id] && Scalar(path, "SELECT COUNT(*) FROM events") == 2, "excluded world edits still invalidate watched rollback plans");
    }
    private static void CompactChest(string folder)
    {
        using var store = new HistoryStore(Path.Combine(folder, "storage-chest.sqlite"));
        var fields = new SortedDictionary<string, string>(StringComparer.Ordinal) { ["exists"] = "1", ["container"] = "test-instance", ["capacity"] = "255", ["shape"] = "shape", ["name"] = "chest" };
        for (var i = 0; i < 255; i++) fields["slot:" + i] = JsonConvert.SerializeObject(new ChestItem(1, 10, 0, ""));
        var before = new Cell(7, 9, fields); var after = before.CloneCell(); after.Fields["slot:4"] = "0";
        var edit = Edit(1, 0) with { Domain = "chest", Changes = new() { new(before, after) } };
        var delta = store.Save(edit);
        var access = store.Save(edit with { Kind = "打开", Changes = new() { new(after, after) } });
        var saved = store.ReadEdits(WorldState.World, new[] { delta.Id, access.Id });
        var savedDelta = saved.Single(e => e.Id == delta.Id); var savedAccess = saved.Single(e => e.Id == access.Id);
        assert(savedDelta.Changes[0].Fields.SequenceEqual(new[] { "slot:4" }) && savedDelta.Changes[0].Before.Get("container") == "test-instance", "compact delta preserves changed slot and instance guards");
        assert(savedDelta.Changes[0].Before.Fields.Keys.Count(ChestModel.IsSlot) == 1 && savedAccess.Changes[0].Before.Fields.Keys.Count(ChestModel.IsSlot) == 0, "slot delta and access omit unchanged inventory snapshots");
        assert(store.ChestHeads().Single().State.Fields.Keys.Count(ChestModel.IsSlot) == 255, "full chest baseline remains available after compaction");
        assert(JsonConvert.SerializeObject(saved).Length < JsonConvert.SerializeObject(edit).Length / 5, "compact chest records remove redundant payload growth");
    }
    private static void GapCleanup(string folder)
    {
        var path = Path.Combine(folder, "storage-gap-cleanup.sqlite");
        using (var store = new HistoryStore(path)) store.Save(Edit(1, 0));
        File.WriteAllText(path + ".audit-gap", "1: historical gap");
        using var engine = new HistoryEngine(path); engine.SetRetention(10); engine.Tick();
        Wait(() => JObject.FromObject(engine.Retention()).Value<long>("deletedRecords") == 1, "old audit gap incorrectly blocked retention");
        assert(!JObject.FromObject(engine.Status()).Value<bool>("healthy") && File.ReadAllText(path + ".audit-gap") == "1: historical gap", "cleanup proceeds without erasing the audit gap or unlocking rollback");
    }
    private static void AncestorBatches(string folder)
    {
        using var store = new HistoryStore(Path.Combine(folder, "storage-ancestors.sqlite"));
        var parent = store.Save(Edit(1, 0)); var child = store.Save(Edit(2, 0) with { Originals = new[] { parent.Id } });
        assert(store.PurgeExpired(10000, 1) == 1 && store.ReadEdits(WorldState.World, new[] { parent.Id }).Count == 1, "bounded cleanup removes child before its expired ancestor");
        assert(store.PurgeExpired(10000, 1) == 1, "expired ancestor becomes eligible after final reference is removed");
    }
    private static void BusyCleanup(string folder)
    {
        var path = Path.Combine(folder, "storage-busy-cleanup.sqlite");
        using (var store = new HistoryStore(path)) store.Save(Edit(1, 0));
        using var engine = new HistoryEngine(path);
        using var entered = new ManualResetEventSlim(); using var release = new ManualResetEventSlim();
        typeof(HistoryEngine).GetMethod("Enqueue", BindingFlags.Instance | BindingFlags.NonPublic, null, new[] { typeof(Action) }, null)!.Invoke(engine, new object[] { (Action)(() => { entered.Set(); release.Wait(20000); }) });
        try
        {
            assert(entered.Wait(5000), "busy cleanup writer barrier entered");
            for (var i = 0; i < 512; i++) engine.Capture(Edit(i, 0) with { Time = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() });
            engine.SetRetention(10); engine.Tick();
        }
        finally { release.Set(); }
        Wait(() => JObject.FromObject(engine.Retention()).Value<long>("deletedRecords") == 1, "nonempty capture queue starved maintenance scheduling");
        assert(Scalar(path, "SELECT COUNT(*) FROM events") == 512 && JObject.FromObject(engine.Status()).Value<bool>("healthy"), "maintenance makes progress behind capture backlog and preserves current player records");
    }
}
