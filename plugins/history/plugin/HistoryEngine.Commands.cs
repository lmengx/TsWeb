namespace TsWebHistory;

internal sealed partial class HistoryEngine
{
    private readonly object maintenanceGate = new();
    private volatile bool maintenance;

    public object CommandPage(string owner, string query, int offset)
    {
        var j = Start(owner, "events");
        Background(j, _ => { j.Result = Events(owner, query, offset); j.State = "completed"; });
        return Ticket(j);
    }

    public object CommandDispatch(string owner, Func<object> action)
    {
        var j = Start(owner, "command");
        Background(j, _ =>
        {
            var ticket = action(); var id = Newtonsoft.Json.Linq.JObject.FromObject(ticket).Value<string>("taskId");
            if (id != null && jobs.TryGetValue(id, out var child)) { j.Child = child; if (j.Cancel) Cancel(owner, id); }
            j.Result = ticket; j.State = "completed";
        });
        return Ticket(j);
    }

    public void CommandDiscardPlan(string owner, string id)
    {
        if (plans.TryGetValue(id, out var p) && p.Owner == owner && plans.TryRemove(id, out _)) Unwatch(p);
    }

    public object PruneExpired(string owner, Newtonsoft.Json.Linq.JObject request)
    {
        var chest = request.Value<string>("domain") switch { "chest" => true, "map" => false, _ => throw new ArgumentException("历史类型无效") };
        var days = chest ? store.ChestDays : store.RetentionDays;
        if (request["confirm"]?.Type != Newtonsoft.Json.Linq.JTokenType.Boolean || request.Value<bool>("confirm") != true ||
            request["days"]?.Type != Newtonsoft.Json.Linq.JTokenType.Integer || request.Value<long>("days") != days)
            throw new ArgumentException("清理设置已变化，请刷新并重新确认");
        return Prune(owner, Now - days * 86400000L, chest: chest);
    }

    // Administrative deletion runs on the existing FIFO writer, never on a game tick.
    // The same gate used by Start prevents new snapshots from racing a reset.
    public object Prune(string owner, long cutoff, bool reset = false, bool? chest = null)
    {
        lock (maintenanceGate)
        {
            if (maintenance || jobs.Values.Any(j => j.State is "queued" or "running" or "prepared"))
                throw new InvalidOperationException("还有 History 任务正在执行，请等待完成后再清理");
            if (!reset && !plans.IsEmpty) throw new InvalidOperationException("请先关闭活动回档预览");
            if (!reset && (cutoff <= 0 || cutoff > Now)) throw new ArgumentException("清理截止时间无效");
            var j = StartCore(owner, reset ? "reset" : "prune");
            maintenance = true;
            var deleted = 0L;
            void Step()
            {
                try
                {
                    Guard(j); j.State = "running";
                    if (reset)
                    {
                        deleted = store.ClearHistory();
                        foreach (var p in plans.Values) Unwatch(p);
                        plans.Clear(); queries.Clear(); applied.Clear();
                        foreach (var id in jobs.Keys.Where(id => id != j.Id)) jobs.TryRemove(id, out _);
                    }
                    else
                    {
                        // Preserve all evidence still used by a live query/undo chain.
                        var count = store.PurgeExpired(ProtectedCutoff(cutoff, chest), box: chest);
                        deleted += count;
                        if (count > 0) { Enqueue(Step); return; }
                    }
                    j.Result = new { deleted, reset, message = reset ? "历史记录已清除；保留设置、箱子基线和审计故障标记" : "过期历史清理完成；活动查询、撤销及待复核证据保留" };
                    j.State = "completed";
                }
                catch (Exception e) { j.Error = e.Message; j.State = j.Cancel ? "cancelled" : "failed"; }
                finally { if (j.State is not ("queued" or "running")) lock (maintenanceGate) maintenance = false; }
            }
            try { Enqueue(Step); }
            catch (Exception e) { maintenance = false; j.Error = e.Message; j.State = "failed"; }
            return Ticket(j);
        }
    }
}
