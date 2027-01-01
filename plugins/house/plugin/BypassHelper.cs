using TShockAPI;
using TShockAPI.Hooks;
namespace TsWebHouse;

public static class BypassHelper
{
    [ThreadStatic] private static TSPlayer? target;
    public static void RunWithoutPermissionChecks(Action fn, TSPlayer player) { var previous = target; target = player; try { fn(); } finally { target = previous; } }
    private static void Permission(PlayerPermissionEventArgs e) { if (ReferenceEquals(e.Player, target)) e.Result = PermissionHookResult.Granted; }
    public static void RegisterPermissionHook() => PlayerHooks.PlayerPermission += Permission;
    public static void UnregisterPermissionHook() { PlayerHooks.PlayerPermission -= Permission; target = null; }
}
