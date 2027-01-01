using System.Collections.Concurrent;
using System.Reflection;
using TShockAPI;
using TShockAPI.DB;
using TShockData;

internal static class Checks
{
    private static int assertions;
    private static void Check(bool value, string message)
    {
        assertions++;
        if (!value) throw new Exception(message);
    }
    private static UserAccount Account(string name = "真实账号", int id = 17) => new()
    {
        ID = id, Name = name, UUID = "account-uuid",
        KnownIps = "[\"192.0.2.1\",\"192.0.2.1\",\"127.0.0.1\",\"::1\",\"::ffff:127.0.0.1\",\"not-an-ip\",\"\",\"0.0.0.0\",\"::\"]"
    };
    private static TSPlayer Player(UserAccount? account = null) => new()
    {
        Index = 0, Name = "昵称", Account = account, IsLoggedIn = account != null,
        UUID = "connection-uuid", IP = "192.0.2.2", ConnectionAlive = true
    };
    private static void Reset()
    {
        TShock.Bans = new(); TShock.UserAccounts = new(); TShock.Players = new TSPlayer?[4];
        TShock.Log = new(); TShock.Utils = new(); Commands.Calls.Clear(); PacketDropManager.Calls = 0;
    }
    private static void Wait(Func<bool> predicate)
    {
        if (!SpinWait.SpinUntil(predicate, TimeSpan.FromSeconds(5))) throw new Exception("punishment worker timed out");
    }
    private static void Disconnect(TSPlayer player, AntiCheatBan.Target target, AntiCheatBan.Result result)
        => typeof(ViolationExecutor).GetMethod("DisconnectBannedPlayer", BindingFlags.Static | BindingFlags.NonPublic)!
            .Invoke(null, new object[] { player, target, "测试", result });

    public static void Main()
    {
        var api = typeof(ViolationExecutor);
        Check(api.GetMethod("ExecuteViolation", new[] { typeof(TSPlayer), typeof(string), typeof(string),
            typeof(int), typeof(string), typeof(int), typeof(int), typeof(int), typeof(int) }) != null,
            "legacy single violation entry point");
        Check(api.GetMethod("ExecuteViolations", new[] { typeof(TSPlayer), typeof(string),
            typeof(List<ViolationEntry>), typeof(string), typeof(int) }) != null,
            "legacy aggregate violation entry point");
        foreach (int minutes in new[] { 0, 60, 1440, 17, 4320, BanDuration.MaxMinutes })
        {
            string json = $"{{\"id\":42,\"method\":\"ban\",\"banDurationMinutes\":{minutes}}}";
            var itemRule = Newtonsoft.Json.JsonConvert.DeserializeObject<RestrictedItem>(json)!;
            var projRule = Newtonsoft.Json.JsonConvert.DeserializeObject<RestrictedProj>(json)!;
            Check(itemRule.BanDurationMinutes == minutes && projRule.BanDurationMinutes == minutes, "both rule models read duration " + minutes);
            Check(Newtonsoft.Json.JsonConvert.DeserializeObject<RestrictedItem>(Newtonsoft.Json.JsonConvert.SerializeObject(itemRule))!.BanDurationMinutes == minutes,
                "item duration survives serialization");
            Check(Newtonsoft.Json.JsonConvert.DeserializeObject<RestrictedProj>(Newtonsoft.Json.JsonConvert.SerializeObject(projRule))!.BanDurationMinutes == minutes,
                "projectile duration survives serialization");
        }
        Check(Newtonsoft.Json.JsonConvert.DeserializeObject<RestrictedItem>("{\"id\":42,\"method\":\"ban\"}")!.BanDurationMinutes == 0
            && Newtonsoft.Json.JsonConvert.DeserializeObject<RestrictedProj>("{\"id\":42,\"method\":\"ban\"}")!.BanDurationMinutes == 0, "legacy bans remain permanent");
        foreach (string invalid in new[] { "-1", "5256001", "1.5", "null", "\"60\"", "true", "[]", "{}" })
        {
            string json = "{\"id\":42,\"method\":\"ban\",\"banDurationMinutes\":" + invalid + "}";
            bool itemRejected = false, projRejected = false;
            try { Newtonsoft.Json.JsonConvert.DeserializeObject<RestrictedItem>(json); } catch (Newtonsoft.Json.JsonException) { itemRejected = true; }
            try { Newtonsoft.Json.JsonConvert.DeserializeObject<RestrictedProj>(json); } catch (Newtonsoft.Json.JsonException) { projRejected = true; }
            Check(itemRejected && projRejected, "reject invalid duration instead of silently issuing a permanent ban: " + invalid);
        }
        foreach (int minutes in new[] { 60, 1440, 17, 4320 })
        {
            Reset();
            var temporary = AntiCheatBan.Execute(AntiCheatBan.Capture(Player(Account()), "temporary"), "test", minutes);
            Check(temporary.Success && temporary.ActionWord.Contains(BanDuration.Label(minutes)), "temporary success shows selected duration");
            Check(TShock.Bans.Bans.Count == 5 && TShock.Bans.Bans.Values.All(b => b.BanDateTime.Kind == DateTimeKind.Utc
                && b.ExpirationDateTime.Kind == DateTimeKind.Utc && b.ExpirationDateTime - b.BanDateTime == TimeSpan.FromMinutes(minutes)),
                "all account, UUID and IP identifiers receive exact UTC expiry: " + minutes);
            Check(TShock.Bans.Bans.Values.Select(b => b.ExpirationDateTime).Distinct().Count() == 1, "all identifiers share one expiry instant");
        }
        Reset();
        Check(!AntiCheatBan.Execute(AntiCheatBan.Capture(Player(Account()), "bad"), "test", -1).Success && TShock.Bans.Attempts == 0, "invalid runtime duration cannot create a permanent ban");
        Check(BanDuration.Longest(new[] { 60, 1440, 5 }) == 1440 && BanDuration.Longest(new[] { 60, 0, 1440 }) == 0, "aggregate longest duration, permanent wins");

        Reset();
        var account = Account(); var player = Player(account);
        var target = AntiCheatBan.Capture(player, player.Name);
        var result = AntiCheatBan.Execute(target, "reason \"quoted\" \\ with spaces");
        Check(result.Success && result.Applied == 5 && result.Requested == 5, "account, both UUIDs, current and deduplicated historic IP are banned");
        Check(TShock.Bans.Bans.Values.All(b => b.BanningUser == "AntiCheat" && b.ExpirationDateTime == DateTime.MaxValue && b.BanDateTime.Kind == DateTimeKind.Utc), "native permanent UTC bans with plugin operator");
        Check(TShock.Bans.Bans.Values.All(b => b.Reason == "reason \"quoted\" \\ with spaces"), "reason is data, never command syntax");
        Check(TShock.Bans.Bans.Values.All(b => !b.Identifier.Contains("127.0.0.1") && b.Identifier != "uuid:"), "loopback, invalid and empty identifiers excluded");
        Check(Commands.Calls.IsEmpty, "no command dispatch");
        var before = TShock.Bans.Attempts;
        Check(AntiCheatBan.Execute(target, "repeat").Success && TShock.Bans.Attempts == before, "repeated permanent punishment does not duplicate records");

        Reset(); account = Account("123", 999); TShock.UserAccounts.Accounts.Add(account);
        TShock.UserAccounts.Accounts.Add(Account("different-account", 123));
        result = AntiCheatBan.Execute(AntiCheatBan.Capture(null, "123"), "offline");
        Check(result.Success && TShock.Bans.Bans.Values.Any(b => b.Identifier == "acc:123"), "numeric offline name resolves by name");
        Check(!TShock.Bans.Bans.Values.Any(b => b.Identifier == "acc:different-account"), "numeric name cannot ban somebody with matching ID");
        foreach (var name in new[] { "张 三", "A\" B\\C", "-id", "-name", "{itemtag}" })
        {
            Reset(); TShock.UserAccounts.Accounts.Add(Account(name));
            result = AntiCheatBan.Execute(AntiCheatBan.Capture(null, name), "offline");
            Check(result.Success && TShock.Bans.Bans.Values.Any(b => b.Identifier == "acc:" + name), "literal special name: " + name);
        }

        Reset(); TShock.UserAccounts.Accounts.Add(Account("CaseName"));
        Check(AntiCheatBan.Execute(AntiCheatBan.Capture(null, "casename"), "case").Success, "unique case-insensitive offline fallback");
        Reset(); TShock.UserAccounts.Accounts.Add(Account("CASE", 1)); TShock.UserAccounts.Accounts.Add(Account("Case", 2));
        Check(!AntiCheatBan.Execute(AntiCheatBan.Capture(null, "case"), "ambiguous").Success && TShock.Bans.Attempts == 0, "ambiguous case match fails closed");
        Check(AntiCheatBan.Execute(AntiCheatBan.Capture(null, "CASE"), "exact").Success, "exact match wins over case ambiguity");
        Reset(); Check(!AntiCheatBan.Execute(AntiCheatBan.Capture(null, "missing"), "offline").Success && TShock.Bans.Attempts == 0, "missing offline account never creates speculative account bans");

        Reset(); player = Player(); player.Name = "victim"; player.Account = Account("victim"); player.IsLoggedIn = false;
        TShock.UserAccounts.Accounts.Add(Account("victim"));
        result = AntiCheatBan.Execute(AntiCheatBan.Capture(player, player.Name), "guest");
        Check(result.Success && TShock.Bans.Bans.Values.All(b => !b.Identifier.StartsWith("acc:")), "unauthenticated nickname cannot ban an existing account");
        Reset(); account = Account(); account.KnownIps = "{broken";
        result = AntiCheatBan.Execute(AntiCheatBan.Capture(Player(account), "bad history"), "test");
        Check(result.Success && TShock.Log.Errors.Any(e => e.Contains("历史 IP")), "bad historical IP JSON retains account and connection protection with warning");
        Reset(); player = Player(); player.UUID = ""; player.IP = "127.0.0.1";
        Check(!AntiCheatBan.Execute(AntiCheatBan.Capture(player, "empty"), "test").Success, "no usable identity cannot claim success");
        Reset(); player = Player(); player.IP = "::ffff:192.0.2.10";
        Check(AntiCheatBan.Execute(AntiCheatBan.Capture(player, "mapped"), "test").Success && TShock.Bans.Bans.Values.Any(b => b.Identifier == "ip:192.0.2.10"), "mapped IPv4 normalized");

        foreach (var mode in new[] { "reject", "throw", "null", "temporary", "uncommitted" })
        {
            Reset(); TShock.Bans.Mode = mode;
            result = AntiCheatBan.Execute(AntiCheatBan.Capture(Player(Account()), "failure"), "test");
            Check(!result.Success && result.ActionWord != "已封禁" && !string.IsNullOrWhiteSpace(result.Error), "failure result: " + mode);
            Check(TShock.Bans.Attempts == 5, "remaining identifiers attempted after failure: " + mode);
        }
        Reset(); TShock.Bans.RejectedPrefixes.Add("ip:");
        result = AntiCheatBan.Execute(AntiCheatBan.Capture(Player(Account()), "partial"), "test");
        Check(!result.Success && result.Applied == 3 && result.Requested == 5 && result.ActionWord == "封禁未完整完成", "partial writes reported with actual counts");

        Reset(); player = Player(Account()); target = AntiCheatBan.Capture(player, "snapshot");
        player.Account!.Name = "changed"; player.Account.UUID = "changed-account"; player.UUID = "changed-connection"; player.IP = "192.0.2.99";
        result = AntiCheatBan.Execute(target, "snapshot");
        Check(result.Success && TShock.Bans.Bans.Values.Any(b => b.Identifier == "acc:真实账号") && TShock.Bans.Bans.Values.All(b => !b.Identifier.Contains("changed") && b.Identifier != "ip:192.0.2.99"), "immutable identity captured before asynchronous work");

        foreach (var change in new[] { "slot", "account", "uuid", "ip", "disconnected" })
        {
            Reset(); player = Player(Account()); target = AntiCheatBan.Capture(player, player.Name); TShock.Players[0] = player;
            switch (change)
            {
                case "slot": TShock.Players[0] = Player(Account("replacement", 88)); break;
                case "account": player.Account = Account("replacement", 88); break;
                case "uuid": player.UUID = "other"; break;
                case "ip": player.IP = "192.0.2.9"; break;
                case "disconnected": player.ConnectionAlive = false; break;
            }
            Disconnect(player, target, new(true, 1, 1, null));
            Check(player.Kicks == 0 && PacketDropManager.Calls == 0, "late worker does not affect changed session: " + change);
        }

        foreach (var entry in new[] { "aggregate", "item", "projectile" })
        {
            Reset(); player = Player(Account()); TShock.Players[0] = player;
            if (entry == "aggregate") ViolationExecutor.ExecuteViolations(player, "BAN", new() { new() { ItemId = 4444, ItemName = "女巫扫帚", FoundStack = 1, AllowedStack = 1 } });
            else ViolationExecutor.ExecuteViolation(player, "ban", itemId: entry == "item" ? 4956 : 0, itemName: "天顶剑", projId: entry == "projectile" ? 857 : 0, stack: 1, allowedStack: 1);
            Wait(() => Volatile.Read(ref player.Kicks) == 1);
            Check(TShock.Bans.Bans.Count == 5 && Commands.Calls.IsEmpty, entry + " uses internal persistent bans");
            Check(TShock.Utils.Messages.Count == 1 && TShock.Utils.Messages.Single().Contains("已封禁"), entry + " emits one success broadcast after writes");
            Check(TShock.Utils.BansAtBroadcast.Single() == 5, entry + " never announces success before persistence");
        }
        foreach (var entry in new[] { "aggregate", "item", "projectile", "offline" })
        {
            Reset(); player = Player(Account()); TShock.Players[0] = player;
            if (entry == "aggregate") ViolationExecutor.ExecuteViolations(player, "ban", new() { new() { ItemId = 42, FoundStack = 1 } }, banDurationMinutes: 1440);
            else if (entry == "offline")
            {
                TShock.UserAccounts.Accounts.Add(Account());
                ViolationExecutor.ExecuteViolation("真实账号", "ban", itemId: 42, banDurationMinutes: 1440);
            }
            else ViolationExecutor.ExecuteViolation(player, "ban", itemId: entry == "item" ? 42 : 0, projId: entry == "projectile" ? 857 : 0, banDurationMinutes: 1440);
            if (entry == "offline") Wait(() => TShock.Log.Errors.Any(e => e.Contains("已封禁")));
            else Wait(() => Volatile.Read(ref player.Kicks) == 1);
            Check(TShock.Bans.Bans.Count > 0 && TShock.Bans.Bans.Values.All(b => b.ExpirationDateTime - b.BanDateTime == TimeSpan.FromHours(24)), entry + " passes rule duration to native bans");
        }
        Reset(); TShock.UserAccounts.Accounts.Add(Account("123"));
        ViolationExecutor.ExecuteViolation("123", "ban", itemId: 4956, itemName: "天顶剑", stack: 1);
        Wait(() => TShock.Log.Errors.Any(e => e.Contains("已封禁")));
        Check(TShock.Bans.Bans.Values.Any(b => b.Identifier == "acc:123") && Commands.Calls.IsEmpty, "offline entry uses internal bans");

        Reset(); TShock.Bans.Mode = "reject"; player = Player(Account()); TShock.Players[0] = player;
        ViolationExecutor.ExecuteViolation(player, "ban", itemId: 4956, itemName: "天顶剑", stack: 1);
        Wait(() => TShock.Log.Errors.Any(e => e.Contains("已踢出")));
        Check(TShock.Utils.Messages.All(m => !m.Contains("已封禁")) && TShock.Utils.Messages.Single().Contains("封禁失败"), "rejected ban never announces success");
        Check(TShock.Log.Errors.Any(e => e.Contains("denied by hook")) && TShock.Log.Errors.All(e => !e.Contains("已封禁")), "rejection reason retained without misleading success log");
        Check(player.Kicks == 1 && TShock.Bans.Bans.IsEmpty, "rejected ban still disconnects the offending connection");

        Reset(); player = Player(Account()); TShock.Players[0] = player;
        ViolationExecutor.ExecuteViolation(player, "/bc \"{playername} {itemtag}\"", itemId: 42, stack: 2);
        Wait(() => TShock.Log.Errors.Any(e => e.Contains("违规记录")));
        Check(Commands.Calls.Single().Contains("[i/s2:42]") && TShock.Bans.Bans.IsEmpty, "unrelated custom commands retain existing behavior");
        Reset(); player = Player(Account()); TShock.Players[0] = player;
        ViolationExecutor.ExecuteViolations(player, "log", new() {
            new() { ItemId = 29, FoundStack = 500, AllowedStack = 500 },
            new() { ItemId = 4956, FoundStack = 1, AllowedStack = 1 },
            new() { ItemId = 29, FoundStack = 600, AllowedStack = 500 } });
        Wait(() => TShock.Utils.Messages.Count == 1);
        Check(TShock.Utils.Messages.Single().Contains("持有违禁品[i:4956]×1，持有[i:29]×1100（2 格合计），超过当前阶段合理值，已记录。"), "separate one-item bans and excess in a single announcement");
        Reset(); player = Player(Account()); TShock.Players[0] = player;
        ViolationExecutor.ExecuteOnlineViolation(player, "kick", projId: 857, operation: "弹幕伤害超限");
        Wait(() => Volatile.Read(ref player.Kicks) == 1);
        Check(TShock.Utils.Messages.Single().Contains("发射「第一分形」，弹幕伤害异常，已踢出。"), "fixed damage announcement");
        Console.WriteLine($"internal ban checks passed ({assertions} assertions)");
    }
}

namespace TShockAPI.DB
{
    public class UserAccount { public int ID; public string Name = "", UUID = "", KnownIps = ""; }
    public class Ban { public string Identifier = "", Reason = "", BanningUser = ""; public DateTime BanDateTime, ExpirationDateTime; }
    public class AddBanResult { public Ban? Ban; public string Message = ""; }
}
namespace TShockAPI
{
    public class TSPlayer
    {
        public int Index, Kicks; public string Name = "", UUID = "", IP = ""; public bool IsLoggedIn, ConnectionAlive = true;
        public UserAccount? Account; public static TSPlayer Server = new();
        public bool Kick(string reason, bool force = false, bool silent = false)
        { ConnectionAlive = false; Interlocked.Increment(ref Kicks); return true; }
    }
    public class AccountManager
    {
        public List<UserAccount> Accounts = new();
        public UserAccount? GetUserAccountByName(string name) => Accounts.SingleOrDefault(a => a.Name == name);
        public List<UserAccount> GetUserAccounts() => Accounts;
    }
    public class BanManager
    {
        public ConcurrentDictionary<int, Ban> Bans = new(); public string Mode = ""; public int Attempts;
        public HashSet<string> RejectedPrefixes = new();
        public AddBanResult? InsertBan(string identifier, string reason, string op, DateTime now, DateTime end)
        {
            Interlocked.Increment(ref Attempts);
            if (Mode == "throw") throw new Exception("database is locked");
            if (Mode == "null") return null;
            if (Mode == "reject" || RejectedPrefixes.Any(identifier.StartsWith)) return new() { Message = "denied by hook" };
            var ban = new Ban { Identifier = identifier, Reason = reason, BanningUser = op, BanDateTime = now,
                ExpirationDateTime = Mode == "temporary" ? now.AddMinutes(1) : end };
            if (Mode != "uncommitted") Bans[Attempts] = ban;
            return new() { Ban = ban };
        }
    }
    public class Logger
    {
        public ConcurrentQueue<string> Errors = new();
        public void ConsoleError(string value) => Errors.Enqueue(value);
        public void ConsoleInfo(string value) { }
    }
    public class Utils
    {
        public ConcurrentQueue<string> Messages = new(); public ConcurrentQueue<int> BansAtBroadcast = new();
        public void Broadcast(string message, Microsoft.Xna.Framework.Color color)
        { BansAtBroadcast.Enqueue(TShock.Bans.Bans.Count); Messages.Enqueue(message); }
    }
    public static class TShock
    {
        public static BanManager Bans = new(); public static AccountManager UserAccounts = new();
        public static TSPlayer?[] Players = new TSPlayer?[4]; public static Logger Log = new(); public static Utils Utils = new();
    }
    public static class Commands
    {
        public static ConcurrentQueue<string> Calls = new();
        public static bool HandleCommand(TSPlayer player, string cmd) { Calls.Enqueue(cmd); return true; }
    }
}
namespace Microsoft.Xna.Framework { public struct Color { public static Color Red => new(); } }
namespace Terraria { public static class Lang { public static string GetProjectileNameValue(int id) => "第一分形"; } }
namespace TShockData
{
    public static class AntiCheat
    {
        public static string GetItemName(int id) => "物品" + id;
        public static string GetProjectileName(int id) => "第一分形";
    }
    public static class PacketDropManager
    {
        public static int Calls; public static int[] CheatOutputTypes = new[] { 1 };
        public static void Drop(TSPlayer player, int[] types) => Interlocked.Increment(ref Calls);
    }
}
