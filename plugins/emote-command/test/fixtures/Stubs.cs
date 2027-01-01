namespace Terraria { public sealed class Main { } }
namespace TerrariaApi.Server
{
    [AttributeUsage(AttributeTargets.Class)] public sealed class ApiVersionAttribute(int major, int minor) : Attribute { }
    public class TerrariaPlugin(Terraria.Main game) : IDisposable
    {
        public virtual string Name => "stub"; public virtual string Author => ""; public virtual string Description => ""; public virtual Version Version => new(1, 0);
        public virtual void Initialize() { } protected virtual void Dispose(bool disposing) { } public void Dispose() => Dispose(true);
    }
    public sealed class LeaveEventArgs(int who) : EventArgs { public int Who = who; }
    public sealed class Hook<T>
    {
        public readonly List<Action<T>> Handlers = new();
        public void Register(TerrariaPlugin owner, Action<T> handler) => Handlers.Add(handler);
        public void Deregister(TerrariaPlugin owner, Action<T> handler) => Handlers.Remove(handler);
        public void Fire(T value) { foreach (var h in Handlers.ToArray()) h(value); }
    }
    public sealed class PluginContainer(TerrariaPlugin plugin) { public TerrariaPlugin Plugin = plugin; }
    public static class ServerApi
    {
        public static readonly List<PluginContainer> Plugins = new();
        public static class Hooks { public static Hook<LeaveEventArgs> ServerLeave = new(); }
    }
}
namespace Rests
{
    public sealed class RestRequestArgs { public Dictionary<string, string?> Parameters = new(); public HttpServer.IRequest? Request; }
    public class RestCommand(string path, Func<RestRequestArgs, object> handler)
    {
        public string UriTemplate = path; public Func<RestRequestArgs, object> Handler = handler;
    }
    public sealed class SecureRestCommand(string path, Func<RestRequestArgs, object> handler, string permission) : RestCommand(path, handler) { public string Permission = permission; }
    public sealed class Rest
    {
        private readonly List<RestCommand> commands = new();
        public void Register(RestCommand command) => commands.Add(command);
        public RestCommand[] Routes => commands.ToArray();
    }
}
namespace TShockAPI.Hooks
{
    public enum PermissionHookResult { Unhandled, Granted, Denied }
    public sealed class PlayerPermissionEventArgs(TShockAPI.TSPlayer player) { public TShockAPI.TSPlayer Player = player; public PermissionHookResult Result; }
    public sealed class ReloadEventArgs : EventArgs { }
    public static class GeneralHooks
    {
        public static event Action<ReloadEventArgs>? ReloadEvent;
        public static void Reload() => ReloadEvent?.Invoke(new());
    }
    public static class PlayerHooks
    {
        public static event Action<PlayerPermissionEventArgs>? PlayerPermission;
        public static bool Check(TShockAPI.TSPlayer player, bool fallback) { var e = new PlayerPermissionEventArgs(player); PlayerPermission?.Invoke(e); return e.Result == PermissionHookResult.Granted || fallback; }
    }
}
namespace TShockAPI
{
    public sealed class TSPlayer(int index, string name)
    {
        public int Index = index; public string Name = name;
        public bool CanSend = true;
        public bool HasPermission(string permission) => Hooks.PlayerHooks.Check(this, permission == "tshock.sendemoji" && CanSend);
    }
    public static class Commands
    {
        public static Action<TSPlayer, string>? Execute;
        public static void HandleCommand(TSPlayer player, string command) => Execute?.Invoke(player, command);
    }
    public static class TShock
    {
        public static string SavePath = "";
        public static Rests.Rest RestApi = new();
        public static Logger Log = new();
        public sealed class Logger { public void ConsoleError(string message) { } }
    }
    public static class GetDataHandlers
    {
        public sealed class EmojiEventArgs : EventArgs { public TSPlayer? Player; public byte PlayerIndex; public byte EmojiID; public bool Handled; }
        public sealed class Handlers
        {
            public readonly List<EventHandler<EmojiEventArgs>> Items = new();
            public void Register(EventHandler<EmojiEventArgs> handler) => Items.Add(handler);
            public void UnRegister(EventHandler<EmojiEventArgs> handler) => Items.Remove(handler);
            public void Fire(EmojiEventArgs args) { foreach (var h in Items.ToArray()) h(null, args); }
        }
        public static Handlers Emoji = new();
    }
}
namespace TShockData
{
    public sealed class EmoteCommandManager { }
    public sealed class TShockData(Terraria.Main game) : TerrariaApi.Server.TerrariaPlugin(game) { }
}
