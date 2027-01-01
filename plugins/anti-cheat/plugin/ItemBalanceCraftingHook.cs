using MonoMod.RuntimeDetour;
using Terraria;
using Terraria.GameContent;
using TShockAPI;

namespace TShockData;

/// <summary>Remote chest crafting mutates server chests directly, without ChestItemChange.</summary>
internal static class ItemBalanceCraftingHook
{
    private static Hook? hook;
    private static Action<int, int, int, int>? consumed;
    private delegate void Original(int who, List<Recipe.RequiredItemEntry> items, List<Chest> chests);

    internal static void Initialize(Action<int, int, int, int> observer)
    {
        consumed = observer;
        try
        {
            var method = typeof(CraftingRequests).GetMethod(nameof(CraftingRequests.HandleRequest),
                new[] { typeof(int), typeof(List<Recipe.RequiredItemEntry>), typeof(List<Chest>) });
            if (method == null) throw new MissingMethodException("CraftingRequests.HandleRequest");
            hook = new Hook(method, Observe);
        }
        catch (Exception ex)
        {
            ItemAudit.Miss();
            TShock.Log.ConsoleError("[物品检测] 远程箱子合成记账未启用：" + ex.Message);
        }
    }

    internal static void Dispose()
    {
        hook?.Dispose();
        hook = null;
        consumed = null;
    }

    private static void Observe(Original original, int who, List<Recipe.RequiredItemEntry> items, List<Chest> chests)
    {
        // Snapshot actual stacks, not the requested quantity: a denied request consumes
        // nothing, and other hooks may reject particular chests.
        var before = chests.Where(c => c != null).Distinct()
            .SelectMany(c => c.item.Take(c.maxItems).Select((item, slot) =>
                (Chest: c, Slot: slot, Type: item.type, Prefix: item.prefix, Stack: item.stack))).ToArray();
        try { original(who, items, chests); }
        finally
        {
            foreach (var old in before)
            {
                var now = old.Chest.item[old.Slot];
                int lost = old.Stack - (now.type == old.Type && now.prefix == old.Prefix ? now.stack : 0);
                if (old.Type > 0 && lost > 0) consumed?.Invoke(who, old.Type, old.Prefix, lost);
            }
        }
    }
}
