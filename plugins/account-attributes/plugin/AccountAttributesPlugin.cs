using System.Collections.Concurrent;
using System.Reflection;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebAccountAttributes;

[ApiVersion(2, 1)]
public sealed class AccountAttributesPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "AccountAttributes";
    public override string Author => "TSWeb";
    public override string Description => "账号属性统计与手动小号清理";
    public override Version Version => new(1, 1, 0);
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private readonly ConcurrentQueue<Work> pending = new();
    private volatile bool stopping;
    private bool registered;
    private AttributeSnapshots snapshots;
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
            var readers = new ReadDatabase(TShock.DB);
            snapshots = new AttributeSnapshots(() => {
                using var db = readers.Open();
                return AccountAttributes.ComputeAllAccounts(db);
            });
            Route("attributes", a => () => AccountAttributes.GetAttributes(a, snapshots: snapshots), "tsweb.account-attributes.read", queued: false);
            Route("purge", a => {
                if (!string.Equals(a.Request?.Method, "POST", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("清理仅接受 POST");
                var p = PurgeParameters.Read(a);
                using var db = readers.Open();
                var prepared = Purge.Prepare(p, db);
                return () => {
                    try { return Purge.Delete(prepared); }
                    finally { snapshots.Invalidate(); }
                };
            }, "tsweb.account-attributes.purge");
        }
        catch { Cleanup(); throw; }
    }
    private void Route(string suffix, Func<RestRequestArgs, Func<object>> prepare, string permission, bool queued = true)
    {
        var route = new SecureRestCommand("/data/account-attributes/" + suffix, a => {
            try
            {
                if (stopping) return new RestObject("503") { { "error", "插件正在卸载" } };
                var execute = prepare(a);
                if (stopping) return new RestObject("503") { { "error", "插件正在卸载" } };
                return queued ? Dispatch(execute) : execute();
            }
            catch (ArgumentException ex) { return new RestObject("400") { { "error", ex.Message } }; }
            catch (Exception ex) { return new RestObject("500") { { "error", ex.Message } }; }
        }, permission);
        TShock.RestApi.Register(route); routes.Add(route);
    }
    private object Dispatch(Func<object> execute)
    {
        if (stopping || pending.Count >= 64) return new RestObject("503") { { "error", "账号属性暂时不可用" } };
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
        if (stopping) return;
        while (pending.TryDequeue(out var work))
        {
            if (Interlocked.CompareExchange(ref work.State, 1, 0) != 0) continue;
            try { work.Completion.TrySetResult(work.Execute()); }
            catch (Exception ex) { work.Completion.TrySetResult(new RestObject("500") { { "error", ex.Message } }); }
            // Commit at most one live mutation per callback, yielding between accounts.
            return;
        }
    }
    private void Cleanup()
    {
        stopping = true;
        snapshots?.Clear();
        while (pending.TryDequeue(out var work))
        {
            Interlocked.Exchange(ref work.State, 2);
            work.Completion.TrySetResult(new RestObject("503") { { "error", "账号属性正在卸载" } });
        }
        if (registered) { ServerApi.Hooks.GameUpdate.Deregister(this, OnUpdate); Main.OnTickForThirdPartySoftwareOnly -= Drain; registered = false; }
        var field = typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic);
        if (field?.GetValue(TShock.RestApi) is List<RestCommand> commands) commands.RemoveAll(routes.Contains);
        routes.Clear();
    }
    protected override void Dispose(bool disposing) { if (disposing) Cleanup(); base.Dispose(disposing); }
}
