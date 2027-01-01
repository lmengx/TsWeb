using System.Collections.Concurrent;
using System.Globalization;
using System.Reflection;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Rests;
using Terraria;
using TerrariaApi.Server;
using TShockAPI;
using TShockAPI.DB;
using TShockAPI.Hooks;

namespace TsWebRiskControl;

[ApiVersion(2, 1)]
public sealed class RiskControlPlugin(Main game) : TerrariaPlugin(game)
{
    public override string Name => "RiskControl";
    public override string Author => "TSWeb";
    public override string Description => "实时风控：群体禁入、禁言、踢出与网络检测";
    public override Version Version => new(1, 0, 1);
    private readonly ConfigStore store = new(Path.Combine(TShock.SavePath, "risk-control", "config.json"));
    private readonly ProxyDetector detector = new();
    private readonly HashSet<RestCommand> routes = new(ReferenceEqualityComparer.Instance);
    private readonly ConcurrentQueue<Work> queue = new();
    private readonly List<EntryCheck> entries = [];
    private readonly Dictionary<string, (double? Minutes, DateTime At)> playCache = new(StringComparer.Ordinal);
    private volatile bool stopping;
    private bool registered;
    private string historyError = "";
    private sealed record EntryCheck(TSPlayer Player, string Ip, string Account, int Generation, Task<GeoResult> Detection);
    private sealed class Work(Func<object> action)
    {
        public readonly Func<object> Action = action;
        public readonly TaskCompletionSource<object> Done = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public int State;
    }
    public override void Initialize()
    {
        if (registered) return;
        try
        {
            store.Load();
            registered = true;
            ServerApi.Hooks.GameUpdate.Register(this, Tick);
            Main.OnTickForThirdPartySoftwareOnly += Poll;
            ServerApi.Hooks.ServerJoin.Register(this, Join, int.MinValue);
            ServerApi.Hooks.ServerLeave.Register(this, Leave);
            ServerApi.Hooks.ServerChat.Register(this, Chat, int.MaxValue);
            PlayerHooks.PlayerPostLogin += Login;
            Route("config", _ => () => ConfigResult());
            Route("players", _ => () => Players());
            Route("config/set", args => {
                var form = Post(args);
                var revision = form["revision"] ?? "";
                var text = form["patch"] ?? "";
                if (text.Length > 50000) throw new ArgumentException("修改内容过大");
                var patch = JObject.Parse(text);
                return () => {
                    var before = JsonConvert.SerializeObject(store.Current.Proxy);
                    store.Update(revision, patch);
                    if (before != JsonConvert.SerializeObject(store.Current.Proxy)) detector.Refresh();
                    TShock.Log.ConsoleInfo("[RiskControl] 风控配置已保存，版本 " + store.Current.Revision);
                    return ConfigResult();
                };
            });
            Route("kick", args => {
                var form = Post(args);
                if (form["confirmed"] != "true") throw new ArgumentException("请先确认踢出");
                var targets = (form["targets"] ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries).Distinct().ToArray();
                if (targets.Length == 0 || targets.Any(t => !Policy.Targets.Contains(t))) throw new ArgumentException("群体参数无效");
                var revision = form["revision"] ?? "";
                return () => Kick(targets, revision);
            });
            Route("proxy/refresh", args => { Post(args); return () => {
                detector.Refresh();
                foreach (var p in Online()) detector.Start(p.IP, store.Current.Proxy);
                return new RestObject("200") { { "message", "已重新检测" } };
            }; });
        }
        catch { Cleanup(); throw; }
    }
    private static System.Collections.Specialized.NameValueCollection Post(RestRequestArgs args)
    {
        if (args.Request == null || !string.Equals(args.Request.Method, "POST", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("此操作仅接受 POST");
        // TShock 6.1 does not populate Parameters from form data. Decode only the POST body.
        if (!string.Equals(args.Request.ContentType?.Value, "application/x-www-form-urlencoded", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("请使用表单编码");
        var body = args.Request.Body ?? throw new ArgumentException("缺少请求体");
        if (body.CanSeek) body.Position = 0;
        using var reader = new System.IO.StreamReader(body, System.Text.Encoding.UTF8, false, 4096, leaveOpen: true);
        var buffer = new char[4096];
        var text = new System.Text.StringBuilder();
        int n;
        while ((n = reader.Read(buffer, 0, buffer.Length)) > 0)
        {
            if (text.Length + n > 512000) throw new ArgumentException("请求体过大");
            text.Append(buffer, 0, n);
        }
        var fields = System.Web.HttpUtility.ParseQueryString(text.ToString());
        foreach (string? key in fields.AllKeys)
            if (key == null || fields.GetValues(key)?.Length != 1) throw new ArgumentException("参数重复或无效");
        return fields;
    }
    private void Route(string suffix, Func<RestRequestArgs, Func<object>> prepare)
    {
        var route = new SecureRestCommand("/data/risk-control/" + suffix, args => {
            try { return Dispatch(prepare(args)); }
            catch (ConflictException ex) { return Error("409", ex.Message); }
            catch (ArgumentException ex) { return Error("400", ex.Message); }
            catch (JsonException ex) { return Error("400", "配置格式错误：" + ex.Message); }
            catch (Exception ex) { return Error("500", ex.Message); }
        }, "tsweb.risk-control.manage");
        TShock.RestApi.Register(route); routes.Add(route);
    }
    private static RestObject Error(string status, string message) => new(status) { { "error", message } };
    private object Dispatch(Func<object> action)
    {
        if (stopping || queue.Count >= 64) return Error("503", "风控暂时不可用");
        var work = new Work(action); queue.Enqueue(work);
        if (stopping) { Interlocked.CompareExchange(ref work.State, 2, 0); work.Done.TrySetResult(Error("503", "插件正在卸载")); }
        if (!work.Done.Task.Wait(TimeSpan.FromSeconds(8)))
        {
            Interlocked.CompareExchange(ref work.State, 2, 0);
            return Error("503", "操作结果尚未确认，请重新读取状态核对，勿直接重复提交");
        }
        return work.Done.Task.GetAwaiter().GetResult();
    }
    private void Drain()
    {
        while (!stopping && queue.TryDequeue(out var work))
        {
            if (Interlocked.CompareExchange(ref work.State, 1, 0) != 0) continue;
            try { work.Done.TrySetResult(work.Action()); }
            catch (ConflictException ex) { work.Done.TrySetResult(Error("409", ex.Message)); }
            catch (ArgumentException ex) { work.Done.TrySetResult(Error("400", ex.Message)); }
            catch (Exception ex) { work.Done.TrySetResult(Error("500", ex.Message)); }
        }
    }
    private void Tick(EventArgs _) => Poll();
    private void Poll()
    {
        Drain();
        foreach (var item in entries.ToArray())
        {
            var p = item.Player;
            var c = store.Current;
            if (!Current(p, item.Ip, item.Account) || !c.BlockEnter.Enabled || !c.Proxy.Enabled || !c.BlockEnter.Targets.Contains("proxy"))
            { entries.Remove(item); continue; }
            if (item.Generation != detector.Generation)
            {
                entries.Remove(item);
                entries.Add(new(p, item.Ip, item.Account, detector.Generation, detector.Start(item.Ip, c.Proxy)));
                continue;
            }
            if (!item.Detection.IsCompleted) continue;
            entries.Remove(item);
            var facts = Facts(p) with { ProxyStatus = item.Detection.GetAwaiter().GetResult().Status };
            if (Policy.Match(facts, c.BlockEnter.Targets, c) && !Policy.Protected(facts, c))
                SafeKick(p, "风控限制：暂不允许进入服务器。");
        }
    }
    private static bool Current(TSPlayer p, string ip, string account) => p.Index >= 0 && p.Index < TShock.Players.Length
        && ReferenceEquals(TShock.Players[p.Index], p) && p.Active && p.ConnectionAlive && p.IP == ip && p.Account?.Name == account;
    private static IEnumerable<TSPlayer> Online() => TShock.Players.Where(p => p != null && p.Active);
    private void Join(JoinEventArgs args)
    {
        if (args.Handled || stopping) return;
        var c = store.Current;
        // Legacy emergency all-entry acts before account identity exists, therefore no account exemption.
        if (c.BlockEnter.Enabled && c.BlockEnter.Targets.Contains("all") && args.Who >= 0 && args.Who < TShock.Players.Length)
        {
            var p = TShock.Players[args.Who];
            if (p != null && SafeKick(p, "服务器当前禁止所有玩家进入。")) args.Handled = true;
        }
    }
    private void Login(PlayerPostLoginEventArgs args)
    {
        var p = args.Player;
        if (stopping || p == null || !p.Active) return;
        var detection = detector.Start(p.IP, store.Current.Proxy);
        entries.RemoveAll(i => ReferenceEquals(i.Player, p));
        var c = store.Current;
        if (!c.BlockEnter.Enabled || Policy.Protected(Facts(p), c)) return;
        if (Policy.Match(Facts(p), c.BlockEnter.Targets, c)) { SafeKick(p, "风控限制：暂不允许进入服务器。"); return; }
        if (c.Proxy.Enabled && c.BlockEnter.Targets.Contains("proxy") && detector.Lookup(p.IP) == null)
        {
            entries.Add(new(p, p.IP, p.Account?.Name ?? "", detector.Generation, detection));
        }
    }
    private void Chat(ServerChatEventArgs args)
    {
        if (args.Handled || stopping || !store.Current.BlockChat.Enabled || Command(args.Text) || args.Who < 0 || args.Who >= TShock.Players.Length) return;
        var p = TShock.Players[args.Who];
        if (p == null || !p.Active) return;
        detector.Start(p.IP, store.Current.Proxy);
        var facts = Facts(p);
        if (!Policy.Protected(facts, store.Current) && Policy.Match(facts, store.Current.BlockChat.Targets, store.Current)) args.Handled = true;
    }
    private static bool Command(string text) => new[] { TShock.Config.Settings.CommandSpecifier, TShock.Config.Settings.CommandSilentSpecifier }
        .Any(prefix => !string.IsNullOrEmpty(prefix) && text.StartsWith(prefix, StringComparison.Ordinal));
    private void Leave(LeaveEventArgs args) { entries.RemoveAll(i => i.Player.Index == args.Who); }
    private static MethodInfo? QqReader()
    {
        // Read the active plugin instance, avoiding stale assemblies left by /hr.
        var plugin = ServerApi.Plugins.Select(c => c.Plugin).FirstOrDefault(p => p.Name == "QqBind");
        return plugin?.GetType().Assembly.GetType("TsWebQqBind.QqSnapshot")?.GetMethod("IsBound", BindingFlags.Public | BindingFlags.Static);
    }
    private static bool? Qq(TSPlayer p)
    {
        if (!p.IsLoggedIn || p.Account == null) return false;
        try { return QqReader()?.Invoke(null, [p.Account.Name]) as bool?; } catch { return null; }
    }
    private double? Minutes(TSPlayer p)
    {
        if (p.Account == null || string.IsNullOrEmpty(p.Name)) return null;
        // online-stats ActiveLoggedInNames writes player.Name into uid, not Account.Name.
        var name = p.Name;
        var key = p.Account.Name + "\0" + name;
        if (playCache.TryGetValue(key, out var cached) && cached.At > DateTime.UtcNow.AddSeconds(-30)) return cached.Minutes;
        double? result = null;
        try
        {
            using var reader = TShock.DB.QueryReader("SELECT COALESCE(SUM(daily_min), 0) AS total FROM player_daily_stat WHERE uid = @0", name);
            if (reader.Read()) result = Convert.ToDouble(reader.Get<long>("total"), CultureInfo.InvariantCulture);
            historyError = "";
        }
        catch { historyError = "在线时长统计不可用；时长条件暂不命中，请检查 online-stats"; }
        if (playCache.Count > 4096) playCache.Clear();
        playCache[key] = (result is >= 0 ? result : null, DateTime.UtcNow);
        return playCache[key].Minutes;
    }
    private PlayerFacts Facts(TSPlayer p) => new(p.IsLoggedIn, p.Group?.Name ?? "", Qq(p),
        p.IsLoggedIn ? Policy.RegisteredMinutes(p.Account?.Registered, DateTime.UtcNow) : null,
        p.IsLoggedIn ? Minutes(p) : null,
        !store.Current.Proxy.Enabled ? "disabled" : detector.Lookup(p.IP)?.Status ?? "pending");
    private object ConfigResult() => new RestObject("200") { { "config", store.Current } };
    private object Players()
    {
        var list = new List<object>();
        foreach (var p in Online())
        {
            detector.Start(p.IP, store.Current.Proxy);
            var f = Facts(p); var g = detector.Lookup(p.IP);
            list.Add(new { id = p.Index, name = p.Name ?? "", ip = p.IP, group = f.Group, loggedIn = f.LoggedIn,
                qqBound = f.QqBound, registerMinutesAgo = f.RegisterMinutes, playtimeMinutes = f.PlayMinutes,
                proxyStatus = f.ProxyStatus, geo = g == null ? null : new { country = g.Country, isp = g.Isp, organization = g.Organization },
                protectedPlayer = Policy.Protected(f, store.Current),
                targets = Policy.Targets.Where(t => Policy.Match(f, [t], store.Current)).ToArray() });
        }
        return new RestObject("200") { { "players", list }, { "apiHealth", detector.Healthy ? "ok" : "degraded" },
            { "qqAvailable", QqReader() != null }, { "historyError", historyError }, { "revision", store.Current.Revision },
            { "updatedAt", DateTime.UtcNow.ToString("O") } };
    }
    private object Kick(string[] targets, string revision)
    {
        if (revision != store.Current.Revision) throw new ConflictException();
        var results = new List<object>(); int kicked = 0, skipped = 0, failed = 0;
        foreach (var p in Online().ToArray())
        {
            var f = Facts(p);
            if (!Policy.Match(f, targets, store.Current)) continue;
            var status = Policy.Protected(f, store.Current) ? "protected" : SafeKick(p, "管理员执行：风控踢出。") ? "kicked" : "failed";
            if (status == "kicked") kicked++; else if (status == "failed") failed++; else skipped++;
            results.Add(new { name = p.Name, status });
        }
        TShock.Log.ConsoleInfo($"[RiskControl] 踢出：成功 {kicked}，保护 {skipped}，失败 {failed}；群体 {string.Join(',', targets)}");
        return new RestObject("200") { { "kicked", kicked }, { "skipped", skipped }, { "failed", failed }, { "results", results } };
    }
    private static bool SafeKick(TSPlayer p, string reason)
    {
        try { return p.Active && p.ConnectionAlive && ReferenceEquals(TShock.Players[p.Index], p) && p.Kick(reason, true); }
        catch (Exception ex) { TShock.Log.ConsoleError("[RiskControl] 踢出失败：" + ex.Message); return false; }
    }
    private void Cleanup()
    {
        stopping = true;
        if (registered)
        {
            ServerApi.Hooks.GameUpdate.Deregister(this, Tick); Main.OnTickForThirdPartySoftwareOnly -= Poll;
            ServerApi.Hooks.ServerJoin.Deregister(this, Join); ServerApi.Hooks.ServerLeave.Deregister(this, Leave);
            ServerApi.Hooks.ServerChat.Deregister(this, Chat); PlayerHooks.PlayerPostLogin -= Login;
            registered = false;
        }
        detector.Dispose(); entries.Clear(); playCache.Clear();
        while (queue.TryDequeue(out var w)) { Interlocked.Exchange(ref w.State, 2); w.Done.TrySetResult(Error("503", "插件正在卸载")); }
        var field = typeof(Rest).GetField("commands", BindingFlags.Instance | BindingFlags.NonPublic);
        if (field?.GetValue(TShock.RestApi) is List<RestCommand> commands) commands.RemoveAll(routes.Contains);
        routes.Clear();
    }
    protected override void Dispose(bool disposing) { if (disposing) Cleanup(); base.Dispose(disposing); }
}
