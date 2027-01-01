using System.Reflection;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;

namespace TsWebPersonalPermissions;

[ApiVersion(2, 1)]
public sealed class PersonalPermissionsPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "PersonalPermissions";
    public override string Author => "TSWeb";
    public override string Description => "个人权限：签发、续期、回收与到期失效";
    public override Version Version => new(1, 0, 1);
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private bool active;
    public override void Initialize()
    {
        lock (PersonalPermissionManager.CacheLock)
        {
            if (active) return;
            try
            {
                if (ServerApi.Plugins.Any(p => p.Plugin != this && p.Plugin.GetType().FullName == "TShockData.TShockData" &&
                    p.Plugin.GetType().Assembly.GetType("TShockData.PersonalPermissionManager", false) != null))
                    throw new InvalidOperationException("请先卸载含个人权限模块的旧版 TSWeb，避免两个权限缓存同时生效");
                PersonalPermissionManager.Initialize(this);
                active = true;
                GeneralHooks.ReloadEvent += Reload;
                Route("summary", PersonalPermissionManager.SummaryApi);
                Route("list", PersonalPermissionManager.ListApi);
                Route("users", PersonalPermissionManager.UsersApi);
                Route("grant", PersonalPermissionManager.GrantApi);
                Route("grant-batch", PersonalPermissionManager.GrantBatchApi);
                Route("revoke", PersonalPermissionManager.RevokeApi);
                Route("revoke-batch", PersonalPermissionManager.RevokeBatchApi);
                Route("cleanup", PersonalPermissionManager.CleanupApi);
            }
            catch { Stop(); throw; }
        }
    }
    private void Route(string suffix, Func<RestRequestArgs, object> execute)
    {
        var command = new SecureRestCommand("/data/personal-permissions/" + suffix, args =>
        {
            lock (PersonalPermissionManager.CacheLock)
            {
                if (!active) return new RestObject("503") { { "error", "个人权限已停用" } };
                try { return execute(args); }
                catch (ArgumentException ex) { return new RestObject("400") { { "error", ex.Message } }; }
                catch (Newtonsoft.Json.JsonException) { return new RestObject("400") { { "error", "请求数据格式无效" } }; }
                catch (Exception ex) { TShock.Log.ConsoleError("[personal-permissions] " + ex); return new RestObject("500") { { "error", "个人权限操作失败，请查看游戏服日志" } }; }
            }
        }, "tsweb.personal-permissions.manage");
        TShock.RestApi.Register(command);
        routes.Add(command);
    }
    private void Reload(ReloadEventArgs args) => PersonalPermissionManager.Reload();
    private void Stop()
    {
        active = false;
        GeneralHooks.ReloadEvent -= Reload;
        PersonalPermissionManager.Dispose();
        var field = typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic);
        if (field?.GetValue(TShock.RestApi) is List<RestCommand> commands)
            commands.RemoveAll(command => routes.Contains(command));
        routes.Clear();
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing) lock (PersonalPermissionManager.CacheLock) Stop();
        base.Dispose(disposing);
    }
}
