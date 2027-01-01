namespace Challenger;

// 冷却属于玩家会话，不属于装备。换装、死亡和配置重载只清空蓄力。
internal sealed class ArmorSurvivalState
{
    internal int Armor { get; private set; }
    internal int Hits { get; private set; }
    private long nextHit;
    private long nextHeal;

    internal ArmorSurvivalState(long now)
    {
        nextHeal = now + 5000;
    }

    internal void SetArmor(int armor, long now, int cooldownMs)
    {
        if (Armor == armor) return;
        Armor = armor;
        Hits = 0;
        BlockHealing(now, cooldownMs);
    }

    internal void ClearCharge() => Hits = 0;

    internal void BlockHealing(long now, int cooldownMs)
    {
        nextHeal = Math.Max(nextHeal, now + Math.Clamp(cooldownMs, 1000, 600000));
    }

    internal static int HealingAmount(int life, int maximum, int requested, int cap)
    {
        if (life <= 0 || maximum <= life || requested <= 0 || cap <= 0) return 0;
        return (int)Math.Min((long)maximum - life, Math.Min(requested, cap));
    }

    internal bool RegisterHit(long now, int requiredHits)
    {
        if (Armor == 0 || now < nextHit) return false;
        nextHit = now + 500;
        Hits = Math.Min(Hits + 1, Math.Clamp(requiredHits, 1, 100));
        return Hits >= Math.Clamp(requiredHits, 1, 100);
    }

    internal bool TryConsumeHeal(long now, int cooldownMs)
    {
        if (Armor == 0 || now < nextHeal) return false;
        nextHeal = now + Math.Clamp(cooldownMs, 1000, 600000);
        Hits = 0;
        return true;
    }
}
