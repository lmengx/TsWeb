using Microsoft.Xna.Framework;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;

namespace Challenger;

internal static class Collect
{
    public static CProjectile[] cprojs = new CProjectile[1000];

    public static CNPC[] cnpcs = new CNPC[200];

    public static CPlayer[] cplayers = new CPlayer[255];

    public static int worldevent = 0;

    private sealed class BonusProjectile
    {
        internal int Owner;
        internal int Generation;
        internal float Knockback;
        internal Vector2 Position;
        internal long Expires;
    }

    private static readonly BonusProjectile?[] bonusProjectiles = new BonusProjectile?[1000];

    private static int TrackBonusProjectile(int index, int owner)
    {
        if (index < 0 || index >= 1000 || owner < 0 || owner >= 255) return index;
        var p = Main.projectile[index];
        if (!p.active || p.damage <= 0) return index;
        bonusProjectiles[index] = new BonusProjectile
        {
            Owner = owner,
            Generation = Projectile.slotGenerations[index],
            Knockback = p.knockBack,
            Position = p.Center,
            Expires = Environment.TickCount64 + 2000
        };
        return index;
    }

    internal static void ObserveServerProjectile(Projectile p)
    {
        var marker = bonusProjectiles[p.whoAmI];
        if (marker == null || marker.Generation != Projectile.slotGenerations[p.whoAmI] || marker.Owner != p.owner) return;
        marker.Position = p.Center;
        marker.Expires = Environment.TickCount64 + 2000;
    }

    internal static bool IsServerBonusStrike(int owner, NPC target, float knockback)
    {
        // NpcStrike 不携带弹幕 ID：按本插件生成记录、位置和击退值保守排除。
        // 保留死亡/消失后两秒记录，以覆盖击中包晚于弹幕销毁包到达的顺序。
        if (knockback == 20.114f) return true;
        long now = Environment.TickCount64;
        float radius = Math.Max(target.width, target.height) + 96f;
        foreach (var marker in bonusProjectiles)
        {
            if (marker == null || marker.Owner != owner || marker.Expires < now) continue;
            if (Math.Abs(marker.Knockback - knockback) <= 0.001f && Vector2.DistanceSquared(marker.Position, target.Center) <= radius * radius) return true;
        }
        return false;
    }

    // 豁免生命倍率的 NPC 类型：115/116/488 原名单；50(史莱姆王)/4(克眼) 为临时屏蔽加入
    // （与 bossAIModded 共存时，这两个 Boss 完全按原版数值交给对方魔改）
    public static HashSet<int> noneedlifeNPC = new HashSet<int> { 115, 116, 488, 50, 4 };

    public static int MyNewProjectile(IEntitySource? spawnSource, float X, float Y, float SpeedX, float SpeedY, int Type, int Damage, float KnockBack, int Owner = 255, float ai0 = 0f, float ai1 = 0f, float ai2 = 0f)
    {
        if (Owner == -1)
        {
            Owner = Main.myPlayer;
        }
        if (Main.netMode != 0 && Owner != Main.myPlayer)
        {
            // 1.4.5.8 服务器：原版 Projectile.NewProjectile 只许 owner==myPlayer(255)
            // （Invariant.Assert + return 1000），玩家弹幕一律由客户端发起。
            // 挑战者的套装被动/血包需要在服务器代造玩家归属弹幕，必须手动走
            // NewProjectileSetup 分配 ProjectileKey(owner, index, gen)。
            return TrackBonusProjectile(ServerSpawnProjectileForPlayer(spawnSource, X, Y, SpeedX, SpeedY, Type, Damage, KnockBack, Owner, ai0, ai1, ai2), Owner);
        }
        // 服务器(owner=255)/单机：原版静态方法内部处理槽位分配、generation、入水、
        // aiStyle 限速、StardustDragon 链接与 27 号包广播等全部细节。
        return TrackBonusProjectile(Projectile.NewProjectile(spawnSource, X, Y, SpeedX, SpeedY, Type, Damage, KnockBack, Owner, ai0, ai1, ai2), Owner);
    }

    // 对齐原版 mfwh_NewProjectile（OTAPI 反编译）除 owner==myPlayer 专属块外的完整初始化，
    // 并让 ProjectileKey 以 Owner 为 Spawner 注册（keyToIndex/slotGenerations 均为 public）。
    private static int ServerSpawnProjectileForPlayer(IEntitySource? spawnSource, float X, float Y, float SpeedX, float SpeedY, int Type, int Damage, float KnockBack, int Owner, float ai0, float ai1, float ai2)
    {
        int num = 1000;
        for (var i = 0; i < 1000; i++)
        {
            if (!Main.projectile[i].active)
            {
                num = i;
                break;
            }
        }
        if (num == 1000)
        {
            return 1000; // Optional effects must not evict a live projectile.
        }
        var projectile = Projectile.NewProjectileSetup(new ProjectileKey(Owner, num, ++Projectile.slotGenerations[num]));
        var whoAmI = projectile.whoAmI;
        projectile.SetDefaults(Type);
        projectile.position.X = X - (projectile.width * 0.5f);
        projectile.position.Y = Y - (projectile.height * 0.5f);
        projectile.owner = Owner;
        projectile.velocity.X = SpeedX;
        projectile.velocity.Y = SpeedY;
        projectile.damage = Damage;
        projectile.knockBack = KnockBack;
        projectile.gfxOffY = 0f;
        projectile.stepSpeed = 1f;
        projectile.wet = Collision.WetCollision(projectile.position, projectile.width, projectile.height);
        if (projectile.ignoreWater)
        {
            projectile.wet = false;
        }
        projectile.honeyWet = Collision.honey;
        projectile.shimmerWet = Collision.shimmer;
        projectile.ApplyStatsFromSource(spawnSource);
        projectile.FindBannerToAssociateTo(spawnSource);
        projectile.TrackMinionSpawnSource(spawnSource);
        if (projectile.aiStyle == 1)
        {
            while (projectile.velocity.X >= 16f || projectile.velocity.X <= -16f || projectile.velocity.Y >= 16f || projectile.velocity.Y < -16f)
            {
                projectile.velocity.X *= 0.97f;
                projectile.velocity.Y *= 0.97f;
            }
        }
        projectile.ai[0] = ai0;
        projectile.ai[1] = ai1;
        projectile.ai[2] = ai2;
        if (Type == 434)
        {
            projectile.ai[0] = projectile.position.X;
            projectile.ai[1] = projectile.position.Y;
        }
        if (Type == 249)
        {
            projectile.frame = Main.rand.Next(5);
        }
        projectile.FinalizeProjectile();
        return whoAmI;
    }

    public static int MyNewProjectile(IEntitySource? spawnSource, Vector2 postion, Vector2 velocity, int Type, int Damage, float KnockBack, int Owner = -1, float ai0 = 0f, float ai1 = 0f, float ai2 = 0f)
    {
        return MyNewProjectile(spawnSource, postion.X, postion.Y, velocity.X, velocity.Y, Type, Damage, KnockBack, Owner, ai0, ai1, ai2);
    }
}
