using System.Buffers.Binary;
using System.Collections.Concurrent;
using TerrariaApi.Server;
using TShockAPI;
using TShockData;

class Program
{
    static int checks;
    static void Check(bool value, string message) { checks++; if (!value) throw new Exception(message); }
    static GetDataEventArgs Request(int x, int y, int sender = 1)
    {
        var args = new GetDataEventArgs { MsgID = (PacketTypes)159, Index = 3, Length = 5 };
        args.Msg.whoAmI = sender;
        BinaryPrimitives.WriteUInt16LittleEndian(args.Msg.readBuffer.AsSpan(3), (ushort)x);
        BinaryPrimitives.WriteUInt16LittleEndian(args.Msg.readBuffer.AsSpan(5), (ushort)y);
        return args;
    }
    static bool Send(int x, int y, int sender = 1)
    {
        var args = Request(x, y, sender); ServerApi.Hooks.NetGetData.Invoke(args); return args.Handled;
    }
    static void Position(int x, int y) => Terraria.Main.player[1].Center = new() { X = x * 200 * 16 + 160, Y = y * 150 * 16 + 160 };
    static void Flush(TerrariaPlugin owner)
    {
        MapRevealGuard.Dispose(owner); MapRevealGuard.AuditCompletion.GetAwaiter().GetResult();
    }
    static void Main()
    {
        var owner = new TerrariaPlugin();
        TShock.Players[1] = new(); Position(20, 5);
        MapRevealGuard.Initialize(owner); MapRevealGuard.Initialize(owner);
        Check(ServerApi.Hooks.NetGetData.Count == 1 && ServerApi.Hooks.ServerLeave.Count == 1, "idempotent mount");
        for (int x = 18; x <= 22; x++) for (int y = 3; y <= 7; y++)
            Check(!Send(x, y), "nearby request retained");
        for (int i = 0; i < 1000; i++) Check(!Send(20, 5), "repeated nearby loads do not trigger rate ban");
        Position(0, 0); Check(!Send(0, 0) && !Send(2, 2), "world edge");
        Position(41, 15); Check(!Send(41, 15), "far world edge");
        Position(5, 3); Check(!Send(5, 3), "legitimate teleport immediately uses new location");
        Position(20, 5);
        var player = Terraria.Main.player[1];
        player.inventory[0].createTile = 213; Terraria.Main.tileRope[213] = true; player.controlUseItem = true;
        Check(!Send(20, 15), "vanilla long rope requests retained");
        Check(Send(30, 15), "rope does not allow arbitrary world columns");
        Check(Send(20, 0), "rope exception is downward only");
        player.controlUseItem = false;
        Check(Send(20, 15), "idle rope is not an exception");
        player.controlUseItem = true; player.selectedItem = -1;
        Check(Send(20, 15), "invalid inventory slot safely rejected");
        player.selectedItem = 0; player.inventory[0].createTile = -1;
        Check(Send(20, 15), "non-rope tool does not permit distant requests");
        player.controlUseItem = false;
        foreach (int length in new[] { 0, 1, 4, 6, 500 })
        {
            var args = Request(20, 5); args.Length = length; ServerApi.Hooks.NetGetData.Invoke(args);
            Check(args.Handled, "malformed packet length blocked");
        }
        foreach (int index in new[] { -1, 13, int.MaxValue })
        {
            var args = Request(20, 5); args.Index = index; ServerApi.Hooks.NetGetData.Invoke(args);
            Check(args.Handled, "malformed buffer boundary blocked");
        }
        var exact = Request(20, 5); exact.Index = 12;
        BinaryPrimitives.WriteUInt16LittleEndian(exact.Msg.readBuffer.AsSpan(12), 20);
        BinaryPrimitives.WriteUInt16LittleEndian(exact.Msg.readBuffer.AsSpan(14), 5);
        ServerApi.Hooks.NetGetData.Invoke(exact); Check(!exact.Handled, "exact buffer end allowed");
        Check(Send(65535, 5) && Send(20, 65535) && Send(42, 5) && Send(20, 16), "unsigned and out-of-world coordinates blocked");
        foreach (int sender in new[] { -1, 3, int.MaxValue }) Check(Send(20, 5, sender), "invalid sender rejected");
        Check(Send(20, 5, 2), "absent player rejected");
        TShock.Players[2] = new() { Active = false }; Check(Send(20, 5, 2), "inactive player rejected");
        var initial = Request(0, 0); initial.MsgID = (PacketTypes)8;
        ServerApi.Hooks.NetGetData.Invoke(initial); Check(!initial.Handled, "initial world load packet untouched");
        var other = Request(0, 0); other.MsgID = (PacketTypes)13;
        ServerApi.Hooks.NetGetData.Invoke(other); Check(!other.Handled, "movement packets untouched");
        var handled = Request(0, 0); handled.Handled = true;
        ServerApi.Hooks.NetGetData.Invoke(handled); Check(handled.Handled, "previous handlers respected");
        player.Center.X = float.NaN; Check(Send(20, 5), "nonfinite player position cannot bypass check"); Position(20, 5);
        Flush(owner); AntiCheatLog.Entries.Clear();

        // Exact Hero traversal: X outer, Y inner. No grace period downloads the map.
        TShock.Players[1] = new(); MapRevealGuard.Initialize(owner);
        int dropped = 0, allowed = 0;
        for (int x = 0; x < 42; x++) for (int y = 0; y < 16; y++)
            if (Send(x, y)) dropped++; else allowed++;
        Flush(owner);
        Check(allowed == 25 && dropped == 647, "Hero full-map scan drops every remote section");
        Check(AntiCheatLog.Entries.Count == 1, "full-map scan emits one throttled audit");
        var log = AntiCheatLog.Entries.Single();
        Check(log.Category == "map-reveal" && log.Method == "drop" && log.Detail.Contains("8"), "audit has category and evidence");
        Check(ServerApi.Hooks.NetGetData.Count == 0 && ServerApi.Hooks.ServerLeave.Count == 0, "dispose removes hooks");
        Check(!Send(0, 0), "disabled guard no longer intercepts");

        var state = new MapRevealGuard.ScanState();
        for (int i = 0; i < 1000; i++) Check(!state.Observe(1, 0), "duplicate remote section alone is not full-map evidence");
        for (int i = 2; i <= 7; i++) Check(!state.Observe(i, 4999), "distinct threshold not reached");
        Check(state.Observe(8, 4999), "eighth distinct section triggers");
        for (int i = 0; i < 10000; i++) Check(!state.Observe(i, 4999), "reports throttled under storm");
        Check(state.Sections.Count == 8, "distinct memory bounded");
        Check(!state.Observe(9, 5000) && state.Sections.Count == 1, "fixed window resets at boundary");
        for (int i = 10; i < 17; i++) Check(!state.Observe(i, 5000), "next window still report-throttled");
        for (int i = 0; i < 7; i++) Check(!state.Observe(i, 14999), "new window collects fresh evidence");
        Check(state.Observe(7, 14999), "new scan report recovers at ten seconds");

        // A prior slot, leave, or world cannot contribute seven sections to another session.
        AntiCheatLog.Entries.Clear(); MapRevealGuard.Initialize(owner);
        for (int reset = 0; reset < 4; reset++)
        {
            TShock.Players[1] = new();
            for (int y = 0; y < 7; y++) Check(Send(0, y), "pre-reset evidence blocked");
            if (reset == 0) TShock.Players[1] = new();
            if (reset == 1) ServerApi.Hooks.ServerLeave.Invoke(new() { Who = 1 });
            if (reset == 2) Terraria.Main.worldID++;
            if (reset == 3) { Terraria.Main.maxTilesX = 6400; Terraria.Main.maxSectionsX = 32; }
            Check(Send(0, 7), "post-reset first evidence blocked");
        }
        Flush(owner); Check(AntiCheatLog.Entries.IsEmpty, "connection and world resets discard old evidence");
        Terraria.Main.maxTilesX = 8400; Terraria.Main.maxSectionsX = 42;

        // The audit sink may stall; packet handling must not wait and queue stays bounded.
        int auditWorld = Terraria.Main.worldID; AntiCheatLog.Gate.Reset(); AntiCheatLog.Entered.Reset(); MapRevealGuard.Initialize(owner);
        try
        {
            for (int i = 0; i < 8; i++) Send(0, i);
            Check(AntiCheatLog.Entered.Wait(TimeSpan.FromSeconds(5)), "audit worker entered slow sink");
            var flood = Task.Run(() =>
            {
                for (int scan = 0; scan < 100; scan++)
                {
                    System.Diagnostics.Stopwatch.Now += 10000;
                    for (int y = 0; y < 8; y++) if (!Send(0, y)) throw new Exception("flood request escaped");
                }
            });
            Check(flood.Wait(TimeSpan.FromSeconds(5)), "slow logging cannot block packet path");
            Terraria.Main.worldID++;
            Check(AntiCheatLog.Entries.IsEmpty, "packet path never writes synchronously");
        }
        finally
        {
            MapRevealGuard.Dispose(owner); AntiCheatLog.Gate.Set(); MapRevealGuard.AuditCompletion.GetAwaiter().GetResult();
        }
        Check(AntiCheatLog.Entries.Count == 33, "32 queued entries plus one active writer");
        Check(AntiCheatLog.Entries.All(e => e.WorldId == auditWorld.ToString()), "queued audits retain detection world after world switch");
        Console.WriteLine($"map reveal checks passed: {checks}");
    }
}
namespace Terraria
{
    public static class Main
    {
        public static int worldID = 1, maxTilesX = 8400, maxTilesY = 2400, maxSectionsX = 42, maxSectionsY = 16;
        public static bool[] tileRope = new bool[1000];
        public static Player[] player = Enumerable.Range(0, 3).Select(_ => new Player()).ToArray();
    }
    public struct Vector { public float X, Y; }
    public class Item { public int createTile = -1; }
    public class Player { public Vector Center; public bool controlUseItem; public int selectedItem; public Item[] inventory = { new() }; }
}
namespace TerrariaApi.Server
{
    public class TerrariaPlugin { }
    public class MessageBuffer { public int whoAmI; public byte[] readBuffer = new byte[16]; }
    public class GetDataEventArgs { public bool Handled; public int Index, Length; public PacketTypes MsgID; public MessageBuffer Msg = new(); }
    public class LeaveEventArgs { public int Who; }
    public class EventHook<T>
    {
        readonly List<Action<T>> handlers = new();
        public int Count => handlers.Count;
        public void Register(TerrariaPlugin p, Action<T> handler, int priority = 0) => handlers.Add(handler);
        public void Deregister(TerrariaPlugin p, Action<T> handler) => handlers.Remove(handler);
        public void Invoke(T args) { foreach (var h in handlers.ToArray()) h(args); }
    }
    public static class ServerApi { public static HookSet Hooks = new(); }
    public class HookSet { public EventHook<GetDataEventArgs> NetGetData = new(); public EventHook<LeaveEventArgs> ServerLeave = new(); }
}
namespace TShockAPI
{
    public enum PacketTypes { }
    public class TSPlayer { public bool Active = true; public string Name = "test"; public Account? Account; }
    public class Account { public int ID; }
    public static class TShock { public static TSPlayer?[] Players = new TSPlayer?[3]; }
}
namespace TShockData
{
    public static class AntiCheatLog
    {
        public sealed record Entry(string Category, string Method, string Detail, string? WorldId);
        public static readonly ConcurrentQueue<Entry> Entries = new();
        public static readonly ManualResetEventSlim Gate = new(true), Entered = new(false);
        public static void Record(string name, int id, string category, string method, string detail, string? worldId = null)
        { Entered.Set(); Gate.Wait(); Entries.Enqueue(new(category, method, detail, worldId)); }
    }
}
namespace System.Diagnostics
{
    public static class Stopwatch
    {
        public static long Now;
        public static TimeSpan GetElapsedTime(long start) => TimeSpan.FromMilliseconds(Now);
    }
}
