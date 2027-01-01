using Newtonsoft.Json;
using Terraria;

namespace TsWebHistory;

// Only touched chests are sampled on packet paths. The incremental sweep catches
// unattributed plugin/world writes without assigning them to the next visitor.
internal static class ChestJournal
{
    private sealed record Entry(Chest? Instance, Cell State);
    private static readonly Dictionary<string, Entry> live = new();
    private static readonly Dictionary<string, Cell> seeds = new();
    private static Action<ChestHead>? persist;
    private static int cursor;
    private static string scanWorld = "";
    private static readonly Dictionary<int, Cell> scanned = new();
    private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<Chest, Identity> identities = new();
    private sealed record Identity(string Value);
    private static string Key(int x, int y) => WorldState.World + ":" + x + "," + y;
    public static void Initialize(IEnumerable<ChestHead> heads, Action<ChestHead> save)
    {
        live.Clear(); seeds.Clear(); scanned.Clear(); identities.Clear(); cursor = 0; persist = save;
        foreach (var h in heads) seeds[h.World + ":" + h.State.Key] = h.State;
    }
    private static Chest? Find(int x, int y) { var i = Chest.FindChest(x, y); return i >= 0 && i < Main.chest.Length ? Main.chest[i] : null; }
    private static Cell Snapshot(int x, int y, Chest? ch, string identity)
    {
        var fields = new SortedDictionary<string, string>(StringComparer.Ordinal) { ["object"] = $"{x},{y},1,1", ["exists"] = ch == null ? "0" : "1", ["container"] = ch == null ? "0" : identity };
        if (ch != null)
        {
            fields["shape"] = WorldState.ChestShape(x, y);
            fields["name"] = ch.name ?? ""; fields["capacity"] = ch.maxItems.ToString();
            for (var slot = 0; slot < ch.maxItems; slot++)
            {
                var it = ch.item[slot] ?? new Item();
                if (it.type <= 0 || it.stack <= 0) { fields["slot:" + slot] = "0"; continue; }
                using var stream = new MemoryStream(); using (var w = new BinaryWriter(stream, System.Text.Encoding.UTF8, true)) it.Serialize(w, true);
                fields["slot:" + slot] = JsonConvert.SerializeObject(new ChestItem(it.type, it.stack, it.prefix, Convert.ToBase64String(stream.ToArray())));
            }
        }
        return new(x, y, fields);
    }
    public static Cell Read(int x, int y)
    {
        var key = Key(x, y); var ch = Find(x, y);
        if (!live.TryGetValue(key, out var entry))
        {
            var seed = seeds.GetValueOrDefault(key); var id = seed?.Get("container") ?? Guid.NewGuid().ToString("N");
            var state = Snapshot(x, y, ch, id);
            if (seed == null || seed.Hash != state.Hash) state = Snapshot(x, y, ch, Guid.NewGuid().ToString("N"));
            if (ch != null) { identities.Remove(ch); identities.Add(ch, new(state.Get("container"))); }
            live[key] = entry = new(ch, seed ?? state); seeds.Remove(key); persist?.Invoke(new(WorldState.World, state));
        }
        var identity = ch == null ? "0" : identities.GetValue(ch, _ => new(ReferenceEquals(entry.Instance, ch) ? entry.State.Get("container") : Guid.NewGuid().ToString("N"))).Value;
        return Snapshot(x, y, ch, identity);
    }
    public static Cell Empty(int x, int y) => Snapshot(x, y, null, "0");
    public static void Accept(Cell state)
    {
        var key = Key(state.X, state.Y); var instance = Find(state.X, state.Y);
        if (live.TryGetValue(key, out var old) && old.Instance != null && !ReferenceEquals(old.Instance, instance)) identities.Remove(old.Instance);
        live[key] = new(instance, state);
    }
    public static Cell Before(int x, int y, Action<Edit> save)
    {
        var state = Read(x, y); var previous = live[Key(x, y)].State;
        if (state.Hash != previous.Hash)
        {
            save(new(0, WorldState.World, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), "", "系统/未知来源", "world", -1, new() { new(previous, state) }) { Domain = "chest" });
            Accept(state);
        }
        return state;
    }
    public static void Sweep(Action<Edit> save)
    {
        if (scanWorld != WorldState.World) { scanWorld = WorldState.World; scanned.Clear(); cursor = 0; }
        var timer = System.Diagnostics.Stopwatch.StartNew();
        for (var n = 0; n < 32; n++)
        {
            if (cursor >= Main.chest.Length) cursor = 0;
            var index = cursor++; var ch = Main.chest[index];
            if (scanned.TryGetValue(index, out var old) && (ch == null || ch.x != old.X || ch.y != old.Y)) { Before(old.X, old.Y, save); scanned.Remove(index); }
            if (ch != null) scanned[index] = Before(ch.x, ch.y, save);
            if (timer.ElapsedMilliseconds >= 2) break;
        }
    }
    public static string? Check(List<Change> changes)
    {
        foreach (var c in changes)
        {
            var current = Read(c.Before.X, c.Before.Y); var i = Chest.FindChest(c.Before.X, c.Before.Y);
            if (i < 0 || c.Before.Get("container") == "0" || current.Get("container") != c.Before.Get("container") || c.After.Get("container") != c.Before.Get("container") || c.After.Int("exists") != 1) return "箱子已拆除或被替换；箱子日志不能重建容器，请使用地图结构回退";
            if (Main.player.Any(p => p != null && p.active && p.chest == i)) return "箱子正在被玩家打开，请关闭后重新预览";
            if (current.Get("shape") != c.Before.Get("shape") || c.After.Get("shape") != c.Before.Get("shape")) return "箱子结构或锁状态已改变，请通过地图编辑回退结构";
            if (current.Int("capacity") != c.Before.Int("capacity")) return "箱子容量已变化，请重新查询";
            var capacity = c.After.Int("capacity");
            if (capacity < 1 || capacity > 255) return "目标容量超出当前协议范围";
            for (var slot = capacity; slot < current.Int("capacity"); slot++) if (current.Get("slot:" + slot) != "0" && (!c.Fields.Contains("slot:" + slot) || c.After.Get("slot:" + slot) != "0")) return "缩容会截断未选中的物品，不能强制执行";
        }
        return null;
    }
    public static void Apply(List<Change> changes, bool compensate)
    {
        foreach (var c in compensate ? changes.AsEnumerable().Reverse() : changes)
        {
            var target = compensate ? c.Before : c.After; var i = Chest.FindChest(target.X, target.Y);
            if (i < 0) throw new InvalidOperationException("箱子已不存在");
            var ch = Main.chest[i]!; var capacity = target.Int("capacity");
            if (ch.maxItems != capacity) { ch.Resize(capacity); NetMessage.SendData(155, -1, -1, null, i, capacity); }
            if (c.Fields.Contains("name")) { ch.name = target.Get("name"); NetMessage.SendData(69, -1, -1, null, i, target.X, target.Y); }
            foreach (var k in c.Fields.Where(ChestModel.IsSlot))
            {
                var slot = int.Parse(k[5..]); if (slot >= capacity) continue;
                var data = ChestModel.Item(target.Get(k)); var it = new Item();
                if (data.Type > 0 && data.Stack > 0) { using var r = new BinaryReader(new MemoryStream(Convert.FromBase64String(data.Data))); it.DeserializeFrom(r, true); }
                ch.item[slot] = it; NetMessage.SendData(32, -1, -1, null, i, slot);
            }
            Accept(Read(target.X, target.Y));
        }
    }
}
