using System.Net;
using System.Text.Json;

namespace TsWebBase;

internal sealed record PlayerEntry(string id, string session, long time, string outcome, string player, string account, string ip, string uuid);
internal sealed record EntryBan(int ticket, string identifier, long startMs, long endMs = long.MaxValue);

/// <summary>Bounded event history. Atomic snapshots are written off the game thread.</summary>
internal sealed class EntryHistoryStore : IDisposable
{
    private readonly object gate = new(), ioGate = new();
    private readonly List<PlayerEntry> entries = [];
    private readonly string file;
    private readonly int capacity;
    private readonly Timer timer;
    private bool dirty, scheduled, disposed;
    private long revision;
    public long RecordingSince { get; private set; } = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    public string StorageError { get; private set; } = "";
    private sealed record Snapshot(int schema, long recordingSince, PlayerEntry[] entries);

    internal EntryHistoryStore(string file, int capacity = 10000)
    {
        this.file = file;
        this.capacity = Math.Max(1, capacity);
        if (File.Exists(file))
        {
            if (new FileInfo(file).Length > 32 * 1024 * 1024) throw new InvalidDataException("进入记录文件超出安全大小，未覆盖原文件");
            var saved = JsonSerializer.Deserialize<Snapshot>(File.ReadAllText(file));
            if (saved == null || saved.schema != 1 || saved.recordingSince <= 0 || saved.entries == null || saved.entries.Any(e => e == null || string.IsNullOrEmpty(e.session) || string.IsNullOrEmpty(e.id) || e.time <= 0 || e.player == null || e.account == null || e.ip == null || e.uuid == null || !new[] { "connected", "entered", "authenticated", "left" }.Contains(e.outcome))) throw new InvalidDataException("进入记录文件损坏，未覆盖原文件");
            RecordingSince = saved.recordingSince;
            entries.AddRange(saved.entries.TakeLast(this.capacity));
        }
        timer = new Timer(_ => Flush(), null, Timeout.Infinite, Timeout.Infinite);
    }
    internal void Add(PlayerEntry entry)
    {
        lock (gate)
        {
            if (disposed) return;
            entries.Add(entry);
            if (entries.Count > capacity) entries.RemoveRange(0, entries.Count - capacity);
            dirty = true;
            revision++;
            if (!scheduled) { scheduled = true; timer.Change(2000, Timeout.Infinite); }
        }
    }
    internal static string NormalizeIp(string ip) => IPAddress.TryParse(ip, out var address) ? (address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address).ToString() : ip;
    internal object Query(string identifier, long? since, int page, int pageSize, long? until = null)
    {
        var split = identifier.IndexOfAny([':', '：']);
        if (split < 1 || split == identifier.Length - 1) throw new ArgumentException("封禁标识无效");
        var kind = identifier[..split].ToLowerInvariant();
        var value = identifier[(split + 1)..];
        if (kind is not ("acc" or "ip" or "uuid")) throw new ArgumentException("该旧式封禁标识不支持进入记录匹配");
        PlayerEntry[] snapshot;
        string storageError;
        lock (gate) { snapshot = entries.ToArray(); storageError = StorageError; }
        // Account names come only from successful authentication, never a claimed character name.
        var verified = snapshot.Where(e => e.account.Length > 0).GroupBy(e => e.session)
            .Select(g => new { session = g.Key, accounts = g.Select(e => e.account).Distinct(StringComparer.OrdinalIgnoreCase).ToArray() })
            .Where(g => g.accounts.Length == 1).ToDictionary(g => g.session, g => g.accounts[0]);
        bool Matches(PlayerEntry e) => kind switch {
            "acc" => e.account.Equals(value, StringComparison.OrdinalIgnoreCase) || e.account.Length == 0 && verified.TryGetValue(e.session, out var account) && account.Equals(value, StringComparison.OrdinalIgnoreCase),
            "uuid" => e.uuid.Length > 0 && e.uuid.Equals(value, StringComparison.OrdinalIgnoreCase),
            "ip" => e.ip.Length > 0 && NormalizeIp(e.ip) == NormalizeIp(value),
            _ => false
        };
        var sessions = snapshot.Where(Matches).Select(e => e.session).ToHashSet(StringComparer.Ordinal);
        // Session identity may arrive after the initial connection event.
        var hits = snapshot.Reverse().Where(e => (kind == "acc" ? Matches(e) : sessions.Contains(e.session)) && (since == null || e.time >= since) && (until == null || e.time < until)).ToArray();
        return new { entries = hits.Skip((page - 1) * pageSize).Take(pageSize).Select(e => e with { account = e.account.Length > 0 ? e.account : verified.GetValueOrDefault(e.session, "") }).ToArray(), total = hits.Length, page, pageSize,
            recordingSince = RecordingSince, retentionLimit = capacity, storageWarning = storageError, match = kind };
    }
    internal object QueryBanned(IEnumerable<EntryBan> bans, int page, int pageSize)
    {
        PlayerEntry[] snapshot;
        string storageError;
        lock (gate) { snapshot = entries.ToArray(); storageError = StorageError; }
        var banIndex = bans.Where(b => b.startMs > 0).Select(b => b with { identifier = b.identifier.StartsWith("ip:", StringComparison.OrdinalIgnoreCase) ? "ip:" + NormalizeIp(b.identifier[3..]) : b.identifier.Replace('：', ':') }).GroupBy(b => b.identifier, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.ToArray(), StringComparer.OrdinalIgnoreCase);
        var ordered = new List<(long time, string id, object row)>();
        foreach (var group in snapshot.GroupBy(e => e.session))
        {
            var events = group.OrderBy(e => e.time).ToArray();
            var first = events[0];
            // Require the connection start; truncated sessions cannot establish a post-ban attempt.
            if (first.outcome != "connected") continue;
            var accounts = events.Where(e => e.account.Length > 0).Select(e => e.account).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            var identifiers = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var e in events)
            {
                if (e.ip.Length > 0) identifiers.Add("ip:" + NormalizeIp(e.ip));
                if (e.uuid.Length > 0) identifiers.Add("uuid:" + e.uuid);
            }
            if (accounts.Length == 1) identifiers.Add("acc:" + accounts[0]);
            // Exclude connections initiated before the ban, even if they disconnect after it.
            var matches = identifiers.SelectMany(id => banIndex.GetValueOrDefault(id, []))
                .Where(b => first.time >= b.startMs && first.time < b.endMs).DistinctBy(b => b.ticket).OrderByDescending(b => b.startMs).ToArray();
            if (matches.Length == 0) continue;
            var outcome = events.Any(e => e.outcome == "entered") ? "entered" : events.Any(e => e.outcome == "authenticated") ? "authenticated" : "connected";
            var row = new { first.id, first.session, first.time, outcome,
                player = events.LastOrDefault(e => e.player.Length > 0)?.player ?? "",
                account = accounts.Length == 1 ? accounts[0] : "", ip = first.ip.Length > 0 ? first.ip : events.LastOrDefault(e => e.ip.Length > 0)?.ip ?? "",
                matchedBans = matches };
            ordered.Add((first.time, first.id, row));
        }
        return new { entries = ordered.OrderByDescending(e => e.time).ThenBy(e => e.id, StringComparer.Ordinal).Skip((page - 1) * pageSize).Take(pageSize).Select(e => e.row).ToArray(),
            total = ordered.Count, page, pageSize, scope = "all", afterBan = true,
            recordingSince = RecordingSince, retentionLimit = capacity, storageWarning = storageError };
    }
    internal void Flush()
    {
        lock (ioGate)
        {
            Snapshot snapshot;
            long savedRevision;
            lock (gate)
            {
                scheduled = false;
                if (!dirty) return;
                snapshot = new(1, RecordingSince, entries.ToArray());
                savedRevision = revision;
            }
            string? temp = null;
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(file))!);
                temp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
                File.WriteAllText(temp, JsonSerializer.Serialize(snapshot));
                File.Move(temp, file, true);
                lock (gate) { if (savedRevision == revision) dirty = false; StorageError = ""; }
            }
            catch (Exception error) { lock (gate) StorageError = "进入记录落盘失败：" + error.Message; }
            finally { if (temp != null) try { File.Delete(temp); } catch { } }
        }
    }
    public void Dispose()
    {
        lock (gate) { if (disposed) return; disposed = true; timer.Dispose(); }
        Flush();
    }
}
