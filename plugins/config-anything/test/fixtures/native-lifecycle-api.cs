using System.Reflection;
using System.Runtime.CompilerServices;
using TerrariaApi.Server;
using TsWeb.ConfigAnything;

namespace Terraria { public class Main { } }
namespace TerrariaApi.Server
{
    [AttributeUsage(AttributeTargets.Class)] public class ApiVersionAttribute(int major, int minor) : Attribute
    {
        public Version ApiVersion => new(major, minor);
    }
    public abstract class TerrariaPlugin(Terraria.Main game) : IDisposable
    {
        public virtual string Name => GetType().Name;
        public virtual string Author => "test";
        public virtual Version Version => new(1, 0);
        public abstract void Initialize();
        protected virtual void Dispose(bool disposing) { }
        public void Dispose() => Dispose(true);
    }
    public class PluginContainer(TerrariaPlugin plugin)
    {
        public TerrariaPlugin Plugin => plugin;
        [MethodImpl(MethodImplOptions.NoInlining)] public void Initialize() => Plugin.Initialize();
    }
    public static class ServerApi
    {
        private static readonly List<PluginContainer> plugins = new();
        private static readonly Dictionary<string, Assembly> loadedAssemblies = new();
        private static readonly Terraria.Main game = new();
        public static IReadOnlyList<PluginContainer> Plugins => plugins;
        public static string? PluginsPath;
        public static bool IgnoreVersion;
        public static readonly Version ApiVersion = new(2, 1);
        public static void Add(TerrariaPlugin plugin, string? file = null)
        {
            plugins.Add(new(plugin));
            if (file != null) loadedAssemblies[file] = plugin.GetType().Assembly;
        }
        public static bool Tracks(string assembly) => loadedAssemblies.Values.Any(value => value.GetName().Name == assembly);
    }
}
namespace TShockAPI
{
    public class TSPlayer { public static readonly TSPlayer Server = new(); }
    public static class TShock { public static readonly Logger Log = new(); }
    public class Logger
    {
        public void ConsoleInfo(string text) { }
        public void ConsoleWarn(string text) { }
        public void ConsoleError(string text) { }
    }
}
namespace TShockAPI.Hooks
{
    public class ReloadEventArgs(TShockAPI.TSPlayer player) { public TShockAPI.TSPlayer Player => player; }
    public static class GeneralHooks
    {
        public delegate void ReloadEventD(ReloadEventArgs args);
        public static event ReloadEventD? ReloadEvent;
        public static int Count => ReloadEvent?.GetInvocationList().Length ?? 0;
        public static void OnReloadEvent() => ReloadEvent?.Invoke(new(TShockAPI.TSPlayer.Server));
    }
}
namespace LifecycleFixture
{
    public static class State
    {
        public static int Calls, Disposed;
        public static bool FailConstructor, FailInitialize, FailDispose;
    }
    public class Receiver : TerrariaPlugin
    {
        public Receiver() : base(new()) { }
        public override string Name => "TsWebHost";
        public override void Initialize() { }
        public Action? AfterAction;
        public string? BlockReason;
        public Task<object> RunPluginActionAsync(Func<object> action)
        {
            var value = action(); var after = AfterAction; AfterAction = null; after?.Invoke();
            return Task.FromResult(value);
        }
        public string? NativeRestartBlockReason(string name) => BlockReason;
    }
    public static class OpaqueConfiguration
    {
        // Mimics a shared framework's anonymous Reload handler in a constructor.
        [MethodImpl(MethodImplOptions.NoInlining)] public static void Subscribe()
            => TShockAPI.Hooks.GeneralHooks.ReloadEvent += _ => State.Calls++;
    }
}
namespace TsWeb.ConfigAnything
{
    public sealed partial class ConfigAnythingPlugin
    {
        private readonly ReloadSubscriptions subscriptions;
        public ConfigAnythingPlugin(ReloadSubscriptions subscriptions) { this.subscriptions = subscriptions; }
        private static string Required(Dictionary<string, string> fields, string name) => fields[name];
        public object Apply(TerrariaPlugin target) => HotReload(new() { ["pluginId"] = ReadCatalog.Identity(target.GetType()) });
        public object Inspect(TerrariaPlugin target) => Runtime(target);
    }
}
