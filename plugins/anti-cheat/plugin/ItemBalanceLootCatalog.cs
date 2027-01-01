using System.Text.Json;

namespace TShockData;

internal sealed record ContainerLootRule(int ItemId, IReadOnlyDictionary<int, long> Outputs,
    int RequiredItemId = 0, int RequiredStack = 0, int HeldItemId = 0);

internal static class ItemBalanceLootCatalog
{
    private static readonly Lazy<IReadOnlyList<ContainerLootRule>> rules = new(Read);
    internal static IReadOnlyList<ContainerLootRule> Rules => rules.Value;

    private static IReadOnlyList<ContainerLootRule> Read()
    {
        // Bundled in AntiCheat.dll so the hash-based deployment includes the data.
        // No download, external config or random simulation on the game thread.
        using var stream = typeof(ItemBalanceLootCatalog).Assembly.GetManifestResourceStream("AntiCheat.container-loot.json")
            ?? throw new InvalidDataException("缺少开袋关联资源");
        using var document = JsonDocument.Parse(stream);
        var root = document.RootElement;
        if (root.GetProperty("schema").GetInt32() != 1) throw new InvalidDataException("不支持的开袋关联格式");
        return root.GetProperty("containers").EnumerateArray().Select(entry => {
            var outputs = entry.GetProperty("outputs").EnumerateObject()
                .ToDictionary(p => int.Parse(p.Name), p => p.Value.GetInt64());
            int bag = entry.GetProperty("itemId").GetInt32();
            if (bag <= 0 || outputs.Count == 0 || outputs.Any(p => p.Key <= 0 || p.Value <= 0))
                throw new InvalidDataException("无效的开袋关联");
            return new ContainerLootRule(bag, outputs, entry.GetProperty("requiredItemId").GetInt32(),
                entry.GetProperty("requiredStack").GetInt32(), entry.GetProperty("heldItemId").GetInt32());
        }).ToArray();
    }

    internal static List<LootAllowance> Reserve(List<BalanceDifference> rows, Dictionary<BalanceItem, long> losses,
        IReadOnlyList<ContainerLootRule> catalog, Func<int, bool>? hasHeldItem, Func<int, bool>? useful = null)
    {
        var allowances = new List<LootAllowance>();
        foreach (var rule in catalog)
        {
            long count = Available(losses, rule.ItemId);
            if (count <= 0 || !rule.Outputs.Keys.Any(type => useful?.Invoke(type)
                ?? rows.Any(r => r.Quantity > 0 && r.Item.Type == type))) continue;
            if (rule.HeldItemId > 0 && hasHeldItem?.Invoke(rule.HeldItemId) != true) continue;
            if (rule.RequiredStack > 0)
                count = Math.Min(count, Available(losses, rule.RequiredItemId) / rule.RequiredStack);
            if (count <= 0) continue;
            // Reserve each consumed container/key once across all its products AND
            // recipes. Different output prefixes share the same per-type budget.
            Take(losses, rule.ItemId, count);
            if (rule.RequiredStack > 0) Take(losses, rule.RequiredItemId, count * rule.RequiredStack);
            allowances.Add(new(rule.ItemId, rule.Outputs.ToDictionary(p => p.Key,
                p => count > long.MaxValue / p.Value ? long.MaxValue : count * p.Value), $"开袋关联抵消（容器 ID {rule.ItemId}）"));
        }
        return allowances;
    }

    private static long Available(Dictionary<BalanceItem, long> losses, int type) => losses
        .Where(p => p.Key.Type == type).Sum(p => p.Value);

    private static void Take(Dictionary<BalanceItem, long> losses, int type, long quantity)
    {
        foreach (var key in losses.Keys.Where(k => k.Type == type).ToArray())
        {
            long take = Math.Min(quantity, losses[key]);
            losses[key] -= take;
            quantity -= take;
            if (quantity == 0) break;
        }
    }
}

internal sealed class LootAllowance(int containerId, Dictionary<int, long> remaining, string? source = null)
{
    internal int ContainerId => containerId;
    internal string Source => source ?? $"开袋关联抵消（容器 ID {containerId}）";
    internal int[] Types => remaining.Where(p => p.Value > 0).Select(p => p.Key).ToArray();
    internal LootAllowance Copy() => new(containerId, new(remaining), source);
    internal long Take(int itemId, long quantity)
    {
        long matched = Math.Min(quantity, remaining.GetValueOrDefault(itemId));
        if (matched > 0) remaining[itemId] -= matched;
        return matched;
    }
}
