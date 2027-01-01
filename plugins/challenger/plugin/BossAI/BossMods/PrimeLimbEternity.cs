using Microsoft.Xna.Framework;
using Terraria;
using Terraria.ID;

namespace Challenger.BossAI.BossMods;

/// <summary>四臂绑定原头部对象及代次；近战只增幅原生进攻状态，不改回收动作。</summary>
public sealed class PrimeLimbEternity : BossAIModBase
{
    private NPC? _head;
    private byte _headGeneration;
    private readonly PrimeVelocityBoost _boost = new();
    public override bool BeforeVanillaAI(NPC npc) { _boost.Remove(npc); return true; }
    public override void Tick(NPC npc)
    {
        _boost.Remove(npc);
        if (!Matches(npc) || npc.type != BoundType || !npc.active || npc.life <= 0 || npc.friendly
            || !ReferenceEquals(Main.npc[npc.whoAmI], npc)) return;
        if (_head == null)
        {
            int parent = (int)npc.ai[1];
            if (parent < 0 || parent >= Main.maxNPCs || npc.ai[1] != parent) return;
            var candidate = Main.npc[parent];
            if (candidate == null || candidate.type != NPCID.SkeletronPrime || !candidate.active) return;
            _head = candidate; _headGeneration = candidate.generation;
        }
        if (!_head.active || _head.generation != _headGeneration || _head.type != NPCID.SkeletronPrime
            || !ReferenceEquals(Main.npc[_head.whoAmI], _head) || npc.ai[1] != _head.whoAmI
            || !BossAIModded.ActiveMods.TryGetValue(_head.whoAmI, out var owner)
            || owner is not SkeletronPrimeEternity prime || prime.Suspended || !prime.CombatReady(_head)
            || !prime.OwnsLimb(npc)) return;
        var target = npc.target >= 0 && npc.target < Main.maxPlayers ? Main.player[npc.target] : null;
        if (!MechanicalTargeting.Valid(target) || Vector2.DistanceSquared(npc.Center, target!.Center) > 2400f * 2400f) return;
        bool spinPursuit = _head.ai[1] == 1f && npc.ai[2] is 0f or 3f;
        if (npc.type == NPCID.PrimeSaw && prime.SawWindow && (spinPursuit || npc.ai[2] is 2f or 4f))
            _boost.Apply(npc, new(1.15f));
        else if (npc.type == NPCID.PrimeVice && !prime.SawWindow && (spinPursuit || npc.ai[2] is 2f or 5f))
            _boost.Apply(npc, new(1.2f, 1f));
        else return;
        if (prime.Clock % 15 == 0) npc.netUpdate = true;
    }
    public override void Suspend(NPC npc) => _boost.Remove(npc);
    public override void OnKilled(NPC npc) => Suspend(npc);
}
