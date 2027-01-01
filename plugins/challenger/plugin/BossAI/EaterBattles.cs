using Microsoft.Xna.Framework;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;
using Challenger.BossAI.BossMods;

namespace Challenger.BossAI;

/// <summary>按实际双向体节链接建组，分裂保留成员；每场战斗只调度一次。</summary>
internal static class EaterBattles
{
    private sealed class Member(NPC npc)
    {
        internal readonly NPC Npc = npc;
        internal readonly byte Generation = npc.generation;
        internal readonly int InitialMax = Math.Max(1, npc.lifeMax);
        internal bool Dead;
        internal bool Alive => !Dead && Npc.active && IsWorm(Npc) && Npc.generation == Generation
            && ReferenceEquals(Main.npc[Npc.whoAmI], Npc);
    }
    private sealed class Battle
    {
        internal readonly Dictionary<NPC, Member> Members = new();
        internal DateTime Born = DateTime.UtcNow;
        internal int SalvoCooldown, Age, SalvoOffset;
        internal float LowestRatio = 1f;
    }
    private static readonly Dictionary<NPC, Battle> Owners = new();
    private static readonly HashSet<Battle> Battles = new();
    internal static bool IsWorm(NPC npc) => npc.type is NPCID.EaterofWorldsHead or NPCID.EaterofWorldsBody or NPCID.EaterofWorldsTail;
    internal static void Observe(NPC npc)
    {
        if (!npc.active || !IsWorm(npc)) return;
        // 同一个 NPC 对象重生后不应沿用旧战斗的高防计时或血池。
        if (Owners.TryGetValue(npc, out var old) && old.Members.TryGetValue(npc, out var oldPart)
            && oldPart.Generation != npc.generation) Owners.Remove(npc);
        // 稳定链每帧只检查两端；仅新建链接时遍历，避免每个体节重复扫描全链。
        if (Owners.TryGetValue(npc, out var known))
        {
            var nextPart = LinkedPart(npc, true);
            var previousPart = LinkedPart(npc, false);
            bool sameNext = nextPart == null || Owners.TryGetValue(nextPart, out var nextOwner) && ReferenceEquals(known, nextOwner);
            bool samePrevious = previousPart == null || Owners.TryGetValue(previousPart, out var previousOwner) && ReferenceEquals(known, previousOwner);
            if (sameNext && samePrevious) return;
        }
        var component = new HashSet<NPC>();
        var pending = new Stack<NPC>();
        pending.Push(npc);
        while (pending.TryPop(out var part))
        {
            if (!component.Add(part)) continue;
            if (LinkedPart(part, true) is { } next) pending.Push(next);
            if (LinkedPart(part, false) is { } previous) pending.Push(previous);
        }
        foreach (var part in component)
            if (Owners.TryGetValue(part, out var prior) && prior.Members.TryGetValue(part, out var member)
                && member.Generation != part.generation) Owners.Remove(part);
        var existing = component.Where(Owners.ContainsKey).Select(p => Owners[p]).Distinct().ToArray();
        var battle = existing.OrderBy(b => b.Born).FirstOrDefault() ?? new Battle();
        Battles.Add(battle);
        foreach (var other in existing)
        {
            if (ReferenceEquals(other, battle)) continue;
            foreach (var entry in other.Members)
            {
                battle.Members.TryAdd(entry.Key, entry.Value);
                if (entry.Value.Generation == entry.Key.generation) Owners[entry.Key] = battle;
            }
            battle.LowestRatio = Math.Min(battle.LowestRatio, other.LowestRatio);
            Battles.Remove(other);
        }
        foreach (var part in component)
        {
            if (!battle.Members.TryGetValue(part, out var current) || current.Generation != part.generation)
                battle.Members[part] = new Member(part);
            Owners[part] = battle;
        }
    }
    private static NPC? LinkedPart(NPC npc, bool next)
    {
        // 头的 ai1=0、尾的 ai0=0 是哨兵；体节实际指向槽 0 则仍可合法连接。
        if (npc.type == (next ? NPCID.EaterofWorldsTail : NPCID.EaterofWorldsHead)) return null;
        int index = (int)npc.ai[next ? 0 : 1];
        if (index < 0 || index >= Main.maxNPCs) return null;
        var other = Main.npc[index];
        return other != null && other != npc && other.active && IsWorm(other)
            && other.type != (next ? NPCID.EaterofWorldsHead : NPCID.EaterofWorldsTail)
            && other.ai[next ? 1 : 0] == npc.whoAmI ? other : null;
    }
    internal static bool InGrace(NPC npc)
        => Owners.TryGetValue(npc, out var battle) && DateTime.UtcNow - battle.Born < TimeSpan.FromSeconds(Challenger.config.EaterGrace);
    internal static void Killed(NPC npc)
    {
        if (Owners.TryGetValue(npc, out var battle) && battle.Members.TryGetValue(npc, out var member))
            member.Dead = true;
    }
    internal static float LifeRatio(NPC npc)
        => Owners.TryGetValue(npc, out var battle) ? CalculateRatio(battle) : 1f;
    private static float CalculateRatio(Battle battle)
    {
        long maximum = 0;
        double remaining = 0;
        foreach (var member in battle.Members.Values)
        {
            maximum += member.InitialMax;
            if (member.Alive)
                remaining += member.InitialMax * Math.Clamp((double)member.Npc.life / Math.Max(1, member.Npc.lifeMax), 0d, 1d);
        }
        return maximum == 0 ? 1f : (float)(remaining / maximum);
    }
    internal static void Update(bool enabled)
    {
        foreach (var battle in Battles.ToArray())
        {
            var alive = battle.Members.Values.Where(m => m.Alive).ToArray();
            if (alive.Length == 0)
            {
                foreach (var part in battle.Members.Keys)
                    if (Owners.TryGetValue(part, out var current) && ReferenceEquals(current, battle)) Owners.Remove(part);
                Battles.Remove(battle);
                continue;
            }
            if (!enabled || ++battle.Age < 15) continue;
            // 初始生命池仅随真正新建的体节扩充；死亡不移除分母，分裂不重建池。
            float ratio = CalculateRatio(battle);
            battle.LowestRatio = Math.Min(battle.LowestRatio, ratio);
            ratio = battle.LowestRatio;
            var head = alive.Select(m => m.Npc).FirstOrDefault(n => n.type == NPCID.EaterofWorldsHead && n.HasValidTarget);
            if (head == null) continue;
            var target = Main.player[head.target];
            if (target == null || !target.active || target.dead) continue;
            if (--battle.SalvoCooldown > 0) continue;
            battle.SalvoCooldown = (Challenger.config.EaterBase * (ratio < 0.3f ? 2 : ratio < 0.6f ? 3 : 4) / 4) + Main.rand.Next(41);
            // 每轮只让约半数体节参与，上限 12；轮换起点，分裂后仍共享同一额度。
            int count = Math.Min(Challenger.config.EaterLimit, (alive.Length + 1) / 2);
            for (int i = 0; i < count; i++)
            {
                int index = (battle.SalvoOffset + i * alive.Length / count) % alive.Length;
                Fire(alive[index].Npc, target.Center);
            }
            battle.SalvoOffset = (battle.SalvoOffset + 1) % alive.Length;
        }
    }
    private static void Fire(NPC from, Vector2 target)
    {
        // 96 原生客户端会附加咒火；改用无原生命中减益的 84，保持约 6px/世界 tick。
        var velocity = Terraria.Utils.SafeNormalize(target - from.Center, Vector2.UnitY) * 2f;
        Projectile.NewProjectile(new EntitySource_Parent(from), from.Center.X, from.Center.Y,
            velocity.X, velocity.Y, ProjectileID.PinkLaser, Math.Max(1, (int)Math.Round((float)Challenger.config.EaterDamage / BossAIModBase.ResultBias)), 0f, 255);
    }
    internal static void Clear() { Owners.Clear(); Battles.Clear(); }
}
