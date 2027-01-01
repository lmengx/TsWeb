using Terraria;
using Terraria.DataStructures;
using Terraria.ID;
using ProjectileHooks = HookEvents.Terraria.Projectile;

namespace Challenger.BossAI;

// 102 在 getGoodWorld 中原生会炸地形。只保护本插件追加的炮弹，不改变原版炮弹。
internal static class PrimeBombSafety
{
    private static readonly Dictionary<ProjectileKey, Projectile> Bombs = new();
    private static bool _registered;
    internal static void Initialize()
    {
        if (_registered) return;
        ProjectileHooks.Kill_ExplodeTiles += OnExplode;
        _registered = true;
    }
    internal static void Track(Projectile p) => Bombs[p.key] = p;
    internal static bool Owns(Projectile p) => p.type == ProjectileID.BombSkeletronPrime
        && Bombs.TryGetValue(p.key, out var owned) && ReferenceEquals(p, owned);
    private static void OnExplode(Projectile p, ProjectileHooks.Kill_ExplodeTilesEventArgs args)
    {
        // 不依赖总开关：禁用后在飞的炮弹仍必须保护地形。
        if (Owns(p)) args.ContinueExecution = false;
    }
    internal static void Cleanup()
    {
        foreach (var pair in Bombs.ToArray())
            if (!pair.Value.active || !pair.Value.key.Equals(pair.Key)
                || pair.Value.type != ProjectileID.BombSkeletronPrime
                || !ReferenceEquals(Main.projectile[pair.Value.whoAmI], pair.Value)) Bombs.Remove(pair.Key);
    }
    internal static void Dispose()
    {
        // 卸载后钩子不再存在，安全移除仍在飞的追加炮弹；绝不调用会炸地形的 Kill。
        foreach (var p in Bombs.Values.ToArray())
        {
            if (!p.active || !Owns(p) || !ReferenceEquals(Main.projectile[p.whoAmI], p)) continue;
            p.active = false;
            if (Main.netMode == 2) NetMessage.SendData(29, -1, -1, null, p.key, p.position.X, p.position.Y);
        }
        Bombs.Clear();
        if (_registered) ProjectileHooks.Kill_ExplodeTiles -= OnExplode;
        _registered = false;
    }
}
