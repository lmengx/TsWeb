using Microsoft.Xna.Framework;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;

namespace Challenger.BossAI;

/// <summary>
/// 光女 AI_179 + DrawProj_FairyQueenLance：客户端原生绘制长光带，60 帧后才发射。
/// 919 仅作零伤害红色预警，实际发射原生穿墙 462；两者共享固定起点和方向。
/// </summary>
internal sealed class TwinLaserBarrage
{
    internal const int WarningTicks = 60, ShotInterval = 4;
    internal static int WaveInterval => Challenger.config.TwinWave;
    private static int ShotsPerLane => Challenger.config.TwinShots;
    internal const int LaneCount = 5;
    private sealed class Lane
    {
        internal required Projectile Marker;
        internal required ProjectileKey Key;
        internal Vector2 Origin, Direction;
        internal int Age;
        internal bool Live => Marker.active && Marker.type == ProjectileID.FairyQueenLance
            && ReferenceEquals(Main.projectile[Marker.whoAmI], Marker) && Marker.key.Equals(Key);
        internal void RemoveMarker()
        {
            if (!Live) return;
            // 只移除本次预警，按 1.4.5.8 原版销毁包传 ProjectileKey，不能传旧版槽号。
            Marker.active = false;
            if (Main.netMode == 2) NetMessage.SendData(29, -1, -1, null, Key, Marker.position.X, Marker.position.Y);
        }
    }
    private readonly List<Lane> _lanes = new();
    internal int PendingCount => _lanes.Count;

    internal void Queue(NPC npc, Vector2 direction, bool parallel)
    {
        if (Main.projectile.Count(p => p != null && p.active) > Main.maxProjectiles - 64 - LaneCount) return;
        var origin = npc.Center;
        var side = new Vector2(-direction.Y, direction.X);
        for (int i = -LaneCount / 2; i <= LaneCount / 2; i++)
        {
            var start = parallel ? origin + side * (i * 144f) : origin;
            var aim = parallel ? direction : direction.RotatedBy(MathHelper.ToRadians(i * 18f));
            int slot = Projectile.NewProjectile(new EntitySource_Parent(npc), start, Vector2.Zero,
                ProjectileID.FairyQueenLance, 0, 0f, 255, aim.ToRotation(), 0.5f);
            if (slot < 0 || slot >= Main.maxProjectiles) continue;
            var marker = Main.projectile[slot];
            if (marker == null || !marker.active || marker.type != ProjectileID.FairyQueenLance) continue;
            _lanes.Add(new Lane { Marker = marker, Key = marker.key, Origin = start, Direction = aim });
        }
    }

    internal void Update(Action<Vector2, Vector2> fire)
    {
        foreach (var lane in _lanes.ToArray())
        {
            lane.Age++;
            // 没有完整预警的路径不得补发伤害弹。
            if (lane.Age <= WarningTicks && !lane.Live) { _lanes.Remove(lane); continue; }
            if (lane.Age == WarningTicks) lane.RemoveMarker();
            int elapsed = lane.Age - WarningTicks;
            if (elapsed >= 0 && elapsed % ShotInterval == 0) fire(lane.Origin, lane.Direction);
            if (elapsed >= ShotInterval * (ShotsPerLane - 1)) _lanes.Remove(lane);
        }
    }

    internal void Clear()
    {
        foreach (var lane in _lanes) lane.RemoveMarker();
        _lanes.Clear();
    }
}
