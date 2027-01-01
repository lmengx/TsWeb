namespace TShockData;

/// <summary>真实配装切换的一次性特效凭证；不以客户端粒子包本身授予凭证。</summary>
internal sealed class ParticleLoadoutPolicy
{
    internal const int ValidSeconds = 2;
    internal const int MaxPendingPerLoadout = 500;
    private readonly TimeProvider _clock;
    private readonly object _sync = new();
    private readonly Dictionary<(int Player, int Loadout), Queue<long>> _pending = new();

    internal ParticleLoadoutPolicy(TimeProvider? clock = null) => _clock = clock ?? TimeProvider.System;

    internal void Record(int player, int loadout)
    {
        lock (_sync)
        {
            var key = (player, loadout);
            if (!_pending.TryGetValue(key, out var queue)) _pending[key] = queue = new();
            long now = _clock.GetTimestamp();
            Expire(queue, now);
            if (queue.Count >= MaxPendingPerLoadout) queue.Dequeue();
            queue.Enqueue(now);
        }
    }

    internal bool Consume(int player, int loadout)
    {
        lock (_sync)
        {
            var key = (player, loadout);
            if (!_pending.TryGetValue(key, out var queue)) return false;
            Expire(queue, _clock.GetTimestamp());
            bool allowed = queue.TryDequeue(out _);
            if (queue.Count == 0) _pending.Remove(key);
            return allowed;
        }
    }

    private void Expire(Queue<long> queue, long now)
    {
        while (queue.TryPeek(out long first) && now - first >= ValidSeconds * _clock.TimestampFrequency)
            queue.Dequeue();
    }

    internal void ClearPlayer(int player)
    {
        lock (_sync)
            foreach (var key in _pending.Keys.Where(key => key.Player == player).ToArray()) _pending.Remove(key);
    }

    internal void Clear() { lock (_sync) _pending.Clear(); }
}
