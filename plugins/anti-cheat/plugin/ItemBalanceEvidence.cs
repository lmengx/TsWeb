using Terraria;
using Terraria.ID;
using TShockAPI;

namespace TShockData;

// Bounds apply per account/world and settlement. Never retain packet or player references after Commit.
internal sealed class ItemBalanceEvidence
{
    private const int Limit = 64;
    private readonly record struct Stack(int Type, int Prefix, int Count)
    {
        public override string ToString() => Count > 0 && Type > 0 ? $"{Type}/{Prefix}×{Count}" : "空";
    }
    private readonly record struct Move(long At, int Chest, int Slot, Stack Before, Stack After, bool Rejected = false);
    private readonly Queue<(GetDataHandledEventArgs Event, Move Move)> pending = new();
    private readonly Queue<Move> history = new();
    private readonly Dictionary<(int Identity, int Generation), (int Rope, long At, GetDataHandlers.NewProjectileEventArgs? Event)> coils = new();
    private bool truncated;

    private void Record(GetDataHandledEventArgs e, int chest, int slot, Stack before, Stack after)
    {
        if (before == after) return;
        if (pending.Count == Limit) { pending.Dequeue(); truncated = true; }
        pending.Enqueue((e, new(ItemBalanceMonitor.Clock(), chest, slot, before, after)));
    }

    internal void Slot(GetDataHandlers.PlayerSlotEventArgs e, Item old) =>
        Record(e, -1, e.Slot, new(old.type, old.prefix, old.stack), new(e.Type, e.Prefix, e.Stack));

    internal void Chest(GetDataHandlers.ChestItemEventArgs e, Item old) =>
        Record(e, e.ID, e.Slot, new(old.type, old.prefix, old.stack), new(e.Type, e.Prefix, e.Stacks));

    internal void NewDrop(GetDataHandlers.ItemDropEventArgs e) =>
        Record(e, -2, 0, default, new(e.Type, e.Prefix, e.Stacks));

    internal void Projectile(GetDataHandlers.NewProjectileEventArgs e)
    {
        int rope = e.Type switch { 171 => 965, 475 => 2996, 505 => 3077, 506 => 3078, _ => 0 };
        if (rope != 0 && coils.Count < Limit) coils.TryAdd((e.Identity, e.Generation), (rope, ItemBalanceMonitor.Clock(), e));
    }

    internal void Commit()
    {
        while (pending.TryDequeue(out var entry))
        {
            if (history.Count == Limit) { history.Dequeue(); truncated = true; }
            history.Enqueue(entry.Move with { Rejected = entry.Event.Handled });
        }
        if (coils.Count == 0) return;
        foreach (var pair in coils)
        {
            if (pair.Value.Event == null) continue;
            coils[pair.Key] = (pair.Value.Event.Handled ? 0 : pair.Value.Rope, pair.Value.At, null);
        }
    }

    // Projectile.Kill returns one partial stack, or an intact coil when nothing was placed.
    // Reconcile only whole, observed refunds with an unspent, matching coil loss.
    internal void MatchRopeReturns(List<BalanceDifference> residual, Dictionary<BalanceItem, long> unused)
    {
        if (truncated || coils.Count == 0) return;
        foreach (var group in coils.Values.Where(x => x.Rope != 0).GroupBy(x => x.Rope))
        {
            int rope = group.Key;
            var coil = new BalanceItem(rope switch { 965 => 985, 2996 => 3005, 3077 => 3079, _ => 3080 }, 0);
            int index = residual.FindIndex(r => r.Item == new BalanceItem(rope, 0));
            if (index < 0 || unused.GetValueOrDefault(coil) <= 0) continue;
            int Amount(Stack s) => s.Type == coil.Type && s.Prefix == 0 ? s.Count : 0;
            long lost = history.Where(m => !m.Rejected && m.Chest == -1 && m.Slot != PlayerItemSlotID.TrashItem)
                .Sum(m => Amount(m.Before) - Amount(m.After));
            var launches = group.Select(x => x.At).Order().ToList();
            long available = Math.Min(lost, Math.Min(unused[coil], launches.Count));
            if (available <= 0) continue;
            var row = residual[index];
            long credit = 0;
            foreach (var m in history)
            {
                if (m.Rejected || m.Chest != -2 || m.After.Type != rope || m.After.Prefix != 0
                    || m.After.Count is < 1 or > 9 || m.After.Count > row.Quantity - credit) continue;
                int launch = launches.FindIndex(at => m.At >= at && m.At - at <= 5000);
                if (launch < 0) continue;
                launches.RemoveAt(launch);
                credit += m.After.Count;
                unused[coil]--;
                if (--available == 0) break;
            }
            if (credit == 0) continue;
            if (credit == row.Quantity) residual.RemoveAt(index);
            else residual[index] = row with { Quantity = row.Quantity - credit,
                Sources = new Dictionary<string, long>(row.Sources) { ["绳圈弹幕余绳返还抵消"] = -credit } };
        }
    }

    // Only discard the part added to trash within this settlement. Never turn
    // destruction of an older stack into a debit available for recipes or transfers.
    internal void MatchDiscardedTrash(List<BalanceDifference> residual)
    {
        if (truncated || residual.Count == 0) return;
        Stack last = default;
        int added = 0;
        foreach (var move in history)
        {
            if (move.Rejected || move.Chest != -1 || move.Slot != PlayerItemSlotID.TrashItem) continue;
            var old = move.Before;
            var next = move.After;
            if (old != last) added = 0;
            if (old.Type == next.Type && old.Prefix == next.Prefix)
                added = Math.Max(0, added + next.Count - old.Count);
            else
            {
                if (added > 0 && next.Type > 0 && next.Count > 0)
                {
                    var key = ItemBalanceLedger.Normalize(old.Type, old.Prefix, added, out long destroyed);
                    int index = residual.FindIndex(r => r.Item == key);
                    if (index >= 0)
                    {
                        var row = residual[index];
                        string source = $"背包/装备/银行槽 {PlayerItemSlotID.TrashItem}";
                        const string label = "垃圾槽当窗新增后被覆盖";
                        long available = row.Sources.GetValueOrDefault(source) + row.Sources.GetValueOrDefault(label);
                        long amount = Math.Min(row.Quantity, Math.Min(available, destroyed));
                        if (amount == row.Quantity) residual.RemoveAt(index);
                        else if (amount > 0) residual[index] = row with { Quantity = row.Quantity - amount,
                            Sources = new Dictionary<string, long>(row.Sources) { [label] = row.Sources.GetValueOrDefault(label) - amount } };
                    }
                }
                added = next.Type > 0 ? next.Count : 0;
            }
            last = next;
        }
    }

    // A partial recipe needs an observed full batch and a continuous reduction
    // of that same stack. A small net increase alone is insufficient evidence.
    internal bool PartialBatch(BalanceItem key, int batch, long remaining)
    {
        if (truncated || batch <= 1 || remaining % batch == 0) return false;
        Move? gain = null;
        foreach (var move in history)
        {
            if (move.Rejected || move.Chest != -1 || move.Slot > PlayerItemSlotID.InventoryMouseItem) continue;
            bool Matches(Stack stack) => stack.Type == key.Type && stack.Prefix == key.Prefix;
            if (!Matches(move.Before) && !Matches(move.After)) continue;
            if (!Matches(move.After) || move.After.Count <= 0) { gain = null; continue; }
            int delta = move.After.Count - (Matches(move.Before) ? move.Before.Count : 0);
            if (delta > 0)
            {
                gain = delta % batch == 0 ? move : null;
                continue;
            }
            if (gain is not { } start || start.Slot != move.Slot || start.After != move.Before
                || move.At - start.At is < 0 or > 3000) { gain = null; continue; }
            int original = Matches(start.Before) ? start.Before.Count : 0;
            if (move.After.Count - original == remaining)
                return true;
            gain = start with { After = move.After };
        }
        return false;
    }

    // Classify arithmetic patterns for review only. Never credit them as transfers.
    private static string Pattern(BalanceDifference row)
    {
        if (row.Item.Type == 71) return "";
        if (row.Sources.GetValueOrDefault("完整配方核对抵消") == -row.Quantity)
            return "；复核提示：配方抵消量等于剩余量";
        var sources = row.Sources.Where(p => p.Value != 0).ToArray();
        if (sources.Length == 0) return "";
        if (sources.All(p => p.Key.StartsWith("地面物品 ", StringComparison.Ordinal) || p.Key == "新丢出物品"))
            return "；复核提示：仅见地面差额，未见同物品入槽净增";
        if (sources.Length != 2 || sources.Any(p => !p.Key.StartsWith("背包/装备/银行槽 ", StringComparison.Ordinal)
            && !p.Key.StartsWith("箱子 ", StringComparison.Ordinal))) return "";
        long lost = -sources.Min(p => p.Value), received = sources.Max(p => p.Value);
        if (lost <= 0 || received % lost != 0 || received / lost is not (2 or 10 or 100)) return "";
        return $"；复核提示：跨槽累计正项为负项绝对值的{received / lost}倍，未确认同笔转移";
    }

    internal string Describe(BalanceDifference row, List<BalanceDifference> rows)
    {
        bool Relevant(Stack stack) => stack.Type == row.Item.Type || row.Item.Type == 71 && stack.Type is >= 72 and <= 74;
        var moves = history.Select((move, i) => (move, i)).Where(x => Relevant(x.move.Before) || Relevant(x.move.After)).ToArray();
        var parts = new List<string>();
        foreach (var (m, index) in moves.TakeLast(8))
        {
            string slot = m.Chest switch { -2 => "新地面", -1 => $"槽{m.Slot}", _ => $"箱{m.Chest}槽{m.Slot}" };
            var previous = history.Take(index).LastOrDefault(x => !x.Rejected && x.Chest == m.Chest && x.Slot == m.Slot);
            string gap = m.Chest != -2 && previous != default && previous.After != m.Before ? "前值不连续" : "";
            parts.Add($"+{m.At - moves[0].move.At}ms {slot} {m.Before}→{m.After}{gap}{(m.Rejected ? "已接管" : "")}");
        }
        string trace = parts.Count == 0 ? "" : $"；变动片段{(truncated || moves.Length > 8 ? "（截取）" : "")}：{string.Join("，", parts)}";
        if (row.Sources.ContainsKey("完整配方核对抵消"))
        {
            var losses = rows.Where(x => x.Quantity < 0).Take(12).Select(x => $"{x.Item.Type}/{x.Item.Prefix}×{-x.Quantity}");
            trace += "；同窗净减（最多12项，未必用于合成）：" + string.Join("，", losses);
        }
        // Do not infer a purchase or an opening from net-positive bags. Preserve
        // observed decreases alongside the products so a reviewer can verify them.
        if (row.Item.Type != 71)
        {
            var containers = ItemBalanceLootCatalog.Rules.Where(rule => rule.Outputs.ContainsKey(row.Item.Type)
                && history.Any(m => !m.Rejected && m.Chest == -1 && m.Before.Type == rule.ItemId
                    && (m.After.Type != rule.ItemId || m.After.Count < m.Before.Count))).Take(3);
            foreach (var rule in containers)
            {
                var observed = history.Where(m => m.Chest == -1 && !m.Rejected
                    && (m.Before.Type == rule.ItemId || m.After.Type == rule.ItemId)).TakeLast(4);
                trace += $"；关联容器{rule.ItemId}变动（未确认开袋）：" + string.Join("，",
                    observed.Select(m => $"槽{m.Slot} {m.Before}→{m.After}"));
            }
        }
        return Pattern(row) + trace;
    }

    internal void Clear()
    {
        history.Clear();
        coils.Clear();
        truncated = false;
    }
}
