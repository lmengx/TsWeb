using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TsWeb.Names;

namespace NameGuard;

[ApiVersion(2, 1)]
public sealed class NameGuardPlugin : TerrariaPlugin
{
    public override string Name => "NameGuard";
    public override string Author => "TSWeb";
    public override string Description => "拒绝完整保留名、单个星号名称、控制符和不可见格式字符玩家名";
    public override Version Version => new(1, 0, 1);
    private bool registered;

    public NameGuardPlugin(Main game) : base(game) { }
    public override void Initialize()
    {
        if (registered) return;
        GetDataHandlers.PlayerInfo.Register(OnPlayerInfo, HandlerPriority.Highest, gethandled: true);
        registered = true;
    }
    private void OnPlayerInfo(object? sender, GetDataHandlers.PlayerInfoEventArgs args)
    {
        // Use the parsed packet name before TShock assigns it or registration runs.
        // Never resolve a victim by the packet's claimed PlayerId.
        var reason = PlayerNamePolicy.Rejection(args.Name);
        if (reason is null) return;
        args.Handled = true;
        args.Player.Kick("用户名被拒绝：" + reason, force: true, silent: true);
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing && registered)
        {
            GetDataHandlers.PlayerInfo.UnRegister(OnPlayerInfo);
            registered = false;
        }
        base.Dispose(disposing);
    }
}
