using Terraria;
using Terraria.ID;
using Rests;
using System;
using System.Collections.Generic;

namespace TsWeb.GameInfo
{
    public static class BossProgress
    {
        private static readonly Dictionary<int, string> BossNames = new Dictionary<int, string>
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
            { NPCID.MoonLordCore, "月亮领主" }
        };

        private static readonly Dictionary<int, string> EventNames = new Dictionary<int, string>
        {
            { 0, "哥布林入侵" },
            { 2, "海盗入侵" },
            { 4, "日食" },
            { 3, "火星人入侵" },
            { 8, "冰雪女王" },
            { 9, "南瓜王" }
        };

        /// <summary>
        /// Boss NPCID → 世界击败标记读取。
        /// 血肉墙对应 hardMode（困难模式开关）。
        /// </summary>
        private static readonly Dictionary<int, Func<bool>> BossDownedGetters = new Dictionary<int, Func<bool>>
        {
            { NPCID.KingSlime, () => NPC.downedSlimeKing },
            { NPCID.EyeofCthulhu, () => NPC.downedBoss1 },
            { NPCID.EaterofWorldsHead, () => NPC.downedBoss2 },
            { NPCID.BrainofCthulhu, () => NPC.downedBoss2 },
            { NPCID.QueenBee, () => NPC.downedQueenBee },
            { NPCID.Deerclops, () => NPC.downedDeerclops },
            { NPCID.SkeletronHead, () => NPC.downedBoss3 },
            { NPCID.WallofFlesh, () => Main.hardMode },
            { NPCID.QueenSlimeBoss, () => NPC.downedQueenSlime },
            { NPCID.TheDestroyer, () => NPC.downedMechBoss1 },
            { NPCID.SkeletronPrime, () => NPC.downedMechBoss3 },
            { NPCID.Retinazer, () => NPC.downedMechBoss2 },
            { NPCID.Plantera, () => NPC.downedPlantBoss },
            { NPCID.Golem, () => NPC.downedGolemBoss },
            { NPCID.DukeFishron, () => NPC.downedFishron },
            { NPCID.HallowBoss, () => NPC.downedEmpressOfLight },
            { NPCID.CultistBoss, () => NPC.downedAncientCultist },
            { NPCID.MoonLordCore, () => NPC.downedMoonlord }
        };

        /// <summary>
        /// 事件 EventID → downed 击败标记读取。日食(4)无独立 downed 字段，以蛾怪击杀记录判定（只读，不可修改）。
        /// </summary>
        private static readonly Dictionary<int, Func<bool>> EventDownedGetters = new Dictionary<int, Func<bool>>
        {
            { 0, () => NPC.downedGoblins },
            { 2, () => NPC.downedPirates },
            { 3, () => NPC.downedMartians },
            { 4, () => IsEventCompleted(4) },
            { 8, () => NPC.downedChristmasIceQueen },
            { 9, () => NPC.downedHalloweenKing }
        };

        public static object GetBossInfoJson(RestRequestArgs args)
        {
            var bossList = new List<object>();
            int killedCount = 0;
            int downedCount = 0;
            int totalBossCount = BossNames.Count;

            foreach (var boss in BossNames)
            {
                int killCount = GetKillCount(boss.Key);
                bool isKilled = killCount > 0;
                bool downed = BossDownedGetters.TryGetValue(boss.Key, out var dg) && dg();

                if (isKilled)
                {
                    killedCount++;
                }
                if (downed)
                {
                    downedCount++;
                }

                bossList.Add(new
                {
                    Name = boss.Value,
                    NPCID = boss.Key,
                    KillCount = killCount,
                    IsKilled = isKilled,
                    Downed = downed
                });
            }

            var eventList = new List<object>();
            int completedEventCount = 0;
            int downedEventCount = 0;
            int totalEventCount = EventNames.Count;

            foreach (var evt in EventNames)
            {
                bool isCompleted = IsEventCompleted(evt.Key);
                bool downed = EventDownedGetters.TryGetValue(evt.Key, out var eg) && eg();

                if (isCompleted)
                {
                    completedEventCount++;
                }
                if (downed)
                {
                    downedEventCount++;
                }

                eventList.Add(new
                {
                    Name = evt.Value,
                    EventID = evt.Key,
                    IsCompleted = isCompleted,
                    Downed = downed
                });
            }

            return new
            {
                TotalBossCount = totalBossCount,
                KilledCount = killedCount,
                DownedBossCount = downedCount,
                BossProgressPercent = (int)(killedCount * 100.0 / totalBossCount),
                DownedBossPercent = totalBossCount == 0 ? 0 : (int)(downedCount * 100.0 / totalBossCount),
                Bosses = bossList,
                TotalEventCount = totalEventCount,
                CompletedEventCount = completedEventCount,
                DownedEventCount = downedEventCount,
                EventProgressPercent = (int)(completedEventCount * 100.0 / totalEventCount),
                DownedEventPercent = totalEventCount == 0 ? 0 : (int)(downedEventCount * 100.0 / totalEventCount),
                Events = eventList
            };
        }

        public static bool GetWorldStatus(string name)
        {
            if (name == "始终生效")
                return true;

            foreach (var boss in BossNames)
            {
                if (boss.Value == name)
                {
                    // 两个邪恶 Boss 共用 downedBoss2，不能据此推断具体击败了哪一只。
                    // 组合时期可直接使用共享标记。其余 Boss 任一证据成立即可解锁。
                    if (boss.Key != NPCID.EaterofWorldsHead && boss.Key != NPCID.BrainofCthulhu
                        && BossDownedGetters.TryGetValue(boss.Key, out var downed) && downed())
                        return false;
                    return GetKillCount(boss.Key) == 0;
                }
            }

            foreach (var evt in EventNames)
            {
                if (evt.Value == name)
                {
                    return !IsEventCompleted(evt.Key);
                }
            }

            return false;
        }

        internal static int GetKillCount(int npcNetId)
        {
            try
            {
                return Main.BestiaryTracker.Kills.GetKillCount(ContentSamples.NpcBestiaryCreditIdsByNpcNetIds[npcNetId]);
            }
            catch
            {
                return 0;
            }
        }

        private static bool IsEventCompleted(int eventId)
        {
            try
            {
                return eventId switch
                {
                    0 => NPC.downedGoblins,
                    2 => NPC.downedPirates,
                    3 => NPC.downedMartians,
                    4 => Main.BestiaryTracker.Kills.GetKillCount(ContentSamples.NpcBestiaryCreditIdsByNpcNetIds[NPCID.Mothron]) > 0,
                    8 => NPC.downedChristmasIceQueen,
                    9 => NPC.downedHalloweenKing,
                    _ => false
                };
            }
            catch
            {
                return false;
            }
        }
    }
}