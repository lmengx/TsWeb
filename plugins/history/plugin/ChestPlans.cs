namespace TsWebHistory;

public static class ChestPlans
{
    public static Plan Build(string owner, string world, long upper, List<Edit> edits, Box selection, Func<int, int, Cell> read, Func<Box, List<Edit>> later, Func<List<Change>, string?> check)
    {
        var units = new List<Unit>(); var conflicts = new List<Conflict>();
        var originals = new Dictionary<string, long[]>();
        var originalFields = new Dictionary<string, Dictionary<long, string[]>>();
        foreach (var group in edits.Where(e => e.Kind is not ("打开" or "关闭" or "登记")).SelectMany(e => e.Changes.Select(c => (Edit: e, Change: c))).Where(e => selection.Contains(e.Change.Before.X, e.Change.Before.Y)).GroupBy(e => e.Change.Before.Key))
        {
            var all = group.Select(p => p.Edit with { Changes = new() { p.Change } }).ToList();
            var collapsed = Planning.Collapse(all); if (collapsed.Count == 0) continue;
            // Structural operations are atomic; ordinary slot/name edits get independent conflicts.
            var fields = collapsed.Single().Fields;
            var partitions = all.SelectMany(e => e.Changes).Any(c => c.Fields.Any(ChestModel.GuardField))
                ? new[] { fields } : fields.Select(f => new[] { f }).ToArray();
            foreach (var part in partitions)
            {
                var chosen = all.Select(e => e with { Changes = e.Changes.Select(c => ChestModel.Restrict(c, part)).Where(c => c.Fields.Length > 0).ToList() }).Where(e => e.Changes.Count > 0).ToList();
                var changes = Planning.Collapse(chosen); if (changes.Count == 0) continue;
                var c = changes.Single(); var current = read(c.Before.X, c.Before.Y); var bounds = new Box(current.X, current.Y, 1, 1);
                var next = later(ChestModel.Footprint(c)).Where(e => e.Id > chosen.Min(e => e.Id) && !chosen.Any(s => s.Id == e.Id) && Planning.Overlaps(e, changes)).ToList();
                var blocked = chosen.Any(e => e.StructuralConflicts.Contains(c.Before.Key)) ? "箱子所在结构有后续变动，相关地图历史已清理，无法安全覆盖" : check(changes);
                var reason = blocked ?? (!Planning.MatchesExpected(c, current) ? "所选槽位/箱名与原操作结果不同" : next.Count > 0 ? "相同槽位或箱子结构存在后续编辑（包括改回原样）" : null);
                var id = Guid.NewGuid().ToString("N"); var projected = ChestModel.Project(changes, _ => current);
                var observed = projected.Select(p => p.Before).ToList(); var version = Planning.Version(observed, next.LastOrDefault()?.Id ?? 0);
                if (reason != null) conflicts.Add(new(id, bounds, reason, ChestModel.Project(changes, _ => c.Before).Select(p => p.Before).ToList(), observed, projected.Select(p => p.After).ToList(), next, version, blocked == null, observed));
                units.Add(new(id, changes, bounds, reason == null ? null : id, observed, version));
                originals[id] = chosen.Select(e => e.Id).Distinct().ToArray();
                originalFields[id] = chosen.GroupBy(e => e.Id).ToDictionary(g => g.Key, g => g.SelectMany(e => e.Changes).SelectMany(c => c.Fields).Distinct().ToArray());
            }
        }
        return new(Guid.NewGuid().ToString("N"), world, owner, DateTimeOffset.UtcNow.AddMinutes(10).ToUnixTimeMilliseconds(), upper, units, conflicts) { Domain = "chest", Originals = originals, OriginalFields = originalFields };
    }
}
