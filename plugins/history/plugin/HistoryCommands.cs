using System.Collections.Concurrent;
using Newtonsoft.Json.Linq;
using Terraria;
using TShockAPI;

namespace TsWebHistory;

// All continuations run from the game tick. Database work uses HistoryEngine's
// existing writer/reader queues; commands never block the game loop on a task.
internal sealed class HistoryCommands : IDisposable
{
    private sealed class Session(TSPlayer player, string identity, string world)
    {
        public readonly TSPlayer Player = player;
        public readonly string Identity = identity, World = world, Owner = "chat:" + Guid.NewGuid().ToString("N");
        public string? Job, LastOperation, QueryId, Verb;
        public Action<JToken>? Complete;
        public Plan? Plan;
        public long Deadline, InspectUntil, ConfirmUntil, Cutoff;
        public bool Reset;
        public bool? ChestOnly;
        public int Total;
    }
    private readonly HistoryEngine engine;
    private readonly List<Command> registered = new();
    private readonly Dictionary<string, Command> commands = new();
    private readonly Dictionary<TSPlayer, Session> sessions = new();
    private readonly ConcurrentQueue<Action> requests = new();
    private int queued;
    private volatile bool disposed;
    private static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    public HistoryCommands(HistoryEngine engine)
    {
        this.engine = engine;
        try
        {
            Register("history", new[] { "history.read", "history.get" }, "历史");
            Register("rollback", new[] { "history.rollback" }, "回溯");
            Register("reenact", new[] { "history.reenact" }, "复现");
            Register("rundo1", new[] { "history.rollback" }, "撤销");
            Register("prunehist", new[] { "history.prune", "history.manage" }, "删除历史");
            Register("hreset", new[] { "history.admin" }, "重置历史");
            GetDataHandlers.TileEdit.Register(OnTileEdit);
        }
        catch { Dispose(); throw; }
    }
    private void Register(string verb, string[] permissions, params string[] aliases)
    {
        var names = new[] { verb }.Concat(aliases).ToArray();
        if (Commands.ChatCommands.Any(c => c.Names.Any(names.Contains)))
            throw new InvalidOperationException("History 指令与已有插件冲突：" + verb + "；请先停用旧 History/MapManager");
        var command = new Command(permissions.ToList(), args =>
        {
            var player = args.Player; var identity = Identity(player); var parameters = args.Parameters.ToArray();
            Queue(() =>
            {
                if (!Available(player, identity) || !commands[verb].CanRun(player)) return;
                try { Handle(GetSession(player, identity), verb, parameters); }
                catch (Exception e) { player.SendErrorMessage("[History] " + Text(e.Message)); }
            }, player);
        }, names) { HelpText = "TSWeb 地图历史；/" + verb + " help 查看用法。写操作须预览后确认。" };
        registered.Add(command); commands.Add(verb, command); Commands.ChatCommands.Add(command);
    }
    private static string Identity(TSPlayer p) => p.Index < 0 ? "console" : p.Account == null ? "guest:" + p.UUID : "account:" + p.Account.ID;
    private static bool Available(TSPlayer p, string identity) => (p.Index < 0 || p.Active && p.Index < TShock.Players.Length && ReferenceEquals(TShock.Players[p.Index], p)) && Identity(p) == identity;
    private Session GetSession(TSPlayer player, string identity)
    {
        if (player.Index >= 0 && player.Account == null) throw new InvalidOperationException("请先登录游戏账号再使用历史指令");
        if (!sessions.TryGetValue(player, out var s) || s.Identity != identity || s.World != WorldState.World)
        {
            if (s?.Job != null) engine.Cancel(s.Owner, s.Job);
            sessions[player] = s = new(player, identity, WorldState.World);
        }
        return s;
    }
    private void Queue(Action action, TSPlayer player)
    {
        if (disposed) return;
        if (Interlocked.Increment(ref queued) > 64) { Interlocked.Decrement(ref queued); player.SendErrorMessage("History 指令队列繁忙，请稍后重试"); return; }
        requests.Enqueue(action);
    }
    public void Tick()
    {
        if (disposed) return;
        for (var i = 0; i < 16 && requests.TryDequeue(out var action); i++) { Interlocked.Decrement(ref queued); action(); }
        foreach (var s in sessions.Values.ToArray())
        {
            if (!Available(s.Player, s.Identity) || s.World != WorldState.World)
            {
                Stop(s); sessions.Remove(s.Player); continue;
            }
            if (s.Job == null) continue;
            try
            {
                if (s.Verb == null || !commands[s.Verb].CanRun(s.Player)) throw new InvalidOperationException("指令权限已被撤销，任务已取消");
                if (Now > s.Deadline) throw new TimeoutException("任务等待超时；已请求取消。请在面板核对任务状态后重试");
                var poll = JObject.FromObject(engine.Poll(s.Owner, s.Job));
                var state = poll.Value<string>("state");
                if (state is "queued" or "running" or "prepared") continue;
                var complete = s.Complete; s.Job = null; s.Complete = null;
                if (state != "completed") throw new InvalidOperationException(poll.Value<string>("error") ?? "任务未完成：" + state);
                complete?.Invoke(poll["result"] ?? JValue.CreateNull());
            }
            catch (Exception e) { Stop(s); s.Player.SendErrorMessage("[History] " + Text(e.Message)); }
        }
    }
    private void Stop(Session s)
    {
        if (s.Job != null) try { engine.Cancel(s.Owner, s.Job); } catch { }
        if (s.Plan != null) engine.CommandDiscardPlan(s.Owner, s.Plan.Id);
        s.Job = null; s.Complete = null; s.Plan = null; s.InspectUntil = 0; s.ConfirmUntil = 0;
    }
    private void Follow(Session s, string verb, object ticket, Action<JToken> complete)
    {
        s.Verb = verb; s.Job = JObject.FromObject(ticket).Value<string>("taskId") ?? throw new InvalidOperationException("任务编号缺失");
        s.Complete = complete; s.Deadline = Now + 120000;
    }
    private void Handle(Session s, string verb, string[] args)
    {
        if (args.FirstOrDefault() is "help" or "帮助" or "?") { Help(s.Player, verb); return; }
        if (args.Length == 1 && args[0] is "cancel" or "取消") { Stop(s); s.Player.SendSuccessMessage("[History] 已取消待处理指令与确认；已完成的修改不会自动撤销。"); return; }
        if (s.Job != null) throw new InvalidOperationException("上一项任务仍在执行，可用 /" + s.Verb + " cancel 请求取消");
        if (args.FirstOrDefault() is "confirm" or "确认") { Confirm(s, verb, args); return; }
        if (s.Plan != null) engine.CommandDiscardPlan(s.Owner, s.Plan.Id);
        s.Plan = null; s.ConfirmUntil = 0; s.InspectUntil = 0;
        if (verb == "history")
        {
            if (args.Length == 0)
            {
                if (s.Player.Index < 0) { Help(s.Player, verb); return; }
                s.InspectUntil = Now + 60000;
                s.Player.SendInfoMessage("[History] 请在 60 秒内敲击或放置一个方块查询该坐标；本次操作会被拦截。/history cancel 退出。"); return;
            }
            if (args[0] == "page")
            {
                if (args.Length != 2 || !int.TryParse(args[1], out var page) || page < 1 || s.QueryId == null || (long)(page - 1) * 8 >= s.Total) throw new ArgumentException("请先查询，再使用 /history page <有效页码>");
                ShowPage(s, page - 1); return;
            }
        }
        if (verb is "history" or "rollback" or "reenact") { Query(s, verb, args); return; }
        if (verb == "rundo1")
        {
            if (args.Length > 1) throw new ArgumentException("用法：/rundo1 [本人的任务编号]");
            var id = args.FirstOrDefault() ?? s.LastOperation ?? throw new InvalidOperationException("当前登录会话没有可撤销的回退或复现操作");
            Follow(s, verb, engine.Undo(s.Owner, id), result => Offer(s, verb, result.ToObject<Plan>()!)); return;
        }
        if (verb == "prunehist")
        {
            if (args.Length is < 1 or > 2) throw new ArgumentException("用法：/prunehist <时间> [map|chest|all]");
            s.ChestOnly = (args.Length == 2 ? args[1] : "all") switch { "map" => false, "chest" => true, "all" => null, _ => throw new ArgumentException("请选择 map、chest 或 all") };
            s.Cutoff = Now - Duration(args[0]); s.Reset = false;
        }
        else
        {
            if (args.Length != 0) throw new ArgumentException("用法：/hreset；先显示确认提示，再清空全部世界的历史记录");
            s.Reset = true;
        }
        s.Verb = verb; s.ConfirmUntil = Now + 60000;
        s.Player.SendInfoMessage(s.Reset ? "[History] 将清空全部世界的地图和箱子审计记录，无法撤销；保留设置、箱子基线和审计故障标记。" : "[History] 将删除早于 " + DateTimeOffset.FromUnixTimeMilliseconds(s.Cutoff).ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss zzz") + (s.ChestOnly == true ? " 的箱子历史；活动查询" : s.ChestOnly == false ? " 的地图历史；活动查询" : " 的全部历史；活动查询") + "、撤销和待复核证据保留。");
        s.Player.SendInfoMessage("请在 60 秒内输入 /" + verb + " confirm 确认；/" + verb + " cancel 取消。");
    }
    private static long Duration(string input)
    {
        if (!TShock.Utils.TryParseTime(input, out int seconds) || seconds <= 0 || seconds > 366L * 86400) throw new ArgumentException("时间须为 366 天以内的正数，如 30m、2h、10d");
        return (long)seconds * 1000;
    }
    private void Query(Session s, string verb, string[] args)
    {
        if (args.Length is not (2 or 3 or 5)) { Help(s.Player, verb); return; }
        var duration = Duration(args[1]); var to = Now + 1;
        string account;
        if (args[0] == "*") account = "";
        else if (args[0].StartsWith('#') && int.TryParse(args[0][1..], out var accountId) && accountId > 0) account = accountId.ToString();
        else account = TShock.UserAccounts.GetUserAccountByName(args[0])?.ID.ToString() ?? throw new ArgumentException("找不到该游戏账号；历史账号可使用 #账号ID，全部玩家用 *");
        Box? box = null;
        if (verb != "history" || args.Length >= 3)
        {
            var radius = 50;
            if (args.Length >= 3 && (!int.TryParse(args[2], out radius) || radius is < 1 or > 499)) throw new ArgumentException("范围须为 1–499 格半径");
            var x = s.Player.TileX; var y = s.Player.TileY;
            if (args.Length == 5)
            {
                if (!int.TryParse(args[3], out x) || !int.TryParse(args[4], out y)) throw new ArgumentException("中心坐标无效");
            }
            else if (s.Player.Index < 0) throw new ArgumentException("后台指定范围时须提供中心坐标：/<指令> <账号> <时间> <范围> <x> <y>");
            if (!WorldState.InWorld(x, y)) throw new ArgumentException("中心坐标不在当前世界内");
            var left = Math.Max(0, x - radius); var top = Math.Max(0, y - radius);
            box = new(left, top, Math.Min(Main.maxTilesX - 1, x + radius) - left + 1, Math.Min(Main.maxTilesY - 1, y + radius) - top + 1);
        }
        var selection = box;
        Follow(s, verb, engine.Query(s.Owner, new("", account, Math.Max(0, to - duration), to, Bounds: box)), result =>
        {
            s.QueryId = result.Value<string>("queryId"); s.Total = result.Value<int>("total");
            if (verb == "history") { ShowRows(s, result["events"]!["rows"]!.Take(8), 0); return; }
            Follow(s, verb, engine.CommandDispatch(s.Owner, () => engine.Preview(s.Owner, s.QueryId!, selection!, reenact: verb == "reenact")), ticket =>
                Follow(s, verb, ticket, p => Offer(s, verb, p.ToObject<Plan>()!)));
        });
        s.Player.SendInfoMessage("[History] 已排队检索地图编辑，完成后自动返回结果。");
    }
    private void ShowPage(Session s, int page)
    {
        var offset = page * 8; var baseOffset = offset / 100 * 100;
        Follow(s, "history", engine.CommandPage(s.Owner, s.QueryId!, baseOffset), result =>
        {
            var rows = result["rows"]!.Skip(offset - baseOffset).Take(8).ToArray();
            if (rows.Length == 8 || offset + rows.Length >= s.Total) { ShowRows(s, rows, page); return; }
            Follow(s, "history", engine.CommandPage(s.Owner, s.QueryId!, baseOffset + 100), next => ShowRows(s, rows.Concat(next["rows"]!.Take(8 - rows.Length)), page));
        });
    }
    private static void ShowRows(Session s, IEnumerable<JToken> rows, int page)
    {
        s.Player.SendInfoMessage($"[History] 地图编辑 {s.Total} 条，第 {page + 1}/{Math.Max(1, (s.Total + 7) / 8)} 页。");
        foreach (var row in rows)
        {
            var b = row["Bounds"] ?? row["bounds"]!;
            var time = DateTimeOffset.FromUnixTimeMilliseconds(row.Value<long>("Time")).ToLocalTime().ToString("MM-dd HH:mm:ss");
            s.Player.SendInfoMessage($"#{row.Value<long>("Id")} {time} {Text(row.Value<string>("Player") ?? "")} {Text(row.Value<string>("Action") ?? "")} ({b.Value<int>("X")},{b.Value<int>("Y")}) {row.Value<int>("count")}格");
        }
        if (s.Total > 8) s.Player.SendInfoMessage("/history page <页码> 查看其余记录；地图与箱子详情请打开网页 History。");
    }
    private void Offer(Session s, string verb, Plan plan)
    {
        s.Plan = plan; s.Verb = verb; s.ConfirmUntil = Math.Min(plan.Expires, Now + 60000);
        var safe = plan.Units.Count(u => u.ConflictId == null);
        s.Player.SendInfoMessage($"[History] 预览：{plan.Units.Count} 组，{safe} 组可直接执行，{plan.Conflicts.Count} 组冲突；尚未修改世界。");
        foreach (var conflict in plan.Conflicts.Take(3)) s.Player.SendInfoMessage($"冲突 ({conflict.Bounds.X},{conflict.Bounds.Y})：{Text(conflict.Reason)}");
        s.Player.SendInfoMessage("60 秒内 /" + verb + " confirm 执行并跳过冲突；/" + verb + " confirm force 覆盖可覆盖冲突；/" + verb + " cancel 取消。");
    }
    private void Confirm(Session s, string verb, string[] args)
    {
        if (s.Verb != verb || Now > s.ConfirmUntil) throw new InvalidOperationException("没有属于此指令的有效确认，请重新预览");
        if (args.Length > 2 || args.Length == 2 && args[1] != "force") throw new ArgumentException("确认参数无效；可用 confirm 或 confirm force");
        if (verb is "prunehist" or "hreset")
        {
            if (args.Length != 1) throw new ArgumentException("清理确认不支持 force");
            s.ConfirmUntil = 0;
            Follow(s, verb, engine.Prune(s.Owner, s.Cutoff, s.Reset, s.ChestOnly), result => s.Player.SendSuccessMessage("[History] " + Text(result.Value<string>("message") ?? "完成") + "；删除 " + result.Value<long>("deleted") + " 条。")); return;
        }
        var plan = s.Plan ?? throw new InvalidOperationException("请先生成预览");
        var force = args.Length == 2 ? plan.Conflicts.Where(c => c.CanForce).ToDictionary(c => c.Id, c => c.Version) : new();
        var requestId = Guid.NewGuid().ToString("N"); var actor = s.Player.Account?.Name ?? s.Player.Name;
        var ticket = engine.CommandDispatch(s.Owner, () => engine.Execute(s.Owner, plan.Id, force, requestId, actor, authorize: () => !disposed && Available(s.Player, s.Identity) && s.World == WorldState.World && commands[verb].CanRun(s.Player)));
        s.Plan = null; s.ConfirmUntil = 0;
        Follow(s, verb, ticket, accepted =>
        {
            s.LastOperation = requestId;
            Follow(s, verb, accepted, result => s.Player.SendSuccessMessage($"[History] 完成：应用 {result.Value<int>("applied")} 组，跳过 {result.Value<int>("skipped")} 组；任务 {requestId}。/rundo1 可预览撤销。"));
        });
    }
    private void OnTileEdit(object? sender, GetDataHandlers.TileEditEventArgs e)
    {
        if (disposed || e.Handled || !sessions.TryGetValue(e.Player, out var s) || s.InspectUntil == 0) return;
        if (!Available(s.Player, s.Identity) || !commands["history"].CanRun(e.Player) || Now > s.InspectUntil || s.World != WorldState.World) { s.InspectUntil = 0; return; }
        s.InspectUntil = 0; e.Handled = true; e.Player.SendTileSquareCentered(e.X, e.Y, 5);
        try
        {
            if (!WorldState.InWorld(e.X, e.Y)) return;
            var to = Now + 1;
            Follow(s, "history", engine.Query(s.Owner, new("", "", to - 366L * 86400000, to, Bounds: new(e.X, e.Y, 1, 1))), result =>
            {
                s.QueryId = result.Value<string>("queryId"); s.Total = result.Value<int>("total"); ShowRows(s, result["events"]!["rows"]!.Take(8), 0);
            });
        }
        catch (Exception ex) { e.Player.SendErrorMessage("[History] " + Text(ex.Message)); }
    }
    private static string Text(string text) => new(text.Where(c => c >= ' ' && c is not ('[' or ']')).Take(180).ToArray());
    private static void Help(TSPlayer player, string verb)
    {
        player.SendInfoMessage(verb switch
        {
            "history" => "/history 敲击查点；/history <账号|#ID|*> <时间> [半径] [x y]；/history page <页码>。",
            "rollback" or "reenact" => "/" + verb + " <账号|#ID|*> <时间> [半径，默认50] [x y] → 预览 → /" + verb + " confirm [force]；后台须填写半径和中心坐标。",
            "rundo1" => "/rundo1 [本会话任务编号] → 撤销预览 → /rundo1 confirm [force]；仅撤销本人操作。",
            "prunehist" => "/prunehist <时间，如10d> [map|chest|all] → /prunehist confirm；清理超过此时间的记录，保留活动证据。",
            _ => "/hreset → /hreset confirm；清空全部世界历史，无法撤销；保留设置、箱子基线与审计故障标记。"
        });
    }
    public void Dispose()
    {
        disposed = true; GetDataHandlers.TileEdit.UnRegister(OnTileEdit);
        foreach (var command in registered) Commands.ChatCommands.Remove(command);
        foreach (var s in sessions.Values) Stop(s);
        sessions.Clear(); while (requests.TryDequeue(out _)) { }
    }
}
