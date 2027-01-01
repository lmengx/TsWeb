using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json;

namespace TsWebHistory;

// A presentation group retains the exact audited event/chest pairs for rollback.
internal sealed record ChestDay(string Id, string Day, List<(Edit Edit, Change Change)> Entries, TimeZoneInfo Zone)
{
    public static List<ChestDay> Build(IEnumerable<Edit> edits, TimeZoneInfo? zone = null)
    {
        zone ??= TimeZoneInfo.Local;
        return edits.Where(e => e.Domain == "chest").SelectMany(e => e.Changes.Select(c => new { Edit = e, Change = c,
            Day = TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeMilliseconds(e.Time), zone).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            Container = c.After.Int("exists") == 1 ? c.After.Get("container") : c.Before.Get("container") }))
            .GroupBy(r => (r.Edit.World, r.Edit.Account, Actor: r.Edit.Account.Length == 0 ? r.Edit.Player : "", r.Container, r.Change.Before.X, r.Change.Before.Y, r.Day))
            .Select(g => new ChestDay(Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(g.Key)))).ToLowerInvariant(), g.Key.Day,
                g.OrderBy(r => r.Edit.Time).ThenBy(r => r.Edit.Id).Select(r => (r.Edit, r.Change)).ToList(), zone))
            .OrderByDescending(g => g.Entries[^1].Edit.Time).ThenBy(g => g.Id, StringComparer.Ordinal).ToList();
    }

    public int Segment { get; init; } = 1;
    public int Segments { get; init; } = 1;
    internal IEnumerable<ChestDay> Pages(int size = 200)
    {
        var count = (Entries.Count + size - 1) / size;
        if (count <= 1) { yield return this; yield break; }
        // A busy day is split explicitly; every segment retains exact audited event/chest pairs.
        for (var offset = 0; offset < Entries.Count; offset += size)
        {
            var entries = Entries.Skip(offset).Take(size).ToList();
            var id = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"{Id}:{entries[0].Edit.Id}:{entries[^1].Edit.Id}"))).ToLowerInvariant();
            yield return this with { Id = id, Entries = entries, Segment = offset / size + 1, Segments = count };
        }
    }
    public object Row()
    {
        var first = Entries[0]; var last = Entries[^1];
        string Name(Cell cell) => cell.Int("exists") == 1 ? cell.Get("name") : "";
        string Clock(long time) => TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeMilliseconds(time), Zone).ToString("HH:mm:ss", CultureInfo.InvariantCulture);
        var slots = Entries.SelectMany(r => r.Change.Fields.Where(ChestModel.IsSlot).Select(k => (Key: k, r.Edit, r.Change)))
            .GroupBy(r => r.Key).OrderBy(g => int.Parse(g.Key[5..])).Select(g => {
                var rows = g.ToArray();
                return new { slot = int.Parse(g.Key[5..]), before = ChestModel.Item(rows[0].Change.Before.Get(g.Key)), after = ChestModel.Item(rows[^1].Change.After.Get(g.Key)),
                    interrupted = rows.Skip(1).Where((r, i) => rows[i].Change.After.Get(g.Key) != r.Change.Before.Get(g.Key)).Any(),
                    history = rows.Select(r => new { r.Edit.Id, r.Edit.Time, clock = Clock(r.Edit.Time), r.Edit.Action, before = ChestModel.Item(r.Change.Before.Get(g.Key)), after = ChestModel.Item(r.Change.After.Get(g.Key)) }).ToArray() };
            }).ToArray();
        var timeline = Entries.Select(r => new { r.Edit.Id, r.Edit.Time, clock = Clock(r.Edit.Time), r.Edit.Action, r.Edit.Source, slots = r.Change.Fields.Where(ChestModel.IsSlot).Select(k => int.Parse(k[5..])).ToArray(),
            beforeName = Name(r.Change.Before), afterName = Name(r.Change.After), beforeCapacity = r.Change.Before.Int("capacity"), afterCapacity = r.Change.After.Int("capacity") }).ToArray();
        return new { id = Id, groupId = Id, day = Day, segment = Segment, segments = Segments, domain = "chest", time = last.Edit.Time, firstTime = first.Edit.Time, firstClock = Clock(first.Edit.Time), lastClock = Clock(last.Edit.Time), last.Edit.Account, last.Edit.Player,
            source = Entries.Select(r => r.Edit.Source).Distinct().Count() == 1 ? last.Edit.Source : "mixed", action = "当日记录", count = 1, eventCount = Entries.Count,
            eventIds = Entries.Select(r => r.Edit.Id).Distinct().ToArray(), reversible = Entries.Any(r => r.Edit.Kind is not ("打开" or "关闭" or "登记")), bounds = new Box(first.Change.Before.X, first.Change.Before.Y, 1, 1),
            chest = new[] { new { x = first.Change.Before.X, y = first.Change.Before.Y, container = first.Change.After.Int("exists") == 1 ? first.Change.After.Get("container") : first.Change.Before.Get("container"),
                beforeName = Name(first.Change.Before), afterName = Name(last.Change.After), beforeCapacity = first.Change.Before.Int("capacity"), afterCapacity = last.Change.After.Int("capacity"),
                capacity = Entries.Max(r => Math.Max(r.Change.Before.Int("capacity"), r.Change.After.Int("capacity"))), fields = Entries.SelectMany(r => r.Change.Fields).Distinct().ToArray(), slots, timeline } },
            cells = new[] { new { x = first.Change.Before.X, y = first.Change.Before.Y } } };
    }

    internal static List<Edit> SelectPicks(List<ChestDay> groups, ChestPick[] picks)
    {
        if (picks.Length is < 1 or > 1024) throw new ArgumentException("最多选择 1024 条槽位修改");
        var selected = new List<Edit>();
        foreach (var pick in picks.Distinct())
        {
            var group = groups.FirstOrDefault(g => g.Id == pick.GroupId) ?? throw new ArgumentException("箱子分组不属于此查询");
            var entry = group.Entries.FirstOrDefault(r => r.Edit.Id == pick.EventId);
            if (entry.Edit == null || entry.Edit.Kind is "打开" or "关闭" or "登记") throw new ArgumentException("所选修改不属于此分组，或只是访问日志");
            var fields = entry.Change.Fields;
            if (pick.Slot is int slot)
            {
                if (slot is < 0 or > 254 || !fields.Contains("slot:" + slot)) throw new ArgumentException("所选槽位不属于此条修改");
                if (fields.Any(ChestModel.GuardField)) throw new ArgumentException("结构、容量和实例变化必须按整条操作回退");
                fields = new[] { "slot:" + slot };
            }
            selected.Add(entry.Edit with { Changes = new() { ChestModel.Restrict(entry.Change, fields) } });
        }
        return selected.GroupBy(e => e.Id).Select(g => g.First() with {
            Changes = g.SelectMany(e => e.Changes).GroupBy(c => c.Before.Key)
                .Select(c => ChestModel.Restrict(c.First(), c.SelectMany(r => r.Fields)) with { After = Merge(c) }).ToList()
        }).ToList();
    }
    private static Cell Merge(IEnumerable<Change> changes)
    {
        var after = changes.First().Before.CloneCell();
        foreach (var c in changes) foreach (var field in c.Fields) after.Fields[field] = c.After.Get(field);
        return after;
    }
    public static List<Edit> Select(IEnumerable<ChestDay> groups) => groups.SelectMany(g => g.Entries).GroupBy(r => r.Edit.Id)
        .Select(g => g.First().Edit with { Changes = g.Select(r => r.Change).DistinctBy(c => c.Before.Key).ToList() }).ToList();
}
