using Terraria.GameContent.Drawing;

namespace TShockData;

internal enum ParticleFrequencyGroup { SnappingStone, HarpyCharm, Recharge, DownDash, Flint, RainbowBoulder, Stardust }

internal readonly record struct ParticleFrequencyViolation(
    int Player, ParticleFrequencyGroup Group, int Count, byte Type);

/// <summary>按玩家、粒子类型统计滚动窗口内的原始请求；静默丢弃仍计入踢出预算。</summary>
internal sealed class ParticleFrequencyPolicy
{
    private readonly TimeProvider _clock;
    private readonly object _sync = new();
    private readonly Dictionary<(int Player, byte Type), Queue<long>> _requests = new();
    private readonly Dictionary<int, Queue<long>> _boulderForwarded = new();
    private readonly Dictionary<int, int> _downDashDistanceViolations = new();
    private readonly HashSet<int> _blocked = new();

    internal ParticleFrequencyPolicy(TimeProvider? clock = null)
    {
        _clock = clock ?? TimeProvider.System;
    }

    internal static int WindowSeconds(ParticleFrequencyGroup group) => group is
        ParticleFrequencyGroup.SnappingStone or ParticleFrequencyGroup.Recharge or ParticleFrequencyGroup.Flint ? 10 : 1;

    internal static int Limit(ParticleFrequencyGroup group) => group switch
    {
        ParticleFrequencyGroup.SnappingStone or ParticleFrequencyGroup.Recharge or ParticleFrequencyGroup.Flint => 10,
        ParticleFrequencyGroup.HarpyCharm or ParticleFrequencyGroup.DownDash => 3,
        ParticleFrequencyGroup.RainbowBoulder => 100,
        ParticleFrequencyGroup.Stardust => 30,
        _ => throw new ArgumentOutOfRangeException(nameof(group))
    };
    internal static int ForwardLimit(ParticleFrequencyGroup group) => group == ParticleFrequencyGroup.RainbowBoulder ? 25 : Limit(group);

    internal bool Check(int player, byte type, out ParticleFrequencyViolation? violation, bool allowKick = true)
    {
        violation = null;
        lock (_sync)
        {
            if (_blocked.Contains(player)) return false;
            ParticleFrequencyGroup? group = (ParticleOrchestraType)type switch
            {
                ParticleOrchestraType.SnappingStone or ParticleOrchestraType.SnappingStoneMelee
                    or ParticleOrchestraType.SnappingStoneSummon => ParticleFrequencyGroup.SnappingStone,
                ParticleOrchestraType.HarpyCharm or ParticleOrchestraType.PhoenixQuiver
                    or ParticleOrchestraType.SeraphNecklace => ParticleFrequencyGroup.HarpyCharm,
                ParticleOrchestraType.SnappingStoneRecharge or ParticleOrchestraType.PyroclasticStoneRecharge
                    or ParticleOrchestraType.ArmletOfRuinRecharge => ParticleFrequencyGroup.Recharge,
                ParticleOrchestraType.DeadCellsDownDashExplosion => ParticleFrequencyGroup.DownDash,
                ParticleOrchestraType.DeadCellsFlint => ParticleFrequencyGroup.Flint,
                ParticleOrchestraType.RainbowBoulder4 => ParticleFrequencyGroup.RainbowBoulder,
                ParticleOrchestraType.StardustPunch => ParticleFrequencyGroup.Stardust,
                _ => null
            };
            if (group == null) return true;
            var key = (player, type);
            long now = _clock.GetTimestamp();
            int limit = Limit(group.Value);
            if (!_requests.TryGetValue(key, out var requests))
                _requests[key] = requests = new Queue<long>(limit);
            // 精确滑动过期，避免固定窗口边界将短时洪泛拆成两份预算。
            long windowTicks = WindowSeconds(group.Value) * _clock.TimestampFrequency;
            while (requests.Count > 0 && now - requests.Peek() >= windowTicks) requests.Dequeue();
            if (requests.Count >= limit)
            {
                // PE、平台未知、燧石与星尘特效只限流，不写入连接封锁状态。
                // 丢弃请求不入队，不延长窗口，也不阻断该玩家的其他粒子。
                if (allowKick && group is not (ParticleFrequencyGroup.Stardust or ParticleFrequencyGroup.Flint))
                {
                    violation = new(player, group.Value, requests.Count + 1, type);
                    _blocked.Add(player);
                }
                return false;
            }
            // 类型 50 的软限流丢包仍记录原始请求，以便第 101 包踢出。
            requests.Enqueue(now);
            if (group == ParticleFrequencyGroup.RainbowBoulder)
            {
                // 放行额度单独统计，避免持续 26～100/s 时后续全部饿死。
                int forwardLimit = ForwardLimit(group.Value);
                if (!_boulderForwarded.TryGetValue(player, out var forwarded))
                    _boulderForwarded[player] = forwarded = new Queue<long>(forwardLimit);
                while (forwarded.Count > 0 && now - forwarded.Peek() >= windowTicks) forwarded.Dequeue();
                if (forwarded.Count >= forwardLimit) return false;
                forwarded.Enqueue(now);
            }
            return true;
        }
    }

    internal bool CheckDownDashDistance(int player, bool withinRange, out int violations)
    {
        lock (_sync)
        {
            violations = 0;
            if (_blocked.Contains(player)) return false;
            if (withinRange) return true;
            _downDashDistanceViolations.TryGetValue(player, out int previous);
            violations = previous + 1;
            _downDashDistanceViolations[player] = violations;
            if (violations == 3) _blocked.Add(player);
            return false;
        }
    }

    internal bool TryBlock(int player)
    {
        lock (_sync) return _blocked.Add(player);
    }

    internal void ClearPlayer(int player)
    {
        lock (_sync)
        {
            foreach (var key in _requests.Keys.Where(key => key.Player == player).ToArray()) _requests.Remove(key);
            _blocked.Remove(player);
            _downDashDistanceViolations.Remove(player);
            _boulderForwarded.Remove(player);
        }
    }

    internal void Clear()
    {
        lock (_sync) { _requests.Clear(); _blocked.Clear(); _downDashDistanceViolations.Clear(); _boulderForwarded.Clear(); }
    }
}
