using Microsoft.Xna.Framework;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;

namespace Challenger.BossAI.BossMods;

/// <summary>每颗头独立调度四臂，拆臂不转移火力；所有追加大招互斥。</summary>
public sealed class SkeletronPrimeEternity : BossAIModBase
{
    internal const int WarningTicks = 60, DamageProjectileLimit = 18;
    private sealed record EntityRef(NPC Npc, byte Generation, int Type)
    {
        internal bool Live => Npc.active && Npc.life > 0 && !Npc.friendly && Npc.type == Type
            && Npc.generation == Generation && ReferenceEquals(Main.npc[Npc.whoAmI], Npc);
    }
    private sealed record ShotRef(Projectile Projectile, ProjectileKey Key, int Type)
    {
        internal bool Live => Projectile.active && Projectile.key.Equals(Key) && Projectile.type == Type
            && ReferenceEquals(Main.projectile[Projectile.whoAmI], Projectile);
    }
    private enum Attack { None, Laser, Cannon, Ring }
    private readonly Dictionary<int, EntityRef> _limbs = new();
    private readonly List<ShotRef> _shots = new(), _markers = new();
    private readonly List<Vector2> _directions = new();
    private readonly PrimeVelocityBoost _boost = new();
    private bool _captured, _wasSpinning, _ringEligible, _markersRemoved;
    private int _stage = 1, _clock, _laserCooldown = Rules.PrimeLaser, _cannonCooldown = Rules.PrimeCannon;
    private int _nextAction, _ringWaves, _lastRingStart, _age, _shotIndex;
    private int _preferredArm = NPCID.PrimeLaser;
    private float _gapAngle;
    private Attack _attack;
    private EntityRef? _source;
    private Player? _target;
    private Vector2 _origin, _cannonAim;
    internal int Stage => _stage;
    internal int Clock => _clock;
    internal bool SawWindow => _clock % 180 < 90;
    internal bool CombatReady(NPC head) => ModEnabled() && Matches(head) && head.type == BoundType
        && ReferenceEquals(Main.npc[head.whoAmI], head) && head.active && head.life > 0
        && !head.friendly && !Main.IsItDay() && head.ai[3] == 0f && !NPC.IsMechQueenUp
        && (head.ai[1] == 0f || head.ai[1] == 1f);
    private static bool ModEnabled() => BossAIModded.ModEnabled && Rules.ModPrime;
    public override bool BeforeVanillaAI(NPC npc) { _boost.Remove(npc); return true; }

    private void Capture(NPC head)
    {
        // 原版第一次头部 AI 已生成四臂；热加载仅采纳当前可见手臂，之后不重新认领。
        if (_captured || head.ai[0] == 0f) return;
        _captured = true;
        foreach (var n in Main.npc)
            if (n != null && n.active && n.life > 0 && IsLimb(n.type) && n.ai[1] == head.whoAmI
                && !_limbs.ContainsKey(n.type)) _limbs[n.type] = new(n, n.generation, n.type);
    }
    internal static bool IsLimb(int type) => type is NPCID.PrimeCannon or NPCID.PrimeLaser
        or NPCID.PrimeSaw or NPCID.PrimeVice;
    internal bool OwnsLimb(NPC limb) => _limbs.TryGetValue(limb.type, out var entry)
        && entry.Live && ReferenceEquals(entry.Npc, limb) && limb.ai[1] == BoundNpc.whoAmI;
    internal void RetireLimb(NPC limb)
    {
        if (!_limbs.TryGetValue(limb.type, out var entry) || !ReferenceEquals(entry.Npc, limb)
            || entry.Generation != limb.generation) return;
        _limbs.Remove(limb.type);
        if (_source != null && ReferenceEquals(_source.Npc, limb)) EndAttack();
    }
    private EntityRef? Limb(int type) => _limbs.TryGetValue(type, out var entry)
        && entry.Live && entry.Npc.ai[1] == BoundNpc.whoAmI ? entry : null;

    public override void Tick(NPC npc)
    {
        // 正常从 BeforeVanillaAI 恢复；也使直接 Tick 的防护不产生逐帧累乘。
        _boost.Remove(npc);
        if (!CombatReady(npc)) { Suspend(npc); return; }
        Capture(npc);
        if (!_captured) return;
        foreach (var pair in _limbs.ToArray())
            if (!pair.Value.Live || pair.Value.Npc.ai[1] != npc.whoAmI) _limbs.Remove(pair.Key);
        _clock++;
        int arms = _limbs.Keys.Count(t => Limb(t) != null);
        if ((long)npc.life * 100 <= (long)npc.lifeMax * 60 || arms <= 2) _stage = Math.Max(_stage, 2);
        if ((long)npc.life * 100 <= (long)npc.lifeMax * 30) _stage = 3;
        var target = MechanicalTargeting.Select(npc, 2400f);
        if (target == null) { Suspend(npc); return; }
        bool spinning = npc.ai[1] == 1f;
        if (spinning && !_wasSpinning)
        {
            _ringWaves = 0;
            _ringEligible = _stage == 3;
            _lastRingStart = _clock - 90;
            _gapAngle = Terraria.Utils.SafeNormalize(target.Center - npc.Center, Vector2.UnitY).ToRotation();
        }
        if (!spinning) _ringEligible = false;
        _wasSpinning = spinning;
        if (spinning && _stage >= 2) _boost.Apply(npc, new(_stage == 3 ? 1.2f : 1.1f));
        if (_clock % 15 == 0 && spinning && _stage >= 2) npc.netUpdate = true;
        if (_laserCooldown > 0) _laserCooldown--;
        if (_cannonCooldown > 0) _cannonCooldown--;
        _shots.RemoveAll(s => !s.Live);
        if (_attack != Attack.None) { UpdateAttack(npc, target); return; }
        if (_clock < _nextAction) return;
        if (_ringEligible && _ringWaves < Rules.PrimeWaves && _clock - _lastRingStart >= 90)
        {
            if (StartWarning(npc, target, Attack.Ring, new(npc, npc.generation, npc.type)))
            { _ringWaves++; _lastRingStart = _clock; return; }
            // 容量或视线不足时让就绪手臂继续竞争；部分创建失败仍保留取消后的间隔。
            if (_clock < _nextAction) return;
        }
        // 就绪的两臂交替获得时隙；打掉某臂后不会把招式转给头或另一臂。
        foreach (int type in new[] { _preferredArm, _preferredArm == NPCID.PrimeLaser ? NPCID.PrimeCannon : NPCID.PrimeLaser })
        {
            var limb = Limb(type);
            if (limb == null || (type == NPCID.PrimeLaser ? _laserCooldown : _cannonCooldown) > 0) continue;
            if (!CanSee(limb.Npc.Center, target) || !HasRoom(3)) continue;
            if (type == NPCID.PrimeLaser)
            {
                if (!StartWarning(npc, target, Attack.Laser, limb)) return;
                _laserCooldown = _stage >= 2 ? Rules.PrimeLaser * 4 / 5 : Rules.PrimeLaser;
                _preferredArm = NPCID.PrimeCannon;
            }
            else
            {
                _attack = Attack.Cannon; _source = limb; _target = target; _age = _shotIndex = 0;
                var lead = target.velocity * 30f;
                if (lead.LengthSquared() > 120f * 120f) lead = Vector2.Normalize(lead) * 120f;
                _cannonAim = target.Center + lead;
                _cannonCooldown = _stage >= 2 ? Rules.PrimeCannon * 4 / 5 : Rules.PrimeCannon;
                _preferredArm = NPCID.PrimeLaser;
                UpdateAttack(npc, target, advance: false);
            }
            return;
        }
    }

    private bool HasRoom(int count) => _shots.Count(s => s.Live) + count <= DamageProjectileLimit
        && Main.projectile.Count(p => p != null && p.active) + count <= Main.maxProjectiles - 64;
    private static bool CanSee(Vector2 origin, Player target) => Vector2.DistanceSquared(origin, target.Center) <= 2400f * 2400f
        && Collision.CanHit(origin, 1, 1, target.position, target.width, target.height);
    private bool StartWarning(NPC head, Player target, Attack attack, EntityRef source)
    {
        int count = attack == Attack.Ring ? 6 : 1;
        if (!HasRoom(attack == Attack.Ring ? 6 : 3) || !CanSee(source.Npc.Center, target)) return false;
        _attack = attack; _source = source; _target = target;
        _origin = source.Npc.Center; _age = _shotIndex = 0; _markersRemoved = false;
        _directions.Clear();
        if (attack == Attack.Laser)
            _directions.Add(EyeOfCthulhu.PredictDirection(_origin, target.Center, target.velocity, 12f));
        else
            for (int i = 2; i < 8; i++)
                _directions.Add((_gapAngle - MathHelper.PiOver4 / 2f + i * MathHelper.PiOver4).ToRotationVector2());
        foreach (var direction in _directions)
        {
            int slot = Projectile.NewProjectile(new EntitySource_Parent(source.Npc), _origin, Vector2.Zero,
                ProjectileID.FairyQueenLance, 0, 0f, 255, direction.ToRotation(), 0.5f);
            if (slot < 0 || slot >= Main.maxProjectiles) { EndAttack(); return false; }
            var p = Main.projectile[slot];
            if (!p.active || p.type != ProjectileID.FairyQueenLance) { EndAttack(); return false; }
            _markers.Add(new(p, p.key, p.type));
        }
        if (_markers.Count != count) { EndAttack(); return false; }
        return true;
    }
    private void UpdateAttack(NPC head, Player target, bool advance = true)
    {
        if (_source == null || !_source.Live || !ReferenceEquals(target, _target)
            || (_attack != Attack.Ring && !OwnsLimb(_source.Npc))
            || (_attack == Attack.Ring && head.ai[1] != 1f)) { EndAttack(); return; }
        if (advance) _age++;
        if (_attack == Attack.Cannon)
        {
            if (!CanSee(_source.Npc.Center, target)) { EndAttack(); return; }
            if (_age == _shotIndex * 15)
            {
                if (!HasRoom(1)) { EndAttack(); return; }
                var origin = _source.Npc.Center;
                var delta = _cannonAim + new Vector2((_shotIndex - 1) * 144f, 0f) - origin;
                // 原生 102：重力 0.2、下落限速 10；落点为无地形情况下的近似值。
                float flight = Math.Clamp(delta.Length() / 10f, 45f, 90f);
                var velocity = new Vector2(delta.X / flight, delta.Y / flight - 0.1f * (flight + 1f));
                Spawn(_source.Npc, origin, velocity, ProjectileID.BombSkeletronPrime, 0);
                if (++_shotIndex == 3) EndAttack();
            }
            return;
        }
        // 完整预警期间丢失任一路时取消整轮，不补发看不见的伤害。
        if (!_markersRemoved && _markers.Any(m => !m.Live)) { EndAttack(); return; }
        if (_age < WarningTicks) return;
        if (!_markersRemoved) { RemoveMarkers(); _markersRemoved = true; }
        if (!CanSee(_origin, target)) { EndAttack(); return; }
        if (_attack == Attack.Ring)
        {
            if (HasRoom(6)) foreach (var direction in _directions)
                Spawn(head, _origin, direction * (10f / 3f), ProjectileID.DeathLaser, Rules.PrimeDamage);
            EndAttack();
        }
        else if ((_age - WarningTicks) % 9 == 0)
        {
            if (!HasRoom(1)) { EndAttack(); return; }
            Spawn(_source.Npc, _origin, _directions[0] * 4f, ProjectileID.DeathLaser, Rules.PrimeDamage);
            if (++_shotIndex == 3) EndAttack();
        }
    }
    private void Spawn(NPC source, Vector2 origin, Vector2 velocity, int type, int result)
    {
        // 安全记录在原版首次广播之前建立；102 飞行时伤害为零、爆炸原生重设为 40。
        int slot = Projectile.NewProjectile(new EntitySource_Parent(source), origin.X, origin.Y, velocity.X, velocity.Y,
            type, type == ProjectileID.BombSkeletronPrime ? 0 : FieldForResult(result), 0f, 255, 0f, 0f, 0f,
            p => { if (type == ProjectileID.BombSkeletronPrime) PrimeBombSafety.Track(p); });
        if (slot >= 0 && slot < Main.maxProjectiles)
        {
            var p = Main.projectile[slot];
            if (p.active && p.type == type) _shots.Add(new(p, p.key, type));
        }
    }
    private void RemoveMarkers()
    {
        foreach (var m in _markers)
        {
            if (!m.Live) continue;
            var p = m.Projectile; p.active = false;
            if (Main.netMode == 2) NetMessage.SendData(29, -1, -1, null, m.Key, p.position.X, p.position.Y);
        }
        _markers.Clear();
    }
    private void EndAttack()
    {
        RemoveMarkers(); _directions.Clear(); _attack = Attack.None; _source = null; _target = null;
        _nextAction = _clock + Rules.PrimeGap;
    }
    public override void Suspend(NPC npc)
    {
        _boost.Remove(npc); EndAttack();
        _laserCooldown = _stage >= 2 ? Rules.PrimeLaser * 4 / 5 : Rules.PrimeLaser; _cannonCooldown = _stage >= 2 ? Rules.PrimeCannon * 4 / 5 : Rules.PrimeCannon;
        // 中途暂停不刷新本次旋转的两轮资格，也不把缺口改到玩家新位置。
        _ringEligible = false; _wasSpinning = npc.ai[1] == 1f;
    }
    public override void OnKilled(NPC npc) => Suspend(npc);
}

internal sealed class PrimeVelocityBoost
{
    private bool _applied;
    private NPC? _npc;
    private byte _generation;
    private int _type;
    private Vector2 _before, _after;
    internal void Remove(NPC npc)
    {
        if (_applied && ReferenceEquals(npc, _npc) && npc.generation == _generation && npc.type == _type
            && ReferenceEquals(Main.npc[npc.whoAmI], npc) && npc.velocity == _after)
            npc.velocity = _before;
        _applied = false;
    }
    internal void Apply(NPC npc, Vector2 factors)
    {
        _npc = npc; _generation = npc.generation; _type = npc.type; _before = npc.velocity;
        _after = _before * factors;
        if (!float.IsFinite(_after.X) || !float.IsFinite(_after.Y)) return;
        npc.velocity = _after; _applied = true;
    }
}
