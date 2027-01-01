using System.Reflection;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;

namespace TsWebWorldPreview;

/// <summary>
/// 世界预览插件（游戏服半）。
///
/// 原先属于 Base 插件：/data/base/world/map* 四条路由、WorldMap 采集器与 Png 编码。
/// 现独立成插件：路由改为 /data/world-preview/map*，与 Base 的控制台 / 玩家管理 / 世界启动互不影响。
/// 图格读取只在游戏线程（TickMap），大块编码与压缩在后台线程。
/// </summary>
[ApiVersion(2, 1)]
public class WorldPreviewPlugin : TerrariaPlugin
{
    public override string Name => "WorldPreview";
    public override string Author => "TSWeb";
    public override string Description => "世界预览：地图区块采集与流式预览数据（History / House 依赖）";
    public override Version Version => new(1, 0, 0);

    private readonly WorldMap worldMap = new();

    /// <summary>本插件注册的 REST 路由（卸载时按名字反注册）。</summary>
    private static readonly string[] OwnRoutes =
    {
        "/data/world-preview/map",
        "/data/world-preview/map/task",
        "/data/world-preview/map/chunk",
        "/data/world-preview/map/tile",
    };

    public WorldPreviewPlugin(Main game) : base(game) { }

    public override void Initialize()
    {
        ServerApi.Hooks.GameUpdate.Register(this, OnGameUpdate);
        Main.OnTickForThirdPartySoftwareOnly += TickMap;

        TShock.RestApi.Register(new SecureRestCommand("/data/world-preview/map", args => MapRequest(args, false), "data.rest.invsee"));
        TShock.RestApi.Register(new SecureRestCommand("/data/world-preview/map/task", args => MapRequest(args, true), "data.rest.invsee"));
        TShock.RestApi.Register(new SecureRestCommand("/data/world-preview/map/chunk", args => MapRequest(args, false, true), "data.rest.invsee"));
        TShock.RestApi.Register(new SecureRestCommand("/data/world-preview/map/tile", args => MapRequest(args, false, true, true), "data.rest.invsee"));

        TShock.Log.ConsoleInfo("[WorldPreview] 已注册地图接口 /data/world-preview/map*（需要 data.rest.invsee）");
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            Main.OnTickForThirdPartySoftwareOnly -= TickMap;
            ServerApi.Hooks.GameUpdate.Deregister(this, OnGameUpdate);
            worldMap.Dispose();
            RemoveOwnRoutes();
        }
        base.Dispose(disposing);
    }

    private void OnGameUpdate(EventArgs _) => TickMap();
    private void TickMap() => worldMap.Tick();

    /// <summary>
    /// 地图接口统一入口。owner 由 Node 半用服务器 token 派生，浏览器提交的 owner 必须被覆盖/拒绝，
    /// 因此这里只认服务端带下来的 owner（长度 16~128）。
    /// </summary>
    private object MapRequest(RestRequestArgs args, bool poll, bool chunk = false, bool color = false)
    {
        try
        {
            var owner = Param(args, "owner") ?? "";
            if (owner.Length is < 16 or > 128) throw new ArgumentException("缺少可信操作身份，请从 TSWeb 访问");
            if (chunk)
            {
                if (!int.TryParse(Param(args, "cx"), out var cx) || !int.TryParse(Param(args, "cy"), out var cy))
                    throw new ArgumentException("区块坐标无效");
                var lod = 0;
                if (color && (!int.TryParse(Param(args, "lod"), out lod) || lod < 1)) throw new ArgumentException("地图精度无效");
                return worldMap.CaptureChunk(owner, Param(args, "mapId") ?? "", cx, cy, lod);
            }
            if (!poll && Param(args, "detail") == "stream") return worldMap.OpenStream(owner);
            return poll ? worldMap.Poll(owner, Param(args, "taskId") ?? "") : worldMap.Capture(owner, Param(args, "detail") == "1", Param(args, "detail") == "lazy", Param(args, "refresh") == "1");
        }
        catch (Exception e) { return new { status = e is KeyNotFoundException ? "404" : e is ArgumentException ? "400" : "409", error = e.Message }; }
    }

    private static void RemoveOwnRoutes()
    {
        try
        {
            var commandsField = typeof(Rests.Rest).GetField("commands",
                BindingFlags.NonPublic | BindingFlags.Instance);
            if (commandsField?.GetValue(TShock.RestApi) is List<Rests.RestCommand> cmdList)
            {
                var set = new HashSet<string>(OwnRoutes, StringComparer.OrdinalIgnoreCase);
                var removed = cmdList.RemoveAll(c => set.Contains(c.UriTemplate));
                TShock.Log.ConsoleInfo($"[WorldPreview] REST 路由已反注册: {removed} 条");
            }
        }
        catch (Exception ex)
        {
            TShock.Log.ConsoleError($"[WorldPreview] REST 路由反注册失败: {ex.Message}");
        }
    }

    private static string? Param(RestRequestArgs args, string key)
    {
        try { return args.Parameters[key]; }
        catch { return null; }
    }
}
