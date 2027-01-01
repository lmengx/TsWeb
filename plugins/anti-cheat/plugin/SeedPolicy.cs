using System.Runtime.CompilerServices;
using Terraria;
using Terraria.IO;

namespace TShockData;

/// <summary>
/// 单次物品或弹幕检测的世界快照。返回 0 仅跳过本条进度规则，不影响同 ID 的其他规则。
/// 对照原版 Terraria 1.4.5.8，掉落、商店与配方依据见 SEED-AUDIT.md。
/// </summary>
internal readonly record struct SeedPolicy(
    bool Remix, bool Portal, bool Rainbow, bool Beenades, bool Necklace,
    bool Sprays, bool Corrupt, bool Crimson, bool Hallow, bool HardStart, bool ErrorWorld)
{
    // 生成期开关在读档后可能已清空。只解析存档中以 | 结尾的特性前缀，
    // 最后一段是普通种子。避免每次扫描背包都重复解析。
    private sealed record Generated(bool Portal, bool Rainbow, bool Hallow, bool HardStart, bool ErrorWorld);
    private static readonly ConditionalWeakTable<WorldFileData, Generated> GeneratedByWorld = new();

    internal static SeedPolicy Current
    {
        get
        {
            if (Main.gameMenu || WorldGen.isGeneratingOrLoadingWorld)
                return default;
            var world = Main.ActiveWorldFileData;
            if (world == null || world.UniqueId == Guid.Empty) return default;
            var generated = GeneratedByWorld.GetValue(world, static data =>
            {
                var codes = data.GetSecretSeedCodes().SkipLast(1).ToArray();
                return new Generated(
                    codes.Any(WorldGen.SecretSeed.portalGunInChests.Check),
                    codes.Any(WorldGen.SecretSeed.rainbowStuff.Check),
                    codes.Any(WorldGen.SecretSeed.hallowOnTheSurface.Check),
                    codes.Any(WorldGen.SecretSeed.startInHardmode.Check),
                    codes.Any(WorldGen.SecretSeed.errorWorld.Check));
            });
            bool remix = Main.remixWorld;
            bool bees = Main.tenthAnniversaryWorld && Main.notTheBeesWorld;
            bool steampunker = Main.tenthAnniversaryWorld && !Main.skyblockWorld
                && (!Main.dontStarveWorld || remix) && (!remix || !Main.getGoodWorld);
            return new SeedPolicy(remix, generated.Portal, generated.Rainbow,
                bees && !Main.drunkWorld, bees && !remix && !Main.infectedSeed,
                steampunker, !WorldGen.crimson || Main.drunkWorld, WorldGen.crimson || Main.drunkWorld,
                generated.Hallow, generated.HardStart, generated.ErrorWorld);
        }
    }

    // 错误世界可从提炼机经微光拆出叶绿锭，再逐级降矿。只放宽矿物进度，不放宽全时期禁令。
    internal static bool OreStage(string? stage) => stage is
        "血肉墙" or "任意三王" or "毁灭者" or "双子魔眼" or "机械骷髅王" or "全部三王";

    private static bool OreProduct(int id) => id switch
    {
        // 叶绿矿、锭和「任意叶绿制品」；1225 是神圣锭。
        947 or >= 1001 and <= 1006 or 5524 or 1179 or >= 1226 and <= 1235
            or 1262 or 2789 or 2792 or 5296 => true,
        // 新三矿的六种矿石、锭、防具、武器、工具、砧炉与建材。389 是太极连枷。
        >= 364 and <= 366 or >= 371 and <= 388 or 390 or 391 or >= 400 and <= 404
            or 406 or 415 or 416 or 420 or 421 or 435 or 436 or >= 481 and <= 484
            or 524 or 525 or 537 or 604 or 605 or >= 776 and <= 778 or >= 991 and <= 993
            or >= 1104 and <= 1106 or >= 1184 and <= 1224 or 1589 or 1590 or >= 5429 and <= 5432 => true,
        // 铂金至铜的普通矿系，不含钱币。
        1 or 4 or 6 or 7 or >= 10 and <= 17 or >= 19 and <= 22 or 35 or >= 76 and <= 83
            or >= 89 and <= 92 or 99 or >= 141 and <= 146 or >= 687 and <= 709
            or >= 716 and <= 722 or >= 3480 and <= 3521 or >= 3951 and <= 3954 => true,
        // 额外材料仍需独立解锁：海龟壳需要困难模式，断钢剑需要神圣锭。
        1316 or 1317 or 1318 => !RestrictionProgress.IsRestricted("血肉墙"),
        674 => !RestrictionProgress.IsRestricted("任意三王"),
        _ => false
    };

    internal int ItemId(string? stage, int id, int stack)
    {
        if (stack != 1) return id;
        if (ErrorWorld && OreStage(stage) && OreProduct(id)) return 0;
        return (stage, id) switch
        {
            ("猪龙鱼公爵", 2623) when Remix => 157, // 猪鲨掉落换成海蓝权杖
            ("骷髅王", 157) when Remix => 2623,     // 地牢掉落换成泡泡枪
            ("月亮领主", 3384) when Portal => 0,
            ("月亮领主", 4469) when Rainbow => 0,
            ("蜂后", 1130 or 2431 or 2361 or 2362 or 2363 or 2364 or 5294) when Beenades => 0,
            ("蜂后", 1158) when Necklace => 0,
            ("血肉墙", 779) when Sprays => 0,
            _ => id
        };
    }

    // 仅索引可能互换的两种专属弹幕，命中后再按当前世界和时期判断。
    internal static int AlternateProjectile(string? stage, int id) => (stage, id) switch
    {
        ("猪龙鱼公爵", 410) => 22,
        ("骷髅王", 22) => 410,
        _ => 0
    };

    internal int ProjectileId(string? stage, int id)
    {
        if (Remix && AlternateProjectile(stage, id) is > 0 and var swapped) return swapped;
        // 对齐 projectile-weapon-rules.js 的专属弹幕，包含套装效果与衍生弹幕。
        if (ErrorWorld && OreStage(stage) && id switch
        {
            57 or 58 or 59 or 60 or 61 or 62 or 64 or 66 or 97 or >= 212 and <= 221 or 908 => true,
            207 or >= 222 and <= 228 or 252 or >= 1126 and <= 1129 => true,
            983 => !RestrictionProgress.IsRestricted("任意三王"),
            _ => false
        }) return 0;
        return (stage, id) switch
        {
            ("月亮领主", 600 or 601 or 602) when Portal => 0,
            ("蜂后", 183 or 373 or 374 or 999) when Beenades => 0,
            ("血肉墙", 145) when Sprays => 0,
            ("血肉墙", 146) when Sprays && Hallow => 0,
            ("血肉墙", 147) when Sprays && Corrupt => 0,
            ("血肉墙", 149) when Sprays && Crimson => 0,
            _ => id
        };
    }
}
