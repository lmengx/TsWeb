using Rests;
using TsWebAccountAttributes;

static class SnapshotChecks
{
    public static void Run()
    {
        int builds = 0;
        var now = DateTime.UtcNow;
        var cache = new AttributeSnapshots(() => {
            builds++;
            return Enumerable.Range(1, 2501).Select(i => new AccountAttributes.AccountRow {
                Id = i, Username = "snapshot-" + i, Group = "default", TotalMinutes = 30,
                Attributes = ["alt"], PrimaryAttribute = "alt",
            }).ToList();
        }, () => now);
        RestObject Page(int page, string token = null, bool fresh = false) {
            var args = new RestRequestArgs();
            args.Parameters["page"] = page.ToString();
            args.Parameters["pageSize"] = "1000";
            if (token != null) args.Parameters["snapshot"] = token;
            if (fresh) args.Parameters["fresh"] = "1";
            return (RestObject)AccountAttributes.GetAttributes(args, snapshots: cache);
        }
        var first = Page(1);
        var token = (string)first["snapshot"];
        var ids = new HashSet<int>();
        foreach (var page in new[] { first, Page(2, token), Page(3, token) })
            foreach (var account in (List<Dictionary<string, object>>)page["accounts"])
                if (!ids.Add((int)account["id"])) throw new Exception("snapshot pages duplicated an account");
        if (builds != 1 || ids.Count != 2501) throw new Exception("multiple pages must compute exactly one complete snapshot");
        Page(1);
        if (builds != 1) throw new Exception("repeated reads must reuse a recent snapshot");
        var meta = new RestRequestArgs(); meta.Parameters["meta"] = "1";
        var rules = (RestObject)AccountAttributes.GetAttributes(meta, snapshots: cache);
        if (builds != 1 || !rules.ContainsKey("meta")) throw new Exception("metadata must not scan account/history tables");
        Page(1, fresh: true);
        if (builds != 2) throw new Exception("explicit freshness must bypass statistics cache");
        cache.Invalidate();
        Page(1);
        if (builds != 3) throw new Exception("deletion invalidation must force a new snapshot");
        Page(2, token);
        if (builds != 3) throw new Exception("an in-progress scan must retain its original pages");
        now += TimeSpan.FromMinutes(3);
        if (Page(2, token)["status"].ToString() != "409") throw new Exception("expired tokens must fail rather than silently switching datasets");

        int concurrentBuilds = 0;
        using var started = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        var concurrent = new AttributeSnapshots(() => {
            if (Interlocked.Increment(ref concurrentBuilds) == 1) {
                started.Set();
                if (!release.Wait(2000)) throw new Exception("snapshot test did not release builder");
            }
            return new();
        });
        var a = Task.Run(() => concurrent.Get());
        if (!started.Wait(2000)) throw new Exception("snapshot builder failed to start");
        var b = Task.Run(() => concurrent.Get());
        release.Set();
        if (!Task.WaitAll([a, b], 2000) || concurrentBuilds != 1 || a.Result.Id != b.Result.Id)
            throw new Exception("concurrent readers must share the completed scan");

        started.Reset(); release.Reset(); concurrentBuilds = 0;
        concurrent.Invalidate();
        var pending = Task.Run(() => concurrent.Get());
        if (!started.Wait(2000)) throw new Exception("snapshot builder failed to restart");
        concurrent.Invalidate(); // Must not wait for SQL/CPU on the game thread.
        release.Set();
        if (!pending.Wait(2000)) throw new Exception("pending snapshot did not complete");
        concurrent.Get();
        if (concurrentBuilds != 2) throw new Exception("an invalidated builder must not publish itself as the latest snapshot");
        cache.Clear(); concurrent.Clear();
        Console.WriteLine("PASS: 2501 accounts / 3 pages use 1 computation; freshness, metadata, expiry and concurrent invalidation");
    }
}
