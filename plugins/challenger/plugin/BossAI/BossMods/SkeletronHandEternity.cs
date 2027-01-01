using Microsoft.Xna.Framework;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;

namespace Challenger.BossAI.BossMods;

/// <summary>骷髅王手：退出旋转后抛掷投骨骷髅；命中效果由统一受伤事件路由。</summary>
public sealed class SkeletronHandEternity : BossAIModBase
{
    // ---------- 可调参数（依实机手感微调） ----------
    private const int AttackTimerReset = 215;        // 非旋转模式 AttackTimer 复位值（Fargo: 215）
    private const float ThrowArcGravity = 0.4f;      // 抛掷抛物线重力系数（Fargo: num = 0.4f）
    private const float ThrowJitterRadius = 80f;     // 抛掷落点随机圆半径 px（Fargo: NextVector2Circular 80）
    private const float ThrowVelocityDiv = 60f;      // 初速除数（Fargo: /60）
    private const float ThrowMinHeadLifeRatio = 0.5f; // 头血 ≥50% 才抛骷髅（Fargo: val.life >= val.lifeMax/2）

    // ---------- 实例状态（服务器内存即可） ----------
    private int _attackTimer = AttackTimerReset;     // Fargo AttackTimer（旋转模式递减，复位时抛骷髅）

    public override void Tick(NPC npc)
    {
        // 命中 debuff 冷却节拍

        // 头状态驱动抛骷髅（Fargo SafePreAI 126-158 判定骨架）
        var head = GetHead(npc);
        bool headSpinning = head != null && (head.ai[1] == 1f || head.ai[1] == 2f);
        if (headSpinning)
        {
            _attackTimer--;
        }
        else if (_attackTimer != AttackTimerReset)
        {
            _attackTimer = AttackTimerReset;
            // 退出旋转模式的瞬间抛一次骷髅雨（Fargo：有玩家目标 且 头血 ≥50%）
            if (head != null && head.life >= head.lifeMax * ThrowMinHeadLifeRatio && TryGetTarget(npc, out var p))
            {
                ThrowSkeleton(npc, p);
            }
        }

    }

    // ---------- 私有实现 ----------

    /// <summary>头（NPCID.SkeletronHead=35，ai[1] 指向的母体）。</summary>
    private static NPC? GetHead(NPC npc)
    {
        int idx = (int)npc.ai[1];
        if (idx < 0 || idx >= Main.maxNPCs) return null;
        var head = Main.npc[idx];
        return head != null && head.active && head.type == NPCID.SkeletronHead ? head : null;
    }

    /// <summary>向玩家方向抛掷一颗随机投骨骷髅小怪（449/450/451/452，Fargo 抛物线初速原样）。</summary>
    private void ThrowSkeleton(NPC npc, Player p)
    {
        // Fargo：val3 = 玩家Top - 手Center + 随机圆(80)；val3.X/=60；val3.Y = val3.Y/60 - 0.5×0.4×60
        Vector2 vel = p.Top - npc.Center + UtilsRandomCircular(Main.rand, ThrowJitterRadius);
        vel.X /= ThrowVelocityDiv;
        vel.Y = vel.Y / ThrowVelocityDiv - 0.5f * ThrowArcGravity * ThrowVelocityDiv;
        int type = Main.rand.Next(4) switch
        {
            0 => NPCID.BoneThrowingSkeleton,     // 449
            1 => NPCID.BoneThrowingSkeleton2,    // 450
            2 => NPCID.BoneThrowingSkeleton3,    // 451
            _ => NPCID.BoneThrowingSkeleton4,    // 452
        };
        int who = NPC.NewNPC(new EntitySource_Parent(npc), (int)npc.Center.X, (int)npc.Center.Y, type, 0, 0f, 0f, 0f, 0f, 255);
        if (who < 0 || who >= Main.maxNPCs) return;
        var skel = Main.npc[who];
        skel.velocity = vel;
        skel.netUpdate = true;
        NetMessage.SendData(23, -1, -1, null, who, 0f, 0f, 0f, 0, 0, 0);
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

    /// <summary>随机圆向量（Fargo Utils.NextVector2Circular 等价：半径内均匀随机点）。</summary>
    private static Vector2 UtilsRandomCircular(Terraria.Utilities.UnifiedRandom rand, float radius)
    {
        double angle = rand.NextDouble() * Math.PI * 2.0;
        double r = Math.Sqrt(rand.NextDouble()) * radius;
        return new Vector2((float)(Math.Cos(angle) * r), (float)(Math.Sin(angle) * r));
    }
}
