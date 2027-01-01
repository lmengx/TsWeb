using Microsoft.Xna.Framework;
using Terraria;
using TShockAPI;

namespace TShockData;

// Scoped to one connection. Only transient combat pickups can use equipment
// evidence alone. Reusable items require a matching, single-use projectile.
internal sealed class AutomaticDrops
{
    private readonly ItemAbuseWindow nebula = new(), stars = new();
    private readonly record struct Source(int Index, int Generation, int Type, Vector2 Center, float Ai1, float Ai2);
    private readonly Dictionary<int, (Source Source, long Time)> ended = new();
    private readonly Dictionary<int, (int Generation, int Item, bool Second)> used = new();

    private static Source Describe(Projectile p) =>
        new(p.key.Index, p.key.Generation, p.type, p.Center, p.ai[1], p.ai[2]);

    public static bool Relevant(int type) =>
        type is 723 or 761 or 762 or 772 or 171 or 475 or 505 or 506 or 155 or 1088
            or 31 or 56 or 67 or 71 or 179 or 241 or 812 or 1081;

    public void Ending(Projectile p, long now)
    {
        if (!p.noDropItem && p.key.Index is >= 0 and < 1000 && Relevant(p.type))
            ended[p.key.Index] = (Describe(p), now);
    }

    private static bool Output(Source s, int type, int count)
    {
        bool Rope(int coil, int rope) => s.Ai1 == 0 ? type == coil && count == 1 :
            s.Ai1 is > 0 and < 10 && type == rope && count == 10 - s.Ai1;
        return s.Type switch
        {
            723 => type == 4143 && count == 1 && s.Ai2 == 1,
            772 => type is 181 or 182 or 180 or 178 or 179 or 177 or 999 && count is >= 3 and <= 6,
            171 => Rope(985, 965),
            475 => Rope(3005, 2996),
            505 => Rope(3079, 3077),
            506 => Rope(3080, 3078),
            _ => count == 1 && type == (s.Type switch
            {
                761 => 4343,
                762 => 4344,
                155 => 859,
                1088 => 27,
                31 => 169,
                56 => 370,
                67 => 408,
                71 => 424,
                179 => 1103,
                241 => 1246,
                812 => 4090,
                1081 => 176,
                _ => -1
            })
        };
    }

    private bool Consume(Source s, GetDataHandlers.ItemDropEventArgs e)
    {
        if (s.Index is < 0 or >= 1000 || !Output(s, e.Type, e.Stacks)
            || !(Vector2.DistanceSquared(s.Center, e.Position) <= 96f * 96f)) return false;
        bool second = used.TryGetValue(s.Index, out var last) && last.Generation == s.Generation;
        if (second && (s.Type != 772 || last.Second || last.Item == e.Type)) return false;
        used[s.Index] = (s.Generation, e.Type, second);
        return true;
    }

    private bool FromProjectile(GetDataHandlers.ItemDropEventArgs e, long now)
    {
        if (e.Type is not (4143 or 4343 or 4344 or 859 or 27 or 169 or 370 or 408 or 424 or 1103
            or 1246 or 4090 or 176 or 181 or 182 or 180 or 178 or 179 or 177 or 999 or 985 or 965
            or 3005 or 2996 or 3079 or 3077 or 3080 or 3078)) return false;
        foreach (var (source, time) in ended.Values)
            if (now - time <= 500 && Consume(source, e)) return true;
        foreach (var p in Main.projectile)
            if (p.active && p.owner == e.Player.Index && !p.noDropItem && Relevant(p.type)
                && Consume(Describe(p), e))
            {
                // A reused identity supersedes the previous generation's grace period.
                ended.Remove(p.key.Index);
                return true;
            }
        return false;
    }

    // null means ordinary distance checks. A missing combat source is rejected
    // without adding a range strike (server and client can disagree on timing).
    public bool? Match(GetDataHandlers.ItemDropEventArgs e, long now)
    {
        if (e.Prefix != 0 || !(e.Position.X >= 0 && e.Position.Y >= 0 &&
            e.Position.X < Main.maxTilesX * 16f && e.Position.Y < Main.maxTilesY * 16f)) return null;
        var player = e.Player.TPlayer;
        if (e.Stacks == 1 && e.Type is >= 3453 and <= 3455)
        {
            for (int i = 0; i < 3; i++)
            {
                var part = player.GetEffectiveArmor(i);
                if (part.IsAir || part.type != 2760 + i) return false;
            }
            // Vanilla cooldown is 30 ticks, with a small allowance for jitter.
            return nebula.TryAdd(now, 1000, 4);
        }
        if (e.Stacks == 1 && e.Type == 4143)
        {
            bool valid = FromProjectile(e, now);
            for (int slot = 3; !valid && slot < 10; slot++)
            {
                if (!player.IsItemSlotUnlockedAndUsable(slot)) continue;
                var item = player.GetEffectiveArmor(slot);
                valid = !item.IsAir && item.type == 4001;
            }
            return valid && stars.TryAdd(now, 1000, 3);
        }
        return FromProjectile(e, now) ? true : null;
    }
}
