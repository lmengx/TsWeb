using System;
using System.Collections.Generic;
using Terraria;
using Terraria.ID;

namespace TsWebStatusPanel
{
    /// <summary>
    /// 「当前开荒进度 BOSS」占位符的数据来源：{CurrentBossName} / {CurrentBossSpawnItemId}。
    ///
    /// 以世界图鉴击杀数为准，取进度表中已击败的最高阶段。可选 Boss 和不同邪恶地形的
    /// Boss 可以跳过，重复击杀早期 Boss 不会回退进度。图鉴不记录击杀先后时间。
    /// </summary>
    public static class StatusPanelBoss
    {
        /// <summary>Boss 进度顺序表（显式数组保证确定性；顺序 = 旧版 GetWorldInfo.cs:46-66）</summary>
        private static readonly int[] BossOrder =
        {
            NPCID.KingSlime,
            NPCID.EyeofCthulhu,
            NPCID.EaterofWorldsHead,
            NPCID.BrainofCthulhu,
            NPCID.QueenBee,
            NPCID.Deerclops,
            NPCID.SkeletronHead,
            NPCID.WallofFlesh,
            NPCID.QueenSlimeBoss,
            NPCID.TheDestroyer,
            NPCID.SkeletronPrime,
            NPCID.Retinazer,
            NPCID.Plantera,
            NPCID.Golem,
            NPCID.DukeFishron,
            NPCID.HallowBoss,
            NPCID.CultistBoss,
            NPCID.MoonLordCore,
        };

        /// <summary>Boss 名（中文，逐字照搬旧版 GetWorldInfo.cs:13-33）</summary>
        private static readonly Dictionary<int, string> BossNames = new()
        {
            { NPCID.KingSlime, "史莱姆王" },
            { NPCID.EyeofCthulhu, "克苏鲁之眼" },
            { NPCID.EaterofWorldsHead, "世界吞噬者" },
            { NPCID.BrainofCthulhu, "克苏鲁之脑" },
            { NPCID.QueenBee, "蜂后" },
            { NPCID.Deerclops, "巨鹿" },
            { NPCID.SkeletronHead, "骷髅王" },
            { NPCID.WallofFlesh, "血肉墙" },
            { NPCID.QueenSlimeBoss, "史莱姆皇后" },
            { NPCID.TheDestroyer, "毁灭者" },
            { NPCID.SkeletronPrime, "机械骷髅王" },
            { NPCID.Retinazer, "双子魔眼" },
            { NPCID.Plantera, "世纪之花" },
            { NPCID.Golem, "石巨人" },
            { NPCID.DukeFishron, "猪龙鱼公爵" },
            { NPCID.HallowBoss, "光之女皇" },
            { NPCID.CultistBoss, "拜月教教徒" },
            { NPCID.MoonLordCore, "月亮领主" },
        };

        /// <summary>Boss → 召唤物物品 ID（旧版 GetWorldInfo.cs:73-93；3 个无召唤物的用代表物）</summary>
        private static readonly Dictionary<int, int> BossSpawnItemIds = new()
        {
            { NPCID.KingSlime, 560 },
            { NPCID.EyeofCthulhu, 43 },
            { NPCID.EaterofWorldsHead, 70 },
            { NPCID.BrainofCthulhu, 1331 },
            { NPCID.QueenBee, 1133 },
            { NPCID.Deerclops, 5120 },
            { NPCID.SkeletronHead, 1307 },
            { NPCID.WallofFlesh, 267 },
            { NPCID.QueenSlimeBoss, 4988 },
            { NPCID.TheDestroyer, 556 },
            { NPCID.SkeletronPrime, 557 },
            { NPCID.Retinazer, 544 },
            { NPCID.Plantera, 4806 },
            { NPCID.Golem, 1293 },
            { NPCID.DukeFishron, 2673 },
            { NPCID.HallowBoss, 4961 },
            { NPCID.CultistBoss, 4937 },
            { NPCID.MoonLordCore, 3601 },
        };

        internal readonly record struct Progress(int NpcId, string Name, int SpawnItemId);

        internal static Progress ReadProgress(Func<int, int> getKillCount)
        {
            for (var i = BossOrder.Length - 1; i >= 0; i--)
            {
                var npcId = BossOrder[i];
                if (getKillCount(npcId) > 0)
                    return new(npcId, BossNames[npcId], BossSpawnItemIds[npcId]);
            }
            return new(-1, "尚未击败", 0);
        }

        public static int GetCurrentProgressBossNpcId() => ReadProgress(GetKillCount).NpcId;
        public static string GetCurrentProgressBossName() => ReadProgress(GetKillCount).Name;
        public static int GetCurrentProgressBossSpawnItemId() => ReadProgress(GetKillCount).SpawnItemId;

        /// <summary>
        /// 图鉴击杀数（逐行照搬旧版 GetWorldInfo.cs:332-340，含 catch 兜底）：
        /// 任何读取失败都按 0 计（= 未击杀），因为"把已击杀误判为未击杀"会让进度停在旧 Boss 上（可见且可纠正），
        /// 而"把未击杀误判为已击杀"会让进度跳过一个 Boss（静默、且看起来像配置错）。
        /// </summary>
        public static int GetKillCount(int npcNetId)
        {
            try
            {
                return Main.BestiaryTracker.Kills.GetKillCount(
                    ContentSamples.NpcBestiaryCreditIdsByNpcNetIds[npcNetId]);
            }
            catch (Exception ex)
            {
                PanelLog.WarnThrottled(
                    "boss-killcount-" + npcNetId,
                    $"读取 Boss {npcNetId} 的图鉴击杀数失败，本次按 0（未击杀）处理：{ex.Message}",
                    300);
                return 0;
            }
        }

        /// <summary>进度摘要（/status 与排障用）</summary>
        public static object Status()
        {
            var progress = ReadProgress(GetKillCount);
            return new
            {
                total = BossOrder.Length,
                currentNpcId = progress.NpcId,
                currentName = progress.Name,
                spawnItemId = progress.SpawnItemId,
            };
        }
    }
}
