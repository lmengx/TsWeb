using Microsoft.Xna.Framework;
using Terraria;
using Terraria.DataStructures;
using Terraria.ID;

namespace Challenger.BossAI.BossMods;

/// <summary>探测机器人：原生单体难度加强，保留原版激光，追加有限预判粉色激光扇面。</summary>
public sealed class ProbeEternity : BossAIModBase
{
    private bool _applied;
    private int _lifeMax, _defLifeMax, _damage, _defDamage, _defense, _defDefense;
    private int _boostLife, _boostDamage, _boostDefDamage, _boostDefense, _boostDefDefense;
    private float _knockBack;
    private float _difficulty, _boostDifficulty, _boostKnockBack;
    private int _width, _height, _boostWidth, _boostHeight;
    private float _scale, _boostScale;
    private int _shotClock, _syncClock;

    public override bool BeforeVanillaAI(NPC npc) { ApplyStats(npc); return true; }
    private void ApplyStats(NPC npc)
    {
        if (_applied) return;
        _lifeMax = npc.lifeMax;
        _defLifeMax = npc.defLifeMax;
        _damage = npc.damage; _defDamage = npc.defDamage;
        _defense = npc.defense; _defDefense = npc.defDefense;
        _knockBack = npc.knockBackResist;
        _difficulty = npc.difficulty;
        _width = npc.width; _height = npc.height; _scale = npc.scale;
        _boostDifficulty = Math.Clamp(_difficulty * 1.5f, GameDifficultyLevel.Journey, GameDifficultyLevel.Legendary);
        // 23 号包只同步 difficulty，不同步自定义 lifeMax/damage/defense。
        // 用原版 SetDefaults 求同版客户端可复现的属性，再要求原版重发生成态。
        var stats = new NPC();
        stats.SetDefaults(NPCID.Probe, new NPCSpawnParams
        {
            difficultyOverride = _boostDifficulty,
            playerCountForMultiplayerDifficultyOverride = Math.Max(1, npc.statsAreScaledForThisManyPlayers)
        });
        _boostLife = stats.lifeMax;
        npc.life = ScaleLife(npc.life, _lifeMax, _boostLife);
        npc.lifeMax = _boostLife;
        npc.defLifeMax = stats.defLifeMax;
        npc.damage = _boostDamage = stats.damage;
        npc.defDamage = _boostDefDamage = stats.defDamage;
        npc.defense = _boostDefense = stats.defense;
        npc.defDefense = _boostDefDefense = stats.defDefense;
        npc.knockBackResist = _boostKnockBack = stats.knockBackResist;
        var center = npc.Center;
        npc.width = _boostWidth = stats.width; npc.height = _boostHeight = stats.height;
        npc.scale = _boostScale = stats.scale;
        npc.Center = center;
        npc.difficulty = _boostDifficulty;
        npc.spawnNeedsSyncing = true;
        _shotClock = -(npc.whoAmI * 17 % 30);
        _applied = true;
        npc.netUpdate = true;
    }

    internal static int ScaleLife(int life, int from, int to)
        => life <= 0 ? 0 : (int)Math.Clamp((long)life * to / Math.Max(1, from), 1L, Math.Max(1, to));

    public override void Tick(NPC npc)
    {
        ApplyStats(npc);
        if (Main.IsItDay() || npc.ai[3] != 0f) { _shotClock = 0; return; }
        var target = MechanicalTargeting.Select(npc, 2400f);
        if (target == null) { _shotClock = 0; return; }
        float distance = Vector2.Distance(npc.Center, target.Center);
        // 远处更积极靠近，近处保留盘旋余地；不直接改 position，避免客户端瞬移。
        float speed = distance > 600f ? 11f : distance > 180f ? 7f : 3f;
        var desired = Terraria.Utils.SafeNormalize(target.Center - npc.Center, Vector2.UnitY) * speed;
        var correction = desired - npc.velocity;
        if (correction.LengthSquared() > 0.18f * 0.18f) correction = Vector2.Normalize(correction) * 0.18f;
        npc.velocity += correction;
        if (npc.velocity.LengthSquared() > 12f * 12f) npc.velocity = Vector2.Normalize(npc.velocity) * 12f;
        if (++_syncClock >= 20) { _syncClock = 0; npc.netUpdate = true; }
        if (++_shotClock < Rules.ProbeInterval) return;
        _shotClock = 0;
        // 使用探测机器人自己的 PinkLaser（原生 600 子帧寿命），避免大量长寿命激光占满弹池。
        // 留出 64 个空槽给原版及玩家；墙后不开火，三次子更新，世界速度 12。
        if (Main.projectile.Count(p => p != null && p.active) > Main.maxProjectiles - 67) return;
        if (!Collision.CanHit(npc.position, npc.width, npc.height, target.position, target.width, target.height)) return;
        var aim = EyeOfCthulhu.PredictDirection(npc.Center, target.Center, target.velocity, 12f);
        for (int i = -1; i <= 1; i++)
            SpawnHostile(npc, npc.Center, aim.RotatedBy(MathHelper.ToRadians(i * 6f)) * 4f,
                ProjectileID.PinkLaser, Rules.ProbeDamage);
    }

    public override void Suspend(NPC npc)
    {
        if (!_applied) return;
        if (Matches(npc) && npc.type == BoundType)
        {
            if (npc.lifeMax == _boostLife)
            { npc.life = ScaleLife(npc.life, _boostLife, _lifeMax); npc.lifeMax = _lifeMax; }
            if (npc.defLifeMax == _boostLife) npc.defLifeMax = _defLifeMax;
            if (npc.damage == _boostDamage) npc.damage = _damage;
            if (npc.defDamage == _boostDefDamage) npc.defDamage = _defDamage;
            if (npc.defense == _boostDefense) npc.defense = _defense;
            if (npc.defDefense == _boostDefDefense) npc.defDefense = _defDefense;
            if (npc.knockBackResist == _boostKnockBack) npc.knockBackResist = _knockBack;
            if (npc.difficulty == _boostDifficulty) npc.difficulty = _difficulty;
            var center = npc.Center;
            if (npc.width == _boostWidth) npc.width = _width;
            if (npc.height == _boostHeight) npc.height = _height;
            if (npc.scale == _boostScale) npc.scale = _scale;
            npc.Center = center;
            npc.spawnNeedsSyncing = true;
            npc.netUpdate = true;
        }
        _applied = false;
        _shotClock = _syncClock = 0;
    }
}
