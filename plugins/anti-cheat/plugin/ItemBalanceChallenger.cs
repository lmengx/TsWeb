using Terraria;
using Terraria.ID;
using TerrariaApi.Server;
using TShockAPI;
using Bridge = TsWeb.Balance.ChallengerBalanceBridge;

namespace TShockData;

internal static partial class ItemBalanceMonitor
{
    private static IDisposable? challengerListener;
    private sealed record DropOrigin(object Token, int World, WorldItem Item, int Type, int Prefix,
        int Stack, string Source, long Expires);
    private static readonly Dictionary<int, DropOrigin> challengerDrops = new();
    [ThreadStatic] private static string? instanceOrigin;

    private static void StopChallenger()
    {
        challengerListener?.Dispose();
        challengerListener = null;
        challengerDrops.Clear();
        instanceOrigin = null;
    }

    private static Action? ObserveChallenger(object provider, TSPlayer? player, string source, int slot, int value)
    {
        var listener = challengerListener;
        var token = Bridge.ProviderToken;
        if (!initialized || listener == null || token == null || Main.netMode != 2
            || provider.GetType().FullName != "Challenger.Challenger"
            || !ServerApi.Plugins.Any(c => ReferenceEquals(c.Plugin, provider))) return null;

        if (source is Bridge.Royal or Bridge.VolatileGel)
        {
            if ((uint)slot < Main.maxItems && slot < Main.item.Length && Main.item[slot] is { active: true } item
                && item.type == value && item.stack == 1) MarkDrop(token, slot, item, source);
            return null;
        }

        if (player == null || (uint)player.Index >= TShock.Players.Length || TShock.Players[player.Index] != player
            || !player.Active || !player.IsLoggedIn) return null;
        int account = player.Account?.ID ?? 0, world = Main.worldID;
        bool Valid() => listener == challengerListener && token == Bridge.ProviderToken
            && Main.worldID == world && TShock.Players[player.Index] == player
            && player.Active && player.IsLoggedIn && (player.Account?.ID ?? 0) == account;

        if (source == Bridge.Quiver)
        {
            if ((uint)slot >= PlayerItemSlotID.InventoryMouseItem) return null;
            var item = new PlayerItemSlotID.SlotReference(player.TPlayer, slot).Item;
            if (item.IsAir || !item.consumable || item.ammo <= 0 || Ignored(item.type)
                || value <= item.stack || value > item.maxStack) return null;
            int type = item.type, prefix = item.prefix, before = item.stack;
            return () =>
            {
                if (!Valid() || !ReferenceEquals(item, new PlayerItemSlotID.SlotReference(player.TPlayer, slot).Item)
                    || item.type != type || item.prefix != prefix || item.stack <= before) return;
                var state = For(player);
                if (state == null) return;
                // Only pair this server write. Never issue an allowance to a subsequent packet.
                int delivered = item.stack - before;
                Delivery(state, "Challenger/quiver", slot, new(type, prefix, before),
                    new(type, prefix, item.stack), value - before, delivered);
            };
        }

        if (source is not (Bridge.Mining or Bridge.Bonus)) return null;
        // One snapshot per native mining wave or extra loot roll, never per tile.
        // Only newly occupied, ordinary ground slots can be tagged. Instanced
        // drops are handled by the existing MakeInstanced recipient observer.
        var empty = new bool[Math.Min(Main.maxItems, Main.item.Length)];
        for (int i = 0; i < empty.Length; i++) empty[i] = Main.item[i] is null or { active: false } or { IsAir: true };
        string? previous = instanceOrigin;
        instanceOrigin = source;
        return () =>
        {
            instanceOrigin = previous;
            if (!Valid()) return;
            for (int i = 0; i < empty.Length; i++)
                if (empty[i] && Main.item[i] is { active: true } item && !item.IsAir)
                    MarkDrop(token, i, item, source);
        };
    }

    private static void MarkDrop(object token, int slot, WorldItem item, string source)
    {
        if (Ignored(item.type) || item.stack <= 0 || Main.timeItemSlotCannotBeReusedFor[slot] > 0) return;
        challengerDrops[slot] = new(token, Main.worldID, item, item.type, item.prefix, item.stack,
            source, Clock() + PickupLifetimeMs);
    }

    private static bool CurrentDrop(int slot, DropOrigin mark, long now, object? token) =>
        token == mark.Token && mark.World == Main.worldID && now < mark.Expires
        && (uint)slot < Main.item.Length && ReferenceEquals(Main.item[slot], mark.Item);

    private static void ExpireChallengerDrops()
    {
        if (challengerDrops.Count == 0) return;
        long now = Clock();
        var token = Bridge.ProviderToken;
        foreach (var (slot, mark) in challengerDrops)
            if (!CurrentDrop(slot, mark, now, token) || !mark.Item.active || mark.Item.IsAir
                || mark.Type != mark.Item.type || mark.Prefix != mark.Item.prefix || mark.Stack != mark.Item.stack
                || Main.timeItemSlotCannotBeReusedFor[slot] > 0)
                challengerDrops.Remove(slot);
    }

    private static string PickupOrigin(int id, int type, int prefix, int quantity)
    {
        if (!challengerDrops.Remove(id, out var mark) || !CurrentDrop(id, mark, Clock(), Bridge.ProviderToken)
            || mark.Type != type || mark.Prefix != prefix || mark.Stack != quantity) return "";
        return $"挑战者 {mark.Source} ";
    }
}
