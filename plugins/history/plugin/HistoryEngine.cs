using System.Collections.Concurrent;
using System.Diagnostics;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Terraria;
using Terraria.ID;

namespace TsWebHistory;

internal sealed partial class HistoryEngine : IDisposable
{
    internal const string ReleaseVersion = "2.10.0";
    internal sealed class Job(string id, string owner, string world, string kind)
    {
        public string Id = id, Owner = owner, World = world, Kind = kind;
        public volatile string State = "queued";
        public volatile object? Result; public volatile string? Error; public int Done, Total; public volatile bool Cancel;
        public long Created = Now;
        public long AuditRevision;
        public Job? Child;
        public Func<bool>? Authorize;
    }
    private sealed record QueryData(string Owner, Filter Filter, long Upper, List<Edit> Edits, long Expires, List<ChestDay>? Groups, List<HistoryStore.MapEntry>? Index = null, Box? Area = null);
    private HistoryStore store;
    private Task<HistoryStore>? upgrade;
    private volatile bool migrating;
    private volatile string migrationError = "";
    private long migratedEvents, bufferedEvents;
    public bool Migrating => migrating;
    private sealed record WriteWork(Edit? Edit, Action? Action);
    private const int QueueCapacity = 4096, BatchEvents = 128, BatchCells = 4096;
    // Preserve a single FIFO watermark while reserving a spillover for
    // the other journal if one domain reaches the old 4096-entry limit.
    private const int Reserve = 512;
    private readonly BlockingCollection<WriteWork> writer = new(QueueCapacity + Reserve);
    private readonly int[] queuedByDomain = new int[2];
    private static int DomainIndex(Edit edit) => edit.Domain == "chest" ? 1 : 0;
    private readonly BlockingCollection<Action> readers = new(32);
    private readonly object enqueueGate = new(), faultGate = new(), retryGate = new();
    private readonly ConcurrentQueue<Func<bool>> game = new();
    private readonly ConcurrentDictionary<string, Job> jobs = new();
    private readonly ConcurrentDictionary<string, QueryData> queries = new();
    private readonly ConcurrentDictionary<string, Plan> plans = new();
    private readonly ConcurrentDictionary<string, long> planRevisions = new();
    // Map units in one plan have disjoint observed footprints. Index by cell so
    // capturing a tile never has to scan every group of a large building.
    private readonly ConcurrentDictionary<string, (Plan Plan, Dictionary<string,string>? Cells)> watching = new();
    internal bool HasWatchedUnits() => !watching.IsEmpty;
    private readonly ConcurrentDictionary<string, bool> invalidated = new();
    private readonly ConcurrentDictionary<string, List<Edit>> applied = new();
    private readonly ConcurrentDictionary<string, ChestHead> pendingHeads = new();
    private int flushingHeads;
    private readonly Dictionary<string, string> chestClaims = new();
    private readonly object claimGate = new();
    private readonly Thread thread, readThread;
    private readonly string faultPath;
    private volatile string health = ""; private volatile string world = "unready"; private volatile bool stopped;
    private bool faultLoadedAtStartup;
    private readonly long startedAt = Now;
    private string faultReason = "", currentError = "";
    private long faultAt, currentFaultAt, faultRevision;
    private long lastProbeAt; private volatile string lastProbeError = "";
    private int ticking, retentionQueued; private long lastCleanup, lastTick, nextRetention;
    private int retentionDays; private long lastRetention, deletedRecords, chestExpired; private volatile string retentionError = "";
    private long writeStartedAt, lastWriteCompletedAt, writtenEvents, writeBatches;
    private int lastBatchSize; private volatile string writerActivity = "idle";
    private static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    public HistoryEngine(string path, bool backgroundUpgrade = false)
    {
        faultPath = path + ".audit-gap"; health = File.Exists(faultPath) ? File.ReadAllText(faultPath) : "";
        faultLoadedAtStartup = health.Length > 0; faultReason = health;
        var separator = health.IndexOf(": ", StringComparison.Ordinal);
        if (separator > 0 && long.TryParse(health[..separator], out var timestamp) && timestamp > 0)
        { faultAt = timestamp; faultReason = health[(separator + 2)..]; }
        var pending = HistoryStore.BufferPath(path);
        migrating = backgroundUpgrade && File.Exists(path) && new FileInfo(path).Length > 0 &&
            (!File.Exists(path + ".split") || new FileInfo(path + ".split").Length == 0);
        if (migrating)
        {
            store = new(pending) { CapacityCutoff = _ => 0 };
            ChestJournal.Initialize(HistoryStore.LegacyHeads(path).Concat(store.ChestHeads()), QueueHead);
            upgrade = Task.Run(() => new HistoryStore(path, count =>
            {
                Interlocked.Exchange(ref migratedEvents, count);
                if (stopped) throw new OperationCanceledException();
            }));
        }
        else
        {
            store = new(path);
            if (Directory.Exists(path + ".upgrade"))
            {
                using var buffer = new HistoryStore(pending);
                bufferedEvents = store.MergeBuffer(buffer);
            }
            Configure(store);
            ChestJournal.Initialize(store.ChestHeads(), QueueHead);
        }
        readThread = new Thread(ReadWork) { IsBackground = true, Name = "TsWeb History queries" };
        thread = new Thread(Work) { IsBackground = true, Name = "TsWeb History persistence" };
        readThread.Start(); thread.Start();
    }
    private void Configure(HistoryStore store)
    {
        retentionDays = store.RetentionDays; nextRetention = store.Size().DatabaseBytes > (long)store.MaxDatabaseSizeMB * 1048576 || store.Size(true).DatabaseBytes > (long)store.ChestLimit * 1048576 ? 0 : Now + 60000;
        store.CapacityCutoff = box => !plans.IsEmpty || jobs.Values.Any(j => j.Kind != "retry" && j.State is "queued" or "running" or "prepared") ? 0 : ProtectedCutoff(long.MaxValue, box);
    }

    private void FinishUpgrade()
    {
        var task = upgrade!;
        upgrade = null;
        try
        {
            var ready = task.GetAwaiter().GetResult();
            var buffer = store;
            bufferedEvents = ready.MergeBuffer(buffer);
            store = ready;
            Configure(ready);
            migrating = false;
            try { buffer.Vacuum(false, true); buffer.Vacuum(true, true); }
            catch (Exception e) { retentionError = e.Message; }
            buffer.Dispose();
        }
        catch (Exception e)
        {
            migrationError = e.Message;
            TShockAPI.TShock.Log.ConsoleError("[History] 旧库与暂存记录已保留，分库迁移未完成：" + e);
        }
    }

    private void QueueHead(ChestHead head)
    {
        pendingHeads[head.World + ":" + head.State.Key] = head;
        if (Interlocked.CompareExchange(ref flushingHeads, 1, 0) != 0) return;
        try { Enqueue(FlushHeads); }
        catch { Volatile.Write(ref flushingHeads, 0); throw; }
    }
    private void FlushHeads()
    {
        try
        {
            var batch = new List<ChestHead>();
            foreach (var key in pendingHeads.Keys.Take(BatchEvents)) if (pendingHeads.TryRemove(key, out var head)) batch.Add(head);
            store.AddChestHeads(batch);
        }
        finally
        {
            Volatile.Write(ref flushingHeads, 0);
            // A full queue must not strand flushingHeads at 1. Tick retries the heads.
            if (!stopped && !pendingHeads.IsEmpty && Interlocked.CompareExchange(ref flushingHeads, 1, 0) == 0 && !TryEnqueue(FlushHeads)) Volatile.Write(ref flushingHeads, 0);
        }
    }
    public void Fault(Exception e)
    {
        lock (faultGate)
        {
            faultRevision++;
            // An old gap must not hide a new failure in this process.
            if (currentError.Length > 0) return;
            currentError = e.Message; currentFaultAt = Now;
            if (health.Length == 0)
            {
                health = e.Message; faultReason = e.Message; faultAt = currentFaultAt;
                try { File.WriteAllText(faultPath, faultAt + ": " + e.Message); } catch { }
            }
            TShockAPI.TShock.Log.ConsoleError("[History] 本次运行发生审计故障，回退已锁定：" + e);
        }
    }
    public void Capture(Edit e)
    {
        Invalidate(e);
        // Natural/unattributed changes still invalidate live rollback previews,
        // but must never consume audit storage or enter the persistence queue.
        if (e.Source == "world") return;
        try { Enqueue(new WriteWork(e, null)); }
        catch (Exception error) { Fault(error); throw; }
    }
    private void Invalidate(Edit e)
    {
        foreach (var item in watching)
        {
            var (plan, cells) = item.Value;
            if (plan.World != e.World) continue;
            if (cells == null)
            {
                foreach (var unit in plan.Units)
                    if (Planning.Overlaps(e, unit.Changes)) invalidated.TryUpdate(unit.Id, true, false);
            }
            else foreach (var change in e.Changes)
                if (cells.TryGetValue(change.Before.Key, out var id)) invalidated.TryUpdate(id, true, false);
        }
    }
    private void Watch(Plan p)
    {
        Dictionary<string,string>? cells = p.Domain == "chest" ? null : new();
        foreach (var unit in p.Units)
        {
            invalidated[unit.Id] = false;
            if (cells != null) foreach (var c in unit.Observed) cells.Add(c.Key, unit.Id);
        }
        if (p.Units.Count > 0) watching[p.Id] = (p, cells);
        planRevisions[p.Id] = Interlocked.Read(ref faultRevision);
        plans[p.Id] = p;
    }
    private void Unwatch(Plan p)
    {
        planRevisions.TryRemove(p.Id, out _);
        watching.TryRemove(p.Id, out _);
        foreach (var unit in p.Units) invalidated.TryRemove(unit.Id, out _);
    }
    private void CompletePreview(Job job, Plan plan)
    {
        lock (faultGate) { Guard(job); Watch(plan); job.Result = plan; job.State = "completed"; }
    }
    private void Work()
    {
        WriteWork? pending = null;
        try
        {
            while (true)
            {
                if (upgrade?.IsCompleted == true && !stopped) FinishUpgrade();
                WriteWork item;
                if (pending != null) { item = pending; pending = null; }
                else if (upgrade != null)
                {
                    if (!writer.TryTake(out var work, 100)) { if (writer.IsCompleted) break; continue; }
                    item = work;
                }
                else { try { item = writer.Take(); } catch (InvalidOperationException) { break; } }
                Interlocked.Exchange(ref writeStartedAt, Now);
                try
                {
                    if (item.Edit is { } edit)
                    {
                        Interlocked.Decrement(ref queuedByDomain[DomainIndex(edit)]);
                        writerActivity = "capture";
                        var batch = new List<Edit> { edit }; var cells = edit.Changes.Count;
                        while (batch.Count < BatchEvents && cells < BatchCells && writer.TryTake(out var next))
                        {
                            if (next.Edit == null || cells + next.Edit.Changes.Count > BatchCells) { pending = next; break; }
                            Interlocked.Decrement(ref queuedByDomain[DomainIndex(next.Edit)]);
                            batch.Add(next.Edit); cells += next.Edit.Changes.Count;
                        }
                        // A full journal must not discard unrelated captures for the
                        // other journal. Keep linked map/chest operations together.
                        try { store.SaveBatch(batch); }
                        catch (HistoryStore.CapacityException error) when (batch.Any(e => e.Domain != edit.Domain))
                        {
                            Fault(error);
                            var linked = batch.Where(e => e.Operation.Length != 0).GroupBy(e => e.Operation)
                                .Where(g => g.Select(e => e.Domain).Distinct().Count() > 1).Select(g => g.Key).ToHashSet();
                            var independent = batch.Where(e => (e.Domain == "chest") != error.Chest && !linked.Contains(e.Operation)).ToArray();
                            if (independent.Length > 0)
                            {
                                store.SaveBatch(independent);
                                Interlocked.Add(ref writtenEvents, independent.Length);
                                Interlocked.Increment(ref writeBatches);
                            }
                            continue;
                        }
                        Interlocked.Add(ref writtenEvents, batch.Count); Interlocked.Increment(ref writeBatches);
                        Volatile.Write(ref lastBatchSize, batch.Count);
                    }
                    else { writerActivity = "control"; item.Action!(); }
                    Interlocked.Exchange(ref lastWriteCompletedAt, Now);
                }
                catch (Exception e) { Fault(e); }
                finally { writerActivity = "idle"; Interlocked.Exchange(ref writeStartedAt, 0); }
            }
            // The capture hooks are removed before Dispose. Drain coalesced heads too.
            while (!pendingHeads.IsEmpty) FlushHeads();
        }
        catch (Exception e) { Fault(e); }
        finally { writerActivity = "stopped"; readers.CompleteAdding(); }
    }
    private void ReadWork()
    {
        foreach (var action in readers.GetConsumingEnumerable()) action();
    }
    private bool TryEnqueue(Action action)
    {
        lock (enqueueGate) return !stopped && writer.Count < QueueCapacity && writer.TryAdd(new(null, action));
    }
    private void Enqueue(Action action) => Enqueue(new WriteWork(null, action));
    private void Enqueue(WriteWork work)
    {
        lock (enqueueGate)
        {
            if (stopped) throw new InvalidOperationException("History 正在停止，已拒绝新的写入任务");
            var count = writer.Count;
            if (work.Edit is { } edit)
            {
                ref var queued = ref queuedByDomain[DomainIndex(edit)];
                var own = Interlocked.Increment(ref queued);
                if ((count < QueueCapacity || own <= Reserve) && writer.TryAdd(work)) return;
                Interlocked.Decrement(ref queued);
            }
            else if (count < QueueCapacity && writer.TryAdd(work)) return;
            throw new InvalidOperationException($"History 写入队列已满（{count}/{(count > QueueCapacity ? writer.BoundedCapacity : QueueCapacity)}，当前任务：{writerActivity}），审计记录可能缺失");
        }
    }
    public void Tick()
    {
        if (stopped || Interlocked.Exchange(ref ticking, 1) != 0) return;
        try
        {
            if (Main.gameMenu || Main.ActiveWorldFileData == null) return;
            Interlocked.Exchange(ref lastTick, Now);
            world = WorldState.World; if (!migrating) ScheduleRetention(); var timer = Stopwatch.StartNew();
            if (!pendingHeads.IsEmpty && Interlocked.CompareExchange(ref flushingHeads, 1, 0) == 0 && !TryEnqueue(FlushHeads)) Volatile.Write(ref flushingHeads, 0);
            while (timer.ElapsedMilliseconds < 4 && game.TryDequeue(out var step)) if (!step()) game.Enqueue(step);
            if (Now - lastCleanup > 60000) { lastCleanup = Now; foreach (var (id, q) in queries) if (q.Expires < Now) queries.TryRemove(id, out _); foreach (var (id, p) in plans) if (p.Expires < Now && plans.TryRemove(id, out _)) Unwatch(p); foreach (var (id, j) in jobs) if (j.Created < Now - 3600000 && j.State is not ("queued" or "running")) { jobs.TryRemove(id, out _); applied.TryRemove(id, out _); } }
        }
        catch (Exception e) { Fault(e); }
        finally { Volatile.Write(ref ticking, 0); }
    }
    public object Retention() => new { status = "200", retentionDays = Volatile.Read(ref retentionDays), maxDatabaseSizeMB = store.MaxDatabaseSizeMB, storage = store.Size(),
        chest = new { retentionDays = store.ChestDays, maxDatabaseSizeMB = store.ChestLimit, storage = store.Size(true), deletedRecords = Interlocked.Read(ref chestExpired), capacityDeletedRecords = store.ChestDeleted },
        lastCleanup = Interlocked.Read(ref lastRetention), deletedRecords = Interlocked.Read(ref deletedRecords), capacityDeletedRecords = store.CapacityDeleted, error = retentionError };
    public object SetRetention(int days, int? maxDatabaseSizeMB = null, int? chestDays = null, int? chestMB = null)
    {
        store.SetStorageSettings(days, maxDatabaseSizeMB, chestDays, chestMB); Volatile.Write(ref retentionDays, days); Interlocked.Exchange(ref nextRetention, 0); return Retention();
    }
    private long ProtectedCutoff(long cutoff, bool? box = null)
    {
        foreach (var query in queries.Values) if (query.Expires > Now && (box == null || (query.Filter.Domain == "chest") == box)) cutoff = Math.Min(cutoff, query.Filter.From);
        foreach (var edits in applied.Values) foreach (var edit in edits) if (box == null || (edit.Domain == "chest") == box) cutoff = Math.Min(cutoff, edit.Time);
        return cutoff;
    }
    private void ScheduleRetention()
    {
        if (Now < Interlocked.Read(ref nextRetention) || Interlocked.CompareExchange(ref retentionQueued, 1, 0) != 0) return;
        if (!TryEnqueue(() =>
        {
            var delay = 60000L;
            try
            {
                // Never remove conflict evidence while a preview or world write is in progress.
                if (stopped || !plans.IsEmpty || jobs.Values.Any(j => j.State is "queued" or "running" or "prepared")) return;
                var errors = new List<string>();
                foreach (var box in new[] { false, true })
                {
                    try
                    {
                        var cutoff = ProtectedCutoff(Now - (long)(box ? store.ChestDays : Volatile.Read(ref retentionDays)) * 86400000, box);
                        var count = store.PurgeExpired(cutoff, shouldYield: () => stopped || jobs.Values.Any(j => j.State is "queued" or "running" or "prepared"), box: box);
                        if (count < 0) { delay = 1000; continue; }
                        if (box) Interlocked.Add(ref chestExpired, count); else Interlocked.Add(ref deletedRecords, count);
                        if (count > 0) delay = 1000;
                        store.MaintainCapacity(box: box);
                        store.TrimTaskDetails(cutoff, box);
                        store.Vacuum(box);
                    }
                    catch (Exception ex) { errors.Add((box ? "箱子" : "地图") + "：" + ex.Message); }
                }
                Interlocked.Exchange(ref lastRetention, Now);
                retentionError = string.Join("；",errors);
            }
            catch (Exception e) { retentionError = e.Message; TShockAPI.TShock.Log.ConsoleError("[History] 自动清理失败，将重试：" + e); }
            finally { Interlocked.Exchange(ref nextRetention, Now + delay); Volatile.Write(ref retentionQueued, 0); }
        })) Volatile.Write(ref retentionQueued, 0);
    }
    public object Retry(string owner)
    {
        lock (retryGate)
        {
            if (jobs.Values.Any(j => j.Kind == "retry" && j.State is "queued" or "running"))
                throw new InvalidOperationException("已有写入检测排队或执行中，请等待完成");
            var j = Start(owner, "retry");
            try
            {
                Enqueue(() => Safe(j, () =>
                {
                    j.State = "running";
                    long revision; lock (faultGate) revision = faultRevision;
                    try
                    {
                        if (jobs.Values.Any(job => job.Kind == "rollback" && job.State is "queued" or "running" or "prepared"))
                            throw new InvalidOperationException("回退任务仍在执行，请等待完成或取消后刷新恢复");
                        store.ProbeWrite();
                        lock (faultGate)
                        {
                            if (faultRevision != revision) throw new InvalidOperationException("检测期间又发生审计故障，请检查队列和磁盘后重新检测");
                            // Moving the active marker is the durable recovery commit.
                            // An archive keeps the original bytes without relocking on restart.
                            if (File.Exists(faultPath)) File.Move(faultPath, faultPath + ".recovered-" + Now + "-" + Guid.NewGuid().ToString("N"));
                            foreach (var plan in plans.Values.ToArray()) if (plans.TryRemove(plan.Id, out _)) Unwatch(plan);
                            faultRevision++;
                            health = ""; faultReason = ""; faultAt = 0; faultLoadedAtStartup = false;
                            currentError = ""; currentFaultAt = 0; lastProbeAt = Now; lastProbeError = "";
                        }
                        retentionError = ""; Interlocked.Exchange(ref nextRetention, 0);
                        j.Result = new { checkedAt = lastProbeAt, message = "刷新恢复成功，异常状态已清除，查询、记录与回退已恢复使用。旧故障记录已归档。" };
                        j.State = "completed";
                    }
                    catch (Exception e) { lastProbeAt = Now; lastProbeError = e.Message; throw; }
                }));
            }
            catch (Exception e) { j.Error = e.Message; j.State = "failed"; }
            return Ticket(j);
        }
    }
    public object Status()
    {
        if (migrating) return new
        {
            status = "200", version = ReleaseVersion, mapAreas = true, world, healthy = false, migrating = true, migrationError,
            error = migrationError.Length == 0 ? "正在迁移旧库，新操作暂存中，查询与回档暂停" : migrationError,
            migratedEvents = Interlocked.Read(ref migratedEvents), queued = writer.Count, writerAlive = thread.IsAlive,
            writtenEvents = Interlocked.Read(ref writtenEvents), currentError, startedAt
        };
        lock (faultGate) return new
        {
            status = "200", world, healthy = health.Length == 0, error = health, startedAt,
            migrating = false, migratedEvents, bufferedEvents,
            auditGap = health.Length == 0 ? null : new { loadedAtStartup = faultLoadedAtStartup, detectedAt = faultAt > 0 ? (long?)faultAt : null, reason = faultReason },
            currentError, currentFaultAt = currentFaultAt > 0 ? (long?)currentFaultAt : null,
            queued = writer.Count, queueCapacity = writer.BoundedCapacity, mapQueued = Volatile.Read(ref queuedByDomain[0]), chestQueued = Volatile.Read(ref queuedByDomain[1]), readQueued = readers.Count, writerActivity, writerAlive = thread.IsAlive, stopped,
            writeStartedAt = Interlocked.Read(ref writeStartedAt), lastWriteCompletedAt = Interlocked.Read(ref lastWriteCompletedAt),
            writtenEvents = Interlocked.Read(ref writtenEvents), writeBatches = Interlocked.Read(ref writeBatches), lastBatchSize = Volatile.Read(ref lastBatchSize),
            gameQueue = game.Count, tickAgeMs = lastTick == 0 ? (long?)null : Now - Interlocked.Read(ref lastTick), ticking = Volatile.Read(ref ticking) != 0,
            gameMenu = Main.gameMenu, version = ReleaseVersion, mapAreas = true, mapLocator = true, writeProbe = true, auditRecovery = true, lastProbeAt, lastProbeError, retention = Retention(), mapPaging = true, chestSlotSelection = true,
            coverage = "仅记录玩家操作及回退操作。世界自身/未归因编辑不入库；世界箱子记录槽位/名称/容量/结构变化、打开关闭、附近快速堆叠。个人储物不在此范围"
        };
    }
    private Job Start(string owner, string kind)
    {
        lock (maintenanceGate)
        {
            if (maintenance && kind is not ("prune" or "reset")) throw new InvalidOperationException("History 正在清理历史，请稍后重试");
            return StartCore(owner, kind);
        }
    }
    private Job StartCore(string owner, string kind)
    {
        if (migrating) throw new InvalidOperationException("旧库迁移尚未完成，请稍后重试");
        if (stopped || world == "unready") throw new InvalidOperationException("世界尚未就绪");
        if (jobs.Values.Count(j => j.Owner == owner && j.State is "queued" or "running") >= 3 || jobs.Values.Count(j => j.State is "queued" or "running") >= 8) throw new InvalidOperationException("正在处理的任务过多，请等待完成");
        foreach (var old in jobs.Values.Where(j => j.State is not ("queued" or "running")).OrderBy(j => j.Kind == "query" ? 1 : 0).ThenBy(j => j.Created).ToArray())
        {
            if (jobs.Count < 32 && jobs.Values.Count(j => j.Owner == owner) < 8) break;
            if (jobs.Count < 32 && old.Owner != owner) continue;
            jobs.TryRemove(old.Id, out _); queries.TryRemove(old.Id, out _); applied.TryRemove(old.Id, out _);
        }
        var job = new Job(Guid.NewGuid().ToString("N"), owner, world, kind) { AuditRevision = Interlocked.Read(ref faultRevision) }; jobs[job.Id] = job; return job;
    }
    private void Guard(Job j) { if (j.Authorize?.Invoke() == false) throw new InvalidOperationException("操作者已离线、切换账号或失去指令权限"); if (j.Kind is "preview" or "rollback" && (health.Length > 0 || j.AuditRevision != Interlocked.Read(ref faultRevision))) throw new InvalidOperationException("审计状态已变化，请刷新恢复后重新预览"); if (stopped || j.World != world || j.Cancel) throw new InvalidOperationException(j.Cancel ? "任务已取消" : "世界已经切换，请重新查询"); }
    private void Safe(Job j, Action action) { try { Guard(j); action(); } catch (Exception e) { j.Error = e.Message; j.State = j.Cancel ? "cancelled" : "failed"; } }
    private void Background(Job j, Action<long> action)
    {
        try
        {
            // This short FIFO barrier waits for all earlier captures, then releases the
            // writer. Bind the snapshot here, not after a potentially slow read starts.
            Enqueue(() => Safe(j, () =>
            {
                var upper = store.Upper(j.World);
                if (!readers.TryAdd(() => Safe(j, () => action(upper)))) throw new InvalidOperationException("History 查询队列已满，请稍后重试");
            }));
        }
        catch (Exception e) { j.Error = e.Message; j.State = "failed"; }
    }
    private void OnGame(Job j, Func<bool> step) => game.Enqueue(() => { var done = true; Safe(j, () => done = step()); return done; });
    public object Players(string owner)
    {
        var j = Start(owner, "players"); Background(j, _ => { j.Result = store.Players(j.World); j.State = "completed"; }); return Ticket(j);
    }
    public object Catalog(string owner)
    {
        var j = Start(owner, "catalog"); var rows = new List<object>(); var id = 1;
        OnGame(j, () => { j.State = "running"; for (var n = 0; n < 128 && id < ItemID.Count; n++, id++) { var it = new Item(); it.SetDefaults(id); rows.Add(new { item = id, name = it.Name, tile = it.createTile, style = it.placeStyle, wall = it.createWall }); } if (id < ItemID.Count) return false; j.Result = new { game = Main.curRelease, rows }; j.State = "completed"; return true; }); return Ticket(j);
    }
    private static object Ticket(Job j) => new { status = "200", taskId = j.Id };
    public object Poll(string owner, string id)
    {
        if (!jobs.TryGetValue(id, out var j) || j.Owner != owner) return store.GetTask(id, owner, world) ?? throw new KeyNotFoundException("任务不存在或无权读取");
        if (j.World != world) throw new InvalidOperationException("世界已经切换，请重新查询");
        return new { status = "200", taskId = j.Id, kind = j.Kind, state = j.State, result = j.Result, error = j.Error, done = j.Done, total = j.Total };
    }
    // Locator results are hints, never a rollback query. Current tiles are
    // sampled on the game thread, historical cells on a reader worker.
    private sealed class Landmark
    {
        public int X { get; set; } = int.MaxValue;
        public int Y { get; set; } = int.MaxValue;
        public int Right { get; set; }
        public int Bottom { get; set; }
        public long Current { get; set; }
        public long History { get; set; }
    }
    private object Locate(string owner, Filter f)
    {
        if (f.Domain != "map" || f.Blocks.Length != 1 || f.Blocks[0].Wall == 0 ||
            (f.Blocks[0].Wall.HasValue && f.Blocks[0].Tile.HasValue))
            throw new ArgumentException("请选择一种方块或墙");
        var block = f.Blocks[0];
        var j = Start(owner,"locate");
        var places = new Dictionary<(int,int),Landmark>();
        void Add(int x, int y, bool live)
        {
            var key = (x/32,y/32);
            if (!places.TryGetValue(key,out var p)) places[key] = p = new Landmark();
            p.X = Math.Min(p.X,x); p.Y = Math.Min(p.Y,y);
            p.Right = Math.Max(p.Right,x+1); p.Bottom = Math.Max(p.Bottom,y+1);
            if (live) p.Current++; else p.History++;
        }
        Background(j, upper =>
        {
            j.State = "running";
            store.LocateHistory(f with {World=j.World},upper,(x,y)=>Add(x,y,false),()=>Guard(j));
            int x=0, y=0;
            OnGame(j, () =>
            {
                j.Total = Main.maxTilesX;
                var slice = Stopwatch.StartNew();
                while (x<Main.maxTilesX)
                {
                    if (WorldState.MatchesBlock(x,y,block)) Add(x,y,true);
                    if (++y==Main.maxTilesY) { y=0; j.Done=++x; }
                    if ((y&1023)==0 && slice.ElapsedMilliseconds>=1) return false;
                }
                j.Result = new { world=j.World, locations=places.Values.ToArray() };
                j.State = "completed";
                return true;
            });
        });
        return Ticket(j);
    }
    public object Query(string owner, Filter filter)
    {
        if (filter.Match is not ("before" or "after" or "either") || filter.Account == null || filter.Accounts == null || filter.Blocks == null || filter.Actions == null || filter.Items == null || filter.Items.Length > 100 || filter.Items.Any(i => i < 1 || i >= ItemID.Count) || filter.Domain is not ("map" or "chest") || filter.ItemMode is not ("include" or "exclude") || filter.Account.Length > 128 || filter.Accounts.Length > 100 || filter.Blocks.Length > 100 || filter.Actions.Length > 100 || filter.Accounts.Any(a => string.IsNullOrEmpty(a) || a.Length > 128) ||
            new[] { filter.AccountMode, filter.BlockMode, filter.ActionMode }.Any(m => m is not ("include" or "exclude")) || filter.Actions.Any(a => a is not ("放置" or "拆除" or "替换" or "涂色" or "其他") && !ChestModel.Actions.Contains(a)) || filter.Blocks.Any(b => b == null || (!b.Tile.HasValue && !b.Wall.HasValue) || new[] { b.Tile, b.Style, b.Wall }.Any(v => v is < 0 or > 65535)) ||
            filter.From < 0 || filter.To <= filter.From || filter.To - filter.From > 366L * 86400000) throw new ArgumentException("请选择有效筛选标签以及一年以内的时间范围");
        if (filter.Locate) return Locate(owner, filter);
        var j = Start(owner, "query"); filter = filter with { World = j.World };
        Background(j, upper =>
        {
            if (filter.Domain == "map")
            {
                j.State = "running";
                var index = store.MapIndex(filter, upper, () => Guard(j));
                CompleteMap(j, filter, upper, index, filter.Bounds);
                return;
            }
            j.State = "running"; var groups = store.ChestIndex(filter, upper); var expires = Now + 1800000;
            var snapshot = new QueryData(owner, filter, upper, new(), expires, groups); queries[j.Id] = snapshot;
            var marks = groups.SelectMany(g => g.Entries).GroupBy(r => (r.Change.Before.X / 8, r.Change.Before.Y / 8)).Select(g => new { x = g.Key.Item1 * 8, y = g.Key.Item2 * 8, count = g.Count() }).ToArray();
            var counts = groups.SelectMany(g => g.Entries).GroupBy(r => (r.Change.Before.X, r.Change.Before.Y))
                .ToDictionary(g => g.Key, g => g.Count());
            var editTotal = groups.SelectMany(g => g.Entries).Select(r => r.Edit.Id).Distinct().Count();
            var chestPlayers = groups.Select(g => g.Entries[^1].Edit)
                .Where(e => e.Account.Length > 0).DistinctBy(e => e.Account)
                .Select(e => new { account = e.Account, player = e.Player }).ToArray();
            var events = ChestPage(snapshot, 0);
            // Only read live positions and names on the game thread. No inventory
            // data is needed for the map, including for locations with no logs.
            var sites = new List<object>();
            var chestIndex = 0;
            OnGame(j, () =>
            {
                var stop = Math.Min(Main.chest.Length, chestIndex + 2048);
                for (; chestIndex < stop; chestIndex++)
                {
                    if (Main.chest[chestIndex] is not { } chest) continue;
                    counts.Remove((chest.x, chest.y), out var count);
                    sites.Add(new { x = chest.x, y = chest.y, name = chest.name ?? "", present = true, count });
                }
                if (chestIndex < Main.chest.Length) return false;
                foreach (var (point, count) in counts)
                    sites.Add(new { x = point.X, y = point.Y, name = "", present = false, count });
                j.Result = new { queryId = j.Id, world = j.World, upper, filter, total = groups.Count, editTotal,
                    dayZone = TimeZoneInfo.Local.Id, width = Main.maxTilesX, height = Main.maxTilesY, expires,
                    spawn = new { x = Main.spawnTileX, y = Main.spawnTileY },
                    marks, chestSites = sites, chestPlayers, events };
                j.State = "completed";
                return true;
            });
        }); return Ticket(j);
    }
    // A child scope always derives from the SAME ordered snapshot. It cannot
    // discover intervening writes or widen the original user/world/filter.
    public object Area(string owner, string query, Box area)
    {
        var parent = GetQuery(owner, query);
        if ((parent.Index == null && parent.Groups == null) || parent.Area != null) throw new ArgumentException("请从全图查询框选");
        if (area.X < 0 || area.Y < 0 || area.Width < 1 || area.Height < 1 ||
            (long)area.X + area.Width > Main.maxTilesX || (long)area.Y + area.Height > Main.maxTilesY)
            throw new ArgumentException("选区超出地图范围");
        var j = Start(owner, "area");
        Background(j, _ =>
        {
            j.State = "running";
            if (GetQuery(owner, query) != parent) throw new InvalidOperationException("原查询已过期");
            if (parent.Groups != null)
            {
                // Each daily group belongs to one chest generation at one anchor.
                // Restrict the complete index before paging, retaining its original IDs.
                var groups = parent.Groups.Where(g => {
                    var p = g.Entries[0].Change.Before;
                    return area.Contains(p.X, p.Y);
                }).ToList();
                var child = parent with { Groups = groups, Area = area };
                queries[j.Id] = child;
                j.Result = new { queryId = j.Id, world = j.World, upper = parent.Upper, area, total = groups.Count,
                    editTotal = groups.SelectMany(g => g.Entries).Select(r => r.Edit.Id).Distinct().Count(),
                    expires = parent.Expires, events = ChestPage(child, 0) };
                j.State = "completed";
                return;
            }
            CompleteMap(j, parent.Filter, parent.Upper, parent.Index!, area);
        });
        return Ticket(j);
    }

    private void CompleteMap(Job j, Filter filter, long upper, List<HistoryStore.MapEntry> index, Box? area)
    {
        // Cap the number of marks, never the number of edits. Coarsen only
        // when needed and keep every changed tile's contribution.
        // Start at one tile. If the count histogram must be reduced, retain
        // exact occupancy in sparse 64x64 bitmaps (512 bytes per touched block).
        int shift = 0;
        Dictionary<int, byte[]>? occupied = null;
        void Mark(int x, int y)
        {
            int key = ((y >> 6) << 16) | (x >> 6);
            if (!occupied!.TryGetValue(key, out var bits))
                occupied[key] = bits = new byte[512];
            bits[(y & 63) * 8 + ((x & 63) >> 3)] |= (byte)(1 << (x & 7));
        }
        long changes = 0;
        var bins = new Dictionary<(int X, int Y), long>();
        void Visit(int x, int y)
        {
            changes++;
            if (occupied != null) Mark(x, y);
            var key = (x >> shift, y >> shift);
            bins[key] = bins.GetValueOrDefault(key) + 1;
            if (bins.Count <= 16384) return;
            if (shift == 0)
            {
                occupied = new();
                foreach (var pos in bins.Keys) Mark(pos.X, pos.Y);
            }
            var reduced = new Dictionary<(int,int),long>();
            foreach (var (pos, count) in bins)
            {
                var k = (pos.X >> 1, pos.Y >> 1);
                reduced[k] = reduced.GetValueOrDefault(k) + count;
            }
            bins = reduced;
            shift++;
        }
        var matches = store.MatchMap(index, area, Visit, () => Guard(j));
        var actors = area == null ? null : store.AreaActors(matches, area, () => Guard(j));
        var q = new QueryData(j.Owner, filter, upper, new(), Now + 1800000, null, matches, area);
        var page = MapPage(q, 0);
        Guard(j);
        queries[j.Id] = q;
        j.Result = new {
            queryId = j.Id, world = j.World, upper, filter, area, actors, total = matches.Count, editTotal = matches.Count,
            width = Main.maxTilesX, height = Main.maxTilesY, expires = q.Expires, changes, markSize = 1 << shift, occupied,
            marks = bins.Select(p => new { x = p.Key.X << shift, y = p.Key.Y << shift, count = p.Value }).ToArray(),
            events = page
        };
        j.State = "completed";
    }
    private QueryData GetQuery(string owner, string id) => queries.TryGetValue(id, out var q) && q.Owner == owner && q.Filter.World == world && q.Expires > Now ? q : throw new KeyNotFoundException("查询已过期，请重新提交查询");
    private static object EventPage(List<Edit> edits, int offset) => new { rows = EventRows(edits.Skip(offset).Take(100)), next = offset + 100 < edits.Count ? offset + 100 : (int?)null };
    private static IEnumerable<object> EventRows(IEnumerable<Edit> edits) => edits.Select(e => (object)new { e.Id, e.Domain, e.Time, e.Account, e.Player, e.Source, e.Packet, e.Bounds, e.Action, count = e.Changes.Count, reversible = e.Kind is not ("打开" or "关闭" or "登记"), operation = e.Operation, chest = e.Domain == "chest" ? e.Changes.Select(c => new { x = c.Before.X, y = c.Before.Y, container = c.After.Get("container"), beforeName = c.Before.Get("name"), afterName = c.After.Get("name"), beforeCapacity = c.Before.Int("capacity"), afterCapacity = c.After.Int("capacity"), fields = c.Fields, slots = ChestModel.Details(c) }).ToArray() : null, cells = e.Changes.Select(c => new { x = c.Before.X, y = c.Before.Y, before = c.Before.Int("active") == 1 ? c.Before.Int("type") : -1, after = c.After.Int("active") == 1 ? c.After.Int("type") : -1, beforeStyle = c.Before.Int("style"), afterStyle = c.After.Int("style"), beforeWall = c.Before.Int("wall"), afterWall = c.After.Int("wall"), beforeState = e.Domain == "map" ? VisualState(c.Before) : null, afterState = e.Domain == "map" ? VisualState(c.After) : null, fields = c.Fields }).ToArray() });
    // Visual state only: never export inventory, sign text or entity sidecars.
    // tile, wall, frameX, frameY, shape/wires, actuator/wires, coatings,
    // paint, wallPaint, liquid, liquidType (1 water ... 4 shimmer).
    internal static int[]? VisualState(Cell c)
    {
        if (new[] { "active", "type", "wall", "frameX", "frameY", "slope", "half", "paint", "wallPaint", "liquid", "liquidType", "red", "blue", "green", "yellow", "actuator", "inactive", "invisible", "wallInvisible", "bright", "wallBright" }.Any(k => !c.Fields.ContainsKey(k))) return null;
        var shape = c.Int("half") == 1 ? 1 : c.Int("slope") == 0 ? 0 : c.Int("slope") + 1;
        return new[] { c.Int("active") == 1 ? c.Int("type") : -1, c.Int("wall"), c.Int("frameX"), c.Int("frameY"),
            (c.Int("red") * 2 | c.Int("blue") * 4 | c.Int("green") * 8 | shape << 4),
            (c.Int("actuator") * 2 | c.Int("inactive") * 4 | c.Int("yellow") * 32),
            (c.Int("invisible") * 2 | c.Int("wallInvisible") * 4 | c.Int("bright") * 8 | c.Int("wallBright") * 16),
            c.Int("paint"), c.Int("wallPaint"), c.Int("liquid"), c.Int("liquid") > 0 ? c.Int("liquidType") + 1 : 0 };
    }
    private List<ChestDay> LoadGroups(QueryData q, IEnumerable<ChestDay> groups, IEnumerable<long>? only = null)
    {
        var wanted = groups.ToList(); var allowed = only?.ToHashSet();
        var ids = wanted.SelectMany(g => g.Entries).Select(r => r.Edit.Id).Where(id => allowed == null || allowed.Contains(id)).Distinct();
        var edits = ids.Chunk(128).SelectMany(chunk => store.ReadEdits(q.Filter.World, chunk)).ToDictionary(e => e.Id);
        return wanted.Select(g => g with { Entries = g.Entries.Where(r => edits.ContainsKey(r.Edit.Id)).Select(r => {
            var edit = edits[r.Edit.Id]; var change = edit.Changes.Single(c => c.Before.Key == r.Change.Before.Key);
            return (edit, change);
        }).ToList() }).Where(g => g.Entries.Count > 0).ToList();
    }
    private object ChestPage(QueryData q, int offset)
    {
        var page = new List<ChestDay>(); var count = 0; var groups = q.Groups!;
        foreach (var group in groups.Skip(offset).Take(100))
        {
            if (page.Count > 0 && count + group.Entries.Count > 1000) break;
            page.Add(group); count += group.Entries.Count;
        }
        return new { rows = LoadGroups(q, page).Select(g => g.Row()).ToArray(), next = offset + page.Count < groups.Count ? offset + page.Count : (int?)null };
    }
    private object MapPage(QueryData q, int offset)
    {
        var index = q.Index!;
        var ids = index.Skip(offset).Take(100).Select(e => e.Id).ToArray();
        var rows = store.ReadEdits(q.Filter.World, ids, mapOnly: true);
        if (rows.Count != ids.Length) throw new InvalidOperationException("查询记录已变化，请重新检索");
        return new { rows = EventRows(rows), next = offset + 100 < index.Count ? offset + 100 : (int?)null };
    }
    public object Events(string owner, string query, int offset) { var q = GetQuery(owner, query); return q.Index != null ? MapPage(q, Math.Max(0, offset)) : q.Groups == null ? EventPage(q.Edits, Math.Max(0, offset)) : ChestPage(q, Math.Max(0, offset)); }
    public object Preview(string owner, string query, Box box, long[]? eventIds = null, string[]? groupIds = null, ChestPick[]? chestEdits = null, bool reenact = false)
    {
        if (health.Length > 0) throw new InvalidOperationException(health);
        if (plans.Count >= 32) throw new InvalidOperationException("未使用的预览过多，请等待旧预览过期");
        var q = GetQuery(owner, query); if (box.Width < 1 || box.Height < 1 || (long)box.Width * box.Height > 1000000) throw new ArgumentException("选区无效或过大");
        if (reenact && q.Filter.Domain != "map") throw new ArgumentException("复现命令仅支持地图编辑；箱子请使用原回退任务的撤销预览");
        if (q.Area != null && !q.Area.Contains(box)) throw new ArgumentException("回档范围超出原选区");
        if (eventIds != null && (eventIds.Length is < 1 or > 512 || q.Index == null && eventIds.Any(id => !(q.Groups != null ? q.Groups.Any(g => g.Entries.Any(r => r.Edit.Id == id)) : q.Edits.Any(e => e.Id == id))))) throw new ArgumentException("编辑记录不属于此查询或数量无效");
        var selectedIds = eventIds?.ToHashSet();
        var candidates = q.Edits;
        if (q.Groups != null && groupIds == null && chestEdits == null)
        {
            var matching = q.Groups.Where(g => g.Entries.Any(r => box.Contains(r.Change.Before.X, r.Change.Before.Y))).ToList();
            var ids = matching.SelectMany(g => g.Entries).Select(r => r.Edit.Id).Where(id => selectedIds == null || selectedIds.Contains(id)).Distinct().Take(513).ToArray();
            if (ids.Length > 512) throw new ArgumentException("一次回退最多 512 次编辑；查询和翻页不受此限制，请选择具体操作");
            candidates = ChestDay.Select(LoadGroups(q, matching, ids));
        }
        // A compact area can contain thousands of edits to the same few tiles.
        // Read the full snapshot in bounded batches off the game thread. PlanBuilder
        // still limits distinct object footprints and execution groups.
        if (q.Index != null && q.Filter.Bounds == null && q.Area == box && eventIds == null && groupIds == null &&
            chestEdits == null && !reenact)
        {
            if (q.Index.Count == 0) throw new ArgumentException("选区内没有符合条件的编辑");
            if (q.Index.Count > 8192) throw new ArgumentException("选区超过 8192 条记录，请缩小范围");
            var areaJob = Start(owner, "preview");
            Background(areaJob, watermark =>
            {
                var edits = new List<Edit>(q.Index.Count);
                var changeCount = 0;
                foreach (var batch in q.Index.Chunk(256))
                {
                    Guard(areaJob);
                    var rows = store.ReadEdits(q.Filter.World, batch.Select(e => e.Id), mapOnly: true);
                    if (rows.Count != batch.Length || rows.Any(e => !e.Changes.Any(c => box.Contains(c.Before.X, c.Before.Y))))
                        throw new InvalidOperationException("选区记录已变化，请重新查询");
                    changeCount += rows.Sum(e => e.Changes.Count);
                    if (changeCount > 32768) throw new ArgumentException("选区关联的完整编辑超过 32768 格次，请缩小范围");
                    edits.AddRange(rows);
                }
                PreparePlan(areaJob, edits, box, watermark, false, false);
            });
            return Ticket(areaJob);
        }
        if (q.Index != null)
        {
            var subset = selectedIds == null ? q.Index : q.Index.Where(e => selectedIds.Contains(e.Id)).ToList();
            if (selectedIds != null && subset.Count != selectedIds.Count) throw new ArgumentException("编辑记录不属于此查询");
            var hits = q.Area == box ? subset : store.MatchMap(subset, box, limit: 513);
            if (hits.Count > 512) throw new ArgumentException("选中记录过多，请缩小范围（最多 512 次、4096 格）");
            candidates = store.ReadEdits(q.Filter.World, hits.Select(e => e.Id), mapOnly: true);
            if (candidates.Count != hits.Count) throw new InvalidOperationException("选区记录已变化，请重新查询");
        }
        var selected = candidates.Where(e => (selectedIds == null || selectedIds.Contains(e.Id)) && e.Changes.Any(c => box.Contains(c.Before.X, c.Before.Y))).ToList();
        if (groupIds != null)
        {
            if (eventIds != null || q.Groups == null || groupIds.Length is < 1 or > 512) throw new ArgumentException("箱子分组选择无效");
            var ids = groupIds.ToHashSet(StringComparer.Ordinal); var groups = q.Groups.Where(g => ids.Contains(g.Id)).ToList();
            if (groups.Count != ids.Count) throw new ArgumentException("箱子分组不属于此查询");
            if (groups.SelectMany(g => g.Entries).Select(r => r.Edit.Id).Distinct().Take(513).Count() > 512) throw new ArgumentException("一次回退最多 512 次编辑，请选择具体操作");
            selected = ChestDay.Select(LoadGroups(q, groups)).Select(e => e with { Changes = e.Changes.Where(c => box.Contains(c.Before.X, c.Before.Y)).ToList() }).Where(e => e.Changes.Count > 0).ToList();
        }
        if (chestEdits != null)
        {
            if (eventIds != null || groupIds != null || q.Filter.Domain != "chest" || q.Groups == null) throw new ArgumentException("精确槽位选择仅适用于箱子分组查询");
            if (chestEdits.Length is < 1 or > 1024) throw new ArgumentException("最多选择 1024 条槽位修改");
            selected = ChestDay.SelectPicks(LoadGroups(q, q.Groups.Where(g => chestEdits.Any(p => p.GroupId == g.Id)), chestEdits.Select(p => p.EventId)), chestEdits);
            if (selected.Any(e => e.Changes.Any(c => !box.Contains(c.Before.X, c.Before.Y)))) throw new ArgumentException("所选箱子不在回退区域内");
        }
        if (selected.Count == 0) throw new ArgumentException("选区内没有符合条件的编辑");
        if (selected.Count > 512 || selected.Sum(e => e.Changes.Count) > 4096) throw new ArgumentException("选中记录过多，请缩小范围（最多 512 次、4096 格）");
        var j = Start(owner, "preview");
        Background(j, watermark =>
        {
            if (q.Filter.Domain == "chest")
            {
                selected = RefreshChestGuards(j.World, selected).Where(e => e.Kind is not ("打开" or "关闭" or "登记")).Select(store.Unreversed).Where(e => e.Changes.Count > 0).ToList();
                if (selected.Count == 0) throw new InvalidOperationException("所选记录仅含访问日志，或已回退；没有可执行的内容变化");
            }
            PreparePlan(j, selected, box, watermark, q.Filter.Domain == "chest", reenact);
        });
        return Ticket(j);
    }

    private void PreparePlan(Job j, List<Edit> selected, Box box, long watermark, bool chest, bool reenact)
    {
        // Reject oversized footprints before scanning later evidence.
        var prepared = chest ? null : PlanBuilder.Prepare(selected, box, reenact);
        var full = Box.Of(selected.SelectMany(e => e.Changes).Select(c => c.Before));
        var evidence = store.Later(j.World, selected.Min(e => e.Id), chest ? ChestModel.Expand(full) : full);
        var selectedIds = selected.Select(e => e.Id).ToHashSet();
        var later = chest ? Planning.Evidence(evidence, selectedIds)
            : Planning.Evidence(evidence.Where(e => e.Domain == "map" && !selectedIds.Contains(e.Id)));
        // Evidence lookup is prepared on the worker. A furniture edit can
        // occur under multiple keys, but must appear only once in a conflict.
        var byCell = chest ? null : later.SelectMany(e => e.Changes.Select(c => (c.Before.Key, Edit: e)))
            .ToLookup(pair => pair.Key, pair => pair.Edit);
        OnGame(j, () =>
        {
            var plan = chest
                ? ChestPlans.Build(j.Owner, j.World, watermark, selected, box, ChestJournal.Read, b => later.Where(e => e.Bounds.Intersects(b)).ToList(), ChestJournal.Check)
                : PlanBuilder.BuildPrepared(j.Owner, j.World, watermark, prepared!, box, WorldState.Read,
                    (cells, _) => cells.SelectMany(c => byCell![c.Key]).DistinctBy(e => e.Id).OrderBy(e => e.Id), WorldState.ResourceCheck);
            CompletePreview(j, plan);
            return true;
        });
    }
    public object Execute(string owner, string planId, Dictionary<string, string> force, string requestId, string? actor = null, bool confirmItems = false, Func<bool>? authorize = null)
    {
        if (authorize?.Invoke() == false) throw new InvalidOperationException("操作者已离线、切换账号或失去指令权限");
        if (health.Length > 0) throw new InvalidOperationException(health);
        if (!Guid.TryParseExact(requestId, "N", out _)) throw new ArgumentException("操作编号无效");
        // REST retries for an accepted request return the same ticket.
        if (jobs.TryGetValue(requestId, out var existing)) { if (existing.Owner != owner) throw new KeyNotFoundException(); return Ticket(existing); }
        if (store.GetTask(requestId, owner) != null) return new { status = "200", taskId = requestId };
        if (store.HasTask(requestId)) throw new KeyNotFoundException("任务编号不可复用");
        if (!plans.TryGetValue(planId, out var p) || p.Owner != owner || p.World != world || p.Expires < Now) throw new KeyNotFoundException("回退预览已过期");
        if (!planRevisions.TryGetValue(planId, out var planRevision) || planRevision != Interlocked.Read(ref faultRevision)) throw new InvalidOperationException("审计状态已变化，请重新预览");
        foreach (var (id, version) in force) if (!p.Conflicts.Any(c => c.Id == id && c.Version == version && c.CanForce)) throw new ArgumentException("强制覆盖选择无效，请重新预览");
        if (p.Domain == "chest" && p.Units.Any(u => (u.ConflictId == null || force.ContainsKey(u.ConflictId)) && u.Changes.Any(c => c.Fields.Any(ChestModel.IsSlot))) && !confirmItems) throw new ArgumentException("请明确确认箱子物品增加/删除影响；内容回退不追改玩家背包");
        var j = Start(owner, "rollback"); j.AuditRevision = planRevision; j.Authorize = authorize; jobs.TryRemove(j.Id, out _); j.Id = requestId;
        if (!jobs.TryAdd(requestId, j)) return Ticket(jobs[requestId]);
        if (!plans.TryRemove(planId, out _)) { j.State = "failed"; j.Error = "该预览已使用"; return Ticket(j); }
        var list = p.Units.Where(u => u.ConflictId == null || force.ContainsKey(u.ConflictId)).ToList(); j.Total = list.Count; var appliedEdits = new List<Edit>(); applied[j.Id] = appliedEdits;
        var claims = p.Domain == "chest" ? list.SelectMany(u => p.OriginalFields.GetValueOrDefault(u.Id, new()).SelectMany(pair => pair.Value.Select(field => $"{pair.Key}:{u.Bounds.X},{u.Bounds.Y}:{field}"))).Distinct().ToArray() : Array.Empty<string>();
        lock (claimGate)
        {
            if (claims.Any(chestClaims.ContainsKey)) { Unwatch(p); j.State = "failed"; j.Error = "所选原始记录已在其他回退任务中，请等待完成后重新预览"; return Ticket(j); }
            foreach (var key in claims) chestClaims[key] = j.Id;
        }
        void SaveTask(string state, object payload) => store.Task(j.Id, j.World, owner, state, payload, box: p.Domain == "chest");
        void Release() { lock (claimGate) foreach (var key in claims) if (chestClaims.GetValueOrDefault(key) == j.Id) chestClaims.Remove(key); }
        try { Enqueue(() => { try { Guard(j); SaveTask("queued", new { planId, units = list, force }); Schedule(0); } catch (Exception e) { Release(); Unwatch(p); j.Error = e.Message; j.State = j.Cancel ? "cancelled" : "failed"; } }); }
        catch (Exception e) { Release(); Unwatch(p); j.Error = e.Message; j.State = "failed"; }
        void Finish(string state, object result)
        {
            Unwatch(p); j.Result = result;
            try { Enqueue(() => { try { SaveTask(state, new { result, error = j.Error, done = j.Done, total = j.Total }); j.State = state; } finally { Release(); } }); }
            catch (Exception e) { Fault(e); Release(); j.Error = e.Message; j.State = "needs-review"; }
        }
        void Schedule(int index)
        {
            if (index >= list.Count) { Finish("completed", new { applied = j.Done, skipped = p.Units.Count - list.Count, canUndo = j.Done > 0 }); return; }
            var unit = list[index];
            // A durable intent precedes every live-world mutation. No game thread waits for IO.
            Enqueue(() =>
            {
                var changedAgain = false; try { var newer = store.Later(j.World, p.Upper, p.Domain == "chest" ? ChestModel.Expand(unit.Bounds) : unit.Bounds); changedAgain = newer.Any(e => e.Source != "rollback:" + j.Id && (p.Domain == "chest" ? Planning.Overlaps(e, unit.Changes) : Planning.Touches(e, unit.Observed))); if (p.Domain == "chest" && p.OriginalFields.GetValueOrDefault(unit.Id, new()).Any(pair => pair.Value.Any(field => store.Reversed(pair.Key, unit.Bounds.X, unit.Bounds.Y, field)))) changedAgain = true; SaveTask("prepared", new { index, unit, done = j.Done, total = j.Total }); }
                catch (Exception e) { Fault(e); Release(); Unwatch(p); j.Error = e.Message; j.State = "failed"; return; }
                game.Enqueue(() =>
                {
                    try
                    {
                        if (j.Cancel) { Finish("cancelled", new { applied = j.Done, canUndo = j.Done > 0 }); return true; }
                        if (j.World != world || health.Length > 0 || j.AuditRevision != Interlocked.Read(ref faultRevision) || j.Authorize?.Invoke() == false) { j.Error = "世界已切换、审计不可用或操作者权限已失效"; Finish("failed", new { applied = j.Done, canUndo = j.Done > 0 }); return true; }
                        var before = unit.Observed.Select(c => p.Domain == "chest" ? ChestJournal.Read(c.X, c.Y) : WorldState.Read(c.X, c.Y)).ToList();
                        var compared = p.Domain == "chest" ? ChestModel.Project(unit.Changes, c => before.First(b => b.Key == c.Key)).Select(c => c.Before).ToList() : before;
                        if (changedAgain || invalidated.GetValueOrDefault(unit.Id) || compared.Any(c => c.Hash != unit.Observed.First(o => o.Key == c.Key).Hash))
                        {
                            j.Error = "预览后图格又有变化，已停止；请重新预览并选择新冲突"; Finish("conflict", new { bounds = unit.Bounds, current = before, applied = j.Done, canUndo = j.Done > 0 }); return true;
                        }
                        var resource = p.Domain == "chest" ? ChestJournal.Check(unit.Changes) : WorldState.ResourceCheck(unit.Changes); if (resource != null) { j.Error = resource; Finish("conflict", new { bounds = unit.Bounds, applied = j.Done, canUndo = j.Done > 0 }); return true; }
                        var actual = unit.Changes.Select(c => new Change(before.First(b => b.Key == c.Before.Key), Planning.Apply(c, before.First(b => b.Key == c.Before.Key)))).ToList();
                        try
                        {
                            if (p.Domain == "chest") ChestJournal.Apply(actual, false); else WorldState.Apply(actual, false);
                            foreach (var c in actual) if (c.Fields.Any(f => (p.Domain == "chest" ? ChestJournal.Read(c.After.X, c.After.Y) : WorldState.Read(c.After.X, c.After.Y)).Get(f) != c.After.Get(f))) throw new InvalidOperationException("写入后的校验未通过");
                            WorldState.SyncCells(unit.Observed);
                            Invalidate(new(0, j.World, Now, owner, actor ?? owner, "rollback:" + j.Id, -1, actual) { Domain = p.Domain });
                        }
                        catch (Exception e)
                        {
                            try { if (p.Domain == "chest") ChestJournal.Apply(actual, true); else WorldState.Apply(actual, true); WorldState.SyncCells(unit.Observed); } catch (Exception undo) { Fault(undo); }
                            j.Error = e.Message; Finish("failed", new { applied = j.Done, canUndo = j.Done > 0 }); return true;
                        }
                        try { Enqueue(() => { try { var saved = store.Save(new(0, j.World, Now, owner, actor ?? owner, "rollback:" + j.Id, -1, actual) { Domain = p.Domain, Operation = j.Id, Originals = p.Originals.GetValueOrDefault(unit.Id, Array.Empty<long>()), OriginalFields = p.OriginalFields.GetValueOrDefault(unit.Id, new()) }); appliedEdits.Add(saved); j.Done++; j.State = "running"; SaveTask("running", new { index, actual, done = j.Done, total = j.Total }); Schedule(index + 1); } catch (Exception e) { Fault(e); Release(); Unwatch(p); j.Error = e.Message; j.State = "needs-review"; } }); } catch (Exception e) { Fault(e); Release(); Unwatch(p); j.Error = e.Message; j.State = "needs-review"; }
                        return true;
                    }
                    catch (Exception e) { j.Error = e.Message; Finish("failed", new { applied = j.Done, canUndo = j.Done > 0 }); return true; }
                });
            });
        }
        return Ticket(j);
    }
    public object Undo(string owner, string id)
    {
        if (!jobs.TryGetValue(id, out var old) || old.Owner != owner || old.State is "queued" or "running" or "prepared" || !applied.TryGetValue(id, out var edits) || edits.Count == 0) throw new KeyNotFoundException("没有可撤销的已完成操作（重启后须人工检查）");
        var j = Start(owner, "preview");
        Background(j, watermark =>
        {
            // A different retention window may have removed subsequent map rows
            // while this undo was in memory. Reload their structural guards.
            var selected = edits[0].Domain == "chest" ? RefreshChestGuards(j.World, edits) : edits;
            PreparePlan(j, selected, Box.Of(selected.SelectMany(e => e.Changes).Select(c => c.Before)),
                watermark, selected[0].Domain == "chest", false);
        });
        return Ticket(j);
    }
    private List<Edit> RefreshChestGuards(string world, List<Edit> selected)
    {
        var current = selected.Select(e => e.Id).Distinct().Chunk(128).SelectMany(ids => store.ReadEdits(world, ids)).ToDictionary(e => e.Id);
        return selected.Select(e => current.TryGetValue(e.Id, out var stored)
            ? e with { StructuralConflicts = stored.StructuralConflicts }
            : throw new InvalidOperationException("箱子历史已变化，请重新查询")).ToList();
    }
    public object Cancel(string owner, string id)
    {
        if (!jobs.TryGetValue(id, out var j) || j.Owner != owner) throw new KeyNotFoundException();
        void StopJob(Job job) { job.Cancel = true; if (job.Child != null) StopJob(job.Child); if (job.Result is Plan p) CommandDiscardPlan(owner, p.Id); }
        StopJob(j); return new { status = "200", taskId = id };
    }
    public void Dispose()
    {
        lock (enqueueGate) { if (stopped) return; stopped = true; writer.CompleteAdding(); }
        if (!thread.Join(5000))
        {
            Fault(new TimeoutException("History 停止时写入线程未能在 5 秒内排空，请检查磁盘并保留审计库"));
            return;
        }
        if (!readThread.Join(5000)) { TShockAPI.TShock.Log.ConsoleError("[History] 查询线程仍在退出，新的查询和世界操作已停止"); return; }
        if (upgrade != null)
        {
            try { if (upgrade.Wait(3000)) upgrade.Result.Dispose(); }
            catch (AggregateException) { _ = upgrade.Exception; }
        }
        store.Dispose();
    }
}
