using MonoMod.RuntimeDetour;
using Terraria;

namespace TShockData;

/// <summary>Observe completed native operations; never retain a mutable ground-slot predicate.</summary>
internal static class ItemBalanceNativeHooks
{
    private delegate void ReadOriginal(MessageBuffer self, int start, int length, out int messageType);
    private delegate void InstanceOriginal(WorldItem self, Predicate<Player> recipients, int lifetime);
    private static Hook? readHook, instanceHook;
    private static Action<int, int, int, int, int>? pickedUp, issued;
    private static Action<Exception>? observerFailed;

    internal static void Initialize(Action<int, int, int, int, int> pickup, Action<int, int, int, int, int> instance,
        Action<Exception>? failed = null)
    {
        pickedUp = pickup;
        issued = instance;
        observerFailed = failed;
        try
        {
            readHook = new Hook(typeof(MessageBuffer).GetMethod(nameof(MessageBuffer.GetData),
                [typeof(int), typeof(int), typeof(int).MakeByRefType()])!, Read);
            instanceHook = new Hook(typeof(WorldItem).GetMethod(nameof(WorldItem.MakeInstanced),
                [typeof(Predicate<Player>), typeof(int)])!, MakeInstanced);
        }
        catch
        {
            Dispose();
            throw; // Do not silently run a partially observed accounting detector.
        }
    }

    internal static void Dispose()
    {
        readHook?.Dispose(); instanceHook?.Dispose();
        readHook = instanceHook = null;
        pickedUp = issued = null;
        observerFailed = null;
    }

    private static void Observe(Action notification)
    {
        try { notification(); }
        catch (Exception ex)
        {
            // Accounting is optional: never turn a completed vanilla action into a packet error.
            pickedUp = issued = null;
            var failed = observerFailed;
            observerFailed = null;
            try { failed?.Invoke(ex); } catch { /* Even a failing diagnostic sink must not affect vanilla. */ }
        }
    }

    private static void Read(ReadOriginal original, MessageBuffer self, int start, int length, out int messageType)
    {
        WorldItem? before = null;
        int id = -1, type = 0, prefix = 0, stack = 0;
        if (Main.netMode == 2 && start >= 0 && length >= 3 && start + 3 <= self.readBuffer.Length
            && self.readBuffer[start] == 151)
        {
            id = System.Buffers.Binary.BinaryPrimitives.ReadInt16LittleEndian(self.readBuffer.AsSpan(start + 1, 2));
            if (id >= 0 && id < Main.maxItems && id < Main.item.Length)
            {
                var item = Main.item[id];
                if (!item.IsAir && item.playerIndexTheItemIsReservedFor == self.whoAmI
                    && Main.timeItemSlotCannotBeReusedFor[id] <= 0)
                { before = item; type = item.type; prefix = item.prefix; stack = item.stack; }
            }
        }
        original(self, start, length, out messageType);
        // Vanilla clears this object, not whatever might occupy its array index later.
        if (before != null && before.IsAir)
            Observe(() => pickedUp?.Invoke(self.whoAmI, id, type, prefix, stack));
    }

    private static void MakeInstanced(InstanceOriginal original, WorldItem self, Predicate<Player> recipients, int lifetime)
    {
        int id = self.whoAmI, type = self.type, prefix = self.prefix, stack = self.stack;
        var selected = new HashSet<int>();
        original(self, player =>
        {
            bool selectedPlayer = recipients(player);
            if (selectedPlayer) selected.Add(player.whoAmI);
            return selectedPlayer;
        }, lifetime);
        if (Main.netMode != 2 || stack <= 0 || id < 0 || id >= Main.maxItems
            || !self.IsAir || Main.timeItemSlotCannotBeReusedFor[id] <= 0) return;
        foreach (int who in selected) Observe(() => issued?.Invoke(who, id, type, prefix, stack));
    }
}
