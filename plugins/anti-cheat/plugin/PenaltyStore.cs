using Microsoft.Data.Sqlite;
using Newtonsoft.Json;
using System.Text.RegularExpressions;

namespace TShockData;

internal sealed class PenaltyLevel
{
    public int start, time;
    public string action = "", loot = "", command = "";
    public bool announce, whisper;
    [JsonProperty(NullValueHandling = NullValueHandling.Ignore)] public string? color, icon;
    internal string Method => action switch
    {
        "永久封禁" or "封禁" => "ban",
        "踢出" => "kick",
        "触发命令" => command.Trim(),
        _ => "log"
    };
    internal int Minutes => action == "封禁" ? time : 0;
    internal string Label => action != "封禁" ? action : "封禁 " +
        (time % 1440 == 0 ? time / 1440 + " 天" : time % 60 == 0 ? time / 60 + " 小时" : time + " 分钟");
    internal bool Take(bool global) => loot == "没收" || (loot == "跟随全局" && global);
}

internal sealed class PenaltyPolicy
{
    public string id = "", name = "", scope = "", period = "", group = "", template = "", color = "", icon = "";
    public int days, merge;
    public bool builtin, showCount, showNext;
    public PenaltyLevel[] levels = [];
    internal string Key => group.Length == 0 ? "id:" + id : "group:" + group;
    internal PenaltyLevel At(int n) => levels.Last(l => l.start <= Math.Max(1, n));
    internal long Window => period switch
    {
        "永久累计" => long.MaxValue,
        "最近 24 小时" => 86400000L,
        "最近 7 天" => 604800000L,
        "最近 30 天" => 2592000000L,
        _ => days * 86400000L
    };
    internal static PenaltyPolicy[] Parse(string json)
    {
        var all = JsonConvert.DeserializeObject<PenaltyPolicy[]>(json) ?? [];
        static void Check(bool b, string message) { if (!b) throw new ArgumentException(message); }
        static bool Mark(string? c, string? i) => (c == null || Regex.IsMatch(c, @"\A#[0-9a-fA-F]{6}\z")) &&
            (i == null || Regex.IsMatch(i, @"\A[a-zA-Z]{1,32}\z"));
        Check(all.Length is > 0 and <= 128 && all.DistinctBy(p => p.id).Count() == all.Length &&
            all.DistinctBy(p => p.name.Trim()).Count() == all.Length, "策略重复或数量超限");
        string[] required = ["item", "severe", "friendly"];
        Check(required.All(x => all.Any(p => p.id == x)), "不能删除内置策略");
        foreach (var p in all)
        {
            Check(Regex.IsMatch(p.id, @"\A[a-z0-9_-]{1,64}\z") && p.name.Trim().Length is > 0 and <= 20 &&
                required.Contains(p.id) == p.builtin && Mark(p.color, p.icon), "策略标识无效");
            Check(p.scope is "当前世界" or "当前服务器" &&
                p.period is "永久累计" or "最近 24 小时" or "最近 7 天" or "最近 30 天" or "滚动天数" or "连续无违规后清零" &&
                (p.period is not ("滚动天数" or "连续无违规后清零") || p.days is >= 1 and <= 3650) &&
                p.merge is >= 0 and <= 3600 && p.template.Length <= 1024 && p.group.Length <= 64, "累计或通知配置无效");
            Check(!all.Any(o => o.Key == p.Key && (o.scope != p.scope || o.period != p.period || o.Window != p.Window)), "共享组范围和周期必须一致");
            Check(p.levels.Length is > 0 and <= 100 && p.levels[0].start == 1, "首级须从第 1 次开始");
            int prev = 0;
            foreach (var l in p.levels)
            {
                Check(l.start > prev && l.start <= 99999 && l.loot is "跟随全局" or "没收" or "不没收" && Mark(l.color, l.icon), "处罚等级无效");
                prev = l.start;
                Check(l.action switch
                {
                    "警告" or "记录" or "踢出" => true,
                    "封禁" => l.time is >= 1 and <= 5256000,
                    "永久封禁" => l == p.levels[^1],
                    "触发命令" => l.command.Trim().StartsWith('/') && l.command.Trim().Length is > 1 and <= 1024 &&
                        !l.command.Any(char.IsControl),
                    _ => false
                }, "处罚动作或时长无效");
            }
        }
        return all;
    }
}

internal record PenaltyHit(int Account, string Player, string World, string Source, string Reason,
    int Item = 0, string ItemName = "", int Stack = 0, int Proj = 0, string ProjName = "", bool Global = false, bool CanTake = false, int Threshold = 0)
{
    // The reported stack belongs to the matching slot or transfer, never an inventory total.
    internal string Quantity => Item <= 0 || Stack <= 0 ? "" :
        $"×{Stack}" + (Threshold > 0 ? $"（单格阈值 {Threshold}）" : "");
    internal string Detail => Reason + " " + ItemName + ProjName + Quantity;
}
internal record PenaltyDecision(PenaltyPolicy Policy, PenaltyLevel Level, int Count, bool New, PenaltyHit Hit)
{
    internal bool Take => Hit.CanTake && Level.Take(Hit.Global);
    internal string Message(string? actual = null, bool announcement = false)
    {
        var h = Hit;
        var action = actual ?? Level.Label;
        if (Take) action = action == "记录" ? "没收并记录" : "没收并" + action;
        var next = Policy.At(Count + 1).Label;
        if (Policy.template.Length > 0)
            return Regex.Replace(Policy.template, @"\{(\w+)\}", m => m.Groups[1].Value switch
            {
                "playername" => h.Player,
                "itemname" => h.ItemName,
                "projname" => h.ProjName,
                "count" => Count.ToString(),
                "stack" => h.Item > 0 && h.Stack > 0 ? h.Stack.ToString() : "",
                "threshold" => h.Item > 0 && h.Threshold > 0 ? h.Threshold.ToString() : "",
                "policy" => Policy.name,
                "reason" => h.Reason,
                "action" => action,
                "nextAction" => next,
                _ => m.Value
            });
        string followUp = Policy.showNext && Level.action != "永久封禁" ? "下次违规将" + next + "。" : "";
        string count = Policy.showCount ? "，累计违规 " + Count + " 次" : "";
        if (announcement)
        {
            var detail = h.Item > 0
                ? BroadcastText.Item(BroadcastText.Tag(h.Item, h.Stack), h.Threshold > 1, h.Reason)
                : h.Proj > 0 ? BroadcastText.Projectile(h.ProjName, h.Reason == "弹幕伤害超限")
                : "，" + h.Reason;
            string outcome = actual == null ? "已" + action : (Take ? "已没收，" : "") + actual;
            return BroadcastText.Player(h.Player) + detail + count + "，" + outcome + "。" + followUp;
        }
        string target = h.ItemName.Length > 0 ? h.ItemName : h.ProjName;
        return h.Player + (h.Item > 0 ? " " : "") + h.Reason + (target.Length == 0 ? "" : "「" + target + "」") + h.Quantity +
            count + "。本次" + action + "。" + followUp;
    }
}

// The configuration revision is independent of live hits. Manual edits also compare
// the current counter, so a concurrent hit cannot be silently overwritten.
internal sealed class PenaltyStore : IDisposable
{
    private readonly SqliteConnection db;
    private readonly object gate = new();
    private Dictionary<string, PenaltyPolicy> policies;
    private int revision;
    private readonly HashSet<int> holding = [];
    private readonly Dictionary<(int, string, string), long> cooldown = [];
    internal PenaltyStore(string file, string defaults)
    {
        db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = file, Pooling = false }.ToString());
        try
        {
            db.Open();
            using var setup = Command("""
              PRAGMA journal_mode=WAL;
              PRAGMA synchronous=NORMAL;
              CREATE TABLE IF NOT EXISTS Config(id INTEGER PRIMARY KEY,revision INTEGER NOT NULL,json TEXT NOT NULL);
              INSERT OR IGNORE INTO Config VALUES(1,1,$0);
              CREATE TABLE IF NOT EXISTS Events(seq INTEGER PRIMARY KEY, account INTEGER, player TEXT, world TEXT, policy TEXT,
                  time INTEGER, source TEXT, reason TEXT, action TEXT, value INTEGER);
              CREATE INDEX IF NOT EXISTS accountTime ON Events(account,time DESC,seq DESC);
              CREATE TABLE IF NOT EXISTS Held(account INTEGER,world TEXT,policy TEXT,item INTEGER,PRIMARY KEY(account,world,policy,item));
              """, defaults);
            setup.ExecuteNonQuery();
            using (var cmd = Command("SELECT account FROM Held")) using (var r = cmd.ExecuteReader())
                while (r.Read()) holding.Add(r.GetInt32(0));
            using var read = Command("SELECT revision,json FROM Config WHERE id=1");
            using var row = read.ExecuteReader();
            if (!row.Read()) throw new InvalidDataException("未找到分级处罚配置");
            revision = row.GetInt32(0);
            policies = PenaltyPolicy.Parse(row.GetString(1)).ToDictionary(p => p.id);
        }
        catch { db.Dispose(); throw; }
    }
    public void Dispose() { lock (gate) db.Dispose(); }
    private SqliteCommand Command(string sql, params object?[] args)
    {
        var c = db.CreateCommand();
        c.CommandText = sql;
        for (int i = 0; i < args.Length; i++) c.Parameters.AddWithValue("$" + i, args[i] ?? DBNull.Value);
        return c;
    }
    internal bool Exists(string id) { lock (gate) return policies.ContainsKey(id); }
    private void CheckVersion(int expected)
    {
        if (expected != revision) throw new ArgumentException("策略已变更，请刷新后重试");
    }
    internal void Save(int expected, string json, IEnumerable<string> references)
    {
        var next = PenaltyPolicy.Parse(json).ToDictionary(p => p.id);
        lock (gate)
        {
            CheckVersion(expected);
            if (references.Any(id => !next.ContainsKey(id))) throw new ArgumentException("策略仍被规则引用");
            using var cmd = Command("UPDATE Config SET revision=revision+1,json=$0 WHERE id=1 AND revision=$1", JsonConvert.SerializeObject(next.Values), revision);
            if (cmd.ExecuteNonQuery() != 1) throw new ArgumentException("策略版本已过期");
            policies = next; revision++; cooldown.Clear();
        }
    }
    // Fold newest first. An explicit adjustment replaces all prior contributions.
    private sealed class Counter(PenaltyPolicy p, long now)
    {
        internal int Count;
        internal long Last;
        private long anchor = now;
        internal bool Done;
        internal void Add(long t, int? value)
        {
            if (Done) return;
            if (anchor - t > p.Window) { Done = true; return; }
            if (Last == 0 && value == null) Last = t;
            Count += value ?? 1;
            if (value != null) Done = true;
            if (p.period == "连续无违规后清零") anchor = t;
        }
    }
    private Counter Read(int account, string world, PenaltyPolicy p, long now)
    {
        var counter = new Counter(p, now);
        using var cmd = Command("SELECT policy,time,value FROM Events WHERE account=$0 AND ($1 OR world=$2) ORDER BY time DESC,seq DESC", account, p.scope == "当前服务器", world);
        using var r = cmd.ExecuteReader();
        while (!counter.Done && r.Read())
            if (policies.TryGetValue(r.GetString(0), out var o) && o.Key == p.Key)
                counter.Add(r.GetInt64(1), r.IsDBNull(2) ? null : r.GetInt32(2));
        return counter;
    }
    private void Append(int account, string player, string world, string policy, long time, string source, string reason, string action, int? value = null)
    {
        using var cmd = Command("INSERT INTO Events(account,player,world,policy,time,source,reason,action,value) VALUES($0,$1,$2,$3,$4,$5,$6,$7,$8)",
            account, player, world, policy, time, source, reason, action, value);
        cmd.ExecuteNonQuery();
    }
    internal void Adjust(int expected, int account, string player, string world, string id, int before, int count, long now)
    {
        lock (gate)
        {
            CheckVersion(expected);
            if (!policies.TryGetValue(id, out var p) || account <= 0 || count is < 0 or > 99999 || count == before)
                throw new ArgumentException("玩家、策略或次数无效");
            using var check = Command("SELECT player FROM Events WHERE account=$0 ORDER BY seq DESC LIMIT 1", account);
            if (check.ExecuteScalar() as string != player || Read(account, world, p, now).Count != before)
                throw new ArgumentException("玩家或累计次数已变化，请刷新后重试");
            Append(account, player, world, id, now, "管理调整", "", before + " → " + count + " 次", count);
            cooldown.Clear();
        }
    }
    internal object Snapshot(string world, bool counts, long now)
    {
        lock (gate)
        {
            if (!counts) return new { revision, policies = policies.Values };
            var names = new Dictionary<int, string>();
            var totals = new Dictionary<(int, string), Counter>();
            var records = new Dictionary<(int, string), List<object>>();
            using var cmd = Command("SELECT account,player,world,policy,time,source,reason,action,value FROM Events ORDER BY seq DESC");
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                int a = r.GetInt32(0);
                names.TryAdd(a, r.GetString(1));
                if (!policies.TryGetValue(r.GetString(3), out var p) || p.scope == "当前世界" && r.GetString(2) != world) continue;
                var key = (a, p.Key);
                if (!totals.TryGetValue(key, out var c)) { totals[key] = c = new Counter(p, now); records[key] = []; }
                long time = r.GetInt64(4);
                c.Add(time, r.IsDBNull(8) ? null : r.GetInt32(8));
                if (records[key].Count < 30) records[key].Add(new { time, source = r.GetString(5), reason = r.GetString(6), action = r.GetString(7) });
            }
            var active = totals.Where(t => t.Value.Count > 0).Select(t => t.Key.Item1).ToHashSet();
            var rows = totals.Where(t => active.Contains(t.Key.Item1)).Select(t => new
            {
                account = t.Key.Item1,
                key = t.Key.Item2,
                count = t.Value.Count,
                events = records[t.Key]
            }).ToArray();
            return new { revision, policies = policies.Values, players = active.Select(account => new { account, player = names[account] }).ToArray(), rows };
        }
    }

    internal List<PenaltyDecision> Record(int account, string world, List<(string Id, PenaltyHit Hit)> hits, bool scan, long now)
    {
        lock (gate)
        {
            List<PenaltyDecision> result = [];
            if (account <= 0 || (hits.Count == 0 && (!scan || !holding.Contains(account)))) return result;
            var groups = hits.Where(x => policies.ContainsKey(x.Id)).GroupBy(x => policies[x.Id].Key).ToArray();
            if (cooldown.Count > 4096) foreach (var k in cooldown.Where(k => k.Value < now).Select(k => k.Key).ToArray()) cooldown.Remove(k);
            // A scan is a complete inventory snapshot. A held-slot packet is partial and
            // must never forget a different slot or turn periodic scans into new hits.
            HashSet<(string, int)> prior = [];
            if (holding.Contains(account) && (scan || hits.Any(x => x.Hit.Item > 0)))
            {
                using var q = Command("SELECT policy,item FROM Held WHERE account=$0 AND world=$1", account, world);
                using var r = q.ExecuteReader();
                while (r.Read()) prior.Add((r.GetString(0), r.GetInt32(1)));
            }
            var current = scan ? new HashSet<(string, int)>() : new HashSet<(string, int)>(prior);
            List<(string Key, PenaltyDecision Decision)> pending = [];
            foreach (var g in groups)
            {
                var items = g.DistinctBy(x => (x.Id, x.Hit.Item)).ToList();
                var first = items.FirstOrDefault(x => !prior.Contains((x.Id, x.Hit.Item)));
                bool fresh = first.Hit != null;
                if (!fresh) first = items[0];
                var p = policies[first.Id];
                var h = first.Hit!;
                var ck = (account, p.Key, p.scope == "当前世界" ? world : "");
                if (h.Item == 0 && cooldown.TryGetValue(ck, out var until) && now < until) continue;
                var c = Read(account, world, p, now);
                if (h.Item == 0 && c.Last > 0 && now - c.Last < p.merge * 1000L)
                {
                    cooldown[ck] = c.Last + p.merge * 1000L; continue;
                }
                int count = c.Count + (fresh ? 1 : 0);
                var d = new PenaltyDecision(p, p.At(count), count, fresh, h);
                // Shared counters advance once. When several linked rules match,
                // use the strongest level among them, never their list order.
                if (items.Count > 1)
                {
                    d = items.Select(x =>
                    {
                        var o = policies[x.Id];
                        return new PenaltyDecision(o, o.At(count), count, fresh, x.Hit);
                    }).OrderByDescending(x => x.Level.Method == "ban" ? (x.Level.Minutes == 0 ? int.MaxValue : x.Level.Minutes + 1) : x.Level.Method == "kick" ? 1 : 0)
                    .ThenByDescending(x => x.Take).First();
                }
                result.Add(d);
                if (fresh) pending.Add((p.Key, d));
                foreach (var x in items.Where(x => x.Hit.Item > 0))
                    current.Add((x.Id, x.Hit.Item));
            }
            bool update = !prior.SetEquals(current);
            if (update || pending.Count > 0)
            {
                using var begin = Command("BEGIN IMMEDIATE"); begin.ExecuteNonQuery();
                try
                {
                    if (update)
                    {
                        using var clear = Command("DELETE FROM Held WHERE account=$0 AND world=$1", account, world);
                        clear.ExecuteNonQuery();
                        foreach (var (id, item) in current)
                        {
                            using var add = Command("INSERT INTO Held VALUES($0,$1,$2,$3)", account, world, id, item);
                            add.ExecuteNonQuery();
                        }
                    }
                    foreach (var (_, d) in pending)
                    {
                        var h = d.Hit;
                        Append(account, h.Player, world, d.Policy.id, now, h.Source, h.Detail,
                            (d.Take ? "没收并" : "") + d.Level.Label);
                    }
                    using var commit = Command("COMMIT"); commit.ExecuteNonQuery();
                }
                catch { using var undo = Command("ROLLBACK"); undo.ExecuteNonQuery(); throw; }
                if (current.Count > 0) holding.Add(account); else if (scan) holding.Remove(account);
                foreach (var (key, d) in pending) if (d.Policy.merge > 0)
                    cooldown[(account, key, d.Policy.scope == "当前世界" ? world : "")] = now + d.Policy.merge * 1000L;
            }
            return result;
        }
    }
    // A confirmed removal ends continuous possession even on held-only servers.
    internal void Removed(int account, string world, IEnumerable<(string, int)> removed)
    {
        lock (gate)
        {
            foreach (var (id, item) in removed.Distinct())
            {
                using var cmd = Command("DELETE FROM Held WHERE account=$0 AND world=$1 AND policy=$2 AND item=$3", account, world, id, item);
                cmd.ExecuteNonQuery();
            }
        }
    }
    internal PenaltyPolicy? Policy(string method)
    {
        lock (gate) return method.StartsWith("tier:", StringComparison.Ordinal) && policies.TryGetValue(method[5..], out var p) ? p : null;
    }
}
