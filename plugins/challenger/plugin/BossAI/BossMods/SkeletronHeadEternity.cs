using Microsoft.Xna.Framework;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;

namespace Challenger.BossAI.BossMods;

/// <summary>骷髅王头：旋转骨弹环、一次手重生；命中效果由统一受伤事件路由。</summary>
public sealed class SkeletronHeadEternity : BossAIModBase
{
    // ---------- 可调参数（依实机手感微调） ----------
    private static int BoneRingWays => Rules.SkullWays;
    private const float BoneSpeed = 6f;              // 骨弹基础速率（Fargo: 6）
    private static float BoneIntervalBase => Rules.SkullInterval;
    private const float BoneIntervalPerLife = 100f;  // 间隔随生命比例增量（Fargo: +100×life%）
    private static int BoneHitDamage => Rules.SkullDamage;

    private static float RegrowLifeRatio => Rules.SkullRegen;
    private const int RegrowLockExtra = 10;          // 有手在场时头血锁到 50%+10（Fargo 原样）

    private const int BoneProjectile = ProjectileID.SkeletonBone; // 换壳：原版骷髅骨弹（471），hostile 敌弹

    // ---------- 实例状态（服务器内存即可） ----------
    private int _boneTimer;              // 骨弹环节拍（Fargo npc.localAI[2]）
    private bool _spawnedArms;           // 是否已重生过手（Fargo SpawnedArms，仅一次）

    public override void Tick(NPC npc)
    {
        // 命中 debuff 冷却节拍

        // 手重生（Fargo SafePreAI 186-201，仅一次）
        if (!_spawnedArms && npc.life < npc.lifeMax * RegrowLifeRatio)
        {
            if (AnyArmAlive(npc))
            {
                // 手还在场：锁血 50%+10，防止重生判定前头血掉太快（Fargo 原样）
                npc.life = Math.Min(npc.lifeMax, (int)Math.Round(npc.lifeMax * RegrowLifeRatio) + RegrowLockExtra);
                npc.netUpdate = true;
            }
            else
            {
                _spawnedArms = true;
                GrowHands(npc);
            }
        }

        // 8 向骨弹环（Fargo SafePreAI 236-256，旋转/守卫模式 ai[1]==1/2）
        if (npc.ai[1] == 1f || npc.ai[1] == 2f)
        {
            float lifePercent = (float)npc.life / (float)npc.lifeMax;
            float interval = BoneIntervalBase + BoneIntervalPerLife * lifePercent;
            if (++_boneTimer >= interval)
            {
                _boneTimer = 0;
                // Fargo 条件：有玩家目标 且（无手在场 或 守卫模式）
                if (interval > 0f && TryGetTarget(npc, out var p) && (!AnyArmAlive(npc) || npc.ai[1] == 2f))
                {
                    Vector2 baseDir = Terraria.Utils.SafeNormalize(p.Center - npc.Center, Vector2.Zero) * BoneSpeed;
                    for (var i = 0; i < BoneRingWays; i++)
                    {
                        Vector2 dir = Rotate(baseDir, (float)(Math.Tau / BoneRingWays * i));
                        dir += npc.velocity * (1f - lifePercent); // 叠加头速度（Fargo: ×(1-life%)）
                        dir.Y -= Math.Abs(dir.X) * 0.2f;          // Y 修正（Fargo: 抛物线上抛）
                        SpawnBone(npc, dir);
                    }
                }
            }
        }

    }

    // ---------- 私有实现 ----------

    /// <summary>是否有存活的手（NPCID.SkeletronHand=36，ai[1] 指向本头）。</summary>
    private static bool AnyArmAlive(NPC npc)
    {
        foreach (var n in Main.npc)
        {
            if (n != null && n.active && n.type == NPCID.SkeletronHand && n.ai[1] == npc.whoAmI)
            {
                return true;
            }
        }
        return false;
    }

    /// <summary>重生一对新手（Fargo GrowHands：左右手 ai[0]=±1，ai[1]=头 whoAmI；对齐原版 22113-22123 生成参数）。</summary>
    private void GrowHands(NPC npc)
    {
        int cx = (int)npc.Center.X;
        int cy = (int)npc.Center.Y;
        for (var i = -1; i <= 1; i += 2)
        {
            int who = NPC.NewNPC(new EntitySource_Parent(npc), cx, cy, NPCID.SkeletronHand, npc.whoAmI, i, npc.whoAmI, 0f, 0f, npc.target);
            if (who < 0 || who >= Main.maxNPCs) continue;
            var hand = Main.npc[who];
            hand.ai[0] = i;                 // 左右手标记
            hand.ai[1] = npc.whoAmI;        // 母体头 whoAmI
            hand.ai[3] = (i == 1) ? 150f : 0f; // 右手对齐原版 ai[3]=150（第二只手摆动相位）
            hand.target = npc.target;
            hand.netUpdate = true;
            NetMessage.SendData(23, -1, -1, null, who, 0f, 0f, 0f, 0, 0, 0);
        }
    }

    /// <summary>服务器造一颗原版骨头弹（owner=255；1458 原版 NewProjectile 会自动广播 27）。
    /// 期望结算查表：网络字段 = 期望 ÷ ResultBias（不再依赖 defDamage）。</summary>
    private void SpawnBone(NPC npc, Vector2 vel)
    {
        SpawnHostile(npc, npc.Center, vel, BoneProjectile, BoneHitDamage);
    }

    private static bool TryGetTarget(NPC npc, out Player p)
    {
        p = null!;
        if (!npc.HasValidTarget || npc.target < 0 || npc.target >= Main.maxPlayers)
        {
            return false;
        }
        p = Main.player[npc.target];
        return p != null && p.active && !p.dead;
    }

    /// <summary>绕原点旋转向量（Fargo 用 Utils.RotatedBy，此处手写避免 API 版本差异）。</summary>
    private static Vector2 Rotate(Vector2 v, float radians)
    {
        float cos = (float)Math.Cos(radians);
        float sin = (float)Math.Sin(radians);
        return new Vector2(v.X * cos - v.Y * sin, v.X * sin + v.Y * cos);
    }

}
