using Terraria;

namespace TShockData;

/// <summary>
/// Client crafting has no authoritative recipe packet. Infer it only when the same
/// accounting window contains the complete material loss as well as the output.
/// Never exempt an item merely because some recipe can create it.
/// </summary>
internal static class ItemBalanceReconciler
{
    internal static List<BalanceDifference> Reconcile(List<BalanceDifference> rows, IEnumerable<Recipe> recipes,
        IReadOnlyList<ContainerLootRule>? containers = null, Func<int, bool>? hasHeldItem = null,
        IReadOnlyList<ExtractinatorRule>? extractinatorInputs = null,
        Action<IReadOnlyDictionary<BalanceItem, long>>? unusedLosses = null,
        ItemBalanceEvidence? evidence = null)
    {
        rows = ItemBalanceTransitions.Match(rows);
        if (!rows.Any(r => r.Quantity > 0))
        {
            unusedLosses?.Invoke(rows.Where(r => r.Quantity < 0).ToDictionary(r => r.Item, r => -r.Quantity));
            return new();
        }
        var byOutput = recipes.Where(r => r != null && r.createItem.type > 0 && r.createItem.stack > 0)
            .Where(r => r.requiredItemQuickLookup.Any(i => i.itemIdOrRecipeGroup != 0 && i.stack > 0))
            .GroupBy(r => r.createItem.type).ToDictionary(g => g.Key, g => g.ToArray());
        var losses = rows.Where(r => r.Quantity < 0).ToDictionary(r => r.Item, r => -r.Quantity);
        var useful = rows.Where(r => r.Quantity > 0).Select(r => r.Item.Type).ToHashSet();
        var possibleMaterials = (containers ?? []).SelectMany(c => c.Outputs.Keys).Concat(byOutput.Keys).Distinct().ToArray();
        // Only reserve bags that can contribute a visible product or one of its recipe ingredients.
        // Do not discard an unrelated confirmed pickup merely because another item is unexplained.
        var frontier = useful.ToArray();
        for (int depth = 0; depth < 8 && frontier.Length > 0; depth++)
        {
            var next = new HashSet<int>();
            foreach (int type in frontier)
                if (byOutput.TryGetValue(type, out var candidates))
                    foreach (var recipe in candidates)
                        foreach (var req in recipe.requiredItemQuickLookup.Where(r => r.itemIdOrRecipeGroup != 0 && r.stack > 0))
                            foreach (int material in req.IsRecipeGroup ? possibleMaterials.Where(req.Matches) : [req.itemIdOrRecipeGroup])
                                if (useful.Add(material)) next.Add(material);
            frontier = next.ToArray();
        }
        var loot = ItemBalanceLootCatalog.Reserve(rows, losses, containers ?? [], hasHeldItem, useful.Contains);
        var extracted = ItemBalanceExtractinatorCatalog.Reserve(rows, losses, extractinatorInputs ?? []);
        loot.AddRange(extracted);
        // Reserve visible direct products first; recipes may only use the remaining budget.
        var direct = new Dictionary<BalanceItem, (long Remaining, Dictionary<string, long> Sources)>();
        foreach (var row in rows.Where(r => r.Quantity > 0))
        {
            long remaining = row.Quantity;
            var sources = new Dictionary<string, long>(row.Sources);
            foreach (var allowance in loot)
            {
                long matched = allowance.Take(row.Item.Type, remaining);
                remaining -= matched;
                if (matched > 0) sources[allowance.Source] = sources.GetValueOrDefault(allowance.Source) - matched;
                if (remaining == 0) break;
            }
            direct[row.Item] = (remaining, sources);
        }
        var result = new List<BalanceDifference>();
        foreach (var row in rows.Where(r => r.Quantity > 0))
        {
            var (remaining, sources) = direct[row.Item];
            long beforeRecipes = remaining;
            if (byOutput.TryGetValue(row.Item.Type, out var candidates))
            {
                foreach (var recipe in candidates)
                {
                    int batch = recipe.createItem.stack;
                    long low = 0, high = remaining / batch;
                    if (evidence?.PartialBatch(row.Item, batch, remaining) == true) high++;
                    // Test on copies: failed alternatives must not consume the material evidence.
                    while (low < high)
                    {
                        long count = low + (high - low + 1) / 2;
                        var trial = new Dictionary<BalanceItem, long>(losses);
                        var trialLoot = loot.Select(l => l.Copy()).ToList();
                        int work = 0;
                        if (Consume(recipe, count, trial, trialLoot, byOutput, new HashSet<int> { row.Item.Type }, ref work)) low = count;
                        else high = count - 1;
                    }
                    if (low == 0) continue;
                    var accepted = new Dictionary<BalanceItem, long>(losses);
                    var acceptedLoot = loot.Select(l => l.Copy()).ToList();
                    int acceptedWork = 0;
                    if (!Consume(recipe, low, accepted, acceptedLoot, byOutput, new HashSet<int> { row.Item.Type }, ref acceptedWork)) continue;
                    losses = accepted;
                    loot = acceptedLoot;
                    remaining = Math.Max(0, remaining - low * batch);
                    if (remaining == 0) break;
                }
            }
            if (remaining == 0) continue;
            if (remaining != beforeRecipes) sources["完整配方核对抵消"] = remaining - beforeRecipes;
            result.Add(new(row.Item, remaining, sources));
        }
        // A loss alone cannot distinguish potion/ammunition use, sale or deliberate
        // destruction. Keep it as recipe evidence, not a standalone anomaly report.
        unusedLosses?.Invoke(losses);
        return result;
    }

    private static bool Consume(Recipe recipe, long count, Dictionary<BalanceItem, long> stock,
        List<LootAllowance> loot, Dictionary<int, Recipe[]> byOutput, HashSet<int> path, ref int work)
    {
        if (path.Count > 8 || ++work > 2048) return false;
        // Exact requirements first, so a broad recipe group cannot steal their material.
        foreach (var req in recipe.requiredItemQuickLookup.Where(r => r.itemIdOrRecipeGroup != 0 && r.stack > 0)
            .OrderBy(r => r.IsRecipeGroup))
        {
            long needed = req.stack * count;
            foreach (var key in stock.Keys.Where(k => req.Matches(k.Type)).ToArray())
            {
                long take = Math.Min(needed, stock[key]);
                stock[key] -= take;
                needed -= take;
                if (needed == 0) break;
            }
            foreach (var allowance in loot)
            {
                foreach (int type in allowance.Types.Where(req.Matches))
                {
                    needed -= allowance.Take(type, needed);
                    if (needed == 0) break;
                }
                if (needed == 0) break;
            }
            if (needed == 0) continue;
            // A player may craft an intermediate and consume it before the idle window
            // ends (ore -> bars -> tool). Require its complete recipe as well.
            foreach (var output in byOutput.Keys.Where(t => req.Matches(t) && !path.Contains(t)))
            {
                if (++work > 2048) return false;
                foreach (var intermediate in byOutput[output])
                {
                    long crafts = (needed + intermediate.createItem.stack - 1) / intermediate.createItem.stack;
                    var trial = new Dictionary<BalanceItem, long>(stock);
                    var trialLoot = loot.Select(l => l.Copy()).ToList();
                    path.Add(output);
                    bool matched = Consume(intermediate, crafts, trial, trialLoot, byOutput, path, ref work);
                    path.Remove(output);
                    if (!matched) continue;
                    stock.Clear();
                    foreach (var pair in trial) stock[pair.Key] = pair.Value;
                    loot.Clear(); loot.AddRange(trialLoot);
                    // Do not create reusable evidence for unobserved leftovers.
                    needed = 0;
                    break;
                }
                if (needed == 0) break;
            }
            if (needed != 0) return false;
        }
        return true;
    }
}
