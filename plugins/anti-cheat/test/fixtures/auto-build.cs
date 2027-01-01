using System.Buffers.Binary;
using System.Collections.Concurrent;
using TerrariaApi.Server;
using TShockAPI;
using TShockData;
using static TShockAPI.GetDataHandlers;

class Program
{
    static readonly TerrariaPlugin Owner = new();
    static int checks;
    static long Clock { get => System.Diagnostics.Stopwatch.Now; set => System.Diagnostics.Stopwatch.Now = value; }
    static TSPlayer Player => TShock.Players[1]!;
    static void Check(bool value, string message) { checks++; if (!value) throw new Exception(message); }
    static void Flush() { AutoBuildGuard.Dispose(Owner); AutoBuildGuard.AuditCompletion.GetAwaiter().GetResult(); }
    static void Fresh()
    {
        Flush(); AntiCheatLog.Entries.Clear(); Clock = 0;
        TShock.Players[1] = new() { Index = 1 }; AutoBuildGuard.Initialize(Owner);
    }
    static void Slot(int type, int stack = 99, byte prefix = 3, bool handled = false, int slot = 0, byte sender = 1)
    {
        var e = new PlayerSlotEventArgs { Player = Player, PlayerId = sender, Slot = (short)slot,
            Type = (short)type, Stack = (short)stack, Prefix = prefix, Handled = handled };
        PlayerSlot.Invoke(e);
        if (!e.Handled && sender == Player.Index && slot < Player.TPlayer.inventory.Length)
            Player.TPlayer.inventory[slot] = new() { type = type, stack = stack, prefix = prefix };
    }
    static void Build(int x, int y, int material = 1, EditAction action = EditAction.PlaceTile, bool handled = false)
    {
        var e = new TileEditEventArgs { Player = Player, X = x, Y = y, Action = action,
            EditData = (short)material, Handled = handled };
        TileEdit.Invoke(e); Check(e.Handled == handled, "behavior observation never blocks a tile edit");
    }
    static void Cycle(int x, int y, int type = 200)
    {
        var old = Player.TPlayer.inventory[0]; int oldType = old.type, stack = old.stack; byte prefix = old.prefix;
        Slot(type, 1, 0); Build(x, y, type); Slot(oldType, stack, prefix);
    }
    static void AssertNoLog(string reason) { Flush(); Check(AntiCheatLog.Entries.IsEmpty, reason); }
    static GetDataEventArgs Square(int width, int height, int x = 100, int y = 100)
    {
        var e = new GetDataEventArgs { MsgID = (PacketTypes)20, Index = 3, Length = 8 };
        e.Msg.whoAmI = 1;
        BinaryPrimitives.WriteInt16LittleEndian(e.Msg.readBuffer.AsSpan(3), (short)x);
        BinaryPrimitives.WriteInt16LittleEndian(e.Msg.readBuffer.AsSpan(5), (short)y);
        e.Msg.readBuffer[7] = (byte)width; e.Msg.readBuffer[8] = (byte)height;
        return e;
    }
    static void Main()
    {
        Fresh(); AutoBuildGuard.Initialize(Owner);
        Check(PlayerSlot.Count == 1 && TileEdit.Count == 1 && PaintTile.Count == 1 && PaintWall.Count == 1
            && PlaceObject.Count == 1 && ServerApi.Hooks.NetGetData.Count == 1 && ServerApi.Hooks.ServerLeave.Count == 1, "idempotent mounts");
        for (int i = 0; i < 100; i++) { Clock = i * 10; Build(100 + i, 100); }
        AssertNoLog("fast same-material normal building is not enough evidence");
        Fresh();
        for (int i = 0; i < 100; i++) { Clock = i * 10; Build(100 + i, 100, i % 2); }
        AssertNoLog("two material hotbar switching alone is not enough evidence");
        Fresh();
        for (int i = 0; i < 100; i++) { Clock = i * 500; Build(100 + i, 100, i % 6); }
        AssertNoLog("normal paced multi-material construction retained");
        Fresh();
        for (int i = 0; i < 100; i++) { Clock = i * 10; Build(100, 100, i % 6); }
        AssertNoLog("same-coordinate retries are not a blueprint");
        Fresh();
        for (int i = 0; i < 24; i++) { Clock = i * 80; Build(100 + i, 100, i % 6); }
        Flush(); Check(AntiCheatLog.Entries.Count == 1, "high-frequency multi-material placement is reported");
        var entry = AntiCheatLog.Entries.Single();
        Check(entry.Category == "auto-build" && entry.Method == "log" && entry.Detail.Contains("材料切换"), "audit includes behavioral evidence");

        // Hero sends 13 -> 5(target) -> 17/63/64 -> 5(original) in the same frame,
        // with a 600ms confirmation delay between cells. Net zero inventory is still detected.
        Fresh();
        for (int i = 0; i < 8; i++) { Clock = i * 600; Cycle(100 + i, 100); }
        Flush(); Check(AntiCheatLog.Entries.Count == 1, "Hero low-rate slot swap and restore sequence detected");
        Check(AntiCheatLog.Entries.Single().Detail.Contains("原样恢复"), "cycle audit explains swap evidence");
        Check(Player.TPlayer.inventory[0].type == 1000 && Player.TPlayer.inventory[0].stack == 99, "no inventory confiscation or mutation by detection");
        Fresh(); Player.TPlayer.inventory[0] = new() { type = 0, stack = 0, prefix = 0 };
        for (int i = 0; i < 8; i++) { Clock = i * 600; Cycle(100+i,100); }
        Flush(); Check(AntiCheatLog.Entries.Count == 1, "Hero building from an empty hand is also detected");
        Check(Player.TPlayer.inventory[0].type == 0 && Player.TPlayer.inventory[0].stack == 0, "empty hand is preserved");
        Fresh();
        for (int i = 0; i < 8; i++) { Clock = i * 600; Cycle(100, 100); }
        AssertNoLog("repeated retries at one coordinate do not satisfy cycle diversity");
        Fresh();
        for (int i = 0; i < 100; i++) { Clock = i * 10; Slot(200, 1, 0); Slot(1000); }
        AssertNoLog("inventory moves without build activity do not create cycles");
        Fresh();
        for (int i = 0; i < 8; i++)
        { Clock = i * 1000; Slot(200, 1, 0); Build(100+i, 100); Clock += 251; Slot(1000); }
        AssertNoLog("ordinary slow equipment switching does not match instant swap pattern");
        Fresh();
        for (int i = 0; i < 8; i++)
        { Clock = i * 600; Slot(200, 1, 0); Build(100+i,100,handled:true); Slot(1000); }
        AssertNoLog("Bouncer-rejected builds excluded from cycle evidence");
        Fresh();
        for (int i = 0; i < 100; i++)
        { Clock = i * 10; Slot(1000, 99-i); Build(100+i, 100); }
        AssertNoLog("normal stack consumption not counted as material swaps");
        Fresh();
        for (int i = 0; i < 24; i++) { Clock = i * 50; Build(100+i,100,i%6, EditAction.KillTile); }
        AssertNoLog("mining and destruction excluded");
        foreach (var action in new[] { EditAction.PlaceWire, EditAction.PoundTile, EditAction.SlopeTile })
        {
            Fresh(); for (int i = 0; i < 24; i++) Build(100+i,100,i%6,action);
            AssertNoLog("wiring and hammer operations excluded");
        }
        foreach (var action in new[] { EditAction.PlaceWall, EditAction.ReplaceTile, EditAction.ReplaceWall })
        {
            Fresh(); for (int i = 0; i < 24; i++) { Clock = i * 80; Build(100+i,100,i%6,action); }
            Flush(); Check(AntiCheatLog.Entries.Count == 1, "wall and replacement paths detected");
        }
        for (int kind = 0; kind < 3; kind++)
        {
            Fresh();
            for (int i = 0; i < 24; i++)
            {
                Clock = i * 80;
                if (kind == 0) PaintTile.Invoke(new() { Player = Player, X = 100+i, Y = 100, type = (byte)(i%6) });
                if (kind == 1) PaintWall.Invoke(new() { Player = Player, X = 100+i, Y = 100, type = (byte)(i%6) });
                if (kind == 2) PlaceObject.Invoke(new() { Player = Player, X = (short)(100+i), Y = 100, Type = (short)(i%6) });
            }
            Flush(); Check(AntiCheatLog.Entries.Count == 1, "paint and object paths share behavior detection");
        }
        Fresh();
        for (int i = 0; i < 8; i++)
        { Clock = i * 600; Slot(200,1,0,sender:2); Build(100+i,100); Slot(1000); }
        AssertNoLog("forged PlayerSlot owner excluded");
        Fresh();
        for (int i = 0; i < 8; i++)
        { Clock = i * 600; Slot(200,1,0,slot:1); Build(100+i,100); Slot(1000,slot:1); }
        AssertNoLog("non-selected storage slots excluded");
        for (int reset = 0; reset < 7; reset++)
        {
            Fresh(); for (int i = 0; i < 7; i++) { Clock = i * 600; Cycle(100+i,100); }
            if (reset == 0) TShock.Players[1] = new() { Index = 1 };
            if (reset == 1) ServerApi.Hooks.ServerLeave.Invoke(new() { Who = 1 });
            if (reset == 2) Terraria.Main.worldID++;
            if (reset == 3) Terraria.Main.maxTilesX++;
            if (reset == 4) Player.Account = new() { ID = 99 };
            if (reset == 5) { Player.HasSentInventory = false; Build(150,100); Player.HasSentInventory = true; }
            if (reset == 6) { Player.IgnoreSSCPackets = true; Slot(1000); Player.IgnoreSSCPackets = false; }
            Clock = 4200; Cycle(107,100); AssertNoLog("session/world/SSC transition resets old evidence");
        }
        Fresh(); Player.HasSentInventory = false;
        for (int i=0;i<8;i++) { Clock=i*600; Cycle(100+i,100); }
        AssertNoLog("initial inventory sync never treated as auto-build");

        Fresh();
        var small = Square(4,4); ServerApi.Hooks.NetGetData.Invoke(small); Check(!small.Handled, "normal tile rectangles left to TShock");
        var big = Square(64,64); ServerApi.Hooks.NetGetData.Invoke(big); Check(big.Handled, "Hero Blitz 64x64 direct write blocked immediately");
        for (int i=0;i<100;i++) { big = Square(64,64); ServerApi.Hooks.NetGetData.Invoke(big); Check(big.Handled, "suppressed bulk requests still blocked"); }
        Flush(); Check(AntiCheatLog.Entries.Count == 1 && AntiCheatLog.Entries.Single().Method == "drop", "bulk attempt logged and throttled");
        Fresh();
        foreach (int length in new[] { 0, 7, int.MaxValue })
        { var e=Square(64,64); e.Length=length; ServerApi.Hooks.NetGetData.Invoke(e); Check(e.Handled,"truncated/invalid bulk length rejected"); }
        foreach (int index in new[] { -1, 30, int.MaxValue })
        { var e=Square(64,64); e.Index=index; ServerApi.Hooks.NetGetData.Invoke(e); Check(e.Handled,"invalid bulk buffer offset rejected"); }
        foreach (var e in new[] { Square(0,4), Square(4,0), Square(64,64,-1), Square(64,64,8390), Square(64,64,100,2390) })
        { ServerApi.Hooks.NetGetData.Invoke(e); Check(e.Handled,"invalid square world bounds rejected"); }
        var unrelated=Square(64,64); unrelated.MsgID=(PacketTypes)8; ServerApi.Hooks.NetGetData.Invoke(unrelated);
        Check(!unrelated.Handled,"unrelated packets unaffected");
        var invalidSender=Square(64,64); invalidSender.Msg.whoAmI=999; ServerApi.Hooks.NetGetData.Invoke(invalidSender);
        Check(invalidSender.Handled,"bulk cannot bypass via forged sender");
        Flush(); Check(AntiCheatLog.Entries.IsEmpty,"malformed packets do not invent blueprint evidence");
        Check(PlayerSlot.Count==0 && TileEdit.Count==0 && PaintTile.Count==0 && PaintWall.Count==0 && PlaceObject.Count==0
            && ServerApi.Hooks.NetGetData.Count==0 && ServerApi.Hooks.ServerLeave.Count==0,"disable removes all hooks");
        var off=Square(64,64); ServerApi.Hooks.NetGetData.Invoke(off); Check(!off.Handled,"disabled detector has no packet effects");

        var state=new AutoBuildGuard.State();
        for (int i=0;i<10000;i++) state.ObserveBuild(0,1,100+i,100,new(0,1,0),0);
        Check(state.Operations.Count<=64 && state.Cycles.Count<=16,"behavior memory stays bounded under storm");
        Check(state.TakeReport(0) && !state.TakeReport(9999) && state.TakeReport(10000),"audit throttle boundary");
        Fresh(); int auditWorld = Terraria.Main.worldID; AntiCheatLog.Gate.Reset(); AntiCheatLog.Entered.Reset();
        try
        {
            var first=Square(64,64); ServerApi.Hooks.NetGetData.Invoke(first);
            Check(AntiCheatLog.Entered.Wait(TimeSpan.FromSeconds(5)),"worker enters slow sink");
            var producer=Task.Run(() =>
            {
                for (int i=0;i<100;i++) { Clock+=10000; var e=Square(64,64); ServerApi.Hooks.NetGetData.Invoke(e); if(!e.Handled) throw new Exception("bulk escaped under queue pressure"); }
            });
            Check(producer.Wait(TimeSpan.FromSeconds(5)),"slow log sink never blocks packet thread");
            Terraria.Main.worldID++;
            Check(AntiCheatLog.Entries.IsEmpty,"no synchronous audit writes");
        }
        finally { AutoBuildGuard.Dispose(Owner); AntiCheatLog.Gate.Set(); AutoBuildGuard.AuditCompletion.GetAwaiter().GetResult(); }
        Check(AntiCheatLog.Entries.Count==33,"32 pending audits plus one active writer");
        Check(AntiCheatLog.Entries.All(e => e.WorldId == auditWorld.ToString()), "queued audits retain detection world after world switch");
        Console.WriteLine($"auto build checks passed: {checks}");
    }
}
namespace Terraria
{
    public static class Main { public static int worldID=1, maxTilesX=8400, maxTilesY=2400; }
    public class Item { public int type=1000, stack=99; public byte prefix=3; }
    public class Player { public int selectedItem; public Item[] inventory=Enumerable.Range(0,60).Select(_=>new Item()).ToArray(); }
}
namespace TerrariaApi.Server
{
    public class TerrariaPlugin { }
    public class MessageBuffer { public int whoAmI; public byte[] readBuffer=new byte[32]; }
    public class GetDataEventArgs { public bool Handled; public int Index,Length; public PacketTypes MsgID; public MessageBuffer Msg=new(); }
    public class LeaveEventArgs { public int Who; }
    public class EventHook<T>
    {
        readonly List<Action<T>> handlers=new(); public int Count=>handlers.Count;
        public void Register(TerrariaPlugin p,Action<T> h,int priority=0)=>handlers.Add(h);
        public void Deregister(TerrariaPlugin p,Action<T> h)=>handlers.Remove(h);
        public void Invoke(T e) { foreach(var h in handlers.ToArray()) h(e); }
    }
    public static class ServerApi { public static HookSet Hooks=new(); }
    public class HookSet { public EventHook<GetDataEventArgs> NetGetData=new(); public EventHook<LeaveEventArgs> ServerLeave=new(); }
}
namespace TShockAPI
{
    public enum PacketTypes { }
    public enum HandlerPriority { Lowest }
    public class TSPlayer { public int Index; public bool Active=true,HasSentInventory=true,IgnoreSSCPackets; public string Name="test"; public Account? Account; public Terraria.Player TPlayer=new(); }
    public class Account { public int ID; }
    public static class TShock { public static TSPlayer?[] Players=new TSPlayer?[3]; }
    public class GetDataHandledEventArgs : EventArgs { public bool Handled; public TSPlayer Player=null!; }
    public class HandlerList<T> where T:EventArgs
    {
        readonly List<EventHandler<T>> handlers=new(); public int Count=>handlers.Count;
        public void Register(EventHandler<T> h,HandlerPriority priority)=>handlers.Add(h);
        public void UnRegister(EventHandler<T> h)=>handlers.Remove(h);
        public void Invoke(T e) { foreach(var h in handlers.ToArray()) h(null,e); }
    }
    public static class GetDataHandlers
    {
        public enum EditAction { KillTile=0,PlaceTile=1,PlaceWall=3,PlaceWire=5,PoundTile=7,SlopeTile=14,ReplaceTile=21,ReplaceWall=22 }
        public class PlayerSlotEventArgs:GetDataHandledEventArgs { public byte PlayerId,Prefix; public short Slot,Stack,Type; public bool BlockedSlot; }
        public class TileEditEventArgs:GetDataHandledEventArgs { public int X,Y; public short EditData; public byte Style; public EditAction Action; }
        public class PaintTileEventArgs:GetDataHandledEventArgs { public int X,Y; public byte type,coatTile; }
        public class PaintWallEventArgs:GetDataHandledEventArgs { public int X,Y; public byte type,coatWall; }
        public class PlaceObjectEventArgs:GetDataHandledEventArgs { public short X,Y,Type,Style; }
        public static HandlerList<PlayerSlotEventArgs> PlayerSlot=new();
        public static HandlerList<TileEditEventArgs> TileEdit=new();
        public static HandlerList<PaintTileEventArgs> PaintTile=new();
        public static HandlerList<PaintWallEventArgs> PaintWall=new();
        public static HandlerList<PlaceObjectEventArgs> PlaceObject=new();
    }
}
namespace TShockData
{
    public static class AntiCheatLog
    {
        public sealed record Entry(string Category,string Method,string Detail, string? WorldId);
        public static readonly ConcurrentQueue<Entry> Entries=new();
        public static readonly ManualResetEventSlim Gate=new(true),Entered=new(false);
        public static void Record(string name,int id,string category,string method,string detail, string? worldId = null) { Entered.Set(); Gate.Wait(); Entries.Enqueue(new(category,method,detail,worldId)); }
    }
}
namespace System.Diagnostics
{
    public static class Stopwatch { public static long Now; public static TimeSpan GetElapsedTime(long start)=>TimeSpan.FromMilliseconds(Now); }
}
