using static TShockData.ItemAudit;

namespace TShockData;

// Per-login streaming reconciler. Online collection and legacy replay use the
// same code. No ordinary events, receipts or login snapshots go to the writer.
internal sealed partial class ItemAuditWindow(Action<Entry> write, Action? clipped = null)
{
    private const int LookBack = 3000, LookAhead = 250, Capacity = 2048;
    private const long Platinum = 1000000;
    private static bool Coin(int type) => type is >= 71 and <= 74;
    private static long Units(ItemAudit.Stack s) => s.Count * (s.Type switch
    {
        72 => 100L,
        73 => 10000L,
        74 => Platinum,
        _ => 1L
    });
    private static (int, int) Key(ItemAudit.Stack s) => Coin(s.Type) ? (71, 0) : (s.Type, s.Prefix);
    private sealed class Change(Entry entry)
    {
        internal readonly Entry Entry = entry;
        internal Fact Fact => Entry.Fact;
        internal long Debit = Math.Max(0, Difference(entry.Fact.Before, entry.Fact.After));
        internal long TotalBefore, TotalAfter, PreviousSlot, PreviousItem;
        internal long Increase => Math.Max(0, Difference(Fact.After, Fact.Before));
        private static long Difference(ItemAudit.Stack a, ItemAudit.Stack b) =>
            Units(a) - (Key(a) == Key(b) ? Units(b) : 0);
    }
    private sealed class Growth
    {
        internal long Amount, Matched, Largest;
        internal Entry Primary;
        internal bool Jump;
        internal Entry? Cost1, Cost2;
        internal long? Recycled;
        internal List<Change>? Changes;
        internal string? Chain;
        internal GrowthStep[]? Steps;
        internal bool Empty;
    }
    private readonly Queue<Change> recent = new();
    private readonly Queue<Change> pending = new();
    private readonly Dictionary<(int, int), Growth> frame = new();
    // Negative samples reference the live debit so a later matched transfer
    // neither counts as a gain nor suppresses a real gain later in the window.
    private readonly Queue<(long Time, (int, int) Key, long Gain, Change? Loss)> history = new();
    private readonly Queue<(long Time, int Npc, long Change)> fees = new();

    private void Clipped() => (clipped ?? ItemAudit.Clipped)();
    internal void Finish() => Drain(long.MaxValue);

    internal void Flush(List<Entry> entries, long now)
    {
        foreach (var e in entries)
        {
            var f = e.Fact;
            if (f.Kind is "baseline" or "session") { Inventory(e, null); continue; }
            if (f.Kind == "delivery")
            {
                Inventory(e, null);
                if (f.Result != "committed" || f.Authorized == null || f.Delivered != f.Authorized ||
                    f.Price != f.Paid || (f.Source == "ShopUI" && f.Price == null))
                    write(e with { Fact = f with { Finding = "conflict" } });
                continue;
            }
            if (f.Kind is not ("slot" or "pickup" or "chest" or "craft_material")) continue;
            if (f.Result == "unverified")
            {
                Inventory(e, null);
                write(e with { Fact = f with { Finding = "mismatch" } });
                continue;
            }
            if (pending.Count >= Capacity)
            {
                Drain(e.Time - LookAhead - 1);
                if (pending.Count >= Capacity) { Clipped(); ProcessFrame(); }
            }
            if (recent.Count >= Capacity)
            {
                Drain(e.Time - LookAhead - 1);
                if (recent.Count >= Capacity)
                {
                    Clipped();
                    if (pending.TryPeek(out var p) && p.Entry.Seq <= recent.Peek().Entry.Seq)
                        ProcessFrame();
                    recent.Dequeue();
                }
            }
            var c = new Change(e);
            ObserveSource(c);
            if (f.Kind == "craft_material") continue;
            if (f.Kind == "slot")
            {
                Inventory(e, c);
                pending.Enqueue(c);
            }
            if (c.Debit > 0) recent.Enqueue(c);
        }
        Drain(now - LookAhead - 1);
    }

    private void Drain(long cutoff)
    {
        while (pending.TryPeek(out var p) && p.Entry.Time <= cutoff) ProcessFrame();
        while (recent.TryPeek(out var d) && (d.Debit == 0 || d.Entry.Time < cutoff - LookBack)) recent.Dequeue();
    }

    private void ProcessFrame()
    {
        frame.Clear();
        var head = pending.Peek().Entry;
        long now = head.Time;
        while (history.TryPeek(out var old) && old.Time < now - 10000) history.Dequeue();
        while (fees.TryPeek(out var fee) && fee.Time < now - 10000) fees.Dequeue();
        while (pending.TryPeek(out var c) && c.Entry.Tick == head.Tick)
        {
            pending.Dequeue();
            var f = c.Fact;
            if (f.Npc > 0 && (Coin(f.Before.Type) || Coin(f.After.Type)))
            {
                if (fees.Count == Capacity) fees.Dequeue();
                fees.Enqueue((c.Entry.Time, f.Npc, (Coin(f.Before.Type) ? Units(f.Before) : 0) - (Coin(f.After.Type) ? Units(f.After) : 0)));
            }
            if (c.Debit > 0) Remember(now, Key(f.Before), 0, c);
            if (c.Increase > 0) Match(c);
            if (Coin(f.Before.Type) || Coin(f.After.Type))
            {
                previousMoney = lastMoney;
                lastMoney = c;
            }
        }
        foreach (var (key, g) in frame) Evaluate(key, g, now);
    }
    private Growth Group((int, int) key)
    {
        if (!frame.TryGetValue(key, out var g)) frame[key] = g = new();
        return g;
    }

    private void Match(Change c)
    {
        var e = c.Entry; var f = c.Fact;
        var key = Key(f.After);
        long left = c.Increase;
        if (Exchange(c)) return;
        // Debits are consumed once across frames. Prefer an exact move to
        // partial splits. Reversed packet order requires a nearby counterpart.
        for (int pass = 0; pass < 2 && left > 0; pass++)
        {
            foreach (var d in recent)
            {
                if (left <= 0) break;
                var y = d.Entry;
                long age = e.Time - y.Time;
                if (d.Debit <= 0 || y.Seq == e.Seq || age > LookBack || age < -LookAhead ||
                    Key(d.Fact.Before) != key) continue;
                if (d.Fact.Kind == "slot" && d.Fact.Slot == f.Slot && d.Fact.Before.Type == f.After.Type &&
                    !(y.Seq + 1 == e.Seq && age <= 500 && d.Fact.After.Type == 0 && f.Before.Type == 0 &&
                      d.Debit == c.Increase && d.Debit == Units(d.Fact.Before))) continue;
                if (y.Seq > e.Seq && y.Tick != e.Tick)
                {
                    // Sorting a backpack can span two ticks and dozens of slot updates.
                    bool reorder = age >= -50 && y.Seq - e.Seq <= 64 && !Coin(f.After.Type) &&
                        d.Fact.Kind == "slot" && d.Fact.Result == "verified" && f.Result == "verified" &&
                        d.Debit == Units(d.Fact.Before) && d.Debit == c.Increase;
                    if ((!reorder && y.Seq - e.Seq > 4) || y.Fact.Before.Type != f.After.Type || d.Debit != left) continue;
                }
                if (pass == 0 && d.Debit != left) continue;
                long take = Math.Min(d.Debit, left);
                d.Debit -= take;
                left -= take;
            }
        }
        if (left == 0) return;
        var g = Group(key);
        g.Amount += left;
        g.Matched += c.Increase - left;
        bool ordinary = !Coin(f.After.Type);
        if (ordinary && f.Result == "verified" && f.Before.Type != f.After.Type && left >= 50)
            g.Empty = true;
        if (ordinary && left == c.Increase)
            (g.Changes ??= new()).Add(c);
        bool jump = f.Result == "verified" && f.Before.Type == f.After.Type && f.Before.Prefix == f.After.Prefix &&
            f.Before.Count > 0 && (ordinary || f.After.Type == 74) && left >= 9L * Units(f.Before);
        if (jump || !g.Jump && left > g.Largest)
        {
            g.Primary = e; g.Largest = left; g.Jump = jump;
        }
    }

    private void Remember(long now, (int, int) key, long gain, Change? loss)
    {
        if (history.Count >= Capacity) { history.Dequeue(); Clipped(); }
        history.Enqueue((now, key, gain, loss));
    }

    private void Evaluate((int, int) key, Growth g, long now)
    {
        bool coin = key.Item1 == 71;
        bool exchange = g.Cost1 != null;
        if (!exchange && Explained(key, g, now)) return;
        if (!coin) Chains(key, g);
        long net = g.Amount;
        int gains = 1;
        if (!g.Jump && g.Amount < (coin ? Platinum : 999))
        {
            foreach (var sample in history)
            {
                if (sample.Key != key) continue;
                if (sample.Gain < 0) { net = g.Amount; gains = 1; continue; }
                net += sample.Gain - (sample.Loss?.Debit ?? 0);
                if (sample.Gain > 0) gains++;
            }
        }
        var e = g.Primary; var f = e.Fact;
        string? trigger = exchange ? "exchange" : g.Chain != null ? g.Chain : g.Jump ? (g.Steps != null ? "total_jump" : "stack_jump") :
            g.Amount >= (coin ? Platinum : 999) ? (coin ? "large_coin" : "large_item") :
            g.Empty ? "new_stack" : gains >= 3 && net >= (coin ? Platinum : 100) ? "repeated" : null;
        // Do not count the same positive history toward multiple findings.
        Remember(now, key, trigger == null ? g.Amount : -1, null);
        if (trigger == null) return;
        string reason = exchange ? "exchange" : g.Chain != null ? "doubling" : f.Npc > 0 ? "npc" :
            g.Jump ? (g.Steps != null ? "total_jump" : "jump") : trigger == "new_stack" ? "new_stack" : trigger == "repeated" ? "repeated" : coin ? "money" : "gain";
        if (exchange)
        {
            void Cost(Entry? src)
            {
                if (src is Entry x) write(x with { Fact = x.Fact with { Finding = "cost", Trigger = null, Amount = null } });
            }
            Cost(g.Cost2); Cost(g.Cost1);
        }
        long paid = 0;
        if (f.Npc > 0)
        {
            foreach (var x in fees) if (x.Npc == f.Npc) paid += x.Change;
            fees.Clear();
        }
        write(e with
        {
            Fact = f with
            {
                Trigger = trigger,
                Amount = trigger == "repeated" ? net : g.Amount,
                Finding = reason,
                Unmatched = g.Amount,
                Matched = g.Matched > 0 ? g.Matched : null,
                Spend = paid > 0 ? paid : null,
                CurrencyFrom = g.Cost1?.Fact.Before.Type,
                Recycled = g.Recycled,
                Steps = g.Steps
            }
        });
    }
}
