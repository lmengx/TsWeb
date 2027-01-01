using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;

namespace TsWebHistory;

public record Box(int X, int Y, int Width, int Height)
{
    public bool Contains(int x, int y) => x >= X && y >= Y && x < X + Width && y < Y + Height;
    public bool Contains(Box b) => Contains(b.X, b.Y) && Contains(b.X + b.Width - 1, b.Y + b.Height - 1);
    public bool Intersects(Box b) => X < b.X + b.Width && b.X < X + Width && Y < b.Y + b.Height && b.Y < Y + Height;
    public static Box Of(IEnumerable<Cell> cells)
    {
        var a = cells.ToArray();
        return new(a.Min(c => c.X), a.Min(c => c.Y), a.Max(c => c.X) - a.Min(c => c.X) + 1, a.Max(c => c.Y) - a.Min(c => c.Y) + 1);
    }
}
public record Cell(int X, int Y, SortedDictionary<string, string> Fields)
{
    public string Key => $"{X},{Y}";
    public string Get(string key) => Fields.GetValueOrDefault(key, "0");
    public int Int(string key) => int.TryParse(Get(key), out var n) ? n : 0;
    public Cell CloneCell() => new(X, Y, new(Fields, StringComparer.Ordinal));
    public string Hash => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(Fields)))).ToLowerInvariant();
}
public record Change(Cell Before, Cell After)
{
    public string[] Fields
    {
        get
        {
            var changed = Before.Fields.Keys.Union(After.Fields.Keys).Where(k => Before.Get(k) != After.Get(k)).ToHashSet();
            if (changed.Overlaps(new[] { "active", "type", "frameX", "frameY", "object" })) changed.UnionWith(new[] { "active", "type", "frameX", "frameY", "slope", "half", "paint", "style", "object", "entity", "chest", "sign", "invisible", "bright" });
            return changed.ToArray();
        }
    }
}
public record Edit(long Id, string World, long Time, string Account, string Player, string Source, int Packet, List<Change> Changes)
{
    [JsonIgnore] public string[] StructuralConflicts { get; init; } = Array.Empty<string>();
    public string Domain { get; init; } = "map";
    public string? Kind { get; init; }
    public string Operation { get; init; } = "";
    public long[] Originals { get; init; } = Array.Empty<long>();
    public Dictionary<long, string[]> OriginalFields { get; init; } = new();
    public Box Bounds => Box.Of(Changes.Select(c => c.Before));
    public string Action => Kind ?? (Domain == "chest" ? ChestModel.Action(Changes) : MapAction);
    private string MapAction => Changes.Any(c => c.Before.Int("active") != c.After.Int("active") || c.Before.Int("type") != c.After.Int("type") || c.Before.Int("wall") != c.After.Int("wall"))
        ? Changes.All(c => (c.Before.Int("active") == 0 && c.After.Int("active") == 1) || (c.Before.Int("wall") == 0 && c.After.Int("wall") > 0)) ? "放置"
        : Changes.All(c => (c.Before.Int("active") == 1 && c.After.Int("active") == 0) || (c.Before.Int("wall") > 0 && c.After.Int("wall") == 0)) ? "拆除" : "替换"
        : Changes.Any(c => c.Before.Get("paint") != c.After.Get("paint") || c.Before.Get("wallPaint") != c.After.Get("wallPaint")) ? "涂色" : "其他";
}
public record BlockFilter(int? Tile = null, int? Style = null, int? Wall = null)
{
    public bool Matches(Cell c) => (!Tile.HasValue || c.Int("active") == 1 && c.Int("type") == Tile) && (!Style.HasValue || c.Int("style") == Style) && (!Wall.HasValue || c.Int("wall") == Wall);
}
public record Filter(string World, string Account, long From, long To, int? Tile = null, int? Style = null, int? Wall = null, Box? Bounds = null, string Match = "either")
{
    public string Domain { get; init; } = "map";
    public bool IgnoreWorld { get; init; }
    public bool Locate { get; init; }
    public int[] Items { get; init; } = Array.Empty<int>();
    public string ItemMode { get; init; } = "include";
    public string[] Accounts { get; init; } = Array.Empty<string>();
    public string AccountMode { get; init; } = "include";
    public BlockFilter[] Blocks { get; init; } = Array.Empty<BlockFilter>();
    public string BlockMode { get; init; } = "include";
    public string[] Actions { get; init; } = Array.Empty<string>();
    public string ActionMode { get; init; } = "include";
    public bool Matches(Edit e) => (Domain == "all" || e.Domain == Domain) && e.World == World && (Account.Length == 0 || e.Account == Account) && e.Time >= From && e.Time < To && (Bounds == null || Bounds.Intersects(e.Bounds)) &&
        (!IgnoreWorld || e.Source != "world") &&
        (Items.Length == 0 || e.Changes.Any(c => ChestModel.Items(c, Match).Any(Items.Contains)) == (ItemMode != "exclude")) &&
        (Accounts.Length == 0 || Accounts.Contains(e.Account) == (AccountMode != "exclude")) &&
        (Actions.Length == 0 || Actions.Contains(e.Action) == (ActionMode != "exclude")) &&
        (Blocks.Length == 0 || e.Changes.Any(c => Blocks.Any(b => (Match != "after" && b.Matches(c.Before)) || (Match != "before" && b.Matches(c.After)))) == (BlockMode != "exclude")) && e.Changes.Any(c =>
        (Match != "after" && MatchesCell(c.Before)) || (Match != "before" && MatchesCell(c.After)));
    private bool MatchesCell(Cell c) => (!Tile.HasValue || c.Int("active") == 1 && c.Int("type") == Tile) && (!Style.HasValue || c.Int("style") == Style) && (!Wall.HasValue || c.Int("wall") == Wall);
}
public record Conflict(string Id, Box Bounds, string Reason, List<Cell> Expected, List<Cell> Current, List<Cell> Target, List<Edit> Later, string Version, bool CanForce, List<Cell> Cells);
public record ChestPick(string GroupId, long EventId, int? Slot);
public record Unit(string Id, List<Change> Changes, Box Bounds, string? ConflictId, List<Cell> Observed, string Version);
public record Plan(string Id, string World, string Owner, long Expires, long Upper, List<Unit> Units, List<Conflict> Conflicts)
{
    public string Domain { get; init; } = "map";
    public Dictionary<string, long[]> Originals { get; init; } = new();
    public Dictionary<string, Dictionary<long, string[]>> OriginalFields { get; init; } = new();
}
public static class Planning
{
    // The newest audit touching each cell/field is sufficient evidence of any later write,
    // including ABA. Scan every event, but do not retain every payload from a busy location.
    public static List<Edit> Evidence(IEnumerable<Edit> edits, IEnumerable<long>? selectedIds = null)
    {
        var selected = selectedIds?.ToHashSet() ?? new(); var retained = new List<Edit>();
        var latest = new Dictionary<(string Domain, string Cell, string Field), Edit>();
        foreach (var edit in edits)
        {
            if (selected.Contains(edit.Id)) { retained.Add(edit); continue; }
            foreach (var change in edit.Changes) foreach (var field in change.Fields)
                latest[(edit.Domain, change.Before.Key, field)] = edit;
        }
        return latest.Values.Concat(retained).DistinctBy(e => e.Id).OrderBy(e => e.Id).ToList();
    }
    public static Box ObjectBounds(Cell c)
    {
        var parts = c.Get("object").Split(',');
        return parts.Length == 4 && parts.All(p => int.TryParse(p, out _)) ? new(int.Parse(parts[0]), int.Parse(parts[1]), int.Parse(parts[2]), int.Parse(parts[3])) : new(c.X, c.Y, 1, 1);
    }
    public static bool Touches(Edit e, IEnumerable<Cell> cells)
    {
        var keys = cells.Select(c => c.Key).ToHashSet(); return e.Changes.Any(c => keys.Contains(c.Before.Key));
    }
    public static bool Overlaps(Edit e, IEnumerable<Change> changes) => e.Changes.Any(c => changes.Any(t => e.Domain == "chest"
        ? c.Before.Key == t.Before.Key && (c.Fields.Intersect(t.Fields).Any() || c.Fields.Any(ChestModel.GuardField))
        : ChestModel.Footprint(t).Contains(c.Before.X,c.Before.Y) && c.Fields.Any(k => k is "active" or "type" or "frameX" or "frameY" or "chest")));
    // Collapse only the selected inverse deltas. Unrelated fields remain untouched.
    public static List<Change> Collapse(IEnumerable<Edit> edits, bool forward = false)
    {
        var result = new Dictionary<string, Change>();
        var seen = new HashSet<string>();
        foreach (var e in forward ? edits.OrderBy(e => e.Id) : edits.OrderByDescending(e => e.Id)) foreach (var c in e.Changes)
        {
            if (!result.TryGetValue(c.Before.Key, out var inverse))
                result[c.Before.Key] = inverse = forward ? new(c.Before.CloneCell(), c.Before.CloneCell()) : new(c.After.CloneCell(), c.After.CloneCell());
            foreach (var field in c.Fields)
            {
                if (seen.Add(c.Before.Key + ":" + field)) inverse.Before.Fields[field] = (forward ? c.Before : c.After).Get(field);
                inverse.After.Fields[field] = (forward ? c.After : c.Before).Get(field);
            }
        }
        return result.Values.Where(c => c.Fields.Length > 0).ToList();
    }
    public static bool MatchesExpected(Change inverse, Cell current) => inverse.Fields.All(k => inverse.Before.Get(k) == current.Get(k));
    public static Cell Apply(Change inverse, Cell current)
    {
        var result = current.CloneCell();
        foreach (var key in inverse.Fields) result.Fields[key] = inverse.After.Get(key);
        return result;
    }
    public static string Version(IEnumerable<Cell> cells, long sequence) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(sequence + ":" + string.Join(";", cells.OrderBy(c => c.X).ThenBy(c => c.Y).Select(c => c.Key + ":" + c.Hash)))));
}
