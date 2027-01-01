using System.Net;
using System.Text.Json;
using TrafficForward;

if (!args.Contains("--serve")) { await Regression.Run(); return; }
var directory = Environment.GetEnvironmentVariable("TRAFFIC_PREVIEW_DATA") ?? throw new InvalidOperationException("缺少本地预览数据目录");
var adminToken = Environment.GetEnvironmentVariable("TRAFFIC_PREVIEW_TOKEN") ?? throw new InvalidOperationException("缺少本地预览管理令牌");
using var fixture = new Fixture(directory, true);
var builder = WebApplication.CreateBuilder();
builder.WebHost.UseUrls("http://127.0.0.1:18780");
builder.Logging.ClearProviders();
var app = builder.Build();
app.Use(async (context, next) => {
    if (context.Request.Headers.Authorization != "Bearer " + adminToken) { context.Response.StatusCode = 403; return; }
    context.Response.Headers.CacheControl = "no-store";
    try { await next(context); }
    catch (InvalidOperationException ex) { context.Response.StatusCode = 409; await context.Response.WriteAsJsonAsync(new { error = ex.Message }); }
    catch (Exception ex) when (ex is ArgumentException or JsonException) { context.Response.StatusCode = 400; await context.Response.WriteAsJsonAsync(new { error = ex.Message }); }
});
app.MapGet("/api/traffic-forward/status", () => Results.Json(fixture.Engine.Snapshot(), RouterStore.Json));
app.MapPost("/api/traffic-forward/probe", async () => Results.Json(await fixture.Engine.ProbeAsync(), RouterStore.Json));
app.MapPost("/api/traffic-forward/config", async (HttpRequest request) => {
    var body = await request.ReadFromJsonAsync<JsonElement>();
    var config = body.GetProperty("config").Deserialize<RouterSettings>(RouterStore.Json) ?? throw new ArgumentException("缺少配置");
    if (config.HttpPort == fixture.Port || config.SshPort == fixture.Port) throw new ArgumentException("目标端口不能指向游戏入口");
    fixture.Engine.Change(() => { fixture.Store.Save(config, body.GetProperty("expectedRevision").GetString()!); return true; });
    return Results.Json(fixture.Engine.Snapshot(), RouterStore.Json);
});
app.MapPost("/api/traffic-forward/credential", async (HttpRequest request) => {
    var body = await request.ReadFromJsonAsync<JsonElement>();
    var secret = fixture.Engine.Change(() => fixture.Store.Rotate(body.GetProperty("expectedRevision").GetString()!));
    return Results.Json(new { secret, snapshot = fixture.Engine.Snapshot() }, RouterStore.Json);
});
app.MapPost("/api/traffic-forward/disconnect", async (HttpRequest request) => {
    var body = await request.ReadFromJsonAsync<JsonElement>(); return Results.Json(new { disconnected = fixture.Engine.Disconnect(body.GetProperty("id").GetString()!) });
});
Console.WriteLine("协议验证后端已就绪：游戏入口 127.0.0.1:17777；HTTP 测试目标 17878；SSH 12222 为协议回声桩。进程终端由本地预览进程执行，默认关闭。");
await app.RunAsync();
