using System.Reflection;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Newtonsoft.Json.Serialization;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebHistory;

[ApiVersion(2, 1)]
public sealed class HistoryPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "TsWebHistory";
    public override string Author => "TSWeb";
    public override string Description => "地图编辑审计、冲突预览和框选回退";
    public override Version Version => new(HistoryEngine.ReleaseVersion);
    private HistoryEngine? engine; private EditCapture? capture;
    private HistoryCommands? commands;
    private readonly HashSet<RestCommand> routes = new();
    private static readonly JsonSerializer Serializer = JsonSerializer.Create(new JsonSerializerSettings { ContractResolver = new CamelCasePropertyNamesContractResolver() });
    public override void Initialize()
    {
        try
        {
            engine = new(Path.Combine(TShock.SavePath, "TSWeb", "history", "history.sqlite"), backgroundUpgrade: true);
            capture = new(engine.Capture, engine.Fault, engine.HasWatchedUnits);
            commands = new(engine);
            ServerApi.Hooks.GameUpdate.Register(this, Update); Main.OnTickForThirdPartySoftwareOnly += Tick;
            foreach (var endpoint in new[] { "retention", "retention/set", "retention/split", "retention/prune", "retry", "status", "players", "catalog", "query", "area", "task", "events", "preview", "execute", "cancel", "undo" })
            {
                var action = endpoint; var route = new SecureRestCommand("/data/history/" + action, args => Handle(action, args), action is "retention/set" or "retention/split" or "retention/prune" or "retry" ? "history.manage" : action is "preview" or "execute" or "cancel" or "undo" ? "history.rollback" : "history.read");
                TShock.RestApi.Register(route); routes.Add(route);
            }
        }
        catch { Dispose(); throw; }
    }
    private void Update(EventArgs _) => Tick();
    private void Tick() { capture?.Tick(); engine?.Tick(); commands?.Tick(); }
    private object Handle(string action, RestRequestArgs args)
    {
        try
        {
            var form = args.Request.Method == "POST" ? HistoryForm.Read(args.Request.Body) : new Dictionary<string, string>();
            string P(string name, string fallback = "") => form.GetValueOrDefault(name) ?? args.Parameters[name] ?? fallback;
            int N(string name, int fallback = 0) => int.TryParse(P(name), out var n) ? n : fallback;
            JObject Body() { var text = P("payload", "{}"); if (text.Length > 200000) throw new ArgumentException("请求过大"); return JObject.Parse(text); }
            var owner = P("owner"); if (owner.Length is < 16 or > 128) throw new ArgumentException("缺少可信操作身份，请从 TSWeb 访问");
            if (action is "retention/set" or "retention/split" or "retention/prune" or "retry" or "query" or "area" or "preview" or "execute" or "cancel" or "undo" && args.Request.Method != "POST") return new { status = "405", error = "此端点需要 POST 请求" };
            var e = engine ?? throw new InvalidOperationException("插件已经停止");
            if (e.Migrating && action != "status") throw new InvalidOperationException("旧库迁移尚未完成，请稍后重试");
            object result = action switch
            {
                "status" => e.Status(),
                "retry" => e.Retry(owner),
                "retention" => e.Retention(),
                "retention/set" => throw new ArgumentException("旧版设置不适用于分库，请升级面板后刷新"),
                "retention/split" => StorageSettings(e, Body()),
                "retention/prune" => e.PruneExpired(owner, Body()),
                "players" => e.Players(owner),
                "catalog" => e.Catalog(owner),
                "task" => e.Poll(owner, P("taskId")),
                "events" => e.Events(owner, P("queryId"), N("offset")),
                "query" => e.Query(owner, Body().ToObject<Filter>() ?? throw new ArgumentException("查询条件无效")),
                "area" => Area(e, owner, Body()),
                "preview" => Preview(e, owner, Body()),
                "execute" => Execute(e, owner, Body(), P("actor", owner)),
                "cancel" => e.Cancel(owner, Body().Value<string>("taskId") ?? ""),
                "undo" => e.Undo(owner, Body().Value<string>("taskId") ?? ""),
                _ => throw new KeyNotFoundException()
            };
            lock (Serializer) return JToken.FromObject(result, Serializer);
        }
        catch (Exception ex) { return new { status = ex is KeyNotFoundException ? "404" : ex is ArgumentException || ex is JsonException ? "400" : "409", error = ex.Message }; }
    }
    private static object StorageSettings(HistoryEngine e, JObject b)
    {
        if (b["retentionDays"] is not JValue { Type: JTokenType.Integer } days || days.Value<long>() is < 1 or > 3650) throw new ArgumentException("自动清除时间须为 1 至 3650 天的整数");
        int? size = null;
        if (b.TryGetValue("maxDatabaseSizeMB", out var token))
        {
            if (token.Type != JTokenType.Integer || token.Value<long>() is < 1 or > 1048576) throw new ArgumentException("数据库上限须为 1 至 1048576 MB 的整数");
            size = token.Value<int>();
        }
        if (size == null || b["chest"] is not JObject box ||
            box["retentionDays"] is not JValue { Type: JTokenType.Integer } chestDays || chestDays.Value<long>() is < 1 or > 3650 ||
            box["maxDatabaseSizeMB"] is not JValue { Type: JTokenType.Integer } chestSize || chestSize.Value<long>() is < 1 or > 1048576)
            throw new ArgumentException("请使用支持分库设置的面板，填写地图和箱子的保留天数及容量");
        return e.SetRetention(days.Value<int>(), size, chestDays.Value<int>(), chestSize.Value<int>());
    }
    private static object Area(HistoryEngine e, string owner, JObject b) => e.Area(owner, b.Value<string>("queryId") ?? "", b["bounds"]?.ToObject<Box>() ?? throw new ArgumentException("缺少框选范围"));
    private static object Preview(HistoryEngine e, string owner, JObject b) => e.Preview(owner, b.Value<string>("queryId") ?? "", b["bounds"]?.ToObject<Box>() ?? throw new ArgumentException("缺少框选范围"), b["eventIds"]?.ToObject<long[]>(), b["groupIds"]?.ToObject<string[]>(), b["chestEdits"]?.ToObject<ChestPick[]>());
    private static object Execute(HistoryEngine e, string owner, JObject b, string actor) => e.Execute(owner, b.Value<string>("planId") ?? "", b["force"]?.ToObject<Dictionary<string, string>>() ?? new(), b.Value<string>("requestId") ?? "", actor.Length <= 128 ? actor : throw new ArgumentException("操作账号过长"), b.Value<bool?>("confirmItems") == true);
    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            Main.OnTickForThirdPartySoftwareOnly -= Tick; ServerApi.Hooks.GameUpdate.Deregister(this, Update); commands?.Dispose(); commands = null; capture?.Dispose(); capture = null;
            var field = typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic); if (field?.GetValue(TShock.RestApi) is List<RestCommand> list) list.RemoveAll(c => routes.Contains(c)); routes.Clear(); engine?.Dispose(); engine = null;
        }
        base.Dispose(disposing);
    }
}
