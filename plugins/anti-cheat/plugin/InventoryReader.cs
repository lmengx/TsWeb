using System.Collections.Generic;
using Terraria;
using TShockAPI;
using TShockAPI.DB;

namespace TShockData
{
    public class InventoryData
    {
        public int netID { get; set; }
        public int prefix { get; set; }
        public int stack { get; set; }
        public int slot { get; set; }
        public bool favorited { get; set; }
        public InventoryData(int netID, int prefix, int stack, int slot, bool favorited = false)
        {
            this.netID = netID;
            this.prefix = prefix;
            this.stack = stack;
            this.slot = slot;
            this.favorited = favorited;
        }
    }

    internal static class InventoryReader
    {
        public static List<InventoryData> GetOnlinePlayerInventory(TSPlayer player)
        {
            List<InventoryData> invList = new List<InventoryData>();
            
            if (player?.TPlayer == null)
            {
                return invList;
            }
            
            var result = new Dictionary<int, InventoryData>();
            
            for (int i = 0; i < 50; i++)
            {
                var item = player.TPlayer.inventory[i];
                result[i] = new InventoryData(item.type, item.prefix, item.stack, i, item.favorited);
            }
            
            for (int i = 0; i < 4; i++)
            {
                var item = player.TPlayer.inventory[50 + i];
                result[50 + i] = new InventoryData(item.type, item.prefix, item.stack, 50 + i, item.favorited);
            }
            
            for (int i = 0; i < 4; i++)
            {
                var item = player.TPlayer.inventory[54 + i];
                result[54 + i] = new InventoryData(item.type, item.prefix, item.stack, 54 + i, item.favorited);
            }

            // 手持栏（NetItem.InventorySlots=59 → 索引 58）
            var heldItem = player.TPlayer.inventory[58];
            result[58] = new InventoryData(heldItem.type, heldItem.prefix, heldItem.stack, 58, heldItem.favorited);
            
            for (int i = 0; i < 10; i++)
            {
                var item = player.TPlayer.armor[i];
                result[59 + i] = new InventoryData(item.type, item.prefix, item.stack, 59 + i, item.favorited);
            }
            
            for (int i = 0; i < 10; i++)
            {
                var item = player.TPlayer.armor[10 + i];
                result[69 + i] = new InventoryData(item.type, item.prefix, item.stack, 69 + i, item.favorited);
            }
            
            for (int i = 0; i < 10; i++)
            {
                var item = player.TPlayer.dye[i];
                result[79 + i] = new InventoryData(item.type, item.prefix, item.stack, 79 + i, item.favorited);
            }
            
            for (int i = 0; i < NetItem.MiscEquipSlots; i++)
            {
                var item = player.TPlayer.miscEquips[i];
                result[89 + i] = new InventoryData(item.type, item.prefix, item.stack, 89 + i, item.favorited);
            }
            
            for (int i = 0; i < NetItem.MiscDyeSlots; i++)
            {
                var item = player.TPlayer.miscDyes[i];
                result[94 + i] = new InventoryData(item.type, item.prefix, item.stack, 94 + i, item.favorited);
            }
            
            for (int i = 0; i < NetItem.PiggySlots; i++)
            {
                var item = player.TPlayer.bank.item[i];
                result[99 + i] = new InventoryData(item.type, item.prefix, item.stack, 99 + i, item.favorited);
            }
            
            for (int i = 0; i < NetItem.SafeSlots; i++)
            {
                var item = player.TPlayer.bank2.item[i];
                result[139 + i] = new InventoryData(item.type, item.prefix, item.stack, 139 + i, item.favorited);
            }
            
            var trash = player.TPlayer.trashItem;
            result[179] = new InventoryData(trash.type, trash.prefix, trash.stack, 179, trash.favorited);
            
            for (int i = 0; i < NetItem.ForgeSlots; i++)
            {
                var item = player.TPlayer.bank3.item[i];
                result[180 + i] = new InventoryData(item.type, item.prefix, item.stack, 180 + i, item.favorited);
            }
            
            for (int i = 0; i < NetItem.VoidSlots; i++)
            {
                var item = player.TPlayer.bank4.item[i];
                result[220 + i] = new InventoryData(item.type, item.prefix, item.stack, 220 + i, item.favorited);
            }
            
            // 装备方案 1（Loadout1Armor=260-279 + Loadout1Dye=280-289）
            for (int i = 0; i < 10; i++)
            {
                var item = player.TPlayer.Loadouts[0].Armor[i];
                result[260 + i] = new InventoryData(item.type, item.prefix, item.stack, 260 + i, item.favorited);
            }
            
            for (int i = 0; i < 10; i++)
            {
                var item = player.TPlayer.Loadouts[0].Armor[10 + i];
                result[270 + i] = new InventoryData(item.type, item.prefix, item.stack, 270 + i, item.favorited);
            }
            
            for (int i = 0; i < NetItem.LoadoutDyeSlots; i++)
            {
                var item = player.TPlayer.Loadouts[0].Dye[i];
                result[280 + i] = new InventoryData(item.type, item.prefix, item.stack, 280 + i, item.favorited);
            }
            
            // 装备方案 2（Loadout2Armor=290-309 + Loadout2Dye=310-319）
            for (int i = 0; i < 10; i++)
            {
                var item = player.TPlayer.Loadouts[1].Armor[i];
                result[290 + i] = new InventoryData(item.type, item.prefix, item.stack, 290 + i, item.favorited);
            }
            
            for (int i = 0; i < 10; i++)
            {
                var item = player.TPlayer.Loadouts[1].Armor[10 + i];
                result[300 + i] = new InventoryData(item.type, item.prefix, item.stack, 300 + i, item.favorited);
            }
            
            for (int i = 0; i < NetItem.LoadoutDyeSlots; i++)
            {
                var item = player.TPlayer.Loadouts[1].Dye[i];
                result[310 + i] = new InventoryData(item.type, item.prefix, item.stack, 310 + i, item.favorited);
            }
            
            // 装备方案 3（Loadout3Armor=320-339 + Loadout3Dye=340-349）
            for (int i = 0; i < 10; i++)
            {
                var item = player.TPlayer.Loadouts[2].Armor[i];
                result[320 + i] = new InventoryData(item.type, item.prefix, item.stack, 320 + i, item.favorited);
            }
            
            for (int i = 0; i < 10; i++)
            {
                var item = player.TPlayer.Loadouts[2].Armor[10 + i];
                result[330 + i] = new InventoryData(item.type, item.prefix, item.stack, 330 + i, item.favorited);
            }
            
            for (int i = 0; i < NetItem.LoadoutDyeSlots; i++)
            {
                var item = player.TPlayer.Loadouts[2].Dye[i];
                result[340 + i] = new InventoryData(item.type, item.prefix, item.stack, 340 + i, item.favorited);
            }
            
            for (int i = 0; i < NetItem.MaxInventory; i++)
            {
                if (result.TryGetValue(i, out var data))
                {
                    invList.Add(data);
                }
                else
                {
                    invList.Add(new InventoryData(0, 0, 0, i, false));
                }
            }
            
            return invList;
        }

        public static List<InventoryData> GetOfflinePlayerInventory(int accountId)
        {
            var data = TShock.CharacterDB.GetPlayerData(null, accountId);
            if (data == null || data.inventory == null)
            {
                return null;
            }
            
            var result = new Dictionary<int, InventoryData>();
            
            for (int i = 0; i < 50; i++)
            {
                var item = data.inventory[i];
                result[i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, i, item.Favorited);
            }
            
            for (int i = 0; i < 4; i++)
            {
                var item = data.inventory[50 + i];
                result[50 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 50 + i, item.Favorited);
            }
            
            for (int i = 0; i < 4; i++)
            {
                var item = data.inventory[54 + i];
                result[54 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 54 + i, item.Favorited);
            }

            // 手持栏（NetItem.InventorySlots=59 → 索引 58）
            var heldItem = data.inventory[58];
            result[58] = new InventoryData(heldItem.NetId, heldItem.PrefixId, heldItem.Stack, 58, heldItem.Favorited);
            
            for (int i = 0; i < 10; i++)
            {
                var item = data.inventory[59 + i];
                result[59 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 59 + i, item.Favorited);
            }
            
            for (int i = 0; i < 10; i++)
            {
                var item = data.inventory[69 + i];
                result[69 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 69 + i, item.Favorited);
            }
            
            for (int i = 0; i < 10; i++)
            {
                var item = data.inventory[79 + i];
                result[79 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 79 + i, item.Favorited);
            }
            
            for (int i = 0; i < NetItem.MiscEquipSlots; i++)
            {
                var item = data.inventory[89 + i];
                result[89 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 89 + i, item.Favorited);
            }
            
            for (int i = 0; i < NetItem.MiscDyeSlots; i++)
            {
                var item = data.inventory[94 + i];
                result[94 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 94 + i, item.Favorited);
            }
            
            for (int i = 0; i < NetItem.PiggySlots; i++)
            {
                var item = data.inventory[99 + i];
                result[99 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 99 + i, item.Favorited);
            }
            
            for (int i = 0; i < NetItem.SafeSlots; i++)
            {
                var item = data.inventory[139 + i];
                result[139 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 139 + i, item.Favorited);
            }
            
            var trashItem = data.inventory[179];
            result[179] = new InventoryData(trashItem.NetId, trashItem.PrefixId, trashItem.Stack, 179, trashItem.Favorited);
            
            for (int i = 0; i < NetItem.ForgeSlots; i++)
            {
                var item = data.inventory[180 + i];
                result[180 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 180 + i, item.Favorited);
            }
            
            for (int i = 0; i < NetItem.VoidSlots; i++)
            {
                var item = data.inventory[220 + i];
                result[220 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 220 + i, item.Favorited);
            }
            
            // 装备方案 1（Loadout1Armor=260-279 + Loadout1Dye=280-289）
            for (int i = 0; i < 10; i++)
            {
                var item = data.inventory[260 + i];
                result[260 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 260 + i, item.Favorited);
            }
            
            for (int i = 0; i < 10; i++)
            {
                var item = data.inventory[270 + i];
                result[270 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 270 + i, item.Favorited);
            }
            
            for (int i = 0; i < NetItem.LoadoutDyeSlots; i++)
            {
                var item = data.inventory[280 + i];
                result[280 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 280 + i, item.Favorited);
            }
            
            // 装备方案 2（Loadout2Armor=290-309 + Loadout2Dye=310-319）
            for (int i = 0; i < 10; i++)
            {
                var item = data.inventory[290 + i];
                result[290 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 290 + i, item.Favorited);
            }
            
            for (int i = 0; i < 10; i++)
            {
                var item = data.inventory[300 + i];
                result[300 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 300 + i, item.Favorited);
            }
            
            for (int i = 0; i < NetItem.LoadoutDyeSlots; i++)
            {
                var item = data.inventory[310 + i];
                result[310 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 310 + i, item.Favorited);
            }
            
            // 装备方案 3（Loadout3Armor=320-339 + Loadout3Dye=340-349）
            for (int i = 0; i < 10; i++)
            {
                var item = data.inventory[320 + i];
                result[320 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 320 + i, item.Favorited);
            }
            
            for (int i = 0; i < 10; i++)
            {
                var item = data.inventory[330 + i];
                result[330 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 330 + i, item.Favorited);
            }
            
            for (int i = 0; i < NetItem.LoadoutDyeSlots; i++)
            {
                var item = data.inventory[340 + i];
                result[340 + i] = new InventoryData(item.NetId, item.PrefixId, item.Stack, 340 + i, item.Favorited);
            }
            
            List<InventoryData> offlineInvList = new List<InventoryData>();
            for (int i = 0; i < NetItem.MaxInventory; i++)
            {
                if (result.TryGetValue(i, out var invData))
                {
                    offlineInvList.Add(invData);
                }
                else
                {
                    offlineInvList.Add(new InventoryData(0, 0, 0, i, false));
                }
            }
            
            return offlineInvList;
        }

    }
}
