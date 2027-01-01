using TerrariaApi.Server;

namespace TerrariaApi.Server
{
    public static class ServerApi { public static readonly List<PluginContainer> Plugins = new(); }
}
namespace TShockAPI
{
    public class TSPlayer { public static readonly TSPlayer Server = new(); }
}
namespace TShockAPI.Hooks
{
    public class ReloadEventArgs(TShockAPI.TSPlayer player) { public TShockAPI.TSPlayer Player => player; }
    public static class GeneralHooks
    {
        public delegate void ReloadEventD(ReloadEventArgs args);
        public static event ReloadEventD? ReloadEvent;
        public static void OnReloadEvent() => ReloadEvent?.Invoke(new(TShockAPI.TSPlayer.Server));
    }
}
namespace SharedFramework
{
    public static class ReloadHelper
    {
        public static int Count;
        public static void Subscribe() => TShockAPI.Hooks.GeneralHooks.ReloadEvent += Callback;
        private static void Callback(TShockAPI.Hooks.ReloadEventArgs args) => Count++;
        public static void Unsubscribe() => TShockAPI.Hooks.GeneralHooks.ReloadEvent -= Callback;
    }
}
