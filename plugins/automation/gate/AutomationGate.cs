using System.Text.Json;
using Terraria;
using Terraria.Localization;
using TerrariaApi.Server;

namespace TSWebAutomation;

[ApiVersion(2, 1)]
public sealed class AutomationGate : TerrariaPlugin
{
    public override string Name => "TSWebMaintenance";
    public override string Author => "TSWeb";
    public override Version Version => new(2, 0, 0);
    private static readonly string Marker = Path.Combine(AppContext.BaseDirectory, ".tsweb-maintenance");
    private bool registered;

    public AutomationGate(Main game) : base(game) { Order = int.MinValue; }
    public override void Initialize()
    {

        ServerApi.Hooks.NetGetData.Register(this, Handshake, int.MaxValue);
        ServerApi.Hooks.ServerJoin.Register(this, Join, int.MaxValue);
        registered = true;
    }
    private static bool Allowed() => !File.Exists(Marker);
    private void Handshake(GetDataEventArgs args)
    {
        if (args.MsgID != PacketTypes.ConnectRequest || Allowed()) return;
        args.Handled = true;
        NetMessage.BootPlayer(args.Msg.whoAmI, NetworkText.FromLiteral("服务器维护中"));
    }
    private void Join(JoinEventArgs args)
    {
        if (Allowed()) return;
        args.Handled = true;
        NetMessage.BootPlayer(args.Who, NetworkText.FromLiteral("服务器维护中"));
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing && registered)
        {
            ServerApi.Hooks.NetGetData.Deregister(this, Handshake);
            ServerApi.Hooks.ServerJoin.Deregister(this, Join);
        }
        base.Dispose(disposing);
    }
}
