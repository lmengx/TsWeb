using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace AntiAngel;

[ApiVersion(2, 1)]
public sealed class AntiAngelPlugin : TerrariaPlugin
{
    public override string Author => "lmx12330";
    public override string Description => "TerraAngel 隐藏存在感指纹检测";
    public override string Name => "antiangel";
    public override Version Version => new(1, 0, 1, 0);
    private Detector? _detector;
    private Command? _command;

    public AntiAngelPlugin(Main game) : base(game) { }

    public override void Initialize()
    {
        if (_detector != null) return;
        var detector = new Detector();
        try
        {
            detector.Initialize();
            _command = new Command("antiangel.admin", HandleCommand, "antiangel")
            { HelpText = "TerraAngel 指纹检测：on/off/status/reload" };
            Commands.ChatCommands.Add(_command);
            _detector = detector;
        }
        catch
        {
            if (_command != null) Commands.ChatCommands.Remove(_command);
            _command = null;
            detector.Dispose();
            throw;
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            if (_command != null) Commands.ChatCommands.Remove(_command);
            _command = null;
            _detector?.Dispose();
            _detector = null;
        }
        base.Dispose(disposing);
    }

    private void HandleCommand(CommandArgs args)
    {
        var detector = _detector;
        if (detector == null) { args.Player.SendErrorMessage("[antiangel] 检测尚未就绪"); return; }
        string sub = args.Parameters.Count > 0 ? args.Parameters[0].ToLowerInvariant() : "status";
        if (sub == "reload")
        {
            if (detector.LoadConfig()) args.Player.SendSuccessMessage("[antiangel] 配置已重载");
            else args.Player.SendErrorMessage("[antiangel] 重载失败，保留当前配置，请检查日志");
        }
        else if (sub is "on" or "off")
        {
            bool previous = detector.Config.Enabled;
            detector.Config.Enabled = sub == "on";
            if (detector.SaveConfig()) args.Player.SendSuccessMessage($"[antiangel] 检测已{(detector.Config.Enabled ? "开启" : "关闭")}");
            else
            {
                detector.Config.Enabled = previous;
                args.Player.SendErrorMessage("[antiangel] 保存失败，保留原状态，请检查日志");
            }
        }
        else
        {
            var config = detector.Config;
            args.Player.SendInfoMessage($"[antiangel] 检测:{config.Enabled} 踢出:{config.Kick} 广播:{config.Broadcast}");
            args.Player.SendInfoMessage("[antiangel] /antiangel on|off|status|reload；仅检测已知指纹，不能识别所有修改客户端");
        }
    }
}
