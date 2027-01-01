using Terraria;
using TShockAPI;
using TShockAPI.Hooks;

namespace TsWebGameplay;

// Keep the built-in command's authorization and matching, but explicitly reset its timer.
internal sealed class RespawnCompatibility : IDisposable
{
    private readonly Func<TSPlayer, bool> owns;
    private readonly Func<TSPlayer, bool> saveReady;

    internal RespawnCompatibility(Func<TSPlayer, bool> owns, Func<TSPlayer, bool> saveReady)
    {
        this.owns = owns;
        this.saveReady = saveReady;
        PlayerHooks.PrePlayerCommand += OnCommand;
    }

    private void OnCommand(PrePlayerCommandEventArgs e)
    {
        if (e.Handled || e.Command.CommandDelegate.Method.DeclaringType != typeof(Commands) ||
            e.Command.CommandDelegate.Method.Name != "Respawn" || !e.Command.CanRun(e.Arguments.Player)) return;
        var args = e.Arguments;
        TSPlayer target;
        if (args.Parameters.Count > 0)
        {
            if (!args.Player.HasPermission(Permissions.respawnother)) return;
            var matches = TSPlayer.FindByNameOrID(string.Join(" ", args.Parameters));
            if (matches.Count != 1) return; // Native command reports missing/ambiguous players.
            target = matches[0];
        }
        else
        {
            if (!args.Player.RealPlayer) return;
            target = args.Player;
        }
        if (!target.Dead || !owns(target)) return;
        e.Handled = true;
        if (target.TPlayer.ghost)
        {
            args.Player.SendErrorMessage("该玩家仍处于幽灵规则限制中，请先解除对应的幽灵限制。");
            return;
        }
        if (!saveReady(target))
        {
            args.Player.SendErrorMessage("死亡后的角色尚未保存成功，请稍后重试复活。");
            return;
        }
        int timer = target.RespawnTimer;
        try
        {
            target.RespawnTimer = 0;
            target.Spawn(PlayerSpawnContext.ReviveFromDeath, 0);
        }
        catch (Exception error)
        {
            target.RespawnTimer = timer;
            TShock.Log.ConsoleError("[RespawnCompatibility] 复活请求发送失败：" + error);
            args.Player.SendErrorMessage("复活请求发送失败，请稍后重试。");
            return;
        }
        // The client's spawn response completes the normal TShock death lifecycle.
        if (ReferenceEquals(target, args.Player)) args.Player.SendSuccessMessage("你已复活。");
        else
        {
            args.Player.SendSuccessMessage($"已复活 {target.Name}。");
            if (!args.Silent) target.SendSuccessMessage($"{args.Player.Name} 已将你复活。");
        }
    }

    public void Dispose() => PlayerHooks.PrePlayerCommand -= OnCommand;
}
