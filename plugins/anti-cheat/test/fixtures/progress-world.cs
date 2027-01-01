// 使用独立的图鉴计数与世界标记测试实际 WorldProgress 读取路径。
namespace Rests { public class RestRequestArgs {} }
namespace Terraria
{
    public static class Main
    {
        public static bool hardMode;
        public static Bestiary BestiaryTracker = new();
    }
    public class Bestiary { public KillTracker Kills = new(); }
    public class KillTracker : HashSet<int>
    {
        public bool Unavailable;
        public int GetKillCount(string id) => Unavailable ? throw new InvalidOperationException()
            : Contains(int.Parse(id)) ? 1 : 0;
    }
    public static class NPC
    {
        public static bool downedSlimeKing, downedBoss1, downedBoss2, downedBoss3, downedQueenBee,
            downedDeerclops, downedQueenSlime, downedMechBoss1, downedMechBoss2, downedMechBoss3,
            downedMechBossAny, downedPlantBoss, downedGolemBoss, downedFishron, downedEmpressOfLight,
            downedAncientCultist, downedMoonlord, downedGoblins, downedPirates, downedMartians,
            downedChristmasIceQueen, downedHalloweenKing;
    }
}
namespace Terraria.ID
{
    public static class NPCID
    {
        public const int KingSlime=50, EyeofCthulhu=4, EaterofWorldsHead=13, BrainofCthulhu=266, QueenBee=222,
            Deerclops=668, SkeletronHead=35, WallofFlesh=113, QueenSlimeBoss=657, TheDestroyer=134,
            SkeletronPrime=127, Retinazer=125, Plantera=262, Golem=245, DukeFishron=370, HallowBoss=636,
            CultistBoss=439, MoonLordCore=398, Mothron=477;
    }
    public static class ContentSamples
    {
        public static readonly Dictionary<int,string> NpcBestiaryCreditIdsByNpcNetIds =
            Enumerable.Range(0,700).ToDictionary(i => i, i => i.ToString());
    }
}
