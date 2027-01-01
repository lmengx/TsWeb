using System.Reflection;
using System.Text;
using System.Web;
using Newtonsoft.Json;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.Hooks;

namespace TsWebCurfew;

[ApiVersion(2, 1)]
public sealed class CurfewPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "TsWebCurfew";
    public override string Author => "TSWeb";
    public override string Description => "宵禁：每日循环及指定日期进服限制";
    public override Version Version => new(1, 0, 0);
    private readonly object lifecycle = new();
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private readonly HashSet<int> recheck = [];
    private CurfewConfigStore store = null!;
    private Timer? timer;
    private Command? command;
    private bool active;
    private string? reloadError, expirationError;
    public override void Initialize()
    {
        lock (lifecycle)
        {
            if (active) return;
            store = new(TShock.SavePath); store.Load(); active = true;
            try
            {
                ServerApi.Hooks.ServerJoin.Register(this, OnJoin, int.MaxValue);
                ServerApi.Hooks.ServerLeave.Register(this, OnLeave);
                PlayerHooks.PlayerPostLogin += OnLogin;
                GeneralHooks.ReloadEvent += OnReload;
                AddRoute("/data/curfew/config", _ => Snapshot());
                AddRoute("/data/curfew/config/set", SetConfig);
                command = new Command("tshock.admin", OnCommand, "curfew", "宵禁");
                Commands.ChatCommands.Add(command);
                timer = new Timer(_ => Tick(), null, TimeSpan.FromSeconds(10), TimeSpan.FromSeconds(30));
            }
            catch { Cleanup(); throw; }
        }
    }
    private void AddRoute(string path, Func<RestRequestArgs, object> handler)
    {
        var route = new SecureRestCommand(path, args => {
            lock (lifecycle)
            {
                if (!active) return new { status = "503", error = "宵禁插件已停用" };
                try { return handler(args); }
                catch (CurfewException ex) { return new { status = ex.Status.ToString(), error = ex.Message }; }
                catch (Exception ex) { TShock.Log.ConsoleError("[Curfew] " + ex.Message); return new { status = "500", error = "配置读写失败，未确认保存成功，请重新读取核对" }; }
            }
        }, "tsweb.curfew.manage");
        TShock.RestApi.Register(route); routes.Add(route);
    }
    private string? Conflict() => ServerApi.Plugins.Any(p => !ReferenceEquals(p.Plugin, this) && p.Plugin.GetType().FullName == "TShockData.TShockData" && p.Plugin.GetType().Assembly.GetType("TShockData.Curfew", false) != null)
        ? "旧版 TSWeb 宵禁仍在运行。独立宵禁插件暂停拦截，请先移除旧模块后再启用。" : null;
    private object Snapshot()
    {
        var current = store.Current; var now = DateTime.Now; var state = CurfewSchedule.Evaluate(current.Config, now);
        return new { status = "200", config = current.Config, revision = current.Revision,
            warning = Conflict() ?? reloadError ?? expirationError ?? "", now = now.ToString("yyyy-MM-ddTHH:mm:ss"),
            activeCount = state.Active.Length, recovery = state.Recovery?.ToString("yyyy-MM-ddTHH:mm:ss") };
    }
    private object SetConfig(RestRequestArgs args)
    {
        if (Conflict() is string conflict) throw new CurfewException(409, conflict);
        var (json, revision) = WriteParameters(args);
        if (revision.Length != 64 || revision.Any(c => !char.IsAsciiHexDigit(c))) throw new CurfewException(400, "请先读取配置后再保存");
        store.Save(json, revision); reloadError = expirationError = null; Expire(DateTime.Now); return Snapshot();
    }
    private static (string Config, string Revision) WriteParameters(RestRequestArgs args)
    {
        var request = args.Request;
        if (request != null && string.Equals(request.Method, "POST", StringComparison.OrdinalIgnoreCase))
        {
            if (!string.Equals(request.ContentType?.Value, "application/x-www-form-urlencoded", StringComparison.OrdinalIgnoreCase))
                throw new CurfewException(400, "保存请求须使用表单编码");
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
    private void OnJoin(JoinEventArgs args)
    {
        lock (lifecycle)
        {
            if (!active || args.Handled || Conflict() != null) return;
            recheck.Remove(args.Who);
            var now = DateTime.Now; var state = CurfewSchedule.Evaluate(store.Current.Config, now);
            if (!state.Restricted) return;
            recheck.Add(args.Who);
            var player = args.Who >= 0 && args.Who < TShock.Players.Length ? TShock.Players[args.Who] : null;
            if (player == null) { TShock.Log.ConsoleWarn("[Curfew] 进服玩家对象未就绪，已记录登录复查"); return; }
            var group = ResolveGroup(player);
            if (state.Allows(group)) return;
            args.Handled = true; recheck.Remove(args.Who);
            player.Kick(CurfewSchedule.FormatMessage(store.Current.Config, state, now, TShock.Config.Settings.ServerName), true);
        }
    }
    private static string? ResolveGroup(TSPlayer player)
    {
        if (player.IsLoggedIn) return player.Group?.Name;
        try
        {
            var account = string.IsNullOrEmpty(player.Name) ? null : TShock.UserAccounts.GetUserAccountByName(player.Name);
            if (!string.IsNullOrEmpty(account?.Group)) return account.Group;
        }
        catch (Exception ex) { TShock.Log.ConsoleWarn("[Curfew] 账号组查询失败：" + ex.Message); }
        return TShock.Config.Settings.DefaultGuestGroupName;
    }
    private void OnLogin(PlayerPostLoginEventArgs args)
    {
        lock (lifecycle)
        {
            var player = args.Player;
            if (!active || player == null || !recheck.Remove(player.Index) || Conflict() != null) return;
            var now = DateTime.Now; var state = CurfewSchedule.Evaluate(store.Current.Config, now);
            if (state.Restricted && !state.Allows(player.Group?.Name))
                player.Kick(CurfewSchedule.FormatMessage(store.Current.Config, state, now, TShock.Config.Settings.ServerName), true);
        }
    }
    private void OnLeave(LeaveEventArgs args) { lock (lifecycle) recheck.Remove(args.Who); }
    private void Expire(DateTime now)
    {
        var current = store.Current;
        if (!current.Config.Entries.Any(e => e.Enabled && CurfewSchedule.Expired(e, now))) return;
        var next = current.Config with { Entries = current.Config.Entries.Select(e => e.Enabled && CurfewSchedule.Expired(e, now) ? e with { Enabled = false } : e).ToArray() };
        store.Save(JsonConvert.SerializeObject(next), current.Revision); expirationError = null;
    }
    private void Tick()
    {
        lock (lifecycle)
        {
            if (!active || Conflict() != null) return;
            try { Expire(DateTime.Now); }
            catch (Exception ex) { expirationError = "到期排期自动关闭未能写盘；时间判定仍按结束时间停止拦截。请检查配置文件。"; TShock.Log.ConsoleError("[Curfew] " + expirationError + ex.Message); }
        }
    }
    private void OnReload(ReloadEventArgs args)
    {
        lock (lifecycle)
        {
            if (!active) return;
            try { store.Load(); reloadError = expirationError = null; }
            catch (Exception ex) { reloadError = "重新读取失败，仍使用上次有效配置"; TShock.Log.ConsoleError("[Curfew] " + reloadError + "：" + ex.Message); }
        }
    }
    private void OnCommand(CommandArgs args)
    {
        lock (lifecycle)
        {
            if (!active) return;
            try
            {
                var config = store.Current; var tokens = args.Parameters; var op = tokens.FirstOrDefault()?.ToLowerInvariant() ?? "status";
                if (op == "status") { var state = CurfewSchedule.Evaluate(config.Config, DateTime.Now); args.Player.SendInfoMessage($"[宵禁] {state.Active.Length} 条生效；预计恢复：{state.Recovery?.ToString("yyyy-MM-dd HH:mm") ?? (state.Restricted ? "持续限制" : "当前无宵禁")}"); return; }
                if (op == "list") { foreach (var e in config.Config.Entries) args.Player.SendInfoMessage($"{e.Name} [{e.Id}] {(e.Enabled ? "启用" : "停用")} | {(e.RepeatDaily ? "每天" : e.StartDate)} {e.StartTime} — {(e.RepeatDaily ? "" : e.EndDate)} {e.EndTime}"); if (config.Config.Entries.Length == 0) args.Player.SendInfoMessage("[宵禁] 暂无规则"); return; }
                if (Conflict() is string conflict) throw new CurfewException(409, conflict);
                var entries = config.Config.Entries.ToList();
                if (op is "on" or "off" or "del")
                {
                    var target = string.Join(" ", tokens.Skip(1)); var matches = entries.Where(e => e.Id == target || e.Name.Equals(target, StringComparison.OrdinalIgnoreCase)).ToArray();
                    if (matches.Length != 1) throw new CurfewException(400, "名称不存在或有重名，请使用唯一 ID");
                    var index = entries.IndexOf(matches[0]); if (op == "del") entries.RemoveAt(index); else entries[index] = entries[index] with { Enabled = op == "on" };
                }
                else if (op == "add")
                {
                    var i = tokens.FindIndex(1, t => System.Text.RegularExpressions.Regex.IsMatch(t, @"^\d{1,2}:\d{2}$"));
                    if (i < 2 || i + 1 >= tokens.Count || tokens.Count > i + 3) throw new CurfewException(400, "用法：/curfew add 名称 HH:mm HH:mm [daily|once]");
                    var start = CurfewConfig.Time(tokens[i]); var end = CurfewConfig.Time(tokens[i + 1]); var mode = tokens.Count > i + 2 ? tokens[i + 2].ToLowerInvariant() : "daily";
                    if (mode is not ("daily" or "once")) throw new CurfewException(400, "模式须为 daily 或 once");
                    var today = DateTime.Today; entries.Add(new(Guid.NewGuid().ToString("N")[..8], string.Join(" ", tokens.Skip(1).Take(i - 1)), true, mode == "daily", start.ToString(@"hh\:mm"), end.ToString(@"hh\:mm"), mode == "daily" ? "" : today.ToString("yyyy-MM-dd"), mode == "daily" ? "" : today.AddDays(end > start ? 0 : 1).ToString("yyyy-MM-dd"), "", []));
                }
                else throw new CurfewException(400, "用法：/curfew status|list|on 名称|off 名称|del 名称|add 名称 HH:mm HH:mm [daily|once]");
                store.Save(JsonConvert.SerializeObject(config.Config with { Entries = entries.ToArray() }), config.Revision); Expire(DateTime.Now);
                args.Player.SendSuccessMessage("[宵禁] 配置已保存");
            }
            catch (Exception ex) { args.Player.SendErrorMessage("[宵禁] " + ex.Message); }
        }
    }
    private void Cleanup()
    {
        if (!active) return; active = false; timer?.Dispose(); timer = null;
        ServerApi.Hooks.ServerJoin.Deregister(this, OnJoin); ServerApi.Hooks.ServerLeave.Deregister(this, OnLeave);
        PlayerHooks.PlayerPostLogin -= OnLogin; GeneralHooks.ReloadEvent -= OnReload;
        if (command != null) Commands.ChatCommands.Remove(command); command = null; recheck.Clear();
        if (typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic)?.GetValue(TShock.RestApi) is List<RestCommand> list) list.RemoveAll(c => routes.Contains(c));
        routes.Clear();
    }
    protected override void Dispose(bool disposing) { if (disposing) lock (lifecycle) Cleanup(); base.Dispose(disposing); }
}
