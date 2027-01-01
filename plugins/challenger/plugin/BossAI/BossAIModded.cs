using Challenger.BossAI.BossMods;
using Terraria;
using Terraria.ID;
using Terraria.DataStructures;
using TerrariaApi.Server;
using TShockAPI;
using NpcHooks = HookEvents.Terraria.NPC;
using ProjectileHooks = HookEvents.Terraria.Projectile;

namespace Challenger.BossAI;

// One hook owner: the embedded module is not a second TerrariaPlugin.
internal sealed class BossAIModded(Challenger owner) : IDisposable
{
    private static Config Rules => Challenger.config;
    internal static bool ModEnabled => Rules.enableChallenge && Rules.BossModEnabled;
    internal static readonly Dictionary<int, BossAIModBase> ActiveMods = new();
    private readonly Queue<(GetDataHandlers.PlayerDamageEventArgs Args, HitProfile Profile)> _pendingHits = new();
    private bool registered;

    internal static bool Handles(Config config, int type) => config.enableChallenge && config.BossModEnabled && type switch
    {
        NPCID.KingSlime => config.ModSlime,
        NPCID.EyeofCthulhu => config.ModEye,
        NPCID.EaterofWorldsHead or NPCID.EaterofWorldsBody or NPCID.EaterofWorldsTail => config.ModEater,
        NPCID.SkeletronHead or NPCID.SkeletronHand => config.ModSkeleton,
        NPCID.Retinazer or NPCID.Spazmatism => config.ModTwins,
        NPCID.TheDestroyer or NPCID.Probe => config.ModDestroyer,
        NPCID.SkeletronPrime or NPCID.PrimeCannon or NPCID.PrimeLaser or NPCID.PrimeSaw or NPCID.PrimeVice => config.ModPrime,
        _ => false
    };

    // While the module owns the roster, individual "off" switches mean vanilla AI.
    internal static bool LegacyAllowed(Config config, int type) => config.enableChallenge && config.enableBossAI
        && !(config.BossModEnabled && type is NPCID.KingSlime or NPCID.EyeofCthulhu or NPCID.ServantofCthulhu
            or NPCID.EaterofWorldsHead or NPCID.EaterofWorldsBody or NPCID.EaterofWorldsTail
            or NPCID.SkeletronHead or NPCID.SkeletronHand or NPCID.CursedSkull
            or NPCID.Retinazer or NPCID.Spazmatism or NPCID.TheDestroyer or NPCID.TheDestroyerBody
            or NPCID.TheDestroyerTail or NPCID.Probe or NPCID.SkeletronPrime
            or NPCID.PrimeCannon or NPCID.PrimeLaser or NPCID.PrimeSaw or NPCID.PrimeVice);

    internal void Initialize()
    {
        registered = true;
        PrimeBombSafety.Initialize();
        // TShock 的 NpcAIUpdate 是前置钩子。此处尊重 ContinueExecution，再显式调用一次原版 AI。
        NpcHooks.AI += OnNpcAI;
        ProjectileHooks.NewProjectile_IEntitySource_Single_Single_Single_Single_Int32_Int32_Single_Int32_Single_Single_Single_NewProjectileModifier += OnNewProjectile;
        ServerApi.Hooks.GameUpdate.Register(owner, OnUpdate);
        ServerApi.Hooks.GamePostUpdate.Register(owner, OnPostUpdate);
        ServerApi.Hooks.NpcStrike.Register(owner, OnNpcStrike);
        ServerApi.Hooks.NpcKilled.Register(owner, OnNpcKilled);
        GetDataHandlers.PlayerDamage.Register(OnPlayerDamage);
    }

    public void Dispose()
    {
        if (!registered) return;
        registered = false;
        NpcHooks.AI -= OnNpcAI;
        ProjectileHooks.NewProjectile_IEntitySource_Single_Single_Single_Single_Int32_Int32_Single_Int32_Single_Single_Single_NewProjectileModifier -= OnNewProjectile;
        ServerApi.Hooks.GameUpdate.Deregister(owner, OnUpdate);
        ServerApi.Hooks.GamePostUpdate.Deregister(owner, OnPostUpdate);
        ServerApi.Hooks.NpcStrike.Deregister(owner, OnNpcStrike);
        ServerApi.Hooks.NpcKilled.Deregister(owner, OnNpcKilled);
        GetDataHandlers.PlayerDamage.UnRegister(OnPlayerDamage);
        foreach (var mod in ActiveMods.Values.ToArray()) Restore(mod);
        PrimeBombSafety.Dispose();
        ActiveMods.Clear();
        EaterBattles.Clear();
        DamageEffects.Clear();
        TwinBattles.Clear();
        _pendingHits.Clear();
    }

    internal void Reconfigure(Config previous)
    {
        bool changed = previous.BossHitEffects != Rules.BossHitEffects;
        foreach (var mod in ActiveMods.Values.ToArray())
        {
            bool now = Handles(Rules, mod.BoundType);
            if (mod is TwinsEternity twin && previous.TwinEnrage && !Rules.TwinEnrage)
                twin.CancelEnrage();
            if (Handles(previous, mod.BoundType) == now) continue;
            changed = true;
            if (now) mod.Suspended = false;
            else Restore(mod);
        }
        if (changed || !ModEnabled || previous.ModTwins != Rules.ModTwins ||
            previous.ModSlime != Rules.ModSlime || previous.ModEye != Rules.ModEye ||
            previous.ModSkeleton != Rules.ModSkeleton)
        {
            DamageEffects.Clear();
            _pendingHits.Clear();
        }
    }

    private static void Restore(BossAIModBase mod)
    {
        var npc = mod.BoundNpc;
        if (!mod.Suspended && mod.Matches(npc) && ReferenceEquals(Main.npc[npc.whoAmI], npc) && npc.active && npc.type == mod.BoundType)
        {
            try { mod.Suspend(npc); }
            catch (Exception ex) { TShock.Log.ConsoleError($"[bossAIModded] 恢复异常: {ex}"); }
        }
        mod.Suspended = true;
    }
    private void OnUpdate(EventArgs args)
    {
        PrimeBombSafety.Cleanup();
        TwinBattles.Cleanup();
        // 自然消失不会再回调 AI，必须主动扫槽，并核对对象和 generation。
        foreach (var entry in ActiveMods.ToArray())
        {
            var npc = Main.npc[entry.Key];
            if (npc == null || !npc.active || !entry.Value.Matches(npc))
            {
                entry.Value.OnKilled(entry.Value.BoundNpc);
                ActiveMods.Remove(entry.Key);
            }
        }
    }
    private void OnPostUpdate(EventArgs args)
    {
        EaterBattles.Update(ModEnabled && Rules.ModEater);
        if (!ModEnabled || !Rules.BossHitEffects) return;
        DamageEffects.Update();
        while (_pendingHits.TryDequeue(out var hit))
        {
            // 等待整个事件链结束，后注册的插件仍可取消此次受伤。
            if (!hit.Args.Handled && hit.Args.Damage > 0 && !hit.Args.PVP
                && ReferenceEquals(TShock.Players[hit.Args.ID], hit.Args.Player))
                DamageEffects.Apply(hit.Args.ID, hit.Profile);
        }
    }
    private void OnNpcAI(NPC npc, NpcHooks.AIEventArgs args)
    {
        if (!args.ContinueExecution || !npc.active || !Handles(Rules, npc.type)) return;
        if (EaterBattles.IsWorm(npc)) EaterBattles.Observe(npc);
        if (TwinBattles.IsTwin(npc)) TwinBattles.Observe(npc);
        var mod = GetOrCreate(npc);
        if (mod == null || mod.Suspended) return;
        bool runVanilla;
        try { runVanilla = mod.BeforeVanillaAI(npc); }
        catch (Exception ex) { Fail(mod, ex); return; }
        // 原版内部异常不吞掉或重跑；只捕获本插件逻辑异常。
        args.ContinueExecution = false;
        if (runVanilla) args.OriginalMethod();
        if (!npc.active || !Handles(Rules, npc.type)) return;
        if (EaterBattles.IsWorm(npc)) EaterBattles.Observe(npc);
        mod = GetOrCreate(npc); // 原版 AI 可将世吞体节变成头/尾。
        if (mod == null || mod.Suspended) return;
        try { mod.Tick(npc); }
        catch (Exception ex) { Fail(mod, ex); }
    }
    private static void Fail(BossAIModBase mod, Exception exception)
    {
        TShock.Log.ConsoleError($"[bossAIModded] NPC {mod.BoundType}@{mod.BoundNpc.whoAmI} 强化已暂停: {exception}");
        Restore(mod);
    }
    private void OnNewProjectile(object? sender,
        ProjectileHooks.NewProjectile_IEntitySource_Single_Single_Single_Single_Int32_Int32_Single_Int32_Single_Single_Single_NewProjectileModifierEventArgs args)
    {
        if (!args.ContinueExecution || !ModEnabled || !Rules.ModTwins || !Rules.BossHitEffects
            || args.spawnSource is not EntitySource_Parent { Entity: NPC npc }
            || !npc.active || !TwinBattles.IsTwin(npc)
            || npc.whoAmI < 0 || npc.whoAmI >= Main.maxNPCs
            || !ReferenceEquals(Main.npc[npc.whoAmI], npc)) return;
        var profile = DamageEffects.ProfileFor(npc.type);
        byte generation = npc.generation;
        int type = npc.type;
        // 原版在 FinalizeProjectile 后、广播前调用 modifier。追加回调，保留已有 modifier；
        // 不重跑 NewProjectile，不按弹种猜来源，覆盖原版 AI 的 83/100/96/101 及强化弹。
        args.modifer += projectile =>
        {
            if (!ModEnabled || !Rules.ModTwins || !Rules.BossHitEffects || !npc.active || npc.generation != generation
                || npc.type != type || !ReferenceEquals(Main.npc[npc.whoAmI], npc)
                || !projectile.active || !projectile.hostile || projectile.friendly || projectile.damage <= 0
                || projectile.whoAmI < 0 || projectile.whoAmI >= Main.maxProjectiles
                || !ReferenceEquals(Main.projectile[projectile.whoAmI], projectile)) return;
            DamageEffects.Track(projectile.whoAmI, profile);
        };
    }
    private void OnNpcStrike(NpcStrikeEventArgs args)
    {
        var npc = args.Npc;
        if (args.Handled || npc == null || !npc.active || !Handles(Rules, npc.type)) return;
        if (TwinBattles.IsTwin(npc)) TwinBattles.Observe(npc);
        if (!ActiveMods.TryGetValue(npc.whoAmI, out var mod) || !mod.Matches(npc) || mod.BoundType != npc.type || mod.Suspended) return;
        try { mod.OnStrike(npc, args); }
        catch (Exception ex) { Fail(mod, ex); }
    }
    private void OnNpcKilled(NpcKilledEventArgs args)
    {
        var npc = args.npc;
        if (npc == null) return;
        if (SkeletronPrimeEternity.IsLimb(npc.type))
        {
            int parent = (int)npc.ai[1];
            if (parent >= 0 && parent < Main.maxNPCs && npc.ai[1] == parent
                && ActiveMods.TryGetValue(parent, out var owner) && owner is SkeletronPrimeEternity prime
                && prime.Matches(Main.npc[parent])) prime.RetireLimb(npc);
        }
        EaterBattles.Killed(npc);
        var survivor = ModEnabled && Rules.ModTwins ? TwinBattles.Killed(npc) : null;
        if (ModEnabled && Rules.ModTwins && !Main.dayTime && survivor != null
            && GetOrCreate(survivor) is TwinsEternity twin && !twin.Suspended)
            twin.BeginEnrage(survivor);
        if (ActiveMods.TryGetValue(npc.whoAmI, out var mod) && mod.Matches(npc))
        {
            mod.OnKilled(npc);
            ActiveMods.Remove(npc.whoAmI);
        }
    }
    private void OnPlayerDamage(object? sender, GetDataHandlers.PlayerDamageEventArgs args)
    {
        if (!ModEnabled || !Rules.BossHitEffects || args.Handled || args.PVP || args.Damage <= 0 || args.ID >= Main.maxPlayers
            || args.Player == null || args.Player.Index != args.ID) return;
        var player = Main.player[args.ID];
        var reason = args.PlayerDeathReason;
        if (player == null || !player.active || reason == null) return;
        HitProfile profile = HitProfile.None;
        int source = reason._sourceNPCIndex;
        if (source >= 0 && source < Main.maxNPCs && reason._sourceProjectileLocalIndex < 0)
        {
            var npc = Main.npc[source];
            if (npc != null && npc.active && Handles(Rules, npc.type))
            {
                if (TwinBattles.IsTwin(npc)) profile = DamageEffects.ProfileFor(npc.type);
                else if (ActiveMods.TryGetValue(source, out var mod)
                    && mod.Matches(npc) && npc.type == mod.BoundType && !mod.Suspended)
                    profile = mod.Profile;
            }
        }
        else profile = DamageEffects.MatchProjectile(reason, player);
        if (profile != HitProfile.None && _pendingHits.Count < Main.maxPlayers * 4)
            _pendingHits.Enqueue((args, profile));
    }
    private static BossAIModBase? GetOrCreate(NPC npc)
    {
        if (ActiveMods.TryGetValue(npc.whoAmI, out var existing))
        {
            if (existing.Matches(npc) && existing.BoundType == npc.type) return existing;
            if (!existing.Matches(npc)) existing.OnKilled(existing.BoundNpc);
            // Transform 已执行 SetDefaults，不能把旧类型快照恢复进新类型。
            ActiveMods.Remove(npc.whoAmI);
        }
        BossAIModBase? mod = npc.type switch
        {
            50 => new KingSlimeEternity(), 4 => new EyeOfCthulhu(),
            13 => new EaterOfWorldsHead(), 14 or 15 => new EaterOfWorldsSegment(),
            35 => new SkeletronHeadEternity(), 36 => new SkeletronHandEternity(),
            Terraria.ID.NPCID.Retinazer or Terraria.ID.NPCID.Spazmatism => new TwinsEternity(),
            Terraria.ID.NPCID.TheDestroyer => new DestroyerEternity(),
            Terraria.ID.NPCID.SkeletronPrime => new SkeletronPrimeEternity(),
            Terraria.ID.NPCID.PrimeCannon or Terraria.ID.NPCID.PrimeLaser
                or Terraria.ID.NPCID.PrimeSaw or Terraria.ID.NPCID.PrimeVice => new PrimeLimbEternity(),
            Terraria.ID.NPCID.Probe => new ProbeEternity(), _ => null
        };
        if (mod != null) { mod.Bind(npc); ActiveMods[npc.whoAmI] = mod; }
        return mod;
    }
}
