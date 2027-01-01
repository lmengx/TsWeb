using Microsoft.Xna.Framework;
using Terraria;
using Terraria.ID;

namespace Challenger.BossAI.BossMods;

/// <summary>克眼：冲刺漂移、错峰扫环和限幅预判弹，沿用原版客户端弹幕 AI。</summary>
public sealed class EyeOfCthulhu : BossAIModBase
{
    private const int MaxQueuedShots = 24;
    private static float BerserkLifeRatio => Rules.EyeRage;
    private static float ScytheSpeed => Rules.EyeSpeed;
    private const float RingSpeed = 6f;
    private static int ScytheHitDamage => Rules.EyeDamage;
    private const float MaxPredictionTicks = 45f;
    private const float MaxPredictionLead = 320f;
    private readonly Queue<PendingShot> _shots = new();
    private int _clock, _scytheTimer, _driftSyncCounter, _batchNumber;
    private bool _wasDashing, _ringFiredThisAim;
    private readonly record struct PendingShot(int Due, Vector2 Origin, int Target,
        float Angle, float Speed, bool Predictive);

    public override void Tick(NPC npc)
    {
        _clock++;
        bool berserk = npc.life <= npc.lifeMax * BerserkLifeRatio;
        bool dashing = (npc.ai[0] == 0f && npc.ai[1] == 2f
            || npc.ai[0] == 3f && (npc.ai[1] == 2f || npc.ai[1] == 4f))
            && npc.velocity.LengthSquared() > 9f;
        if (dashing && TryGetTarget(npc, out var target))
        {
            float drift = npc.ai[0] == 0f
                ? MathHelper.Lerp(0.15f, 0.5f, Math.Clamp(Math.Abs(target.Center.X - npc.Center.X) / 1000f, 0f, 1f))
                : 0.5f;
            npc.position += npc.velocity * drift;
            // 冲刺撒镰频率减半；预瞄批次仍由独立队列维持原有节拍。
            int interval = berserk ? Rules.EyeInterval : npc.ai[0] == 0f ? 12 : 8;
            if (++_scytheTimer >= interval)
            {
                _scytheTimer = 0;
                float offset = ((_batchNumber++ & 1) == 0 ? -1f : 1f) * MathHelper.ToRadians(7f);
                SpawnScythe(npc, npc.Center,
                    PredictDirection(npc.Center, target.Center, target.velocity, ScytheSpeed).RotatedBy(offset) * ScytheSpeed);
            }
            if (++_driftSyncCounter >= 2)
            {
                _driftSyncCounter = 0;
                npc.netUpdate = true;
            }
            _wasDashing = true;
        }
        else if (_wasDashing)
        {
            _scytheTimer = _driftSyncCounter = 0;
            _wasDashing = false;
        }
        if (npc.ai[0] == 3f && npc.ai[1] == 3f)
        {
            if (!_ringFiredThisAim && TryGetTarget(npc, out target))
            {
                _ringFiredThisAim = true;
                QueueScytheBatch(npc, target, berserk);
            }
        }
        else _ringFiredThisAim = false;

        // 离开预瞄后继续发射；固定原点，每帧最多一枚，不集中补发。
        if (_shots.TryPeek(out var shot) && shot.Due <= _clock)
        {
            _shots.Dequeue();
            if (shot.Target >= 0 && shot.Target < Main.maxPlayers)
            {
                var player = Main.player[shot.Target];
                if (player != null && player.active && !player.dead)
                {
                    var direction = shot.Predictive
                        ? PredictDirection(shot.Origin, player.Center, player.velocity, shot.Speed).RotatedBy(shot.Angle)
                        : new Vector2(MathF.Cos(shot.Angle), MathF.Sin(shot.Angle));
                    SpawnScythe(npc, shot.Origin, direction * shot.Speed);
                }
            }
        }
    }

    private void QueueScytheBatch(NPC npc, Player target, bool berserk)
    {
        int ways = berserk ? Rules.EyeRageWays : Rules.EyeWays;
        int gap = berserk ? 2 : 3;
        if (_shots.Count + ways > MaxQueuedShots) return;
        int spin = (_batchNumber++ & 1) == 0 ? 1 : -1;
        int start = _shots.Count == 0 ? _clock : Math.Max(_clock, _shots.Last().Due + gap);
        float baseAngle = Terraria.Utils.SafeNormalize(target.Center - npc.Center, Vector2.UnitY).ToRotation();
        for (int i = 0; i < ways; i++)
        {
            // 每三枚中的一枚替换为预判扇形，其余保留环形封路和可读缺口。
            bool predictive = i % 3 == 0;
            float angle = predictive ? MathHelper.ToRadians((i / 3 % 3 - 1) * 12f)
                : baseAngle + spin * MathHelper.TwoPi * i / ways;
            _shots.Enqueue(new PendingShot(start + i * gap, npc.Center, target.whoAmI,
                angle, predictive ? ScytheSpeed : RingSpeed, predictive));
        }
    }

    /// <summary>匀速拦截，最多预判 45 tick、领先 320px；急转向仍能躲开。</summary>
    internal static Vector2 PredictDirection(Vector2 origin, Vector2 position, Vector2 velocity, float speed)
    {
        var delta = position - origin;
        float a = velocity.LengthSquared() - speed * speed;
        float b = 2f * Vector2.Dot(delta, velocity);
        float c = delta.LengthSquared();
        float time = MathF.Sqrt(c) / speed;
        if (Math.Abs(a) < 0.001f)
        {
            if (b < -0.001f) time = -c / b;
        }
        else
        {
            float discriminant = b * b - 4f * a * c;
            if (discriminant >= 0f)
            {
                float root = MathF.Sqrt(discriminant);
                float t1 = (-b - root) / (2f * a), t2 = (-b + root) / (2f * a);
                if (t1 > 0f && t2 > 0f) time = Math.Min(t1, t2);
                else if (t1 > 0f || t2 > 0f) time = Math.Max(t1, t2);
            }
        }
        var lead = velocity * Math.Clamp(time, 0f, MaxPredictionTicks);
        if (lead.LengthSquared() > MaxPredictionLead * MaxPredictionLead)
            lead = Vector2.Normalize(lead) * MaxPredictionLead;
        return Terraria.Utils.SafeNormalize(delta + lead, Vector2.UnitY);
    }

    private void SpawnScythe(NPC npc, Vector2 origin, Vector2 velocity)
    {
        // 保留恶魔镰刀的原生地形碰撞；ai0=200 跳过 AI 18 的起步加速，按发射速度飞行。
        SpawnHostile(npc, origin, velocity, ProjectileID.DemonSickle, ScytheHitDamage, 200f);
    }

    private static bool TryGetTarget(NPC npc, out Player player)
    {
        player = null!;
        if (!npc.HasValidTarget || npc.target < 0 || npc.target >= Main.maxPlayers) return false;
        player = Main.player[npc.target];
        return player != null && player.active && !player.dead;
    }

    public override void Suspend(NPC npc)
    {
        _shots.Clear();
        _scytheTimer = _driftSyncCounter = 0;
        _wasDashing = _ringFiredThisAim = false;
    }

    public override void OnKilled(NPC npc) => _shots.Clear();
}
