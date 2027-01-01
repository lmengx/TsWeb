namespace TsWebAccountAttributes;

// Each scan gets a stable token: later pages reuse exactly the same rows even
// when play time or account membership changes while the host is downloading.
public sealed class AttributeSnapshots
{
    internal sealed record Snapshot(string Id, List<AccountAttributes.AccountRow> Rows, string Today, DateTime Created);
    internal sealed class ExpiredException() : Exception("账号快照已过期，请重新读取第一页");
    private readonly object sync = new();
    private readonly SemaphoreSlim builder = new(1, 1);
    private readonly Dictionary<string, Snapshot> retained = new();
    private readonly Func<List<AccountAttributes.AccountRow>> compute;
    private readonly Func<DateTime> clock;
    private Snapshot latest;
    private long revision;
    private bool disposed;

    internal AttributeSnapshots(Func<List<AccountAttributes.AccountRow>> compute, Func<DateTime> clock = null)
    {
        this.compute = compute;
        this.clock = clock ?? (() => DateTime.UtcNow);
    }

    private Snapshot Existing(string id, bool fresh)
    {
        if (disposed) throw new InvalidOperationException("账号属性插件已停用");
        var now = clock();
        foreach (var key in retained.Where(p => now - p.Value.Created >= TimeSpan.FromMinutes(2)).Select(p => p.Key).ToArray())
            retained.Remove(key);
        if (!string.IsNullOrEmpty(id))
            return retained.TryGetValue(id, out var value) ? value : throw new ExpiredException();
        return !fresh && latest != null && now - latest.Created < TimeSpan.FromSeconds(15) && latest.Today == DateTime.Today.ToString("yyyy-MM-dd") ? latest : null;
    }

    internal Snapshot Get(string id = null, bool fresh = false)
    {
        lock (sync) { var found = Existing(id, fresh); if (found != null) return found; }
        builder.Wait();
        try
        {
            long startRevision;
            lock (sync)
            {
                var found = Existing(id, fresh);
                if (found != null) return found;
                startRevision = revision;
            }
            // Never hold sync during SQL/CPU work: game-thread invalidation is immediate.
            var rows = compute();
            rows.Sort((a, b) => { var cmp = b.TotalMinutes.CompareTo(a.TotalMinutes); return cmp != 0 ? cmp : a.Id.CompareTo(b.Id); });
            var snapshot = new Snapshot(Guid.NewGuid().ToString("N"), rows, DateTime.Today.ToString("yyyy-MM-dd"), clock());
            lock (sync)
            {
                if (disposed) throw new InvalidOperationException("账号属性插件已停用");
                while (retained.Count >= 4) retained.Remove(retained.MinBy(p => p.Value.Created).Key);
                retained.Add(snapshot.Id, snapshot);
                if (revision == startRevision) latest = snapshot;
            }
            return snapshot;
        }
        finally { builder.Release(); }
    }

    internal void Invalidate() { lock (sync) { revision++; latest = null; } }
    internal void Clear() { lock (sync) { disposed = true; revision++; latest = null; retained.Clear(); } }
}
