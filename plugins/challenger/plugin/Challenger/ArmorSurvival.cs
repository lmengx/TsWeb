using Microsoft.Xna.Framework;
using Terraria;
using Terraria.ID;
using TerrariaApi.Server;
using TShockAPI;
using static TShockAPI.GetDataHandlers;

namespace Challenger;

public partial class Challenger
{
    // 只读装备计算当前能力，不写入角色基础生命上限。
    internal static int SurvivalArmor(Player player)
    {
        var a = new EffectiveEquipment(player);
        if ((a[0].type is 1001 or 1002 or 1003 or 5524) && a[1].type == 1004 && a[2].type == 1005) return 1;
        if (a[0].type == 1316 && a[1].type == 1317 && a[2].type == 1318) return 2;
        if (a[0].type == 1159 && a[1].type == 1160 && a[2].type == 1161) return 3;
        if (a[0].type == 2199 && (a[1].type is 2200 or 2201) && a[2].type == 2202) return 4;
        if (a[0].type == 1503 && a[1].type == 1504 && a[2].type == 1505) return 5;
        return 0;
    }

    private static CPlayer? UpdateArmorSurvival(Player player)
    {
        var cp = Collect.cplayers[player.whoAmI];
        if (cp == null || !cp.isActive) return null;
        bool enabled = config.enableChallenge && config.enableArmorEffect && !player.dead;
        int armor = enabled ? SurvivalArmor(player) : 0;
        cp.Survival.SetArmor(armor, Environment.TickCount64, config.ArmorHealCooldownMs);
        if (!enabled) cp.Survival.ClearCharge();
        if (enabled && Timer % 60 == 0)
        {
            // 短时刷新；换装、停用或卸载后最多三秒自然到期，不删除同名药水增益。
            if (armor == 1 && config.ChlorophyteRegeneration) cp.me.SetBuff(BuffID.Regeneration, 180, false);
            if (armor == 2 && config.TurtleIronskin) cp.me.SetBuff(BuffID.Ironskin, 180, false);
        }
        return cp;
    }

    private static int LifeMaximum(Player player) => player.statLifeMax2 > 0 ? player.statLifeMax2 : player.statLifeMax;

    private static int PendingHeal(Player player, int requested) => ArmorSurvivalState.HealingAmount(
        player.statLife, LifeMaximum(player), requested, Math.Clamp(config.ArmorHealCap, 0, 100));

    private static Player? HealingTarget(Player source, bool includeSelf)
    {
        Player? target = null;
        int deficit = 0;
        int range = Math.Clamp(config.ArmorHealRange, 0, 1600);
        foreach (var ts in TShock.Players)
        {
            if (ts == null || !ts.Active || !ts.IsLoggedIn) continue;
            var p = ts.TPlayer;
            if (!p.active || p.dead || p.hostile || p.statLife <= 0) continue;
            bool self = p.whoAmI == source.whoAmI;
            if (self ? !includeSelf : source.team == 0 || source.team != p.team) continue;
            if (Vector2.DistanceSquared(source.Center, p.Center) > (float)range * range) continue;
            int missing = LifeMaximum(p) - p.statLife;
            if (missing > deficit) { deficit = missing; target = p; }
        }
        return target;
    }

    private static void TryArmorHitHealing(NpcStrikeEventArgs args)
    {
        var p = args.Player;
        if (args.Handled || !args.FromNet || p == null || !p.active || p.dead || p.hostile || args.Damage <= 0) return;
        var npc = args.Npc;
        if (npc == null || !npc.active || npc.friendly || npc.dontTakeDamage || npc.immortal || npc.type == NPCID.TargetDummy || !npc.CanBeChasedBy()) return;
        if (Collect.IsServerBonusStrike(p.whoAmI, npc, args.KnockBack)) return;
        var cp = UpdateArmorSurvival(p);
        if (cp == null || !cp.me.IsLoggedIn) return;
        int armor = cp.Survival.Armor;
        if (armor != 3 && armor != 5) return;
        int hits = armor == 3 ? config.TikiHealHits : config.SpectreHealHits;
        long now = Environment.TickCount64;
        if (!cp.Survival.RegisterHit(now, hits)) return;
        Player? target = armor == 3 ? p : HealingTarget(p, true);
        int amount = armor == 3 ? config.TikiHealAmount : config.SpectreHealAmount;
        if (target == null || PendingHeal(target, amount) <= 0) return;
        if (!cp.Survival.TryConsumeHeal(now, config.ArmorHealCooldownMs)) return;
        HealPlayer(target, PendingHeal(target, amount));
    }

    private static void TryBeetleHealing(PlayerDamageEventArgs e)
    {
        var p = e.Player.TPlayer;
        if (e.Handled || e.PVP || e.Damage <= 0 || !p.active || p.dead || p.hostile || p.statLife <= 0) return;
        // 排除坠落、熔岩、自伤等无敌怪来源的伤害。
        int npcIndex = e.PlayerDeathReason._sourceNPCIndex;
        int projectileType = e.PlayerDeathReason._sourceProjectileType;
        if (e.PlayerDeathReason._sourcePlayerIndex >= 0 && e.PlayerDeathReason._sourcePlayerIndex < 255) return;
        bool enemyNpc = npcIndex >= 0 && npcIndex < Main.npc.Length && Main.npc[npcIndex].active && !Main.npc[npcIndex].friendly;
        if (!enemyNpc && projectileType <= 0) return;
        var cp = UpdateArmorSurvival(p);
        if (cp == null || !cp.me.IsLoggedIn || cp.Survival.Armor != 4) return;
        var target = HealingTarget(p, false);
        double ratio = double.IsFinite(config.BeetleArmorEffect_3) ? Math.Clamp(config.BeetleArmorEffect_3, 0, 1) : 0;
        int amount = (int)(Math.Min((int)e.Damage, 1500) * ratio) - Math.Clamp(config.OtherPlayerHealAmount, 0, 1500);
        if (target == null || PendingHeal(target, amount) <= 0) return;
        if (!cp.Survival.TryConsumeHeal(Environment.TickCount64, config.ArmorHealCooldownMs)) return;
        HealPlayer(target, PendingHeal(target, amount));
        TShock.Players[target.whoAmI].SetBuff(BuffID.BeetleEndurance1, 180, false);
    }

    private static void RemoveSpectreMana(CPlayer cp)
    {
        if (cp.ExtraMana <= 0) return;
        var p = cp.me.TPlayer;
        p.statManaMax = Math.Max(0, p.statManaMax - cp.ExtraMana);
        cp.ExtraMana = 0;
        NetMessage.SendData(42, -1, -1, null, p.whoAmI);
    }

    private static void StopArmorEffects(CPlayer cp)
    {
        cp.Survival.SetArmor(0, Environment.TickCount64, config.ArmorHealCooldownMs);
        cp.Survival.ClearCharge();
        RemoveSpectreMana(cp);
        int index = cp.SpectreArmorEffectProjIndex;
        if (index >= 0 && index < Collect.cprojs.Length && Collect.cprojs[index] is SpectreArmorProj proj && proj.isActive && proj.proj.owner == cp.index) proj.CKill();
        cp.SpectreArmorEffectProjIndex = -1;
    }

    private static void ResetSurvivalCharges()
    {
        foreach (var cp in Collect.cplayers)
        {
            if (cp == null || !cp.isActive) continue;
            cp.Survival.ClearCharge();
            cp.Survival.BlockHealing(Environment.TickCount64, config.ArmorHealCooldownMs);
            if (!config.enableChallenge || !config.enableArmorEffect) StopArmorEffects(cp);
        }
        if (!config.enableChallenge || !config.enableArmorEffect)
            foreach (var proj in Collect.cprojs)
                if (proj != null && proj.isActive) proj.CKill();
    }
}
