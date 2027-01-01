using System;
using System.Collections.Generic;
using System.Linq;
using Terraria.GameContent.Drawing;

namespace TShockData;

internal enum ParticleRequestDecision { Allow, RateLimited, Illegal }

/// <summary>Terraria 1.4.5.8 原版客户端上行白名单；按玩家、粒子类型独立统计已放行请求。</summary>
internal sealed class ParticleRequestPolicy
{
    internal const int LimitPerSecond = 500;

    private static readonly HashSet<byte> AllowedTypes = new()
    {
        (byte)ParticleOrchestraType.Keybrand,
        (byte)ParticleOrchestraType.BlackLightningHit,
        (byte)ParticleOrchestraType.RainbowRodHit,
        (byte)ParticleOrchestraType.StardustPunch,
        (byte)ParticleOrchestraType.NightsEdge,
        (byte)ParticleOrchestraType.TrueNightsEdge,
        (byte)ParticleOrchestraType.Excalibur,
        (byte)ParticleOrchestraType.TrueExcalibur,
        (byte)ParticleOrchestraType.TerraBlade,
        (byte)ParticleOrchestraType.ChlorophyteLeafCrystalShot,
        (byte)ParticleOrchestraType.SlapHand,
        (byte)ParticleOrchestraType.FlyMeal,
        (byte)ParticleOrchestraType.VampireOnFire,
        (byte)ParticleOrchestraType.ItemTransfer,
        (byte)ParticleOrchestraType.LoadoutChange,
        (byte)ParticleOrchestraType.Digestion,
        (byte)ParticleOrchestraType.WaffleIron,
        (byte)ParticleOrchestraType.ShimmerTownNPC,
        (byte)ParticleOrchestraType.DeadCellsDownDashExplosion,
        (byte)ParticleOrchestraType.UFOLaser,
        (byte)ParticleOrchestraType.DeadCellsFlint,
        (byte)ParticleOrchestraType.MoonLordWhipHit,
        (byte)ParticleOrchestraType.MoonLordWhipEye,
        (byte)ParticleOrchestraType.PlayerVoiceOverrideSound,
        (byte)ParticleOrchestraType.RainbowBoulder4,
        (byte)ParticleOrchestraType.ClassyCane,
        (byte)ParticleOrchestraType.MagnetSphereBolt,
        (byte)ParticleOrchestraType.HeatRay,
        (byte)ParticleOrchestraType.ShadowbeamFriendly,
        (byte)ParticleOrchestraType.HeroicisSetSpawnSound,
        (byte)ParticleOrchestraType.BlueLightningSmallLong,
        (byte)ParticleOrchestraType.CattivaHit,
        (byte)ParticleOrchestraType.PaladinsHammerShockwave,
        (byte)ParticleOrchestraType.SnappingStone,
        (byte)ParticleOrchestraType.HarpyCharm,
        (byte)ParticleOrchestraType.FormatC,
        (byte)ParticleOrchestraType.SnappingStoneMelee,
        (byte)ParticleOrchestraType.SnappingStoneSummon,
        (byte)ParticleOrchestraType.PhoenixQuiver,
        (byte)ParticleOrchestraType.SeraphNecklace,
        (byte)ParticleOrchestraType.SnappingStoneRecharge,
        (byte)ParticleOrchestraType.PyroclasticStoneRecharge,
        (byte)ParticleOrchestraType.ArmletOfRuinRecharge
    };

    private readonly TimeProvider _clock;
    private readonly object _sync = new();
    private readonly Dictionary<(int Player, byte Type), Queue<long>> _accepted = new();

    internal ParticleRequestPolicy(TimeProvider? clock = null) => _clock = clock ?? TimeProvider.System;

    internal ParticleRequestDecision Check(int player, byte type)
    {
        if (!IsAllowed(type)) return ParticleRequestDecision.Illegal;
        lock (_sync)
        {
            // 单调时钟，不受系统时间调整影响；滚动窗口为 (now - 1s, now]。
            long now = _clock.GetTimestamp();
            var key = (player, type);
            if (!_accepted.TryGetValue(key, out var timestamps))
                _accepted[key] = timestamps = new Queue<long>();
            while (timestamps.TryPeek(out long first) && now - first >= _clock.TimestampFrequency)
                timestamps.Dequeue();
            // 丢弃请求不入队：每个窗口最多保存 500 个时间戳，洪泛不会延长封锁。
            if (timestamps.Count >= LimitPerSecond) return ParticleRequestDecision.RateLimited;
            timestamps.Enqueue(now);
            return ParticleRequestDecision.Allow;
        }
    }

    internal static bool IsAllowed(byte type) => AllowedTypes.Contains(type);

    internal void ClearPlayer(int player)
    {
        lock (_sync)
            foreach (var key in _accepted.Keys.Where(key => key.Player == player).ToArray())
                _accepted.Remove(key);
    }

    internal void Clear()
    {
        lock (_sync) _accepted.Clear();
    }
}
