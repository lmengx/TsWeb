using Microsoft.Xna.Framework;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;
using TShockAPI;

namespace Challenger.BossAI;

internal enum HitProfile { None, Slime, Eye, Worm, Skeleton, TwinLaser, TwinFire }

/// <summary>
/// 134 包只带客户端本地弹幕槽，不带 ProjectileKey。按服务端 key 跟踪生命周期，
/// 再用来源 owner/type 和最近轨迹保守匹配；附近有异源候选时放弃，不能宣称精确网络归因。
/// </summary>
internal static class DamageEffects
{
    private const int HistoryTicks = 15;
    private sealed class Shot
    {
        internal required Projectile Projectile;
        internal required ProjectileKey Key;
        internal int Type, Owner;
        internal HitProfile Profile;
        internal long LastSeen;
        internal Rectangle LastBounds;
        internal readonly Queue<(long Tick, Rectangle Bounds)> History = new();
    }
    private static readonly Dictionary<ProjectileKey, Shot> Shots = new();
    private static readonly Dictionary<(int Player, HitProfile Profile), long> Cooldowns = new();
    private static long _clock;
    internal static HitProfile ProfileFor(int type) => type switch
    {
        NPCID.KingSlime => HitProfile.Slime,
        NPCID.EyeofCthulhu => HitProfile.Eye,
        NPCID.SkeletronHead or NPCID.SkeletronHand => HitProfile.Skeleton,
        NPCID.Retinazer => HitProfile.TwinLaser,
        NPCID.Spazmatism => HitProfile.TwinFire,
        _ => HitProfile.None
    };
    internal static void Track(int slot, HitProfile profile)
    {
        if (!Challenger.config.BossHitEffects || slot < 0 || slot >= Main.maxProjectiles || profile == HitProfile.None) return;
        var p = Main.projectile[slot];
        if (p == null || !p.active) return;
        var shot = new Shot { Projectile = p, Key = p.key, Type = p.type, Owner = p.owner,
            Profile = profile, LastSeen = _clock, LastBounds = p.Hitbox };
        shot.History.Enqueue((_clock, p.Hitbox));
        Shots[p.key] = shot;
    }
    internal static void Update()
    {
        _clock++;
        // 同时记下同类型非插件弹，用于排除尖刺史莱姆等原版来源。
        foreach (var p in Main.projectile)
        {
            if (p == null || !p.active || !p.hostile
                || p.type is not (44 or 83 or 96 or 100 or 101 or 462 or 471 or 605) && !Shots.ContainsKey(p.key)) continue;
            if (!Shots.TryGetValue(p.key, out var shot))
            {
                shot = new Shot { Projectile = p, Key = p.key, Type = p.type, Owner = p.owner,
                    Profile = HitProfile.None, LastSeen = _clock, LastBounds = p.Hitbox };
                Shots.Add(p.key, shot);
            }
            shot.LastSeen = _clock;
            shot.History.Enqueue((_clock, Rectangle.Union(shot.LastBounds, p.Hitbox)));
            shot.LastBounds = p.Hitbox;
        }
        foreach (var pair in Shots.ToArray())
        {
            var shot = pair.Value;
            while (shot.History.TryPeek(out var entry) && _clock - entry.Tick > HistoryTicks)
                shot.History.Dequeue();
            if (_clock - shot.LastSeen > HistoryTicks) Shots.Remove(pair.Key);
        }
        foreach (var pair in Cooldowns.ToArray())
            if (pair.Value <= _clock) Cooldowns.Remove(pair.Key);
    }
    internal static HitProfile MatchProjectile(PlayerDeathReason reason, Player player)
    {
        if (reason._sourceProjectileLocalIndex < 0 || reason._sourceProjectileType <= 0) return HitProfile.None;
        int reportedOwner = reason._sourcePlayerIndex;
        if (reportedOwner < -1 || reportedOwner > 255) return HitProfile.None;
        // 原版 Damage_EVP 调用 ByProjectile(-1, slot)，敌对弹受伤包通常省略玩家来源。
        // -1 是“未报告玩家”，不是 projectile.owner；枚举所有 owner 候选并继续排歧义。
        bool OwnerMatches(int owner) => reportedOwner == -1 || owner == reportedOwner;
        HitProfile result = HitProfile.None;
        var hitbox = player.Hitbox;
        hitbox.Inflate(24, 24);
        // 不把客户端 localIndex 当作服务端 Main.projectile 下标。
        foreach (var shot in Shots.Values)
        {
            if (shot.Type != reason._sourceProjectileType || !OwnerMatches(shot.Owner)) continue;
            bool nearby = shot.History.Any(entry => entry.Bounds.Intersects(hitbox));
            var projectile = shot.Projectile;
            if (projectile.active && projectile.key.Equals(shot.Key)) nearby |= projectile.Hitbox.Intersects(hitbox);
            if (!nearby) continue;
            if (shot.Profile == HitProfile.None || result != HitProfile.None && result != shot.Profile)
                return HitProfile.None;
            result = shot.Profile;
        }
        // 可能在本帧 Update 后才生成，不漏查尚未进入历史的原版弹。
        foreach (var p in Main.projectile)
            if (p != null && p.active && p.hostile && p.type == reason._sourceProjectileType
                && OwnerMatches(p.owner) && p.Hitbox.Intersects(hitbox)
                && (!Shots.TryGetValue(p.key, out var tracked) || tracked.Profile == HitProfile.None))
                return HitProfile.None;
        return result;
    }
    internal static void Apply(int who, HitProfile profile)
    {
        // 保留旧 Worm 枚举值兼容历史调用，但世吞所有路径都不再追加减益。
        if (profile is HitProfile.None or HitProfile.Worm || who < 0 || who >= Main.maxPlayers) return;
        var player = TShock.Players[who];
        if (player == null || !player.Active) return;
        // 每次双子实际命中都刷新一秒眩晕；其他减益仍保留原有 30 tick 节流。
        if (Challenger.config.TwinStun > 0 && profile is (HitProfile.TwinLaser or HitProfile.TwinFire))
            player.SetBuff(BuffID.Dazed, Challenger.config.TwinStun, false);
        if (Cooldowns.ContainsKey((who, profile))) return;
        Cooldowns[(who, profile)] = _clock + 30;
        switch (profile)
        {
            case HitProfile.Slime:
                player.SetBuff(BuffID.Frostburn, 300, false);
                player.SetBuff(BuffID.Dazed, 240, false);
                player.SetBuff(BuffID.Slimed, 120, false);
                break;
            case HitProfile.Eye:
                player.SetBuff(BuffID.Poisoned, 300, false);
                player.SetBuff(BuffID.OnFire, 300, false);
                player.SetBuff(BuffID.BrokenArmor, 300, false);
                break;
            case HitProfile.Skeleton:
                player.SetBuff(BuffID.Dazed, 180, false);
                break;
            case HitProfile.TwinLaser:
                player.SetBuff(BuffID.Ichor, 180, false);
                break;
            case HitProfile.TwinFire:
                player.SetBuff(BuffID.CursedInferno, 180, false);
                break;
        }
    }
    internal static void Clear() { Shots.Clear(); Cooldowns.Clear(); }
}
