using Terraria;
using Terraria.ID;
using Terraria.UI;

namespace Challenger;

// 只读视图：共享盔甲检查目标玩家，避开原版 UI 方法中的 Main.LocalPlayer。
internal readonly struct EffectiveEquipment(Player player)
{
    public Item this[int slot] => GetArmor(player, slot);

    internal static Item GetArmor(Player player, int slot)
    {
        // 饰品分支的原版判定使用传入玩家，可直接保留其互斥和共享规则。
        if (slot % 10 >= 3) return player.GetEffectiveArmor(slot);

        var current = player.armor[slot];
        if (!current.IsAir) return current;
        foreach (var loadout in player.Loadouts)
        {
            var item = loadout.Armor[slot];
            if (item.IsAir || !item.favorited) continue;
            bool fits = (slot % 10) switch
            {
                0 => item.headSlot >= 0,
                1 => item.bodySlot >= 0,
                _ => item.legSlot >= 0
            };
            var oppositeSlots = slot < 10 ? ItemSlot.VanityArmorSlots(player) : ItemSlot.ArmorSlots(player);
            if (!fits || (!ItemID.Sets.DualEquipArmor[item.type] && ItemSlot.HasSameItemInSlot(item, oppositeSlots)))
                break; // 原版只考虑第一个收藏候选；不合法时不再尝试后续方案。
            return item;
        }
        return current;
    }
}
