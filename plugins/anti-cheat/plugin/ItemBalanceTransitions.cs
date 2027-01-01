namespace TShockData;

/// <summary>Directed 1.4.5.8 conversions, never an exemption for acquiring a target ID.</summary>
internal static class ItemBalanceTransitions
{
    private static readonly Dictionary<int, int[]> Next = new()
    {
        [4131] = [5325], [5325] = [4131], [5059] = [5060], [5060] = [5059],
        [5324] = [5329], [5329] = [5330], [5330] = [5324],
        [4346] = [5391], [5391] = [4346], [6190] = [6195], [6195] = [6190],
        [5323] = [5455], [5455] = [5323], [4767] = [5453], [5453] = [4767],
        [5309] = [5454], [5454] = [5309], [5437] = [5358],
        [5358] = [5360], [5360] = [5361], [5361] = [5359], [5359] = [5358],
        [6168] = [6169], [6169] = [6193], [6193] = [6194], [6194] = [6168],
        [2611] = [5526], [5526] = [2611],
        // Ordinary buckets: filling/pouring can occur between inventory snapshots.
        [205] = [206, 207, 1128], [206] = [205], [207] = [205], [1128] = [205],
    };

    internal static bool Allows(int from, int to)
    {
        if (from == to) return true; // Quantity survives a reforge; prefix validity is separate.
        var visited = new HashSet<int> { from };
        var queue = new Queue<int>();
        queue.Enqueue(from);
        while (queue.TryDequeue(out int current))
            if (Next.TryGetValue(current, out var next))
                foreach (int type in next)
                {
                    if (type == to) return true;
                    if (visited.Add(type)) queue.Enqueue(type);
                }
        return false;
    }

    internal static List<BalanceDifference> Match(List<BalanceDifference> rows)
    {
        rows = rows.GroupBy(r => r.Item).Select(group => new BalanceDifference(group.Key,
            group.Sum(r => r.Quantity), group.SelectMany(r => r.Sources).GroupBy(p => p.Key)
                .ToDictionary(g => g.Key, g => g.Sum(p => p.Value)))).Where(r => r.Quantity != 0).ToList();
        var losses = rows.Where(r => r.Quantity < 0).ToDictionary(r => r.Item, r => -r.Quantity);
        var result = new List<BalanceDifference>();
        foreach (var row in rows.Where(r => r.Quantity > 0))
        {
            long remaining = row.Quantity;
            var sources = new Dictionary<string, long>(row.Sources);
            // Exact type first; do not spend a convertible source unnecessarily.
            foreach (var key in losses.Keys.OrderBy(k => k.Type != row.Item.Type).ToArray())
            {
                if (!Allows(key.Type, row.Item.Type)) continue;
                long matched = Math.Min(remaining, losses[key]);
                if (matched == 0) continue;
                losses[key] -= matched;
                remaining -= matched;
                string reason = key.Type == row.Item.Type ? "前缀变化数量抵消" : $"原版状态转换抵消（来源 ID {key.Type}）";
                sources[reason] = sources.GetValueOrDefault(reason) - matched;
                if (remaining == 0) break;
            }
            if (remaining > 0) result.Add(new(row.Item, remaining, sources));
        }
        foreach (var row in rows.Where(r => r.Quantity < 0))
        {
            long remaining = losses[row.Item];
            if (remaining == 0) continue;
            var sources = new Dictionary<string, long>(row.Sources);
            long matched = -row.Quantity - remaining;
            if (matched > 0) sources["已用于数量守恒转换"] = matched;
            result.Add(new(row.Item, -remaining, sources));
        }
        return result;
    }
}
