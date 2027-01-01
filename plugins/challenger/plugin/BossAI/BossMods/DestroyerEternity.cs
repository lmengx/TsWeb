using Microsoft.Xna.Framework;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;

namespace Challenger.BossAI.BossMods;

/// <summary>轻量转向和固定弹道预警三路激光；接触伤害完全沿用原版。</summary>
public sealed class DestroyerEternity : BossAIModBase
{
    internal const int WarningTicks = 60, BurstInterval = 10;
    private static int WaveInterval => Rules.DestroyerWave;
    private static int BurstCount => Rules.DestroyerShots;
    private int _clock, _waveClock, _age;
    private Player? _target;
    private Vector2 _origin;
    private readonly List<(Projectile Marker, ProjectileKey Key, Vector2 Direction)> _lanes = new();
    private static bool HasRoom(int count) => Main.projectile.Count(p => p != null && p.active)
        <= Main.maxProjectiles - 64 - count;
    private static bool Live((Projectile Marker, ProjectileKey Key, Vector2 Direction) lane)
        => lane.Marker.active && lane.Marker.type == ProjectileID.FairyQueenLance
        && ReferenceEquals(Main.projectile[lane.Marker.whoAmI], lane.Marker) && lane.Marker.key.Equals(lane.Key);
    private void RemoveMarkers()
    {
        foreach (var lane in _lanes)
        {
            if (!Live(lane)) continue;
            lane.Marker.active = false;
            if (Main.netMode == 2)
                NetMessage.SendData(29, -1, -1, null, lane.Key, lane.Marker.position.X, lane.Marker.position.Y);
        }
    }

    public override void Tick(NPC npc)
    {
        _clock++;
        if (!Matches(npc) || npc.type != BoundType || !ReferenceEquals(Main.npc[npc.whoAmI], npc)
            || !npc.active || npc.life <= 0 || npc.friendly || Main.IsItDay())
        { Suspend(npc); return; }
        var target = MechanicalTargeting.Select(npc, 4000f);
        if (target == null) { Suspend(npc); return; }
        UpdateVolley(npc, target);
        // 保留原版出土、下落和链条运动，只在原版主动钻行时补一点转向。
        float speed = npc.velocity.Length();
        if (npc.localAI[1] != 1f || speed < 2f || !float.IsFinite(speed)) return;
        var lead = target.velocity * 12f;
        if (lead.LengthSquared() > 120f * 120f) lead = Vector2.Normalize(lead) * 120f;
        var aim = target.Center + lead - npc.Center;
        if (aim.LengthSquared() < 1f) return;
        float turn = MathHelper.WrapAngle(aim.ToRotation() - npc.velocity.ToRotation());
        npc.velocity = npc.velocity.RotatedBy(Math.Clamp(turn, -0.006f, 0.006f));
        if (_clock % 20 == 0) npc.netUpdate = true;
    }

    private void UpdateVolley(NPC npc, Player target)
    {
        if (_lanes.Count > 0)
        {
            // 锁定一次目标和弹道；换人、离开发射点过远或预警丢失时取消整轮。
            if (!ReferenceEquals(target, _target) || Vector2.DistanceSquared(_origin, target.Center) > 2400f * 2400f
                || (_age < WarningTicks && _lanes.Any(lane => !Live(lane))))
            { Suspend(npc); return; }
            _age++;
            if (_age == WarningTicks) RemoveMarkers();
            int elapsed = _age - WarningTicks;
            if (elapsed >= 0 && elapsed % BurstInterval == 0)
            {
                if (!HasRoom(3) || !Collision.CanHit(_origin, 1, 1, target.position, target.width, target.height))
                { Suspend(npc); return; }
                foreach (var lane in _lanes)
                    SpawnHostile(npc, _origin, lane.Direction * 5f, ProjectileID.PinkLaser, Rules.DestroyerDamage);
            }
            if (elapsed >= (BurstCount - 1) * BurstInterval) { _lanes.Clear(); _target = null; }
        }
        if (++_waveClock < WaveInterval || _lanes.Count != 0) return;
        _waveClock = 0;
        if (Vector2.DistanceSquared(npc.Center, target.Center) > 2400f * 2400f || !HasRoom(3)
            || !Collision.CanHit(npc.position, npc.width, npc.height, target.position, target.width, target.height)) return;
        _origin = npc.Center;
        var direction = EyeOfCthulhu.PredictDirection(_origin, target.Center, target.velocity, 15f);
        _target = target;
        _age = 0;
        for (int i = -1; i <= 1; i++)
        {
            var aim = direction.RotatedBy(MathHelper.ToRadians(i * 12f));
            int slot = Projectile.NewProjectile(new EntitySource_Parent(npc), _origin, Vector2.Zero,
                ProjectileID.FairyQueenLance, 0, 0f, 255, aim.ToRotation(), 0.5f);
            if (slot < 0 || slot >= Main.maxProjectiles) continue;
            var marker = Main.projectile[slot];
            if (marker == null || !marker.active || marker.type != ProjectileID.FairyQueenLance) continue;
            _lanes.Add((marker, marker.key, aim));
        }
        // 创建失败不补发隐形或无预警攻击。
        if (_lanes.Count != 3) Suspend(npc);
    }

    public override void Suspend(NPC npc)
    { RemoveMarkers(); _lanes.Clear(); _target = null; _age = _waveClock = 0; }
    public override void OnKilled(NPC npc) => Suspend(npc);
}

internal static class MechanicalTargeting
{
    internal static bool Valid(Player? player) => player != null && player.active && !player.dead && !player.ghost;
    internal static Player? Select(NPC npc, float range)
    {
        Player? current = npc.target >= 0 && npc.target < Main.maxPlayers ? Main.player[npc.target] : null;
        float best = range * range;
        Player? chosen = null;
        if (Valid(current))
        {
            float distance = Vector2.DistanceSquared(npc.Center, current!.Center);
            if (distance <= best) { chosen = current; best = distance * 0.64f; }
        }
        // 新目标必须近至少 20%，避免多人交叉时每帧抖动换人。
        foreach (var player in Main.player)
        {
            if (!Valid(player)) continue;
            float distance = Vector2.DistanceSquared(npc.Center, player.Center);
            if (distance >= best) continue;
            chosen = player;
            best = distance;
        }
        if (chosen != null && npc.target != chosen.whoAmI)
        { npc.target = chosen.whoAmI; npc.netUpdate = true; }
        return chosen;
    }
}
