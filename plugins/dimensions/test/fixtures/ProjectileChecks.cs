using TsWebDimensions;

internal static class Program
{
    private static void Check(bool ok, string message) { if (!ok) throw new Exception(message); }
    private static void Main()
    {
        Terraria.Main.netMode = 2;
        var light = new Terraria.Projectile { active = true, owner = 2, type = 18, key = unchecked((int)0xfffc3302), damage = 0 };
        var chester = new Terraria.Projectile { active = true, owner = 2, type = 960, key = 0x00083402 };
        var guardian = new Terraria.Projectile { active = true, owner = 2, type = 623, key = 0x000c3502, damage = 100, originalDamage = 100 };
        var inactive = new Terraria.Projectile { active = false, owner = 2, type = 623, key = 0x00103502, damage = 100 };
        var other = new Terraria.Projectile { active = true, owner = 3, type = 623, key = 0x000c3503, damage = 50 };
        var world = new Terraria.Projectile { active = true, owner = 255, type = 1, key = 0x000c35ff, damage = 75 };
        Terraria.Main.projectile = [light, chester, guardian, inactive, other, world, new()];
        Check(DimensionProjectiles.ClearOwner(2) == 4, "leave clears active pets and inactive guardian copies");
        Check(!light.active && !chester.active && !guardian.active && guardian.damage == 0 && guardian.originalDamage == 0, "real server entities stop dealing damage");
        Check(Terraria.Projectile.Kills == 0, "cleanup never invokes death AI");
        Check(other.active && other.damage == 50 && world.active && world.damage == 75, "other players and server projectiles survive");
        Check(Terraria.NetMessage.Sent.Select(p => p.Key).SequenceEqual(new[] { light.key, chester.key, guardian.key, inactive.key }), "full generation keys preserved");
        Check(Terraria.NetMessage.Sent.All(p => p.Remote == -1 && p.Ignore == -1 && float.IsNaN(p.X) && float.IsNaN(p.Y)), "every client receives silent removal");
        Terraria.NetMessage.Sent.Clear();
        Check(DimensionProjectiles.ClearOwner(2) == 4, "next join also cleans historical inactive entities before slot reuse");
        Check(DimensionProjectiles.ClearOwner(255) == 0 && DimensionProjectiles.ClearOwner(-1) == 0, "server and invalid owners are excluded");
        Terraria.Main.netMode = 1;
        Check(DimensionProjectiles.ClearOwner(3) == 0 && other.active, "only authoritative server cleanup is allowed");
        Console.WriteLine("Dimension projectile checks passed: 9");
    }
}

namespace Terraria
{
    public static class Main { public static int netMode; public static Projectile[] projectile = []; }
    public sealed class Projectile
    {
        public bool active;
        public int owner = 255, type, key, damage, originalDamage;
        public static int Kills;
        public void Kill() { Kills++; throw new Exception("death side effects must not execute"); }
    }
    public static class NetMessage
    {
        public static readonly List<(int Key, int Remote, int Ignore, float X, float Y)> Sent = [];
        public static bool TrySendData(int type, int remote, int ignore, object? text, int key, float x, float y)
        { if (type != 29) throw new Exception("wrong packet"); Sent.Add((key, remote, ignore, x, y)); return true; }
    }
}
