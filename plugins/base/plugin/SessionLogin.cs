using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.DB;
using TShockAPI.Hooks;
using TsWeb.Login;

namespace TsWebBase;

internal static class SessionLogin
{
    private static readonly Dictionary<int, (TSPlayer Player, DateTime Until)> pending = new();
    internal static void Forget(int index) => pending.Remove(index);
    internal static void Clear() => pending.Clear();
    internal static bool IsAllowed(TSPlayer player) => pending.TryGetValue(player.Index, out var value) && ReferenceEquals(value.Player, player) && value.Until > DateTime.UtcNow;
    internal static object Allow(TSPlayer player)
    {
        Validate(player);
        if (player.State >= 3 && !player.RequiresPassword) return Complete(player);
        if (SessionPolicies.Read("registration", player.Index)?.GetValueOrDefault("challenge") == "1")
        {
            SessionPolicies.Read("registration", player.Index, "login");
        }
        else
        {
            pending[player.Index] = (player, DateTime.UtcNow.AddMinutes(2));
            player.RequiresPassword = true;
            NetMessage.SendData((int)PacketTypes.PasswordRequired, player.Index);
        }
        return new RestObject { ["status"] = "200", ["state"] = "awaiting-client-password", ["response"] = "已为当前连接设置一次性放行，玩家在密码框任意输入一次即可继续；两分钟有效，仅本次连接，不修改账号密码或受信设备" };
    }
    private static UserAccount Validate(TSPlayer player)
    {
        if (!player.ConnectionAlive || player.IsLoggedIn) throw new InvalidOperationException("当前连接已结束或已经登录");
        if (TsWeb.Identity.DimensionAccountDirectory.Managed || LoginProviders.Resolve(player.Name) != 0) throw new InvalidOperationException("此连接由外部认证来源接管，不能使用本服账号登录");
        if (SessionPolicies.Read("registration", player.Index)?.GetValueOrDefault("available") == "0") throw new InvalidOperationException("认证组件版本不匹配或不可用，无法确定当前认证来源");
        var account = UserAccountHelper.FindUserAccountByName(player.Name, true) ?? throw new InvalidOperationException("账号不存在，不能直接登录");
        var identifiers = new[] { "ip:" + player.IP, "uuid:" + player.UUID, "acc:" + account.Name, "name:" + player.Name };
        if (TShock.Bans.Bans.Values.Any(ban => identifiers.Contains(ban.Identifier, StringComparer.OrdinalIgnoreCase) && TShock.Bans.IsValidBan(ban, player))) throw new InvalidOperationException("账号或当前连接标识已封禁，不能放行");
        if (TShock.Players.Any(other => other != null && !ReferenceEquals(other, player) && other.ConnectionAlive && other.IsLoggedIn && other.Account?.ID == account.ID)) throw new InvalidOperationException("该账号已在其他连接登录，请先处理已有会话");
        return account;
    }
    private static object Complete(TSPlayer player)
    {
        var account = Validate(player);
        if (PlayerHooks.OnPlayerPreLogin(player, account.Name, "")) throw new InvalidOperationException("登录被其他游戏插件拒绝");
        // A hook can disconnect or replace a slot without cancelling the event.
        if (!ReferenceEquals(TShock.Players[player.Index], player)) throw new InvalidOperationException("登录期间连接已被替换，请刷新");
        account = Validate(player);
        var group = TShock.Groups.GetGroupByName(account.Group);
        if (!TShock.Groups.AssertGroupValid(player, group, true)) throw new InvalidOperationException("账号用户组不可用");
        var data = TShock.CharacterDB.GetPlayerData(player, account.ID);
        player.PlayerData = data; player.Group = group; player.tempGroup = null; player.Account = account; player.IsLoggedIn = true;
        player.RequiresPassword = false; player.IsDisabledForSSC = false; player.LoginAttempts = 0;
        if (player.State == (int)ConnectionState.AssigningPlayerSlot) player.State = (int)ConnectionState.AwaitingPlayerInfo;
        NetMessage.SendData((int)PacketTypes.WorldInfo, player.Index);
        if (Main.ServerSideCharacter) data.RestoreCharacter(player);
        player.LoginFailsBySsi = false;
        if (player.HasPermission(Permissions.ignorestackhackdetection)) player.IsDisabledForStackDetection = false;
        if (player.HasPermission(Permissions.usebanneditem)) player.IsDisabledForBannedWearable = false;
        // Preserve account password and trusted UUID; this is only an administrator grant for this connection.
        PlayerHooks.OnPlayerPostLogin(player);
        if (!player.ConnectionAlive || !ReferenceEquals(TShock.Players[player.Index], player) || !player.IsLoggedIn || player.Account?.ID != account.ID)
            throw new InvalidOperationException("登录事件已处理，但当前连接未保持登录状态，请刷新");
        player.SendSuccessMessage("管理员已为本次连接登录账号：" + account.Name);
        return new RestObject { ["status"] = "200", ["state"] = "authenticated", ["response"] = "当前连接已登录，账号权限及服务端角色已应用；未修改账号密码或受信设备" };
    }
    internal static void OnData(GetDataEventArgs args)
    {
        if (args.Handled || args.MsgID != PacketTypes.PasswordSend || !pending.TryGetValue(args.Msg.whoAmI, out var allowance)) return;
        pending.Remove(args.Msg.whoAmI);
        var player = TShock.Players[args.Msg.whoAmI];
        if (player == null || !ReferenceEquals(player, allowance.Player) || allowance.Until <= DateTime.UtcNow) return;
        args.Handled = true;
        try { Complete(player); }
        catch (Exception error) { player.Kick("本次管理员登录未完成：" + error.Message, true, true); }
    }
}
