namespace TShockData;

/// <summary>只为服务器近期见过的所属巨石保留尾包宽限；收到尾包本身不会延长宽限。</summary>
internal sealed class ParticleBoulderSourcePolicy
{
    internal const int GraceSeconds = 2;
    private readonly TimeProvider _clock;
    private readonly long _graceTicks;
    private readonly object _sync = new();
    private readonly Dictionary<int, long> _lastSeen = new();

    internal ParticleBoulderSourcePolicy(TimeProvider? clock = null)
    {
        _clock = clock ?? TimeProvider.System;
        _graceTicks = GraceSeconds * _clock.TimestampFrequency;
    }

    internal void Observe(int player)
    {
        lock (_sync) _lastSeen[player] = _clock.GetTimestamp();
    }

    internal bool Allows(int player, bool hasOwnedBoulder)
    {
        lock (_sync)
        {
            long now = _clock.GetTimestamp();
            if (hasOwnedBoulder)
            {
                _lastSeen[player] = now;
                return true;
            }
            if (_lastSeen.TryGetValue(player, out long lastSeen) && now - lastSeen < _graceTicks) return true;
            _lastSeen.Remove(player);
            return false;
        }
    }

    internal void ClearPlayer(int player) { lock (_sync) _lastSeen.Remove(player); }
    internal void Clear() { lock (_sync) _lastSeen.Clear(); }
}
