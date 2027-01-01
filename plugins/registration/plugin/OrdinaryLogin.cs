using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;
using TsWeb.Login;

namespace TsWebRegistration;

public sealed class OrdinaryLogin(Func<RegistrationConfig> config)
{
    private readonly Dictionary<int, TSPlayer> _pending = new();
    private readonly Dictionary<int, (TSPlayer Player, DateTime Until)> _allowOnce = new();
    public void Forget(int index) { _pending.Remove(index); _allowOnce.Remove(index); }
    public void Clear() { _pending.Clear(); _allowOnce.Clear(); }
    public bool IsAllowed(TSPlayer player) => _allowOnce.TryGetValue(player.Index, out var value) && ReferenceEquals(value.Player, player) && value.Until > DateTime.UtcNow;
    public bool AllowOnce(TSPlayer player)
    {
        if (!Challenge(player)) return false;
        _allowOnce[player.Index] = (player, DateTime.UtcNow.AddMinutes(2));
        return true;
    }
    public bool Challenge(TSPlayer player)
    {
        if (!config().LoginFix || RegistrationPolicy.QqProviderMissing || player.IsLoggedIn || !player.ConnectionAlive || player.State >= 3 || LoginProviders.Resolve(player.Name) != 0 || TShock.UserAccounts.GetUserAccountByName(player.Name) == null) return false;
        _allowOnce.Remove(player.Index);
        player.RequiresPassword = true;
        _pending[player.Index] = player;
        NetMessage.SendData((int)PacketTypes.PasswordRequired, player.Index);
        return true;
    }
    public void OnData(GetDataEventArgs args)
    {
        if (args.Handled || args.MsgID is not (PacketTypes.ContinueConnecting2 or PacketTypes.PasswordSend)) return;
        var player = TShock.Players[args.Msg.whoAmI];
        if (player == null || player.IsLoggedIn || string.IsNullOrEmpty(player.Name)) return;
        if (args.MsgID == PacketTypes.ContinueConnecting2) Forget(player.Index);
        if (!config().LoginFix || RegistrationPolicy.QqProviderMissing || LoginProviders.Resolve(player.Name) != 0) return;
        var account = TShock.UserAccounts.GetUserAccountByName(player.Name);
        if (account == null || account.UUID == player.UUID && !IsAllowed(player)) return;
        if (args.MsgID == PacketTypes.ContinueConnecting2)
        {
            args.Handled = true; player.RequiresPassword = true; _pending[player.Index] = player;
            NetMessage.SendData((int)PacketTypes.PasswordRequired, player.Index); return;
        }
        if (!_pending.TryGetValue(player.Index, out var pending) || !ReferenceEquals(pending, player)) return;
        var adminAllowed = _allowOnce.TryGetValue(player.Index, out var allowance) && ReferenceEquals(allowance.Player, player) && allowance.Until > DateTime.UtcNow;
        args.Handled = true; Forget(player.Index);
        try
        {
            using var reader = new BinaryReader(new MemoryStream(args.Msg.readBuffer, args.Index, args.Length - 1));
            var supplied = reader.ReadString();
            if (!adminAllowed && !account.VerifyPassword(supplied)) { player.Kick(config().KickPasswordMessage, true, true); return; }
            var now = DateTime.UtcNow;
            var identifiers = new[] { "ip:" + player.IP, "uuid:" + player.UUID, "acc:" + account.Name, "name:" + player.Name };
            if (TShock.Bans.Bans.Values.Any(b => identifiers.Contains(b.Identifier, StringComparer.OrdinalIgnoreCase) && now >= b.BanDateTime && now < b.ExpirationDateTime))
            { player.Kick("该账号或设备已被封禁。", true, true); return; }
            if (adminAllowed)
            {
                if (TShock.Players.Any(other => other != null && !ReferenceEquals(other, player) && other.ConnectionAlive && other.IsLoggedIn && other.Account?.ID == account.ID))
                { player.Kick("该账号已在其他连接登录，请先处理已有会话。", true, true); return; }
                if (PlayerHooks.OnPlayerPreLogin(player, account.Name, ""))
                { player.Kick("登录被其他游戏插件拒绝。", true, true); return; }
                if (!player.ConnectionAlive || !ReferenceEquals(TShock.Players[player.Index], player) || player.IsLoggedIn) return;
            }
            var group = TShock.Groups.GetGroupByName(account.Group);
            if (!TShock.Groups.AssertGroupValid(player, group, true)) return;
            player.PlayerData = TShock.CharacterDB.GetPlayerData(player, account.ID);
            player.Group = group; player.tempGroup = null; player.Account = account; player.IsLoggedIn = true;
            player.RequiresPassword = false; player.IsDisabledForSSC = false; player.LoginAttempts = 0;
            if (player.State == (int)ConnectionState.AssigningPlayerSlot) player.State = (int)ConnectionState.AwaitingPlayerInfo;
            // Enable SSC on the client before sending its saved inventory.
            NetMessage.SendData((int)PacketTypes.WorldInfo, player.Index);
            if (Main.ServerSideCharacter)
            {
                if (!adminAllowed && player.HasPermission(Permissions.bypassssc)) { player.PlayerData.CopyCharacter(player); TShock.CharacterDB.InsertPlayerData(player); }
                player.PlayerData.RestoreCharacter(player);
            }
            player.LoginFailsBySsi = false;
            if (player.HasPermission(Permissions.ignorestackhackdetection)) player.IsDisabledForStackDetection = false;
            if (player.HasPermission(Permissions.usebanneditem)) player.IsDisabledForBannedWearable = false;
            // A one-connection administrator grant must not enroll a permanently trusted device.
            if (!adminAllowed) TShock.UserAccounts.SetUserAccountUUID(account, player.UUID);
            PlayerHooks.OnPlayerPostLogin(player);
            player.SendSuccessMessage("验证通过: " + account.Name);
        }
        catch (Exception error)
        {
            player.Kick(config().KickPasswordMessage, true, true);
            TShock.Log.ConsoleError("[Registration] 登录验证失败：" + error.GetType().Name);
        }
    }
}
