using Terraria;

namespace TShockData;

/// <summary>只投影已加载的规则差异，不返回存档种子、命令或编辑中的方案。</summary>
internal static class SeedReport
{
    internal sealed record Change(string stage, int id, int target, string reason);

    internal static object Read(string? kind)
    {
        if (kind is not ("item" or "proj")) return new { status = "400", error = "未知检测类型" };
        var world = Main.ActiveWorldFileData;
        if (Main.gameMenu || WorldGen.isGeneratingOrLoadingWorld || world == null || world.UniqueId == Guid.Empty)
            return new { status = "200", loading = true };

        var policy = SeedPolicy.Current;
        var traits = new List<string>();
        if (policy.Remix) traits.Add("颠倒世界");
        if (Main.tenthAnniversaryWorld) traits.Add("十周年");
        if (Main.notTheBeesWorld) traits.Add("蜜蜂世界");
        if (Main.drunkWorld) traits.Add("醉酒世界");
        if (Main.skyblockWorld) traits.Add("空岛世界");
        if (Main.dontStarveWorld) traits.Add("永恒领域");
        if (Main.getGoodWorld) traits.Add("值得尊敬");
        if (Main.infectedSeed) traits.Add("感染世界");
        if (policy.HardStart) traits.Add("困难模式开局");
        if (policy.Portal) traits.Add("宝箱传送枪");
        if (policy.Rainbow) traits.Add("彩虹世界");
        if (policy.Hallow) traits.Add("地表神圣");
        if (policy.ErrorWorld) traits.Add("错误世界");

        var rows = new List<Change>();
        var unlocked = new List<Change>();
        var seen = new HashSet<(string, int)>();
        var restricted = new Dictionary<string, bool>();
        void Add(string stage, int id, int target)
        {
            if (target == id || string.IsNullOrEmpty(stage) || !seen.Add((stage, id))) return;
            if (!restricted.TryGetValue(stage, out var active))
                restricted[stage] = active = RestrictionProgress.IsRestricted(stage);
            var reason = stage switch
            {
                "月亮领主" when id == 4469 => "彩虹世界宝箱可开出矿车",
                "月亮领主" => "宝箱可提前开出传送枪",
                "蜂后" when id == 1158 => "开局巫医夜间出售",
                "蜂后" when id is 1130 or 183 => "摇树可获得蜜蜂手榴弹",
                "蜂后" => "蜜蜂手榴弹可拆解为蜂蜡",
                "血肉墙" when (kind == "item" ? id == 779 : id is 145 or 146 or 147 or 149)
                    => "蒸汽朋克人开局出售装备",
                _ when policy.ErrorWorld && SeedPolicy.OreStage(stage)
                    => "错误世界可用微光拆解叶绿提炼机。叶绿矿投入微光可逐级转为新三矿（钛金 → 精金 → 山铜 → 秘银 → 钯金 → 钴）。",
                _ => "地牢与猪鲨掉落互换"
            };
            (active ? rows : unlocked).Add(new(stage, id, target, reason));
        }

        bool enabled;
        if (kind == "item")
        {
            var config = ItemConfigHandler.GetItemConfig();
            enabled = config?.Enabled == true;
            if (enabled && traits.Count > 0)
                foreach (var group in config?.Restrictions ?? [])
                    foreach (var item in group.Items)
                        Add(group.Progress, item.ID, policy.ItemId(group.Progress, item.ID, item.Stack));
        }
        else
        {
            var config = AntiCheat.GetProjConfig();
            enabled = config?.Enabled == true;
            if (enabled && traits.Count > 0)
                foreach (var group in config?.Restrictions ?? [])
                    foreach (var shot in group.Projectiles)
                        Add(group.Progress, shot.ID, policy.ProjectileId(group.Progress, shot.ID));
        }
        if (world != Main.ActiveWorldFileData || Main.gameMenu || WorldGen.isGeneratingOrLoadingWorld)
            return new { status = "200", loading = true };
        return new { status = "200", report = new { traits, enabled, rows, unlocked } };
    }
}
