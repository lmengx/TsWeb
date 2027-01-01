using TShockAPI;
using TsWeb.Names;

namespace TsWebDimensions;

public sealed partial class DimensionsBridge
{
    private void AccountPlayerInfo(object? sender, GetDataHandlers.PlayerInfoEventArgs args)
    {
        // Keep admission local, including direct connections during a center outage.
        if (!Managed) return;
        var reason = PlayerNamePolicy.Rejection(args.Name);
        if (reason is null) return;
        args.Handled = true;
        args.Player.Kick("用户名被拒绝：" + reason, force: true, silent: true);
    }
}
