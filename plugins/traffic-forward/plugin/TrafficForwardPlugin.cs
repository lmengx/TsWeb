using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Web;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TrafficForward;

[ApiVersion(2, 1)]
public sealed class TrafficForwardPlugin : TerrariaPlugin
{
#if STANDALONE
    public override string Name => "PortRouter";
#else
    public override string Name => "TsWebTrafficForward";
#endif
    public override string Author => "TSWeb";
    public override string Description => "流量转发：游戏端口 HTTP 与认证 SSH；console 输入 pr 进入独立菜单";
    public override Version Version => new(1, 0, 1);
    private RouterStore store = null!;
    private RouterEngine engine = null!;
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private readonly object gate = new();
    private bool active;
    private RouterConsoleMenu? consoleMenu;
    public TrafficForwardPlugin(Main game) : base(game) { Order = 1000; }
    public override void Initialize()
    {
        if (ServerApi.Plugins.Any(p => !ReferenceEquals(p.Plugin, this) && p.Plugin.Name is "PortRouter" or "TsWebTrafficForward"))
            throw new InvalidOperationException("流量转发与旧 PortRouter、另一版本 DLL 只能启用一个；请先移除冲突插件并重启");
        store = new RouterStore(Path.Combine(TShock.SavePath, "TrafficForward", "config.json"));
        engine = new(store, () => TShock.Config.Settings.RestApiPort) { GamePort = Netplay.ListenPort };
        consoleMenu = new(store, engine, Save, Console.Out); active = true;
        try
        {
            OTAPI.Hooks.Netplay.CreateTcpListener += CreateListener;
            ServerApi.Hooks.ServerCommand.Register(this, ConsoleCommand, int.MaxValue);
            AddRoute("/data/traffic-forward/status", _ => engine.Snapshot());
            AddRoute("/data/traffic-forward/probe", _ => engine.ProbeAsync().GetAwaiter().GetResult());
            AddRoute("/data/traffic-forward/config", args => {
                var form = Form(args);
                var config = JsonSerializer.Deserialize<RouterSettings>(form["config"] ?? "", RouterStore.Json) ?? throw new ArgumentException("缺少配置");
                ValidatePorts(config);
                engine.Change(() => { store.Save(config, form["expectedRevision"] ?? ""); return true; });
                return engine.Snapshot();
            }, true);
            AddRoute("/data/traffic-forward/credential", args => {
                var form = Form(args); var secret = engine.Change(() => store.Rotate(form["expectedRevision"] ?? ""));
                return new { status = "200", secret, snapshot = engine.Snapshot() };
            }, true);
            AddRoute("/data/traffic-forward/disconnect", args => {
                var form = Form(args); return new { status = "200", disconnected = engine.Disconnect(form["id"] ?? "") };
            }, true);
            TShock.Log.ConsoleInfo("[流量转发] 已注册监听器。console 输入 pr / portrouter 进入菜单。首次安装需在 TShock 开始监听前加载；晚加载时状态会提示重启。");
        }
        catch { Cleanup(); throw; }
    }
    private void ValidatePorts(RouterSettings config)
    {
        config.Validate();
        var http = config.HttpPort == 0 ? TShock.Config.Settings.RestApiPort : config.HttpPort;
        if (http == Netplay.ListenPort || config.SshPort == Netplay.ListenPort) throw new ArgumentException("HTTP / SSH 目标不能指向游戏端口本身");
    }
    private void CreateListener(object? sender, OTAPI.Hooks.Netplay.CreateTcpListenerEventArgs args) => args.Result = new RouterSocket(engine);
    private void AddRoute(string path, Func<RestRequestArgs, object> handler, bool post = false)
    {
        var route = new SecureRestCommand(path, args => {
            lock (gate)
            {
                if (!active) return Response(new { status = "503", error = "流量转发已卸载" });
                if (post && !string.Equals(args.Request?.Method, "POST", StringComparison.OrdinalIgnoreCase)) return Response(new { status = "405", error = "该操作仅允许 POST" });
                try { return Response(handler(args)); }
                catch (InvalidOperationException ex) { return Response(new { status = "409", error = ex.Message }); }
                catch (Exception ex) when (ex is ArgumentException or JsonException) { return Response(new { status = "400", error = ex.Message }); }
                catch (Exception ex) { TShock.Log.ConsoleError("[流量转发] " + ex.Message); return Response(new { status = "500", error = "操作未确认完成，请重新读取状态" }); }
            }
        }, "tshock.rest.manage");
        TShock.RestApi.Register(route); routes.Add(route);
    }
    private static RestObject Response(object value)
    {
        var response = new RestObject();
        foreach (var item in RestWire.Normalize(value)) response[item.Key] = item.Value!;
        return response;
    }
    private static System.Collections.Specialized.NameValueCollection Form(RestRequestArgs args)
    {
        var request = args.Request ?? throw new ArgumentException("缺少请求体");
        if (!string.Equals(request.ContentType?.Value, "application/x-www-form-urlencoded", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("请求须使用表单编码");
        if (request.Form != null) return new System.Collections.Specialized.NameValueCollection { ["config"] = request.Form["config"], ["expectedRevision"] = request.Form["expectedRevision"], ["id"] = request.Form["id"] };
        var body = request.Body; var position = body.CanSeek ? body.Position : 0;
        try
        {
            if (body.CanSeek) body.Position = 0;
            using var reader = new StreamReader(body, Encoding.UTF8, true, 1024, leaveOpen: true);
            var text = reader.ReadToEnd(); if (text.Length > 32768) throw new ArgumentException("请求体过长");
            return HttpUtility.ParseQueryString(text);
        }
        finally { if (body.CanSeek) body.Position = position; }
    }
    private void ConsoleCommand(CommandEventArgs args)
    {
        lock (gate) { if (active && consoleMenu?.Handle(args.Command) == true) args.Handled = true; }
    }
    private void Save(RouterSettings config) { ValidatePorts(config); engine.Change(() => { store.Save(config, store.Revision); return true; }); }
    private void Cleanup()
    {
        active = false; consoleMenu = null;
        OTAPI.Hooks.Netplay.CreateTcpListener -= CreateListener;
        ServerApi.Hooks.ServerCommand.Deregister(this, ConsoleCommand);
        engine?.Dispose();
        if (typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(TShock.RestApi) is List<RestCommand> list) list.RemoveAll(routes.Contains);
        routes.Clear();
    }
    protected override void Dispose(bool disposing) { if (disposing) lock (gate) Cleanup(); base.Dispose(disposing); }
}
