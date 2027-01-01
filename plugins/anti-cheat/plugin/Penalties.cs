using Microsoft.Xna.Framework;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using TShockAPI;

namespace TShockData;

internal static class Penalties
{
    private const string Bridge = "tsweb.anti-cheat.report.v1";
    private static PenaltyStore? store;
    private static readonly Func<TSPlayer, string, string, string, int> receiver = Report;
    internal static readonly object ConfigGate = new();
    private static PenaltyStore Store => store ?? throw new InvalidOperationException("分级处罚存储不可用");
    private static string World => Main.ActiveWorldFileData?.UniqueId.ToString("N") ?? Main.worldID.ToString();
    private static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    internal static int Generation { get; private set; }

    internal static void Start()
    {
        using var reader = new StreamReader(typeof(Penalties).Assembly.GetManifestResourceStream("penalties.json")!);
        try { store = new PenaltyStore(Path.Combine(TShock.SavePath, "AntiCheatPenalties.sqlite"), reader.ReadToEnd()); }
        catch (Exception ex) { TShock.Log.ConsoleError("[分级处罚] 初始化失败，固定规则仍可用：" + ex.Message); return; }
        AppDomain.CurrentDomain.SetData(Bridge, receiver);
    }
    internal static void Stop()
    {
        if (ReferenceEquals(AppDomain.CurrentDomain.GetData(Bridge), receiver)) AppDomain.CurrentDomain.SetData(Bridge, null);
        var old = Interlocked.Exchange(ref store, null);
        old?.Dispose();
    }
    internal static bool Tier(string? m) => m?.StartsWith("tier:", StringComparison.OrdinalIgnoreCase) == true;
    internal static bool Valid(string? m) => !Tier(m) || Store.Exists(m![5..]);
    private static IEnumerable<string> Referenced() =>
        AntiCheat.GetConfig().Restrictions.SelectMany(g => g.Items).Select(r => r.Method)
        .Concat(AntiCheat.GetProjConfig().Restrictions.SelectMany(g => g.Projectiles).Select(r => r.Method))
        .Append(AntiCheat.GetProjConfig().DamageMethod).Where(Tier).Select(m => m[5..]);

    internal static object Api(RestRequestArgs args)
    {
        try
        {
            var world = World;
            var op = args.Parameters["op"] ?? "list";
            if (op != "list" && op != "counts")
            {
                var data = JObject.Parse(args.Parameters["payload"] ?? "{}");
                if (op == "report")
                {
                    var id = (int)data["account"]!;
                    var player = TShock.Players.FirstOrDefault(p => p?.Active == true && p.IsLoggedIn && p.Account?.ID == id);
                    int n = player == null ? -1 : ReportAccount(player, id, (string)data["id"]!, (string)data["source"]!, (string)data["reason"]!);
                    return n < 0 ? new { status = 400, error = "上报失败，请检查登录账号、策略及来源" } : (object)new { status = 200, count = n, merged = n == 0 };
                }
                int revision = (int)data["revision"]!;
                if (op == "adjust")
                {
                    if ((string?)data["world"] != world) throw new ArgumentException("世界已变更，请刷新");
                    Store.Adjust(revision, (int)data["account"]!, (string)data["player"]!, world, (string)data["id"]!,
                        (int)data["before"]!, (int)data["count"]!, Now);
                }
                else if (op == "save")
                {
                    lock (ConfigGate)
                    {
                        Store.Save(revision, data["policies"]!.ToString(), Referenced());
                        Generation++;
                    }
                }
                else throw new ArgumentException("未知操作");
            }
            return new { status = 200, api = 1, world, config = Store.Snapshot(world, op is "counts" or "adjust", Now) };
        }
        catch (Exception ex) { return new { status = 400, error = ex.Message }; }
    }
    private static bool Current(TSPlayer? player, int account) => player != null && player.Active && player.IsLoggedIn &&
        player.Account?.ID == account && account > 0 && player.Index >= 0 && player.Index < TShock.Players.Length &&
        ReferenceEquals(player, TShock.Players[player.Index]);

    private static int Report(TSPlayer player, string id, string source, string reason) =>
        ReportAccount(player, player?.Account?.ID ?? 0, id, source, reason);
    private static int ReportAccount(TSPlayer? player, int account, string id, string source, string reason)
    {
        try
        {
            int a = account;
            if (!Current(player, a) || string.IsNullOrWhiteSpace(source) || source.Length > 40 || source.Any(char.IsControl) ||
                string.IsNullOrWhiteSpace(reason) || reason.Length > 180 || reason.Any(char.IsControl) || !Store.Exists(id)) return -1;
            var hit = new PenaltyHit(a, player!.Name, World, source, reason);
            var decisions = Store.Record(a, hit.World, [(id, hit)], false, Now);
            if (decisions.Count == 0) return 0;
            Finish(player, decisions, 0);
            return decisions[0].Count;
        }
        catch (Exception e) { TShock.Log.ConsoleError("[分级处罚] " + e.Message); return -1; }
    }

    internal static int Rank(string method, int minutes) => method.ToLowerInvariant() switch
    {
        "ban" => minutes == 0 ? int.MaxValue : minutes + 1,
        "kick" => 1,
        _ => 0
    };
    // Fixed rules still run independently. At most one disconnect or ban wins this event.
    private static bool Finish(TSPlayer? player, List<PenaltyDecision> results, int fixedRank)
    {
        var fresh = results.Where(d => d.New).OrderByDescending(d => Rank(d.Level.Method, d.Level.Minutes)).ToArray();
        int best = fresh.Length == 0 ? 0 : Rank(fresh[0].Level.Method, fresh[0].Level.Minutes);
        bool wins = best > 0 && best >= fixedRank;
        foreach (var d in fresh.Reverse())
        {
            var h = d.Hit;
            var level = d.Level;
            if (Rank(level.Method, level.Minutes) > 0 && (!wins || !ReferenceEquals(d, fresh[0]))) continue;
            try
            {
                bool online = Current(player, h.Account);
                if (player != null && !online) continue;
                var target = AntiCheatBan.Capture(player, h.Player);
                var reason = d.Policy.name + "，累计 " + d.Count + " 次，" + h.Detail;
                string? actual = null;
                AntiCheatBan.Result? ban = null;
                if (level.Method == "ban")
                {
                    if (!online && TShock.UserAccounts.GetUserAccountByName(h.Player)?.ID != h.Account) continue;
                    ban = ViolationExecutor.ExecuteBan(target, reason, level.Minutes);
                    if (!ban.Success) actual = ban.ActionWord;
                }
                else if (level.action == "触发命令")
                {
                    var command = ViolationExecutor.ReplacePlaceholders(level.Method, h.Player, h.Item, h.ItemName, h.Proj, h.Stack);
                    ViolationExecutor.ExecuteCommand(command);
                }
                else if (!online && level.Method == "kick") actual = "离线，仅记录";
                AntiCheatLog.Record(h.Player, h.Account, h.Item > 0 ? "item" : h.Proj > 0 ? "proj" : "penalty", level.action == "警告" ? "warn" : level.action == "触发命令" ? "command" : level.Method,
                    reason + "，" + (actual ?? level.Label), h.Item, h.ItemName, h.Proj);
                if (!online || !Current(player, h.Account)) continue;
                if (level.announce) TShock.Utils.Broadcast("[反作弊] " + d.Message(actual, announcement: true), Color.OrangeRed);
                if (level.whisper) player!.SendMessage("[反作弊] " + d.Message(actual), Color.OrangeRed);
                if (ban != null) ViolationExecutor.DisconnectBannedPlayer(player, target, reason, ban);
                else if (level.Method == "kick")
                {
                    PacketDropManager.Drop(player!, PacketDropManager.CheatOutputTypes);
                    player!.Kick(reason, true, true);
                }
            }
            catch (Exception ex) { TShock.Log.ConsoleError("[分级处罚] 执行失败: " + ex.Message); }
        }
        return wins;
    }

    private static List<PenaltyDecision> Record(int account, List<(string, PenaltyHit)> hits, bool scan)
    {
        try { return Store.Record(account, World, hits, scan, Now); }
        catch (Exception ex) { TShock.Log.ConsoleError("[分级处罚] 累计失败: " + ex.Message); return []; }
    }
    internal static void ReleaseHeld(TSPlayer player, int slot, RestrictedItem[] old)
    {
        try
        {
            var inventory = InventoryReader.GetOnlinePlayerInventory(player);
            if (inventory == null || inventory.Count == 0) return;
            Store.Removed(player.Account.ID, World, old.Where(rule => !inventory.Any(x => x.slot != slot && x.netID == rule.ID && x.stack >= rule.Stack))
                .Select(rule => (rule.Method[5..], rule.ID)));
        }
        catch (Exception ex) { TShock.Log.ConsoleError("[分级处罚] 手持状态更新失败：" + ex.Message); }
    }

    internal static bool Items(TSPlayer? player, int account, List<CheatResult> rows, bool global, bool scan,
        Action<List<CheatResult>>? confiscate, string reason = "持有违禁物品")
    {
        var tier = rows.Where(r => Tier(r.Method)).ToList();
        if (tier.Count == 0)
        {
            if (scan && account > 0 && store != null) Record(account, [], true);
            if (global && rows.Count > 0) confiscate?.Invoke(rows);
            return global && rows.Count > 0;
        }
        var hits = tier.Select(r => (r.Method[5..], new PenaltyHit(account, r.PlayerName, World, "物品", reason,
            r.ItemID, r.ItemName, r.FoundStack, Global: global, CanTake: confiscate != null, Threshold: r.AllowedStack))).ToList();
        var decisions = player == null || Current(player, account) ? Record(account, hits, scan) : [];
        // Count once per shared group, but never let a different item's loot setting
        // decide whether this slot should be cleared.
        var counts = decisions.ToDictionary(d => d.Policy.Key, d => d.Count);
        var removed = rows.Where(r => !Tier(r.Method) ? global :
            store?.Policy(r.Method) is { } policy && counts.TryGetValue(policy.Key, out var n) &&
            policy.At(n).Take(global)).ToList();
        if (removed.Count > 0 && confiscate != null)
        {
            confiscate(removed);
            if (!scan && player != null)
            {
                var cleared = removed.Where(r => Tier(r.Method)).Select(r => (r.Method[5..], r.ItemID));
                try { Store.Removed(account, World, cleared); }
                catch (Exception ex) { TShock.Log.ConsoleError("[分级处罚] 清除手持记录失败：" + ex.Message); }
            }
        }
        rows.RemoveAll(r => Tier(r.Method));
        if (Finish(player, decisions, rows.Select(r => Rank(r.Method, r.BanDurationMinutes)).DefaultIfEmpty().Max()))
            rows.RemoveAll(r => Rank(r.Method, r.BanDurationMinutes) > 0);
        return removed.Count > 0;
    }
    internal static bool Projectiles(TSPlayer player, int type, List<string> methods, int fixedRank, bool damage = false)
    {
        if (methods.Count == 0) return false;
        int account = player.Account?.ID ?? 0;
        if (!Current(player, account)) return false;
        var hit = new PenaltyHit(account, player.Name, World, "弹幕", damage ? "弹幕伤害超限" : "发射受限弹幕", Proj: type, ProjName: AntiCheat.GetProjectileName(type));
        return Finish(player, Record(account, methods.Select(m => (m[5..], hit)).ToList(), false), fixedRank);
    }
}
