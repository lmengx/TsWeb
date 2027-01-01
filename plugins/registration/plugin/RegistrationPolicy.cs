using TsWeb.Login;
using TShockAPI;
using TShockAPI.DB;
using TShockAPI.Hooks;
using Terraria;
using TerrariaApi.Server;

namespace TsWebRegistration;

public sealed class RegistrationPolicy(Func<string> mode)
{
    // Older QqBind receivers cannot publish ownership. Refuse an unsafe mixed deployment.
    public static bool QqProviderMissing => !LoginProviders.Contains("qq-bind") && ServerApi.Plugins.Any(
        container => container.Plugin.GetType().FullName == "TsWebQqBind.QqBindPlugin");
    public void OnData(GetDataEventArgs args)
    {
        if (args.MsgID != PacketTypes.ContinueConnecting2) return;
        var player = TShock.Players[args.Msg.whoAmI];
        if (player == null || player.IsLoggedIn || string.IsNullOrEmpty(player.Name)) return;
        if (QqProviderMissing) { args.Handled = true; player.Kick("QQ 登录组件版本不匹配，请联系管理员更新 QQ 插件。", true, true); return; }
        var claim = LoginProviders.Resolve(player.Name);
        if (claim == 2) { args.Handled = true; player.Kick("此角色的登录验证暂不可用，请联系管理员。", true, true); return; }
        if (args.Handled || claim == 1) return; // QQ owns verification, including creation after successful authentication.
        var currentMode = mode();
        if (currentMode == "default" || TShock.UserAccounts.GetUserAccountByName(player.Name) != null) return;
        if (currentMode == "block") { args.Handled = true; player.Kick("此服务器未注册玩家禁止进入，请联系管理员获取账户", true, true); return; }
        // Own the complete handshake; native HandleConnecting would authenticate this new account again.
        args.Handled = true;
        try
        {
            if (!player.ReceivedInfo) { args.Handled = true; player.Kick("登录信息不完整。", true, true); return; }
            var now = DateTime.UtcNow;
            var identifiers = new[] { "ip:" + player.IP, "uuid:" + player.UUID, "acc:" + player.Name, "name:" + player.Name };
            if (TShock.Bans.Bans.Values.Any(b => identifiers.Contains(b.Identifier, StringComparer.OrdinalIgnoreCase) && now >= b.BanDateTime && now < b.ExpirationDateTime))
            { args.Handled = true; player.Kick("该账号或设备已被封禁。", true, true); return; }
            var group = TShock.Groups.GetGroupByName(TShock.Config.Settings.DefaultRegistrationGroupName);
            if (!TShock.Groups.AssertGroupValid(player, group, true)) { args.Handled = true; return; }
            var account = new UserAccount { Name = player.Name, UUID = player.UUID, Group = TShock.Config.Settings.DefaultRegistrationGroupName };
            account.CreateBCryptHash(Guid.NewGuid().ToString("N"));
            TShock.UserAccounts.AddUserAccount(account);
            player.DataWhenJoined = new PlayerData(false); player.DataWhenJoined.CopyCharacter(player);
            player.PlayerData = TShock.CharacterDB.GetPlayerData(player, account.ID);
            if (Main.ServerSideCharacter && TShock.CharacterDB.IsSeededAppearanceMissing(player.PlayerData))
            {
                TShock.CharacterDB.SyncSeededAppearance(account, player);
                player.PlayerData = TShock.CharacterDB.GetPlayerData(player, account.ID);
            }
            player.Group = group; player.tempGroup = null; player.Account = account; player.IsLoggedIn = true;
            player.RequiresPassword = false; player.IsDisabledForSSC = false; player.LoginAttempts = 0;
            if (player.State == (int)ConnectionState.AssigningPlayerSlot) player.State = (int)ConnectionState.AwaitingPlayerInfo;
            // Enable SSC on the client before sending its saved inventory.
            NetMessage.SendData((int)PacketTypes.WorldInfo, player.Index);
            if (Main.ServerSideCharacter)
            {
                if (player.HasPermission(Permissions.bypassssc)) { player.PlayerData.CopyCharacter(player); TShock.CharacterDB.InsertPlayerData(player); }
                player.PlayerData.RestoreCharacter(player);
            }
            player.LoginFailsBySsi = false;
            if (player.HasPermission(Permissions.ignorestackhackdetection)) player.IsDisabledForStackDetection = false;
            if (player.HasPermission(Permissions.usebanneditem)) player.IsDisabledForBannedWearable = false;
            PlayerHooks.OnPlayerPostLogin(player);
            player.SendSuccessMessage("账户已自动创建并登录：" + account.Name);
        }
        catch (Exception error)
        {
            args.Handled = true; player.Kick("自动注册失败，请联系管理员。", true, true);
            TShock.Log.ConsoleError("[Registration] 自动注册失败：" + error.GetType().Name);
        }
    }
    public bool CanRegister(string name) => !QqProviderMissing && LoginProviders.Resolve(name) == 0 && mode() == "default";
}
