using Microsoft.Xna.Framework;
using Terraria;
using Terraria.ID;
using TerrariaApi.Server;

namespace Challenger.BossAI.BossMods;

/// <summary>双子本色强化：激光预判/扫射、咒火扇面/冲刺喷火；同组另一眼死亡后一次回血狂暴。</summary>
public sealed class TwinsEternity : BossAIModBase
{
    internal const int HealStep = 1000, HealInterval = 3;
    private static int MinRecoveryTicks => Rules.TwinLock;
    private bool _enraged, _recovering, _lockApplied, _savedInvulnerable;
    private int _healTarget, _lifeFloor, _healClock, _recoveryClock, _attackClock, _driftClock;
    private readonly TwinLaserBarrage _barrage = new();
    private float _mechanicalAim;
    internal bool Enraged => _enraged;
    internal bool Recovering => _recovering;

    internal void CancelEnrage()
    {
        if (!_enraged) return;
        _enraged = _recovering = false;
        ReleaseLock(BoundNpc);
        _barrage.Clear();
        _attackClock = _driftClock = 0;
    }

    internal static int HealTarget(int maximum, float ratio)
        => Math.Max(1, (int)Math.Ceiling(maximum * (decimal)ratio));

    internal void BeginEnrage(NPC npc)
    {
        if (!Rules.TwinEnrage || _enraged || !npc.active || npc.life <= 0 || !Matches(npc)) return;
        _enraged = _recovering = true;
        _healTarget = HealTarget(npc.lifeMax, Rules.TwinRecovery);
        _lifeFloor = npc.life;
        _healClock = _recoveryClock = _attackClock = _driftClock = 0;
        if (_healTarget <= npc.life && MinRecoveryTicks == 0) { _recovering = false; return; }
        ApplyLock(npc); // 死亡回调内立即锁定，不能等到下一次 AI 帧再保护。
    }

    private void ApplyLock(NPC npc)
    {
        if (!_lockApplied)
        {
            _savedInvulnerable = npc.dontTakeDamage;
            _lockApplied = true;
            npc.netUpdate = true;
        }
        npc.dontTakeDamage = true;
        npc.life = Math.Max(npc.life, _lifeFloor);
    }
    private void ReleaseLock(NPC npc)
    {
        if (!_lockApplied) return;
        if (Matches(npc) && ReferenceEquals(Main.npc[npc.whoAmI], npc) && npc.type == BoundType)
        {
            npc.dontTakeDamage = _savedInvulnerable;
            npc.netUpdate = true;
        }
        _lockApplied = false;
    }
    public override bool BeforeVanillaAI(NPC npc)
    {
        if (_recovering) ApplyLock(npc); // DOT 路径也读取 dontTakeDamage。
        return true;
    }
    public override bool OnStrike(NPC npc, NpcStrikeEventArgs args)
    {
        if (!_recovering) return false;
        ApplyLock(npc);
        args.Handled = true;
        return true;
    }
    public override void Tick(NPC npc)
    {
        if (_recovering)
        {
            ApplyLock(npc);
            _recoveryClock++;
            if (++_healClock >= HealInterval)
            {
                _healClock = 0;
                int amount = Math.Min(HealStep, Math.Max(0, _healTarget - npc.life));
                if (amount > 0)
                {
                    npc.life += amount;
                    npc.HealEffect(amount); // 原版 81 号绿色飘字，只显示实际增加的生命。
                    npc.netUpdate = true;
                }
                _lifeFloor = npc.life;
            }
            if (npc.life >= _healTarget && _recoveryClock >= MinRecoveryTicks)
            {
                _recovering = false;
                ReleaseLock(npc);
            }
            return;
        }
        if (Main.dayTime || !npc.HasValidTarget || npc.target < 0 || npc.target >= Main.maxPlayers)
        { _barrage.Clear(); return; }
        var target = Main.player[npc.target];
        if (target == null || !target.active || target.dead
            || Vector2.DistanceSquared(npc.Center, target.Center) > 2400f * 2400f)
        { _barrage.Clear(); return; }
        // 1、2 是原版转阶段动画，3 才是机械形态；单眼狂暴独立于形态。
        if (!_enraged && npc.ai[0] is 1f or 2f) { _attackClock = 0; return; }
        _attackClock++;
        if (npc.type == NPCID.Retinazer) LaserAttack(npc, target);
        else FireAttack(npc, target);
    }
    private void LaserAttack(NPC npc, Player target)
    {
        if (!_enraged)
        {
            if (npc.ai[0] >= 3f) MechanicalLaserAttack(npc, target);
            else if (_attackClock % 36 == 0) Laser(npc, Aim(npc, target, 12f), 12f);
            return;
        }
        // 完整预警仍为 1 秒；每路改为每 4 tick 十二连发，每 90 tick 换一轮。
        _barrage.Update((origin, direction) => SpawnHostile(npc, origin, direction * 4.5f,
            ProjectileID.PhantasmalBolt, 85)); // 原生 extraUpdates=3，实际约 18px/世界帧。
        int phase = (_attackClock - 1) % (TwinLaserBarrage.WaveInterval * 2);
        if (phase % TwinLaserBarrage.WaveInterval == 0)
            _barrage.Queue(npc, Aim(npc, target, 18f), parallel: phase == TwinLaserBarrage.WaveInterval);
        // 单眼时也保留来自移动本体的少量原版点射，与固定路径穿墙齐射配合。
        if (_attackClock % 30 == 0) Laser(npc, Aim(npc, target, 13f), 13f);
    }
    private void MechanicalLaserAttack(NPC npc, Player target)
    {
        // 旧版大片激光略增量：三路扫射间隔从 6 改为 5 tick，点射段不变。
        int phase = (_attackClock - 1) % 180;
        if (phase == 0) _mechanicalAim = Aim(npc, target, 15f).ToRotation();
        if (phase < 30) return;
        if (phase < 120 && (phase - 30) % 5 == 0)
        {
            float sweep = MathHelper.Lerp(-35f, 35f, (phase - 30) / 85f);
            for (int i = -1; i <= 1; i++)
                Laser(npc, _mechanicalAim.ToRotationVector2()
                    .RotatedBy(MathHelper.ToRadians(sweep + i * 6f)), 15f);
        }
        else if (phase >= 120 && phase % 15 == 0) Laser(npc, Aim(npc, target, 13f), 13f);
    }
    private void FireAttack(NPC npc, Player target)
    {
        bool mechanical = npc.ai[0] >= 3f;
        int interval = _enraged ? 45 : mechanical ? 75 : 90;
        float speed = _enraged ? 7f : mechanical ? 6.5f : 6f;
        if (_attackClock % interval == 0)
        {
            int ways = _enraged ? 5 : 3;
            var aim = Aim(npc, target, speed);
            for (int i = 0; i < ways; i++)
                SpawnHostile(npc, npc.Center, aim.RotatedBy(MathHelper.ToRadians((i - ways / 2) * 12f))
                    * speed, ProjectileID.CursedFlameHostile, _enraged ? 85 : mechanical ? 70 : 65);
        }
        if (!_enraged)
        {
            if (mechanical && _attackClock % 30 == 0
                && Vector2.DistanceSquared(npc.Center, target.Center) < 700f * 700f)
                SpawnHostile(npc, npc.Center, Terraria.Utils.SafeNormalize(target.Center - npc.Center, Vector2.UnitY)
                    * 1.75f, ProjectileID.EyeFire, 70);
            return;
        }
        bool dash = npc.ai[1] == 2f && npc.velocity.LengthSquared() > 100f;
        if (dash)
        {
            npc.position += npc.velocity * 0.25f;
            if (++_driftClock % 6 == 0) npc.netUpdate = true;
        }
        if (_attackClock % (dash ? 4 : 6) == 0
            && Vector2.DistanceSquared(npc.Center, target.Center) < 900f * 900f)
        {
            var direction = dash ? Terraria.Utils.SafeNormalize(-npc.velocity, Vector2.UnitY)
                : Terraria.Utils.SafeNormalize(target.Center - npc.Center, Vector2.UnitY);
            // EyeFire 原生 extraUpdates=3，速度 2 对应起步约 8px/世界帧，保留原版衰减和寿命。
            SpawnHostile(npc, npc.Center, direction * 2f, ProjectileID.EyeFire, 85);
        }
    }
    private static Vector2 Aim(NPC npc, Player target, float speed)
        => EyeOfCthulhu.PredictDirection(npc.Center, target.Center, target.velocity, speed);
    private void Laser(NPC npc, Vector2 direction, float speed)
        // DeathLaser 原生 extraUpdates=2，速度按三次子更新换算。
        => SpawnHostile(npc, npc.Center, direction * (speed / 3f), ProjectileID.DeathLaser,
            _enraged ? 85 : npc.ai[0] >= 3f ? 70 : 65);

    public override void Suspend(NPC npc)
    {
        ReleaseLock(npc);
        _barrage.Clear();
        _lifeFloor = npc.life;
        _attackClock = _driftClock = 0;
    }
    public override void OnKilled(NPC npc) { ReleaseLock(npc); _barrage.Clear(); }
}
