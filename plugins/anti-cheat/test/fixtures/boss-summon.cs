using System.Buffers.Binary;
using TShockData;
using Terraria;
using Terraria.ID;
using TerrariaApi.Server;
using TShockAPI;

internal static class Program
{
    private static int checks;
    private static void Check(bool value, string message)
    {
        checks++;
        if (!value) throw new Exception(message);
    }
    private static GetDataEventArgs Request(int type, bool fishing = false, int sender = 1)
    {
        var e = new GetDataEventArgs { MsgID = fishing ? PacketTypes.FishOutNPC : PacketTypes.SpawnBossorInvasion,
            Msg = new() { whoAmI = sender }, Index = 3, Length = fishing ? 7 : 5 };
        BinaryPrimitives.WriteInt16LittleEndian(e.Msg.readBuffer.AsSpan(3), (short)sender);
        BinaryPrimitives.WriteInt16LittleEndian(e.Msg.readBuffer.AsSpan(fishing ? 7 : 5), (short)type);
        return e;
    }
    public static void Main()
    {
        var owner = new TerrariaPlugin();
        TShock.Players[1] = new TSPlayer();
        var player = Terraria.Main.player[1];
        BossSummonGuard.Initialize(owner);
        BossSummonGuard.Initialize(owner);
        Check(ServerApi.Hooks.NetGetData.Count == 1 && ServerApi.Hooks.NpcSpawn.Count == 1, "idempotent hooks");
        int[] hardBosses = [125,126,127,128,129,130,131,134,135,136,262,263,264,245,246,247,248,249,
            370,636,439,440,396,397,398,517,422,507,493,657,325,327,328,344,345,346,491,492,395,392,393,394,551,576,577,565,618];
        foreach (int type in hardBosses)
        {
            Terraria.Main.hardMode = false;
            var e = Request(type);
            ServerApi.Hooks.NetGetData.Invoke(e);
            Check(e.Handled, $"prehard summon {type}");
            var npc = Terraria.Main.npc[0] = new() { active = true, boss = true, type = type, life = 100 };
            var spawn = new NpcSpawnEventArgs { NpcId = 0 };
            ServerApi.Hooks.NpcSpawn.Invoke(spawn);
            Check(spawn.Handled && !npc.active && npc.life == 0, $"spawn fallback {type}");
        }
        foreach (int type in new[] { -16, -8, -7, -6, -5, -4, -3, -2 })
        {
            var e = Request(type); ServerApi.Hooks.NetGetData.Invoke(e);
            Check(e.Handled, $"prehard event {type}");
        }
        foreach (int type in new[] { 4, 13, 50, 222, 266, 668, 564, -1, -10, -12 })
        {
            player.ZoneCorrupt = player.ZoneCrimson = player.ZoneSnow = player.ZoneJungle = true;
            var e = Request(type); ServerApi.Hooks.NetGetData.Invoke(e);
            Check(!e.Handled, $"prehard legal request {type}");
        }
        var fish = Request(370, true); ServerApi.Hooks.NetGetData.Invoke(fish);
        Check(fish.Handled, "prehard Duke fishing blocked");
        fish = Request(55, true); ServerApi.Hooks.NetGetData.Invoke(fish);
        Check(!fish.Handled, "normal fishing unchanged");
        Terraria.Main.hardMode = true;
        player.ZoneHallow = true;
        foreach (int type in new[] { 125,126,127,134,657,370,618,491,492 })
            Check(BossSummonGuard.CheckRequest(type, player) == null, $"hardmode legal request {type}");
        foreach (int type in new[] {128,129,130,131})
        {
            var armRequest = Request(type); ServerApi.Hooks.NetGetData.Invoke(armRequest);
            Check(armRequest.Handled, $"standalone Prime weapon request rejected {type}");
            var arm = Terraria.Main.npc[0] = new() { active = true, type = type, life = 100 };
            var armSpawn = new NpcSpawnEventArgs { NpcId = 0 }; ServerApi.Hooks.NpcSpawn.Invoke(armSpawn);
            Check(!armSpawn.Handled && arm.active, $"normal server Prime weapon spawn preserved {type}");
        }
        fish = Request(370, true); ServerApi.Hooks.NetGetData.Invoke(fish);
        Check(!fish.Handled, "hardmode Duke remains legal without mech kills");
        // 隔离三机械底线，其他原版进度先置为已完成；覆盖全部 8 种机械击杀组合。
        int[] flowerTier = [262,263,264,636,245,246,247,248,249,439,440,396,397,398,
            517,422,507,493,395,392,393,394,551,577,565,325,327,328,344,345,346];
        NPC.downedPlantBoss = NPC.downedGolemBoss = NPC.downedBoss3 = true;
        for (int mask = 0; mask < 8; mask++)
        {
            NPC.downedMechBoss1 = (mask & 1) != 0;
            NPC.downedMechBoss2 = (mask & 2) != 0;
            NPC.downedMechBoss3 = (mask & 4) != 0;
            foreach (int type in flowerTier)
            {
                Check(BossSummonGuard.RequiresAllMechs(type), $"classification {type}");
                var summon = Request(type); ServerApi.Hooks.NetGetData.Invoke(summon);
                Check(summon.Handled == (mask != 7), $"summon all-mech mask {mask} target {type}");
                var forgedFish = Request(type, true); ServerApi.Hooks.NetGetData.Invoke(forgedFish);
                Check(forgedFish.Handled == (mask != 7), $"fish all-mech mask {mask} target {type}");
                var npc = Terraria.Main.npc[0] = new() { active = true, boss = true, type = type, life = 100 };
                var spawn = new NpcSpawnEventArgs { NpcId = 0 }; ServerApi.Hooks.NpcSpawn.Invoke(spawn);
                Check(spawn.Handled == (mask != 7) && npc.active == (mask == 7) && npc.life == (mask == 7 ? 100 : 0),
                    $"spawn all-mech mask {mask} target {type}");
            }
            foreach (int type in new[] {-7,-8,-4,-5})
                Check((BossSummonGuard.CheckRequest(type, player) != null) == (mask != 7), $"special all-mech mask {mask} target {type}");
            foreach (int type in new[] {370,657,618,491,492})
                Check(BossSummonGuard.CheckRequest(type, player) == null, $"early-hardmode unaffected {mask} target {type}");
            Check((BossSummonGuard.CheckWorldConditions(576) == null) == (mask != 0), $"tier2 any-mech mask {mask}");
        }
        NPC.downedPlantBoss = NPC.downedGolemBoss = NPC.downedBoss3 = false;
        Check(BossSummonGuard.CheckRequest(262, player) == null, "Plantera unlocks immediately after last mech");
        Check(BossSummonGuard.CheckRequest(636, player) == null, "imported lacewing allowed after all mechs without Plantera kill");
        foreach (int type in new[] {245,246,247,248,249})
            Check(BossSummonGuard.CheckWorldConditions(type) != null, $"Golem needs Plantera {type}");
        NPC.downedPlantBoss = true;
        Check(BossSummonGuard.CheckWorldConditions(245) == null, "Golem unlocks after Plantera");
        foreach (int type in new[] {439,440,396,397,398,517,422,507,493,395,392,393,394,551,577,565,-7,-8})
            Check(BossSummonGuard.CheckWorldConditions(type) != null, $"post-Golem gate {type}");
        NPC.downedGolemBoss = true;
        Check(BossSummonGuard.CheckWorldConditions(439) != null, "cultist also needs Skeletron");
        Check(BossSummonGuard.CheckWorldConditions(-8) == null, "sigil does not require Skeletron or cultist kills");
        Check(BossSummonGuard.CheckWorldConditions(398) == null, "Moon Lord does not require cultist kills");
        NPC.downedBoss3 = true;
        Check(BossSummonGuard.CheckWorldConditions(439) == null, "cultist unlocks after Golem and Skeletron");
        Terraria.Main.day = true;
        foreach (int type in new[] {4,35,125,126,127,134})
            Check(BossSummonGuard.CheckRequest(type, player) != null, $"daytime blocked {type}");
        Check(BossSummonGuard.CheckRequest(636, player) == null, "daytime Empress legal");
        Check(BossSummonGuard.CheckRequest(657, player) == null, "daytime Queen Slime legal");
        Terraria.Main.remix = true;
        foreach (int type in new[] {4,35,125,126,127,134})
            Check(BossSummonGuard.CheckRequest(type, player) == null, $"remix uses vanilla IsItDay {type}");
        Terraria.Main.remix = false;
        var skeleton = new GetDataEventArgs { MsgID = PacketTypes.NpcSpecial, Index = 3, Length = 3,
            Msg = new() { whoAmI = 1 } };
        skeleton.Msg.readBuffer[3] = 1; skeleton.Msg.readBuffer[4] = 1;
        ServerApi.Hooks.NetGetData.Invoke(skeleton);
        Check(skeleton.Handled, "daytime Old Man special packet rejected");
        skeleton.Handled = false; skeleton.Msg.readBuffer[4] = 2;
        ServerApi.Hooks.NetGetData.Invoke(skeleton);
        Check(!skeleton.Handled, "unrelated special action remains legal");
        Terraria.Main.day = false;
        skeleton.Msg.readBuffer[4] = 1;
        ServerApi.Hooks.NetGetData.Invoke(skeleton);
        Check(!skeleton.Handled, "nighttime Old Man special packet legal");
        player.ZoneCorrupt = player.ZoneCrimson = player.ZoneSnow = player.ZoneHallow = player.ZoneJungle = false;
        Terraria.Main.ServerBiomes = new();
        foreach (int type in new[] {13,266,668,657,222})
            Check(BossSummonGuard.CheckRequest(type, player) != null, $"wrong biome {type}");
        // Model packet 36 changing Player.Zone*, without changing server tiles.
        player.ZoneCorrupt = player.ZoneCrimson = player.ZoneSnow = player.ZoneHallow = player.ZoneJungle = true;
        foreach (int type in new[] {13,266,668,657,222})
        {
            var forged = Request(type); ServerApi.Hooks.NetGetData.Invoke(forged);
            Check(forged.Handled, $"forged packet 36 flags cannot authorize {type}");
        }
        player.ZoneCorrupt = player.ZoneCrimson = player.ZoneSnow = player.ZoneHallow = player.ZoneJungle = false;
        Terraria.Main.ServerBiomes = SceneMetrics.AllBiomes();
        player.Center = 250;
        foreach (int type in new[] {13,266,668,657,222})
        {
            var legal = Request(type); ServerApi.Hooks.NetGetData.Invoke(legal);
            Check(!legal.Handled, $"server biome permits summon despite stale client flags {type}");
        }
        Check(SceneMetrics.LastScanCenter == player.Center, "scan uses server player position");
        var larvaBee = Terraria.Main.npc[0] = new() { active = true, boss = true, type = 222, life = 100 };
        var larvaSpawn = new NpcSpawnEventArgs { NpcId = 0 }; ServerApi.Hooks.NpcSpawn.Invoke(larvaSpawn);
        Check(larvaBee.active && !larvaSpawn.Handled, "larva world-spawn does not inherit item Jungle restriction");
        Check(BossSummonGuard.CheckRequest(-16, player) != null, "Mechdusa seed rejected");
        Terraria.GameContent.SpecialSeedFeatures.Mechdusa = true;
        Check(BossSummonGuard.CheckRequest(-16, player) == null, "Mechdusa special seed accepted");
        Terraria.Main.day = true;
        Check(BossSummonGuard.CheckRequest(-16, player) == null, "Mechdusa has no artificial night check");
        foreach (int type in new[] {125,126,127,134})
        {
            Terraria.Main.day = false;
            Check(BossSummonGuard.CheckRequest(type, player) != null, $"individual mech item disabled in Mechdusa world {type}");
            var mech = Terraria.Main.npc[0] = new() { active = true, boss = true, type = type, life = 100 };
            var spawn = new NpcSpawnEventArgs { NpcId = 0 }; ServerApi.Hooks.NpcSpawn.Invoke(spawn);
            Check(mech.active && !spawn.Handled, $"Mechdusa components not removed {type}");
        }
        Terraria.GameContent.SpecialSeedFeatures.Mechdusa = false;
        var existing = Terraria.Main.npc[0] = new() { active = true, boss = true, type = 370 };
        var allowed = new NpcSpawnEventArgs { NpcId = 0 }; ServerApi.Hooks.NpcSpawn.Invoke(allowed);
        Check(existing.active && !allowed.Handled, "legal hardmode boss preserved");
        var invalid = Request(134); invalid.Length = 4; ServerApi.Hooks.NetGetData.Invoke(invalid);
        Check(invalid.Handled, "truncated packet blocked");
        invalid = Request(134); invalid.Index = 100; ServerApi.Hooks.NetGetData.Invoke(invalid);
        Check(invalid.Handled, "invalid buffer boundary blocked");
        invalid = Request(134); invalid.Handled = true; int messages = TShock.Players[1]!.Messages;
        ServerApi.Hooks.NetGetData.Invoke(invalid); Check(messages == TShock.Players[1]!.Messages, "already handled ignored");
        invalid = Request(134); BinaryPrimitives.WriteInt16LittleEndian(invalid.Msg.readBuffer.AsSpan(3), 2);
        ServerApi.Hooks.NetGetData.Invoke(invalid); Check(!invalid.Handled, "forged sender left to TShock");
        BossSummonGuard.Dispose(owner); BossSummonGuard.Dispose(owner);
        BossSummonGuard.AuditCompletion.GetAwaiter().GetResult();
        Check(ServerApi.Hooks.NetGetData.Count == 0 && ServerApi.Hooks.NpcSpawn.Count == 0, "dispose removes both hooks");
        Terraria.Main.hardMode = false;
        var off = Request(134); ServerApi.Hooks.NetGetData.Invoke(off);
        Check(!off.Handled, "disabled protection does not intercept");

        var budget = new BossSummonGuard.RequestState();
        for (int i = 0; i < 8; i++) Check(BossSummonGuard.TakeRequest(budget, 0), "initial request budget");
        Check(!BossSummonGuard.TakeRequest(budget, 999), "request budget stays closed before boundary");
        Check(BossSummonGuard.TakeRequest(budget, 1000), "request budget resets at boundary");
        Check(BossSummonGuard.TakeReport(budget, 0, out int n) && n == 0, "first report is immediate");
        for (int i = 0; i < 1000; i++)
            Check(!BossSummonGuard.TakeReport(budget, 9999, out _), "report flooding suppressed");
        Check(BossSummonGuard.TakeReport(budget, 10000, out n) && n == 1000, "next report summarizes suppressed violations");

        BossSummonGuard.Initialize(owner);
        System.Diagnostics.Stopwatch.Step = 0;
        TShock.Players[1] = new TSPlayer();
        Terraria.Main.ServerBiomes = new();
        int scans = SceneMetrics.ScanCount;
        messages = TShock.Players[1]!.Messages;
        for (int i = 0; i < 1000; i++)
        {
            // Rotate packet entry points and targets: one shared connection budget/report window.
            var flood = Request(i % 3 == 0 ? 134 : i % 2 == 0 ? 13 : 266, i % 3 == 0);
            if (i % 3 == 0) Terraria.Main.hardMode = false;
            ServerApi.Hooks.NetGetData.Invoke(flood);
            Check(flood.Handled, "every flood packet remains blocked");
        }
        Check(SceneMetrics.ScanCount - scans <= 8, "biome scan work is bounded during a flood");
        Check(TShock.Players[1]!.Messages - messages == 1, "flood emits one message per connection window");
        TShock.Players[2] = new TSPlayer();
        var other = Request(134, sender: 2); ServerApi.Hooks.NetGetData.Invoke(other);
        Check(other.Handled && TShock.Players[2]!.Messages == 1, "other connection has an independent report bucket");
        TShock.Players[1] = new TSPlayer();
        var reconnect = Request(134); ServerApi.Hooks.NetGetData.Invoke(reconnect);
        Check(reconnect.Handled && TShock.Players[1]!.Messages == 1, "reused player slot does not retain previous connection throttle");
        Terraria.Main.hardMode = true;
        TShock.Players[1] = new TSPlayer();
        for (int i = 0; i < 8; i++)
        {
            var legal = Request(50); ServerApi.Hooks.NetGetData.Invoke(legal);
            Check(!legal.Handled, "legal requests within budget preserved");
        }
        var overBudget = Request(50); ServerApi.Hooks.NetGetData.Invoke(overBudget);
        Check(overBudget.Handled, "legal-looking spam also bounded");
        System.Diagnostics.Stopwatch.Now += 1000;
        var recovered = Request(50); ServerApi.Hooks.NetGetData.Invoke(recovered);
        Check(!recovered.Handled, "valid request recovers after request window");
        BossSummonGuard.Dispose(owner);
        BossSummonGuard.AuditCompletion.GetAwaiter().GetResult();

        // Hold the real worker sink: packet handling must still finish, and queue memory stays bounded.
        int beforeLogs = AntiCheatLog.Count;
        AntiCheatLog.Gate.Reset(); AntiCheatLog.Entered.Reset();
        BossSummonGuard.Initialize(owner);
        Terraria.Main.hardMode = false;
        System.Diagnostics.Stopwatch.Step = 10001;
        try
        {
            var first = Request(134); ServerApi.Hooks.NetGetData.Invoke(first);
            Check(AntiCheatLog.Entered.Wait(TimeSpan.FromSeconds(5)), "audit worker reaches blocked sink");
            var producer = Task.Run(() =>
            {
                for (int i = 0; i < 100; i++)
                {
                    var blocked = Request(134); ServerApi.Hooks.NetGetData.Invoke(blocked);
                    if (!blocked.Handled) throw new Exception("queue pressure must never allow a boss");
                }
            });
            Check(producer.Wait(TimeSpan.FromSeconds(5)), "slow audit sink does not block packet processing");
            Check(AntiCheatLog.Count == beforeLogs, "no synchronous sink write on packet caller");
        }
        finally
        {
            BossSummonGuard.Dispose(owner);
            AntiCheatLog.Gate.Set();
            BossSummonGuard.AuditCompletion.GetAwaiter().GetResult();
        }
        Check(AntiCheatLog.Count - beforeLogs == 33, "queue caps at 32 pending entries plus one active writer");
        Console.WriteLine($"boss summon checks passed: {checks}");
    }
}

namespace Terraria
{
    public static class Main
    {
        public static bool hardMode, day, remix;
        public static bool IsItDay() => day && !remix;
        public static Player[] player = Enumerable.Range(0, 3).Select(_ => new Player()).ToArray();
        public static NPC[] npc = Enumerable.Range(0, 3).Select(_ => new NPC()).ToArray();
        public static SceneMetrics ServerBiomes = SceneMetrics.AllBiomes();
    }
    public class Player { public int Center; public bool ZoneCorrupt, ZoneCrimson, ZoneSnow, ZoneHallow, ZoneJungle; }
    public class SceneMetricsScanSettings { public int BiomeScanCenterPositionInWorld; }
    public class SceneMetrics
    {
        public bool ZoneCorrupt, ZoneCrimson, ZoneSnow, ZoneHallow, ZoneJungle;
        public static int ScanCount, LastScanCenter;
        public static SceneMetrics AllBiomes() => new() { ZoneCorrupt = true, ZoneCrimson = true, ZoneSnow = true, ZoneHallow = true, ZoneJungle = true };
        public void Scan(SceneMetricsScanSettings settings)
        {
            ScanCount++; LastScanCenter = settings.BiomeScanCenterPositionInWorld;
            var tiles = Main.ServerBiomes;
            ZoneCorrupt = tiles.ZoneCorrupt; ZoneCrimson = tiles.ZoneCrimson;
            ZoneSnow = tiles.ZoneSnow; ZoneHallow = tiles.ZoneHallow; ZoneJungle = tiles.ZoneJungle;
        }
    }
    public class NPC
    {
        public static bool downedMechBoss1, downedMechBoss2, downedMechBoss3, downedPlantBoss, downedGolemBoss, downedBoss3;
        public bool active, boss; public int type, life;
    }
}
namespace Terraria.GameContent { public static class SpecialSeedFeatures { public static bool Mechdusa; } }
namespace TerrariaApi.Server
{
    public class TerrariaPlugin { }
    public class MessageBuffer { public int whoAmI; public byte[] readBuffer = new byte[16]; }
    public class GetDataEventArgs { public bool Handled; public int Index, Length; public PacketTypes MsgID; public MessageBuffer Msg = new(); }
    public class NpcSpawnEventArgs { public bool Handled; public int NpcId; }
    public class EventHook<T>
    {
        private readonly List<Action<T>> handlers = new();
        public int Count => handlers.Count;
        public void Register(TerrariaPlugin p, Action<T> handler, int priority) => handlers.Add(handler);
        public void Deregister(TerrariaPlugin p, Action<T> handler) => handlers.Remove(handler);
        public void Invoke(T args) { foreach (var h in handlers.ToArray()) h(args); }
    }
    public static class ServerApi { public static HookSet Hooks = new(); }
    public class HookSet { public EventHook<GetDataEventArgs> NetGetData = new(); public EventHook<NpcSpawnEventArgs> NpcSpawn = new(); }
}
namespace TShockAPI
{
    public enum PacketTypes { SpawnBossorInvasion = 61, FishOutNPC = 130, NpcSpecial = 51, NpcUpdate = 23 }
    public class TSPlayer
    {
        public bool Active = true; public string Name = "test"; public Account? Account;
        public static TSPlayer All = new();
        public int Messages;
        public void SendErrorMessage(string message) { Messages++; }
        public void SendData(PacketTypes type, string text, int id) { }
    }
    public class Account { public int ID; }
    public static class TShock { public static TSPlayer?[] Players = new TSPlayer?[3]; }
}
namespace TShockData
{
    public static class AntiCheatLog
    {
        public static int Count;
        public static readonly ManualResetEventSlim Gate = new(true), Entered = new(false);
        public static void Record(string name, int id, string category, string method, string detail)
        {
            Entered.Set(); Gate.Wait(); Interlocked.Increment(ref Count);
        }
    }
}
namespace System.Diagnostics
{
    public static class Stopwatch
    {
        public static long Now;
        public static int Step = 1001;
        public static TimeSpan GetElapsedTime(long start) => TimeSpan.FromMilliseconds(Now += Step);
    }
}
