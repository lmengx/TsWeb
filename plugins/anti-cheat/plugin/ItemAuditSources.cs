using System.Text.Json;
using static TShockData.ItemAudit;

namespace TShockData;

// Immutable catalogs built offline. No Terraria calls on the review thread.
internal sealed partial class ItemAuditWindow
{
    private sealed record Recipe(int Item, int Count, int[][] Needs);
    private sealed record Catalog(Recipe[] Recipes, Dictionary<int, Dictionary<int, int>> Shops);
    private sealed record Container(int ItemId, int RequiredItemId, int HeldItemId, Dictionary<int, long> Outputs);
    private sealed record Loot(Container[] Containers);
    private static class Sources
    {
        private static T Read<T>(string name)
        {
            using var resource = typeof(ItemAuditWindow).Assembly.GetManifestResourceStream("AntiCheat." + name)
                ?? throw new InvalidDataException(name);
            return JsonSerializer.Deserialize<T>(resource, new JsonSerializerOptions(JsonSerializerDefaults.Web))
                ?? throw new InvalidDataException(name);
        }
        private static readonly Catalog catalog = Read<Catalog>("review-catalog.json");
        internal static readonly Dictionary<int, Recipe[]> Recipes = catalog.Recipes.GroupBy(r => r.Item)
            .ToDictionary(g => g.Key, g => g.ToArray());
        internal static readonly Dictionary<int, Dictionary<int, int>> Shops = catalog.Shops;
        internal static readonly Dictionary<int, Container> Bags = Read<Loot>("container-loot.json").Containers
            .Where(b => b.RequiredItemId == 0 && b.HeldItemId == 0)
            .GroupBy(b => b.ItemId).Where(g => g.Count() == 1).ToDictionary(g => g.Key, g => g.First());
    }

    private readonly Queue<Change> materials = new();
    private readonly Queue<(long Time, int Type)> products = new();
    private readonly List<(Change Row, long Count)> reserved = new();
    // A bag may produce several distinct rewards. Each output gets its own
    // bounded allowance. Never spend the same bag twice for one reward type.
    private sealed record Roll(long Time, Container Bag, Dictionary<int, long> Used);
    private readonly Queue<Roll> rolls = new();
    private void ObserveSource(Change c)
    {
        if (c.Debit > 0 && !Coin(c.Fact.Before.Type) && c.Fact.Kind is "slot" or "craft_material")
        {
            if (materials.Count == Capacity) { materials.Dequeue(); Clipped(); }
            materials.Enqueue(c);
        }
        if (c.Increase > 0 && c.Fact.Kind == "slot" && !Coin(c.Fact.After.Type) && c.Fact.Result == "verified")
        {
            if (products.Count == Capacity) products.Dequeue();
            products.Enqueue((c.Entry.Time, c.Fact.After.Type));
        }
    }

    private bool Crafted(int output, long amount, long time)
    {
        if (!Sources.Recipes.TryGetValue(output, out var recipes)) return false;
        foreach (var recipe in recipes)
        {
            if (recipe.Count <= 0 || amount % recipe.Count != 0) continue;
            reserved.Clear();
            bool complete = true;
            long latest = 0;
            foreach (var need in recipe.Needs)
            {
                long remaining = amount / recipe.Count * need[0];
                foreach (var d in materials)
                {
                    var f = d.Fact;
                    if (d.Debit == 0 || d.Entry.Time < time - 8000 || d.Entry.Time > time + 250 ||
                        f.Before.Type == output || !need.AsSpan(1).Contains(f.Before.Type)) continue;
                    long take = Math.Min(remaining, d.Debit);
                    reserved.Add((d, take));
                    d.Debit -= take;
                    latest = Math.Max(latest, d.Entry.Time);
                    remaining -= take;
                    if (remaining == 0) break;
                }
                if (remaining > 0) { complete = false; break; }
            }
            if (complete && latest >= time - 1500) return true;
            foreach (var (d, qty) in reserved) d.Debit += qty;
        }
        return false;
    }

    private bool Opened(int output, long amount, long time)
    {
        foreach (var roll in rolls)
        {
            if (roll.Time < time - 350 || roll.Time > time + 250 ||
                !roll.Bag.Outputs.TryGetValue(output, out var limit)) continue;
            long used = roll.Used.GetValueOrDefault(output);
            if (limit - used < amount) continue;
            roll.Used[output] = used + amount;
            return true;
        }
        foreach (var d in materials)
        {
            if (d.Fact.Kind != "slot" || d.Debit <= 0 || d.Entry.Time < time - 350 || d.Entry.Time > time + 250 ||
                !Sources.Bags.TryGetValue(d.Fact.Before.Type, out var bag) ||
                !bag.Outputs.TryGetValue(output, out var max) || max < amount) continue;
            // A bag loss alone cannot explain an unrelated credit. Require another
            // possible reward nearby and cap all credits from the same roll.
            foreach (var (ms, type) in products)
            {
                if (ms < time - 350 || ms > time + 250 || type == output || !bag.Outputs.ContainsKey(type)) continue;
                d.Debit--;
                if (rolls.Count == Capacity) { rolls.Dequeue(); Clipped(); }
                rolls.Enqueue(new(d.Entry.Time, bag, new() { [output] = amount }));
                return true;
            }
        }
        return false;
    }

    private bool Bought(Fact f, long amount, long time)
    {
        if (f.Npc <= 0 || !Sources.Shops.TryGetValue(f.Npc, out var items) ||
            !items.TryGetValue(f.After.Type, out int price)) return false;
        long paid = 0;
        foreach (var fee in fees)
            if (fee.Npc == f.Npc && time - fee.Time is >= 0 and <= 5000) paid += fee.Change;
        // Check both the product and a plausible integral unit price, including happiness.
        if (paid <= 0 || paid % amount != 0 || paid / amount < Math.Max(1, price / 2) ||
            paid / amount > price * 3L / 2) return false;
        fees.Clear();
        return true;
    }

    // Only use identifiable material losses once. Matching an inventory transfer
    // always runs before these inferences. Keep partial, uncertain cases for review.
    private bool Explained((int, int) key, Growth g, long now)
    {
        while (materials.TryPeek(out var d) && d.Entry.Time < now - 8000) materials.Dequeue();
        while (products.TryPeek(out var p) && p.Time < now - 350) products.Dequeue();
        while (rolls.TryPeek(out var roll) && roll.Time < now - 350) rolls.Dequeue();
        if (key.Item1 == 71) return g.Amount >= Platinum && Opened(71, g.Amount, now);
        return Bought(g.Primary.Fact, g.Amount, now) || Crafted(key.Item1, g.Amount, now)
            || Opened(key.Item1, g.Amount, now);
    }
}
