namespace TsWebHistory;

public static class PlanBuilder
{
    private static void Add(HashSet<(int, int)> keys, Box b)
    {
        if (b.Width < 1 || b.Height < 1 || (long)b.Width * b.Height > 4096)
            throw new InvalidOperationException("单个物体范围过大，请缩小查询");
        for (var x = b.X; x < b.X + b.Width; x++)
            for (var y = b.Y; y < b.Y + b.Height; y++)
                keys.Add((x, y));
        if (keys.Count > 4096) throw new InvalidOperationException("一次回退最多 4096 格");
    }

    private static IEnumerable<IGrouping<int, int>> Connected(List<HashSet<(int,int)>> footprints)
    {
        var parent = Enumerable.Range(0, footprints.Count).ToArray();
        int Root(int i)
        {
            while (parent[i] != i) { parent[i] = parent[parent[i]]; i = parent[i]; }
            return i;
        }
        var occupied = new Dictionary<(int, int), int>();
        for (var i = 0; i < footprints.Count; i++)
            foreach (var key in footprints[i])
            {
                if (occupied.TryGetValue(key, out var previous)) parent[Root(i)] = Root(previous);
                else occupied[key] = i;
                if (occupied.Count > 4096) throw new InvalidOperationException("完整物体覆盖超过 4096 格，请缩小选区");
            }
        return Enumerable.Range(0, footprints.Count).GroupBy(Root);
    }

    internal record Group(long[] Ids, HashSet<(int,int)> Old, List<Change> Changes);

    // No live world reads here. Grouping before Collapse keeps even cancelling
    // edits as dependencies when live furniture joins two historical groups.
    internal static List<Group> Prepare(List<Edit> edits, Box selection, bool forward = false)
    {
        var selected = edits.Where(e => e.Changes.Any(c => selection.Contains(c.Before.X, c.Before.Y))).ToList();
        var footprints = new List<HashSet<(int,int)>>();
        foreach (var e in selected)
        {
            var old = new HashSet<(int,int)>();
            foreach (var c in e.Changes)
            {
                old.Add((c.Before.X, c.Before.Y));
                Add(old, Planning.ObjectBounds(c.Before));
                Add(old, Planning.ObjectBounds(c.After));
            }
            footprints.Add(old);
        }
        return Connected(footprints).Select(indices =>
        {
            var entries = indices.Select(i => selected[i]).ToList();
            return new Group(entries.Select(e => e.Id).ToArray(), indices.SelectMany(i => footprints[i]).ToHashSet(),
                Planning.Collapse(entries, forward));
        }).ToList();
    }

    public static Plan Build(string owner, string world, long upper, List<Edit> edits, Box selection,
        Func<int, int, Cell> read, Func<Box, List<Edit>> later, Func<List<Change>, string?> resourceCheck, bool forward = false)
        => BuildPrepared(owner, world, upper, Prepare(edits, selection, forward), selection, read, (_, bounds) => later(bounds), resourceCheck);

    internal static Plan BuildPrepared(string owner, string world, long upper, List<Group> entries, Box selection,
        Func<int, int, Cell> read, Func<List<Cell>, Box, IEnumerable<Edit>> later, Func<List<Change>, string?> resourceCheck)
    {
        var selectedIds = entries.SelectMany(e => e.Ids).ToHashSet();
        var cache = new Dictionary<(int, int), Cell>();
        Cell Read(int x, int y)
        {
            if (!cache.TryGetValue((x, y), out var c)) cache[(x, y)] = c = read(x, y);
            return c;
        }
        var expanded = new List<HashSet<(int,int)>>();
        foreach (var entry in entries)
        {
            var all = new HashSet<(int,int)>(entry.Old);
            foreach (var (x, y) in entry.Old) Add(all, Planning.ObjectBounds(Read(x, y)));
            expanded.Add(all);
        }
        var originals = new Dictionary<string, long[]>();
        var units = new List<Unit>(); var conflicts = new List<Conflict>(); var total = 0;
        foreach (var indexes in Connected(expanded))
        {
            var group = indexes.Select(i => entries[i]).ToList();
            // Historical footprints were disjoint. Joining their deltas cannot
            // apply a field twice, even when the current object spans both.
            var changes = group.SelectMany(g => g.Changes).ToList();
            if (changes.Count == 0) continue;
            var keys = indexes.SelectMany(i => expanded[i]).ToHashSet();
            var historical = group.SelectMany(g => g.Old).ToHashSet();
            total += keys.Count; if (total > 4096) throw new InvalidOperationException("一次回退最多 4096 格，请缩小框选范围");
            var observed = keys.Select(p => Read(p.Item1, p.Item2)).ToList(); var bounds = Box.Of(observed); var extended = false;
            // Force covers the remainder of newer overlapping furniture as one object.
            foreach (var cell in observed.Where(c => !historical.Contains((c.X, c.Y)) && c.Int("active") == 1))
            {
                var target = cell.CloneCell(); foreach (var key in new[] { "active", "type", "frameX", "frameY", "slope", "half", "paint", "style", "entity", "chest", "sign", "invisible", "bright" }) target.Fields[key] = "0"; target.Fields["object"] = $"{cell.X},{cell.Y},1,1"; changes.Add(new(cell, target)); extended = true;
            }
            var minimum = group.Min(g => g.Ids.Min());
            var laterEdits = later(observed, bounds).Where(e => e.Id > minimum && !selectedIds.Contains(e.Id) && Planning.Touches(e, observed)).ToList();
            var outside = observed.Any(c => !selection.Contains(c.X, c.Y)); var unexpected = extended || changes.Any(c => !Planning.MatchesExpected(c, Read(c.Before.X, c.Before.Y)));
            var resources = resourceCheck(changes); var reason = resources ?? (outside ? "物体或同次编辑跨出框选范围，请扩大选区" : unexpected ? "当前图格与选中编辑的结果不同（覆盖会整体替换重叠物体）" : laterEdits.Count > 0 ? "此位置存在未选中的后续编辑（包括改回原样）" : null);
            var id = Guid.NewGuid().ToString("N"); var version = Planning.Version(observed, laterEdits.LastOrDefault()?.Id ?? 0);
            if (reason != null)
            {
                var conflictKeys = changes.Where(c => !Planning.MatchesExpected(c, Read(c.Before.X, c.Before.Y))).Select(c => c.Before.Key).ToHashSet();
                foreach (var e in laterEdits) foreach (var c in e.Changes) conflictKeys.Add(c.Before.Key);
                if (outside) foreach (var c in observed.Where(c => !selection.Contains(c.X, c.Y))) conflictKeys.Add(c.Key);
                if (resources != null) foreach (var c in changes.Where(c => new[] { "chest", "entity" }.Any(k => c.Before.Get(k) != "0" || c.After.Get(k) != "0" || Read(c.Before.X, c.Before.Y).Get(k) != "0"))) conflictKeys.Add(c.Before.Key);
                var exact = observed.Where(c => conflictKeys.Contains(c.Key)).ToList(); if (exact.Count == 0) exact = observed;
                conflicts.Add(new(id, bounds, reason, changes.Select(c => c.Before).ToList(), observed, changes.Select(c => c.After).ToList(), laterEdits, version, !outside && resources == null, exact));
            }
            originals[id] = group.SelectMany(g => g.Ids).Distinct().Order().ToArray();
            units.Add(new(id, changes, bounds, reason == null ? null : id, observed, version));
        }
        return new(Guid.NewGuid().ToString("N"), world, owner, DateTimeOffset.UtcNow.AddMinutes(10).ToUnixTimeMilliseconds(), upper, units, conflicts) { Originals = originals };
    }
}
