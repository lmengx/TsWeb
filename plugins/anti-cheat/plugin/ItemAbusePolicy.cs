using System.Collections.Generic;

namespace TShockData;

// Pure sliding-window policy. The caller supplies monotonic milliseconds.
internal sealed class ItemAbuseWindow
{
    private readonly Queue<long> events = new();

    public int Add(long now, int windowMilliseconds)
    {
        while (events.Count > 0 && now - events.Peek() >= windowMilliseconds)
            events.Dequeue();
        events.Enqueue(now);
        return events.Count;
    }

    // Rejected requests do not grow the queue or prolong a silent-drop penalty.
    public bool TryAdd(long now, int windowMilliseconds, int limit)
    {
        while (events.Count > 0 && now - events.Peek() >= windowMilliseconds)
            events.Dequeue();
        if (events.Count >= limit) return false;
        events.Enqueue(now);
        return true;
    }
}

internal static class ItemAbusePolicy
{
    public static bool IsNewDrop(int slot, int maxItems, int type, int stacks) =>
        slot == maxItems && type > 0 && stacks > 0;

    public static bool IsCoin(int type) => type is 71 or 72 or 73 or 74;

    public static bool CanOpenChest(int current, int requested, bool occupied) =>
        requested >= 0 && !occupied && (current < 0 || current == requested);

    public static bool CanActivateChest(int current, int requested) =>
        requested == -1 || (requested >= 0 && current == requested);
}

// The caller filters item-bearing returns. Count each catch once per bobber generation.
internal sealed class FishingCatchWindow
{
    private readonly Dictionary<int, (int Generation, bool Allowed)> catches = new();
    private long? lastCatch;
    public long BlockedUntil { get; private set; }

    public bool Observe(int identity, int generation, long now, int interval, out bool violation)
    {
        violation = false;
        if (catches.TryGetValue(identity, out var previous) && previous.Generation == generation)
            return previous.Allowed && now >= BlockedUntil;
        bool allowed = now >= BlockedUntil && (!lastCatch.HasValue || now - lastCatch.Value >= interval);
        lastCatch = now;
        if (!allowed && now >= BlockedUntil)
        {
            BlockedUntil = now + 5000;
            violation = true;
        }
        catches[identity] = (generation, allowed);
        return allowed;
    }
}
