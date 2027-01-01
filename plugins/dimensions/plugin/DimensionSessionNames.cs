using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebDimensions;

public sealed partial class DimensionsBridge
{
    private void AccountNameCollision(NameCollisionEventArgs args)
    {
        if (!Managed || args.Who < 0 || args.Who >= TShock.Players.Length || TShock.Players[args.Who] == null) return;
        // Native TShock may kick the old player based only on the connecting IP.
        // Defer both that kick and vanilla name rejection until authentication.
        if (connections.Contains(args.Who) || settings.Policy.AllowDirect && settings.Policy.BackupUsers && identities.FindName(args.Name) != null)
            args.Handled = true;
    }

    private void ReleaseLocalName(TSPlayer incoming, Grant grant)
    {
        foreach (var old in TShock.Players)
        {
            if (old == null || ReferenceEquals(old, incoming) || !old.ConnectionAlive ||
                !(old.IsLoggedIn && old.Account?.ID == grant.LocalId || string.Equals(old.Name, grant.Name, StringComparison.Ordinal))) continue;
            // Offline local-SSC takeover must save before the new connection
            // loads the character. Shared SSC was flushed and fenced centrally.
            if (old.IsLoggedIn && Main.ServerSideCharacter && settings.Policy.ArchiveGroupId.Length == 0 && !old.SaveServerCharacter())
                throw new InvalidOperationException("旧会话本地角色保存失败，暂时不能交接账号。");
            old.IsLoggedIn = false;
            authenticated.Remove(old.Index); pendingDirect.Remove(old); challengedDirect.Remove(old);
            old.Kick("账号已在另一连接验证登录，本次会话已结束。", true, true);
        }
    }
}
