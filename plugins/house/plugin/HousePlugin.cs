using System.Collections.Concurrent;
using System.Reflection;
using Newtonsoft.Json;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;
namespace TsWebHouse;

[ApiVersion(2, 1)]
public sealed class HousePlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "House";
    public override string Author => "TSWeb";
    public override string Description => "独立房屋保护与建筑存档";
    public override Version Version => new(1, 2, 1);
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private readonly ConcurrentQueue<Work> pending = new();
    private bool active, registered; private volatile bool stopping;
    private sealed class Work(Func<object> fn) { public readonly Func<object> Fn = fn; public readonly TaskCompletionSource<object> Done = new(TaskCreationOptions.RunContinuationsAsynchronously); public int State; }
    public override void Initialize()
    {
        if (registered) return; registered = true; stopping = false;
        try
        {
            Config.Load(); ServerApi.Hooks.GameUpdate.Register(this, Tick); Main.OnTickForThirdPartySoftwareOnly += Drain;
            GeneralHooks.ReloadEvent += Reload; HouseApi.RegisterRoute = Route; HouseApi.ReapplyModule = Apply;
            Route("config", _ => new { status = "200", enabled = active, configured = Config.Instance.Enabled, world = Main.worldID.ToString(), width = Main.maxTilesX, height = Main.maxTilesY, conflict = Conflict() });
            Route("config/set", HouseApi.SetConfigApi); HouseApi.Register(); BypassHelper.RegisterPermissionHook(); Apply();
        }
        catch { Cleanup(); throw; }
    }
    private static bool HasHouseModule(Type type, string name) => name is "HouseRegion" or "House" ||
        (type.FullName == "TShockData.TShockData" && (type.Assembly.GetType("HouseRegion.HouseCore") != null || type.Assembly.GetType("TShockData.HouseCore") != null));
    private string? Conflict() => ServerApi.Plugins.Any(p => p.Plugin != this && HasHouseModule(p.Plugin.GetType(), p.Plugin.Name)) ? "请先停用旧版 TSWeb/HouseRegion 房屋模块，避免重复保护" : null;
    private void Apply() { if (Config.Instance.Enabled && Conflict() is { } error) throw new InvalidOperationException(error); if (Config.Instance.Enabled && !active) { try { HouseCore.Instance.Initialize(this); active = true; } catch { HouseCore.Instance.Dispose(); throw; } } else if (!Config.Instance.Enabled && active) { HouseCore.Instance.Dispose(); active = false; } }
    private void Reload(ReloadEventArgs e) { try { Config.Load(); Apply(); e.Player.SendSuccessMessage("房屋配置已重新读取"); } catch (Exception ex) { e.Player.SendErrorMessage(ex.Message); } }
    private void Tick(EventArgs e) { Drain(); BuildingFiles.Sweep(); }
    private void Drain() { while (pending.TryDequeue(out var w)) { if (Interlocked.CompareExchange(ref w.State, 1, 0) != 0) continue; try { w.Done.TrySetResult(w.Fn()); } catch (Exception e) { w.Done.TrySetResult(Error(e)); } } }
    private static object Error(Exception e) => new RestObject((e is ArgumentException || e is JsonException ? "400" : "500")) { { "error", e.Message } };
    private void Route(string suffix, Func<HouseRequest, object> handler)
    {
        var route = new SecureRestCommand("/data/house/" + suffix, a =>
        {
            if (stopping || pending.Count >= 32) return new RestObject("503") { { "error", "房屋插件暂时不可用" } };
            HouseRequest request;
            try { request = new(a); } catch (Exception e) { return Error(e); }
            var work = new Work(() =>
            {
                if (!active && suffix is "list" or "commands" or "commands/save" or "settings/save" or "members/save" or "buildings/export" or "buildings/import") return new RestObject("409") { { "error", "房屋系统未启用" } };
                if ((suffix.EndsWith("/save") || suffix.EndsWith("/set") || suffix is "buildings/export" or "buildings/import" or "buildings/delete" or "buildings/upload") && request.Get("world") != Main.worldID.ToString()) return new RestObject("409") { { "error", "世界已切换，请刷新后重试" } };
                if (suffix == "buildings/import" && request.Get("confirmed") != "1") return new RestObject("400") { { "error", "尚未确认覆盖目标区域" } };
                return handler(request);
            }); pending.Enqueue(work);
            if (!work.Done.Task.Wait(TimeSpan.FromSeconds(15))) { Interlocked.CompareExchange(ref work.State, 2, 0); return new RestObject("503") { { "error", "处理超时，请刷新核对结果" } }; }
            return work.Done.Task.Result;
        }, "tsweb.house.manage"); TShock.RestApi.Register(route); routes.Add(route);
    }
    private void Cleanup() { stopping = true; while (pending.TryDequeue(out var w)) { Interlocked.Exchange(ref w.State, 2); w.Done.TrySetResult(new RestObject("503") { { "error", "插件正在卸载" } }); } if (active) { HouseCore.Instance.Dispose(); active = false; } if (registered) { ServerApi.Hooks.GameUpdate.Deregister(this, Tick); Main.OnTickForThirdPartySoftwareOnly -= Drain; GeneralHooks.ReloadEvent -= Reload; BypassHelper.UnregisterPermissionHook(); registered = false; } Config.Dispose(); BuildingFiles.Dispose(); HouseApi.ReapplyModule = null; HouseApi.RegisterRoute = null; if (typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(TShock.RestApi) is List<RestCommand> list) list.RemoveAll(routes.Contains); routes.Clear(); }
    protected override void Dispose(bool disposing) { if (disposing) Cleanup(); base.Dispose(disposing); }
}
