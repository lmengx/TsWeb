using Microsoft.Xna.Framework;
using Terraria;
using Terraria.DataStructures;
using TShockAPI;

namespace Challenger;

// GameUpdate 驱动血包；原版弹幕只承载外观，不参与寿命和治疗结算。
public sealed class BloodBagProj
{
    internal const int MaxActiveBags = 256;
    internal const int InitialVisualRetryTicks = 15;
    internal const int MaxVisualRetryTicks = 120;
    private static readonly List<BloodBagProj> activeBags = new();
    internal static int ActiveCount => activeBags.Count;
    private readonly BloodBagState state = new();
    private readonly int sourcePlayer, playerHeal, enemyHeal;
    private int targetIndex, targetGeneration;
    private Vector2 center;
    private int visualIndex = -1;
    private ProjectileKey visualKey;
    private int visualAge;
    private int nextVisualAttemptAge;
    private int visualRetryTicks = InitialVisualRetryTicks;

    private BloodBagProj(Vector2 position, int owner, float[] ai)
    {
        center = position;
        sourcePlayer = owner;
        playerHeal = Math.Max(0, (int)ai[0]);
        enemyHeal = Math.Max(0, (int)ai[4]);
        SetTarget((int)ai[3]);
    }

    private void SetTarget(int index)
    {
        targetIndex = index;
        targetGeneration = index >= 0 && index < Main.npc.Length ? Main.npc[index].generation : -1;
    }

    private NPC? Target()
    {
        if (targetIndex >= 0 && targetIndex < Main.npc.Length)
        {
            var npc = Main.npc[targetIndex];
            if (npc.active && npc.life > 0 && npc.generation == targetGeneration) return npc;
        }
        var target = Challenger.NearestWeakestNPC(center, 4000000f);
        SetTarget(target?.whoAmI ?? -1);
        return target;
    }

    private static float Speed(NPC? target)
    {
        if (target != null && (target.type == 134 || target.type == 135 || target.type == 136)) return 25f;
        if (NPC.downedAncientCultist) return 20f;
        if (NPC.downedFishron || NPC.downedEmpressOfLight) return 18f;
        if (NPC.downedGolemBoss) return 15f;
        if (NPC.downedPlantBoss) return 13f;
        if (NPC.downedMechBossAny) return 11f;
        if (Main.hardMode) return 8f;
        if (NPC.downedBoss3) return 6f;
        return NPC.downedBoss2 ? 4.5f : NPC.downedBoss1 ? 3.5f : 2f;
    }

    private bool Tick()
    {
        if (!state.Advance()) return false;
        var target = Target();
        Vector2 start = center;
        if (target != null)
        {
            Vector2 delta = target.Center - center;
            center += delta.SafeNormalize(Vector2.Zero) * Math.Min(Speed(target), delta.Length());
        }
        // 用移动线段判断先后接触，避免高速穿过玩家，以及怪物无条件抢先结算。
        float firstContact = float.PositiveInfinity;
        bool enemyContact = target != null && BloodBagState.Intersect(start.X, start.Y, center.X, center.Y,
            target.position.X, target.position.Y, target.width, target.height, out firstContact);
        Player? recipient = null;
        if (state.CanPlayerCollect && playerHeal > 0)
        {
            foreach (var player in Main.player)
            {
                if (player == null || !player.active || player.dead || player.ghost || player.statLife <= 0) continue;
                int maximum = player.statLifeMax2 > 0 ? player.statLifeMax2 : player.statLifeMax;
                if (player.statLife >= maximum) continue;
                if (BloodBagState.Intersect(start.X, start.Y, center.X, center.Y,
                    player.position.X, player.position.Y, player.width, player.height, out float contact) && contact <= firstContact)
                {
                    firstContact = contact;
                    recipient = player;
                }
            }
        }
        if (recipient != null)
        {
            int before = recipient.statLife;
            Challenger.HealPlayer(recipient, playerHeal, visible: !Challenger.config.EnableConsumptionMode);
            if (Challenger.config.EnableConsumptionMode)
                Challenger.SendPlayerText($"血包治疗 + {recipient.statLife - before}", new Color(0, 255, 0), recipient.Center);
            return false;
        }
        if (enemyContact && target != null)
        {
            int amount = BloodBagState.EnemyHealing(target.life, target.lifeMax, enemyHeal, Challenger.config.BloodAbsorptionRatio_Max);
            if (amount > 0)
            {
                target.life += amount;
                if (Challenger.config.EnableConsumptionMode)
                    Challenger.SendPlayerText($"敌怪治疗 + {amount}", new Color(190, 255, 0), target.Center);
                else target.HealEffect(amount, true);
                TSPlayer.All.SendData((PacketTypes)23, null, target.whoAmI);
            }
            return false;
        }
        SyncVisual();
        return true;
    }

    private Projectile? Visual()
    {
        if (visualIndex < 0 || visualIndex >= Main.projectile.Length) return null;
        var p = Main.projectile[visualIndex];
        return p.active && p.type == 125 && p.owner == Main.myPlayer && p.key.Equals(visualKey) ? p : null;
    }

    private void SyncVisual()
    {
        var p = Visual();
        // 新版客户端的 125 只存活 300 次更新，27 号包不能延长客户端 timeLeft。
        // 提前替换外观，但不重置血包年龄；Key 使用服务器自己的命名空间。
        if (p == null || ++visualAge >= 240)
        {
            RemoveVisual();
            if (state.Age < nextVisualAttemptAge) return;
            // 原版池满时会覆盖旧弹幕，而不是返回失败。必须在调用前确认有空位。
            // 此方法与原版分配均在游戏线程执行；只检查 0..999，排除哨兵槽位。
            if (!HasFreeProjectileSlot())
            {
                DelayVisualAttempt();
                return;
            }
            int index = Projectile.NewProjectile(Projectile.GetNoneSource(), center, Vector2.Zero, 125, 0, 0f, Main.myPlayer);
            if (index < 0 || index >= Main.projectile.Length || index >= 1000)
            {
                DelayVisualAttempt();
                return;
            }
            p = Main.projectile[index];
            visualIndex = index;
            visualKey = p.key;
            visualAge = 0;
            visualRetryTicks = InitialVisualRetryTicks;
            nextVisualAttemptAge = state.Age;
            p.aiStyle = -1;
            p.tileCollide = false;
            p.friendly = false;
            p.hostile = false;
            p.timeLeft = 300;
        }
        p.Center = center;
        p.velocity = Vector2.Zero;
        if (visualAge % 3 == 0) TSPlayer.All.SendData((PacketTypes)27, null, visualIndex);
    }

    private static bool HasFreeProjectileSlot()
    {
        for (int i = 0; i < Math.Min(1000, Main.projectile.Length); i++)
            if (!Main.projectile[i].active) return true;
        return false;
    }

    private void DelayVisualAttempt()
    {
        nextVisualAttemptAge = state.Age + visualRetryTicks;
        visualRetryTicks = Math.Min(visualRetryTicks * 2, MaxVisualRetryTicks);
    }

    private void RemoveVisual()
    {
        if (visualIndex < 0) return;
        var p = Visual();
        if (p != null) p.Kill();
        // 槽位已复用时只能清除旧 Key 在客户端的外观，不能 Kill 新槽位实体。
        else NetMessage.SendData(29, -1, -1, null, visualKey, float.NaN, float.NaN);
        visualIndex = -1;
    }

    internal static void UpdateAll()
    {
        if (!Challenger.config.enableChallenge || !Challenger.config.enableMonsterSucksBlood)
        {
            ClearAll();
            return;
        }
        for (int i = activeBags.Count - 1; i >= 0; i--)
        {
            var bag = activeBags[i];
            if (bag.Tick()) continue;
            bag.RemoveVisual();
            activeBags.RemoveAt(i);
        }
    }

    internal static void ClearAll(int sourcePlayer = -1)
    {
        for (int i = activeBags.Count - 1; i >= 0; i--)
        {
            if (sourcePlayer != -1 && activeBags[i].sourcePlayer != sourcePlayer) continue;
            activeBags[i].RemoveVisual();
            activeBags.RemoveAt(i);
        }
    }

    public static BloodBagProj? NewCProjectile(Vector2 position, Vector2 velocity, int owner, int lable, float[] ai)
    {
        // 达到容量后忽略新血包，不驱逐已在飞行的血包，也不分配外观。
        if (activeBags.Count >= MaxActiveBags) return null;
        var bag = new BloodBagProj(position, owner, ai);
        activeBags.Add(bag);
        bag.SyncVisual();
        return bag;
    }
}
