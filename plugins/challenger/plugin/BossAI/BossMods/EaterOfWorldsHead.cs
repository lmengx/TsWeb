using Microsoft.Xna.Framework;
using Terraria;

namespace Challenger.BossAI.BossMods;

public sealed class EaterOfWorldsHead : EaterOfWorldsPart
{
    public override void Tick(NPC npc)
    {
        UpdateStats(npc);
        if (!npc.HasValidTarget) npc.TargetClosest(false);
        if (!npc.HasValidTarget || npc.Distance(Main.player[npc.target].Center) > 6000f)
        {
            npc.velocity.Y += 0.25f;
            npc.timeLeft = Math.Min(npc.timeLeft, 120);
        }
        else if (npc.Distance(Main.player[npc.target].Center) > 2500f)
        {
            var direction = npc.DirectionTo(Main.player[npc.target].Center);
            npc.velocity += direction;
            float length = Math.Min(npc.velocity.Length(), 25f);
            float angle = npc.velocity.ToRotation();
            angle += Math.Clamp(MathHelper.WrapAngle(direction.ToRotation() - angle), -0.1f, 0.1f);
            npc.velocity = new Vector2(MathF.Cos(angle), MathF.Sin(angle)) * length;
        }
    }
}
