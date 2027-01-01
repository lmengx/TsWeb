using System.Collections.Concurrent;
using System.Diagnostics;
using System.Reflection;
using Microsoft.Data.Sqlite;
using Newtonsoft.Json.Linq;
using TsWebHistory;

static class PersistenceChecks
{
    private static Action<bool, string> assert = null!;
    private static JObject Status(HistoryEngine engine) => JObject.FromObject(engine.Status());
    private static Edit Edit(int n)
    {
        var before = new Cell(n % 100, 8, new(StringComparer.Ordinal) { ["active"] = "1", ["type"] = "1" });
        var after = before.CloneCell(); after.Fields["type"] = "2";
        return new(0, WorldState.World, 100 + n, "1", "Alice", "player", 17, new() { new(before, after) });
    }
    private static object? Call(HistoryEngine engine, string name, Type[] types, params object[] args)
    {
        try { return typeof(HistoryEngine).GetMethod(name, BindingFlags.Instance | BindingFlags.NonPublic, null, types, null)!.Invoke(engine, args); }
        catch (TargetInvocationException e) { throw e.InnerException!; }
    }
    private static void Enqueue(HistoryEngine engine, Action action) => Call(engine, "Enqueue", new[] { typeof(Action) }, action);
    private static void Wait(Func<bool> check, string message)
    {
        if (!SpinWait.SpinUntil(check, TimeSpan.FromSeconds(20))) throw new Exception(message);
    }
    private static long Count(string path, string table = "events")
    {
        using var db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = table == "chest_heads" ? HistoryStore.ChestFile(path) : HistoryStore.MapFile(path), Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString());
        db.Open(); using var sql = db.CreateCommand(); sql.CommandText = "SELECT COUNT(*) FROM " + table;
        return (long)sql.ExecuteScalar()!;
    }
    private static JObject Poll(HistoryEngine engine, object ticket)
    {
        var id = JObject.FromObject(ticket).Value<string>("taskId")!;
        JObject? result = null;
        Wait(() => { engine.Tick(); result = JObject.FromObject(engine.Poll("owner", id)); return result.Value<string>("state") is not ("queued" or "running" or "prepared"); }, "persistence task timed out");
        return result!;
    }
    public static void Run(string folder, Action<bool, string> check)
    {
        assert = check;
        BatchAtomicity(folder);
        CaptureBarrier(folder);
        CellBatchBoundary(folder);
        SlowReader(folder);
        QueueOverflow(folder);
        ExistingAuditGap(folder);
        RecoveryPreviews(folder);
        ShutdownDrain(folder);
        CleanupYield(folder);
        Console.WriteLine("History persistence queue regressions passed");
    }
    private static void BatchAtomicity(string folder)
    {
        var path = Path.Combine(folder, "batch-atomic.sqlite");
        using var store = new HistoryStore(path);
        var batch = store.SaveBatch(Enumerable.Range(0, 128).Select(Edit).ToArray());
        assert(batch.Length == 128 && batch.Select(e => e.Id).SequenceEqual(Enumerable.Range(1, 128).Select(i => (long)i)), "batch commits every event in capture order");
        assert(Count(path) == 128 && Count(path, "cells") == 128, "batch payloads and cell indexes commit together");
        var invalid = Edit(150); invalid.Changes.Add(invalid.Changes[0]);
        var failed = false;
        try { store.SaveBatch(new[] { Edit(149), invalid, Edit(151) }); } catch (SqliteException) { failed = true; }
        assert(failed && Count(path) == 128 && Count(path, "cells") == 128, "failed batch rolls back all payloads and indexes");
        assert(store.Save(Edit(152)).Id == 129, "writer remains usable after transaction rollback");
    }
    private static void CaptureBarrier(string folder)
    {
        var path = Path.Combine(folder, "capture-barrier.sqlite");
        using var engine = new HistoryEngine(path); engine.Tick();
        using var entered = new ManualResetEventSlim(); using var release = new ManualResetEventSlim();
        Enqueue(engine, () => { entered.Set(); if (!release.Wait(20000)) throw new TimeoutException("writer barrier test"); });
        object ticket;
        try
        {
            assert(entered.Wait(5000), "writer barrier entered");
            for (var i = 0; i < 3000; i++) engine.Capture(Edit(i));
            ticket = engine.Query("owner", new("", "1", 0, 10000));
            engine.Capture(Edit(3000));
        }
        finally { release.Set(); }
        var result = Poll(engine, ticket);
        assert(result.Value<string>("state") == "completed" && result["result"]!.Value<int>("total") == 3000, "query waits for earlier captures and excludes later captures");
        Wait(() => Status(engine).Value<long>("writtenEvents") == 3001, "capture batch did not drain");
        assert(Count(path) == 3001 && Status(engine).Value<bool>("healthy"), "capture burst drains without loss or audit gap");
        assert(Status(engine).Value<long>("writeBatches") <= 25, "adjacent captures use bounded bulk commits, not one commit each");
        assert(Status(engine).Value<int>("lastBatchSize") <= 128 && Status(engine).Value<long>("lastWriteCompletedAt") > 0, "batch limits and write diagnostics are available");
    }
    private static void CellBatchBoundary(string folder)
    {
        var path = Path.Combine(folder, "cell-batch.sqlite");
        using var engine = new HistoryEngine(path); engine.Tick();
        using var entered = new ManualResetEventSlim(); using var release = new ManualResetEventSlim();
        Enqueue(engine, () => { entered.Set(); release.Wait(20000); });
        try
        {
            assert(entered.Wait(5000), "cell-budget writer paused");
            for (var eventId = 0; eventId < 3; eventId++)
            {
                var changes = Enumerable.Range(0, 2000).Select(x =>
                {
                    var before = new Cell(x, 8, new(StringComparer.Ordinal) { ["active"] = "1", ["type"] = "1" });
                    var after = before.CloneCell(); after.Fields["type"] = "2";
                    return new Change(before, after);
                }).ToList();
                engine.Capture(Edit(eventId) with { Changes = changes });
            }
        }
        finally { release.Set(); }
        Wait(() => Status(engine).Value<long>("writtenEvents") == 3, "cell-budget events did not drain");
        assert(Status(engine).Value<long>("writeBatches") == 2 && Count(path, "cells") == 6000, "cell budget splits batches without losing the deferred event");
    }
    private static void SlowReader(string folder)
    {
        var path = Path.Combine(folder, "slow-reader.sqlite");
        using var engine = new HistoryEngine(path); engine.Tick();
        var queue = (BlockingCollection<Action>)typeof(HistoryEngine).GetField("readers", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(engine)!;
        using var entered = new ManualResetEventSlim(); using var release = new ManualResetEventSlim();
        queue.Add(() => { entered.Set(); release.Wait(20000); });
        object ticket;
        try
        {
            assert(entered.Wait(5000), "slow query occupies reader only");
            engine.Capture(Edit(0));
            ticket = engine.Query("owner", new("", "1", 0, 10000));
            Wait(() => queue.Count == 1, "query did not pass writer fence");
            for (var i = 1; i <= 2000; i++) engine.Capture(Edit(i));
            using var drained = new ManualResetEventSlim(); Enqueue(engine, drained.Set);
            assert(drained.Wait(10000) && Count(path) == 2001, "new captures commit while query execution is blocked");
            assert(Status(engine).Value<bool>("healthy") && !File.Exists(path + ".audit-gap"), "slow query does not interrupt audit capture");
        }
        finally { release.Set(); }
        var result = Poll(engine, ticket);
        assert(result.Value<string>("state") == "completed" && result["result"]!.Value<int>("total") == 1, "slow reader retains the watermark taken at its writer barrier");
        var start = typeof(HistoryEngine).GetMethod("Start", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var job = (HistoryEngine.Job)start.Invoke(engine, new object[] { "owner", "query" })!;
        Call(engine, "Background", new[] { typeof(HistoryEngine.Job), typeof(Action<long>) }, job, (Action<long>)(_ => throw new IOException("test read error")));
        var failed = Poll(engine, new { taskId = job.Id });
        assert(failed.Value<string>("state") == "failed" && Status(engine).Value<bool>("healthy"), "read failure fails its job without marking an audit gap");
    }
    private static void QueueOverflow(string folder)
    {
        var path = Path.Combine(folder, "queue-overflow.sqlite");
        using (var engine = new HistoryEngine(path))
        {
            engine.Tick(); using var entered = new ManualResetEventSlim(); using var release = new ManualResetEventSlim();
            Enqueue(engine, () => { entered.Set(); release.Wait(20000); });
            try
            {
                assert(entered.Wait(5000), "overflow writer paused");
                for (var i = 0; i < 4096; i++) engine.Capture(Edit(i));
                var rejected = Poll(engine, engine.Players("owner"));
                assert(rejected.Value<string>("state") == "failed" && Status(engine).Value<bool>("healthy"), "query admission failure does not leave a queued job or mark missing edits");
                string error = "";
                try { engine.Capture(Edit(4096)); } catch (InvalidOperationException e) { error = e.Message; }
                assert(error.Contains("队列已满") && error.Contains("4096/4096") && !error.Contains("正在停止"), "overflow reports capacity separately from shutdown");
                assert(!Status(engine).Value<bool>("healthy") && File.Exists(path + ".audit-gap"), "actual capture loss persistently locks rollback");
                var head = new ChestHead(WorldState.World, new Cell(1, 1, new(StringComparer.Ordinal) { ["exists"] = "0", ["container"] = "0" }));
                engine.Capture(Edit(4100) with { Domain="chest", Kind="打开", Changes=new(){new(head.State,head.State)} });
                assert(Status(engine).Value<int>("chestQueued")==1,"map saturation preserves admission for chest records");
                try { Call(engine, "QueueHead", new[] { typeof(ChestHead) }, head); } catch (InvalidOperationException) { }
                assert((int)typeof(HistoryEngine).GetField("flushingHeads", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(engine)! == 0, "rejected baseline flush resets its scheduling flag");
            }
            finally { release.Set(); }
            Wait(() => Status(engine).Value<long>("writtenEvents") == 4097, "overflow accepted records did not drain");
        }
        assert(Count(path) == 4096 && Count(path, "chest_heads") == 1, "shutdown preserves accepted events and pending baseline after saturation");
        var marker = File.ReadAllText(path + ".audit-gap");
        using var restarted = new HistoryEngine(path);
        assert(!Status(restarted).Value<bool>("healthy") && Status(restarted).Value<string>("error") == marker, "restart preserves existing audit gap instead of silently unlocking");
    }
    private static void ExistingAuditGap(string folder)
    {
        var path = Path.Combine(folder, "existing-gap.sqlite");
        const string reason = "History 写入队列已满或已停止";
        const string marker = "1793800763925: " + reason;
        File.WriteAllText(path + ".audit-gap", marker);
        using var engine = new HistoryEngine(path); engine.Tick();
        var initial = Status(engine);
        assert(!initial.Value<bool>("healthy") && initial.Value<string>("error") == marker, "legacy audit marker locks rollback until explicit recovery");
        assert(initial["auditGap"]!.Value<bool>("loadedAtStartup") && initial["auditGap"]!.Value<long>("detectedAt") == 1793800763925 && initial["auditGap"]!.Value<string>("reason") == reason, "status identifies original persisted gap");
        var edit = Edit(0); WorldState.Set(edit.Changes[0].After);
        engine.Capture(edit);
        var query = Poll(engine, engine.Query("owner", new Filter("", "1", 0, 1000)));
        var queryId = query["result"]!.Value<string>("queryId")!;
        assert(query.Value<string>("state") == "completed" && Count(path) == 1, "faulted database still allows queries");
        var blocked = false;
        try { engine.Preview("owner", queryId, new(0, 8, 1, 1)); } catch (InvalidOperationException) { blocked = true; }
        assert(blocked, "plain status reads never silently unlock rollback");
        engine.Fault(new IOException("new disk failure"));
        assert(Status(engine).Value<string>("currentError") == "new disk failure", "new fault remains visible alongside old marker");
        void Sql(string text) { using var db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = HistoryStore.MapFile(path), Pooling = false }.ToString()); db.Open(); using var command = db.CreateCommand(); command.CommandText = text; command.ExecuteNonQuery(); }
        Sql("CREATE TRIGGER probe_fail BEFORE INSERT ON settings WHEN NEW.key='lastWriteProbe' BEGIN SELECT RAISE(ABORT, 'probe disk failure'); END");
        var failed = Poll(engine, engine.Retry("owner"));
        assert(failed.Value<string>("state") == "failed" && failed.Value<string>("error")!.Contains("probe disk failure"), "failed recovery exposes actual write error");
        assert(!Status(engine).Value<bool>("healthy") && File.ReadAllText(path + ".audit-gap") == marker, "failed recovery preserves active lock and marker byte-for-byte");
        Sql("DROP TRIGGER probe_fail");
        // A concurrent capture fault must win against a successful probe.
        var store = (HistoryStore)typeof(HistoryEngine).GetField("store", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(engine)!;
        var gate = typeof(HistoryStore).GetField("writeGate", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(store)!;
        object pending;
        Monitor.Enter(gate);
        try
        {
            pending = engine.Retry("owner");
            var pendingId = JObject.FromObject(pending).Value<string>("taskId")!;
            Wait(() => JObject.FromObject(engine.Poll("owner", pendingId)).Value<string>("state") == "running", "recovery did not reach storage gate");
            engine.Fault(new IOException("concurrent capture failure"));
        }
        finally { Monitor.Exit(gate); }
        var raced = Poll(engine, pending);
        assert(raced.Value<string>("state") == "failed" && !Status(engine).Value<bool>("healthy"), "concurrent new fault prevents recovery unlocking");
        assert(File.ReadAllText(path + ".audit-gap") == marker, "racing failure cannot archive active evidence");
        var retried = Poll(engine, engine.Retry("owner"));
        assert(retried.Value<string>("state") == "completed" && retried["result"]!.Value<string>("message")!.Contains("已恢复使用"), "explicit successful refresh reports restored use");
        var recovered = Status(engine);
        assert(recovered.Value<bool>("healthy") && recovered.Value<string>("error") == "" && recovered["auditGap"]!.Type == JTokenType.Null && recovered.Value<string>("currentError") == "" && recovered.Value<string>("lastProbeError") == "", "successful recovery clears every active abnormal status");
        var archives = Directory.GetFiles(folder, "existing-gap.sqlite.audit-gap.recovered-*");
        assert(!File.Exists(path + ".audit-gap") && archives.Length == 1 && File.ReadAllText(archives[0]) == marker, "successful recovery archives original marker atomically");
        assert(Count(path) == 1, "recovery preserves history without fabricating events");
        var preview = Poll(engine, engine.Preview("owner", queryId, new(0, 8, 1, 1)));
        assert(preview.Value<string>("state") == "completed", "pre-recovery historical query can generate a fresh rollback preview");
        var result = Poll(engine, engine.Execute("owner", preview["result"]!.Value<string>("Id")!, new(), Guid.NewGuid().ToString("N")));
        assert(result.Value<string>("state") == "completed" && result.Value<int>("done") == 1 && WorldState.Read(0, 8).Int("type") == 1, "rollback truly executes after recovery rather than merely changing health display");
        engine.Dispose();
        using (var restarted = new HistoryEngine(path))
        {
            restarted.Tick();
            assert(Status(restarted).Value<bool>("healthy") && Status(restarted)["auditGap"]!.Type == JTokenType.Null, "restart stays healthy after durable recovery");
            restarted.Fault(new IOException("new fault after recovery"));
            assert(!Status(restarted).Value<bool>("healthy") && File.ReadAllText(path + ".audit-gap").Contains("new fault after recovery"), "fresh faults still relock and persist a new active marker");
            var again = Poll(restarted, restarted.Retry("owner"));
            assert(again.Value<string>("state") == "completed" && Status(restarted).Value<bool>("healthy"), "later fault can recover through the same refresh flow");
        }
        assert(Directory.GetFiles(folder, "existing-gap.sqlite.audit-gap.recovered-*").Length == 2, "repeated recoveries preserve separate archive files");
    }
    private static void RecoveryPreviews(string folder)
    {
        var path = Path.Combine(folder, "recovery-previews.sqlite");
        using var engine = new HistoryEngine(path); engine.Tick();
        var edit = Edit(7); WorldState.Set(edit.Changes[0].After); engine.Capture(edit);
        var query = Poll(engine, engine.Query("owner", new Filter("", "1", 0, 1000)));
        var queryId = query["result"]!.Value<string>("queryId")!;
        var oldPreview = Poll(engine, engine.Preview("owner", queryId, new(7, 8, 1, 1)));
        assert(oldPreview.Value<string>("state") == "completed", "normal preview available before fault");
        // Leave a second preview waiting on the game thread across recovery.
        var pending = engine.Preview("owner", queryId, new(7, 8, 1, 1));
        var gameQueue = (System.Collections.Concurrent.ConcurrentQueue<Func<bool>>)typeof(HistoryEngine).GetField("game", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(engine)!;
        Wait(() => gameQueue.Count > 0, "preview did not reach game queue");
        engine.Fault(new IOException("transient fault"));
        var retry = engine.Retry("owner");
        var retryId = JObject.FromObject(retry).Value<string>("taskId")!;
        Wait(() => JObject.FromObject(engine.Poll("owner", retryId)).Value<string>("state") == "completed", "recovery did not complete before old preview resumes");
        assert(Poll(engine, pending).Value<string>("state") == "failed", "preview begun before recovery cannot complete afterward");
        var expired = false;
        try { engine.Execute("owner", oldPreview["result"]!.Value<string>("Id")!, new(), Guid.NewGuid().ToString("N")); } catch (KeyNotFoundException) { expired = true; }
        assert(expired && WorldState.Read(7, 8).Int("type") == 2, "recovery invalidates old accepted preview without changing world");
        var fresh = Poll(engine, engine.Preview("owner", queryId, new(7, 8, 1, 1)));
        assert(fresh.Value<string>("state") == "completed", "fresh preview works after recovery despite old preview expiry");
        var done = Poll(engine, engine.Execute("owner", fresh["result"]!.Value<string>("Id")!, new(), Guid.NewGuid().ToString("N")));
        assert(done.Value<string>("state") == "completed" && WorldState.Read(7, 8).Int("type") == 1, "freshly checked historical rollback executes normally after recovery");
    }
    private static void ShutdownDrain(string folder)
    {
        var path = Path.Combine(folder, "shutdown-drain.sqlite");
        var engine = new HistoryEngine(path); engine.Tick();
        using var entered = new ManualResetEventSlim(); using var release = new ManualResetEventSlim();
        Task? stopping = null;
        try
        {
            Enqueue(engine, () => { entered.Set(); release.Wait(20000); });
            assert(entered.Wait(5000), "shutdown writer paused");
            for (var i = 0; i < 512; i++) engine.Capture(Edit(i));
            for (var i = 0; i < 300; i++)
            {
                var head = new ChestHead(WorldState.World, new Cell(i, 1, new(StringComparer.Ordinal) { ["exists"] = "0", ["container"] = "0" }));
                Call(engine, "QueueHead", new[] { typeof(ChestHead) }, head);
            }
            stopping = Task.Run(engine.Dispose);
            Wait(() => Status(engine).Value<bool>("stopped"), "stop not visible");
            var error = ""; try { Enqueue(engine, () => { }); } catch (InvalidOperationException e) { error = e.Message; }
            assert(error.Contains("正在停止") && !error.Contains("队列已满"), "shutdown rejection is distinct from overflow");
        }
        finally { release.Set(); if (stopping != null) stopping.GetAwaiter().GetResult(); engine.Dispose(); }
        assert(Count(path) == 512 && !File.Exists(path + ".audit-gap"), "normal shutdown drains all accepted captures without a false gap");
        assert(Count(path, "chest_heads") == 300, "shutdown drains more than one bounded baseline batch");
        assert(!Status(engine).Value<bool>("writerAlive"), "persistence thread exits before successful disposal");
    }
    private static void CleanupYield(string folder)
    {
        var path = Path.Combine(folder, "cleanup-yield.sqlite");
        using var store = new HistoryStore(path);
        foreach (var batch in Enumerable.Range(0, 2000).Select(Edit).Chunk(128)) store.SaveBatch(batch);
        var calls = 0;
        var yielded = store.PurgeExpired(10000, shouldYield: () => ++calls >= 6);
        assert(yielded == -1 && calls >= 6, "maintenance yields during actual SQLite work");
        assert(Count(path) == 2000 && Count(path, "cells") == 2000, "interrupted maintenance rolls back payload and index deletions");
        assert(store.PurgeExpired(10000) == 500 && Count(path) == 1500, "maintenance retries successfully after yielding");
        assert(store.PurgeExpired(10000, shouldYield: () => true) == -1 && Count(path) == 1500, "pending captures preempt maintenance before it starts");
        assert(store.PurgeExpired(0) == 0, "no-expired-data fast path preserves records");
        using var db = new SqliteConnection("Data Source=" + HistoryStore.MapFile(path)); db.Open(); using var sql = db.CreateCommand();
        sql.CommandText = "EXPLAIN QUERY PLAN SELECT id FROM events WHERE time>=1000 AND originals<>'[]'";
        using var rows = sql.ExecuteReader(); var plan = ""; while (rows.Read()) plan += rows.GetString(3);
        assert(plan.Contains("events_undo_refs"), "retention ancestry uses sparse reference index instead of scanning every retained payload");
    }
}
