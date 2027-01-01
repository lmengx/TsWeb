using System.Collections.Concurrent;
using System.Reflection;
using System.Text;
using System.Web;
using Newtonsoft.Json;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebShopUI;

public sealed class ShopException(int status, string message) : Exception(message)
{ public int Status { get; } = status; }

[ApiVersion(2, 1)]
public sealed class ShopUIPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "TsWebShopUI";
    public override string Author => "TSWeb";
    public override string Description => "独立虚拟旅商商店、四十格布局与进度条件";
    public override Version Version => new(1, 1, 7);
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private readonly ConcurrentQueue<Pending> queue = new();
    private readonly object lifecycle = new();
    private volatile bool active, started;
    private Command? command;
    private string? startError;
    private sealed class Pending(ShopUIConfig config, string revision)
    {
        public readonly ShopUIConfig Config = config;
        public readonly string Revision = revision;
        public readonly TaskCompletionSource<object> Completion = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public int State; // 0 queued, 1 executing, 2 cancelled
    }
    public override void Initialize()
    {
        lock (lifecycle)
        {
            if (active) return;
            if (ServerApi.Plugins.Any(p => !ReferenceEquals(p.Plugin, this) &&
                p.Plugin.GetType().Assembly.GetType("TShockData.ShopUICore", false) != null))
                throw new InvalidOperationException("旧版 TSWeb 商店仍在运行，请先移除旧版商店模块，避免重复钩子和命令");
            active = true;
            try
            {
                ServerApi.Hooks.GameUpdate.Register(this, Update);
                Main.OnTickForThirdPartySoftwareOnly += Tick;
                AddRoute("/data/shopui/config", _ => Snapshot());
                AddRoute("/data/shopui/config/set", Save);
                AddRoute("/data/shopui/status", _ => Snapshot());
            }
            catch { Cleanup(); throw; }
        }
    }
    private void Tick() => Update(EventArgs.Empty);
    private void Update(EventArgs args)
    {
        lock (lifecycle)
        {
            if (!active) return;
            if (!started && startError == null)
            {
                try
                {
                    ShopUICore.Initialize(this);
                    command = new Command("", ShopUICore.HandleCommand, "shopui", "旅商");
                    Commands.ChatCommands.Add(command);
                    started = true;
                }
                catch (Exception ex) { startError = ex.Message; ShopUICore.Dispose(); TShock.Log.ConsoleError("[ShopUI] 初始化失败：" + ex.Message); }
            }
            while (queue.TryDequeue(out var pending))
            {
                if (Interlocked.CompareExchange(ref pending.State, 1, 0) != 0) continue;
                try
                {
                    if (!started) throw new ShopException(503, startError ?? "游戏服尚未就绪");
                    ShopUIConfigManager.Commit(pending.Config, pending.Revision);
                    pending.Completion.TrySetResult(Snapshot());
                }
                catch (ShopException ex) { pending.Completion.TrySetResult(new { status = ex.Status.ToString(), error = ex.Message }); }
                catch (Exception ex) { TShock.Log.ConsoleError("[ShopUI] 保存失败：" + ex); pending.Completion.TrySetResult(new { status = "500", error = "保存或应用失败，请重新读取核对：" + ex.Message }); }
            }
        }
    }
    private object Snapshot()
    {
        if (!started) return new { status = "503", error = startError ?? "游戏服尚未就绪，请稍后重试" };
        if (ShopUIConfigManager.LoadError != null) return new { status = "503", error = ShopUIConfigManager.LoadError };
        // A single snapshot keeps its config and revision consistent during concurrent saves.
        var config = ShopUIConfigManager.GetConfig();
        var revision = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(config)))).ToLowerInvariant();
        return new { status = "200", plugin = "TsWebShopUI", version = Version.ToString(), config, revision, warning = "" };
    }
    private object Save(RestRequestArgs args)
    {
        var (json, revision) = WriteParameters(args);
        if (json.Length > 2_000_000 || revision.Length != 64 || revision.Any(c => !char.IsAsciiHexDigit(c)))
            return new { status = "400", error = "配置过大或缺少有效配置版本" };
        ShopUIConfig incoming;
        try { incoming = JsonConvert.DeserializeObject<ShopUIConfig>(json) ?? throw new JsonException("配置为空"); }
        catch (JsonException) { return new { status = "400", error = "配置 JSON 无效" }; }
        var pending = new Pending(incoming, revision);
        queue.Enqueue(pending);
        if (pending.Completion.Task.Wait(8000)) return pending.Completion.Task.Result;
        // Cancel only work that has not begun, so a timed-out queued request cannot apply later.
        if (Interlocked.CompareExchange(ref pending.State, 2, 0) == 0)
            return new { status = "504", error = "游戏主线程未响应，本次修改已取消，草稿仍保留" };
        return new { status = "504", error = "保存尚未确认，请重新读取核对后再操作" };
    }
    private void AddRoute(string path, Func<RestRequestArgs, object> handler)
    {
        if (typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(TShock.RestApi) is List<RestCommand> list && list.Any(c => c.UriTemplate == path))
            throw new InvalidOperationException("商店 REST 路由已被其他插件占用：" + path);
        var route = new SecureRestCommand(path, args => {
            if (!active) return new { status = "503", error = "虚拟商店插件已停用" };
            try { return handler(args); }
            catch (Exception ex) { TShock.Log.ConsoleError("[ShopUI] REST 操作失败：" + ex.Message); return new { status = "500", error = "虚拟商店操作失败" }; }
        }, "data.rest.invsee");
        TShock.RestApi.Register(route); routes.Add(route);
    }
    private static (string Config, string Revision) WriteParameters(RestRequestArgs args)
    {
        var request = args.Request;
        if (request != null && string.Equals(request.Method, "POST", StringComparison.OrdinalIgnoreCase))
        {
            if (!string.Equals(request.ContentType?.Value, "application/x-www-form-urlencoded", StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("保存请求须使用表单编码");
            if (request.Form != null) return (request.Form["config"] ?? "", request.Form["expectedRevision"] ?? "");
            var body = request.Body; var position = body.CanSeek ? body.Position : 0;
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
    private void Cleanup()
    {
        active = false;
        ServerApi.Hooks.GameUpdate.Deregister(this, Update);
        Main.OnTickForThirdPartySoftwareOnly -= Tick;
        if (command != null) Commands.ChatCommands.Remove(command);
        command = null;
        ShopUICore.Dispose(); started = false;
        while (queue.TryDequeue(out var p)) { Interlocked.Exchange(ref p.State, 2); p.Completion.TrySetResult(new { status = "503", error = "插件已停用，修改已取消" }); }
        if (typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(TShock.RestApi) is List<RestCommand> list) list.RemoveAll(c => routes.Contains(c));
        routes.Clear();
    }
    protected override void Dispose(bool disposing) { if (disposing) lock (lifecycle) Cleanup(); base.Dispose(disposing); }
}
