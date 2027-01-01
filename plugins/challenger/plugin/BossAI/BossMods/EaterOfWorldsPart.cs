using Terraria;
using Terraria.ID;

namespace Challenger.BossAI.BossMods;

/// <summary>世吞头/段共享数值修改及恢复；战斗调度由 EaterBattles 统一执行。</summary>
public abstract class EaterOfWorldsPart : BossAIModBase
{
    private bool _statsApplied;
    private int _originalDamage, _appliedDamage, _originalDefense;
    private bool _originalImmunity;
    protected void UpdateStats(NPC npc)
    {
        if (!_statsApplied)
        {
            _originalDamage = npc.damage;
            _originalDefense = npc.defense;
            _originalImmunity = npc.buffImmune[BuffID.ShadowFlame];
            _appliedDamage = npc.type == NPCID.EaterofWorldsHead ? _originalDamage * 4 / 3 : _originalDamage * 2;
            npc.damage = _appliedDamage;
            if (npc.type == NPCID.EaterofWorldsHead) npc.buffImmune[BuffID.ShadowFlame] = true;
            _statsApplied = true;
        }
        // 高防保护，不承诺暴击、DOT 等所有来源严格只扣 1。
        if (EaterBattles.InGrace(npc)) npc.defense = 99999;
        else if (npc.defense == 99999) npc.defense = _originalDefense;
    }
    public override void Suspend(NPC npc)
    {
        if (!_statsApplied) return;
        if (npc.type == BoundType)
        {
            if (npc.damage == _appliedDamage) npc.damage = _originalDamage;
            if (npc.defense == 99999) npc.defense = _originalDefense;
            if (npc.type == NPCID.EaterofWorldsHead) npc.buffImmune[BuffID.ShadowFlame] = _originalImmunity;
            npc.netUpdate = true;
        }
        _statsApplied = false;
    }
}
