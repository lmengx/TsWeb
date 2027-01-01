namespace TsWebPerformance;

public sealed record Quantiles(long Count, double P50, double P95, double P99, double Max, long OverBudget, double ExcessMs)
{
    public double TotalMs { get; init; }
    public double? MeanMs => Count > 0 ? TotalMs / Count : null;
}
public sealed record Traffic(int Id, string Name, long InBytes, long OutBytes, long InPackets, long OutPackets);
public sealed record WorldView(int Online, int Npcs, int Projectiles, int Items, string World, string[] Players);
public sealed record ConnectionView(int Id, string Name, string Source, double? RttMs, double? RttVariationMs, long? RetransmittedBytes, string? Unavailable)
{
    public string? SocketImplementation { get; init; }
    public string? SocketResolution { get; init; }
    public string? ErrorCode { get; init; }
    public long SampledAt { get; init; }
}
public sealed record SpanView(string Name, long Calls, double TotalMs, double MaxMs)
{
    public double? MeanMs => Calls > 0 ? TotalMs / Calls : null;
    public string? ProfileId { get; init; }
}
public readonly record struct FrameTiming(long Sequence, double StartedAt, double FinishedAt, double UpdateMs,
    double? IntervalMs, double? OutsidePreviousUpdateMs);
public sealed record Sample(long Sequence, long Time, double WindowSeconds, string State, double Tps, Quantiles Update,
    Quantiles Interval, double? CpuOneCorePercent, double? CpuMachinePercent, long WorkingSet, long ManagedBytes,
    double AllocationBytesPerSecond, int[] GcCollections, double GcPauseMs, int ThreadPoolQueue,
    double MainThreadAgeMs, double WorldSnapshotAgeMs, WorldView World, Traffic Network,
    Traffic[] Players, Traffic[] Packets, ConnectionView[] Connections, SpanView[] Stages, double CollectorMs)
{
    public string? ProfileId { get; init; }
    public SpanView[] Callbacks { get; init; } = Array.Empty<SpanView>();
}
public sealed class Incident
{
    public string Id { get; init; } = Guid.NewGuid().ToString("N");
    public long StartedAt { get; init; }
    public long EndAt { get; set; }
    public string Trigger { get; init; } = "";
    public string Label { get; init; } = "";
    public bool Complete { get; set; }
    public List<Sample> Samples { get; init; } = new();
    public List<Marker> Markers { get; init; } = new();
    public string[] Findings { get; set; } = Array.Empty<string>();
    public ProfileView[] Profiles { get; set; } = Array.Empty<ProfileView>();
    public FrameTiming[] Frames { get; set; } = Array.Empty<FrameTiming>();
    public object? EnvironmentInfo { get; set; }
}
public sealed record Marker(long Time, string Text);
public sealed record ProfileView(bool Active, long Until, string Coverage, SpanView[] Rows, long Exceptions)
{
    public string? Id { get; init; }
    public long StartedAt { get; init; }
    public long? EndedAt { get; init; }
    public int RequestedSeconds { get; init; }
    public double ElapsedSeconds { get; init; }
    public long UpdateCount { get; init; }
    public string State { get; init; } = "never-started";
    public SpanView[] Stages { get; init; } = Array.Empty<SpanView>();
    public string[] TimingCoverage { get; init; } = Array.Empty<string>();
}

internal sealed class Distribution
{
    private readonly List<double> values = new(128);
    private long count, over; private double max, excess, total;
    public void Add(double ms)
    {
        if (!double.IsFinite(ms) || ms < 0) return;
        count++; total += ms; max = Math.Max(max, ms);
        if (ms > 1000d / 60) { over++; excess += ms - 1000d / 60; }
        if (values.Count < 4096) values.Add(ms);
    }
    public Quantiles Drain()
    {
        values.Sort();
        double Q(double p) => values.Count == 0 ? 0 : values[Math.Clamp((int)Math.Ceiling(values.Count * p) - 1, 0, values.Count - 1)];
        var result = new Quantiles(count, Q(.5), Q(.95), Q(.99), max, over, excess) { TotalMs = total };
        values.Clear(); count = over = 0; max = excess = total = 0; return result;
    }
}
