using System.Collections.Concurrent;
using System.Reflection;
using Newtonsoft.Json;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebBossLimit;

[ApiVersion(2, 1)]
public sealed class BossLimitPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "BossLimit";
    public override string Author => "TSWeb";
    public override string Description => "Boss 召唤策略、时间解锁、死亡幽灵与晚入补偿";
    public override Version Version => new(1, 0, 2);
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private readonly ConcurrentQueue<Work> pending = new();
    private volatile bool stopping;
    private bool initialized;
    private sealed class Work(Func<object> execute)
    {
        public readonly Func<object> Execute = execute;
        public readonly TaskCompletionSource<object> Completion = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public int State;
    }

    public override void Initialize()
    {
        if (initialized) return;
        if (ServerApi.Plugins.Any(p => HasLegacyBossModule(p.Plugin.GetType())))
            throw new InvalidOperationException("旧版 TSWeb 已包含 Boss 限制，请先卸载旧版主插件，避免重复拦截");
        stopping = false;
        try
        {
            BossConfigManager.LoadConfig();
            BossLimit.Initialize();
            BossLimit.InitQuit(this);
            BossGhostMode.Initialize(this);
            BossTimeLock.Initialize(this);
            ServerApi.Hooks.GameUpdate.Register(this, Drain);
            // 1.4.5 无玩家在线时跳过 GameUpdate，REST 队列仍需在游戏线程处理。
            Main.OnTickForThirdPartySoftwareOnly += DrainIdle;
            Route("config", _ => BossConfigManager.Snapshot());
            Route("config/set", BossConfigManager.SetConfigJson);
            Route("status", a => new
            {
                status = "200", sscEnabled = TShock.ServerSideCharacterConfig.Settings.Enabled,
                battle = BossLimitQuit.GetStatusJson(a), scheduleStatus = BossTimeLock.GetScheduleStatus(),
            });
            Route("release", a =>
            {
                var player = a.Parameters["player"];
                if (string.IsNullOrWhiteSpace(player)) throw new ArgumentException("缺少玩家名称");
                if (!BossGhostMode.ReleasePlayer(player)) return new RestObject("409") { { "error", "该玩家已不在幽灵状态，请刷新列表" } };
                return new RestObject("200") { { "message", "已解除幽灵状态" } };
            });
            initialized = true;
        }
        catch { Cleanup(); throw; }
    }

    // 新版 AntiCheat 仍使用旧入口类名，只在同一程序集确实包含 Boss 模块时冲突。
    private static bool HasLegacyBossModule(Type pluginType) =>
        pluginType.FullName == "TShockData.TShockData" &&
        pluginType.Assembly.GetType("TShockData.BossLimit", false) != null;

    private void Route(string path, Func<RestRequestArgs, object> handler)
    {
        var route = new SecureRestCommand("/data/boss-limit/" + path, args => Dispatch(() => handler(args)), "tsweb.boss-limit.manage");
        TShock.RestApi.Register(route);
        routes.Add(route);
    }

    private object Dispatch(Func<object> handler)
    {
        if (stopping || pending.Count >= 64) return new RestObject("503") { { "error", "Boss 限制暂时不可用，请稍后重试" } };
        var work = new Work(handler);
        pending.Enqueue(work);
        if (stopping) work.Completion.TrySetResult(new RestObject("503") { { "error", "Boss 限制正在卸载" } });
        if (!work.Completion.Task.Wait(TimeSpan.FromSeconds(8)))
        {
            Interlocked.CompareExchange(ref work.State, 2, 0);
            return new RestObject("503") { { "error", "等待游戏服处理超时，请刷新核对结果" } };
        }
        return work.Completion.Task.Result;
    }

    private void Drain(EventArgs args)
    {
        while (pending.TryDequeue(out var work))
        {
            if (Interlocked.CompareExchange(ref work.State, 1, 0) != 0) continue;
            try { work.Completion.TrySetResult(work.Execute()); }
            catch (Exception ex)
            {
                var status = ex is ArgumentException or JsonException or OverflowException ? "400" : "500";
                work.Completion.TrySetResult(new RestObject(status) { { "error", ex.Message } });
            }
        }
    }

    private void DrainIdle() => Drain(EventArgs.Empty);

    private void Cleanup()
    {
        stopping = true;
        while (pending.TryDequeue(out var work))
        {
            Interlocked.Exchange(ref work.State, 2);
            work.Completion.TrySetResult(new RestObject("503") { { "error", "Boss 限制正在卸载" } });
        }
        ServerApi.Hooks.GameUpdate.Deregister(this, Drain);
        Main.OnTickForThirdPartySoftwareOnly -= DrainIdle;
        BossGhostMode.Dispose();
        BossTimeLock.Dispose();
        BossLimit.Dispose();
        var field = typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic);
        if (field?.GetValue(TShock.RestApi) is List<RestCommand> commands) commands.RemoveAll(routes.Contains);
        routes.Clear();
        initialized = false;
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) Cleanup();
        base.Dispose(disposing);
    }
}
