using System.Collections.Concurrent;
using System.Reflection;
using Rests;
using TsWebAccountAttributes;
using TShockAPI;
using TerrariaApi.Server;

static class LifecycleChecks
{
    public static void Run()
    {
        using var plugin = new AccountAttributesPlugin(new());
        plugin.Initialize();
        FakeDb.QueriedConnections.Clear();
        var read = TShock.RestApi.Commands.Single(c => c.Name.EndsWith("/attributes"));
        var request = Task.Run(() => read.Callback(new()));
        if (!request.Wait(2000)) throw new Exception("statistics must complete without any game-update callback");
        if (((RestObject)request.Result)["status"].ToString() != "200" || FakeDb.QueriedConnections.Any(c => ReferenceEquals(c, TShock.DB)))
            throw new Exception("REST statistics must use a separate HTTP-thread connection");

        var dispatch = typeof(AccountAttributesPlugin).GetMethod("Dispatch", BindingFlags.Instance | BindingFlags.NonPublic);
        var pending = typeof(AccountAttributesPlugin).GetField("pending", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(plugin);
        var count = pending.GetType().GetProperty("Count");
        int committed = 0;
        var threadIds = new ConcurrentBag<int>();
        Func<object> commit = () => { threadIds.Add(Environment.CurrentManagedThreadId); return Interlocked.Increment(ref committed); };
        var first = Task.Run(() => dispatch.Invoke(plugin, [commit]));
        var second = Task.Run(() => dispatch.Invoke(plugin, [commit]));
        if (!SpinWait.SpinUntil(() => (int)count.GetValue(pending) == 2, 2000)) throw new Exception("mutations failed to queue");
        if (committed != 0) throw new Exception("mutations must wait for the game thread");
        var gameThread = Environment.CurrentManagedThreadId;
        ServerApi.Hooks.GameUpdate.Fire();
        if (committed != 1) throw new Exception("a game callback must commit at most one mutation");
        ServerApi.Hooks.GameUpdate.Fire();
        if (!Task.WaitAll([first, second], 2000) || committed != 2 || threadIds.Any(id => id != gameThread))
            throw new Exception("mutations must complete serially on the game thread");
        Console.WriteLine("PASS: HTTP statistics are independent of game ticks; queued commits yield between accounts");
    }
}

namespace Rests
{
    public class RestCommand(string name, Func<RestRequestArgs, object> callback)
    {
        public string Name = name;
        public Func<RestRequestArgs, object> Callback = callback;
    }
    public class SecureRestCommand(string name, Func<RestRequestArgs, object> callback, string permission) : RestCommand(name, callback) { }
    public class Rest
    {
        private List<RestCommand> commands = new();
        public IReadOnlyList<RestCommand> Commands => commands;
        public void Register(RestCommand command) => commands.Add(command);
    }
    public class FixtureRequest { public string Method = "POST"; }
}
namespace Terraria
{
    public class Main
    {
        public static event Action OnTickForThirdPartySoftwareOnly;
        public static void Tick() => OnTickForThirdPartySoftwareOnly?.Invoke();
    }
}
namespace TerrariaApi.Server
{
    public sealed class ApiVersionAttribute(int major, int minor) : Attribute { }
    public abstract class TerrariaPlugin(Terraria.Main game) : IDisposable
    {
        public virtual string Name => "fixture";
        public virtual string Author => "fixture";
        public virtual string Description => "fixture";
        public virtual Version Version => new(1, 0);
        public abstract void Initialize();
        protected virtual void Dispose(bool disposing) { }
        public void Dispose() => Dispose(true);
    }
    public static class ServerApi { public static Hooks Hooks = new(); }
    public sealed class Hooks { public UpdateHook GameUpdate = new(); }
    public sealed class UpdateHook
    {
        private readonly List<Action<EventArgs>> callbacks = new();
        public void Register(TerrariaPlugin plugin, Action<EventArgs> callback) => callbacks.Add(callback);
        public void Deregister(TerrariaPlugin plugin, Action<EventArgs> callback) => callbacks.Remove(callback);
        public void Fire() { foreach (var callback in callbacks.ToArray()) callback(EventArgs.Empty); }
    }
}
namespace TsWebAccountAttributes
{
    internal static class PurgeParameters
    {
        public static IReadOnlyDictionary<string, string> Read(RestRequestArgs args) =>
            new[] { "username", "days", "id" }.ToDictionary(k => k, k => args.Parameters[k] ?? "");
    }
}
