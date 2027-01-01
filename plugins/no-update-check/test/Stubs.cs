namespace Terraria { public class Main { } }
namespace TerrariaApi.Server
{
    [AttributeUsage(AttributeTargets.Class)] public class ApiVersionAttribute(int major, int minor) : Attribute { }
    public abstract class TerrariaPlugin(Terraria.Main main) : IDisposable
    {
        public abstract string Name { get; } public abstract string Author { get; }
        public abstract string Description { get; } public abstract Version Version { get; }
        public abstract void Initialize(); protected virtual void Dispose(bool disposing) { }
        public void Dispose() => Dispose(true);
    }
    public class GameUpdateHook
    {
        private event Action<EventArgs>? Handlers;
        public int Count => Handlers?.GetInvocationList().Length ?? 0;
        public void Register(TerrariaPlugin plugin, Action<EventArgs> handler) => Handlers += handler;
        public void Deregister(TerrariaPlugin plugin, Action<EventArgs> handler) => Handlers -= handler;
        public void Fire() => Handlers?.Invoke(EventArgs.Empty);
    }
    public static class ServerApi
    {
        public static HookSet Hooks = new(); public static Logger LogWriter = new();
        public class HookSet { public GameUpdateHook GameUpdate = new(); }
        public class Logger
        { public void PluginWriteLine(object plugin, string message, System.Diagnostics.TraceLevel level) { } }
    }
}
namespace TShockAPI
{
    public class UpdateManager
    {
        private HttpClient _client = new();
        public HttpClient Current => _client;
    }
    public static class TShock
    {
        public static UpdateManager? UpdateManager;
        public static Logger Log = new();
        public class Logger { public void ConsoleError(string message) { } }
    }
}
