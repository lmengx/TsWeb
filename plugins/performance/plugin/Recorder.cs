using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace TsWebPerformance;

// All game hooks only update bounded counters. Only this single background consumer writes files.
public sealed class Recorder : IDisposable
{
    public const int HistoryLimit = 600, EventLimit = 120, FrameLimit = 8192, ProfileLimit = 8;
    private readonly object gate = new();
    private readonly object timingGate = new(), spanGate = new();
    private readonly Queue<FrameTiming> frames = new();
    private readonly Queue<ProfileView> completedProfiles = new();
    private readonly ConcurrentQueue<(ProfileView Profile, object? Environment)> profileEvents = new();
    private readonly Dictionary<(string ProfileId, string Name), (long Calls, double Total, double Max)> callbackWindow = new();
    private readonly Dictionary<string, (long Calls, double Total, double Max)> profileStages = new();
    private readonly long[] playerIn = new long[256], playerOut = new long[256], playerInCount = new long[256], playerOutCount = new long[256];
    private readonly long[] typeIn = new long[256], typeOut = new long[256], typeInCount = new long[256], typeOutCount = new long[256];
    private readonly Distribution updates = new(), intervals = new();
    private readonly Queue<Sample> history = new();
    private readonly Queue<Marker> markers = new();
    private readonly Dictionary<string, (long Calls, double Total, double Max)> stages = new();
    private readonly Dictionary<string, (long Calls, double Total, double Max)> profile = new();
    private readonly ConcurrentQueue<Incident> writes = new();
    private readonly Queue<Incident> finished = new();
    private readonly string directory;
    private readonly Func<int, string> packetName;
    private readonly RecorderOptions options;
    private readonly Process process = Process.GetCurrentProcess();
    private readonly long boot = Stopwatch.GetTimestamp();
    private readonly long bootUtc = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    private long lastSample = Stopwatch.GetTimestamp(), lastAlive = Stopwatch.GetTimestamp(), lastWorld = Stopwatch.GetTimestamp(), lastUpdate;
    private long sequence, lastTrigger, profileUntil, profileExceptions, writeFailures, droppedWrites, totalIn, totalOut;
    private long frameSequence, profileStarted, profileEnded, profileStamp, profileDeadline, profileEndStamp;
    private sealed class ProfileCounter(long start, long deadline) { public readonly long Start = start, Deadline = deadline; public long Count; public int Closed; }
    private ProfileCounter? profileCounter;
    private int profileSeconds;
    private string? profileId;
    private string[] profileCoverage = Array.Empty<string>();
    private double lastUpdateMs;
    private int sampling, disposed;
    private double lastCpu;
    private double outboundBaseline;
    private long lastAllocated = GC.GetTotalAllocatedBytes(false), lastPause = GC.GetTotalPauseDuration().Ticks;
    private int[] lastGc = Enumerable.Range(0, 3).Select(GC.CollectionCount).ToArray();
    private WorldView world = new(0, 0, 0, 0, "", Array.Empty<string>());
    private ConnectionView[] connections = Array.Empty<ConnectionView>();
    private Incident? pending;
    private string? storageError;
    private Timer? timer;
    public Action? RefreshConnections, StopProfile;
    public bool UpdateTimingAvailable { get; set; }
    public string[] Capabilities { get; set; } = Array.Empty<string>();
    public object? EnvironmentInfo { get; set; }
    public static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true, NumberHandling = JsonNumberHandling.AllowNamedFloatingPointLiterals };
    public Recorder(string directory, Func<int, string>? packetName = null, RecorderOptions? options = null)
    {
        this.directory = directory; this.packetName = packetName ?? (i => i.ToString()); this.options = options ?? new(); this.options.Validate(); Directory.CreateDirectory(directory);
        lastCpu = process.TotalProcessorTime.TotalMilliseconds;
        // Read only files owned by this recorder. Corrupt records remain on disk for investigation.
        long loadedBytes = 0;
        foreach (var file in Directory.GetFiles(directory, "*.json").OrderByDescending(File.GetLastWriteTimeUtc).Take(EventLimit))
        {
            try
            {
                var size = new FileInfo(file).Length; if (size > 4 * 1024 * 1024 || loadedBytes + size > 64 * 1024 * 1024) continue;
                if (JsonSerializer.Deserialize<Incident>(File.ReadAllText(file), Json) is { } item)
                {
                    loadedBytes += size;
                    if (!item.Complete) { item.Complete = true; item.EndAt = item.Samples.LastOrDefault()?.Time ?? item.StartedAt;
                        item.Findings = item.Findings.Append("上次采集中断，已恢复最近检查点；窗口可能不完整。").ToArray(); }
                    finished.Enqueue(item);
                }
            }
            catch (Exception e) { storageError = "历史记录读取失败：" + e.Message; }
        }
        var ordered = finished.OrderBy(x => x.StartedAt).ToArray(); finished.Clear(); foreach (var item in ordered) finished.Enqueue(item);
    }
    public void Start() => timer = new Timer(_ => SampleNow(), null, 1000, 1000);
    public void Alive() => Interlocked.Exchange(ref lastAlive, Stopwatch.GetTimestamp());
    public void World(WorldView value, ConnectionView[]? clients = null)
    {
        Volatile.Write(ref world, value); Interlocked.Exchange(ref lastWorld, Stopwatch.GetTimestamp());
        if (clients != null) Volatile.Write(ref connections, clients);
    }
    public void Connections(ConnectionView[] value) => Volatile.Write(ref connections, value);
    public void Update(double ms, long? timestamp = null)
    {
        var now = timestamp ?? Stopwatch.GetTimestamp();
        if (!double.IsFinite(ms) || ms < 0) return;
        lock (timingGate)
        {
            updates.Add(ms);
            double? interval = lastUpdate != 0 ? (now - lastUpdate) * 1000d / Stopwatch.Frequency : null;
            if (interval.HasValue) intervals.Add(interval.Value);
            var startedAt = bootUtc + (now - boot) * 1000d / Stopwatch.Frequency;
            frames.Enqueue(new(++frameSequence, startedAt, startedAt + ms, ms, interval,
                interval.HasValue ? Math.Max(0, interval.Value - lastUpdateMs) : null));
            var counter = Volatile.Read(ref profileCounter);
            if (counter != null && Volatile.Read(ref counter.Closed) == 0 && now >= counter.Start && now + ms * Stopwatch.Frequency / 1000d <= counter.Deadline)
                Interlocked.Increment(ref counter.Count);
            while (frames.Count > FrameLimit) frames.Dequeue();
            lastUpdate = now;
            lastUpdateMs = ms;
        }
    }
    public void Packet(bool outbound, int player, int type, int bytes)
    {
        if ((uint)player > 255 || (uint)type > 255 || bytes < 3 || Volatile.Read(ref disposed) != 0) return;
        Interlocked.Add(ref (outbound ? ref playerOut[player] : ref playerIn[player]), bytes);
        Interlocked.Increment(ref (outbound ? ref playerOutCount[player] : ref playerInCount[player]));
        Interlocked.Add(ref (outbound ? ref typeOut[type] : ref typeIn[type]), bytes);
        Interlocked.Increment(ref (outbound ? ref typeOutCount[type] : ref typeInCount[type]));
    }
    public void Span(string name, double ms, bool profiling = false)
    {
        if (!double.IsFinite(ms) || ms < 0) return;
        lock (spanGate)
        {
            var map = profiling ? profile : stages;
            if (profiling && (profileStarted == 0 || profileEnded != 0 || Stopwatch.GetTimestamp() >= profileDeadline) || map.Count >= 256 && !map.ContainsKey(name)) return;
            map.TryGetValue(name, out var old);
            map[name] = (old.Calls + 1, old.Total + ms, Math.Max(old.Max, ms));
            if (profiling)
            {
                var key = (profileId!, name);
                if (callbackWindow.Count < 2048 || callbackWindow.ContainsKey(key))
                {
                    callbackWindow.TryGetValue(key, out var current);
                    callbackWindow[key] = (current.Calls + 1, current.Total + ms, Math.Max(current.Max, ms));
                }
            }
            else if (profileStarted != 0 && profileEnded == 0 && Stopwatch.GetTimestamp() < profileDeadline && (profileStages.Count < 256 || profileStages.ContainsKey(name)))
            {
                profileStages.TryGetValue(name, out var current);
                profileStages[name] = (current.Calls + 1, current.Total + ms, Math.Max(current.Max, ms));
            }
        }
    }
    public void ProfileException() => Interlocked.Increment(ref profileExceptions);
    public bool BeginProfile(int seconds)
    {
        lock (spanGate)
        {
            if (profileStarted != 0 && profileEnded == 0) return false;
            profile.Clear(); profileStages.Clear(); profileExceptions = 0; profileCoverage = Array.Empty<string>();
            profileStarted = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); profileSeconds = Math.Clamp(seconds, 5, 120);
            profileUntil = profileStarted + profileSeconds * 1000;
            profileId = Guid.NewGuid().ToString("N"); profileEnded = profileEndStamp = 0;
            profileStamp = Stopwatch.GetTimestamp(); profileDeadline = profileStamp + profileSeconds * Stopwatch.Frequency;
            Volatile.Write(ref profileCounter, new(profileStamp, profileDeadline));
            return true;
        }
    }
    public void EndProfile()
    {
        ProfileView snapshot;
        lock (spanGate)
        {
            if (profileStarted == 0 || profileEnded != 0) return;
            profileEndStamp = Math.Min(Stopwatch.GetTimestamp(), profileDeadline);
            profileEnded = profileStarted + (long)((profileEndStamp - profileStamp) * 1000d / Stopwatch.Frequency);
            if (profileCounter != null) Interlocked.Exchange(ref profileCounter.Closed, 1);
            snapshot = Profile(); completedProfiles.Enqueue(snapshot);
            while (completedProfiles.Count > ProfileLimit) completedProfiles.Dequeue();
        }
        // Finalize after the next sample, so the last partial second of callbacks is included.
        if (profileEvents.Count < ProfileLimit) profileEvents.Enqueue((snapshot, EnvironmentInfo));
        else Interlocked.Increment(ref droppedWrites);
    }
    public void SetProfileCoverage() { lock (spanGate) profileCoverage = Capabilities.ToArray(); }
    private void FinishProfileEvents(IEnumerable<(ProfileView Profile, object? Environment)> ready)
    {
        foreach (var queued in ready)
        {
            var snapshot = queued.Profile;
            var incident = new Incident { StartedAt = snapshot.StartedAt, EndAt = snapshot.EndedAt ?? snapshot.Until,
                Label = "短时性能分析", Trigger = "profile", Complete = true, Profiles = new[] { snapshot }, EnvironmentInfo = queued.Environment,
                Samples = history.Where(s => s.Time >= snapshot.StartedAt && s.Time - s.WindowSeconds * 1000 <= (snapshot.EndedAt ?? snapshot.Until)).ToList(),
                Markers = markers.Where(m => m.Time >= snapshot.StartedAt && m.Time <= (snapshot.EndedAt ?? snapshot.Until)).ToList() };
            lock (timingGate) incident.Frames = frames.Where(f => f.FinishedAt >= snapshot.StartedAt && f.StartedAt <= incident.EndAt).TakeLast(2048).ToArray();
            incident.Findings = Analyze(incident.Samples);
            finished.Enqueue(incident); while (finished.Count > EventLimit) finished.Dequeue();
            if (writes.Count < 8) writes.Enqueue(incident); else droppedWrites++;
        }
    }
    public ProfileView Profile()
    {
        lock (spanGate)
        {
            var stamp = Stopwatch.GetTimestamp();
            var active = profileStarted != 0 && profileEnded == 0 && stamp < profileDeadline;
            var elapsed = profileStarted == 0 ? 0 : Math.Max(0, ((profileEnded != 0 ? profileEndStamp : Math.Min(stamp, profileDeadline)) - profileStamp) / (double)Stopwatch.Frequency);
            return new(active, profileUntil,
                "TShock API 回调与显式上报操作；经过时间，包含嵌套调用，不覆盖任意后台任务与全部方法", ToSpans(profile), profileExceptions)
            {
                Id = profileId, StartedAt = profileStarted,
                EndedAt = profileStarted == 0 || active ? null : profileEnded != 0 ? profileEnded : profileUntil,
                RequestedSeconds = profileSeconds, ElapsedSeconds = elapsed,
                UpdateCount = profileCounter == null ? 0 : Interlocked.Read(ref profileCounter.Count),
                State = profileStarted == 0 ? "never-started" : active ? "running" : elapsed >= profileSeconds ? "completed" : "stopped",
                Stages = ToSpans(profileStages), TimingCoverage = profileCoverage.ToArray()
            };
        }
    }
    private ProfileView[] Profiles()
    {
        lock (spanGate) return completedProfiles.Concat(profileStarted != 0 && profileEnded == 0 ? new[] { Profile() } : Array.Empty<ProfileView>()).ToArray();
    }
    private static SpanView[] ToSpans(Dictionary<string, (long Calls, double Total, double Max)> map) =>
        map.Select(x => new SpanView(x.Key, x.Value.Calls, x.Value.Total, x.Value.Max)).OrderByDescending(x => x.TotalMs).ToArray();
    public Sample[] History(long after = 0) { lock (gate) return history.Where(x => x.Sequence > after).ToArray(); }
    public object Report(int seconds = 120)
    {
        if (seconds is < 5 or > HistoryLimit) throw new ArgumentException("导出范围为 5 至 600 秒");
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); var cutoff = now - seconds * 1000L;
        Sample[] samples; FrameTiming[] raw; ProfileView[] profiles; Marker[] annotations; object? environment;
        string? saveError; long failed, dropped, retainedFrames; string[] coverage;
        lock (gate)
        {
            samples = history.Where(s => s.Time >= cutoff && s.Time <= now).ToArray();
            lock (timingGate) { raw = frames.Where(f => f.FinishedAt >= cutoff && f.StartedAt <= now).ToArray(); retainedFrames = frameSequence; }
            profiles = Profiles().Where(p => p.StartedAt <= now && (p.EndedAt ?? now) >= cutoff).ToArray();
            annotations = markers.Where(m => m.Time >= cutoff && m.Time <= now).ToArray();
            environment = EnvironmentInfo; saveError = storageError; failed = writeFailures; dropped = droppedWrites; coverage = Capabilities.ToArray();
        }
        // Expensive projection and sorting happen outside locks used by game hooks.
        var valid = samples.Where(s => s.State != "idle" && UpdateTimingAvailable).ToArray();
        var duration = valid.Sum(s => s.WindowSeconds); var updatesCount = valid.Sum(s => s.Update.Count);
        double? Q(double percentile)
        {
            if (raw.Length == 0) return null;
            var sorted = raw.Select(f => f.UpdateMs).Order().ToArray();
            return sorted[Math.Clamp((int)Math.Ceiling(sorted.Length * percentile) - 1, 0, sorted.Length - 1)];
        }
        var warnings = new List<string>();
        if (samples.Length == 0) warnings.Add("请求时间范围内没有逐秒采样；不能据此判断服务器正常。");
        if (!UpdateTimingAvailable) warnings.Add("完整更新计时不可用；TPS 和更新耗时不能用于归因。");
        if (profiles.Length == 0) warnings.Add("请求时间范围内没有短时分析；回调与游戏阶段归因不完整。");
        var truncated = retainedFrames > FrameLimit && raw.Length > 0 && raw[0].StartedAt > cutoff;
        if (truncated) warnings.Add("逐帧环形缓冲已截断，逐帧分位数只代表 rawFrames 的实际覆盖范围。");
        if (samples.Zip(samples.Skip(1)).Any(p => p.Second.Sequence != p.First.Sequence + 1 || p.Second.Time - p.First.Time > 2500))
            warnings.Add("逐秒采样存在序号或时间缺口，请检查采样窗口时长及线程池积压。");
        return new
        {
            format = "tsweb-performance-report", schema = 2, exportedAt = now,
            session = boot, timebase = new { bootUtc, stopwatchFrequency = Stopwatch.Frequency, timestamps = "Unix milliseconds UTC; raw frames mapped from monotonic clock anchored at boot" },
            range = new { requestedSeconds = seconds, startedAt = cutoff, endedAt = now,
                firstSampleAt = samples.FirstOrDefault()?.Time, lastSampleAt = samples.LastOrDefault()?.Time,
                firstFrameAt = raw.Length > 0 ? (double?)raw[0].StartedAt : null, lastFrameAt = raw.Length > 0 ? (double?)raw[^1].FinishedAt : null,
                sampleCount = samples.Length, frameCount = raw.Length, frameLimit = FrameLimit, framesTruncated = truncated },
            environment, collector = new { updateTimingAvailable = UpdateTimingAvailable, capabilities = coverage,
                sampleIntervalMs = 1000, historyLimit = HistoryLimit, profileLimit = ProfileLimit, storageError = saveError, writeFailures = failed, droppedWrites = dropped },
            summary = new { activeWindowSeconds = duration, updateCount = updatesCount,
                weightedTps = duration > 0 ? (double?)(updatesCount / duration) : null,
                meanUpdateMs = updatesCount > 0 ? (double?)(valid.Sum(s => s.Update.TotalMs) / updatesCount) : null,
                overBudgetUpdates = valid.Sum(s => s.Update.OverBudget), excessMs = valid.Sum(s => s.Update.ExcessMs),
                gcPauseMs = samples.Sum(s => s.GcPauseMs), rawFrameP50Ms = Q(.5), rawFrameP95Ms = Q(.95), rawFrameP99Ms = Q(.99) },
            samples = samples.Select(AnonymousSample).ToArray(), rawFrames = raw, profiles, markers = annotations, warnings,
            definitions = new Dictionary<string, string>
            {
                ["time"] = "Unix 毫秒 UTC；每秒采样 time 是窗口结束时间，开始时间为 time-windowSeconds*1000。",
                ["tps"] = "该实际采样窗口内完成的 Main.Update 次数 / windowSeconds；空服休眠单独标记。",
                ["rawFrames.updateMs"] = "完整 Main.Update 的经过时间，含等待；不是 CPU 时间。",
                ["rawFrames.intervalMs"] = "本次与上次 Main.Update 开始时刻的单调时钟差；首帧为 null。",
                ["rawFrames.outsidePreviousUpdateMs"] = "intervalMs 减去上一次 updateMs，包含正常帧率等待、调度及计时收尾；不等于异常阻塞时间。",
                ["quantiles"] = "samples 中分位数各自只代表该秒窗口（最多保留 4096 个更新耗时）；summary 的 rawFrame 分位数来自导出的实际逐帧数据，不能平均逐秒分位数。",
                ["profiles"] = "按 id 关联样本 profileId；startedAt/endedAt 为边界，elapsedSeconds 为单调时钟采集时长。rows 含 calls/totalMs/meanMs/maxMs；嵌套回调不可求和当作主线程或 CPU 占比。",
                ["samples.callbacks"] = "该秒实际采集到的 TShock 回调累计，每行 profileId 关联分析会话；连续分析跨同一秒时 sample.profileId 为 null。可能只覆盖窗口的一部分；为空不代表回调耗时为零。最多 2048 个会话/回调组合，完整累计以 profiles.rows 为准。",
                ["cpu"] = "cpuOneCorePercent 以单逻辑核满载为 100%，cpuMachinePercent 再除以逻辑核数；均为整个进程。",
                ["network"] = "字节与包数是窗口累计，不是每秒速率；除以 windowSeconds。出站按目标连接计数，不含 TCP/IP 与重传。",
                ["collectorMs"] = "采样组装经过时间，不含后续 TCP 查询、文件写入及导出序列化。",
                ["privacy"] = "玩家名替换为槽位标签，不导出 IP、令牌、配置全文或聊天正文；事件标记是管理员输入，分享前请检查。",
                ["coverage"] = "不是全方法采样器；未注册 TShock API 的第三方钩子、后台任务、原生调用和系统调度可能无法直接归属。"
            }
        };
    }
    private static Sample AnonymousSample(Sample s) => s with
    {
        World = s.World with { Players = Array.Empty<string>() },
        Players = s.Players.Select(p => p with { Name = "玩家#" + p.Id }).ToArray(),
        Connections = s.Connections.Select(c => c with { Name = "玩家#" + c.Id }).ToArray()
    };
    public object Status()
    {
        lock (gate) return new { schema = 1, session = boot, latest = history.LastOrDefault(),
            sampleIntervalMs = 1000, sampleAgeMs = Math.Max(0,(Stopwatch.GetTimestamp()-lastSample)*1000d/Stopwatch.Frequency),
            historySeconds = HistoryLimit, options, updateTimingAvailable = UpdateTimingAvailable,
            capabilities = Capabilities, totalInBytes = totalIn, totalOutBytes = totalOut,
            storageError, writeFailures, droppedWrites, pending = pending?.Id, profile = Profile(),
            networkScope = "入站为交付解析的游戏包；出站为每个目标连接的发送尝试，含游戏包头，不含 TCP/IP 开销、重传及确认", retention = $"最多 120 条事件、64 MiB；每条前 {options.BeforeSeconds} 秒、后 {options.AfterSeconds} 秒" };
    }
    public object[] Events()
    {
        lock (gate) return finished.Concat(pending is null ? Array.Empty<Incident>() : new[] { pending }).Reverse()
            .Select(x => (object)new { x.Id, x.StartedAt, x.EndAt, x.Trigger, x.Label, x.Complete, count = x.Samples.Count, x.Findings }).ToArray();
    }
    public Incident Event(string id)
    {
        if (id.Length != 32 || id.Any(c => !Uri.IsHexDigit(c))) throw new ArgumentException("记录编号无效");
        lock (gate)
        {
            var item = finished.FirstOrDefault(x => x.Id == id) ?? (pending?.Id == id ? pending : null) ?? throw new KeyNotFoundException("记录不存在或已过期");
            return new Incident { Id = item.Id, StartedAt = item.StartedAt, EndAt = item.EndAt, Trigger = item.Trigger,
                Label = item.Label, Complete = item.Complete, Samples = item.Samples.ToList(), Markers = item.Markers.ToList(), Findings = item.Findings.ToArray(),
                Profiles = item.Profiles.ToArray(), Frames = item.Frames.ToArray(), EnvironmentInfo = item.EnvironmentInfo };
        }
    }
    public string Capture(string label, long? timestamp = null, string trigger = "manual")
    {
        if (string.IsNullOrWhiteSpace(label) || label.Length > 160) throw new ArgumentException("标题请填写 1 至 160 个字符");
        var now = timestamp ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        lock (gate)
        {
            if (pending != null) return pending.Id;
            pending = new() { StartedAt = now, EndAt = now + options.AfterSeconds * 1000, Trigger = trigger, Label = label[..Math.Min(label.Length, 160)],
                Samples = history.Where(s => s.Time >= now - options.BeforeSeconds * 1000).ToList(), Markers = markers.Where(m => m.Time >= now - options.BeforeSeconds * 1000).ToList(), EnvironmentInfo = EnvironmentInfo };
            lastTrigger = now; return pending.Id;
        }
    }
    public void Mark(string text)
    {
        if (string.IsNullOrWhiteSpace(text) || text.Length > 160) throw new ArgumentException("标记请填写 1 至 160 个字符");
        lock (gate)
        {
            var marker = new Marker(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), text);
            markers.Enqueue(marker); while (markers.Count > 128) markers.Dequeue();
            if (pending?.Markers.Count < 128) pending.Markers.Add(marker);
        }
    }
    public void SampleNow(long? timestamp = null, double? windowOverride = null)
    {
        if (Volatile.Read(ref disposed) != 0 || Interlocked.Exchange(ref sampling, 1) != 0) return;
        var start = Stopwatch.GetTimestamp();
        try
        {
            var now = timestamp ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var seconds = windowOverride ?? (start - lastSample) / (double)Stopwatch.Frequency;
            if (seconds <= 0) return;
            lastSample = start;
            var w = Volatile.Read(ref world);
            var players = Drain(playerIn, playerOut, playerInCount, playerOutCount, i => i < w.Players.Length ? w.Players[i] : "");
            var types = Drain(typeIn, typeOut, typeInCount, typeOutCount, packetName);
            var total = new Traffic(-1, "全部", players.Sum(x => x.InBytes), players.Sum(x => x.OutBytes), players.Sum(x => x.InPackets), players.Sum(x => x.OutPackets));
            var alloc = GC.GetTotalAllocatedBytes(false); var pause = GC.GetTotalPauseDuration().Ticks;
            var collections = Enumerable.Range(0, 3).Select(GC.CollectionCount).ToArray();
            var deltaGc = collections.Select((n, i) => n - lastGc[i]).ToArray(); lastGc = collections;
            double? cpu = null; long workingSet = 0;
            try { process.Refresh(); var value = process.TotalProcessorTime.TotalMilliseconds; cpu = Math.Max(0, (value - lastCpu) / (seconds * 10)); lastCpu = value; workingSet = process.WorkingSet64; }
            catch (Exception e) { storageError = "进程指标不可用：" + e.Message; }
            Quantiles update, interval;
            lock (timingGate) { update = updates.Drain(); interval = intervals.Drain(); }
            SpanView[] stageRows, callbackRows; string? sampleProfile;
            var readyProfiles = new List<(ProfileView Profile, object? Environment)>();
            lock (spanGate)
            {
                stageRows = ToSpans(stages); stages.Clear();
                callbackRows = callbackWindow.Select(x => new SpanView(x.Key.Name, x.Value.Calls, x.Value.Total, x.Value.Max) { ProfileId = x.Key.ProfileId }).OrderByDescending(x => x.TotalMs).ToArray();
                callbackWindow.Clear();
                var ids = callbackRows.Select(x => x.ProfileId).Distinct().ToArray();
                sampleProfile = ids.Length == 1 ? ids[0] : ids.Length == 0 && profileStarted != 0 && profileEnded == 0 ? profileId : null;
                // Only finalize sessions whose final callback window has already been drained.
                // A session ending after this lock belongs to the next sample.
                while (profileEvents.TryDequeue(out var ready)) readyProfiles.Add(ready);
            }
            lock (gate)
            {
                var age = Math.Max(0, (start - Interlocked.Read(ref lastAlive)) * 1000d / Stopwatch.Frequency);
                var worldAge = Math.Max(0, (start - Interlocked.Read(ref lastWorld)) * 1000d / Stopwatch.Frequency);
                // Never infer healthy idle from a stale world snapshot.
                var state = age > options.MainThreadTimeoutMs ? "unresponsive" : w.Online == 0 && worldAge < options.MainThreadTimeoutMs ? "idle" : "running";
                var sample = new Sample(++sequence, now, seconds, state, update.Count / seconds, update, interval,
                    cpu, cpu / Environment.ProcessorCount, workingSet, GC.GetTotalMemory(false), Math.Max(0, alloc - lastAllocated) / seconds,
                    deltaGc, Math.Max(0, pause - lastPause) / (double)TimeSpan.TicksPerMillisecond, ThreadPool.PendingWorkItemCount > int.MaxValue ? int.MaxValue : (int)ThreadPool.PendingWorkItemCount,
                    age, worldAge, w, total, players.OrderByDescending(x => x.OutBytes + x.InBytes).ToArray(),
                    types.OrderByDescending(x => x.OutBytes + x.InBytes).ToArray(), Volatile.Read(ref connections), stageRows,
                    (Stopwatch.GetTimestamp() - start) * 1000d / Stopwatch.Frequency) { ProfileId = sampleProfile, Callbacks = callbackRows };
                totalIn += total.InBytes; totalOut += total.OutBytes;
                history.Enqueue(sample); while (history.Count > HistoryLimit) history.Dequeue();
                FinishProfileEvents(readyProfiles);
                if (pending != null && pending.Samples.LastOrDefault()?.Sequence != sample.Sequence) pending.Samples.Add(sample);
                if (pending != null && now >= pending.EndAt) FinishPending();
                var outboundRate = total.OutBytes / seconds;
                var networkSpike = outboundRate > options.OutboundSpikeBytesPerSecond && outboundRate > Math.Max(1, outboundBaseline) * 3 || (total.InPackets + total.OutPackets) / seconds > options.PacketSpikePerSecond;
                if (pending == null && now - lastTrigger >= options.AutoCooldownSeconds * 1000 && (state == "unresponsive" || update.Max >= options.LongUpdateMs || w.Online > 0 && update.Count / seconds < options.LowTps && update.Count > 0 || networkSpike))
                    Capture(state == "unresponsive" ? "主线程长时间未响应" : networkSpike ? "网络流量或包速率突增" : "更新耗时或频率异常", now, "automatic");
                outboundBaseline = outboundBaseline == 0 ? outboundRate : outboundBaseline * .9 + outboundRate * .1;
                if (pending != null && sequence % 5 == 0 && writes.Count < 8) writes.Enqueue(Event(pending.Id));
                if (profileStarted != 0 && profileEnded == 0 && Stopwatch.GetTimestamp() >= profileDeadline) StopProfile?.Invoke();
            }
            lastAllocated = alloc; lastPause = pause;
            RefreshConnections?.Invoke();
            Flush();
        }
        catch (Exception e) { storageError = "采集失败：" + e.Message; }
        finally { Volatile.Write(ref sampling, 0); }
    }
    private static Traffic[] Drain(long[] input, long[] output, long[] inCount, long[] outCount, Func<int, string> name)
    {
        var list = new List<Traffic>();
        for (int i = 0; i < 256; i++)
        {
            var ib = Interlocked.Exchange(ref input[i], 0); var ob = Interlocked.Exchange(ref output[i], 0);
            var ip = Interlocked.Exchange(ref inCount[i], 0); var op = Interlocked.Exchange(ref outCount[i], 0);
            if (ib != 0 || ob != 0 || ip != 0 || op != 0) list.Add(new(i, name(i), ib, ob, ip, op));
        }
        return list.ToArray();
    }
    private void FinishPending()
    {
        if (pending == null) return;
        pending.Profiles = Profiles().Where(p => p.StartedAt <= pending.EndAt && (p.EndedAt ?? long.MaxValue) >= pending.StartedAt - options.BeforeSeconds * 1000L).ToArray();
        lock (timingGate) pending.Frames = frames.Where(f => f.FinishedAt >= pending.StartedAt - options.BeforeSeconds * 1000L && f.StartedAt <= pending.EndAt).TakeLast(2048).ToArray();
        pending.Complete = true; pending.Findings = Analyze(pending.Samples);
        finished.Enqueue(pending); while (finished.Count > EventLimit) finished.Dequeue();
        if (writes.Count < 8) writes.Enqueue(pending); else droppedWrites++;
        pending = null;
    }
    public static string[] Analyze(IEnumerable<Sample> source)
    {
        var samples = source.ToArray(); var reasons = new List<string>();
        if (samples.Any(s => s.State == "unresponsive")) reasons.Add("记录到主线程长时间未响应；需结合更新、GC 与系统调度继续核查。");
        if (samples.Any(s => s.GcPauseMs > 50)) reasons.Add("窗口内存在较长 GC 暂停，与卡顿同时出现不代表已确认因果。");
        if (samples.Any(s => s.CpuOneCorePercent > 90 && s.Update.Max > 50)) reasons.Add("高 CPU 与长更新同时出现，建议短时采集插件回调耗时。");
        if (samples.Any(s => s.ThreadPoolQueue > 100)) reasons.Add("记录到线程池任务积压，建议核查后台任务及阻塞操作。");
        if (reasons.Count == 0) reasons.Add("当前指标不足以确认原因；可结合事件标记与短时分析继续调查。");
        return reasons.ToArray();
    }
    private void Flush()
    {
        var changed = false;
        while (writes.TryDequeue(out var item))
        {
            changed = true;
            var path = Path.Combine(directory, item.Id + ".json"); var temp = path + ".tmp";
            try
            {
                var json = JsonSerializer.Serialize(item, Json);
                if (System.Text.Encoding.UTF8.GetByteCount(json) > 4 * 1024 * 1024) throw new IOException("事件超过 4 MiB 上限");
                File.WriteAllText(temp, json); File.Move(temp, path, true);
            }
            catch (Exception e) { Interlocked.Increment(ref writeFailures); storageError = "事件保存失败：" + e.Message; try { File.Delete(temp); } catch { } }
        }
        if (!changed && sequence % 60 != 0) return;
        try
        {
            var files = new DirectoryInfo(directory).GetFiles("*.json").OrderByDescending(x => x.LastWriteTimeUtc).ToArray();
            long size = 0; var removed = new HashSet<string>();
            for (var i = 0; i < files.Length; i++) { size += files[i].Length; if (i >= EventLimit || size > 64 * 1024 * 1024) { files[i].Delete(); removed.Add(Path.GetFileNameWithoutExtension(files[i].Name)); } }
            if (removed.Count != 0) lock (gate) { var retained = finished.Where(x => !removed.Contains(x.Id)).ToArray(); finished.Clear(); foreach (var item in retained) finished.Enqueue(item); }
        }
        catch (Exception e) { storageError = "记录清理失败：" + e.Message; }
    }
    public void Dispose()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        if (timer != null) { using var done = new ManualResetEvent(false); timer.Dispose(done); done.WaitOne(); }
        SpinWait.SpinUntil(() => Volatile.Read(ref sampling) == 0);
        lock (gate)
        {
            StopProfile?.Invoke();
            var ready = new List<(ProfileView Profile, object? Environment)>();
            while (profileEvents.TryDequeue(out var item)) ready.Add(item);
            FinishProfileEvents(ready);
            if (pending != null) { pending.EndAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); FinishPending(); }
        }
        Flush(); process.Dispose();
    }
}
