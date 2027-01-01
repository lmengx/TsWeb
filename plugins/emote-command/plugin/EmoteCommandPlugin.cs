using System.Reflection;
using System.Text;
using System.Web;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;

namespace TsWebEmoteCommand;

[ApiVersion(2, 1)]
public sealed class EmoteCommandPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "TsWebEmoteCommand";
    public override string Author => "TSWeb";
    public override string Description => "表情触发玩家指令，支持顺序执行、共享冷却及规则权限";
    public override Version Version => new(1, 0, 2);
    private readonly object lifecycle = new();
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private EmoteConfigStore store = null!;
    private EmoteRunner<TSPlayer> runner = null!;
    private bool active;
    private bool permissionSubscribed;
    private string? reloadError;
    public override void Initialize()
    {
        lock (lifecycle)
        {
            if (active) return;
            store = new(TShock.SavePath); store.Load();
            runner = new(() => store.Current.Config, Execute, ex => TShock.Log.ConsoleError("[EmoteCommand] 指令执行失败：" + ex.Message));
            active = true;
            try
            {
                GetDataHandlers.Emoji.Register(OnEmoji);
                ServerApi.Hooks.ServerLeave.Register(this, OnLeave);
                GeneralHooks.ReloadEvent += OnReload;
                PlayerHooks.PlayerPermission += OnPermission;
                permissionSubscribed = true;
                AddRoute("/data/emote-command/config", _ => Snapshot());
                AddRoute("/data/emote-command/config/set", SetConfig);
            }
            catch { Cleanup(); throw; }
        }
    }
    private void AddRoute(string path, Func<RestRequestArgs, object> handler)
    {
        var command = new SecureRestCommand(path, args => {
            lock (lifecycle)
            {
                if (!active) return new { status = "503", error = "表情指令已停用" };
                try { return handler(args); }
                catch (EmoteException ex) { return new { status = ex.Status.ToString(), error = ex.Message }; }
                catch (Exception ex) { TShock.Log.ConsoleError("[EmoteCommand] 配置操作失败：" + ex.Message); return new { status = "500", error = "配置读写失败，未确认保存成功，请重新读取核对" }; }
            }
        }, "tsweb.emote-command.manage");
        TShock.RestApi.Register(command); routes.Add(command);
    }
    private static bool IsLegacy(Type type) => type.FullName == "TShockData.TShockData" && type.Assembly.GetType("TShockData.EmoteCommandManager", false) != null;
    private string? Conflict() => ServerApi.Plugins.Any(p => !ReferenceEquals(p.Plugin, this) && IsLegacy(p.Plugin.GetType()))
        ? "旧版 TSWeb 的表情指令仍在运行。请先卸载旧版 TSWeb，避免重复执行；本插件已暂停触发。" : null;
    private object Snapshot()
    {
        var current = store.Current;
        return new { status = "200", config = current.Config, revision = current.Revision,
            warning = Conflict() ?? reloadError ?? "" };
    }
    private object SetConfig(RestRequestArgs args)
    {
        var (json, revision) = WriteParameters(args);
        if (revision.Length != 64 || revision.Any(c => !char.IsAsciiHexDigit(c))) throw new EmoteException(400, "请先读取配置后再保存");
        store.Save(json, revision); reloadError = null;
        return Snapshot();
    }
    private static (string Config, string Revision) WriteParameters(RestRequestArgs args)
    {
        var request = args.Request;
        if (request != null && string.Equals(request.Method, "POST", StringComparison.OrdinalIgnoreCase))
        {
            if (!string.Equals(request.ContentType?.Value, "application/x-www-form-urlencoded", StringComparison.OrdinalIgnoreCase))
                throw new EmoteException(400, "保存请求须使用表单编码");
            if (request.Form != null) return (request.Form["config"] ?? "", request.Form["expectedRevision"] ?? "");
            // TShock 直接使用 HttpListener，不会自动启用 HttpServer 的表单解码器。
            // 从 body 读取，避免整份配置受 URL 长度限制；只解码一次，保留指令中的 % 和 +。
            var body = request.Body;
            var position = body.CanSeek ? body.Position : 0;
            try
            {
                if (body.CanSeek) body.Position = 0;
                using var reader = new StreamReader(body, Encoding.UTF8, true, 1024, leaveOpen: true);
                var form = HttpUtility.ParseQueryString(reader.ReadToEnd());
                return (form["config"] ?? "", form["expectedRevision"] ?? "");
            }
            finally { if (body.CanSeek) body.Position = position; }
        }
        return (args.Parameters["config"] ?? "", args.Parameters["expectedRevision"] ?? "");
    }
    private void OnEmoji(object? sender, GetDataHandlers.EmojiEventArgs e)
    {
        lock (lifecycle)
        {
            if (!active || e.Handled || e.Player == null || e.Player.Index != e.PlayerIndex || Conflict() != null) return;
            // 不借助“忽略权限”绕过发送表情自身的权限。
            if (!e.Player.HasPermission("tshock.sendemoji")) return;
            runner.Trigger(e.Player.Index, e.Player, e.Player.Name, e.EmojiID);
        }
    }
    private static void Execute(TSPlayer player, string command, bool ignorePermission)
    {
        if (ignorePermission) PermissionScope.Run(player, () => Commands.HandleCommand(player, command));
        else Commands.HandleCommand(player, command);
    }
    private void OnPermission(PlayerPermissionEventArgs args) => PermissionScope.OnPermission(args);
    private void OnLeave(LeaveEventArgs args) { lock (lifecycle) if (active) runner.Forget(args.Who); }
    private void OnReload(ReloadEventArgs args)
    {
        lock (lifecycle)
        {
            if (!active) return;
            try { store.Load(); reloadError = null; }
            catch (Exception ex) { reloadError = "重新读取配置失败，仍使用上次有效设置"; TShock.Log.ConsoleError("[EmoteCommand] " + reloadError + "：" + ex.Message); }
        }
    }
    private void Cleanup()
    {
        if (!active) return;
        active = false;
        GetDataHandlers.Emoji.UnRegister(OnEmoji);
        ServerApi.Hooks.ServerLeave.Deregister(this, OnLeave);
        GeneralHooks.ReloadEvent -= OnReload;
        if (permissionSubscribed)
        {
            PlayerHooks.PlayerPermission -= OnPermission;
            permissionSubscribed = false;
        }
        runner?.Clear();
        if (typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(TShock.RestApi) is List<RestCommand> list)
            list.RemoveAll(c => routes.Contains(c));
        routes.Clear();
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing) lock (lifecycle) Cleanup();
        base.Dispose(disposing);
    }
}
