namespace TShockData;

// Inspired by CNS-Team/Plugins ItemMonitor. No game state or enforcement is owned here.
internal readonly record struct BalanceItem(int Type, int Prefix);
internal sealed record BalanceDifference(BalanceItem Item, long Quantity, IReadOnlyDictionary<string, long> Sources);

internal sealed class ItemBalanceLedger
{
    internal const int IdleTicks = 180;
    private readonly Dictionary<BalanceItem, Dictionary<string, long>> entries = new();
    private int idle;
    private bool active;

    internal void Add(int type, int prefix, long quantity, string source)
    {
        if (type <= 0 || quantity == 0) return;
        var key = Normalize(type, prefix, quantity, out long value);
        if (!entries.TryGetValue(key, out var sources)) entries[key] = sources = new();
        sources[source] = sources.GetValueOrDefault(source) + value;
        Touch();
    }

    internal static BalanceItem Normalize(int type, int prefix, long quantity, out long value)
    {
        // Coin conversions are transfers, not unexplained creation. Use copper equivalents.
        long multiplier = type switch { 72 => 100, 73 => 10000, 74 => 1000000, _ => 1 };
        if (type is >= 71 and <= 74) { type = 71; prefix = 0; }
        value = quantity * multiplier;
        return new BalanceItem(type, prefix);
    }

    internal void Touch() { active = true; idle = 0; }
    internal bool Tick() => active && ++idle >= IdleTicks;

    internal long Quantity(int type, int prefix) => entries.TryGetValue(new(type, prefix), out var sources)
        ? sources.Values.Sum() : 0;

    internal List<BalanceDifference> Drain()
    {
        var result = entries.OrderBy(pair => pair.Key.Type).ThenBy(pair => pair.Key.Prefix)
            .Select(pair => new BalanceDifference(pair.Key, pair.Value.Values.Sum(),
                new Dictionary<string, long>(pair.Value)))
            .Where(row => row.Quantity != 0).ToList();
        entries.Clear();
        idle = 0;
        active = false;
        return result;
    }
}
