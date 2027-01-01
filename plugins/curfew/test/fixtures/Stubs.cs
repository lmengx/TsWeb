namespace Terraria { public sealed class Main { } }
namespace TerrariaApi.Server
{
    [AttributeUsage(AttributeTargets.Class)] public sealed class ApiVersionAttribute(int major, int minor) : Attribute { }
    public class TerrariaPlugin(Terraria.Main game) : IDisposable
    {
        public virtual string Name => "stub"; public virtual string Author => ""; public virtual string Description => ""; public virtual Version Version => new(1, 0);
        public virtual void Initialize() { } protected virtual void Dispose(bool disposing) { } public void Dispose() => Dispose(true);
    }
    public sealed class JoinEventArgs(int who) : EventArgs { public int Who = who; public bool Handled; }
    public sealed class LeaveEventArgs(int who) : EventArgs { public int Who = who; }
    public sealed class Hook<T>
    {
        public readonly List<Action<T>> Handlers = new();
        public void Register(TerrariaPlugin owner, Action<T> handler, int priority = 0) => Handlers.Add(handler);
        public void Deregister(TerrariaPlugin owner, Action<T> handler) => Handlers.Remove(handler);
        public void Fire(T value) { foreach (var h in Handlers.ToArray()) h(value); }
    }
    public sealed class PluginContainer(TerrariaPlugin plugin) { public TerrariaPlugin Plugin = plugin; }
    public static class ServerApi
    {
        public static readonly List<PluginContainer> Plugins = new();
        public static class Hooks { public static Hook<LeaveEventArgs> ServerLeave = new(); public static Hook<JoinEventArgs> ServerJoin = new(); }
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
    public sealed class ReloadEventArgs : EventArgs { }
    public static class GeneralHooks
    {
        public static event Action<ReloadEventArgs>? ReloadEvent;
        public static void Reload() => ReloadEvent?.Invoke(new());
    }
    public sealed class PlayerPostLoginEventArgs(TShockAPI.TSPlayer player) { public TShockAPI.TSPlayer Player = player; }
    public static class PlayerHooks
    {
        public static event Action<PlayerPostLoginEventArgs>? PlayerPostLogin;
        public static void Login(TShockAPI.TSPlayer p) => PlayerPostLogin?.Invoke(new(p));
    }
}
namespace TShockAPI
{
    public sealed class TSPlayer(int index, string name)
    {
        public int Index = index; public string Name = name;
        public bool IsLoggedIn; public object? Account; public Group? Group;
        public string? KickMessage; public List<string> Messages = new();
        public void Kick(string reason, bool force) => KickMessage = reason;
        public void SendInfoMessage(string text) => Messages.Add(text);
        public void SendErrorMessage(string text) => Messages.Add(text);
        public void SendSuccessMessage(string text) => Messages.Add(text);
    }
    public sealed class Group(string name) { public string Name = name; }
    public sealed class UserAccount(string group) { public string Group = group; }
    public sealed class Accounts { public Dictionary<string,UserAccount> Items = new(); public UserAccount? GetUserAccountByName(string name) => Items.GetValueOrDefault(name); }
    public sealed class CommandArgs(TSPlayer player, params string[] parameters) { public TSPlayer Player = player; public List<string> Parameters = parameters.ToList(); }
    public sealed class Command(string permission, Action<CommandArgs> handler, params string[] names) { public Action<CommandArgs> Handler = handler; }
    public static class Commands
    {
        public static List<Command> ChatCommands = new();
        public static Action<TSPlayer, string>? Execute;
        public static void HandleCommand(TSPlayer player, string command) => Execute?.Invoke(player, command);
    }
    public static class TShock
    {
        public static string SavePath = "";
        public static TSPlayer?[] Players = new TSPlayer?[256];
        public static Accounts UserAccounts = new();
        public static Configuration Config = new();
        public sealed class Configuration { public SettingsData Settings = new(); }
        public sealed class SettingsData { public string ServerName = "test"; public string DefaultGuestGroupName = "guest"; }
        public static Rests.Rest RestApi = new();
        public static Logger Log = new();
        public sealed class Logger { public void ConsoleError(string message) { } public void ConsoleWarn(string message) { } }
    }
}

namespace TShockData
{
    public sealed class Curfew { }
    public sealed class TShockData(Terraria.Main game) : TerrariaApi.Server.TerrariaPlugin(game) { }
}
