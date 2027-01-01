using TShockAPI;
using TShockAPI.Hooks;

namespace TsWebEmoteCommand;

/// <summary>只对当前线程、当前玩家、同步命令调用范围授予权限，不修改用户组或持久权限。</summary>
public static class PermissionScope
{
    [ThreadStatic] private static Dictionary<TSPlayer, int>? scopes;
    public static void Run(TSPlayer player, Action action)
    {
        var active = scopes ??= new(ReferenceEqualityComparer.Instance);
        active.TryGetValue(player, out var depth); active[player] = depth + 1;
        try { action(); }
        finally { if (depth == 0) active.Remove(player); else active[player] = depth; }
    }
    public static void OnPermission(PlayerPermissionEventArgs args)
    {
        if (args.Player != null && scopes?.ContainsKey(args.Player) == true) args.Result = PermissionHookResult.Granted;
    }
}
