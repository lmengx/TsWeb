using System.Collections.Concurrent;
using System.Reflection;
using System.Text;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebWorldInfo;

[ApiVersion(2, 1)]
public sealed class WorldInfoPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "WorldInfo";
    public override string Author => "TSWeb; world fields adapted from hufang360/WorldModify";
    public override string Description => "世界信息、进度与世界参数管理";
    public override Version Version => new(1, 1, 0);
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private readonly ConcurrentQueue<Work> pending = new();
    private volatile bool stopping;
    private bool registered;
    private Command progressCommand;
    private sealed class Work(Func<object> execute)
    {
        public readonly Func<object> Execute = execute;
        public readonly TaskCompletionSource<object> Completion = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public int State;
    }
    public override void Initialize()
    {
        if (registered) return;
        stopping = false;
        try
        {
            registered = true;
            ServerApi.Hooks.GameUpdate.Register(this, OnUpdate);
            Main.OnTickForThirdPartySoftwareOnly += Drain;
            Route("status", a => () => WorldFields.GetStatusRest(a));
            Route("apply", a => {
                var parameters = WorldWriteParameters.Read(a);
                return () => WorldFields.ApplyRest(a, parameters);
            });
            Route("npcs", a => () => NpcGenerator.Context());
            Route("spawn", a => {
                var parameters = WorldWriteParameters.Read(a);
                return () => NpcGenerator.Spawn(parameters);
            });
            if (!Commands.ChatCommands.Any(c => c.Names.Any(n => n is "进度" or "bossinfo")))
            {
                progressCommand = new Command("", Progress, "进度", "bossinfo");
                Commands.ChatCommands.Add(progressCommand);
            }
        }
        catch { Cleanup(); throw; }
    }
    private static void Progress(CommandArgs args)
    {
        var data = JObject.FromObject(TsWeb.GameInfo.BossProgress.GetBossInfoJson(null));
        var message = new StringBuilder("[i:3868] Boss击败进度: ");
        AppendProgress(message, (JArray)data["Bosses"]);
        message.Append($"\n[c/00a8ff:Boss总进度: {data["DownedBossCount"]}/{data["TotalBossCount"]} ({data["DownedBossPercent"]}%)]");
        message.Append($"\n[c/00a8ff:图鉴击杀: {data["KilledCount"]}/{data["TotalBossCount"]} ({data["BossProgressPercent"]}%)]");
        message.Append("\n[i:3458] 事件进度: ");
        AppendProgress(message, (JArray)data["Events"]);
        message.Append($"\n[c/00a8ff:事件总进度: {data["DownedEventCount"]}/{data["TotalEventCount"]} ({data["DownedEventPercent"]}%)]");
        args.Player.SendMessage(message.ToString(), Microsoft.Xna.Framework.Color.White);
    }
    private static void AppendProgress(StringBuilder message, JArray items)
    {
        for (var i = 0; i < items.Count; i++)
        {
            var item = items[i];
            message.Append((bool)item["Downed"]
                ? $"[c/00ff00:✓{item["Name"]}] "
                : $"[c/ff0000:✗{item["Name"]}] ");
            if ((i + 1) % 5 == 0 && i + 1 < items.Count) message.Append('\n');
        }
    }
    private void Route(string suffix, Func<RestRequestArgs, Func<object>> prepare)
    {
        var route = new SecureRestCommand("/data/world-info/" + suffix, a => {
            try { return Dispatch(prepare(a)); }
            catch (ArgumentException ex) { return new RestObject("400") { { "error", ex.Message } }; }
            catch (Exception ex) { return new RestObject("500") { { "error", ex.Message } }; }
        }, "tsweb.world-info.manage");
        TShock.RestApi.Register(route); routes.Add(route);
    }
    private object Dispatch(Func<object> execute)
    {
        if (stopping || pending.Count >= 64) return new RestObject("503") { { "error", "世界信息暂时不可用" } };
        var work = new Work(execute); pending.Enqueue(work);
        if (stopping) { Interlocked.CompareExchange(ref work.State, 2, 0); work.Completion.TrySetResult(new RestObject("503") { { "error", "插件正在卸载" } }); }
        if (!work.Completion.Task.Wait(TimeSpan.FromSeconds(8)))
        {
            Interlocked.CompareExchange(ref work.State, 2, 0);
            return new RestObject("503") { { "error", "操作结果尚未确认，请重新读取核对；请勿直接重复提交" } };
        }
        return work.Completion.Task.Result;
    }
    private void OnUpdate(EventArgs _) => Drain();
    private void Drain()
    {
        while (pending.TryDequeue(out var work))
        {
            if (Interlocked.CompareExchange(ref work.State, 1, 0) != 0) continue;
            try { work.Completion.TrySetResult(work.Execute()); }
            catch (Exception ex) { work.Completion.TrySetResult(new RestObject("500") { { "error", ex.Message } }); }
        }
    }
    private void Cleanup()
    {
        stopping = true;
        while (pending.TryDequeue(out var work))
        {
            Interlocked.Exchange(ref work.State, 2);
            work.Completion.TrySetResult(new RestObject("503") { { "error", "世界信息正在卸载" } });
        }
        if (registered) { ServerApi.Hooks.GameUpdate.Deregister(this, OnUpdate); Main.OnTickForThirdPartySoftwareOnly -= Drain; registered = false; }
        if (progressCommand != null) Commands.ChatCommands.Remove(progressCommand);
        var field = typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic);
        if (field?.GetValue(TShock.RestApi) is List<RestCommand> commands) commands.RemoveAll(routes.Contains);
        routes.Clear();
    }
    protected override void Dispose(bool disposing) { if (disposing) Cleanup(); base.Dispose(disposing); }
}
