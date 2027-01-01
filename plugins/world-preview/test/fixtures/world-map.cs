using System.Buffers.Binary;
using System.IO.Compression;
using System.Text.Json;
using TsWebWorldPreview;

namespace Terraria {
    public sealed class Tile {
        public ushort type = 21, wall = 4;
        public short frameX = 18, frameY = 36;
        public byte liquid = 127;
        public bool active() => true;
        public bool wire() => true;
        public bool wire2() => false;
        public bool wire3() => true;
        public bool wire4() => true;
        public bool actuator() => true;
        public bool inActive() => false;
        public bool invisibleBlock() => false;
        public bool invisibleWall() => true;
        public bool fullbrightBlock() => true;
        public bool fullbrightWall() => false;
        public bool halfBrick() => false;
        public byte slope() => 2;
        public byte color() => 3;
        public byte wallColor() => 5;
        public byte liquidType() => 3;
    }
    public sealed class Tiles {
        public int ThreadId = Environment.CurrentManagedThreadId;
        public Tile this[int x,int y] { get {
            if (ThreadId != Environment.CurrentManagedThreadId) throw new Exception("tile read off game thread");
            return new Tile { type = (ushort)(x == 129 && y == 64 ? 1 : 21) };
        } }
    }
    public sealed class WorldFile { public Guid UniqueId = Guid.NewGuid(); }
    public static class Main {
        public static bool gameMenu, remixWorld;
        public static WorldFile? ActiveWorldFileData = new();
        public static int maxTilesX = 128, maxTilesY = 64, UnderworldLayer = 56;
        public static double worldSurface = 16, rockLayer = 32;
        public static Tiles tile = new();
        public static bool[] tileFrameImportant = Enumerable.Range(0,1000).Select(i=>i==21).ToArray();
    }
}
namespace Terraria.Map {
    public record MapTile();
    public record Color(byte R, byte G, byte B);
    public static class MapHelper {
        public static object? colorLookup;
        public static ushort skyPosition = 1, dirtPosition = 257, rockPosition = 513, hellPosition = 769;
        public static int Calls;
        public static bool Fail, Slow;
        public static void Initialize() => colorLookup = new();
        public static int CalcSkyGradient(ushort start, int count, int y) => start + (int)(255 * y / Terraria.Main.worldSurface);
        public static MapTile CreateMapTile(int x, int y, byte light, int backgroundOverride) {
            if (Fail) throw new InvalidOperationException("injected sampling failure");
            if (backgroundOverride == 0) throw new NullReferenceException("Main.Map is absent on dedicated servers");
            Calls++;
            if (Slow && Calls % 1024 == 0) Thread.Sleep(8);
            return new();
        }
        public static Color GetMapTileXnaColor(MapTile tile, int x, int y) => new((byte)(12 + x % 2), 20, 30);
    }
}
static class Checks {
    static void Assert(bool value) { if (!value) throw new Exception("WorldMap assertion failed"); }
    static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value);
    static byte[] Pixels(byte[] filtered, int width, int height)
    {
        var stride = width * 4; var rgba = new byte[stride * height];
        Assert(filtered.Length == height * (stride + 1));
        for (var y = 0; y < height; y++)
        {
            var row = y * (stride + 1); var filter = filtered[row]; Assert(filter <= 2);
            for (var i = 0; i < stride; i++)
            {
                var predictor = filter == 1 && i >= 4 ? rgba[y * stride + i - 4] : filter == 2 && y > 0 ? rgba[(y - 1) * stride + i] : 0;
                rgba[y * stride + i] = unchecked((byte)(filtered[row + 1 + i] + predictor));
            }
        }
        return rgba;
    }
    static string Start(WorldMap map, string owner = "owner") => Json(map.Capture(owner)).GetProperty("taskId").GetString()!;
    static void Throws<T>(Action action) where T : Exception { try { action(); } catch (T) { return; } throw new Exception("Expected " + typeof(T).Name); }
    static JsonElement Complete(WorldMap map, string id, string owner = "owner") {
        for (var i = 0; i < 1000; i++) {
            map.Tick(); var job = Json(map.Poll(owner, id));
            if (job.GetProperty("state").GetString() == "completed") return job.GetProperty("result");
            Thread.Sleep(1);
        }
        throw new Exception("Map timeout");
    }
    public static void Main() {
        using var map = new WorldMap();
        Terraria.Main.gameMenu = true; Throws<InvalidOperationException>(() => map.Capture("owner")); Terraria.Main.gameMenu = false;
        var id = Start(map); Assert(Start(map) == id);
        Throws<KeyNotFoundException>(() => map.Poll("other", id));
        var other = Start(map, "other"); Throws<InvalidOperationException>(() => map.Capture("third"));
        Assert(other != id);
        Parallel.For(0, 16, _ => Assert(Start(map) == id));
        Assert(Start(map, "other") == other);
        Terraria.Map.MapHelper.Slow = true; map.Tick();
        Assert(Json(map.Poll("owner", id)).GetProperty("state").GetString() == "running");
        var samples = Terraria.Map.MapHelper.Calls;
        Assert(Start(map) == id); Assert(Terraria.Map.MapHelper.Calls == samples);
        Terraria.Map.MapHelper.Slow = false;
        var result = Complete(map, id); Complete(map, other, "other");
        Assert(result.GetProperty("world").GetString() == Terraria.Main.ActiveWorldFileData!.UniqueId + ":128x64");
        var png = Convert.FromBase64String(result.GetProperty("map").GetProperty("base64").GetString()!);
        Assert(png.Take(8).SequenceEqual(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }));
        var size = BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(33));
        using (var z = new ZLibStream(new MemoryStream(png, 41, size), CompressionMode.Decompress)) {
            using var bytes = new MemoryStream(); z.CopyTo(bytes); var raw = bytes.ToArray();
            var rgba = Pixels(raw,128,64); Assert(rgba[0] == 12 && rgba[3] == 255);
        }
        var calls = Terraria.Map.MapHelper.Calls; map.Poll("owner", id); map.Tick(); Assert(Terraria.Map.MapHelper.Calls == calls);
        var old = Start(map); Assert(old != id); Terraria.Main.ActiveWorldFileData = new(); map.Tick(); Throws<KeyNotFoundException>(() => map.Poll("owner", old));
        Terraria.Map.MapHelper.Fail = true; var failed = Start(map); map.Tick(); Assert(Json(map.Poll("owner", failed)).GetProperty("state").GetString() == "failed"); Terraria.Map.MapHelper.Fail = false;
        Assert(failed != old);
        var retry = Start(map); Assert(retry != failed); Complete(map, retry);
        for (var i = 0; i < 10; i++) Complete(map, Start(map));
        Throws<KeyNotFoundException>(() => map.Poll("owner", failed));
        Terraria.Main.maxTilesX=130;Terraria.Main.maxTilesY=65;map.Tick();
        var detailed=Json(map.Capture("owner",true)).GetProperty("taskId").GetString()!;
        Assert(Json(map.Capture("owner",true)).GetProperty("taskId").GetString()==detailed);
        var thumbnail=Start(map);Assert(thumbnail!=detailed);
        var detailResult=Complete(map,detailed);Complete(map,thumbnail);
        var snapshot=detailResult.GetProperty("snapshot");
        Assert(snapshot.GetProperty("format").GetString()=="tsweb-tiles-v1");
        var chunks=snapshot.GetProperty("chunks");Assert(chunks.EnumerateObject().Count()==2);
        using(var gz=new GZipStream(new MemoryStream(Convert.FromBase64String(chunks.GetProperty("1-0").GetString()!)),CompressionMode.Decompress)) {
            using var output=new MemoryStream();gz.CopyTo(output);var raw=output.ToArray();Assert(raw.Length==2*65*16);
            Assert(BinaryPrimitives.ReadUInt16LittleEndian(raw)==22);
            Assert(BinaryPrimitives.ReadInt16LittleEndian(raw.AsSpan(4))==18);
            Assert(raw[8]==58&&raw[9]==34&&raw[10]==12&&raw[11]==3&&raw[12]==5&&raw[13]==127&&raw[14]==4);
            Assert(BinaryPrimitives.ReadInt16LittleEndian(raw.AsSpan(raw.Length-16+4))==-1);
        }
        Assert(Json(map.Poll("owner",detailed)).GetProperty("done").GetInt32()==130*65*2);
        // Wider than the former thumbnail cap: adjacent pixels must still
        // represent adjacent tiles rather than skipping narrow structures.
        Terraria.Main.maxTilesX=1600; map.Tick();
        var native=Complete(map,Start(map));
        var nativeMap=native.GetProperty("map");
        Assert(nativeMap.GetProperty("width").GetInt32()==1600);
        Assert(nativeMap.GetProperty("height").GetInt32()==65);
        Assert(nativeMap.GetProperty("sampling").GetString()=="tile");
        Assert(nativeMap.GetProperty("pixelsPerTile").GetInt32()==1);
        var nativePng=Convert.FromBase64String(nativeMap.GetProperty("base64").GetString()!);
        var nativeSize=BinaryPrimitives.ReadInt32BigEndian(nativePng.AsSpan(33));
        using(var z=new ZLibStream(new MemoryStream(nativePng,41,nativeSize),CompressionMode.Decompress)) {
            using var output=new MemoryStream();z.CopyTo(output);var raw=output.ToArray();
            var rgba = Pixels(raw,1600,65);
            for(var y=0;y<65;y++) for(var x=0;x<1600;x++) { var p=(y*1600+x)*4; Assert(rgba[p]==12+x%2 && rgba[p+1]==20 && rgba[p+2]==30 && rgba[p+3]==255); }
            Assert(nativePng.Length<10000);
        }
        var lazyId=Json(map.Capture("owner",lazy:true)).GetProperty("taskId").GetString()!;
        var lazy=Complete(map,lazyId);
        Assert(lazy.GetProperty("snapshot").GetProperty("lazy").GetBoolean());
        Assert(!lazy.GetProperty("snapshot").GetProperty("chunks").EnumerateObject().Any());
        Assert(Json(map.Poll("owner",lazyId)).GetProperty("done").GetInt32()==1600*65);
        var mapCalls=Terraria.Map.MapHelper.Calls;
        var nextLazy=Json(map.Capture("owner",lazy:true)).GetProperty("taskId").GetString()!;
        Assert(nextLazy!=lazyId);
        Assert(Terraria.Map.MapHelper.Calls==mapCalls);
        Complete(map,nextLazy); mapCalls=Terraria.Map.MapHelper.Calls;
        Throws<KeyNotFoundException>(()=>map.CaptureChunk("other",lazyId,0,0));
        Throws<ArgumentException>(()=>map.CaptureChunk("owner",lazyId,-1,0));
        Throws<ArgumentException>(()=>map.CaptureChunk("owner",lazyId,13,0));
        var chunkId=Json(map.CaptureChunk("owner",lazyId,12,0)).GetProperty("taskId").GetString()!;
        var chunk=Complete(map,chunkId);
        Assert(chunk.GetProperty("width").GetInt32()==64 && chunk.GetProperty("height").GetInt32()==65);
        Assert(chunk.GetProperty("world").GetString()==lazy.GetProperty("world").GetString());
        Assert(chunk.GetProperty("mapId").GetString()==lazyId && chunk.GetProperty("cx").GetInt32()==12);
        using(var gz=new GZipStream(new MemoryStream(Convert.FromBase64String(chunk.GetProperty("base64").GetString()!)),CompressionMode.Decompress)) {
            using var output=new MemoryStream();gz.CopyTo(output);Assert(output.Length==64*65*16);
        }
        Assert(Json(map.CaptureChunk("owner",lazyId,12,0)).GetProperty("taskId").GetString()!=chunkId);
        Assert(Terraria.Map.MapHelper.Calls==mapCalls);
        var refreshed=Json(map.Capture("owner",lazy:true,refresh:true)).GetProperty("taskId").GetString()!;
        Assert(refreshed!=lazyId);Complete(map,refreshed);
        Assert(Json(map.Capture("owner",lazy:true)).GetProperty("taskId").GetString()!=refreshed);
        var beforeStream=Terraria.Map.MapHelper.Calls;
        var stream=Json(map.OpenStream("owner"));
        var streamId=stream.GetProperty("taskId").GetString()!;
        Assert(stream.GetProperty("state").GetString()=="completed");
        Assert(stream.GetProperty("result").GetProperty("map").GetProperty("tiled").GetBoolean());
        Assert(!stream.GetProperty("result").GetProperty("map").TryGetProperty("base64",out _));
        Assert(Terraria.Map.MapHelper.Calls==beforeStream);
        Assert(Json(map.OpenStream("owner")).GetProperty("taskId").GetString()!=streamId);
        Throws<KeyNotFoundException>(()=>map.CaptureChunk("other",streamId,0,0,8));
        Throws<ArgumentException>(()=>map.CaptureChunk("owner",streamId,0,0,3));
        Throws<ArgumentException>(()=>map.CaptureChunk("owner",streamId,1,0,8));
        var colorId=Json(map.CaptureChunk("owner",streamId,0,0,8)).GetProperty("taskId").GetString()!;
        Assert(Json(map.CaptureChunk("owner",streamId,0,0,8)).GetProperty("taskId").GetString()==colorId);
        var color=Complete(map,colorId);
        Assert(color.GetProperty("lod").GetInt32()==8 && color.GetProperty("width").GetInt32()==200 && color.GetProperty("height").GetInt32()==9);
        Assert(color.GetProperty("mapId").GetString()==streamId);
        var freshColor=Json(map.CaptureChunk("owner",streamId,0,0,8)).GetProperty("taskId").GetString()!;
        Assert(freshColor!=colorId); Complete(map,freshColor);
        var fine=Complete(map,Json(map.CaptureChunk("owner",streamId,6,0,1)).GetProperty("taskId").GetString()!);
        Assert(fine.GetProperty("width").GetInt32()==64 && fine.GetProperty("height").GetInt32()==65);
        for (var i=0;i<8;i++) map.OpenStream("owner");
        Assert(Json(map.Poll("owner",streamId)).GetProperty("state").GetString()=="completed");
        var liveAfterTabs=Json(map.CaptureChunk("owner",streamId,0,0,8)).GetProperty("taskId").GetString()!;
        Complete(map,liveAfterTabs);
        for (var i=0;i<9;i++) Complete(map,Start(map));
        Assert(Json(map.Poll("owner",streamId)).GetProperty("state").GetString()=="completed");
        Terraria.Main.ActiveWorldFileData=new();map.Tick();Throws<KeyNotFoundException>(()=>map.CaptureChunk("owner",lazyId,0,0));
        var pending = Start(map); map.Tick(); map.Dispose(); Thread.Sleep(20);
        Throws<InvalidOperationException>(() => map.Poll("owner", pending)); Throws<InvalidOperationException>(() => map.Capture("owner")); map.Tick();
        Console.WriteLine("WorldPreview checks passed");
    }
}
