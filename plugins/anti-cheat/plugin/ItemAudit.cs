using System.Text.Json;
using System.Threading.Channels;
using Microsoft.Data.Sqlite;
using Rests;
using TShockAPI;

namespace TShockData;

// No mutable player, packet or item references cross the writer boundary.
internal static class ItemAudit
{
    internal sealed record Session(int World, int Account, string Name, string Id);
    internal readonly record struct Stack(int Type, int Prefix, int Count);
    internal sealed record DropEvidence(float? PlayerX, float? PlayerY, float? OriginX, float? OriginY,
        float? DropX, float? DropY, float? Tiles, int RangeCount, int RangeLimit, int DistanceLimit, int RateCount, int RateLimit);
    internal readonly record struct GrowthStep(long Time, long Seq, int Slot, long Before, long After);
    internal readonly record struct Fact(string Kind, int Slot = -1, Stack Before = default, Stack After = default,
        int Container = -1, int Npc = 0, string Source = "", long? Authorized = null,
        long? Delivered = null, long? Price = null, long? Paid = null, string Result = "observed",
        long? Operation = null, Stack? Actual = null, string? Trigger = null, long? Amount = null,
        string? Finding = null, long? Unmatched = null, long? Matched = null, long? Spend = null, DropEvidence? Rejection = null,
        int? CurrencyFrom = null, long? Recycled = null, GrowthStep[]? Steps = null);
    internal readonly record struct Entry(Session Session, long Time, long Tick, long Seq, Fact Fact, long EventId = 0);
    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull
    };
    private static Channel<Entry>? queue;
    private static Task? worker;
    private static long lost, clipped;
    internal static void Clipped() => Interlocked.Increment(ref clipped);
    private static string? fault;
    private static string database = "AntiCheatEvents.sqlite";
    private static string Connection => new SqliteConnectionStringBuilder {
        DataSource = Path.Combine(TShock.SavePath, database), Pooling = false, DefaultTimeout = 2
    }.ToString();

    internal static void Start()
    {
        if (worker != null) return;
        ItemCoverage.Start();
        // Trial servers start a separate findings database. Once created, keep
        // using it even after the coverage marker is removed.
        database = ItemCoverage.Enabled || File.Exists(Path.Combine(TShock.SavePath, "AntiCheatFindings.sqlite"))
            ? "AntiCheatFindings.sqlite" : "AntiCheatEvents.sqlite";
        lost = clipped = 0;
        fault = null;
        var channel = Channel.CreateBounded<Entry>(new BoundedChannelOptions(8192) { SingleReader = true });
        queue = channel;
        worker = Task.Run(() => Write(channel.Reader));
    }

    internal static void Stop()
    {
        Interlocked.Exchange(ref queue, null)?.Writer.TryComplete();
        worker?.GetAwaiter().GetResult();
        ItemCoverage.Stop();
        ItemReview.Stop();
        worker = null;
    }

    internal static void Miss() => Interlocked.Increment(ref lost);
    internal static void Add(Entry entry)
    {
        ItemCoverage.Add("finding",entry);
        if (queue?.Writer.TryWrite(entry) != true) Miss();
    }

    private static async Task Write(ChannelReader<Entry> reader)
    {
        var batch = new List<Entry>(256);
        try
        {
            using var db = new SqliteConnection(Connection);
            db.Open();
            using var setup = db.CreateCommand();
            setup.CommandText = """
                PRAGMA journal_mode=WAL;
                PRAGMA synchronous=NORMAL;
                CREATE TABLE IF NOT EXISTS Events (
                    Id INTEGER PRIMARY KEY AUTOINCREMENT, World INTEGER, Account INTEGER, Name TEXT,
                    Session TEXT, Ms INTEGER, Tick INTEGER, Seq INTEGER, Data TEXT);
                CREATE INDEX IF NOT EXISTS ix_event_time ON Events(Ms);
                CREATE INDEX IF NOT EXISTS ix_event_world ON Events(World,Id);
                CREATE TABLE IF NOT EXISTS Retention (Version INTEGER PRIMARY KEY, StartId INTEGER);
                INSERT OR IGNORE INTO Retention SELECT 1, IFNULL(MAX(Id),0) FROM Events;
                """;
            setup.ExecuteNonQuery();
            using var cmd = db.CreateCommand();
            cmd.CommandText = "INSERT INTO Events(World,Account,Name,Session,Ms,Tick,Seq,Data) VALUES($w,$a,$n,$s,$m,$t,$q,$d)";
            foreach (var name in new[]{"$w","$a","$n","$s","$m","$t","$q","$d"}) cmd.Parameters.AddWithValue(name, 0);
            using var prune = db.CreateCommand();
            prune.CommandText = """
                DELETE FROM Events WHERE Id > (SELECT StartId FROM Retention WHERE Version=1)
                    AND Id <= (SELECT IFNULL(MAX(Id),0)-10000 FROM Events);
                DELETE FROM Events WHERE Ms < $min;
                """;
            int untilPrune = 0;
            long nextMaintenance = 0;
            long nextVacuum = 0;
            while (true)
            {
                if (untilPrune <= 0 || Environment.TickCount64 >= nextMaintenance)
                {
                    prune.Parameters.Clear();
                    prune.Parameters.AddWithValue("$min", DateTimeOffset.UtcNow.AddHours(-72).ToUnixTimeMilliseconds());
                    prune.ExecuteNonQuery();
                    untilPrune = 128;
                    nextMaintenance = Environment.TickCount64 + 900000;
                    if (Environment.TickCount64 >= nextVacuum && reader.Count == 0)
                    {
                        nextVacuum = Environment.TickCount64 + 3600000;
                        // DELETE frees SQLite pages, but only a rebuild returns
                        // them to the filesystem. Wait for old evidence to age out.
                        using var reclaim = db.CreateCommand();
                        reclaim.CommandText = """
                            SELECT freelist_count*page_size >= 8388608 AND freelist_count*4 >= page_count*3
                            FROM pragma_freelist_count, pragma_page_count, pragma_page_size;
                            """;
                        try
                        {
                            if (Convert.ToInt64(reclaim.ExecuteScalar()) != 0)
                            {
                                reclaim.CommandText = "VACUUM; PRAGMA wal_checkpoint(TRUNCATE);";
                                reclaim.ExecuteNonQuery();
                            }
                        }
                        catch (SqliteException ex) { TShock.Log.ConsoleError("[物品审计] 延后回收空间 " + ex.Message); }
                    }
                }
                if (reader.Count == 0)
                {
                    using var wake = new CancellationTokenSource(TimeSpan.FromMinutes(15));
                    try { if (!await reader.WaitToReadAsync(wake.Token).ConfigureAwait(false)) break; }
                    catch (OperationCanceledException) when (wake.IsCancellationRequested) { continue; }
                }
                if (reader.Count < 256) await Task.Delay(80).ConfigureAwait(false);
                while (batch.Count < 256 && reader.TryRead(out var row)) batch.Add(row);
                using var tx = db.BeginTransaction();
                cmd.Transaction = tx;
                foreach (var row in batch)
                {
                    cmd.Parameters["$w"].Value = row.Session.World;
                    cmd.Parameters["$a"].Value = row.Session.Account;
                    cmd.Parameters["$n"].Value = row.Session.Name;
                    cmd.Parameters["$s"].Value = row.Session.Id;
                    cmd.Parameters["$m"].Value = row.Time;
                    cmd.Parameters["$t"].Value = row.Tick;
                    cmd.Parameters["$q"].Value = row.Seq;
                    cmd.Parameters["$d"].Value = JsonSerializer.Serialize(row.Fact, Json);
                    cmd.ExecuteNonQuery();
                }
                tx.Commit();
                untilPrune -= batch.Count;
                batch.Clear();
            }
        }
        catch (Exception ex)
        {
            fault = "流水写入中断，请检查游戏服日志";
            queue?.Writer.TryComplete();
            Interlocked.Add(ref lost, batch.Count + reader.Count);
            TShock.Log.ConsoleError("[物品审计] " + ex.Message);
        }
    }

    // Pin the upper ID and clock range on page one. A concurrent purge will be
    // detected by comparing the downloaded row count with the original total.
    internal static object Read(RestRequestArgs args)
    {
        try
        {
            string Param(string key)
            {
                try { return args.Parameters[key]?.ToString() ?? ""; }
                catch (KeyNotFoundException) { return ""; }
            }
            long Number(string key, long fallback = 0) => long.TryParse(Param(key), out long n) ? n : fallback;
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (Param("review") == "1")
                return ItemReview.Read(Connection, Terraria.Main.worldID, now, Interlocked.Read(ref lost),
                    Interlocked.Read(ref clipped), fault, worker is { IsCompleted: false });
            long end = Math.Clamp(Number("end", now), 0, now);
            long start = Math.Max(end - 72 * 3600000L, Number("start", end - Math.Clamp(Number("minutes",1440),1,4320) * 60000L));
            if (start > end || end < now - 72 * 3600000L)
                return new { status = "400", error = "请选择最近 72 小时内的有效范围" };
            long upper = Number("upper", long.MaxValue), before = Number("before", long.MaxValue);
            int size = (int)Math.Clamp(Number("size", 80), 1, 500);
            string player = Param("player").Trim();
            long focus = Number("focus");
            using var db = new SqliteConnection(Connection);
            db.Open();
            using var tx = db.BeginTransaction(deferred: true);
            using var cmd = db.CreateCommand();
            cmd.Transaction = tx;
            cmd.Parameters.AddWithValue("$world", Terraria.Main.worldID);
            if (focus > 0 && before == long.MaxValue)
            {
                cmd.CommandText = "SELECT Ms,Name FROM Events WHERE World=$world AND Id=$focus";
                cmd.Parameters.AddWithValue("$focus", focus);
                using var found = cmd.ExecuteReader();
                if (!found.Read()) return new { status = "404", error = "当前世界找不到此事件，可能已过期" };
                long time = found.GetInt64(0);
                player = found.GetString(1);
                start = time - 30000;
                end = Math.Min(now,time + 30000);
            }
            cmd.Parameters.AddWithValue("$start", start);
            cmd.Parameters.AddWithValue("$end", end);
            cmd.Parameters.AddWithValue("$upper", upper);
            string where = "World=$world AND Ms BETWEEN $start AND $end AND Id <= $upper";
            if (player.Length > 0)
            {
                where += " AND Name=$name";
                cmd.Parameters.AddWithValue("$name", player);
            }
            long? total = null;
            if (before == long.MaxValue)
            {
                cmd.CommandText = $"SELECT COUNT(*),COALESCE(MAX(Id),0) FROM Events WHERE {where}";
                using var summary = cmd.ExecuteReader();
                summary.Read();
                total = summary.GetInt64(0);
                upper = summary.GetInt64(1);
            }
            cmd.CommandText = $"SELECT Id,Account,Name,Session,Ms,Tick,Seq,Data FROM Events WHERE {where} AND Id < $before ORDER BY Id DESC LIMIT $limit";
            cmd.Parameters.AddWithValue("$before", before);
            cmd.Parameters.AddWithValue("$limit", size);
            using var r = cmd.ExecuteReader();
            var rows = new List<object>();
            while (r.Read()) rows.Add(new { id = r.GetInt64(0), account = r.GetInt32(1), player = r.GetString(2),
                session = r.GetString(3), ms = r.GetInt64(4), tick = r.GetInt64(5), seq = r.GetInt64(6),
                data = r.GetString(7) });
            return new { status = "200", rows, start, end, upper, total, player, world = cmd.Parameters["$world"].Value,
                lost = Interlocked.Read(ref lost), clipped = Interlocked.Read(ref clipped), exceptionsOnly = true, coverage = ItemCoverage.Status(), fault, active = worker is { IsCompleted: false } };
        }
        catch (Exception) { return new { status = "500", error = "物品流水暂不可读，请检查游戏服插件与数据库" }; }
    }
}
