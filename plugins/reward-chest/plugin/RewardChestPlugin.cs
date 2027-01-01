using System.Collections.Concurrent;
using System.Reflection;
using MonoMod.RuntimeDetour;
using Newtonsoft.Json;
using Rests;
using Terraria;
using Terraria.GameContent;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebRewardChest;

[ApiVersion(2, 1)]
public sealed partial class RewardChestPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "RewardChest";
    public override string Author => "TSWeb";
    public override string Description => "按账号独立领取的奖励箱";
    public override Version Version => new(1, 1, 1);
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private readonly ConcurrentQueue<Work> pending = new();
    private volatile bool stopping;
    private Hook? stackHook, craftHook;

    private sealed class Work(Func<object> execute)
    {
        public readonly Func<object> Execute = execute;
        public readonly TaskCompletionSource<object> Completion = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public int State;
    }

    public override void Initialize()
    {
        if (ServerApi.Plugins.Any(p => p.Plugin.Name == "CaiRewardChest"))
            throw new InvalidOperationException("请先停用 CaiRewardChest，以免重复发奖");
        try
        {
            store = new(Path.Combine(TShock.SavePath, "TSWeb", "reward-chest", "rewards.sqlite"));
            if (!Main.gameMenu) EnsureWorld();
            stackHook = new Hook(typeof(QuickStacking).GetMethod("Transfer")!, Transfer);
            craftHook = new Hook(typeof(CraftingRequests).GetMethod("HandleRequest",
                [typeof(int), typeof(List<Recipe.RequiredItemEntry>), typeof(List<Chest>)])!, Craft);
            GetDataHandlers.ChestOpen.Register(Open, HandlerPriority.Lowest);
            OTAPI.Hooks.Chest.QuickStack += QuickStack;
            ServerApi.Hooks.NetGetData.Register(this, Guard, int.MaxValue);
            ServerApi.Hooks.GameUpdate.Register(this, Drain);
            Main.OnTickForThirdPartySoftwareOnly += DrainIdle;
            Route("list", _ => Dispatch(() => Catalog(null)));
            Route("change", ChangeRequest);
        }
        catch { Cleanup(); throw; }
    }

    private void Route(string path, Func<RestRequestArgs, object> handler)
    {
        var route = new SecureRestCommand("/data/reward-chest/" + path,
            args => handler(args), "tsweb.reward-chest.manage");
        TShock.RestApi.Register(route);
        routes.Add(route);
    }

    private object ChangeRequest(RestRequestArgs args)
    {
        if (args.Request.Method != "POST") return new RestObject("405") { { "error", "请使用 POST" } };
        var body = args.Request.Body;
        if (body.CanSeek) body.Position = 0;
        using var reader = new StreamReader(body, leaveOpen: true);
        var buffer = new char[8193];
        var length = reader.ReadBlock(buffer, 0, buffer.Length);
        if (length > 8192) return new RestObject("400") { { "error", "请求过大" } };
        return Dispatch(() => Catalog(JsonConvert.DeserializeObject<Change>(new string(buffer, 0, length))
            ?? throw new ArgumentException("缺少操作参数")));
    }

    private object Dispatch(Func<object> handler)
    {
        if (stopping || pending.Count >= 64) return new RestObject("503") { { "error", "奖励箱暂时不可用，请稍后重试" } };
        var work = new Work(handler);
        pending.Enqueue(work);
        if (stopping) work.Completion.TrySetResult(new RestObject("503") { { "error", "奖励箱正在卸载" } });
        if (!work.Completion.Task.Wait(TimeSpan.FromSeconds(8)))
        {
            Interlocked.CompareExchange(ref work.State, 2, 0);
            return new RestObject("503") { { "error", "等待游戏服处理超时，请刷新核对结果" } };
        }
        return work.Completion.Task.Result;
    }

    private void Drain(EventArgs args)
    {
        if (pending.TryDequeue(out var work))
        {
            if (Interlocked.CompareExchange(ref work.State, 1, 0) != 0) return;
            try { work.Completion.TrySetResult(work.Execute()); }
            catch (Exception ex)
            {
                var status = ex is ArgumentException or JsonException or OverflowException ? "400" : "500";
                if (status == "500") TShock.Log.ConsoleError("[RewardChest] " + ex);
                work.Completion.TrySetResult(new RestObject(status) { { "error", status == "500" ? "操作失败，请查看游戏服日志" : ex.Message } });
            }
        }
    }

    private void DrainIdle() => Drain(EventArgs.Empty);


    private void Cleanup()
    {
        if (stopping) return;
        stopping = true;
        while (pending.TryDequeue(out var work))
            work.Completion.TrySetResult(new RestObject("503") { { "error", "奖励箱正在卸载" } });
        ServerApi.Hooks.GameUpdate.Deregister(this, Drain);
        Main.OnTickForThirdPartySoftwareOnly -= DrainIdle;
        GetDataHandlers.ChestOpen.UnRegister(Open);
        OTAPI.Hooks.Chest.QuickStack -= QuickStack;
        ServerApi.Hooks.NetGetData.Deregister(this, Guard);
        stackHook?.Dispose();
        craftHook?.Dispose();
        var field = typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic);
        if (field?.GetValue(TShock.RestApi) is List<RestCommand> commands) commands.RemoveAll(routes.Contains);
        routes.Clear();
        lock (gate) store?.Dispose();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) Cleanup();
        base.Dispose(disposing);
    }
}
