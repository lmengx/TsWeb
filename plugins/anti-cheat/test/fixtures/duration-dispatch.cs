using System.ComponentModel;
using TShockData;
using TShockAPI;

static class DurationDispatchChecks
{
    static int checks;
    static void Check(bool value, string message) { checks++; if (!value) throw new Exception(message); }
    static void Main()
    {
        ItemRestrict.Initialize();
        foreach (var durations in new[] { new[] { 60, 1440 }, new[] { 1440, 60 }, new[] { 60, 0 }, new[] { 0, 1440 }, new[] { 60, 60 } })
        foreach (string entry in new[] { "projectile", "drop", "chest", "offline" })
        {
            ViolationExecutor.Calls.Clear(); AntiCheatLog.Count = 0;
            var player = new TSPlayer();
            ItemDetection.Rules = durations.Select(n => new RestrictedItem { ID = 42, Method = "ban", BanDurationMinutes = n }).ToList();
            int expected = durations.Contains(0) ? 0 : durations.Max();
            switch (entry)
            {
                case "projectile":
                    AntiCheat.ProjConfig = new() { Enabled = true, Restrictions = [new() { Projectiles = durations
                        .Select(n => new RestrictedProj { ID = 42, Method = "ban", BanDurationMinutes = n }).ToList() }] };
                    ProjDetection.RefreshRestrictedProjectiles();
                    Check(ProjDetection.CheckProjectile(player, 42, 1), "matched projectile is restricted");
                    break;
                case "drop":
                    var drop = new GetDataHandlers.ItemDropEventArgs { Player = player, Type = 42, Stacks = 5 };
                    GetDataHandlers.ItemDrop.Invoke(drop);
                    Check(drop.Handled, "drop remains blocked");
                    break;
                case "chest":
                    var chest = new GetDataHandlers.ChestItemEventArgs { Player = player, Type = 42, Stacks = 5 };
                    GetDataHandlers.ChestItemChange.Invoke(chest);
                    Check(chest.Handled, "chest remains blocked");
                    break;
                case "offline":
                    InventoryReader.Items = [new(42, 5, 0), new(43, 5, 1)];
                    Check(ItemDetection.ScanOfflinePlayer(17, "offline").Count == 4, "all offline slots and rule evidence retained");
                    break;
            }
            Check(ViolationExecutor.Calls.Count == 1 && ViolationExecutor.Calls[0] == ("ban", expected),
                $"{entry}: one strongest ban independent of order ({string.Join(',', durations)})");
            Check(AntiCheatLog.Count == (entry == "offline" ? 4 : 2), entry + ": each matched rule still audited");
        }
        ViolationExecutor.Calls.Clear();
        Check(ItemDetection.ScanOfflinePlayer(17, "offline", false).Count == 4 && ViolationExecutor.Calls.Count == 0,
            "offline query cannot punish");
        ViolationExecutor.Calls.Clear();
        ItemDetection.Rules = new[] { "log", "kick", "ban", "/bc CaseABC" }.Select(m => new RestrictedItem { ID = 42, Method = m }).ToList();
        GetDataHandlers.ItemDrop.Invoke(new() { Player = new(), Type = 42, Stacks = 5 });
        Check(ViolationExecutor.Calls.Count == 2 && ViolationExecutor.Calls.Count(c => c.Method == "ban") == 1
            && ViolationExecutor.Calls.Any(c => c.Method == "/bc CaseABC"), "one standard punishment plus independent commands");
        ViolationExecutor.Calls.Clear();
        AntiCheat.ProjConfig.Restrictions[0].Projectiles.Add(new() { ID = 42, Method = "/bc custom" });
        ProjDetection.RefreshRestrictedProjectiles(); ProjDetection.CheckProjectile(new(), 42, 1);
        Check(ViolationExecutor.Calls.Count(c => c.Method == "ban") == 1 && ViolationExecutor.Calls.Any(c => c.Method == "/bc custom"),
            "custom projectile actions are retained independently of ban coalescing");
        var cfg = Newtonsoft.Json.JsonConvert.DeserializeObject<ProjRestrictionConfig>(
            """{"启用":true,"伤害上限":100}""")!;
        AntiCheat.ProjConfig = cfg;
        cfg.Restrictions = [new() { Projectiles = [new() { ID = 42, Method = "kick" }] }];
        ProjDetection.RefreshRestrictedProjectiles();
        ViolationExecutor.Calls.Clear();
        Check(!ProjDetection.CheckProjectile(new(), 2, 100) && !ProjDetection.CheckProjectile(new(), 2, -10),
            "inclusive range boundaries are legal");
        Check(ProjDetection.CheckProjectile(new(), 42, 101) && ViolationExecutor.Calls.Single() == ("ban", 0),
            "legacy config keeps permanent ban, no double handling");
        foreach (var method in new[] { "kick", "log", "ban", "/bc AbC {projid}" })
        {
            cfg.DamageMethod = method;
            cfg.DamageBanDurationMinutes = 180;
            AntiCheat.ProjConfig = Newtonsoft.Json.JsonConvert.DeserializeObject<ProjRestrictionConfig>(
                Newtonsoft.Json.JsonConvert.SerializeObject(cfg))!;
            foreach (short damage in new short[] { -11, 101 }) {
                ViolationExecutor.Calls.Clear();
                Check(ProjDetection.CheckProjectile(new(), 42, damage), "abnormal shot always blocked");
                Check(ViolationExecutor.Calls.Single() == (method, method == "ban" ? 180 : 0)
                    && ViolationExecutor.LastProjectile == 42 && AntiCheatLog.LastMethod == method,
                    "only configured damage action and projectile ID forwarded: " + method);
            }
        }
        ViolationExecutor.Calls.Clear();
        Check(ProjDetection.CheckProjectile(new(), 42, 100) && ViolationExecutor.Calls.Single() == ("kick", 0),
            "at limit the regular projectile rule still applies");
        AntiCheat.ProjConfig.Enabled = false;
        Check(!ProjDetection.CheckProjectile(new(), 42, -11), "damage controlled by master switch");
        AntiCheat.ProjConfig = new() { Enabled = true, DamageLimit = 100, DamageMethod = "kick", Restrictions = [
            new() { Progress = "猪龙鱼公爵", Projectiles = [new() { ID = 410, Method = "BAN", BanDurationMinutes = 90 }] },
            new() { Progress = "月亮领主", Projectiles = [new() { ID = 600, Method = "kick" }] },
            new() { Progress = "血肉墙", Projectiles = new[] { 145,146,147,148,149,1015 }.Select(id => new RestrictedProj { ID = id }).ToList() },
            new() { Progress = "蜂后", Projectiles = [new() { ID = 183 }, new() { ID = 373 }] }
        ] };
        string before = Newtonsoft.Json.JsonConvert.SerializeObject(AntiCheat.ProjConfig);
        ProjDetection.RefreshRestrictedProjectiles();
        bool Block(short id, short damage = 1) => ProjDetection.CheckProjectile(new(), id, damage);
        Terraria.Main.ActiveWorldFileData = new("portal","hallow","normal");
        Terraria.Main.remixWorld = false;
        Check(Block(410) && !Block(22), "ordinary drop order");
        Terraria.Main.remixWorld = true;
        ViolationExecutor.Calls.Clear(); AntiCheatLog.Count = 0;
        Check(!Block(410) && !Block(600) && AntiCheatLog.Count == 0 && ViolationExecutor.Calls.Count == 0, "silent exemption");
        Check(Block(22) && ViolationExecutor.Calls.Single() == ("ban",90) && ViolationExecutor.LastProjectile == 22, "swapped shot inherits ban");
        Check(Block(410,101) && ViolationExecutor.Calls.Last() == ("kick",0), "damage gate preserved");
        Terraria.Main.tenthAnniversaryWorld = Terraria.Main.notTheBeesWorld = true;
        Check(!Block(183) && !Block(373), "tree and decrafting chain");
        Check(!Block(145) && !Block(146) && !Block(147) && Block(149) && Block(148) && Block(1015), "early sprays only");
        Terraria.WorldGen.crimson = true;
        Check(Block(147) && !Block(149), "evil type read live");
        Terraria.Main.getGoodWorld = true;
        Check(Block(145), "no sprayer in worthy remix");
        Terraria.Main.getGoodWorld = false;
        Terraria.Main.skyblockWorld = true;
        Check(Block(145), "no starter steampunker in skyblock");
        Terraria.Main.skyblockWorld = false;
        Terraria.Main.dontStarveWorld = true;
        Terraria.Main.remixWorld = false;
        Check(Block(145), "starter mechanic replaces steampunker");
        Terraria.Main.gameMenu = true;
        Check(Block(600), "no exemptions while loading");
        Terraria.Main.gameMenu = false;
        Terraria.Main.ActiveWorldFileData = new("normal");
        Check(Block(600) && Block(410) && !Block(22), "new world without reload");
        Terraria.Main.tenthAnniversaryWorld = Terraria.Main.notTheBeesWorld = false;
        Check(Block(183) && Block(373), "world change restores all rules immediately");
        Check(before == Newtonsoft.Json.JsonConvert.SerializeObject(AntiCheat.ProjConfig), "projectile configuration not mutated");
        AntiCheat.ProjConfig.Restrictions = [
            new() { Progress = "血肉墙", Projectiles = [new() { ID = 908 }] },
            new() { Progress = "全部三王", Projectiles = [new() { ID = 207 }, new() { ID = 1128 }, new() { ID = 983 }] },
            new() { Progress = "始终生效", Projectiles = [new() { ID = 225 }] }
        ];
        ProjDetection.RefreshRestrictedProjectiles();
        Terraria.Main.ActiveWorldFileData = new("i am error", "normal");
        ViolationExecutor.Calls.Clear(); AntiCheatLog.Count = 0;
        Check(!Block(207) && !Block(1128) && !Block(908) && AntiCheatLog.Count == 0 && ViolationExecutor.Calls.Count == 0,
            "ore projectiles must not add a penalty or log");
        Check(Block(207,101) && Block(225) && Block(983), "damage, permanent and hallowed gates retained");
        Terraria.Main.ActiveWorldFileData = new("normal");
        Check(Block(207) && Block(1128) && Block(908), "restored after world switch without refreshing candidates");
        ItemRestrict.Dispose();
        Console.WriteLine($"duration dispatch checks passed ({checks} assertions)");
    }
}

namespace TShockData
{
    public class TestConfig { public bool Enabled = true, ConfiscateItems, CheckChestItems = true, CheckDroppedItems = true; }
    public static class AntiCheat
    {
        public static TestConfig GetConfig() => new();
        public static ProjRestrictionConfig ProjConfig = new();
        public static ProjRestrictionConfig GetProjConfig() => ProjConfig;
        public static string GetItemName(int id) => "item " + id;
    }
    public static partial class ItemDetection
    {
        public static List<RestrictedItem> Rules = new();
        public static List<RestrictedItem> CheckItem(TSPlayer? p, int type, int stack) => Rules;
        private static void ConfiscateOfflineItems(int id, List<CheatResult> results) => throw new Exception("unexpected confiscation");
    }
    public record InventoryData(int netID, int stack, int slot);
    public static class InventoryReader
    {
        public static List<InventoryData> Items = new();
        public static List<InventoryData> GetOfflinePlayerInventory(int id) => Items;
    }
    public static class RestrictionProgress { public static bool IsRestricted(string progress) => true; }
    public static class BossProgress { public static bool GetWorldStatus(string progress) => true; }
    public static class AntiCheatLog
    {
        public static int Count;
        public static string? LastMethod;
        public static void Record(string name, int accountId, string category, string method, string details, int itemId = 0, string? itemName = null, int projId = 0) { Count++; LastMethod = method; }
    }
    public static class ViolationExecutor
    {
        public static int LastProjectile;
        public static List<(string Method, int Minutes)> Calls = new();
        public static void ExecuteOnlineViolation(TSPlayer player, string method, string? playerName = null, int itemId = 0, string? itemName = null, int projId = 0, int stack = 0, int allowedStack = 0, int banDurationMinutes = 0, string? operation = null)
            { LastProjectile = projId; Calls.Add((method, banDurationMinutes)); }
        public static void ExecuteViolation(string playerName, string method, int itemId = 0, string? itemName = null, int projId = 0, int stack = 0, int allowedStack = 0, int banDurationMinutes = 0)
            => Calls.Add((method, banDurationMinutes));
    }
}
namespace Terraria
{
    public class Item { public int stack, prefix, type; public void TurnToAir() { } }
    public class Chest { public Item[] item = [new()]; }
    public static partial class Main { public static Item[] item = [new()]; public static Chest[] chest = [new()]; }
    public static class NetMessage { public static void SendData(int a, int b, int c, object? d, int e, int f, int g) { } }
}
namespace TShockAPI
{
    public enum PacketTypes { ChestItem }
    public class Account { public int ID = 17; }
    public class TSPlayer
    {
        public string Name = "test"; public bool Active = true, IsLoggedIn = true; public Account Account = new();
        public bool HasPermission(string name) => false;
        public void SendInfoMessage(string text) { }
        public void SendErrorMessage(string text) { }
        public void SendData(PacketTypes type, string text, int id, int slot, int stack, int prefix, int item) { }
    }
    public class CommandArgs { public TSPlayer Player = new(); }
    public static class TShock { public static Logger Log = new(); }
    public class Logger { public void ConsoleError(string text) { } public void ConsoleInfo(string text) { } }
    public class Handlers<T> where T : EventArgs
    {
        event EventHandler<T>? Handler;
        public void Register(EventHandler<T> handler) => Handler += handler;
        public void UnRegister(EventHandler<T> handler) => Handler -= handler;
        public void Invoke(T args) => Handler?.Invoke(null, args);
    }
    public static class GetDataHandlers
    {
        public class ItemDropEventArgs : HandledEventArgs { public TSPlayer Player = null!; public int ID, Type, Stacks; }
        public class ChestItemEventArgs : HandledEventArgs { public TSPlayer Player = null!; public int ID, Slot, Type, Stacks; }
        public static Handlers<ItemDropEventArgs> ItemDrop = new();
        public static Handlers<ChestItemEventArgs> ChestItemChange = new();
    }
}
