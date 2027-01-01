using System.Text.Json;

namespace TsWebPerformance;

public sealed record RecorderOptions
{
    public int BeforeSeconds { get; init; } = 30;
    public int AfterSeconds { get; init; } = 30;
    public double LongUpdateMs { get; init; } = 100;
    public double LowTps { get; init; } = 45;
    public int MainThreadTimeoutMs { get; init; } = 3000;
    public int AutoCooldownSeconds { get; init; } = 60;
    public long OutboundSpikeBytesPerSecond { get; init; } = 2 * 1024 * 1024;
    public int PacketSpikePerSecond { get; init; } = 30000;
    public void Validate()
    {
        if (BeforeSeconds is < 1 or > 60 || AfterSeconds is < 1 or > 60 ||
            !double.IsFinite(LongUpdateMs) || LongUpdateMs is < 20 or > 10000 ||
            !double.IsFinite(LowTps) || LowTps is < 1 or > 59 || MainThreadTimeoutMs is < 1000 or > 60000 ||
            AutoCooldownSeconds is < 30 or > 3600 || OutboundSpikeBytesPerSecond is < 1024 or > 1024L * 1024 * 1024 ||
            PacketSpikePerSecond is < 100 or > 10000000) throw new ArgumentException("性能诊断配置超出允许范围");
    }
    public static RecorderOptions Load(string file)
    {
        RecorderOptions result;
        if (File.Exists(file)) result = JsonSerializer.Deserialize<RecorderOptions>(File.ReadAllText(file), Recorder.Json) ?? throw new ArgumentException("性能诊断配置为空");
        else
        {
            Directory.CreateDirectory(Path.GetDirectoryName(file)!); result = new();
            File.WriteAllText(file + ".tmp", JsonSerializer.Serialize(result, Recorder.Json)); File.Move(file + ".tmp", file);
        }
        result.Validate(); return result;
    }
}
