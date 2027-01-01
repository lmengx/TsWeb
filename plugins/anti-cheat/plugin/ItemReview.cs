using Microsoft.Data.Sqlite;
using System.Text.Json;
using static TShockData.ItemAudit;

namespace TShockData;

// Read-only, bounded analysis of both legacy and compact Events. No Terraria
// objects, network calls or live inventory reads on the background thread.
internal static class ItemReview
{
    internal sealed record Evidence(long id, long ms, string kind, int slot, int type, int before, int after,
        int npc, string result, ItemAudit.Stack? actual, long? authorized, long? delivered, long? price, long? paid,
        long? unmatched, long? accumulated, GrowthStep[]? steps);
    internal sealed class Case
    {
        public required string player { get; init; }
        public required string reason { get; init; }
        public required string level { get; init; }
        public int type { get; init; }
        public long id { get; init; }
        public long ms { get; init; }
        public long end { get; set; }
        public int count { get; set; }
        public long amount { get; set; }
        public long matched { get; set; }
        public int recycled { get; set; }
        public long paid { get; set; }
        public string source { get; init; } = "";
        public List<Evidence> evidence { get; } = new();
    }
    internal sealed class Report
    {
        public int scanned, triggers, chunks;
        public long earliest, latest;
        public readonly List<Case> cases = new();
        public int omitted;
        public int deliveries, conflicts;
        // Bound result memory even for a single very noisy world.
        internal void Add(Case c)
        {
            if (cases.Count < 4000) { cases.Add(c); return; }
            omitted++;
            int index = cases.FindIndex(x => Rank(x.level) > Rank(c.level));
            if (index >= 0) cases[index] = c;
        }
    }
    private static int Rank(string level) => level == "check" ? 0 : level == "unclear" ? 1 : 2;
    private static readonly object Gate = new();
    private static Task<Report>? job;
    private static int jobWorld;
    private static long started;
    private static CancellationTokenSource? cancel;
    internal static void Stop()
    {
        lock (Gate)
        {
            cancel?.Cancel();
            cancel?.Dispose();
            cancel = null;
            job = null;
        }
    }
    internal static object Read(string connection, int world, long now, long lost, long clipped, string? fault, bool active)
    {
        lock (Gate)
        {
            if (job == null || world != jobWorld || (job.IsCompleted && now - started >= 30000))
            {
                Stop();
                jobWorld = world;
                started = now;
                cancel = new();
                var token = cancel.Token;
                job = Task.Run(() => Build(connection, world, now, token), token);
            }
            if (!job.IsCompleted)
                return new { status = "200", review = true, pending = true, rows = Array.Empty<Case>() };
            if (!job.IsCompletedSuccessfully)
            {
                _ = job.Exception;
                return new { status = "500", error = "收支复核暂不可用，请稍后重试" };
            }
            var report = job.Result;
            return new
            {
                status = "200",
                review = true,
                coverage = ItemCoverage.Status(),
                world,
                lost,
                clipped,
                fault,
                active,
                asOf = started,
                report.scanned,
                report.earliest,
                report.latest,
                report.triggers,
                report.chunks,
                report.omitted,
                report.deliveries,
                report.conflicts,
                rows = report.cases
            };
        }
    }
    internal static Report Build(string connection, int world, long now, CancellationToken token)
    {
        using var db = new SqliteConnection(connection);
        db.Open();
        using var cmd = db.CreateCommand();
        // Reading in session order makes replay independent of insert order.
        cmd.CommandText = """
            SELECT e.Id,e.Name,e.Session,e.Ms,e.Seq,e.Data,e.Tick
            FROM (SELECT Id FROM Events WHERE World=$world AND Ms BETWEEN $min AND $max
                  ORDER BY Session,Seq,Id LIMIT -1) AS keys
            CROSS JOIN Events AS e ON e.Id=keys.Id
            """;
        cmd.Parameters.AddWithValue("$world", world);
        cmd.Parameters.AddWithValue("$min", now - 72 * 3600000L);
        cmd.Parameters.AddWithValue("$max", now);
        using var reg = token.Register(() => { try { cmd.Cancel(); } catch (ObjectDisposedException) { } });
        using var reader = cmd.ExecuteReader();
        var report = new Report();
        Session? session = null;
        ItemAuditWindow? window = null;
        var grouped = new Dictionary<(string, int, string, string), Case>();
        var costs = new Queue<Entry>();
        void Accept(Entry entry)
        {
            var f = entry.Fact;
            var reason = f.Finding!;
            if (reason == "cost") { if (costs.Count >= 2) costs.Dequeue(); costs.Enqueue(entry); return; }
            if (reason == "conflict") report.conflicts++;
            report.triggers++;
            int type = f.After.Type > 0 ? f.After.Type : f.Before.Type;
            var source = reason switch
            {
                "exchange" => (f.CurrencyFrom ?? 73).ToString(),
                "doubling" => f.Trigger ?? "",
                "npc" => f.Npc.ToString(),
                "conflict" => f.Source,
                _ => ""
            };
            var level = reason is "exchange" or "jump" or "total_jump" or "doubling" or "conflict" ? "check" : "unclear";
            var key = (reason, type, level, source);
            bool conversion = reason == "exchange";
            if (!grouped.TryGetValue(key, out var c) || entry.Time - c.end > (conversion ? 30000 : 10000) ||
                entry.Time - c.ms > (conversion ? 120000 : 60000))
            {
                c = new Case { id = entry.EventId, ms = entry.Time, player = entry.Session.Name, type = type, reason = reason, level = level, source = source };
                grouped[key] = c;
                report.Add(c);
            }
            c.count++;
            if (f.Recycled > 0) c.recycled++;
            c.amount += f.Unmatched ?? f.Delivered ?? 0;
            c.matched += f.Matched ?? 0;
            c.paid += f.Spend ?? f.Paid ?? 0;
            c.end = entry.Time;
            void Proof(Entry x)
            {
                var fact = x.Fact;
                int t = fact.Finding == "cost" || fact.After.Type == 0 ? fact.Before.Type : fact.After.Type;
                c.evidence.Add(new(x.EventId, x.Time, fact.Kind, fact.Slot, t, fact.Before.Type == t ? fact.Before.Count : 0,
                    fact.After.Type == t ? fact.After.Count : 0, fact.Npc, fact.Result, fact.Actual, fact.Authorized, fact.Delivered, fact.Price, fact.Paid, fact.Unmatched,
                    fact.Trigger == "repeated" ? fact.Amount : null, fact.Steps));
            }
            if (reason == "exchange")
            {
                // Keep the first complete conversions and always show the latest pair.
                if (c.evidence.Count + costs.Count + 1 > 9)
                {
                    int start = c.evidence.Count - 1;
                    while (start > 0 && c.evidence[start - 1].unmatched == null) start--;
                    c.evidence.RemoveRange(start, c.evidence.Count - start);
                }
                foreach (var x in costs)
                    if (entry.Seq > x.Seq && entry.Time - x.Time is >= 0 and <= 500 &&
                        x.Fact.Before.Type == (f.CurrencyFrom ?? 73)) Proof(x);
                Proof(entry);
                costs.Clear();
            }
            else
            {
                if (c.evidence.Count == 8) c.evidence.RemoveAt(7);
                Proof(entry);
            }
        }
        var frame = new List<Entry>();
        void Flush()
        {
            if (frame.Count == 0) return;
            window!.Flush(frame, frame[^1].Time);
            frame.Clear();
        }
        while (reader.Read())
        {
            token.ThrowIfCancellationRequested();
            var next = reader.GetString(2);
            if (session?.Id != next)
            {
                Flush();
                window?.Finish();
                session = new(world, 0, reader.GetString(1), next);
                window = new ItemAuditWindow(Accept, () => report.chunks++);
                grouped.Clear(); costs.Clear();
            }
            long ms = reader.GetInt64(3);
            var f = JsonSerializer.Deserialize<Fact>(reader.GetString(5), Json);
            report.scanned++;
            if (f.Kind == "delivery") report.deliveries++;
            if (report.earliest == 0 || ms < report.earliest) report.earliest = ms;
            report.latest = Math.Max(report.latest, ms);
            var e = new Entry(session, ms, reader.GetInt64(6), reader.GetInt64(4), f, reader.GetInt64(0));
            if (f.Finding != null) { Accept(e); continue; }
            // The old 'trigger' was a capture hint, not an assessment. Run
            // the very same input frames as the live collector without it.
            if (frame.Count > 0 && e.Tick != frame[0].Tick) Flush();
            frame.Add(e with { Fact = f with { Trigger = null, Amount = null } });
        }
        Flush();
        window?.Finish();
        report.cases.Sort((a, b) =>
        {
            int diff = Rank(a.level).CompareTo(Rank(b.level));
            return diff != 0 ? diff : b.end.CompareTo(a.end);
        });
        return report;
    }
}
