using System.Collections.Generic;

namespace TsWebShopUI;

public static partial class ShopUICore
{
    private readonly record struct ShopSlot(short Type, short Stack, byte Prefix, int Value, bool BuyOnce);
    private static readonly Dictionary<int, Dictionary<byte, ShopSlot>> ShopSnapshots = new();

    private static void ConfirmShopOpen(int who)
    {
        // A valid product/control report proves that packet 104 has reached an open panel.
        // Keep checking progression/config changes, but stop resending unchanged offers.
        if (_refreshing.ContainsKey(who)) _refreshing[who] = false;
    }

    private static void ForgetShopSnapshot(int who) => ShopSnapshots.Remove(who);

    private static void SyncShopSlot(int who, byte slot, short itemType, short stack, byte prefix, int value, bool buyOnce)
    {
        if (!ShopSnapshots.TryGetValue(who, out var snapshot)) ShopSnapshots[who] = snapshot = new();
        var next = new ShopSlot(itemType, stack, prefix, value, buyOnce);
        if (!_refreshing.GetValueOrDefault(who) && snapshot.TryGetValue(slot, out var previous) && previous == next) return;
        if (SendShopOverride(who, slot, itemType, stack, prefix, value, buyOnce)) snapshot[slot] = next;
    }
}
