using MonoMod.RuntimeDetour;
using Terraria;
using Terraria.Localization;
using TShockData;
using Game = Terraria.Main;

// Real 1.4.5.8 packet parsing, WorldItem and MonoMod hooks; no socket is opened.
internal static class NativeBalanceChecks
{
    private delegate void SendOriginal(int msgType, int remoteClient, int ignoreClient, NetworkText? text,
        int number, float number2, float number3, float number4, int number5, int number6, int number7);
    private static int checks;
    private static void Check(bool value, string message)
    { checks++; if (!value) throw new Exception(message); }
    private static void SuppressNetwork(SendOriginal original, int msgType, int remoteClient, int ignoreClient,
        NetworkText? text, int number, float number2, float number3, float number4, int number5, int number6, int number7) { }

    public static void Main()
    {
        Terraria.Program.SavePath = AppContext.BaseDirectory;
        Game.netMode = 2;
        Game.player = Enumerable.Range(0, 256).Select(i => new Player { whoAmI = i, active = i < 2 }).ToArray();
        Game.item = Enumerable.Range(0, 401).Select(i => new WorldItem { whoAmI = i }).ToArray();
        Netplay.Clients[0] = new RemoteClient { State = 10 };
        using var network = new Hook(typeof(NetMessage).GetMethod(nameof(NetMessage.SendData))!, SuppressNetwork);
        var pickups = new List<(int Who, int Id, int Type, int Prefix, int Stack)>();
        var issued = new List<(int Who, int Id, int Type, int Prefix, int Stack)>();
        void Initialize() => ItemBalanceNativeHooks.Initialize((w, i, t, p, s) => pickups.Add((w, i, t, p, s)),
            (w, i, t, p, s) => issued.Add((w, i, t, p, s)));
        void Pickup(int id)
        {
            var message = new MessageBuffer { whoAmI = 0 };
            message.readBuffer[0] = 151;
            System.Buffers.Binary.BinaryPrimitives.WriteInt16LittleEndian(message.readBuffer.AsSpan(1), (short)id);
            message.GetData(0, 3, out int kind);
            Check(kind == 151, "native packet kind preserved");
        }
        Initialize();
        try
        {
            Game.item[0] = new WorldItem(new Item(3) { stack = 4 }) { whoAmI = 0, playerIndexTheItemIsReservedFor = 0 };
            var old = Game.item[0];
            Pickup(0);
            Check(old.IsAir && pickups.Count == 1 && pickups[0] == (0, 0, 3, 0, 4), "accepted native pickup is snapshotted immediately");
            Game.item[0] = new WorldItem(new Item(9)) { whoAmI = 0 };
            Check(pickups[0].Type == 3 && pickups[0].Stack == 4, "reuse cannot change captured receipt");
            Game.item[0].playerIndexTheItemIsReservedFor = 1;
            Pickup(0); Check(pickups.Count == 1 && !Game.item[0].IsAir, "foreign reservation is never a receipt");
            Game.item[0].playerIndexTheItemIsReservedFor = 0;
            Game.timeItemSlotCannotBeReusedFor[0] = 10;
            Pickup(0); Check(pickups.Count == 1, "cooldown rejection is never a receipt");
            Game.timeItemSlotCannotBeReusedFor[0] = 0;

            Game.item[1] = new WorldItem(new Item(3318)) { whoAmI = 1 };
            Game.item[1].MakeInstanced(p => p.whoAmI == 1);
            Check(Game.item[1].IsAir && Game.timeItemSlotCannotBeReusedFor[1] > 0, "vanilla clears and locks instanced slot");
            Check(issued.Count == 1 && issued[0] == (1, 1, 3318, 0, 1), "only actual selected recipient is credited");
            Game.item[1].MakeInstanced(_ => true);
            Check(issued.Count == 1, "empty instanced replay issues no budget");
        }
        finally { ItemBalanceNativeHooks.Dispose(); }
        Game.item[0] = new WorldItem(new Item(3)) { whoAmI = 0, playerIndexTheItemIsReservedFor = 0 };
        Pickup(0); Check(pickups.Count == 1, "dispose removes native observer");
        Initialize();
        Game.item[0] = new WorldItem(new Item(3)) { whoAmI = 0, playerIndexTheItemIsReservedFor = 0 };
        Pickup(0); Check(pickups.Count == 2, "reload has exactly one observer");
        ItemBalanceNativeHooks.Dispose();
        int faults = 0;
        ItemBalanceNativeHooks.Initialize((w, i, t, p, s) => throw new Exception("injected observer failure"),
            (w, i, t, p, s) => throw new Exception("must be suspended"), _ => faults++);
        Game.item[0] = new WorldItem(new Item(3)) { whoAmI = 0, playerIndexTheItemIsReservedFor = 0 };
        Pickup(0);
        Check(Game.item[0].IsAir && faults == 1, "observer failure never escapes a completed native pickup");
        Game.item[1] = new WorldItem(new Item(3318)) { whoAmI = 1 };
        Game.item[1].MakeInstanced(_ => true);
        Check(Game.item[1].IsAir && faults == 1, "observer failure suspends both sources and reports once");
        ItemBalanceNativeHooks.Dispose();
        Console.WriteLine($"native item balance checks passed: {checks}");
    }
}
