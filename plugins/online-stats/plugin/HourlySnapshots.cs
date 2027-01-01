using System.Text.Json;
using TShockAPI;
using TShockAPI.DB;

namespace TsWebOnlineStats;

// 只有 GameUpdate 采样。REST 在读完数据库后复制尚未落盘的状态，不读取游戏对象。
internal sealed class HourlySnapshots
{
    private sealed class Hour
    {
        public string[] Peak = [];
        public string[] Latest = [];
        public HashSet<string> Activity = new(StringComparer.Ordinal);
        public bool Legacy;
        public bool Dirty;
    }

    private readonly object _gate = new();
    private readonly Dictionary<int, Hour> _pending = new();
    private int _current;
    private long _nextSample, _nextFlush;
    private volatile bool _ready;
    private bool _running;

    public void Initialize()
    {
        lock (_gate)
        {
            _running = true;
            _nextSample = _nextFlush = 0;
            Prepare();
        }
    }

    private void Prepare()
    {
        try
        {
            // 另建表，避免对旧库做 ALTER，也不受旧名单 VARCHAR(2048) 的容量限制。
            var text = SqlCompat.IsMysql ? "MEDIUMTEXT" : "TEXT";
            TShock.DB.Query($@"CREATE TABLE IF NOT EXISTS hourly_online_stats (
                hour_ts INTEGER PRIMARY KEY,
                peak_names {text} NOT NULL,
                latest_names {text} NOT NULL,
                activity_names {text} NOT NULL
            )");
            _ready = true;
        }
        catch (Exception ex)
        {
            // 统计表暂不可用时仍允许旧数据查询与累计分钟写入。
            TShock.Log.ConsoleError($"[OnlineStats] 创建小时统计表失败: {ex.Message}");
        }
    }

    public void SampleIfDue(long now)
    {
        if (now < _nextSample) return;
        lock (_gate)
        {
            if (!_running || now < _nextSample) return;
            _nextSample = now + 10_000;
            try
            {
                if (!_ready) Prepare();
                if (!_ready) return;
                var online = new List<string>();
                var loggedIn = new List<string>();
                foreach (var player in TShock.Players)
                {
                    if (player == null || !player.Active) continue;
                    if (player.FinishedHandshake) online.Add(player.Name);
                    if (player.IsLoggedIn) loggedIn.Add(player.Name);
                }
                Record(OnlineStatsData.CurrentHourTs(), now, online.ToArray(), loggedIn);
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[OnlineStats] 小时采样失败: {ex.Message}");
            }
        }
    }

    // 仅在采样锁内调用。重启或跨小时先读回已存峰值，不用低值覆盖。
    internal void Record(int stamp, long now, string[] online, IEnumerable<string> loggedIn)
    {
        if (!_pending.TryGetValue(stamp, out var hour))
        {
            hour = Load(stamp, stamp).GetValueOrDefault(stamp) ?? new Hour();
            _pending.Add(stamp, hour);
        }
        bool rollover = stamp != _current;
        _current = stamp;
        bool higher = online.Length > hour.Peak.Length;
        if (higher || (hour.Legacy && online.Length == hour.Peak.Length)) hour.Peak = online;
        int previous = hour.Activity.Count;
        hour.Activity.UnionWith(loggedIn);
        hour.Dirty |= rollover || higher || previous != hour.Activity.Count || !hour.Latest.SequenceEqual(online);
        hour.Latest = online;
        hour.Legacy = false;
        if (rollover || higher || now >= _nextFlush)
        {
            _nextFlush = now + 60_000;
            Flush();
        }
    }

    private void Flush()
    {
        foreach (var (stamp, hour) in _pending.ToArray())
        {
            if (hour.Dirty)
            {
                try
                {
                    TShock.DB.Query("INSERT INTO hourly_online_stats " +
                        "(hour_ts, peak_names, latest_names, activity_names) VALUES (@0, @1, @2, @3) " +
                        SqlCompat.UpsertClause("hour_ts",
                            "peak_names = excluded.peak_names, latest_names = excluded.latest_names, activity_names = excluded.activity_names",
                            "peak_names = VALUES(peak_names), latest_names = VALUES(latest_names), activity_names = VALUES(activity_names)"),
                        stamp, JsonSerializer.Serialize(hour.Peak), JsonSerializer.Serialize(hour.Latest),
                        JsonSerializer.Serialize(hour.Activity));
                    hour.Dirty = false;
                }
                catch (Exception ex)
                {
                    TShock.Log.ConsoleError($"[OnlineStats] 小时统计写入失败 ({stamp}): {ex.Message}");
                    continue; // 跨小时仍保留未写成功的数据，下次重试。
                }
            }
            if (stamp != _current) _pending.Remove(stamp);
        }
    }

    public void Stop()
    {
        lock (_gate)
        {
            _running = false;
            _current = 0;
            Flush();
            _ready = false;
        }
    }

    private SortedDictionary<int, Hour> Load(int start, int end)
    {
        var rows = new SortedDictionary<int, Hour>();
        using (var reader = TShock.DB.QueryReader(
            "SELECT hour_ts, online_names FROM hourly_online_snapshot WHERE hour_ts BETWEEN @0 AND @1", start, end))
        {
            while (reader.Read())
            {
                var names = (reader.Get<string>("online_names") ?? "")
                    .Split(' ', StringSplitOptions.RemoveEmptyEntries).Distinct().ToArray();
                rows[reader.Get<int>("hour_ts")] = new Hour
                {
                    Peak = names, Latest = names, Activity = new(names, StringComparer.Ordinal), Legacy = true
                };
            }
        }
        if (!_ready) return rows;
        using var stats = TShock.DB.QueryReader(
            "SELECT hour_ts, peak_names, latest_names, activity_names FROM hourly_online_stats WHERE hour_ts BETWEEN @0 AND @1",
            start, end);
        while (stats.Read())
        {
            rows[stats.Get<int>("hour_ts")] = new Hour
            {
                Peak = JsonSerializer.Deserialize<string[]>(stats.Get<string>("peak_names")) ?? [],
                Latest = JsonSerializer.Deserialize<string[]>(stats.Get<string>("latest_names")) ?? [],
                Activity = JsonSerializer.Deserialize<HashSet<string>>(stats.Get<string>("activity_names")) ?? new()
            };
        }
        return rows;
    }

    public List<Dictionary<string, object>> Read(int start, int end)
    {
        var rows = Load(start, end);
        lock (_gate)
        {
            foreach (var (stamp, hour) in _pending)
                if (stamp >= start && stamp <= end) rows[stamp] = hour;
            return rows.Select(row => new Dictionary<string, object>
            {
                ["hour_ts"] = row.Key,
                ["online_players"] = row.Value.Peak,
                ["count"] = row.Value.Peak.Length,
                ["latest_players"] = row.Value.Latest,
                ["latest_count"] = row.Value.Latest.Length,
                ["activity_players"] = row.Value.Activity.ToArray(),
                ["legacy"] = row.Value.Legacy
            }).ToList();
        }
    }
}
