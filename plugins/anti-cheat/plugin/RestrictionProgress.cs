using Terraria;
using TsWeb.GameInfo;

namespace TShockData;

/// <summary>物品和弹幕限制只依据当前世界的进度，按每次检测实时读取。</summary>
internal static class RestrictionProgress
{
    internal static bool IsRestricted(string? name)
    {
        if (string.IsNullOrEmpty(name)) return false;
        if (name == "始终生效") return true;
        // GetWorldStatus 返回“仍受限”。任意组合需全部未击败才限制，全部三王只要还有一只未击败就限制。
        return name switch
        {
            "任意邪恶Boss" => !NPC.downedBoss2
                && BossProgress.GetWorldStatus("世界吞噬者")
                && BossProgress.GetWorldStatus("克苏鲁之脑"),
            "任意三王" => !NPC.downedMechBossAny
                && BossProgress.GetWorldStatus("毁灭者")
                && BossProgress.GetWorldStatus("双子魔眼")
                && BossProgress.GetWorldStatus("机械骷髅王"),
            "全部三王" => BossProgress.GetWorldStatus("毁灭者")
                || BossProgress.GetWorldStatus("双子魔眼")
                || BossProgress.GetWorldStatus("机械骷髅王"),
            _ => BossProgress.GetWorldStatus(name)
        };
    }
}
