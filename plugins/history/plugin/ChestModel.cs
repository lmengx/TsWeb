using Newtonsoft.Json;
namespace TsWebHistory;

public record ChestHead(string World, Cell State);
public record ChestItem(int Type, int Stack, int Prefix, string Data);
public static class ChestModel
{
    public static readonly string[] Actions = { "打开", "关闭", "存入", "取出", "修改物品", "改名", "扩容/缩容", "放置箱子", "拆除箱子", "锁状态", "登记" };
    // Vanilla dressers (tile 88) are three tiles wide. ChestShape stores
    // active:type:frameX:frameY. All other vanilla chests are two tiles wide.
    public static int Width(Change change) => change.Before.Get("shape").StartsWith("1:88:", StringComparison.Ordinal)
        || change.After.Get("shape").StartsWith("1:88:", StringComparison.Ordinal) ? 3 : 2;
    public static Box Footprint(Change change) => new(change.Before.X, change.Before.Y, Width(change), 2);
    public static Box Expand(Box region) => region with { Width = region.Width + 2, Height = region.Height + 1 };
    public static bool GuardField(string k) => k is "exists" or "container" or "shape" or "capacity";
    public static bool IsSlot(string k) => k.StartsWith("slot:", StringComparison.Ordinal);
    public static ChestItem Item(string value) => value == "0" ? new(0, 0, 0, "") : JsonConvert.DeserializeObject<ChestItem>(value) ?? throw new InvalidOperationException("物品记录损坏");
    public static IEnumerable<int> Items(Change c, string match = "either") => c.Fields.Where(IsSlot).SelectMany(k => new[] { match == "after" ? 0 : Item(c.Before.Get(k)).Type, match == "before" ? 0 : Item(c.After.Get(k)).Type }).Where(i => i > 0).Distinct();
    public static string Action(List<Change> changes)
    {
        if (changes.Any(c => c.Before.Int("exists") == 0 && c.After.Int("exists") == 1)) return "放置箱子";
        if (changes.Any(c => c.After.Int("exists") == 0 && c.Before.Int("exists") == 1)) return "拆除箱子";
        if (changes.Any(c => c.Fields.Contains("capacity"))) return "扩容/缩容";
        if (changes.Any(c => c.Fields.Contains("name"))) return "改名";
        var pairs = changes.SelectMany(c => c.Fields.Where(IsSlot).Select(k => (Before: Item(c.Before.Get(k)), After: Item(c.After.Get(k))))).ToArray();
        if (pairs.Length == 0) return "锁状态";
        if (pairs.All(p => (p.Before.Type == 0 || p.Before.Type == p.After.Type && p.Before.Prefix == p.After.Prefix) && p.After.Stack >= p.Before.Stack)) return "存入";
        if (pairs.All(p => (p.After.Type == 0 || p.Before.Type == p.After.Type && p.Before.Prefix == p.After.Prefix) && p.After.Stack <= p.Before.Stack)) return "取出";
        return "修改物品";
    }
    public static object[] Details(Change c) => c.Fields.Where(IsSlot).OrderBy(k => int.Parse(k[5..])).Select(k => (object)new { slot = int.Parse(k[5..]), before = Item(c.Before.Get(k)), after = Item(c.After.Get(k)) }).ToArray();
    // Retain context for instance/structure checks while changing only selected fields.
    public static Change Restrict(Change c, IEnumerable<string> fields)
    {
        var after = c.Before.CloneCell();
        foreach (var k in fields.Intersect(c.Fields)) after.Fields[k] = c.After.Get(k);
        return new(c.Before.CloneCell(), after);
    }
    public static List<Change> Project(IEnumerable<Change> changes, Func<Cell, Cell> read) => changes.Select(c => new Change(ProjectCell(read(c.Before), c), ProjectCell(read(c.Before), c, true))).ToList();
    private static Cell ProjectCell(Cell current, Change c, bool target = false)
    {
        var keys = c.Fields.Concat(new[] { "container", "exists", "shape", "capacity", "object" }).Distinct();
        return new(current.X, current.Y, new(keys.ToDictionary(k => k, k => target && c.Fields.Contains(k) ? c.After.Get(k) : current.Get(k)), StringComparer.Ordinal));
    }
}
