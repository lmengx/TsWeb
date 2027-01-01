using Terraria;
using Terraria.GameContent.Drawing;

namespace TShockData;

internal static class ParticleSourcePolicy
{
    internal const int RainbowBoulderType = 1047;
    // RainbowBoulder4 的上行调用来自弹幕 1047 的智能跳跃，且只由 owner 客户端发送。
    internal static bool HasOwnedRainbowBoulder(int player)
    {
        if (player < 0 || player >= Main.maxPlayers) return false;
        for (int i = 0; i < Main.maxProjectiles; i++)
        {
            var projectile = Main.projectile[i];
            if (projectile != null && projectile.active && projectile.type == RainbowBoulderType && projectile.owner == player)
                return true;
        }
        return false;
    }

    // 只核对当前同步状态；切换武器或装备后的残留特效允许丢失。
    internal static bool Allows(Player? player, byte type, int uniqueInfoPiece = 0)
    {
        int requiredAccessory = (ParticleOrchestraType)type switch
        {
            ParticleOrchestraType.HarpyCharm => 6166,
            ParticleOrchestraType.PhoenixQuiver => 6181,
            ParticleOrchestraType.SeraphNecklace => 6180,
            ParticleOrchestraType.SnappingStone or ParticleOrchestraType.SnappingStoneRecharge => 6167,
            ParticleOrchestraType.SnappingStoneMelee or ParticleOrchestraType.PyroclasticStoneRecharge => 6178,
            ParticleOrchestraType.SnappingStoneSummon or ParticleOrchestraType.ArmletOfRuinRecharge => 6179,
            ParticleOrchestraType.DeadCellsDownDashExplosion => 5465,
            _ => 0
        };
        if (requiredAccessory != 0) return HasAccessory(player, requiredAccessory);
        if ((ParticleOrchestraType)type == ParticleOrchestraType.VampireOnFire) return Main.vampireSeed;
        if ((ParticleOrchestraType)type == ParticleOrchestraType.StardustPunch)
            return player != null && IsItem(player.GetEffectiveArmor(0), 3381)
                && IsItem(player.GetEffectiveArmor(1), 3382) && IsItem(player.GetEffectiveArmor(2), 3383);
        int requiredItem = (ParticleOrchestraType)type switch
        {
            ParticleOrchestraType.Keybrand => 671,
            ParticleOrchestraType.TrueNightsEdge => 675,
            ParticleOrchestraType.Excalibur => 368,
            ParticleOrchestraType.TerraBlade => 757,
            ParticleOrchestraType.DeadCellsFlint => 5462,
            ParticleOrchestraType.HeatRay => 1295,
            ParticleOrchestraType.ShadowbeamFriendly => 1444,
            ParticleOrchestraType.PaladinsHammerShockwave => 1513,
            ParticleOrchestraType.FormatC => 3315,
            ParticleOrchestraType.SlapHand => 3258,
            ParticleOrchestraType.FlyMeal => 5129,
            ParticleOrchestraType.WaffleIron => 5382,
            ParticleOrchestraType.ClassyCane => 3351,
            _ => 0
        };
        if (requiredItem != 0) return Holds(player, requiredItem);
        if ((ParticleOrchestraType)type == ParticleOrchestraType.PlayerVoiceOverrideSound)
        {
            var held = HeldItem(player);
            return held != null && !held.IsAir && held.voiceSlot != 0 && held.voiceSlot == uniqueInfoPiece;
        }
        if ((ParticleOrchestraType)type == ParticleOrchestraType.NightsEdge)
        {
            if (Holds(player, 273)) return true;
            return HasAccessory(player, 6170);
        }
        if ((ParticleOrchestraType)type == ParticleOrchestraType.ChlorophyteLeafCrystalShot)
        {
            if (player == null) return false;
            var head = player.GetEffectiveArmor(0);
            return !head.IsAir && (head.type is 1001 or 1002 or 1003 or 5524)
                && IsItem(player.GetEffectiveArmor(1), 1004)
                && IsItem(player.GetEffectiveArmor(2), 1005);
        }
        return true;
    }

    private static Item? HeldItem(Player? player) => player != null
        && player.selectedItem >= 0 && player.selectedItem < player.inventory.Length ? player.HeldItem : null;

    private static bool Holds(Player? player, int item) => HeldItem(player) is { } held && IsItem(held, item);

    private static bool HasAccessory(Player? player, int type)
    {
        if (player == null) return false;
        for (int slot = 3; slot < 10; slot++)
        {
            if (!player.IsItemSlotUnlockedAndUsable(slot)) continue;
            var item = player.GetEffectiveArmor(slot);
            if (IsItem(item, type) && (!item.expertOnly || Main.expertMode)) return true;
        }
        return false;
    }

    private static bool IsItem(Item item, int type) => !item.IsAir && item.type == type;
}
