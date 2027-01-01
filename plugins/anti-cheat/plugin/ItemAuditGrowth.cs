using static TShockData.ItemAudit;
using Stack = TShockData.ItemAudit.Stack;

namespace TShockData;

internal sealed partial class ItemAuditWindow
{
    private Change? lastMoney, previousMoney;
    private readonly Dictionary<int, (long Time, long Seq, int Type, long Value)> split = new();
    private static bool Payment(Change? d, Entry credit)
    {
        if (d == null || credit.Time - d.Entry.Time is < 0 or > 500) return false;
        var f = d.Fact;
        return f.Npc == 0 && f.Result == "verified" && Coin(f.Before.Type) &&
            (f.After.Type == 0 || f.After.Type == f.Before.Type) &&
            d.Debit > 0 && d.Debit == Units(f.Before) - Units(f.After);
    }

    // One or two consecutive coin debits, possibly interleaved with unrelated item packets.
    // Work in copper, reserve the cost once and never use the next conversion as change.
    private bool Exchange(Change c)
    {
        var e = c.Entry;
        var f = c.Fact;
        int to = f.After.Type;
        if (!Coin(to) || f.Npc != 0 || f.Result != "verified" ||
            (f.Before.Type != 0 && f.Before.Type != to) || !Payment(lastMoney, e)) return false;
        var first = lastMoney!;
        int from = first.Fact.Before.Type;
        if (Math.Abs(from - to) != 1) return false;
        long unit = Units(new Stack(Math.Max(from, to), 0, 1));
        long cost = first.Debit;
        Change? second = null;
        if (cost % unit != 0 && Payment(previousMoney, e) && previousMoney!.Fact.Before.Type == from)
        {
            second = previousMoney;
            cost += second.Debit;
        }
        if (cost % unit != 0 || c.Increase < cost) return false;
        long extra = c.Increase - cost;
        if (extra > 0)
        {
            // An exact transfer, additional same-frame coin cost or pickup
            // can balance an apparent difference. Let regular matching decide.
            long other = 0;
            foreach (var d in recent)
            {
                if (d == first || d == second || d.Debit <= 0 || !Coin(d.Fact.Before.Type) ||
                    e.Time - d.Entry.Time is < -LookAhead or > LookBack) continue;
                if (d.Debit == c.Increase && d.Fact.Before.Type == to && d.Entry.Seq < e.Seq) return false;
                if (d.Entry.Tick == e.Tick || d.Fact.Kind != "slot" && d.Entry.Seq < e.Seq &&
                    e.Time - d.Entry.Time <= 500) other += d.Debit;
            }
            if (other >= extra) return false;
        }
        long reused = 0;
        void Consume(Change d)
        {
            if (split.Remove(d.Fact.Slot, out var prior) && prior.Type == from &&
                d.PreviousSlot == prior.Seq && e.Time - prior.Time is >= 0 and <= 10000)
                reused += Math.Min(prior.Value, d.Debit);
            d.Debit = 0;
        }
        Consume(first);
        if (second != null) Consume(second);
        if (from > to) split[f.Slot] = (e.Time, e.Seq, to, cost);
        if (extra > 0)
            Evaluate((71, 0), new Growth { Primary = e, Amount = extra, Matched = cost,
                Cost1 = first.Entry, Cost2 = second?.Entry, Recycled = reused > 0 ? reused : null }, e.Time);
        return true;
    }

    private bool initialized;
    private readonly Dictionary<int, Stack> inventory = new();
    private readonly Dictionary<(int, int), long> totals = new();
    private readonly Dictionary<int, long> slotSequence = new();
    private readonly Dictionary<(int, int), long> itemSequence = new();
    private void Inventory(Entry e, Change? c)
    {
        var f = e.Fact;
        if (f.Kind == "session") { initialized = true; return; }
        if (f.Slot < 0) return;
        if (c != null) c.PreviousSlot = slotSequence.GetValueOrDefault(f.Slot);
        slotSequence[f.Slot] = e.Seq;
        if (!initialized) return;
        var old = inventory.GetValueOrDefault(f.Slot);
        var next = f.Actual ?? f.After;
        if (old.Type != 0)
        {
            totals[Key(old)] -= old.Count;
            if (Key(old) != Key(next)) itemSequence[Key(old)] = e.Seq;
        }
        if (next.Type == 0) { inventory.Remove(f.Slot); return; }
        inventory[f.Slot] = next;
        var key = Key(next);
        long total = totals.GetValueOrDefault(key) + next.Count;
        totals[key] = total;
        if (c != null) c.PreviousItem = itemSequence.GetValueOrDefault(key);
        itemSequence[key] = e.Seq;
        if (c != null && old == f.Before && c.Increase > 0 && !Coin(next.Type))
        {
            c.TotalBefore = total - c.Increase;
            c.TotalAfter = total;
        }
    }

    private readonly Dictionary<(int, int, int), (GrowthStep Step, long? PendingTick)> lastGrowth = new();
    private void Chains((int, int) key, Growth g)
    {
        if (g.Changes == null) return;
        // For a batch of distinct slot increases in one frame, compare the
        // frame endpoints as well. Intervening transfers break continuity.
        var first = g.Changes[0];
        bool batch = g.Changes.Count > 1 && first.TotalBefore > 0;
        long previous = first.PreviousItem;
        foreach (var c in g.Changes)
        {
            batch &= c.Fact.Result == "verified" && c.TotalAfter > 0 && c.PreviousItem == previous;
            previous = c.Entry.Seq;
        }
        foreach (var c in g.Changes)
        {
            var f = c.Fact;
            bool verified = f.Result == "verified";
            if (!verified && f.Result != "accepted") continue;
            void Step(int slot, long before, long after, long priorSeq)
            {
                var id = (key.Item1, key.Item2, slot);
                if (before <= 0 || after < 2 * before) { lastGrowth.Remove(id); return; }
                var step = new GrowthStep(c.Entry.Time, c.Entry.Seq, slot, before, after);
                if (verified && g.Chain == null && lastGrowth.TryGetValue(id, out var prior) &&
                    (prior.PendingTick == null || prior.PendingTick == c.Entry.Tick) &&
                    prior.Step.Seq == priorSeq && prior.Step.After == before &&
                    step.Time - prior.Step.Time is >= 0 and <= 60000)
                {
                    g.Chain = slot < 0 ? "total_chain" : "stack_chain";
                    g.Steps = [prior.Step, step];
                    g.Primary = c.Entry;
                }
                if (lastGrowth.Count >= Capacity) { lastGrowth.Clear(); Clipped(); }
                lastGrowth[id] = (step, verified ? null : c.Entry.Tick);
                if (verified && slot < 0 && after >= before * 10 && !g.Jump && g.Chain == null)
                {
                    g.Jump = true;
                    g.Steps = [step];
                    g.Primary = c.Entry;
                }
            }
            if (f.Before.Type == f.After.Type && f.Before.Prefix == f.After.Prefix)
                Step(f.Slot, f.Before.Count, f.After.Count, c.PreviousSlot);
            if (!batch) Step(-1, c.TotalBefore, c.TotalAfter, c.PreviousItem);
            else if (c == g.Changes[^1]) Step(-1, first.TotalBefore, c.TotalAfter, first.PreviousItem);
        }
    }
}
