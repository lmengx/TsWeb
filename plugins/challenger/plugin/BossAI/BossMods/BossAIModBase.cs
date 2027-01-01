using Microsoft.Xna.Framework;
using Terraria;
using Terraria.DataStructures;
using TerrariaApi.Server;

namespace Challenger.BossAI.BossMods;

/// <summary>实例绑定 NPC 对象及 generation，变身重新路由，暂停保留战斗进度。</summary>
public abstract class BossAIModBase
{
    // 既有服务器标定；实际扣血仍受难度、随机浮动及玩家防御影响。
    protected static Config Rules => Challenger.config;
    public const float ResultBias = 14f / 3f;
    protected static int FieldForResult(int result) => Math.Max(1, (int)Math.Round(result / ResultBias));
    internal NPC BoundNpc { get; private set; } = null!;
    internal byte Generation { get; private set; }
    internal int BoundType { get; private set; }
    internal bool Suspended { get; set; }
    internal void Bind(NPC npc)
    {
        BoundNpc = npc;
        Generation = npc.generation;
        BoundType = npc.type;
    }
    internal bool Matches(NPC npc) => ReferenceEquals(npc, BoundNpc) && Generation == npc.generation;
    internal HitProfile Profile => DamageEffects.ProfileFor(BoundType);
    /// <summary>原版 AI 完成后、NPC 物理移动前执行。</summary>
    public virtual void Tick(NPC npc) { }
    /// <summary>返回 false 接管本帧原版 AI；仅用于有明确恢复路径的状态。</summary>
    public virtual bool BeforeVanillaAI(NPC npc) => true;
    public virtual bool OnStrike(NPC npc, NpcStrikeEventArgs args) => false;
    public virtual void OnKilled(NPC npc) { }
    public virtual void Suspend(NPC npc) { }
    protected int SpawnHostile(NPC npc, Vector2 position, Vector2 velocity, int type, int result, float ai0 = 0f, float ai1 = 0f)
    {
        // NewProjectile 在返回前广播，所以完整 AI 初值必须通过创建参数传入。
        int slot = Projectile.NewProjectile(new EntitySource_Parent(npc), position.X, position.Y,
            velocity.X, velocity.Y, type, FieldForResult(result), 0f, 255, ai0, ai1, 0f);
        DamageEffects.Track(slot, Profile);
        return slot;
    }
}
