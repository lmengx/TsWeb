using Microsoft.Xna.Framework;
using Terraria;
using Terraria.ID;

namespace Challenger.BossAI;

/// <summary>按实例和 generation 固定配对；只有真实死亡事件触发，消失/槽位复用不算击杀。</summary>
internal static class TwinBattles
{
    private sealed class Member
    {
        internal required NPC Npc;
        internal byte Generation;
        internal int Type;
        internal Member? Partner;
        internal bool Consumed;
        internal bool Identity => ReferenceEquals(Main.npc[Npc.whoAmI], Npc)
            && Npc.generation == Generation && Npc.type == Type;
        internal bool Alive => Identity && Npc.active && Npc.life > 0;
    }
    private static readonly Dictionary<int, Member> Members = new();
    internal static bool IsTwin(NPC npc) => npc.type is NPCID.Retinazer or NPCID.Spazmatism;
    private static Member Get(NPC npc)
    {
        if (Members.TryGetValue(npc.whoAmI, out var member)
            && ReferenceEquals(member.Npc, npc) && member.Generation == npc.generation && member.Type == npc.type)
            return member;
        member = new Member { Npc = npc, Generation = npc.generation, Type = npc.type };
        Members[npc.whoAmI] = member;
        return member;
    }
    internal static void Observe(NPC npc)
    {
        if (!IsTwin(npc)) return;
        var member = Get(npc);
        if (member.Partner != null || member.Consumed) return;
        Member? nearest = null;
        float distance = 4000f * 4000f;
        foreach (var other in Main.npc)
        {
            if (other == null || !other.active || other.life <= 0 || !IsTwin(other) || other.type == npc.type) continue;
            var candidate = Get(other);
            if (candidate.Partner != null || candidate.Consumed) continue;
            float d = Vector2.DistanceSquared(npc.Center, other.Center);
            if (d < distance) { distance = d; nearest = candidate; }
        }
        if (nearest == null) return;
        member.Partner = nearest;
        nearest.Partner = member;
    }
    internal static NPC? Killed(NPC npc)
    {
        if (!IsTwin(npc)) return null;
        Observe(npc); // 第一帧就被击杀时，仍可记录另一只已在场的眼球。
        var member = Get(npc);
        if (member.Consumed) return null;
        member.Consumed = true;
        var partner = member.Partner;
        if (partner == null) return null;
        partner.Consumed = true;
        return partner.Alive ? partner.Npc : null;
    }
    internal static void Cleanup()
    {
        foreach (var entry in Members.ToArray())
            if (!entry.Value.Identity || !entry.Value.Npc.active) Members.Remove(entry.Key);
    }
    internal static void Clear() => Members.Clear();
}
