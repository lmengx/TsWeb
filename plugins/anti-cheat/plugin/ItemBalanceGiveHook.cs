using System.Collections.Concurrent;
using System.Reflection;
using MonoMod.Cil;
using MonoMod.RuntimeDetour;
using Terraria;
using Terraria.ID;
using TShockAPI;

namespace TShockData;

// Instrument only TShock's own Give and Item call sites. Other commands and plugins also
// call GiveItemCheck. Command text alone is never evidence of a delivery.
internal static class ItemBalanceGiveHook
{
    internal sealed record Delivery(TSPlayer Owner, int Account, int World, int Type, int Prefix,
        int Delivered, int Authorized, int GroundSlot, WorldItem? Ground, long At, string Command, int Slot = -1, int Before = 0);
    private static readonly ConcurrentQueue<Delivery> Pending = new();
    private static ILHook? hook;

    private static ILHook? itemHook;

    internal static void Initialize()
    {
        hook = Observe("Give", "/give");
        itemHook = Observe("Item", "/item");
    }

    private static ILHook? Observe(string methodName, string command)
    {
        try
        {
            var give = typeof(Commands).GetMethod(methodName, BindingFlags.Static | BindingFlags.NonPublic,
                null, [typeof(CommandArgs)], null) ?? throw new MissingMethodException("Commands." + methodName);
            return new ILHook(give, il =>
            {
                var cursor = new ILCursor(il);
                var method = typeof(TSPlayer).GetMethod(nameof(TSPlayer.GiveItemCheck),
                    [typeof(int), typeof(string), typeof(int), typeof(int)])!;
                cursor.GotoNext(i => i.MatchCallOrCallvirt(method));
                cursor.Remove();
                cursor.EmitDelegate<Func<TSPlayer, int, string, int, int, bool>>(
                    (player, type, name, stack, prefix) => GiveChecked(player, type, name, stack, prefix, command));
            });
        }
        catch (Exception ex) { Warn(command, ex); return null; }
    }

    internal static void Dispose()
    {
        hook?.Dispose();
        itemHook?.Dispose();
        hook = itemHook = null;
        Pending.Clear();
    }

    private static void Warn(string command, Exception ex)
    {
        ItemAudit.Miss();
        try { TShock.Log.ConsoleError($"[物品检测] {command} 发放观测失败：" + ex.Message); }
        catch { /* diagnostics must not change command execution */ }
    }

    private static (int Stack, int Prefix) Read(TSPlayer player, int slot, int type)
    {
        var item = new PlayerItemSlotID.SlotReference(player.TPlayer, slot).Item;
        return item.type == type && !item.IsAir ? (item.stack, item.prefix) : default;
    }

    private static bool GiveChecked(TSPlayer player, int type, string name, int stack, int prefix, string command)
    {
        int account = 0, world = Main.worldID;
        (int Stack, int Prefix)[]? before = null;
        bool[]? empty = null;
        try
        {
            if (stack > 0 && player.IsLoggedIn && player.Active)
            {
                account = player.Account?.ID ?? 0;
                before = new (int, int)[PlayerItemSlotID.InventoryMouseItem];
                for (int i = 0; i < before.Length; i++) before[i] = Read(player, i, type);
                empty = new bool[Math.Min(Main.maxItems, Main.item.Length)];
                for (int i = 0; i < empty.Length; i++) empty[i] = Main.item[i] is null or { IsAir: true };
            }
        }
        catch (Exception ex) { before = null; Warn(command, ex); }

        // Keep the original ban checks, return value and exceptions. Never retry a grant.
        bool success = player.GiveItemCheck(type, name, stack, prefix);
        if (!success || before == null || empty == null) return success;
        try
        {
            long at = ItemBalanceMonitor.Clock();
            int left = stack;
            for (int i = 0; i < before.Length; i++)
            {
                var now = Read(player, i, type);
                int gained = now.Stack - before[i].Stack;
                if (gained <= 0) continue;
                // When filling an occupied stack TShock preserves its old prefix.
                int allowed = now.Prefix == (before[i].Stack > 0 ? before[i].Prefix : prefix)
                    ? Math.Min(left, gained) : 0;
                Pending.Enqueue(new(player, account, world, type, now.Prefix, gained, allowed, -1, null, at, command, i, before[i].Stack));
                left -= allowed;
            }
            if (left > 0)
                for (int i = 0; i < empty.Length; i++)
                {
                    var item = Main.item[i];
                    if (!empty[i] || item == null || item.IsAir || item.playerIndexTheItemIsReservedFor != player.Index
                        || item.type != type || item.prefix != prefix || item.stack != left) continue;
                    Pending.Enqueue(new(player, account, world, type, prefix, left, left, i, item, at, command));
                    break;
                }
        }
        catch (Exception ex) { Warn(command, ex); }
        return success;
    }

    // Console commands can run off the game thread. Only the game thread records the delivery.
    internal static bool TryRead(out Delivery? delivery) => Pending.TryDequeue(out delivery);
}
