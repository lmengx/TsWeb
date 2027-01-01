using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;
using Rests;
using Terraria;
using Terraria.ID;

namespace TsWebRewardChest;

public sealed partial class RewardChestPlugin
{
    private Store store = null!;
    private int? world;
    private Dictionary<(int, int), Reward> rewards = new();
    private readonly object gate = new();

    private void EnsureWorld()
    {
        if (Main.gameMenu) throw new InvalidOperationException("请先启动世界");
        if (world == Main.worldID) return;
        rewards = store.Load(Main.worldID);
        world = Main.worldID;
    }

    private static int Drop(int x, int y)
    {
        if (!WorldGen.InWorld(x, y, 1)) return 0;
        var tile = Main.tile[x, y];
        if (tile == null || !tile.active() || tile.type is not (TileID.Containers or TileID.Containers2)) return 0;
        return Math.Max(0, WorldGen.GetItemDrop_Chests(x, y, tile.type));
    }

    private record Row(int x, int y, string name, int drop, bool locked, bool busy, bool registered,
        int claims, Loot[] items, int capacity, bool legacy, string version)
    {
        public bool eligible => !registered && !busy && items.Length is > 0 and <= 40
            && Loot.ValidSlots(items, capacity) && items.All(i => i.id > 0 && i.id < ItemID.Count && i.stack <= short.MaxValue
                && i.prefix >= 0 && i.prefix < PrefixID.Count);
    }
    private record Change(string action, int world, string version, int? x, int? y, Loot[]? items);
    private static string Digest(object value) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(value))));

    private Row Describe(Chest? chest, int x, int y, int drop, Reward? reward)
    {
        bool legacy = reward != null && reward.Items[0].slot == null;
        var items = reward?.Items;
        if (items == null || legacy)
        {
            var source = chest == null ? [] : chest.item.Take(chest.maxItems)
                .Select((i, slot) => i != null && i.type > 0 && i.stack > 0
                    ? new Loot(i.type, i.stack, i.prefix, slot) : null)
                .OfType<Loot>().ToArray();
            items = items == null ? source : Loot.RestoreSlots(items, source);
        }
        // Keep saved slots accessible even if the original chest disappeared or shrank.
        int capacity = Math.Max(chest?.maxItems ?? 40, items.Select(i => i.slot!.Value + 1).DefaultIfEmpty().Max());
        bool busy = chest != null && Chest.UsingChest(chest.index) >= 0;
        var version = Digest(new { world, x, y, drop, busy, reward?.Id, capacity, items });
        return new(x, y, chest?.name ?? "", drop, drop != 0 && Chest.IsLocked(x, y), busy,
            reward != null, reward?.Claims ?? 0, items, capacity, legacy, version);
    }

    private List<Row> Scan()
    {
        var rows = new List<Row>();
        var missing = new HashSet<(int, int)>(rewards.Keys);
        foreach (var c in Main.chest)
        {
            if (c == null || c.bankChest) continue;
            var drop = Drop(c.x, c.y);
            if (drop == 0) continue;
            missing.Remove((c.x, c.y));
            rows.Add(Describe(c, c.x, c.y, drop, rewards.GetValueOrDefault((c.x, c.y))));
        }
        foreach (var (x, y) in missing)
            rows.Add(Describe(null, x, y, 0, rewards[(x, y)]));
        return rows.OrderBy(r => r.x).ThenBy(r => r.y).ToList();
    }

    private static void Validate(Loot[]? items, int capacity)
    {
        if (items is not { Length: > 0 and <= 40 }) throw new ArgumentException("请设置 1～40 组奖励");
        if (!Loot.ValidSlots(items, capacity)) throw new ArgumentException("物品格位缺失、重复或超出箱子容量");
        foreach (var entry in items)
        {
            if (entry == null || entry.id <= 0 || entry.id >= ItemID.Count || entry.stack <= 0
                || entry.prefix < 0 || entry.prefix >= PrefixID.Count) throw new ArgumentException("物品或前缀编号无效");
            var item = new Item();
            item.SetDefaults(entry.id);
            if (item.type != entry.id || item.IsAir || entry.stack > item.maxStack)
                throw new ArgumentException($"物品 #{entry.id} 无效或数量超过上限 {item.maxStack}");
            if (entry.prefix != 0 && (!item.CanRollPrefix(entry.prefix) || !item.Prefix(entry.prefix) || item.prefix != entry.prefix))
                throw new ArgumentException($"物品 #{entry.id} 无法使用前缀 #{entry.prefix}");
        }
    }

    private object Catalog(Change? change)
    {
        lock (gate)
        {
            if (stopping || Main.gameMenu) return new RestObject("503") { { "error", "请先启动世界" } };
            EnsureWorld();
            static object Conflict() => new RestObject("409") { { "error", "世界或箱子已变化，请刷新后确认" } };
            if (change != null && change.world != world) return Conflict();
            var rows = change == null || change.action is "clear" or "init" ? Scan() : null;
            string InitVersion() => Digest(rows!.Where(r => r.eligible).Select(r => r.version));
            string ClearVersion() => Digest(rows!.Where(r => r.registered).Select(r => r.version));
            if (change == null)
                return new { status = "200", slotApi = 1, world, name = Main.worldName, rows, init = InitVersion(), clear = ClearVersion() };
            int count = 1;
            switch (change.action)
            {
                case "init":
                    if (change.version != InitVersion()) return Conflict();
                    var additions = rows!.Where(r => r.eligible)
                        .Select(r => new Reward(r.x, r.y, Guid.NewGuid().ToString("N"), r.items)).ToArray();
                    // Check the entire batch before starting the write transaction.
                    foreach (var box in additions)
                    {
                        try { Validate(box.Items, Loot.MaxSlots); }
                        catch (ArgumentException ex)
                        {
                            throw new ArgumentException($"箱子 ({box.X},{box.Y}) 的{ex.Message}。请先单独设置此箱，未进行批量修改。");
                        }
                    }
                    count = additions.Length;
                    store.Save(change.world, additions);
                    break;
                case "clear":
                    if (change.version != ClearVersion()) return Conflict();
                    count = rewards.Count;
                    store.Remove(change.world, null);
                    break;
                case "add":
                case "edit":
                case "remove":
                    if (change.x is not int x || change.y is not int y || !WorldGen.InWorld(x,y,1)) return Conflict();
                    var old = rewards.GetValueOrDefault((x, y));
                    if ((old == null) != (change.action == "add")) return Conflict();
                    int drop = Drop(x, y);
                    int index = drop == 0 ? -1 : Chest.FindChest(x,y);
                    var chest = index >= 0 ? Main.chest[index] : null;
                    if (chest == null && old == null) return Conflict();
                    var row = Describe(chest, x, y, chest == null ? 0 : drop, old);
                    if (row.version != change.version) return Conflict();
                    if (change.action == "remove") store.Remove(change.world, old!.Id);
                    else
                    {
                        if (row.busy || row.drop == 0) return Conflict();
                        Validate(change.items, row.capacity);
                        store.Save(change.world, [new(row.x, row.y, old?.Id ?? Guid.NewGuid().ToString("N"), change.items!.OrderBy(i => i.slot).ToArray())], old != null);
                    }
                    break;
                default: throw new ArgumentException("无效操作");
            }
            world = null;
            EnsureWorld();
            return new { status = "200", count };
        }
    }
}
