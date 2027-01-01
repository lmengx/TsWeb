using System.Reflection;
using Microsoft.Xna.Framework;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;
using TShockAPI;

namespace TShockData;

internal static class RainbowBoulderTestCommand
{
    // 原版只使用本地槽位 0..999 创建弹幕，协议允许的 1000 用作独立测试标识，避免与客户端正常创建的弹幕冲突。
    private const int TestIdentity = 1000;

    internal static void Run(CommandArgs args)
    {
        string action = args.Parameters.Count == 0 ? "find" : args.Parameters[0].ToLowerInvariant();
        bool spawn = action is "spawn" or "生成";
        if (args.Parameters.Count > 2 || (!spawn && action is not ("find" or "查找")))
        {
            args.Player.SendErrorMessage("用法：/彩虹巨石 查找 [玩家|all]，或 /彩虹巨石 生成 [玩家]");
            return;
        }
        bool all = !spawn && args.Parameters.Count == 2 && args.Parameters[1].Equals("all", StringComparison.OrdinalIgnoreCase);
        TSPlayer? target = all ? null : args.Player;
        if (!all && args.Parameters.Count == 2)
        {
            var matches = TSPlayer.FindByNameOrID(args.Parameters[1]);
            if (matches.Count != 1)
            {
                if (matches.Count == 0) args.Player.SendErrorMessage("玩家不存在。");
                else args.Player.SendMultipleMatchError(matches.Select(player => player.Name));
                return;
            }
            target = matches[0];
        }
        if (!all && (target == null || !target.Active || target.Index < 0 || target.Index >= Main.maxPlayers))
        {
            args.Player.SendErrorMessage("请指定在线玩家；控制台也可使用 /彩虹巨石 查找 all。");
            return;
        }

        var found = new List<Projectile>();
        for (int i = 0; i < Main.maxProjectiles; i++)
        {
            var projectile = Main.projectile[i];
            if (projectile != null && projectile.active && projectile.type == ParticleSourcePolicy.RainbowBoulderType
                && (all || projectile.owner == target!.Index)) found.Add(projectile);
        }
        if (spawn && found.Count == 0)
        {
            try
            {
                var projectile = Spawn(target!);
                if (projectile == null)
                {
                    args.Player.SendErrorMessage("弹幕池已满或该玩家的测试标识仍被占用，未生成彩虹巨石。");
                    return;
                }
                args.Player.SendSuccessMessage($"已在 {target!.Name} 附近生成一颗归属于他的彩虹巨石。");
                TShock.Log.ConsoleInfo($"[ParticleGuard] {args.Player.Name} 为 {target.Name} 生成测试彩虹巨石，弹幕槽位 {projectile.whoAmI}，网络标识 {projectile.key}");
                found.Add(projectile);
            }
            catch (Exception ex)
            {
                TShock.Log.ConsoleError($"[ParticleGuard] 测试彩虹巨石生成失败: {ex.Message}");
                args.Player.SendErrorMessage("生成失败，请查看服务器日志。");
                return;
            }
        }
        if (found.Count == 0)
        {
            args.Player.SendInfoMessage(all ? "地图中没有活跃的彩虹巨石。" : $"没有找到归属于 {target!.Name} 的彩虹巨石。");
            return;
        }
        args.Player.SendInfoMessage($"找到 {found.Count} 颗彩虹巨石{(spawn ? "（已有时不重复生成）" : "")}：");
        foreach (var projectile in found.Take(8))
        {
            string owner = projectile.owner >= 0 && projectile.owner < Main.maxPlayers
                ? TShock.Players[projectile.owner]?.Name ?? $"#{projectile.owner}" : "服务器";
            args.Player.SendInfoMessage($"槽位 {projectile.whoAmI}，归属 {owner}，位置 {(int)(projectile.Center.X / 16f)},{(int)(projectile.Center.Y / 16f)}（格）。");
        }
        if (found.Count > 8) args.Player.SendInfoMessage("仅显示前 8 颗。");
    }

    private static Projectile? Spawn(TSPlayer target)
    {
        bool freeSlot = false;
        int generation = 0;
        for (int i = 0; i < Main.maxProjectiles; i++)
        {
            var projectile = Main.projectile[i];
            if (!projectile.active) freeSlot = true;
            if (projectile.key.Spawner != target.Index || projectile.key.Index != TestIdentity) continue;
            if (projectile.active) return null;
            generation = Math.Max(generation, projectile.key.Generation);
        }
        if (!freeSlot) return null;

        // 1.4.5 的 NewProjectile 只允许 Owner == Main.myPlayer，且客户端从 key.Spawner 恢复 owner。
        // 使用原版分配入口一次性登记玩家的网络标识；不修改 Main.myPlayer，也不先广播服务器归属的临时弹幕。
        var setup = typeof(Projectile).GetMethod("NewProjectileSetup", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic,
            null, new[] { typeof(ProjectileKey) }, null)?.CreateDelegate<Func<ProjectileKey, Projectile>>()
            ?? throw new MissingMethodException("Projectile.NewProjectileSetup");
        var key = new ProjectileKey(target.Index, TestIdentity, (generation + 1) & 0x3fff);
        var created = setup(key);
        created.SetDefaults(ParticleSourcePolicy.RainbowBoulderType);
        created.owner = target.Index;
        created.Center = target.TPlayer.Center + new Vector2(64f, -64f);
        created.velocity = new Vector2(0f, -2f);
        created.damage = created.originalDamage = 0;
        created.knockBack = 0f;
        created.FinalizeProjectile();
        NetMessage.SendData(MessageID.SyncProjectile, -1, -1, null, created.whoAmI);
        return created;
    }
}
