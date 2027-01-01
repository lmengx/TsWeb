using Terraria;

namespace TsWebDimensions;

internal static class DimensionProjectiles
{
    // A Terraria player index is a reusable connection slot. Neither active
    // projectiles nor client-only copies may survive its previous occupant.
    internal static int ClearOwner(int owner)
    {
        if (Main.netMode != 2 || owner < 0 || owner >= 255) return 0;
        var sent = new HashSet<int>();
        foreach (var projectile in Main.projectile)
        {
            if (projectile == null || projectile.type <= 0 || projectile.owner != owner) continue;
            var key = (int)projectile.key;
            // Do not call Kill: deaths may explode, spawn child projectiles or
            // apply damage. Also broadcast inactive entries: vanilla guardian
            // AI can deactivate its server copy without notifying clients.
            projectile.active = false;
            projectile.damage = 0;
            projectile.originalDamage = 0;
            if (sent.Add(key)) NetMessage.TrySendData(29, -1, -1, null, key, float.NaN, float.NaN);
        }
        return sent.Count;
    }
}
