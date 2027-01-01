using System.Diagnostics;
using System.Buffers.Binary;
using System.IO.Compression;
using Terraria;
using Terraria.Map;

namespace TsWebWorldPreview;

/// <summary>Current world overview and optional tile chunks. All tile reads run on the game thread.</summary>
internal sealed class WorldMap : IDisposable
{
    private sealed class Job(string owner, string world, bool detail, bool lazy = false)
    {
        public readonly string Id = Guid.NewGuid().ToString("N"), Owner = owner, World = world;
        public readonly long Created = Now;
        public long Accessed = Now;
        public string State = "queued";
        public string? Error;
        public object? Result;
        public int Width, Height, Offset;
        public byte[]? Rgba;
        public long Started;
        public double Surface;
        public readonly bool Detail = detail;
        public readonly bool Lazy = lazy;
        public bool Stream;
        public int ChunkX = -1, ChunkY = -1;
        public int Lod;
        public string? Parent;
        public readonly Dictionary<string, string> Chunks = new();
        public int ChunkIndex, ChunkOffset, Pending, Captured;
        public byte[]? Buffer;
    }
    private readonly object gate = new();
    private readonly Dictionary<string, Job> jobs = new();
    private bool stopped;
    private static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    private static string World => (Main.ActiveWorldFileData?.UniqueId.ToString() ?? "unready") + $":{Main.maxTilesX}x{Main.maxTilesY}";
    private static bool Ready => !Main.gameMenu && Main.ActiveWorldFileData != null && Main.maxTilesX > 0 && Main.maxTilesY > 0;
    public object Capture(string owner, bool detail = false, bool lazy = false, bool refresh = false)
    {
        lock (gate)
        {
            if (stopped || !Ready) throw new InvalidOperationException("世界尚未就绪或 Base 已停止");
            Cleanup();
            // A page may leave before polling finishes. Let its next visit attach
            // to the same in-flight capture, including when the global limit is full.
            var existing = jobs.Values.OrderByDescending(j => j.Created).FirstOrDefault(j => j.ChunkX < 0 && j.Owner == owner && j.Detail == detail && j.Lazy == lazy &&
                (j.State is "queued" or "running"));
            if (existing != null) { existing.Accessed = Now; return new { status = "200", taskId = existing.Id }; }
            if (jobs.Values.Count(j => j.ChunkX < 0 && j.State is "queued" or "running") >= 2) throw new InvalidOperationException("地图正在生成，请等待完成");
            foreach (var old in jobs.Values.Where(j => j.ChunkX < 0 && !j.Stream && j.State is not ("queued" or "running")).OrderBy(j => j.Accessed).ToArray())
            {
                if (jobs.Values.Count(j => j.ChunkX < 0 && !j.Stream) < 8) break;
                jobs.Remove(old.Id);
            }
            var job = new Job(owner, World, detail, lazy); jobs.Add(job.Id, job);
            return new { status = "200", taskId = job.Id };
        }
    }
    // A session is metadata only. No world scan or PNG encoding gates first paint.
    public object OpenStream(string owner)
    {
        lock (gate)
        {
            if (stopped || !Ready) throw new InvalidOperationException("世界尚未就绪或 Base 已停止");
            Cleanup();
            // Live sessions stay valid while their lease is renewed by requests.
            // Opening another tab must not evict an actively viewed world.
            var j = new Job(owner, World, false, true) { Stream = true, State = "completed", Width = Main.maxTilesX, Height = Main.maxTilesY, Started = Now, Surface = Main.worldSurface };
            j.Result = new { mapId = j.Id, world = j.World, width = j.Width, height = j.Height,
                map = new { tiled = true, tileSize = 256, started = j.Started },
                snapshot = new { format = "tsweb-tiles-v1", world = j.World, width = j.Width, height = j.Height, chunkSize = 128, recordBytes = 16, surface = j.Surface, started = j.Started, lazy = true, live = true, chunks = new Dictionary<string,string>() } };
            jobs.Add(j.Id, j);
            return new { status = "200", taskId = j.Id, state = "completed", result = j.Result };
        }
    }
    public object CaptureChunk(string owner, string mapId, int cx, int cy, int lod = 0)
    {
        lock (gate)
        {
            if (stopped || !Ready) throw new InvalidOperationException("世界尚未就绪或 Base 已停止");
            Cleanup();
            if (!jobs.TryGetValue(mapId, out var parent) || parent.Owner != owner || !parent.Lazy || parent.State != "completed")
                throw new KeyNotFoundException("地图已过期，请刷新地图");
            if (lod < 0 || lod > 64 || lod != 0 && (lod & (lod - 1)) != 0) throw new ArgumentException("地图精度无效");
            var size = lod == 0 ? 128 : 256 * lod;
            if (cx < 0 || cy < 0 || cx >= (Main.maxTilesX + size - 1) / size || cy >= (Main.maxTilesY + size - 1) / size)
                throw new ArgumentException("区块坐标超出世界范围");
            parent.Accessed = Now;
            var existing = jobs.Values.FirstOrDefault(j => j.Owner == owner && j.Parent == mapId && j.ChunkX == cx && j.ChunkY == cy && j.Lod == lod && j.State is "queued" or "running");
            if (existing != null) { existing.Accessed = Now; return new { status = "200", taskId = existing.Id }; }
            if (jobs.Values.Count(j => j.ChunkX >= 0 && j.State is "queued" or "running") >= 16)
                throw new InvalidOperationException("区块正在加载，请稍后重试");
            foreach (var old in jobs.Values.Where(j => j.ChunkX >= 0 && j.State is not ("queued" or "running")).OrderBy(j => j.Accessed).ToArray())
            {
                if (jobs.Values.Count(j => j.ChunkX >= 0) < 64) break;
                jobs.Remove(old.Id);
            }
            var job = new Job(owner, World, false) { Parent = mapId, ChunkX = cx, ChunkY = cy, Lod = lod,
                Width = lod == 0 ? Math.Min(128, Main.maxTilesX - cx * size) : Math.Min(256, (Main.maxTilesX - cx * size + lod - 1) / lod),
                Height = lod == 0 ? Math.Min(128, Main.maxTilesY - cy * size) : Math.Min(256, (Main.maxTilesY - cy * size + lod - 1) / lod) };
            jobs.Add(job.Id, job);
            return new { status = "200", taskId = job.Id };
        }
    }
    public object Poll(string owner, string id)
    {
        lock (gate)
        {
            if (stopped) throw new InvalidOperationException("Base 已停止");
            Cleanup();
            if (!jobs.TryGetValue(id, out var j) || j.Owner != owner) throw new KeyNotFoundException("地图任务不存在或无权读取");
            if (!Ready || j.World != World) throw new InvalidOperationException("世界已经切换，请重新获取地图");
            j.Accessed = Now;
            if (j.Parent != null && jobs.TryGetValue(j.Parent, out var parent)) parent.Accessed = Now;
            return new { status = "200", taskId = j.Id, kind = j.ChunkX < 0 ? "map" : "chunk", state = j.State, result = j.Result, error = j.Error, done = j.Offset + j.Captured, total = j.Width * j.Height + (j.Detail ? Main.maxTilesX * Main.maxTilesY : 0) };
        }
    }
    private void Cleanup()
    {
        foreach (var j in jobs.Values.ToArray())
        {
            if (!Ready || j.World != World || j.Accessed < Now - 900000 || j.Parent != null && !jobs.ContainsKey(j.Parent))
            {
                j.Rgba = null; j.Buffer = null; j.Chunks.Clear(); j.Result = null; jobs.Remove(j.Id);
            }
        }
    }
    public void Tick()
    {
        lock (gate)
        {
            if (stopped) return;
            Cleanup();
            var timer = Stopwatch.StartNew();
            foreach (var j in jobs.Values.Where(j => j.State is "queued" or "running").OrderBy(j => j.ChunkX < 0 ? 1 : 0).ToArray())
            {
                if (timer.ElapsedMilliseconds >= 4) break;
                try
                {
                    if (j.ChunkX >= 0) { if (j.Lod > 0) CaptureColorTile(j, timer); else CaptureVisibleChunk(j, timer); continue; }
                    // A running job without RGBA is being encoded off-thread.
                    if (j.State == "running" && j.Rgba == null) continue;
                    if (j.Width == 0)
                    {
                        if (MapHelper.colorLookup == null) MapHelper.Initialize();
                        // Client maps retain one map pixel per world tile. A
                        // downsampled screenshot permanently loses small rooms,
                        // walls, tunnels and chests when the map is zoomed in.
                        j.Width = Main.maxTilesX;
                        j.Height = Main.maxTilesY;
                        j.Rgba = new byte[checked(j.Width * j.Height * 4)]; j.Started = Now; j.Surface = Main.worldSurface; j.State = "running";
                    }
                    do
                    {
                        for (var n = 0; n < 1024 && j.Offset < j.Width * j.Height; n++, j.Offset++)
                        {
                            var px = j.Offset % j.Width; var py = j.Offset / j.Width;
                            var x = px;
                            var y = py;
                            // Dedicated servers have no Main.Map. Supply explicit depth backgrounds.
                            var background = y < Main.worldSurface ? (Main.remixWorld ? 100 : MapHelper.CalcSkyGradient(MapHelper.skyPosition, 256, y)) : y < Main.UnderworldLayer ? (y < Main.rockLayer ? MapHelper.dirtPosition : MapHelper.rockPosition) : MapHelper.hellPosition;
                            var tile = MapHelper.CreateMapTile(x, y, 255, background);
                            var color = MapHelper.GetMapTileXnaColor(tile, x, y); var p = j.Offset * 4;
                            j.Rgba![p] = color.R; j.Rgba[p + 1] = color.G; j.Rgba[p + 2] = color.B; j.Rgba[p + 3] = 255;
                        }
                    } while (j.Offset < j.Width * j.Height && timer.ElapsedMilliseconds < 4);
                    if (j.Offset < j.Width * j.Height) continue;
                    if (j.Detail && !CaptureChunks(j, timer)) continue;
                    var rgba = j.Rgba!; j.Rgba = null;
                    var mapWidth = Main.maxTilesX; var mapHeight = Main.maxTilesY; var finished = Now;
                    _ = Task.Run(() => Encode(j, rgba, mapWidth, mapHeight, finished));
                }
                catch (Exception e) { j.Error = e.Message; j.State = "failed"; j.Rgba = null; j.Buffer = null; j.Chunks.Clear(); }
            }
        }
    }
    private void CaptureColorTile(Job j, Stopwatch timer)
    {
        if (j.State == "running" && j.Rgba == null) return;
        if (j.State == "queued")
        {
            if (MapHelper.colorLookup == null) MapHelper.Initialize();
            j.Started = Now; j.State = "running"; j.Rgba = new byte[j.Width * j.Height * 4];
        }
        do
        {
            for (var n = 0; n < 256 && j.Offset < j.Width * j.Height; n++, j.Offset++)
            {
                var x = j.ChunkX * 256 * j.Lod + j.Offset % j.Width * j.Lod;
                var y = j.ChunkY * 256 * j.Lod + j.Offset / j.Width * j.Lod;
                var background = y < Main.worldSurface ? (Main.remixWorld ? 100 : MapHelper.CalcSkyGradient(MapHelper.skyPosition, 256, y)) : y < Main.UnderworldLayer ? (y < Main.rockLayer ? MapHelper.dirtPosition : MapHelper.rockPosition) : MapHelper.hellPosition;
                var color = MapHelper.GetMapTileXnaColor(MapHelper.CreateMapTile(x, y, 255, background), x, y);
                var p = j.Offset * 4;
                j.Rgba![p] = color.R; j.Rgba[p + 1] = color.G; j.Rgba[p + 2] = color.B; j.Rgba[p + 3] = 255;
            }
        } while (j.Offset < j.Width * j.Height && timer.ElapsedMilliseconds < 4);
        if (j.Offset < j.Width * j.Height) return;
        var rgba = j.Rgba!; j.Rgba = null; var finished = Now;
        _ = Task.Run(() =>
        {
            try
            {
                var encoded = Convert.ToBase64String(Png.Encode(j.Width, j.Height, rgba));
                lock (gate)
                {
                    if (stopped || !jobs.ContainsKey(j.Id)) return;
                    j.Result = new { mapId = j.Parent, world = j.World, cx = j.ChunkX, cy = j.ChunkY, lod = j.Lod, width = j.Width, height = j.Height, base64 = encoded, started = j.Started, finished };
                    j.State = "completed";
                }
            }
            catch (Exception e) { lock (gate) { if (jobs.ContainsKey(j.Id)) { j.Error = e.Message; j.State = "failed"; } } }
        });
    }
    private void CaptureVisibleChunk(Job j, Stopwatch timer)
    {
        if (j.State == "running" && j.Buffer == null) return;
        if (j.State == "queued") { j.Started = Now; j.State = "running"; j.Buffer = new byte[j.Width * j.Height * 16]; }
        do
        {
            for (var n = 0; n < 256 && j.Offset < j.Width * j.Height; n++, j.Offset++)
                WriteTile(j.Buffer!.AsSpan(j.Offset * 16, 16), j.ChunkX * 128 + j.Offset % j.Width, j.ChunkY * 128 + j.Offset / j.Width);
        } while (j.Offset < j.Width * j.Height && timer.ElapsedMilliseconds < 4);
        if (j.Offset < j.Width * j.Height) return;
        var data = j.Buffer!; j.Buffer = null; var finished = Now;
        _ = Task.Run(() =>
        {
            try
            {
                using var output = new MemoryStream();
                using (var gzip = new GZipStream(output, CompressionLevel.Fastest, true)) gzip.Write(data);
                var encoded = Convert.ToBase64String(output.ToArray());
                lock (gate)
                {
                    if (stopped || !jobs.ContainsKey(j.Id)) return;
                    j.Result = new { mapId = j.Parent, world = j.World, cx = j.ChunkX, cy = j.ChunkY, width = j.Width, height = j.Height, base64 = encoded, started = j.Started, finished };
                    j.State = "completed";
                }
            }
            catch (Exception e) { lock (gate) { if (jobs.ContainsKey(j.Id)) { j.Error = e.Message; j.State = "failed"; } } }
        });
    }
    private static void WriteTile(Span<byte> p, int x, int y)
    {
        var t = Main.tile[x, y];
        BinaryPrimitives.WriteUInt16LittleEndian(p, (ushort)(t.active() ? t.type + 1 : 0));
        BinaryPrimitives.WriteUInt16LittleEndian(p[2..], t.wall);
        BinaryPrimitives.WriteInt16LittleEndian(p[4..], Main.tileFrameImportant[t.type] ? t.frameX : (short)-1);
        BinaryPrimitives.WriteInt16LittleEndian(p[6..], Main.tileFrameImportant[t.type] ? t.frameY : (short)-1);
        var shape = t.halfBrick() ? 1 : t.slope() == 0 ? 0 : t.slope() + 1;
        p[8] = (byte)((t.wire() ? 2 : 0) | (t.wire2() ? 4 : 0) | (t.wire3() ? 8 : 0) | shape << 4);
        p[9] = (byte)((t.actuator() ? 2 : 0) | (t.inActive() ? 4 : 0) | (t.wire4() ? 32 : 0));
        p[10] = (byte)((t.invisibleBlock() ? 2 : 0) | (t.invisibleWall() ? 4 : 0) | (t.fullbrightBlock() ? 8 : 0) | (t.fullbrightWall() ? 16 : 0));
        p[11] = t.color(); p[12] = t.wallColor(); p[13] = t.liquid; p[14] = (byte)(t.liquid > 0 ? t.liquidType() + 1 : 0);
    }
    // Tiles are read only on the game thread. At most four 256 KiB buffers
    // await compression per job; no full-world decoded allocation is retained.
    private bool CaptureChunks(Job j, Stopwatch timer)
    {
        var columns = (Main.maxTilesX + 127) / 128;
        var count = columns * ((Main.maxTilesY + 127) / 128);
        while (j.ChunkIndex < count && j.Pending < 4 && timer.ElapsedMilliseconds < 4)
        {
            var cx = j.ChunkIndex % columns; var cy = j.ChunkIndex / columns;
            var w = Math.Min(128, Main.maxTilesX - cx * 128); var h = Math.Min(128, Main.maxTilesY - cy * 128);
            j.Buffer ??= new byte[w * h * 16];
            for (var n = 0; n < 256 && j.ChunkOffset < w * h; n++, j.ChunkOffset++, j.Captured++)
            {
                WriteTile(j.Buffer.AsSpan(j.ChunkOffset * 16, 16), cx * 128 + j.ChunkOffset % w, cy * 128 + j.ChunkOffset / w);
            }
            if (j.ChunkOffset < w * h) continue;
            var data = j.Buffer; var key = $"{cx}-{cy}";
            j.Buffer = null; j.ChunkOffset = 0; j.ChunkIndex++; j.Pending++;
            _ = Task.Run(() =>
            {
                try
                {
                    using var output = new MemoryStream();
                    using (var gzip = new GZipStream(output, CompressionLevel.Fastest, true)) gzip.Write(data);
                    var encoded = Convert.ToBase64String(output.ToArray());
                    lock (gate) { if (jobs.ContainsKey(j.Id) && j.State == "running") j.Chunks[key] = encoded; }
                }
                catch (Exception e) { lock (gate) { if (jobs.ContainsKey(j.Id)) { j.Error = e.Message; j.State = "failed"; j.Rgba = null; j.Chunks.Clear(); } } }
                finally { lock (gate) j.Pending--; }
            });
        }
        return j.ChunkIndex == count && j.Pending == 0;
    }
    private void Encode(Job j, byte[] rgba, int width, int height, long finished)
    {
        try
        {
            var png = Convert.ToBase64String(Png.Encode(j.Width, j.Height, rgba));
            lock (gate)
            {
                if (stopped || !jobs.ContainsKey(j.Id)) return;
                j.Result = new { mapId = j.Id, world = j.World, width, height, map = new { base64 = png, width = j.Width, height = j.Height, sampling = "tile", pixelsPerTile = 1, started = j.Started, finished },
                    snapshot = j.Detail || j.Lazy ? new { format = "tsweb-tiles-v1", world = j.World, width, height, chunkSize = 128, recordBytes = 16, surface = j.Surface, started = j.Started, finished, lazy = j.Lazy, chunks = new Dictionary<string,string>(j.Chunks) } : null };
                j.Chunks.Clear();
                j.State = "completed";
            }
        }
        catch (Exception e) { lock (gate) { j.Error = e.Message; j.State = "failed"; } }
    }
    public void Dispose() { lock (gate) { stopped = true; foreach (var j in jobs.Values) { j.Rgba = null; j.Buffer = null; j.Chunks.Clear(); j.Result = null; } jobs.Clear(); } }
}
