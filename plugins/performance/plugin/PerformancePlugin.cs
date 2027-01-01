using System.Collections.Concurrent;
using System.Diagnostics;
using System.Reflection;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebPerformance;

[ApiVersion(2, 1)]
public sealed class PerformancePlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "TsWebPerformance";
    public override string Author => "TSWeb";
    public override string Description => "服务端性能、网络与卡顿诊断";
    public override Version Version => new(1, 1, 1);
    private Recorder? recorder;
    private TimingHooks? timing;
    private TimingHooks? deepTiming;
    private CallbackProfiler? profiler;
    private NetworkCapture? network;
    private LifecycleHooks? lifecycle;
    private readonly HashSet<RestCommand> routes = new();
    private readonly ConcurrentQueue<Work> work = new();
    private (int Id, string Name, object? Socket)[] clients = Array.Empty<(int, string, object?)>();
    private int gameThread, stopping, stopQueued;
    private long lastWorld;
    private sealed record Work(long Started, Func<object> Action, TaskCompletionSource<object> Completion);
    public override void Initialize()
    {
        try
        {
            gameThread = Environment.CurrentManagedThreadId;
            var root = Path.Combine(TShock.SavePath, "tsweb", "performance");
            recorder = new(Path.Combine(root, "events"), i => ((PacketTypes)i).ToString(), RecorderOptions.Load(Path.Combine(root,"settings.json")));
            recorder.EnvironmentInfo = EnvironmentSnapshot();
            profiler = new(recorder);
            network = new(recorder);
            timing = new(recorder);
            lifecycle = new(recorder);
            RefreshCoverage();
            recorder.RefreshConnections = () => {
                var snapshot = Volatile.Read(ref clients);
                recorder?.Connections(snapshot.Select(c => TcpMetrics.Read(c.Id, c.Name, c.Socket)).ToArray());
            };
            recorder.StopProfile = () => {
                if (Interlocked.Exchange(ref stopQueued, 1) == 0)
                    work.Enqueue(new(0, () => { try { StopDeep(); return new { ok = true }; } finally { Volatile.Write(ref stopQueued, 0); } }, new(TaskCreationOptions.RunContinuationsAsynchronously)));
            };
            ServerApi.Hooks.GameUpdate.Register(this, Update, int.MaxValue);
            Main.OnTickForThirdPartySoftwareOnly += Tick;
            ServerApi.Hooks.ServerJoin.Register(this, Join);
            ServerApi.Hooks.ServerLeave.Register(this, Leave);
            OTAPI.Hooks.MessageBuffer.GetData += Incoming;
            OTAPI.Hooks.NetMessage.SendBytes += Outgoing;
            foreach (var endpoint in new[] { "status", "history", "events", "event", "probe", "capture", "marker", "profile", "report" })
            {
                var action = endpoint;
                var route = new SecureRestCommand("/data/performance/" + action, args => Handle(action, args),
                    action is "capture" or "marker" or "profile" ? "tsweb.performance.capture" : "tsweb.performance.read");
                TShock.RestApi.Register(route); routes.Add(route);
            }
            Tick(); recorder.Start();
        }
        catch { Dispose(); throw; }
    }
    private void Join(JoinEventArgs e) => recorder?.Mark("玩家连接，槽位 " + e.Who);
    private void Leave(LeaveEventArgs e) => recorder?.Mark("玩家断开，槽位 " + e.Who);
    private void Update(EventArgs e) => Tick();
    private void Tick()
    {
        if (Volatile.Read(ref stopping) != 0 || recorder == null) return;
        gameThread = Environment.CurrentManagedThreadId; recorder.Alive();
        for (int i = 0; i < 16 && work.TryDequeue(out var item); i++)
        {
            if (item.Completion.Task.IsCompleted) continue;
            var queueMs = item.Started == 0 ? 0 : (Stopwatch.GetTimestamp() - item.Started) * 1000d / Stopwatch.Frequency;
            if (queueMs > 3000) { item.Completion.TrySetException(new TimeoutException("主线程排队超时")); continue; }
            try { item.Completion.TrySetResult(new { queueMs, result = item.Action() }); }
            catch (Exception e) { item.Completion.TrySetException(e); }
        }
        var now = Stopwatch.GetTimestamp();
        if (lastWorld != 0 && now - lastWorld < Stopwatch.Frequency) return;
        lastWorld = now;
        var names = new string[256]; var sockets = new List<(int, string, object?)>();
        int online = 0;
        for (int i = 0; i < Math.Min(TShock.Players.Length, 256); i++)
        {
            var player = TShock.Players[i];
            if (player == null || !player.Active) continue;
            online++; names[i] = player.Name;
            sockets.Add((i, player.Name, i < Netplay.Clients.Length ? Netplay.Clients[i]?.Socket : null));
        }
        recorder.World(new(online, Main.npc.Count(n => n?.active == true), Main.projectile.Count(p => p?.active == true),
            Main.item.Count(i => i?.active == true), Main.worldID.ToString(), names));
        Volatile.Write(ref clients, sockets.ToArray());
    }
    private void Incoming(object? sender, OTAPI.Hooks.MessageBuffer.GetDataEventArgs e)
    {
        network?.Incoming(e.Instance?.readBuffer, e.Start, e.Length, e.Instance?.whoAmI ?? -1);
    }
    private void Outgoing(object? sender, OTAPI.Hooks.NetMessage.SendBytesEventArgs e)
    {
        network?.Outgoing(e.Data, e.Offset, e.Size, e.RemoteClient);
    }
    private object OnGameThread(Func<object> action)
    {
        if (gameThread == Environment.CurrentManagedThreadId) return new { queueMs = 0, result = action() };
        if (work.Count >= 16) throw new InvalidOperationException("诊断请求较多，请稍后重试");
        var completion = new TaskCompletionSource<object>(TaskCreationOptions.RunContinuationsAsynchronously);
        work.Enqueue(new(Stopwatch.GetTimestamp(), action, completion));
        if (!completion.Task.Wait(3000)) { completion.TrySetCanceled(); throw new TimeoutException("游戏主线程未在 3 秒内响应"); }
        return completion.Task.GetAwaiter().GetResult();
    }
    private object Handle(string action, RestRequestArgs args)
    {
        try
        {
            var r = recorder ?? throw new InvalidOperationException("性能诊断已停止");
            var write = action is "capture" or "marker" or "profile";
            if (write && args.Request.Method != "POST") return new { status = "405", error = "此操作需要 POST" };
            var form = write ? RequestParameters.Read(args.Request.Body) : new Dictionary<string, string>();
            string P(string key, string fallback = "") => form.GetValueOrDefault(key) ?? args.Parameters[key] ?? fallback;
            long N(string key) => long.TryParse(P(key), out var n) && n >= 0 ? n : 0;
            int ProfileSeconds() => int.TryParse(P("seconds", "30"), out var n) && n is >= 5 and <= 120 ? n : throw new ArgumentException("采集时间为 5 至 120 秒");
            object result = action switch
            {
                "status" => r.Status(),
                "history" => new { samples = r.History(N("after")) },
                "report" => r.Report(int.TryParse(P("seconds", "120"), out var range) ? range : throw new ArgumentException("导出范围为 5 至 600 秒")),
                "events" => new { events = r.Events() },
                "event" => r.Event(P("id")),
                "probe" => OnGameThread(() => new { alive = true }),
                "capture" => new { id = r.Capture(P("label", "手动采集")) },
                "marker" => Mark(r, P("text")),
                "profile" => OnGameThread(() => { if (P("stop") == "true") StopDeep(); else { r.EnvironmentInfo = EnvironmentSnapshot(); profiler!.Start(ProfileSeconds()); deepTiming?.Dispose(); deepTiming = new(r, true); RefreshCoverage(); r.SetProfileCoverage(); } return r.Profile(); }),
                _ => throw new KeyNotFoundException()
            };
            return JToken.Parse(System.Text.Json.JsonSerializer.Serialize(result, Recorder.Json));
        }
        catch (Exception e)
        {
            e = e is AggregateException { InnerException: { } inner } ? inner : e;
            return new { status = e is ArgumentException ? "400" : e is KeyNotFoundException ? "404" : e is TimeoutException ? "504" : "409", error = e.Message };
        }
    }
    private static object Mark(Recorder recorder, string text) { recorder.Mark(text); return new { ok = true }; }
    private static object EnvironmentSnapshot()
    {
        var plugins = new List<object>(); string? inventoryError = null;
        try
        {
            var type = typeof(ServerApi); var flags = BindingFlags.Public | BindingFlags.Static;
            var containers = (type.GetProperty("Plugins", flags)?.GetValue(null) ?? type.GetField("Plugins", flags)?.GetValue(null)) as System.Collections.IEnumerable;
            if (containers == null) inventoryError = "当前 API 不提供已加载插件清单";
            else foreach (var container in containers)
            {
                if (container?.GetType().GetProperty("Plugin")?.GetValue(container) is TerrariaPlugin plugin)
                    plugins.Add(new { name = plugin.Name, version = plugin.Version.ToString(), assemblyVersion = plugin.GetType().Assembly.GetName().Version?.ToString() });
            }
        }
        catch (Exception e) { inventoryError = e.GetType().Name; }
        return new { pluginVersion = "1.1.1", capturedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            gameRelease = Main.curRelease, runtime = System.Runtime.InteropServices.RuntimeInformation.FrameworkDescription,
            os = System.Runtime.InteropServices.RuntimeInformation.OSDescription,
            architecture = System.Runtime.InteropServices.RuntimeInformation.ProcessArchitecture.ToString(),
            logicalProcessors = Environment.ProcessorCount, serverGc = System.Runtime.GCSettings.IsServerGC,
            gcLatencyMode = System.Runtime.GCSettings.LatencyMode.ToString(), plugins, inventoryError };
    }
    private void RefreshCoverage()
    {
        if (recorder == null) return;
        recorder.Capabilities = (timing?.Coverage ?? new()).Concat(lifecycle?.Coverage ?? new()).Concat(deepTiming?.Coverage ?? new())
            .Concat((timing?.Failures ?? new()).Concat(lifecycle?.Failures ?? new()).Concat(deepTiming?.Failures ?? new()).Select(x => "不可用：" + x)).ToArray();
    }
    private void StopDeep() { deepTiming?.Dispose(); deepTiming = null; profiler?.Dispose(); RefreshCoverage(); }
    protected override void Dispose(bool disposing)
    {
        if (disposing && Interlocked.Exchange(ref stopping, 1) == 0)
        {
            OTAPI.Hooks.MessageBuffer.GetData -= Incoming; OTAPI.Hooks.NetMessage.SendBytes -= Outgoing;
            Main.OnTickForThirdPartySoftwareOnly -= Tick;
            ServerApi.Hooks.GameUpdate.Deregister(this, Update); ServerApi.Hooks.ServerJoin.Deregister(this, Join); ServerApi.Hooks.ServerLeave.Deregister(this, Leave);
            while (work.TryDequeue(out var item)) item.Completion.TrySetCanceled();
            lifecycle?.Dispose(); lifecycle = null; timing?.Dispose(); timing = null; StopDeep(); profiler = null;
            if (recorder != null) recorder.StopProfile = null;
            recorder?.Dispose(); recorder = null; network = null; clients = Array.Empty<(int, string, object?)>();
            var field = typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic);
            if (field?.GetValue(TShock.RestApi) is List<RestCommand> list) list.RemoveAll(routes.Contains);
            routes.Clear();
        }
        base.Dispose(disposing);
    }
}
