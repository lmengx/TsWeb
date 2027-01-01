using System.IO.Compression;
using System.Text.Json;
using System.Threading.Channels;
using TShockAPI;
using static TShockData.ItemAudit;

namespace TShockData;

// Opt-in validation trace. This channel cannot delay or replace the normal writer.
// Raw inputs precede reconciliation. Findings share the original session/sequence.
internal static class ItemCoverage
{
    internal const string Marker = "AntiCheatCoverage.enabled";
    internal const string DirectoryName = "AntiCheatCoverage";
    private readonly record struct Sample(string Stream, Entry Entry);
    private static Channel<Sample>? channel;
    private static Task? writer;
    private static long started, written, findings, dropped, bytes, available, last;
    private static volatile string? fault, file;
    internal static bool Enabled { get; private set; }
    internal static object Status() => new {
        enabled = Enabled, active = writer is { IsCompleted: false }, started, file, fault,
        written = Interlocked.Read(ref written), findings = Interlocked.Read(ref findings),
        dropped = Interlocked.Read(ref dropped), bytes = Interlocked.Read(ref bytes),
        available = Interlocked.Read(ref available), last = Interlocked.Read(ref last),
        pending = channel?.Reader.Count ?? 0
    };

    internal static void Start()
    {
        Enabled = File.Exists(Path.Combine(TShock.SavePath, Marker));
        written = findings = dropped = bytes = started = last = 0;
        available = -1;
        fault = file = null;
        if (!Enabled) return;
        started = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var trace = Channel.CreateBounded<Sample>(new BoundedChannelOptions(32768) { SingleReader=true });
        channel = trace;
        string dir = Path.GetFullPath(Path.Combine(TShock.SavePath, DirectoryName));
        writer = Task.Run(() => Run(trace,dir));
        Mark("start");
    }

    private static void Mark(string kind) => Add("boundary",new(
        new(Terraria.Main.worldID,0,"", ""), DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
        0,0,new(kind,Source:typeof(ItemCoverage).Assembly.GetName().Version?.ToString()??"")));
    internal static void Add(string stream, Entry entry)
    {
        if (Enabled && channel?.Writer.TryWrite(new(stream,entry)) != true)
            Interlocked.Increment(ref dropped);
    }

    internal static void Stop()
    {
        if (Enabled) Mark("stop");
        Interlocked.Exchange(ref channel,null)?.Writer.TryComplete();
        writer?.GetAwaiter().GetResult();
        writer = null;
        Enabled = false;
    }

    private static async Task Run(Channel<Sample> trace,string dir)
    {
        var batch = new List<Sample>(1024);
        try
        {
            Directory.CreateDirectory(dir);
            var drive = DriveInfo.GetDrives().Where(d => dir.StartsWith(d.Name, StringComparison.OrdinalIgnoreCase))
                .OrderByDescending(d=>d.Name.Length).FirstOrDefault();
            long check = 0, hour = -1, partBytes = 0;
            string? path = null;
            using var compressed = new MemoryStream();
            while (await trace.Reader.WaitToReadAsync().ConfigureAwait(false))
            {
                if (trace.Reader.Count < 1024 && channel != null) await Task.Delay(700).ConfigureAwait(false);
                if (Environment.TickCount64 >= check && drive!=null) {
                    Interlocked.Exchange(ref available,drive.AvailableFreeSpace);
                    if (available < 1024L*1024*1024) throw new IOException("可用磁盘空间不足 1 GiB");
                    check = Environment.TickCount64 + 30000;
                }
                while (batch.Count < 1024 && trace.Reader.TryRead(out var row)) batch.Add(row);
                long bucket = batch[0].Entry.Time / 3600000;
                bool rotate = path == null || hour != bucket || partBytes >= 16*1024*1024;
                if (rotate) {
                    hour = bucket;
                    partBytes = 0;
                    path = Path.Combine(dir,$"{DateTimeOffset.FromUnixTimeMilliseconds(batch[0].Entry.Time):yyyyMMdd-HHmmss}Z-{Guid.NewGuid():N}.jsonl.gz");
                }
                // Each completed batch is a complete gzip member, including the
                // active hour. A process restart always opens a new segment.
                compressed.SetLength(0);
                int outputs = 0;
                using (var gzip = new GZipStream(compressed,CompressionLevel.Fastest,true)) {
                    foreach (var sample in batch) {
                        JsonSerializer.Serialize(gzip,sample,Json);
                        gzip.WriteByte(10);
                        if (sample.Stream=="finding") outputs++;
                    }
                }
                using (var f = new FileStream(path!,rotate?FileMode.CreateNew:FileMode.Append,FileAccess.Write,FileShare.Read)) {
                    f.Write(compressed.GetBuffer(),0,(int)compressed.Length);
                }
                file = Path.GetFileName(path);
                partBytes += compressed.Length;
                Interlocked.Add(ref bytes,compressed.Length);
                Interlocked.Add(ref written,batch.Count);
                Interlocked.Add(ref findings,outputs);
                Interlocked.Exchange(ref last,batch[^1].Entry.Time);
                batch.Clear();
            }
        }
        catch (Exception ex)
        {
            trace.Writer.TryComplete();
            Interlocked.Add(ref dropped,batch.Count+trace.Reader.Count);
            fault = "测试全量采集已停止，请检查磁盘空间和游戏服日志";
            TShock.Log.ConsoleError("[物品收支测试] "+ex.Message);
        }
    }
}
