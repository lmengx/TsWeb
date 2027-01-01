using Microsoft.Data.Sqlite;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace TsWebHistory;

public sealed partial class HistoryStore : IDisposable
{
    private readonly string connectionString;
    private readonly string databasePath;
    private readonly object writeGate = new();
    private int maxDatabaseSizeMB = 384;
    private long capacityDeleted;
    // The engine supplies the oldest time still needed by live queries/undo.
    internal Func<bool,long>? CapacityCutoff { get; set; }
    public long CapacityDeleted => Interlocked.Read(ref capacityDeleted);
    internal sealed class StoreTransaction : IDisposable
    {
        private readonly SqliteConnection db;
        public SqliteTransaction Transaction { get; }
        public StoreTransaction(SqliteConnection db) { this.db = db; Transaction = db.BeginTransaction(); }
        public void Commit() => Transaction.Commit();
        public void Dispose()
        {
            // SQLite may already have rolled back the entire transaction. Only
            // suppress the provider's redundant rollback error in that state.
            var ended = SQLitePCL.raw.sqlite3_get_autocommit(db.Handle) != 0;
            try { Transaction.Dispose(); }
            catch (SqliteException e) when (ended && e.SqliteErrorCode == 1 && e.Message.Contains("no transaction is active", StringComparison.Ordinal)) { }
        }
    }
    public void ProbeWrite()
    {
        lock (writeGate)
        {
            MaintainCapacity(); MaintainCapacity(box: true);
            using var db = Open(); using var tx = new StoreTransaction(db);
            using var sql = db.CreateCommand(); sql.Transaction = tx.Transaction;
            sql.CommandText = "INSERT INTO main.settings(key,value) VALUES('lastWriteProbe',$time) ON CONFLICT(key) DO UPDATE SET value=excluded.value; INSERT INTO chest.settings(key,value) VALUES('lastWriteProbe',$time) ON CONFLICT(key) DO UPDATE SET value=excluded.value";
            sql.Parameters.AddWithValue("$time", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            sql.ExecuteNonQuery(); tx.Commit();
        }
    }
    public int MaxDatabaseSizeMB => Volatile.Read(ref maxDatabaseSizeMB);
    public void SetStorageSettings(int days, int? sizeMB = null, int? chestDays = null, int? chestMB = null)
    {
        if (days is < 1 or > 3650 || chestDays is < 1 or > 3650) throw new ArgumentException("自动清除时间须为 1 至 3650 天的整数");
        if (sizeMB is < 1 or > 1048576 || chestMB is < 1 or > 1048576) throw new ArgumentException("数据库上限须为 1 至 1048576 MB 的整数");
        lock (writeGate)
        {
            using var db = Open(); using var tx = new StoreTransaction(db); using var sql = db.CreateCommand(); sql.Transaction = tx.Transaction;
            if (chestMB.HasValue && chestMB < ChestLimit)
            {
                var baseline = Scalar(sql,"SELECT COALESCE(SUM(length(payload)),0) FROM chest.chest_heads");
                if (baseline + 96 * 1024 > chestMB.Value * 1048576L)
                    throw new ArgumentException("箱子上限不足以保存已有基线和索引，请提高上限");
            }
            sql.CommandText = "UPDATE chest.settings SET value=$cd WHERE key='retentionDays'; UPDATE chest.settings SET value=$cm WHERE key='maxDatabaseSizeMB'; UPDATE main.settings SET value=$d WHERE key='retentionDays'; UPDATE settings SET value=$m WHERE key='maxDatabaseSizeMB';";
            sql.Parameters.AddWithValue("$cd", chestDays ?? ChestDays); sql.Parameters.AddWithValue("$cm", chestMB ?? ChestLimit);
            sql.Parameters.AddWithValue("$d", days); sql.Parameters.AddWithValue("$m", sizeMB ?? MaxDatabaseSizeMB); sql.ExecuteNonQuery(); tx.Commit();
            if (chestDays.HasValue) ChestDays = chestDays.Value;
            if (chestMB.HasValue) Volatile.Write(ref chestLimit, chestMB.Value);
            if (sizeMB.HasValue) Volatile.Write(ref maxDatabaseSizeMB, sizeMB.Value);
        }
    }
    public sealed record StorageSize(long DatabaseBytes, long UsedBytes, long MaxDatabaseBytes, long? OldestTime, long JournalBytes, long RecentPayloadBytes);
    public StorageSize Size(bool box = false)
    {
        using var db = Open(); using var sql = db.CreateCommand();
        long Pragma(string name) { sql.CommandText = $"PRAGMA {Schema(box)}." + name; return Convert.ToInt64(sql.ExecuteScalar()); }
        var pageSize = Pragma("page_size"); var pages = Pragma("page_count"); var free = Pragma("freelist_count");
        var path = box ? chestPath : databasePath;
        sql.CommandText = $"SELECT time FROM {Schema(box)}.events ORDER BY time LIMIT 1";
        var oldest = sql.ExecuteScalar() as long?;
        var journal = new FileInfo(path + "-journal");
        var day = DateTimeOffset.UtcNow.ToUnixTimeSeconds() / 86400;
        var recent = Scalar(sql, $"SELECT COALESCE(SUM(bytes),0) FROM {Schema(box)}.traffic WHERE day BETWEEN {day - 6} AND {day}");
        return new(Math.Max(pages * pageSize, new FileInfo(box ? chestPath : databasePath).Length), (pages - free) * pageSize, (long)(box ? ChestLimit : MaxDatabaseSizeMB) * 1048576, oldest, journal.Exists ? journal.Length : 0, recent);
    }
    public void TrimTaskDetails(long cutoff, bool box)
    {
        using var db = Open(); using var sql = db.CreateCommand();
        sql.CommandText = $$"""
            UPDATE {{Schema(box)}}.tasks SET payload='{"archived":true}' WHERE id IN (
                SELECT id FROM {{Schema(box)}}.tasks WHERE updated<$cutoff AND state IN ('completed','cancelled','failed')
                AND length(payload)>64 LIMIT 100
            )
            """;
        sql.Parameters.AddWithValue("$cutoff",cutoff); sql.ExecuteNonQuery();
    }
    public int MaintainCapacity(bool force = false, bool box = false)
    {
        lock (writeGate)
        {
            var size = Size(box);
            if (!force && size.DatabaseBytes <= size.MaxDatabaseBytes && size.UsedBytes < size.MaxDatabaseBytes * 85 / 100) return 0;
            var cutoff = CapacityCutoff?.Invoke(box) ?? long.MaxValue;
            var deleted = 0;
            while (size.UsedBytes > size.MaxDatabaseBytes * 7 / 10 || force)
            {
                var count = PurgeExpired(cutoff, (int)Math.Clamp(size.MaxDatabaseBytes / 1048576 * 8, 1, 500), box: box);
                if (count == 0) break;
                deleted += count;
                if (box) Interlocked.Add(ref chestDeleted, count); else Interlocked.Add(ref capacityDeleted, count);
                force = false; size = Size(box);
            }
            Vacuum(box, size.DatabaseBytes > size.MaxDatabaseBytes);
            if (Size(box).DatabaseBytes > size.MaxDatabaseBytes)
                throw new CapacityException($"History {(box ? "箱子" : "地图")}库超过上限，受保护记录或待复核任务阻止收缩", box);
            return deleted;
        }
    }
    public void Vacuum(bool box, bool full = false)
    {
        using var db = Open(); using var sql = db.CreateCommand();
        Exec(sql, $"PRAGMA {Schema(box)}.incremental_vacuum({(full ? 0 : 256)})");
    }
    internal sealed class CapacityException(string message, bool chest, Exception? inner = null) : InvalidOperationException(message, inner) { public bool Chest => chest; }
    private const string HighWater = "SELECT COALESCE(MAX(seq),0) FROM (SELECT seq FROM main.sqlite_sequence WHERE name='events' UNION ALL SELECT seq FROM chest.sqlite_sequence WHERE name='events') WHERE seq IS NOT NULL";
    public Edit Save(Edit edit) => SaveBatch(new[] { edit })[0];
    public Edit[] SaveBatch(IReadOnlyList<Edit> edits)
    {
        if (edits.Count == 0) return Array.Empty<Edit>();
        if (edits.Any(e => e.Domain is not ("map" or "chest"))) throw new ArgumentException("未知历史类型");
        var payloads = edits.Select(SerializePayload).ToArray();
        var heads = edits.Select(e => e.Domain == "chest" ? e.Changes.Select(c => HistoryCodec.EncodeHead(c.After)).ToArray() : null).ToArray();
        lock (writeGate)
        {
            var domains = edits.Select(e => e.Domain == "chest").Distinct().ToArray();
            foreach (var box in domains)
            {
                var limit = (long)(box ? ChestLimit : MaxDatabaseSizeMB) * 1048576;
                if (payloads.Where((_,i) => (edits[i].Domain == "chest") == box).Sum(p => p.LongLength) >= limit ||
                    box && heads.Any(group => group != null && group.Any(data => data.LongLength >= limit)))
                    throw new CapacityException("History 单批审计数据超过数据库容量上限，已拒绝写入且未清理旧记录；请提高上限", box);
            }
            foreach (var box in domains) MaintainCapacity(box: box);
            bool? writing = null;
            var retried = new HashSet<bool>();
            while (true)
            {
                try
                {
                    using var db = Open(); using var tx = new StoreTransaction(db); using var sql = db.CreateCommand(); sql.Transaction = tx.Transaction;
                    // AUTOINCREMENT preserves both high watermarks across purges and resets.
                    var id = Scalar(sql,HighWater);
                    var saved = new Edit[edits.Count];
                    for (int i = 0; i < edits.Count; i++)
                    {
                        writing = edits[i].Domain == "chest";
                        saved[i] = Save(sql, edits[i], payloads[i], checked(++id), heads: heads[i]);
                    }
                    var day = DateTimeOffset.UtcNow.ToUnixTimeSeconds() / 86400;
                    foreach (var box in domains)
                    {
                        writing = box;
                        var bytes = payloads.Where((_,i) => (edits[i].Domain == "chest") == box).Sum(p => p.LongLength);
                        Exec(sql, $"""
                            INSERT INTO {Schema(box)}.traffic VALUES({day},{bytes}) ON CONFLICT(day) DO UPDATE SET bytes=bytes+excluded.bytes;
                            DELETE FROM {Schema(box)}.traffic WHERE day<{day-6};
                            """);
                    }
                    writing = null;
                    tx.Commit(); return saved;
                }
                catch (SqliteException error) when (error.SqliteErrorCode == 13)
                {
                    // SQLITE_FULL can also mean that the drive is out of space.
                    // Do not repeatedly evict unrelated records in that case.
                    if (!writing.HasValue) throw;
                    if (!retried.Add(writing.Value) || !NearLimit(writing.Value) ||
                        MaintainCapacity(force: true, box: writing.Value) == 0)
                        throw new CapacityException("History 数据库容量已满，无法安全清理足够空间，审计写入失败；请处理待复核任务或提高上限", writing.Value, error);
                }
            }
        }
    }
    private bool NearLimit(bool box)
    {
        var size = Size(box);
        return size.UsedBytes >= size.MaxDatabaseBytes * 7 / 10;
    }
    private static byte[] SerializePayload(Edit edit)
    {
        var payload = edit.Domain != "chest" ? edit : edit with { Changes = edit.Changes.Select(c =>
        {
            var slots = c.Fields.Where(ChestModel.IsSlot).ToHashSet();
            Cell Compact(Cell cell) => new(cell.X, cell.Y, new(cell.Fields.Where(p => !ChestModel.IsSlot(p.Key) || slots.Contains(p.Key)).ToDictionary(p => p.Key, p => p.Value), StringComparer.Ordinal));
            return new Change(Compact(c.Before), Compact(c.After));
        }).ToList() };
        return HistoryCodec.Encode(payload);
    }
    private static Edit Save(SqliteCommand sql, Edit edit, byte[] payload, long id, bool importing = false, byte[][]? heads = null)
    {
        sql.Parameters.Clear();
        var b = edit.Bounds;
        var box = edit.Domain == "chest";
        sql.CommandText = $"INSERT INTO {Schema(box)}.events VALUES($id,$w,$t,$a,$p,$s,$n,$x,$y,$r,$b,$json,$domain,$action,$count,$refs)";
        sql.Parameters.AddWithValue("$id", id); sql.Parameters.AddWithValue("$domain", edit.Domain);
        sql.Parameters.AddWithValue("$action", edit.Action); sql.Parameters.AddWithValue("$count", edit.Changes.Count);
        sql.Parameters.AddWithValue("$refs", JsonConvert.SerializeObject(edit.Originals));
        foreach (var (k, v) in new (string, object)[] { ("w", edit.World), ("t", edit.Time), ("a", edit.Account), ("p", edit.Player), ("s", edit.Source), ("n", edit.Packet), ("x", b.X), ("y", b.Y), ("r", b.X + b.Width), ("b", b.Y + b.Height), ("json", payload) }) sql.Parameters.AddWithValue("$" + k, v);
        sql.ExecuteNonQuery();
        foreach (var c in edit.Changes)
        {
            sql.Parameters.Clear();
            if (box)
            {
                sql.CommandText = "INSERT INTO chest.chest_coords(event,x,y,container,width) VALUES($e,$x,$y,$c,$width)";
                sql.Parameters.AddWithValue("$e", id); sql.Parameters.AddWithValue("$x", c.Before.X); sql.Parameters.AddWithValue("$y", c.Before.Y);
                sql.Parameters.AddWithValue("$width", ChestModel.Width(c));
                sql.Parameters.AddWithValue("$c", (c.After.Get("exists") == "1" ? c.After : c.Before).Get("container")); sql.ExecuteNonQuery();
                continue;
            }
            sql.CommandText = "INSERT INTO cells VALUES($e,$x,$y,$bt,$at,$bs,$as,$bw,$aw,$struct)";
            sql.Parameters.AddWithValue("$struct", c.Fields.Any(k => k is "active" or "type" or "frameX" or "frameY" or "chest"));
            foreach (var (k, v) in new (string, object)[] { ("e", id), ("x", c.Before.X), ("y", c.Before.Y), ("bt", c.Before.Int("active") == 1 ? c.Before.Int("type") : -1), ("at", c.After.Int("active") == 1 ? c.After.Int("type") : -1), ("bs", c.Before.Int("style")), ("as", c.After.Int("style")), ("bw", c.Before.Int("wall")), ("aw", c.After.Int("wall")) }) sql.Parameters.AddWithValue("$" + k, v);
            sql.ExecuteNonQuery();
        }
        if (edit.Domain == "chest")
        {
            int head = 0;
            foreach (var c in edit.Changes)
            {
                if (!importing)
                {
                    sql.Parameters.Clear(); sql.CommandText = "INSERT INTO chest_heads VALUES($w,$x,$y,$p) ON CONFLICT(world,x,y) DO UPDATE SET payload=excluded.payload WHERE payload<>excluded.payload";
                    sql.Parameters.AddWithValue("$w", edit.World); sql.Parameters.AddWithValue("$x", c.After.X); sql.Parameters.AddWithValue("$y", c.After.Y); sql.Parameters.AddWithValue("$p", heads![head++]); sql.ExecuteNonQuery();
                }
                foreach (var side in new[] { "before", "after" }) foreach (var item in ChestModel.Items(c, side))
                {
                    sql.Parameters.Clear(); sql.CommandText = "INSERT OR IGNORE INTO chest_items VALUES($e,$i,$s)"; sql.Parameters.AddWithValue("$e", id); sql.Parameters.AddWithValue("$i", item); sql.Parameters.AddWithValue("$s", side); sql.ExecuteNonQuery();
                }
            }
            if (importing) return edit;
            var ancestry = new Queue<(long Id, string[] Fields, bool Reversed, bool Root)>();
            var changedFields = edit.Changes.SelectMany(c => c.Fields).Distinct().ToArray();
            foreach (var original in edit.Originals) ancestry.Enqueue((original, edit.OriginalFields.GetValueOrDefault(original, changedFields), true, true));
            var visited = new HashSet<(long, string)>();
            while (ancestry.TryDequeue(out var entry))
            {
                sql.Parameters.Clear(); sql.CommandText = $"SELECT {Columns} FROM chest.events e WHERE id=$e"; sql.Parameters.AddWithValue("$e", entry.Id);
                Edit previous; long budget = long.MaxValue;
                using (var rows = sql.ExecuteReader())
                {
                    if (!rows.Read()) throw new InvalidDataException("箱子回档缺少原事件");
                    previous = DecodeRow(rows, ref budget);
                }
                var allowed = previous.Changes.Where(c => c.Before.X == b.X && c.Before.Y == b.Y).SelectMany(c => c.Fields).ToHashSet();
                // A forced no-op can still reverse original fields recorded in the audit scope.
                allowed.UnionWith(previous.OriginalFields.Values.SelectMany(f => f));
                var fields = entry.Fields.Where(f => allowed.Contains(f) && visited.Add((entry.Id, f))).ToArray();
                foreach (var field in fields)
                {
                    sql.Parameters.Clear();
                    sql.CommandText = entry.Reversed ? "INSERT INTO chest_field_reversed VALUES($e,$x,$y,$f,$t)" + (entry.Root ? "" : " ON CONFLICT(original,x,y,field) DO UPDATE SET task=excluded.task") : "DELETE FROM chest_field_reversed WHERE original=$e AND x=$x AND y=$y AND field=$f";
                    sql.Parameters.AddWithValue("$e", entry.Id); sql.Parameters.AddWithValue("$x", b.X); sql.Parameters.AddWithValue("$y", b.Y); sql.Parameters.AddWithValue("$f", field); if (entry.Reversed) sql.Parameters.AddWithValue("$t", edit.Source); sql.ExecuteNonQuery();
                }
                foreach (var original in previous.Originals)
                    ancestry.Enqueue((original, fields.Intersect(previous.OriginalFields.GetValueOrDefault(original, fields)).ToArray(), !entry.Reversed, false));
            }
        }
        return edit with { Id = id };
    }
    public int RetentionDays
    {
        get { using var db = Open(); using var sql = db.CreateCommand(); sql.CommandText = "SELECT value FROM settings WHERE key='retentionDays'"; return Convert.ToInt32(sql.ExecuteScalar()); }
        set
        {
            if (value is < 1 or > 3650) throw new ArgumentException("自动清除时间须为 1 至 3650 天的整数");
            SetStorageSettings(value);
        }
    }
    // Keep the coordinate lookup before the world check. Otherwise SQLite can
    // scan every chest event in the world for each expiring structural tile.
    internal const string MarkChestConflicts = """
        UPDATE chest.chest_coords SET blocked=1 WHERE (event,x,y) IN (
          SELECT q.event,q.x,q.y FROM expired d
          CROSS JOIN main.cells c ON c.event=d.id AND c.structural=1
          CROSS JOIN main.events m ON m.id=d.id
          CROSS JOIN chest.chest_coords q INDEXED BY chest_coords_xy ON q.x BETWEEN c.x-2 AND c.x AND c.x<q.x+q.width AND q.y BETWEEN c.y-1 AND c.y AND q.event<m.id
          CROSS JOIN chest.events h ON h.id=q.event AND h.world=m.world
        );
        """;

    // -1 means maintenance yielded without committing any deletions.
    public int PurgeExpired(long cutoff, int batchSize = 500, Func<bool>? shouldYield = null, bool? box = null)
    {
        if (batchSize is < 1 or > 500) throw new ArgumentOutOfRangeException(nameof(batchSize));
        lock (writeGate)
        {
            if (shouldYield?.Invoke() == true) return -1;
            using var db = Open();
            if (shouldYield != null) db.DefaultTimeout = 1;
            try
            {
                using var tx = new StoreTransaction(db); using var sql = db.CreateCommand(); sql.Transaction = tx.Transaction;
                if (shouldYield != null) SQLitePCL.raw.sqlite3_progress_handler(db.Handle, 1000, _ => shouldYield() ? 1 : 0, null);
                try
                {
                    var journal = box == null ? Both : Schema(box.Value) + ".events";
                    sql.CommandText = $"SELECT EXISTS(SELECT 1 FROM {journal} WHERE time<$cutoff LIMIT 1)";
                    sql.Parameters.AddWithValue("$cutoff", cutoff);
                    if ((long)sql.ExecuteScalar()! == 0) return 0;
                    sql.CommandText = $"""
                        CREATE TEMP TABLE expired(id INTEGER PRIMARY KEY);
                        WITH kept(id) AS (SELECT CAST(j.value AS INTEGER) FROM {journal} e,json_each(e.originals) j WHERE e.originals<>'[]')
                        INSERT INTO expired SELECT id FROM {journal} WHERE time < $cutoff AND id NOT IN (SELECT id FROM kept)
                            AND world NOT IN (SELECT world FROM {BothTasks} WHERE state IN ('queued','running','prepared','needs-review'))
                            ORDER BY time,id LIMIT $batch;
                        """;
                    sql.Parameters.AddWithValue("$batch", batchSize); sql.ExecuteNonQuery();
                    var count = (int)Scalar(sql,"SELECT COUNT(*) FROM expired");
                    // Persist the structural conflict before dropping its map evidence.
                    // A container occupies the anchor and the adjacent tiles (including
                    // three-wide dressers). No unbounded second map journal is needed.
                    if (count > 0 && box != true) Exec(sql, MarkChestConflicts + """
                        DELETE FROM main.cells WHERE event IN (SELECT id FROM expired);
                        DELETE FROM main.events WHERE id IN (SELECT id FROM expired);
                        """);
                    if (count > 0 && box != false) Exec(sql, """
                        DELETE FROM chest.chest_items WHERE event IN (SELECT id FROM expired);
                        DELETE FROM chest.chest_coords WHERE event IN (SELECT id FROM expired);
                        DELETE FROM chest.chest_reversed WHERE original IN (SELECT id FROM expired);
                        DELETE FROM chest.chest_field_reversed WHERE original IN (SELECT id FROM expired);
                        DELETE FROM chest.events WHERE id IN (SELECT id FROM expired);
                        """);
                    tx.Commit(); return count;

                }
                finally { if (shouldYield != null) SQLitePCL.raw.sqlite3_progress_handler(db.Handle, 0, null, null); }
            }
            catch (SqliteException e) when (shouldYield != null && e.SqliteErrorCode is 5 or 6 or 9) { return -1; }
        }
    }
    public long ClearHistory()
    {
        lock (writeGate)
        {
            using var db = Open(); using var tx = new StoreTransaction(db);
            using var sql = db.CreateCommand(); sql.Transaction = tx.Transaction;
            sql.CommandText =  $"SELECT COUNT(*) FROM {BothTasks} WHERE state IN ('queued','running','prepared','needs-review')";
            if (Convert.ToInt64(sql.ExecuteScalar()) != 0) throw new InvalidOperationException("存在未完成或待复核的回退任务，不能清空其审计证据");
            sql.CommandText = "SELECT (SELECT COUNT(*) FROM main.events)+(SELECT COUNT(*) FROM chest.events)"; var count = Convert.ToInt64(sql.ExecuteScalar());
            sql.CommandText = "DELETE FROM cells; DELETE FROM chest.chest_coords; DELETE FROM chest.events; DELETE FROM chest_items; DELETE FROM chest_reversed; DELETE FROM chest_field_reversed; DELETE FROM events; DELETE FROM main.tasks; DELETE FROM chest.tasks;";
            sql.ExecuteNonQuery(); tx.Commit(); return count;
        }
    }
    public long Upper(string world)
    {
        // This runs on the FIFO write barrier. Seek the two tails separately:
        // MAX over the UNION ALL view would enumerate the entire journal.
        using var db = Open(); using var sql = db.CreateCommand();
        sql.CommandText = """
            SELECT MAX(
              COALESCE((SELECT id FROM main.events WHERE world=$w ORDER BY id DESC LIMIT 1),0),
              COALESCE((SELECT id FROM chest.events WHERE world=$w ORDER BY id DESC LIMIT 1),0))
            """;
        sql.Parameters.AddWithValue("$w", world);
        return (long)sql.ExecuteScalar()!;
    }
    private SqliteCommand Select(SqliteConnection db, Filter f, long upper, int limit, long cursor = 0, string projection = Columns, bool recent = false, (long Time, long Id)? before = null)
    {
        var sql = db.CreateCommand();
        var journal = f.Domain switch { "map" => "main.events", "chest" => "chest.events", "all" => Both, _ => throw new ArgumentException("未知历史类型") };
        sql.CommandText = "SELECT " + projection + " FROM " + journal + " e WHERE world=$w AND time>=$from AND time<$to AND e.id<=$upper AND e.id>$cursor AND ($a='' OR account=$a)";
        foreach (var (k, v) in new (string, object)[] { ("w", f.World), ("from", f.From), ("to", f.To), ("upper", upper), ("cursor", cursor), ("a", f.Account) }) sql.Parameters.AddWithValue("$" + k, v);
        if (before is { } seek)
        {
            sql.CommandText += " AND (e.time,e.id)<($timeCursor,$idCursor)";
            sql.Parameters.AddWithValue("$timeCursor", seek.Time);
            sql.Parameters.AddWithValue("$idCursor", seek.Id);
        }
        if (f.IgnoreWorld) sql.CommandText += " AND e.source<>'world'";
        if (f.Items.Length > 0)
        {
            var names = f.Items.Select((item, i) => { var key = "$item" + i; sql.Parameters.AddWithValue(key, item); return key; }).ToArray();
            sql.CommandText += " AND " + (f.ItemMode == "exclude" ? "NOT " : "") + "EXISTS(SELECT 1 FROM chest_items ci WHERE ci.event=e.id AND ci.item IN (" + string.Join(",", names) + ")" + (f.Match == "either" ? "" : " AND ci.side=$side") + ")";
            if (f.Match != "either") sql.Parameters.AddWithValue("$side", f.Match);
        }
        if (f.Accounts.Length > 0)
        {
            var names = f.Accounts.Select((a, i) => { var key = "$account" + i; sql.Parameters.AddWithValue(key, a); return key; });
            sql.CommandText += " AND account " + (f.AccountMode == "exclude" ? "NOT IN" : "IN") + " (" + string.Join(",", names) + ")";
        }
        if (f.Blocks.Length > 0)
        {
            var sides = f.Match == "before" ? new[] { "before" } : f.Match == "after" ? new[] { "after" } : new[] { "before", "after" };
            var terms = f.Blocks.SelectMany((b, i) => sides.Select(s => {
                var parts = new List<string>();
                foreach (var (name, value) in new (string, int?)[] { ("Tile", b.Tile), ("Style", b.Style), ("Wall", b.Wall) }) if (value.HasValue) {
                    var key = "$block" + i + name; if (!sql.Parameters.Contains(key)) sql.Parameters.AddWithValue(key, value.Value);
                    parts.Add(s + name + "=" + key);
                }
                return "(" + string.Join(" AND ", parts) + ")";
            }));
            sql.CommandText += " AND " + (f.BlockMode == "exclude" ? "NOT " : "") + "EXISTS(SELECT 1 FROM cells c WHERE c.event=e.id AND (" + string.Join(" OR ", terms) + "))";
        }
        if (f.Bounds is { } b) { sql.CommandText += " AND x<$r AND r>$x AND y<$b AND b>$y"; sql.Parameters.AddWithValue("$x", b.X); sql.Parameters.AddWithValue("$y", b.Y); sql.Parameters.AddWithValue("$r", b.X + b.Width); sql.Parameters.AddWithValue("$b", b.Y + b.Height); }
        if (f.Tile.HasValue || f.Wall.HasValue || f.Style.HasValue)
        {
            var sides = f.Match == "before" ? new[] { "before" } : f.Match == "after" ? new[] { "after" } : new[] { "before", "after" };
            var predicates = sides.Select(s => "(" + string.Join(" AND ", new[] { f.Tile.HasValue ? s + "Tile=$tile" : null, f.Style.HasValue ? s + "Style=$style" : null, f.Wall.HasValue ? s + "Wall=$wall" : null }.Where(s => s != null)) + ")");
            sql.CommandText += " AND EXISTS(SELECT 1 FROM cells c WHERE c.event=e.id AND (" + string.Join(" OR ", predicates) + "))";
            if (f.Tile.HasValue) sql.Parameters.AddWithValue("$tile", f.Tile.Value); if (f.Style.HasValue) sql.Parameters.AddWithValue("$style", f.Style.Value); if (f.Wall.HasValue) sql.Parameters.AddWithValue("$wall", f.Wall.Value);
        }
        if (f.Actions.Length > 0)
        {
            var names = f.Actions.Select((action, i) => { var key = "$action" + i; sql.Parameters.AddWithValue(key, action); return key; }).ToArray();
            sql.CommandText += " AND (e.action " + (f.ActionMode == "exclude" ? "NOT IN" : "IN") + " (" + string.Join(",", names) + "))";
        }
        sql.CommandText += (recent ? " ORDER BY e.time DESC,e.id DESC" : " ORDER BY e.id") + " LIMIT $limit"; sql.Parameters.AddWithValue("$limit", limit);
        return sql;
    }
    public List<Edit> Query(Filter f, long upper, int limit = 10001, long cursor = 0)
    {
        using var db = Open(); using var sql = Select(db, f, upper, limit, cursor);
        using var reader = sql.ExecuteReader(); var result = new List<Edit>(); long budget = 64 * 1024 * 1024;
        while (reader.Read()) result.Add(DecodeRow(reader, ref budget));
        return result;
    }
    // No payloads or per-row heap objects in a snapshot. The four coordinates are
    // half-open, so the common one-tile edit needs no secondary lookup.
    public readonly record struct MapEntry(long Id, ushort X, ushort Y, ushort Right, ushort Bottom)
    {
        public bool Single => Right == X + 1 && Bottom == Y + 1;
        public bool Intersects(Box b) => X < b.X + b.Width && Right > b.X && Y < b.Y + b.Height && Bottom > b.Y;
    }

    // Aggregate the exact hit set without inflating compressed edits. Count a
    // tile and its wall removed together once. A replacement is not a removal.
    internal object[] AreaActors(List<MapEntry> matches, Box area, Action guard)
    {
        var actors = new Dictionary<(string account, string guest), (string name,long records,long removed,long built,long replaced,long last)>();
        using var db = Open();
        using var sql = db.CreateCommand();
        sql.CommandText = """
            SELECT e.account, e.player, e.id, e.time,
              SUM((c.beforeTile>=0 AND c.afterTile<0) OR (c.beforeWall>0 AND c.afterWall=0)),
              SUM((c.beforeTile<0 AND c.afterTile>=0) OR (c.beforeWall=0 AND c.afterWall>0)),
              SUM((c.beforeTile>=0 AND c.afterTile>=0 AND (c.beforeTile<>c.afterTile OR c.beforeStyle<>c.afterStyle))
               OR (c.beforeWall>0 AND c.afterWall>0 AND c.beforeWall<>c.afterWall))
            FROM json_each($ids) j CROSS JOIN main.events e ON e.id=j.value
            CROSS JOIN main.cells c ON c.event=e.id
            WHERE e.source='player' AND c.x>=$x AND c.x<$r AND c.y>=$y AND c.y<$b
            GROUP BY e.id
            """;
        sql.Parameters.AddWithValue("$x",area.X); sql.Parameters.AddWithValue("$r",area.X+area.Width);
        sql.Parameters.AddWithValue("$y",area.Y); sql.Parameters.AddWithValue("$b",area.Y+area.Height);
        var ids = sql.Parameters.Add("$ids",SqliteType.Text);
        foreach (var batch in matches.Chunk(512))
        {
            guard();
            ids.Value = System.Text.Json.JsonSerializer.Serialize(batch.Select(e => e.Id));
            using var r = sql.ExecuteReader();
            while (r.Read())
            {
                string account = r.GetString(0), name = r.GetString(1);
                var key = (account, long.TryParse(account, out var id) && id>0 ? "" : name);
                var a = actors.GetValueOrDefault(key);
                long time = r.GetInt64(3);
                actors[key] = (time>=a.last ? name : a.name,a.records+1,a.removed+r.GetInt64(4),
                    a.built+r.GetInt64(5),a.replaced+r.GetInt64(6),Math.Max(time,a.last));
            }
        }
        return actors.OrderByDescending(pair => pair.Value.removed).ThenByDescending(pair => pair.Value.last)
            .Select(p => new { p.Key.account, player=p.Value.name, p.Value.records, p.Value.removed,
                p.Value.built, p.Value.replaced, p.Value.last }).ToArray();
    }

    internal void LocateHistory(Filter f, long upper, Action<int,int> visit, Action guard)
    {
        var block = f.Blocks.Single();
        using var db = Open();
        // Bound reader lock time even for an absent material. Keep a cursor
        // over events, and return just the matching cells of multi-tile edits.
        const int limit = 2048;
        var predicate = block.Wall.HasValue ? "beforeWall=$value OR afterWall=$value" :
            "(beforeTile=$value AND ($style<0 OR beforeStyle=$style)) OR (afterTile=$value AND ($style<0 OR afterStyle=$style))";
        (long Time,long Id)? cursor = null;
        var period = new Filter(f.World, "", f.From, f.To);
        while (true)
        {
            guard();
            using var sql = Select(db, period, upper, limit, projection:"e.time,e.id", recent:true, before:cursor);
            sql.CommandText = $"""
                WITH batch AS MATERIALIZED ({sql.CommandText})
                SELECT b.time,b.id,c.x,c.y FROM batch b
                LEFT JOIN main.cells c ON c.event=b.id AND ({predicate})
                ORDER BY b.time DESC,b.id DESC
                """;
            sql.Parameters.AddWithValue("$value",block.Wall ?? block.Tile!.Value);
            if (!block.Wall.HasValue) sql.Parameters.AddWithValue("$style",block.Style ?? -1);
            using var r = sql.ExecuteReader();
            int count=0;
            while (r.Read())
            {
                long id = r.GetInt64(1);
                if (cursor?.Id != id) { cursor=(r.GetInt64(0),id); count++; }
                if (!r.IsDBNull(2)) visit(r.GetInt32(2),r.GetInt32(3));
            }
            if (count<limit) return;
        }
    }

    public List<MapEntry> MapIndex(Filter f, long upper, Action? guard = null)
    {
        const int batch = 2048;
        using var db = Open();
        var result = new List<MapEntry>();
        (long Time, long Id)? cursor = null;
        // Release SQLite's shared lock between batches. OFFSET would repeatedly
        // rescan the earlier pages and keep the writer waiting on a busy world.
        while (true)
        {
            guard?.Invoke();
            using var sql = Select(db, f, upper, batch, projection: "e.id,e.time,e.x,e.y,e.r,e.b", recent: true, before: cursor);
            using var reader = sql.ExecuteReader();
            int n = 0;
            while (reader.Read())
            {
                long id = reader.GetInt64(0);
                cursor = (reader.GetInt64(1), id);
                result.Add(new(id, checked((ushort)reader.GetInt32(2)), checked((ushort)reader.GetInt32(3)),
                    checked((ushort)reader.GetInt32(4)), checked((ushort)reader.GetInt32(5))));
                n++;
            }
            if (n < batch) break;
        }
        result.TrimExcess();
        return result;
    }

    // The cells primary key covers (event,x,y). Only multi-tile events require
    // these reads. A bounding rectangle can contain large unedited holes.
    public List<MapEntry> MatchMap(List<MapEntry> index, Box? area, Action<int,int>? visit = null,
        Action? guard = null, int limit = int.MaxValue)
    {
        var matches = area == null ? index : new List<MapEntry>();
        using var db = Open();
        using var sql = db.CreateCommand();
        // Batch exact lookups, retaining the original ordinal even when
        // SQLite returns cells in coordinate order. No per-event SQL calls.
        sql.CommandText = """
            SELECT j.key, c.x, c.y FROM json_each($ids) AS j
            LEFT JOIN main.cells AS c ON c.event=j.value
            """;
        var ids = sql.Parameters.Add("$ids", SqliteType.Text);
        const int batch = 512;
        var multi = new List<long>(batch);
        var hits = new bool[batch];
        for (int start = 0; start < index.Count; start += batch)
        {
            guard?.Invoke();
            int end = Math.Min(index.Count, start + batch);
            multi.Clear();
            for (int i = start; i < end; i++)
            {
                var e = index[i];
                if (area != null && !e.Intersects(area)) continue;
                if (e.Single) visit?.Invoke(e.X, e.Y);
                else multi.Add(e.Id);
            }
            if (multi.Count != 0)
            {
                Array.Clear(hits, 0, multi.Count);
                ids.Value = System.Text.Json.JsonSerializer.Serialize(multi);
                using var rows = sql.ExecuteReader();
                while (rows.Read())
                {
                    if (rows.IsDBNull(1)) throw new InvalidDataException("图格索引缺失，请重新查询并检查数据库");
                    int x = rows.GetInt32(1), y = rows.GetInt32(2);
                    if (area != null && !area.Contains(x, y)) continue;
                    hits[rows.GetInt32(0)] = true;
                    visit?.Invoke(x, y);
                }
            }
            if (area == null) continue;
            int ordinal = 0;
            for (int i = start; i < end; i++)
            {
                var e = index[i];
                if (!e.Intersects(area) || (!e.Single && !hits[ordinal++])) continue;
                matches.Add(e);
                if (matches.Count == limit) return matches;
            }
        }
        if (matches.Count == index.Count) return index;
        matches.TrimExcess();
        return matches;
    }

    // Keep only grouping metadata in a query snapshot. Slot payloads are read for the requested page.
    internal List<ChestDay> ChestIndex(Filter f, long upper)
    {
        using var db = Open();
        using var sql = Select(db, f, upper, int.MaxValue, projection: "e.id,e.time,e.account,e.player,(SELECT json_group_array(json_object('x',c.x,'y',c.y,'container',c.container)) FROM chest.chest_coords c WHERE c.event=e.id)", recent: true);
        using var reader = sql.ExecuteReader(); var rows = new List<Edit>();
        while (reader.Read())
        {
            var changes = JArray.Parse(reader.GetString(4)).Select(c => {
                var cell = new Cell(c.Value<int>("x"), c.Value<int>("y"), new() { ["exists"] = "1", ["container"] = c.Value<string>("container") ?? "0" });
                return new Change(cell, cell);
            }).ToList();
            rows.Add(new(reader.GetInt64(0), f.World, reader.GetInt64(1), reader.GetString(2), reader.GetString(3), "", 0, changes) { Domain = "chest" });
        }
        return ChestDay.Build(rows).SelectMany(g => g.Pages()).OrderByDescending(g => g.Entries[^1].Edit.Time).ThenBy(g => g.Id, StringComparer.Ordinal).ToList();
    }
    public List<Edit> ReadEdits(string world, IEnumerable<long> eventIds, bool mapOnly = false)
    {
        var ids = eventIds.Distinct().ToArray(); if (ids.Length == 0) return new();
        if (ids.Length > 512) throw new ArgumentException("一次最多读取 512 条编辑记录");
        using var db = Open(); using var sql = db.CreateCommand(); sql.Parameters.AddWithValue("$world", world);
        var names = ids.Select((id, i) => { var key = "$id" + i; sql.Parameters.AddWithValue(key, id); return key; });
        sql.CommandText = (mapOnly ? $"SELECT {Columns} FROM main.events e"
            : $"SELECT {Columns},(SELECT json_group_array(x||','||y) FROM chest.chest_coords q WHERE q.event=e.id AND q.blocked=1) FROM {Both} e")
            + " WHERE world=$world AND id IN (" + string.Join(",", names) + ") ORDER BY time DESC,id DESC";
        using var reader = sql.ExecuteReader(); var result = new List<Edit>(); long budget = 64 * 1024 * 1024;
        while (reader.Read())
        {
            var edit = DecodeRow(reader, ref budget);
            if (edit.Domain == "chest") edit = edit with { StructuralConflicts = JsonConvert.DeserializeObject<string[]>(reader.GetString(10))! };
            result.Add(edit);
        }
        return result;
    }
    public IEnumerable<Edit> Later(string world, long after, Box box)
    {
        // Stream bounded pages; a busy area must never bypass or fail conflict validation at 10,000 rows.
        var upper = Upper(world); var cursor = after;
        while (cursor < upper)
        {
            var page = Query(new Filter(world, "", 0, long.MaxValue, Bounds: box) { Domain = "all" }, upper, 128, cursor);
            if (page.Count == 0) yield break;
            foreach (var edit in page) yield return edit;
            cursor = page[^1].Id;
        }
    }
    public object Players(string world)
    {
        using var db = Open(); using var sql = db.CreateCommand(); sql.CommandText = $"SELECT account,player,COUNT(*),MAX(time) FROM {Both} WHERE world=$w AND source='player' GROUP BY account ORDER BY MAX(time) DESC LIMIT 1000"; sql.Parameters.AddWithValue("$w", world);
        using var r = sql.ExecuteReader(); var rows = new List<object>(); while (r.Read()) rows.Add(new { account = r.GetString(0), player = r.GetString(1), count = r.GetInt64(2), last = r.GetInt64(3) }); return rows;
    }
    public void Task(string id, string world, string owner, string state, object payload, bool box = false)
    {
        lock (writeGate)
        {
            MaintainCapacity(box: box);
            using var db = Open(); using var sql = db.CreateCommand();
            sql.CommandText = $"SELECT EXISTS(SELECT 1 FROM {Schema(!box)}.tasks WHERE id=$id)";
            sql.Parameters.AddWithValue("$id", id);
            if ((long)sql.ExecuteScalar()! != 0) throw new InvalidOperationException("任务编号已被其他操作使用");
            sql.Parameters.Clear();
            sql.CommandText = $"INSERT INTO {Schema(box)}.tasks VALUES($id,$w,$o,$s,$p,$t) ON CONFLICT(id) DO UPDATE SET state=excluded.state,payload=excluded.payload,updated=excluded.updated";
            sql.CommandText += " WHERE tasks.owner=excluded.owner AND tasks.world=excluded.world";
            foreach (var (k, v) in new (string, object)[] { ("id", id), ("w", world), ("o", owner), ("s", state), ("p", JsonConvert.SerializeObject(payload)), ("t", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) }) sql.Parameters.AddWithValue("$" + k, v);
            if (sql.ExecuteNonQuery() != 1) throw new InvalidOperationException("任务编号已被其他操作者或世界使用");
        }
    }
    public object? GetTask(string id, string owner, string? world = null)
    {
        using var db = Open(); using var sql = db.CreateCommand(); sql.CommandText = $"SELECT state,payload FROM {BothTasks} WHERE id=$i AND owner=$o AND ($w='' OR world=$w)"; sql.Parameters.AddWithValue("$i", id); sql.Parameters.AddWithValue("$o", owner); sql.Parameters.AddWithValue("$w", world ?? ""); using var r = sql.ExecuteReader();
        if (!r.Read()) return null;
        var payload = JObject.Parse(r.GetString(1));
        return new { state = r.GetString(0), result = payload["result"] ?? payload, error = payload.Value<string>("error"), done = payload.Value<int?>("done") ?? 0, total = payload.Value<int?>("total") ?? 0 };
    }
    public bool HasTask(string id) { using var db = Open(); using var sql = db.CreateCommand(); sql.CommandText = $"SELECT EXISTS(SELECT 1 FROM {BothTasks} WHERE id=$i)"; sql.Parameters.AddWithValue("$i", id); return (long)sql.ExecuteScalar()! != 0; }
    public List<ChestHead> ChestHeads()
    {
        using var db = Open(); using var sql = db.CreateCommand(); sql.CommandText = "SELECT world,x,y,payload FROM chest_heads"; using var r = sql.ExecuteReader(); var rows = new List<ChestHead>(); while (r.Read()) rows.Add(new(r.GetString(0), HistoryCodec.DecodeHead(r.GetInt32(1),r.GetInt32(2),(byte[])r[3]))); return rows;
    }
    public void AddChestHeads(IEnumerable<ChestHead> heads)
    {
        lock (writeGate)
        {
            MaintainCapacity(box: true);
            using var db = Open(); using var tx = new StoreTransaction(db); using var sql = db.CreateCommand(); sql.Transaction = tx.Transaction;
            // A delayed baseline must never overwrite a newer captured event.
            sql.CommandText = "INSERT OR IGNORE INTO chest_heads VALUES($w,$x,$y,$p)";
            foreach (var head in heads)
            {
                sql.Parameters.Clear(); sql.Parameters.AddWithValue("$w", head.World); sql.Parameters.AddWithValue("$x", head.State.X); sql.Parameters.AddWithValue("$y", head.State.Y); sql.Parameters.AddWithValue("$p", HistoryCodec.EncodeHead(head.State)); sql.ExecuteNonQuery();
            }
            tx.Commit();
        }
    }
    public bool Reversed(long id, int x, int y, string? field = null)
    {
        using var db = Open(); using var sql = db.CreateCommand();
        sql.CommandText = "SELECT EXISTS(SELECT 1 FROM chest_reversed WHERE original=$e AND x=$x AND y=$y) OR EXISTS(SELECT 1 FROM chest_field_reversed WHERE original=$e AND x=$x AND y=$y AND ($f='' OR field=$f))";
        sql.Parameters.AddWithValue("$e", id); sql.Parameters.AddWithValue("$x", x); sql.Parameters.AddWithValue("$y", y); sql.Parameters.AddWithValue("$f", field ?? ""); return (long)sql.ExecuteScalar()! != 0;
    }
    public Edit Unreversed(Edit edit) => edit with { Changes = edit.Changes.Select(c => ChestModel.Restrict(c, c.Fields.Where(f => !Reversed(edit.Id, c.Before.X, c.Before.Y, f)))).Where(c => c.Fields.Length > 0).ToList() };
    public void Dispose() { }
}
