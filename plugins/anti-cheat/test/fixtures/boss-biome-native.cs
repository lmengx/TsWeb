using Terraria;
using Terraria.ID;
using TShockData;
using Microsoft.Xna.Framework;
using Game = Terraria.Main;

// Actual OTAPI world, tiles, Player and SceneMetrics; no game-type replacements.
internal static class Program
{
    private static int checks;
    private static void Check(bool value, string message)
    {
        checks++;
        if (!value) throw new Exception(message);
    }

    private static void Tiles(ushort type, int count)
    {
        Game.tile = new ModFramework.DefaultCollection<ITile>(Game.maxTilesX, Game.maxTilesY);
        _ = Game.tile[0, 0]; // DefaultCollection allocates storage on first read.
        Game.tile[300, 200] = new Tile();
        for (int i = 0; i < count; i++)
        {
            var tile = new Tile { type = type };
            tile.active(true);
            Game.tile[230 + i % 140, 150 + i / 140] = tile;
        }
    }

    public static void Main()
    {
        Terraria.Program.SavePath = AppContext.BaseDirectory;
        Game.netMode = 2;
        Game.maxTilesX = 600; Game.maxTilesY = 700;
        Game.worldSurface = 250; Game.rockLayer = 350;
        Game.hardMode = true;
        var player = new Player();
        player.Center = new Vector2(300 * 16, 200 * 16);
        var cases = new[]
        {
            (Boss: NPCID.EaterofWorldsHead, Tile: TileID.Ebonstone, Count: SceneMetrics.CorruptionTileThreshold),
            (Boss: NPCID.BrainofCthulhu, Tile: TileID.Crimstone, Count: SceneMetrics.CrimsonTileThreshold),
            (Boss: NPCID.QueenBee, Tile: TileID.JungleGrass, Count: SceneMetrics.JungleTileThreshold),
            (Boss: NPCID.QueenSlimeBoss, Tile: TileID.Pearlstone, Count: SceneMetrics.HallowTileThreshold),
            (Boss: NPCID.Deerclops, Tile: TileID.SnowBlock, Count: SceneMetrics.SnowTileThreshold)
        };
        foreach (var test in cases)
        {
            // This is exactly what packet 36 can change; the server's empty map must win.
            player.ZoneCorrupt = player.ZoneCrimson = player.ZoneJungle = player.ZoneHallow = player.ZoneSnow = true;
            Tiles(test.Tile, 0);
            Check(BossSummonGuard.CheckRequest(test.Boss, player) != null, $"forged flags on empty world: {test.Boss}");
            Tiles(test.Tile, test.Count - 1);
            Check(BossSummonGuard.CheckRequest(test.Boss, player) != null, $"below vanilla tile threshold: {test.Boss}");
            Tiles(test.Tile, test.Count);
            player.ZoneCorrupt = player.ZoneCrimson = player.ZoneJungle = player.ZoneHallow = player.ZoneSnow = false;
            Check(BossSummonGuard.CheckRequest(test.Boss, player) == null, $"vanilla threshold authorizes despite stale flags: {test.Boss}");
        }
        Tiles(TileID.Ebonstone, 400);
        // Vanilla cancellation of evil by Hallow must be preserved.
        for (int i = 0; i < 200; i++)
        {
            var tile = new Tile { type = TileID.Pearlstone }; tile.active(true);
            Game.tile[230 + i % 140, 165 + i / 140] = tile;
        }
        Check(BossSummonGuard.CheckRequest(NPCID.EaterofWorldsHead, player) != null, "mixed biome uses vanilla evil/holy subtraction");
        Tiles(TileID.JungleGrass, 200);
        player.Center = new Vector2(300 * 16, 550 * 16);
        Check(BossSummonGuard.CheckRequest(NPCID.QueenBee, player) != null, "scan follows player's actual position");
        Check(!player.ZoneCorrupt && !player.ZoneCrimson && !player.ZoneJungle && !player.ZoneHallow && !player.ZoneSnow,
            "private scan never overwrites client zone state");
        Console.WriteLine($"native boss biome checks passed: {checks}");
    }
}

// Only unrelated host hooks, networking and the audit sink are replaced.
namespace TShockData { public static class AntiCheatLog { public static void Record(string n, int a, string c, string m, string d) { } } }
namespace TShockAPI
{
    public enum PacketTypes { SpawnBossorInvasion = 61, FishOutNPC = 130, NpcSpecial = 51, NpcUpdate = 23 }
    public class TSPlayer
    {
        public bool Active = true; public string Name = "test"; public Account? Account;
        public static TSPlayer All = new();
        public void SendErrorMessage(string message) { }
        public void SendData(PacketTypes type, string text, int id) { }
    }
    public class Account { public int ID; }
    public static class TShock { public static TSPlayer?[] Players = new TSPlayer?[3]; }
}
namespace TerrariaApi.Server
{
    public class TerrariaPlugin { }
    public class MessageBuffer { public int whoAmI; public byte[] readBuffer = new byte[16]; }
    public class GetDataEventArgs { public bool Handled; public int Index, Length; public TShockAPI.PacketTypes MsgID; public MessageBuffer Msg = new(); }
    public class NpcSpawnEventArgs { public bool Handled; public int NpcId; }
    public class EventHook<T>
    {
        public void Register(TerrariaPlugin p, Action<T> handler, int priority) { }
        public void Deregister(TerrariaPlugin p, Action<T> handler) { }
    }
    public static class ServerApi { public static HookSet Hooks = new(); }
    public class HookSet { public EventHook<GetDataEventArgs> NetGetData = new(); public EventHook<NpcSpawnEventArgs> NpcSpawn = new(); }
}
