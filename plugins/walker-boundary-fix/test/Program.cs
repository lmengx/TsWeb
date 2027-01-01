using System.Runtime.CompilerServices;
using System.Runtime.Loader;
using Microsoft.Xna.Framework;
using Terraria;
using Terraria.ID;
using WalkerBoundaryFix;
using Game = Terraria.Main;

Terraria.Program.SavePath = AppContext.BaseDirectory;
Game.netMode = 2;
Game.dedServ = true;
Game.myPlayer = 255;
Game.gameMenu = false;
Game.hardMode = true;
Game.dayTime = false;
Game.bloodMoon = true;
Game.player = Enumerable.Range(0, 256).Select(i => new Player { whoAmI = i }).ToArray();
Game.player[0].active = true;
Game.npc = Enumerable.Range(0, 201).Select(i => new NPC { whoAmI = i }).ToArray();
Game.tileSolid[1] = true;
Game.maxTilesY = 1200;
Game.maxTilesX = 8400;
var game = (Game)RuntimeHelpers.GetUninitializedObject(typeof(Game));
var checks = 0;
void Check(bool ok, string message)
{
    if (!ok) throw new Exception(message);
    checks++;
}

(string state, Tiles tiles) Step(int left, int row = 450, bool solid = false, float vy = 0, int type = NPCID.GoblinShark)
{
    Game.rand = new Terraria.Utilities.UnifiedRandom(712);
    var tiles = new Tiles(Game.maxTilesX, Game.maxTilesY, solid ? row : -1);
    Game.tile = tiles;
    Game.player[0].position = new Vector2((Game.maxTilesX - 65) * 16, 450 * 16);
    var n = new NPC {
        whoAmI = 1, active = true, type = type, aiStyle = 107, target = 0, direction = -1,
        width = 34, height = 58, position = new Vector2(left * 16, row * 16 - 65),
        velocity = new Vector2(0, vy), alpha = 0, life = 5000, lifeMax = 5000,
    };
    Game.npc[1] = n;
    n.ai[1] = 90;
    n.AI_107_ImprovedWalkers();
    return ($"{n.position}/{n.velocity}/{n.direction}/{n.netUpdate}/{string.Join(',', n.ai)}", tiles);
}

void ExpectRepeat()
{
    try { Step(Game.maxTilesX - 1); throw new Exception("missing original boundary loop"); }
    catch (RepeatedEdge) { Console.WriteLine($"Original AI 107 repeatedly accessed column {Game.maxTilesX} (test fuse tripped)"); }
}

var normal = Step(300);
var floor = Step(300, solid:true);
var air = Step(300, vy:2);
ExpectRepeat();
using (var patch = new WalkerBoundaryPlugin(game))
{
    patch.Initialize();
    patch.Initialize();
    foreach (var (baseline, actual) in new[] {
        (normal, Step(300)), (floor, Step(300, solid:true)), (air, Step(300, vy:2))
    }) {
        Check(baseline.state == actual.state, "normal NPC state changed");
        Check(baseline.tiles.Reads.SequenceEqual(actual.tiles.Reads), "normal reads changed");
    }
    foreach (var width in new[] { 4200, 6400, 8400 })
    {
        Game.maxTilesX = width;
        foreach (int x in new[] {-4, -1, 0, width-3, width-2, width-1, width, width+2})
        {
            var reads = Step(x).tiles.Reads;
            var expected = Enumerable.Range(x, 3).Where(i => i >= 0 && i < width).Select(i => (i,450));
            Check(reads.SequenceEqual(expected), $"scan at {x}: {string.Join(';', reads.Take(12))}");
        }
        Check(Step(width-1, solid:true).tiles.Reads.All(p => p.x < width), "solid edge read");
        Check(Step(width-1, vy:3).tiles.Reads.Count == 0, "airborne scan");
        Check(Step(width-1, row:-4).tiles.Reads.Count == 0, "row below zero");
        Check(Step(width-1, row:Game.maxTilesY).tiles.Reads.Count == 0, "row at height");
        Check(Step(width-1, type:552).tiles.Reads.All(p => p.x < width), "DD2 goblin edge");
    }
    // Also exercise the stock ModFramework collection at the last valid column.
    Game.maxTilesX = 4200;
    var world = new ModFramework.DefaultCollection<ITile>(Game.maxTilesX,Game.maxTilesY);
    _ = world[0,0];
    world[4199,450] = new Tile();
    Step(4199);
    Game.tile = world;
    Game.npc[1].AI_107_ImprovedWalkers();
    Check(Game.npc[1].active, "stock collection");
    Game.maxTilesX = 8400;
}
ExpectRepeat();
using (var reload = new WalkerBoundaryPlugin(game))
{
    reload.Initialize();
    Check(Step(8399).tiles.Reads.SequenceEqual([(8399,450)]), "reload");
}
ExpectRepeat();
var context = new AssemblyLoadContext("test:walker-boundary-fix", isCollectible:true);
using (var dll = File.OpenRead(typeof(WalkerBoundaryPlugin).Assembly.Location))
{
    var type = context.LoadFromStream(dll).GetType(typeof(WalkerBoundaryPlugin).FullName!, true)!;
    using var loaded = (TerrariaApi.Server.TerrariaPlugin)Activator.CreateInstance(type, game)!;
    loaded.Initialize();
    Check(Step(8399).tiles.Reads.SequenceEqual([(8399,450)]), "in-memory deployment");
}
context.Unload();
ExpectRepeat();
Console.WriteLine($"PASS {typeof(NPC).Assembly.FullName} | {checks} checks plus original, unload and reload");

sealed class RepeatedEdge : Exception;

// Supply an empty sentinel at x == width so the original loop is observable.
// The fuse prevents a failed test from pinning a CPU indefinitely.
sealed class Tiles(int width, int height, int solidRow) : ModFramework.ICollection<ITile>
{
    public int Width => width;
    public int Height => height;
    public readonly List<(int x, int y)> Reads = [];
    private readonly Dictionary<(int,int), ITile> data = [];
    public ITile this[int x, int y]
    {
        get {
            Reads.Add((x,y));
            if (Reads.Count > 10000) throw new Exception("unexpected tile read count");
            if (x == width && Reads.Count > 12 && Reads.TakeLast(10).All(p => p == (width,450)))
                throw new RepeatedEdge();
            if (data.TryGetValue((x,y),out var t)) return t;
            t = new Tile();
            if (y == solidRow && y >= 0) { t.type = 1; t.active(true); }
            return data[(x,y)] = t;
        }
        set => data[(x,y)] = value;
    }
}
