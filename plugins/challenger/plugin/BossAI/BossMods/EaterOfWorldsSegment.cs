using Terraria;

namespace Challenger.BossAI.BossMods;

public sealed class EaterOfWorldsSegment : EaterOfWorldsPart
{
    public override void Tick(NPC npc) => UpdateStats(npc);
}
