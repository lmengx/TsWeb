using System.Reflection;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.DB;
using TShockAPI.Hooks;

namespace TsWebQqBind;

public sealed class QqLogin : IDisposable
{
    private readonly TerrariaPlugin _plugin;
    private readonly QqCredentialSync _sync;
    private readonly IDisposable _loginProvider;
    private readonly Dictionary<TSPlayer, QqCredential> _pending = new();
    public QqLogin(TerrariaPlugin plugin, QqCredentialSync sync)
    {
        _plugin = plugin; _sync = sync;
        _loginProvider = TsWeb.Login.LoginProviders.Publish("qq-bind", name =>
            !QqSnapshot.IsBound(name) ? 0 : QqSnapshot.SyncCredentials ? 1 : 2);
        ServerApi.Hooks.NetGetData.Register(plugin, OnData, int.MaxValue);
        ServerApi.Hooks.ServerLeave.Register(plugin, OnLeave);
        PlayerHooks.PlayerPreLogin += OnPreLogin;
    }
    public static bool IsCredentialUser(string name) => QqSnapshot.SyncCredentials && QqSnapshot.IsBound(name);
    private void OnLeave(LeaveEventArgs args)
    {
        foreach (var player in _pending.Keys.Where(p => p.Index == args.Who).ToArray()) _pending.Remove(player);
    }
    private void OnData(GetDataEventArgs args)
    {
        if (args.Handled || (args.MsgID != PacketTypes.ContinueConnecting2 && args.MsgID != PacketTypes.PasswordSend)) return;
        var player = TShock.Players[args.Msg.whoAmI];
        if (player == null || player.IsLoggedIn) return;
        if (TsWeb.Login.LoginProviders.ResolveOwner("dimensions", player.Name) > 0) return;
        var credential = QqSnapshot.Table.Find(player.Name);
        if (!QqSnapshot.SyncCredentials || credential == null)
        {
            // A challenge cannot fall through to stale Users credentials after unbind/disable.
            if (_pending.Remove(player)) { args.Handled = true; player.Kick("登录凭据已变更，请重新连接。", true, true); }
            return;
        }
        args.Handled = true;
        try
        {
            if (args.MsgID == PacketTypes.ContinueConnecting2)
            {
                if (!player.ReceivedInfo) { player.Kick("登录信息不完整。", true, true); return; }
                if (!string.IsNullOrEmpty(credential.Uuid) && credential.Uuid == player.UUID)
                    Complete(player, credential, true);
                else
                {
                    _pending[player] = credential;
                    player.RequiresPassword = true;
                    NetMessage.SendData((int)PacketTypes.PasswordRequired, player.Index);
                }
                return;
            }
            if (!_pending.Remove(player, out var expected) || expected != credential)
            { player.Kick("登录凭据已变更，请重新连接。", true, true); return; }
            using var reader = new BinaryReader(new MemoryStream(args.Msg.readBuffer, args.Index, Math.Max(0, args.Length - 1)));
            var password = reader.ReadString();
            if (password.Length > 1024 || !Verify(password, credential.PasswordHash))
            { player.Kick("QQ 绑定角色的密码错误，请核对密码后重试。", true, true); return; }
            Complete(player, credential, true);
        }
        catch (Exception error)
        {
            _pending.Remove(player);
            TShock.Log.ConsoleError("[QqBind] 登录失败：" + error.GetType().Name);
            player.Kick("登录验证暂不可用，请稍后重试。", true, true);
        }
    }
    private void OnPreLogin(PlayerPreLoginEventArgs args)
    {
        if (args.Handled || !QqSnapshot.SyncCredentials) return;
        var player = args.Player;
        if (TsWeb.Login.LoginProviders.ResolveOwner("dimensions", player.Name) > 0) return;
        var credential = QqSnapshot.Table.Find(args.LoginName);
        if (credential == null && !IsCredentialUser(player.Name)) return;
        args.Handled = true;
        if (credential == null || !credential.Username.Equals(player.Name, StringComparison.OrdinalIgnoreCase))
        { player.SendErrorMessage("请使用 QQ 绑定的角色名登录。"); return; }
        try
        {
            var valid = string.IsNullOrEmpty(args.Password)
                ? !string.IsNullOrEmpty(credential.Uuid) && credential.Uuid == player.UUID
                : Verify(args.Password, credential.PasswordHash);
            if (!valid)
            {
                player.LoginAttempts++;
                if (TShock.Config.Settings.MaximumLoginAttempts >= 0 && player.LoginAttempts > TShock.Config.Settings.MaximumLoginAttempts)
                    player.Kick("登录失败次数过多，请稍后重试。", true, true);
                else player.SendErrorMessage("QQ 绑定角色的登录凭据不匹配。");
                return;
            }
            Complete(player, credential, false);
        }
        catch { player.SendErrorMessage("登录验证暂不可用，请稍后重试。"); }
    }
    public static bool Verify(string password, string hash)
    {
        if (string.IsNullOrEmpty(hash)) return false;
        // Use the server's BCrypt implementation directly; UserAccount.VerifyPassword can write Users on a work-factor upgrade.
        var reference = typeof(UserAccount).Assembly.GetReferencedAssemblies().FirstOrDefault(a => a.Name?.StartsWith("BCrypt", StringComparison.OrdinalIgnoreCase) == true);
        var type = reference == null ? null : Assembly.Load(reference).GetType("BCrypt.Net.BCrypt");
        var method = type?.GetMethods(BindingFlags.Public | BindingFlags.Static).FirstOrDefault(m => m.Name == "Verify" &&
            m.GetParameters().Length >= 2 && m.GetParameters()[0].ParameterType == typeof(string) && m.GetParameters()[1].ParameterType == typeof(string) &&
            m.GetParameters().Skip(2).All(p => p.HasDefaultValue));
        if (method == null) throw new InvalidOperationException("BCrypt verifier unavailable");
        var values = method.GetParameters().Select(p => p.DefaultValue).ToArray(); values[0] = password; values[1] = hash;
        try { return (bool)method.Invoke(null, values)!; } catch (TargetInvocationException) { return false; }
    }
    private void Complete(TSPlayer player, QqCredential credential, bool joining)
    {
        if (!QqSnapshot.SyncCredentials || QqSnapshot.Table.Find(credential.Username) != credential)
            throw new InvalidOperationException("Credentials changed");
        var now = DateTime.UtcNow;
        var identifiers = new[] { "ip:" + player.IP, "uuid:" + player.UUID, "acc:" + credential.Username, "name:" + player.Name };
        if (TShock.Bans.Bans.Values.Any(b => identifiers.Contains(b.Identifier, StringComparer.OrdinalIgnoreCase) && now >= b.BanDateTime && now < b.ExpirationDateTime))
        { player.Kick("该账号或设备已被封禁。", true, true); return; }
        var account = UserAccountHelper.FindUserAccountByName(credential.Username);
        if (account == null)
        {
            // Local password/UUID are deliberately unusable. QQ authentication always reads the separate table.
            account = new UserAccount { Name = credential.Username, UUID = "", Group = TShock.Config.Settings.DefaultRegistrationGroupName };
            account.CreateBCryptHash(Guid.NewGuid().ToString("N"));
            try { TShock.UserAccounts.AddUserAccount(account); }
            catch (UserAccountExistsException) { }
            account = UserAccountHelper.FindUserAccountByName(credential.Username) ?? throw new InvalidOperationException("Account creation failed");
        }
        var group = TShock.Groups.GetGroupByName(account.Group);
        if (!TShock.Groups.AssertGroupValid(player, group, true)) return;
        if (joining)
        {
            player.DataWhenJoined = new PlayerData(false); player.DataWhenJoined.CopyCharacter(player);
            if (player.State == (int)ConnectionState.AssigningPlayerSlot) player.State = (int)ConnectionState.AwaitingPlayerInfo;
        }
        player.PlayerData = TShock.CharacterDB.GetPlayerData(player, account.ID);
        if (Main.ServerSideCharacter && TShock.CharacterDB.IsSeededAppearanceMissing(player.PlayerData))
        {
            TShock.CharacterDB.SyncSeededAppearance(account, player);
            player.PlayerData = TShock.CharacterDB.GetPlayerData(player, account.ID);
        }
        player.Group = group; player.tempGroup = null; player.Account = account; player.IsLoggedIn = true;
        player.LoginAttempts = 0;
        player.RequiresPassword = false; player.IsDisabledForSSC = false;
        // The client must learn that SSC is enabled before accepting its own inventory packets.
        if (joining) NetMessage.SendData((int)PacketTypes.WorldInfo, player.Index);
        if (Main.ServerSideCharacter)
        {
            if (player.HasPermission(Permissions.bypassssc)) { player.PlayerData.CopyCharacter(player); TShock.CharacterDB.InsertPlayerData(player); }
            player.PlayerData.RestoreCharacter(player);
        }
        player.LoginFailsBySsi = false;
        if (player.HasPermission(Permissions.ignorestackhackdetection)) player.IsDisabledForStackDetection = false;
        if (player.HasPermission(Permissions.usebanneditem)) player.IsDisabledForBannedWearable = false;
        player.SendSuccessMessage("QQ 绑定角色验证通过：" + account.Name);
        PlayerHooks.OnPlayerPostLogin(player);
        // No online table write here. Only the backend snapshot updates an online UUID.
        _ = _sync.ReportLogin(credential, player.UUID);
    }
    public void Dispose()
    {
        _loginProvider.Dispose();
        ServerApi.Hooks.NetGetData.Deregister(_plugin, OnData);
        ServerApi.Hooks.ServerLeave.Deregister(_plugin, OnLeave);
        PlayerHooks.PlayerPreLogin -= OnPreLogin;
        foreach (var player in _pending.Keys) if (player.ConnectionAlive) player.Kick("登录服务已更新，请重新连接。", true, true);
        _pending.Clear();
    }
}
