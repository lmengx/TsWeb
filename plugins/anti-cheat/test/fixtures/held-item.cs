using System.Collections;
using System.ComponentModel;
using System.Reflection;
using Newtonsoft.Json;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.DB;
using TShockAPI.Hooks;
using TShockData;

static class Checks
{
    static int checks;
    static void Check(bool value, string reason)
    {
        if (!value) throw new Exception(reason);
        checks++;
    }
    static AntiCheatConfig Config => AntiCheat.Config;
    static TSPlayer Player(int account = 1) => new() { Account = new() { ID = account } };
    static RestrictedItem Rule(string method = "log", int limit = 2) => new() { ID = 42, Stack = limit, Method = method };
    static void Rules(params RestrictedItem[] rules) => Config.Restrictions = [new() { Progress = "始终生效", Items = rules.ToList() }];
    static GetDataHandlers.PlayerUpdateEventArgs Update(TSPlayer p, int slot = 0, bool handled = false, int? owner = null)
    {
        var e = new GetDataHandlers.PlayerUpdateEventArgs { Player = p, PlayerId = (byte)(owner ?? p.Index), SelectedItem = (byte)slot, Handled = handled };
        GetDataHandlers.PlayerUpdate.Invoke(e);
        if (!e.Handled && e.PlayerId == p.Index && slot < p.TPlayer.inventory.Length) p.TPlayer.selectedItem = slot;
        return e;
    }
    static GetDataHandlers.PlayerSlotEventArgs Slot(TSPlayer p, int slot, int type = 42, int stack = 2, bool handled = false, int? owner = null)
    {
        var e = new GetDataHandlers.PlayerSlotEventArgs { Player = p, PlayerId = (byte)(owner ?? p.Index), Slot = (short)slot, Type = (short)type, Stack = (short)stack, Handled = handled };
        GetDataHandlers.PlayerSlot.Invoke(e);
        // Model TShock's ordering: accepted data is only applied AFTER the event.
        if (!e.Handled && e.PlayerId == p.Index && slot >= 0 && slot < p.TPlayer.inventory.Length)
        {
            p.TPlayer.inventory[slot] = new() { type = type, stack = stack };
            if (slot == 58) p.ItemInHand = new() { type = type, stack = stack };
            p.PlayerData.inventory[slot] = new(type, stack);
        }
        return e;
    }
    static int Reports => AntiCheatLog.Records.Count;
    static void ClearReports() { AntiCheatLog.Records.Clear(); ViolationExecutor.Calls.Clear(); }
    static void Reload() => GeneralHooks.Reload();

    static void CheckConcurrentRules()
    {
        AntiCheatConfig NewConfig() => new()
        {
            Enabled = true,
            ReviewHeldItems = true,
            Restrictions = [new()
            {
                Progress = "始终生效",
                Items = Enumerable.Range(1, 150)
                    .Select(id => new RestrictedItem { ID = id, Stack = 2, Method = "LOG" }).ToList()
            }]
        };
        AntiCheat.Config = NewConfig();
        var failures = new System.Collections.Concurrent.ConcurrentQueue<string>();
        using var start = new Barrier(4);
        void ReadRules()
        {
            var player = Player();
            start.SignalAndWait();
            for (int i = 0; i < 20000; i++)
            {
                try
                {
                    var matches = ItemDetection.CheckItem(player, 42, 2);
                    if (matches.Count != 1 || matches[0].ID != 42 || matches[0].Stack != 2 || matches[0].Method != "log")
                        failures.Enqueue("missed or inconsistent rule");
                }
                catch (Exception ex) { failures.Enqueue(ex.GetType().Name); }
            }
        }
        Parallel.Invoke(ReadRules, ReadRules,
            () =>
            {
                start.SignalAndWait();
                for (int i = 0; i < 20000; i++)
                    try
                    {
                        if (ItemDetection.RefreshRestrictedItems().Count != 150)
                            failures.Enqueue("incomplete rule snapshot");
                    }
                    catch (Exception ex) { failures.Enqueue(ex.GetType().Name); }
            },
            () =>
            {
                start.SignalAndWait();
                for (int i = 0; i < 2000; i++) AntiCheat.Config = NewConfig();
            });
        Check(failures.IsEmpty, $"concurrent scans, held checks, refreshes and config replacements must not miss or throw: {failures.Count} failures, first: {failures.FirstOrDefault()}");

        var source = AntiCheat.Config.Restrictions[0].Items.Single(r => r.ID == 42);
        source.Method = "LOG";
        var snapshot = ItemDetection.CheckItem(Player(), 42, 2);
        Check(source.Method == "LOG", "checking rules must not mutate the saved configuration");
        snapshot[0].Stack = 999;
        Check(source.Stack == 2 && ItemDetection.CheckItem(Player(), 42, 2).Count == 1,
            "returned rule snapshots must not share mutable entries with config or other checks");
    }

    public static void Main()
    {
        var old = JsonConvert.DeserializeObject<AntiCheatConfig>("{\"启用\":true,\"自动扫描\":false}")!;
        Check(!old.ReviewHeldItems, "old configs default to disabled");
        old.ReviewHeldItems = true;
        Check(JsonConvert.DeserializeObject<AntiCheatConfig>(JsonConvert.SerializeObject(old))!.ReviewHeldItems, "new switch round trips in persisted JSON");
        Check(JsonConvert.SerializeObject(old).Contains("实时审查手持物品"), "config uses the public Chinese field");

        CheckConcurrentRules();

        AntiCheat.Config = new() { Enabled = true, Restrictions = [
            new() { Progress = "猪龙鱼公爵", Items = [new() { ID = 2623, Method = "ban", BanDurationMinutes = 120 },
                new() { ID = 2623, Stack = 100, Method = "kick" }] },
            new() { Progress = "始终生效", Items = [new() { ID = 2623, Method = "log" }] },
            new() { Progress = "月亮领主", Items = [new() { ID = 3384 }, new() { ID = 4469 }] },
            new() { Progress = "蜂后", Items = [new() { ID = 1130 }, new() { ID = 2431 }, new() { ID = 1158 }] }
        ] };
        RestrictionProgress.Locked = true;
        Terraria.Main.ActiveWorldFileData = new("portal", "rainbow", "ordinary");
        Terraria.Main.remixWorld = false;
        var before = JsonConvert.SerializeObject(Config);
        var playerForSeed = Player();
        List<RestrictedItem> Match(int id, int stack = 1) => ItemDetection.CheckItem(playerForSeed, id, stack);
        Check(Match(2623).Count == 2 && Match(157).Count == 0, "ordinary drop order");
        Terraria.Main.remixWorld = true;
        Check(Match(2623).Single().Method == "log" && Match(2623, 100).Count == 2, "always and stack rules kept");
        Check(Match(157).Single().BanDurationMinutes == 120, "duke replacement retains penalty");
        Check(Match(3384).Count == 0 && Match(4469).Count == 0, "chest loot allowed");
        Check(Terraria.Main.ActiveWorldFileData.Reads == 1, "generation traits cached per world");
        var snapshot = () => Newtonsoft.Json.Linq.JObject.FromObject(SeedReport.Read("item"));
        var changes = snapshot()["report"]!["rows"]!;
        Check(changes.Count() == 3 && (int)changes[0]!["target"]! == 157 && (int)changes[1]!["target"]! == 0, "live item changes only");
        Check(!snapshot().ToString().Contains("ordinary"), "never disclose seed");
        AntiCheat.ProjConfig = new() { Enabled = true, Restrictions = [
            new() { Progress = "猪龙鱼公爵", Projectiles = [new() { ID = 410 }, new() { ID = 410 }] },
            new() { Progress = "月亮领主", Projectiles = [new() { ID = 601 }] }
        ] };
        var shots = Newtonsoft.Json.Linq.JObject.FromObject(SeedReport.Read("proj"))["report"]!["rows"]!;
        Check(shots.Count() == 2 && (int)shots[0]!["target"]! == 22 && (int)shots[1]!["target"]! == 0, "projectile swaps and exemptions");
        RestrictionProgress.Locked = false;
        Check(!snapshot()["report"]!["rows"]!.Any(), "unlocked stages omitted");
        RestrictionProgress.Locked = true;
        Config.Enabled = false;
        Check(!snapshot()["report"]!["rows"]!.Any(), "disabled detection omitted");
        Config.Enabled = true;
        Terraria.WorldGen.isGeneratingOrLoadingWorld = true;
        Check((bool)snapshot()["loading"]!, "loading hides old report");
        Terraria.WorldGen.isGeneratingOrLoadingWorld = false;
        Terraria.Main.ActiveWorldFileData = new("hardstart", "ordinary");
        Check(snapshot()["report"]!["traits"]!.Any(t => t.ToString() == "困难模式开局"), "hard start is visible without relaxing other stages");
        Terraria.Main.ActiveWorldFileData = new("portal");
        Check(Match(3384).Count == 1 && Match(4469).Count == 1, "new world and plain seed are independent");
        Terraria.Main.tenthAnniversaryWorld = Terraria.Main.notTheBeesWorld = true;
        Check(Match(1130).Count == 0 && Match(2431).Count == 0 && Match(1158).Count == 1, "bees, no starter witch doctor in remix");
        Terraria.Main.remixWorld = false;
        Terraria.Main.drunkWorld = true;
        Check(Match(1130).Count == 1 && Match(2431).Count == 1 && Match(1158).Count == 0, "drunk excludes only the tree drops");
        Terraria.Main.infectedSeed = true;
        Check(Match(1158).Count == 1, "infected replaces witch doctor");
        Check(before == JsonConvert.SerializeObject(Config), "no seed changes in stored rules");
        AntiCheat.Config = new() { Enabled = true, Restrictions = [
            new() { Progress = "血肉墙", Items = [new() { ID = 947 }, new() { ID = 779 }, new() { ID = 385 }] },
            new() { Progress = "全部三王", Items = [new() { ID = 947 }, new() { ID = 5296 }, new() { ID = 947, Stack = 100 },
                new() { ID = 674 }, new() { ID = 1316 }, new() { ID = 990 }, new() { ID = 675 }] },
            new() { Progress = "始终生效", Items = [new() { ID = 5296, Method = "log" }] }
        ] };
        before = JsonConvert.SerializeObject(Config);
        Terraria.Main.ActiveWorldFileData = new("i am error");
        Check(Match(947).Count == 2, "plain seed text is not an error world flag");
        Terraria.Main.ActiveWorldFileData = new("i am error", "portal", "ordinary");
        var orePolicy = SeedPolicy.Current;
        foreach (int id in OreGroups.Items)
            Check(orePolicy.ItemId("血肉墙", id, 1) == 0 && orePolicy.ItemId("全部三王", id, 1) == 0 &&
                orePolicy.ItemId("始终生效", id, 1) == id && orePolicy.ItemId("血肉墙", id, 2) == id, $"ore item {id}");
        foreach (int id in OreGroups.Shots)
            Check(orePolicy.ProjectileId("血肉墙", id) == 0 && orePolicy.ProjectileId("全部三王", id) == 0 &&
                orePolicy.ProjectileId("始终生效", id) == id, $"ore projectile {id}");
        foreach (int id in new[] { 74, 156, 389, 547, 548, 549, 579, 675, 990, 1225, 3460 })
            Check(orePolicy.ItemId("全部三王", id, 1) == id, $"non-ore control {id}");
        Check(!Match(947).Any() && Match(947, 100).Single().Stack == 100 && Match(5296).Single().Method == "log",
            "error world skips both ore gates while preserving quantity and permanent restrictions");
        Check(!Match(385).Any() && Match(674).Any() && Match(1316).Any() && Match(990).Any() && Match(675).Any(),
            "non-ore requirements still apply");
        Check(!ItemDetection.RefreshRestrictedItems().Any(x => x.ID == 947 && x.Stack == 1), "scan list agrees with held items");
        var oreReport = snapshot()["report"]!;
        Check(oreReport["traits"]!.Any(t => t.ToString() == "错误世界") &&
            oreReport["rows"]!.Count(t => t["reason"]!.ToString().Contains("叶绿提炼机")) == 4 &&
            oreReport["rows"]!.Any(t => (int)t["id"]! == 779 && t["reason"]!.ToString().Contains("蒸汽朋克人")),
            "mixed world reports the actual reason for each rule");
        RestrictionProgress.Unlocked.Add("血肉墙");
        Check(!Match(1316).Any() && Match(674).Any(), "turtle armor requires hardmode only");
        RestrictionProgress.Unlocked.Add("任意三王");
        Check(!Match(674).Any() && Match(675).Any() && SeedPolicy.Current.ProjectileId("全部三王", 983) == 0,
            "true excalibur follows hallowed bars, true night's edge still needs the souls");
        RestrictionProgress.Unlocked.Add("全部三王");
        var resolved = snapshot()["report"]!;
        Check(!resolved["rows"]!.Any() &&
            resolved["unlocked"]!.Count(t => (int)t["id"]! == 947) == 2 &&
            resolved["unlocked"]!.Count(t => (int)t["id"]! == 5296) == 1,
            "resolved stages retain seed matches separately without quantity or permanent rules");
        Config.Enabled = false;
        Check(!snapshot()["report"]!["unlocked"]!.Any(), "disabled checks do not contribute resolved rows");
        Config.Enabled = true;
        RestrictionProgress.Unlocked.Clear();
        Terraria.Main.ActiveWorldFileData = new("ordinary");
        Check(Match(947).Count == 2 && Match(5296).Count == 2 && before == JsonConvert.SerializeObject(Config),
            "changing worlds restores the unmodified rules");
        RestrictionProgress.Locked = false;

        AntiCheat.Config = new() { Enabled = true, ReviewHeldItems = false, AutoScan = false };
        Rules(Rule());
        var plugin = new TerrariaPlugin();
        HeldItemReview.Initialize(plugin);
        HeldItemReview.Initialize(plugin);
        Check(GetDataHandlers.PlayerSlot.Count == 1 && GetDataHandlers.PlayerUpdate.Count == 1, "initialization is idempotent");
        Check(GetDataHandlers.PlayerSlot.LastPriority == HandlerPriority.Lowest, "review follows normal packet guards");
        var p = Player();
        Slot(p, 58); Check(Reports == 0, "independent switch is required");
        Config.ReviewHeldItems = true; Config.Enabled = false;
        Slot(p, 58); Check(Reports == 0, "master item detection switch is respected");
        Config.Enabled = true;
        var report = Slot(p, 58);
        Check(Reports == 1 && !report.Handled, "mouse report uses incoming content with automatic scan disabled, log mode accepts sync");
        Check(AntiCheatLog.Records[0].Details.Contains("实时审查手持物品") && AntiCheatLog.Records[0].Item == 42, "logs join existing item category with source");
        Check(ViolationExecutor.Calls.Single() == "log:42:2", "existing aggregated rule executor receives the actual reported stack");

        Slot(p, 58); Update(p, 1); Slot(p, 58);
        Check(Reports == 1, "duplicate hand reports are deduplicated even across unrelated selected-slot updates");
        var cache = (IDictionary)typeof(HeldItemReview).GetField("Observations", BindingFlags.Static | BindingFlags.NonPublic)!.GetValue(null)!;
        var previous = cache[(p.Index, 58)]!;
        var expired = Activator.CreateInstance(previous.GetType(), p, p.Account!.ID,
            previous.GetType().GetProperty("Key")!.GetValue(previous), Environment.TickCount64 - 4000, previous.GetType().GetProperty("Take")!.GetValue(previous))!;
        cache[(p.Index, 58)] = expired;
        Slot(p, 58); Check(Reports == 2, "a continuing violation can report again after the throttle window");
        Slot(p, 58, stack: 3); Check(Reports == 3, "a changed held stack is checked immediately");
        Slot(p, 58, type: 0, stack: 0); Slot(p, 58, stack: 3);
        Check(Reports == 4, "emptying and refilling the hand starts a new observation");

        Reload(); ClearReports();
        p.TPlayer.inventory[0] = new() { type = 42, stack = 2 };
        p.TPlayer.inventory[1] = new() { type = 1, stack = 1 };
        p.TPlayer.selectedItem = 1;
        Update(p, 0);
        Check(Reports == 1, "selection change reviews incoming selected index rather than stale selectedItem");
        Slot(p, 0, type: 1, stack: 1); Slot(p, 0, type: 42, stack: 2);
        Check(Reports == 2, "selected inventory-slot replacement reviews incoming new content");
        Slot(p, 4); Slot(p, 59); Slot(p, -1); Update(p, 255);
        Check(Reports == 2, "unselected inventory, equipment and invalid selection are not reviewed");

        foreach (var change in new Action<TSPlayer>[] {
            player => player.Active = false, player => player.IsLoggedIn = false,
            player => player.HasSentInventory = false, player => player.IgnoreSSCPackets = true,
            player => player.Admin = true, player => player.UseBanned = true,
        })
        {
            Reload(); ClearReports(); var excluded = Player(); change(excluded); Slot(excluded, 58);
            Check(Reports == 0, "inactive, pre-login, initial inventory, SSC restore and permission exemptions are respected");
        }
        Reload(); ClearReports();
        Slot(p, 58, handled: true); Update(p, handled: true);
        Slot(p, 58, owner: 7); Update(p, owner: 7);
        Slot(p, 58, type: -1); Slot(p, 58, type: Terraria.ID.ItemID.Count); Slot(p, 58, stack: -1);
        Check(Reports == 0, "already rejected, spoofed and invalid reports do not punish");
        Slot(p, 58, stack: 1); Check(Reports == 0, "rule quantity threshold is reused");
        Config.Restrictions[0].Progress = "boss";
        Slot(p, 58); Check(Reports == 0, "unlocked progress does not restrict");
        RestrictionProgress.Locked = true;
        Slot(p, 58); Check(Reports == 1, "progress change is checked without waiting for another slot change");
        RestrictionProgress.Locked = false;

        Reload(); ClearReports(); Rules(Rule("log"), Rule("kick"), Rule("ban"));
        Slot(p, 58);
        Check(Reports == 3 && ViolationExecutor.Calls.Single() == "ban:42:2", "overlapping rules aggregate to the strongest existing punishment");
        Reload(); ClearReports();
        var shortBan = Rule("ban"); shortBan.BanDurationMinutes = 60;
        var longBan = Rule("ban"); longBan.BanDurationMinutes = 1440;
        Rules(shortBan, longBan); Slot(p, 58);
        Check(ViolationExecutor.LastBanDuration == 1440, "held-item rule snapshot and aggregation preserve the longest temporary ban");
        Check(shortBan.BanDurationMinutes == 60 && longBan.BanDurationMinutes == 1440, "rule snapshots do not mutate configured duration");
        longBan.BanDurationMinutes = 0; Slot(p, 58);
        Check(ViolationExecutor.LastBanDuration == 0 && Reports == 4, "duration change refreshes held-item evidence, permanent wins");
        Reload(); ClearReports(); Rules(Rule("/bc test")); Slot(p, 58);
        Check(ViolationExecutor.Calls.Single() == "/bc test:42:2", "custom rule commands keep existing handling");

        Reload(); ClearReports(); Rules(Rule()); Slot(p, 58);
        Config.Restrictions[0].Items[0].Method = "kick";
        Slot(p, 58); Check(Reports == 2 && ViolationExecutor.Calls.Last().StartsWith("kick:"), "rule changes take effect even for unchanged held item");
        Config.ReviewHeldItems = false; Slot(p, 58);
        Config.ReviewHeldItems = true; Slot(p, 58);
        Check(Reports == 3, "off then on clears deduplication state");

        Reload(); ClearReports(); Rules(Rule()); Config.ConfiscateItems = true;
        p.PlayerData.inventory[58] = new(42, 2); p.ItemInHand = new() { type = 42, stack = 2 };
        TShock.CharacterDB.Writes = 0; TSPlayer.All.Sends = 0;
        var confiscated = Slot(p, 58, stack: 5);
        Check(confiscated.Handled && p.TPlayer.inventory[58].IsAir && p.ItemInHand.IsAir
            && p.PlayerData.inventory[58].NetId == 0, "confiscation clears server, cursor and persisted slot before rejecting the incoming write");
        Check(TShock.CharacterDB.Writes == 1 && TSPlayer.All.Sends == 1, "cleared slot is persisted and synchronized");
        Slot(p, 58, stack: 5);
        Check(Reports == 1 && TSPlayer.All.Sends == 2 && TShock.CharacterDB.Writes == 1, "duplicate attempts remain blocked without repeated punishment or database writes");
        Reload(); p.TPlayer.inventory[0] = new() { type = 42, stack = 2 };
        p.TPlayer.inventory[1] = new() { type = 9, stack = 9 };
        Check(Update(p).Handled && p.TPlayer.inventory[0].IsAir && p.TPlayer.inventory[1].type == 9, "selection confiscates only the reported held slot");

        Config.ConfiscateItems = false; Reload(); ClearReports();
        Slot(p, 58); PlayerHooks.Logout(p); Slot(p, 58);
        Check(Reports == 2, "logout clears observations");
        ServerApi.Hooks.ServerLeave.Invoke(new() { Who = p.Index }); Slot(p, 58);
        Check(Reports == 3, "leave clears observations");
        var replacement = Player(); Slot(replacement, 58);
        Check(Reports == 4, "reused player index does not inherit another connection's throttle");
        replacement.Account!.ID = 8; Slot(replacement, 58);
        Check(Reports == 5, "changed login identity does not inherit old account state");
        Reload(); Slot(replacement, 58); Check(Reports == 6, "reload clears observations");
        HeldItemReview.Dispose(plugin); Slot(replacement, 58); Update(replacement);
        Check(Reports == 6 && GetDataHandlers.PlayerSlot.Count == 0 && GetDataHandlers.PlayerUpdate.Count == 0, "unload removes packet handlers");
        HeldItemReview.Initialize(plugin); Slot(replacement, 58);
        Check(Reports == 7, "hot reloading immediately supports already-connected players");
        HeldItemReview.Dispose(plugin);
        Console.WriteLine($"held item checks passed: {checks}");
    }
}

namespace TShockData
{
    public static class AntiCheat
    {
        public static AntiCheatConfig Config = new();
        public static AntiCheatConfig GetConfig() => Config;
        public static ProjRestrictionConfig ProjConfig = new();
        public static ProjRestrictionConfig GetProjConfig() => ProjConfig;
        public static string GetItemName(int type) => $"item {type}";
    }
    public static class ItemConfigHandler { public static AntiCheatConfig GetItemConfig() => AntiCheat.Config; }
    public static class RestrictionProgress
    {
        public static bool Locked;
        public static HashSet<string> Unlocked = new();
        public static bool IsRestricted(string name) => name == "始终生效" || (Locked && !Unlocked.Contains(name));
    }
    // 兼容尚未迁移只读进度入口的宿主源码，两个入口使用同一份测试进度。
    public static class BossProgress { public static bool GetWorldStatus(string name) => RestrictionProgress.IsRestricted(name); }
    public static class AntiCheatLog
    {
        public record Entry(string Details, int Item);
        public static List<Entry> Records = new();
        public static void Record(string name, int accountId, string category, string method, string details, int itemId, string itemName)
        {
            if (category != "item") throw new Exception("wrong category");
            Records.Add(new(details, itemId));
        }
    }
    public class ViolationEntry { public int ItemId, FoundStack, AllowedStack; public string ItemName = ""; }
    public static class ViolationExecutor
    {
        public static List<string> Calls = new();
        public static int LastBanDuration;
        public static void ExecuteOnlineViolations(TSPlayer p, string method, List<ViolationEntry> entries, string playerName, int banDurationMinutes = 0, string? operation = null)
        { LastBanDuration = banDurationMinutes; Calls.Add(method + ":" + string.Join(",", entries.Select(e => $"{e.ItemId}:{e.FoundStack}"))); }
        public static void ExecuteOnlineViolation(TSPlayer p, string method, string playerName, int itemId, string itemName, int stack, int allowedStack, string? operation = null)
            => Calls.Add($"{method}:{itemId}:{stack}");
    }
}
namespace Terraria
{
    public class Item
    {
        public int type, stack, prefix;
        public bool IsAir => type <= 0 || stack <= 0;
        public void TurnToAir() { type = stack = prefix = 0; }
    }
    public class Player { public int selectedItem; public Item[] inventory = Enumerable.Range(0, 59).Select(_ => new Item()).ToArray(); }
}
namespace Terraria.ID { public static class ItemID { public const int Count = 6000; } }
namespace TerrariaApi.Server
{
    public class TerrariaPlugin { }
    public class LeaveEventArgs : EventArgs { public int Who; }
    public class Hook<T> where T : EventArgs
    {
        event Action<T>? Handler;
        public void Register(TerrariaPlugin p, Action<T> h) => Handler += h;
        public void Deregister(TerrariaPlugin p, Action<T> h) => Handler -= h;
        public void Invoke(T e) => Handler?.Invoke(e);
    }
    public static class ServerApi { public static class Hooks { public static Hook<LeaveEventArgs> ServerLeave = new(); } }
}
namespace TShockAPI.DB
{
    public struct NetItem(int type = 0, int stack = 0)
    {
        public static readonly int InventorySlots = 59;
        public int NetId = type, Stack = stack;
    }
}
namespace TShockAPI
{
    public enum PacketTypes { PlayerSlot }
    public enum HandlerPriority { Normal, Lowest }
    public class Account { public int ID; }
    public class PlayerData { public NetItem[] inventory = new NetItem[59]; }
    public class TSPlayer
    {
        public int Index, Sends;
        public string Name = "player";
        public bool Active = true, IsLoggedIn = true, HasSentInventory = true, IgnoreSSCPackets, Admin, UseBanned;
        public Account? Account;
        public Player TPlayer = new();
        public Item ItemInHand = new();
        public PlayerData PlayerData = new();
        public static TSPlayer All = new();
        public bool HasPermission(string name) => name == "tshock.admin" ? Admin : UseBanned;
        public void SendData(PacketTypes type, string text, int player, int slot) => Sends++;
    }
    public class CharacterDB { public int Writes; public void InsertPlayerData(TSPlayer p) => Writes++; }
    public static class TShock { public static CharacterDB CharacterDB = new(); }
    public class Handlers<T> where T : HandledEventArgs
    {
        readonly List<EventHandler<T>> handlers = new();
        public int Count => handlers.Count;
        public HandlerPriority LastPriority;
        public void Register(EventHandler<T> h, HandlerPriority priority = HandlerPriority.Normal) { handlers.Add(h); LastPriority = priority; }
        public void UnRegister(EventHandler<T> h) => handlers.Remove(h);
        public void Invoke(T e) { foreach (var h in handlers.ToArray()) if (!e.Handled) h(null, e); }
    }
    public static class GetDataHandlers
    {
        public class PlayerUpdateEventArgs : HandledEventArgs { public TSPlayer Player = null!; public byte PlayerId, SelectedItem; }
        public class PlayerSlotEventArgs : HandledEventArgs { public TSPlayer Player = null!; public byte PlayerId, Prefix; public short Slot, Type, Stack; }
        public static Handlers<PlayerUpdateEventArgs> PlayerUpdate = new();
        public static Handlers<PlayerSlotEventArgs> PlayerSlot = new();
    }
}
namespace TShockAPI.Hooks
{
    public class PlayerLogoutEventArgs : EventArgs { public TSPlayer Player = null!; }
    public class ReloadEventArgs : EventArgs { }
    public static class PlayerHooks
    {
        public static event Action<PlayerLogoutEventArgs>? PlayerLogout;
        public static void Logout(TSPlayer p) => PlayerLogout?.Invoke(new() { Player = p });
    }
    public static class GeneralHooks
    {
        public static event Action<ReloadEventArgs>? ReloadEvent;
        public static void Reload() => ReloadEvent?.Invoke(new());
    }
}
