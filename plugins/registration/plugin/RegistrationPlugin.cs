using System.Reflection;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TsWeb.Login;

namespace TsWebRegistration;

[ApiVersion(2, 1)]
public sealed class RegistrationPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "TsWebRegistration";
    public override string Author => "TSWeb";
    public override string Description => "注册登录控制与白名单准入";
    public override Version Version => new(2, 0, 9);
    private readonly RegistrationConfigStore _config = new(() => TShock.SavePath);
    private OrdinaryLogin? _login;
    private IDisposable? _sessionPolicy;
    private RegistrationPolicy? _policy;
    private Command? _command;
    private readonly List<Command> _original = new();
    private readonly HashSet<RestCommand> _routes = new();
    public override void Initialize()
    {
        _config.Load();
        _policy = new RegistrationPolicy(() => _config.Current.Mode);
        _login = new OrdinaryLogin(() => _config.Current);
        _sessionPolicy = SessionPolicies.Publish("registration", (index, action) => {
            var player = index >= 0 && index < TShock.Players.Length ? TShock.Players[index] : null;
            if (action == "challenge" && (player == null || !_login.Challenge(player))) throw new InvalidOperationException("此连接当前不能重新发起密码验证，请刷新状态");
            if (action == "login" && (player == null || !_login.AllowOnce(player))) throw new InvalidOperationException("当前连接不能设置一次性放行，请刷新状态");
            return new() { ["mode"] = _config.Current.Mode, ["available"] = RegistrationPolicy.QqProviderMissing ? "0" : "1", ["challenge"] = _config.Current.LoginFix && player != null && player.State < 3 ? "1" : "0", ["adminAllowed"] = player != null && _login.IsAllowed(player) ? "1" : "0" };
        });
        ServerApi.Hooks.NetGetData.Register(this, OnData, int.MaxValue);
        ServerApi.Hooks.ServerLeave.Register(this, OnLeave);
        _original.AddRange(Commands.ChatCommands.Where(c => c.Names.Contains("register") || c.Names.Contains("reg")));
        foreach (var command in _original) Commands.ChatCommands.Remove(command);
        // Retain native command permission and execution checks for ordinary manual registrations.
        _command = new Command(_original.SelectMany(c => c.Permissions).Distinct().ToList(), Register, "register", "reg");
        Commands.ChatCommands.Add(_command);
        AddRoute(new SecureRestCommand("/data/registration/config", _ => Config(), "data.rest.invsee"));
        AddRoute(new SecureRestCommand("/data/registration/config/set", SetConfig, "data.rest.invsee"));
        AddRoute(new SecureRestCommand("/data/registration/password-message", _ => PasswordMessage(), "data.rest.invsee"));
        AddRoute(new SecureRestCommand("/data/registration/password-message/set", SetPasswordMessage, "data.rest.invsee"));
    }
    private void AddRoute(RestCommand command) { _routes.Add(command); TShock.RestApi.Register(command); }
    private void OnData(GetDataEventArgs args)
    {
        _policy?.OnData(args);
        if (!args.Handled) _login?.OnData(args);
    }
    private void OnLeave(LeaveEventArgs args) => _login?.Forget(args.Who);
    private object Config() => new { status = "200", mode = _config.Current.Mode, qqProvider = LoginProviders.Contains("qq-bind"), qqProviderMissing = RegistrationPolicy.QqProviderMissing };
    private object PasswordMessage() { var config = _config.Current; return new { status = "200", kickPasswordMessage = config.KickPasswordMessage, enabled = config.LoginFix }; }
    private object SetConfig(RestRequestArgs args)
    {
        var mode = args.Parameters["mode"];
        if (mode is not ("default" or "auto" or "block")) return new { status = "400", error = "无效的注册模式" };
        try { _config.Update(mode: mode); return Config(); }
        catch { return new { status = "500", error = "配置保存失败，原设置保持不变" }; }
    }
    private object SetPasswordMessage(RestRequestArgs args)
    {
        var text = args.Parameters["kickPasswordMessage"];
        if (string.IsNullOrWhiteSpace(text) || text.Length > 2000) return new { status = "400", error = "踢出提示须为 1–2000 字的文本" };
        var enabled = args.Parameters["enabled"];
        if (enabled != null && !bool.TryParse(enabled, out _)) return new { status = "400", error = "无效的登录验证开关" };
        try { _config.Update(text: text, loginFix: enabled == null ? null : bool.Parse(enabled)); return PasswordMessage(); }
        catch { return new { status = "500", error = "配置保存失败，原设置保持不变" }; }
    }
    private void Register(CommandArgs args)
    {
        // Native /register accepts a separate account name only in this configuration.
        var name = args.Parameters.Count == 2 && TShock.Config.Settings.AllowRegisterAnyUsername ? args.Parameters[0] : args.Player.Name;
        if (_policy?.CanRegister(args.Player.Name) != true || !_policy.CanRegister(name))
        { args.Player.SendErrorMessage(LoginProviders.Resolve(args.Player.Name) != 0 || LoginProviders.Resolve(name) != 0 ? "此角色或目标用户名由 QQ 登录验证接管，请重新连接并完成验证。" : "当前注册模式不允许手动注册。"); return; }
        var original = _original.FirstOrDefault(c => c.Names.Contains("register")) ?? _original.FirstOrDefault();
        if (original == null) { args.Player.SendErrorMessage("原生注册命令不可用，请联系管理员。"); return; }
        original.CommandDelegate(args);
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            ServerApi.Hooks.NetGetData.Deregister(this, OnData);
            ServerApi.Hooks.ServerLeave.Deregister(this, OnLeave);
            _login?.Clear();
            _sessionPolicy?.Dispose();
            // Restore only when this instance still owns the command slot.
            if (_command != null && Commands.ChatCommands.Remove(_command))
                foreach (var original in _original)
                    if (!Commands.ChatCommands.Any(c => c.Names.Intersect(original.Names).Any())) Commands.ChatCommands.Add(original);
            var field = typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic);
            if (field?.GetValue(TShock.RestApi) is List<RestCommand> routes) routes.RemoveAll(c => _routes.Contains(c));
            _routes.Clear(); _original.Clear();
        }
        base.Dispose(disposing);
    }
}
